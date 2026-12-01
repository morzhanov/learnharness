import type { ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { isDeepStrictEqual } from "node:util";

import {
	createAssistantMessageEventStream,
	type Api,
	type AssistantMessage,
	type AssistantMessageEventStream,
	type JsonObject,
	type Message,
	type Model,
	type SimpleStreamOptions,
	type StreamFunction,
	type ToolCall,
	type ToolResultMessage,
	type TranscriptContext,
} from "@earendil-works/pi-ai";

import { externalCliEnv } from "../../core/auth-env.ts";
import { addLiveProcess, getLiveProcess, removeLiveProcess, type LiveProcess } from "../claude-code/live-processes.ts";
import { configurationForReuse, conversationForReuse } from "../claude-code/reuse-context.ts";
import { offerWorkerContinuation } from "../worker-request-admission.ts";
import { BRIDGE_SERVER_NAME, CODEX_DEFAULT_MODEL, CodexCliError } from "./constants.ts";
import { parseCodexLine, type CodexUsage } from "./events.ts";
import { CodexLaunchError, createAgentExecLauncher, type RunAgentExec } from "./launch.ts";
import { killProcessTree } from "./process-tree.ts";
import { toCodexPrompt } from "./prompt.ts";
import { createToolBridge, type PendingToolCall, type ToolBridge } from "./tool-bridge.ts";

// A held tool call lasts until pi calls back with its result, which for a
// question tool is whenever the learner answers. codex gives a call 300 s by
// default and then calls again; this bound must outlast the live-process idle
// timeout so the process is retired here before codex gives up on its own.
const MCP_TOOL_TIMEOUT_SECS = 30 * 60;

// A tool call reaches the bridge over HTTP and is announced on stdout, two
// channels with no shared order. Admission waits for the announcement so any
// text codex wrote before the call is in the message first; past this, the
// authenticated call is admitted on its own.
export const INTENT_GRACE_MS = 2_000;

/** Test seam (the liveProcessIdleTimeoutMs idiom). */
export const intentGraceMs = { current: INTENT_GRACE_MS };

// agent-exec exiting normally closes its pipes at once. A process that
// inherited one of them can hold it open, and then `close` never comes; past
// this, the exit alone ends the turn and frees its resources.
const EXIT_DRAIN_MS = 1_000;

const PRIVATE_FILE_MODE = 0o600;

const ABORT_MESSAGE = "Request was aborted";
const START_FAILED_MESSAGE = "agent-exec failed to start";

function nativeToolMessage(what: string): string {
	return `codex used ${what}, which LearnHarness does not allow`;
}

export type AgentExecArgsInput = { model: string; cwd: string; systemPromptFile: string; promptFile: string; mcpConfigFile?: string };

export function toAgentExecArgs(input: AgentExecArgsInput): string[] {
	return [
		"--provider",
		"codex",
		...(input.model === CODEX_DEFAULT_MODEL ? [] : ["--model", input.model]),
		"--output-format",
		"stream-json",
		// Read-only, in an empty directory: codex is the model here, not an
		// agent with a workspace.
		"--sandbox",
		"read-only",
		"--skip-git-repo-check",
		"--no-session-persistence",
		"--workdir",
		input.cwd,
		"--system-prompt-file",
		input.systemPromptFile,
		"--prompt-file",
		input.promptFile,
		...(input.mcpConfigFile ? ["--mcp-config", input.mcpConfigFile, "--mcp-tool-timeout", String(MCP_TOOL_TIMEOUT_SECS)] : []),
	];
}

function createOutput(model: Model<Api>): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "pending",
		timestamp: Date.now(),
	};
}

/** One assistant message: codex reports whole items, so text arrives a block at a time. */
class CodexTurn {
	private readonly output: AssistantMessage;
	private started = false;
	finished = false;

	constructor(private readonly stream: AssistantMessageEventStream, model: Model<Api>) {
		this.output = createOutput(model);
	}

	getMessage(): AssistantMessage { return this.output; }

	text(text: string): void {
		if (this.finished) return;
		this.start();
		const contentIndex = this.output.content.length;
		const block = { type: "text" as const, text: "" };
		this.output.content.push(block);
		this.stream.push({ type: "text_start", contentIndex, partial: this.output });
		block.text = text;
		this.stream.push({ type: "text_delta", contentIndex, delta: text, partial: this.output });
		this.stream.push({ type: "text_end", contentIndex, content: text, partial: this.output });
	}

	admit(calls: ToolCall[]): void {
		if (this.finished) return;
		this.start();
		for (const call of calls) {
			const contentIndex = this.output.content.length;
			this.output.content.push(call);
			this.stream.push({ type: "toolcall_start", contentIndex, partial: this.output });
			this.stream.push({ type: "toolcall_end", contentIndex, toolCall: call, partial: this.output });
		}
		this.finish("toolUse");
	}

	/** codex reports usage once, when its turn ends, for every request the turn made. */
	complete(usage: CodexUsage): void {
		if (this.finished) return;
		this.start();
		Object.assign(this.output.usage, usage);
		this.output.usage.totalTokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
		this.finish("stop");
	}

	fail(message: string, reason: "aborted" | "error"): void {
		if (this.finished) return;
		this.finished = true;
		this.output.stopReason = reason;
		this.output.errorMessage = message;
		this.stream.push({ type: "error", reason, error: this.output });
		this.stream.end();
	}

	private start(): void {
		if (this.started) return;
		this.started = true;
		this.stream.push({ type: "start", partial: this.output });
	}

	private finish(reason: "stop" | "toolUse"): void {
		this.finished = true;
		this.output.stopReason = reason;
		this.stream.push({ type: "done", reason, message: this.output });
		this.stream.end();
	}
}

type TurnFiles = { cwd: string; privateDir: string; systemPromptFile: string; promptFile: string; mcpConfigFile?: string };

async function createTurnFiles(systemPrompt: string, prompt: string, mcpConfig: string | undefined): Promise<TurnFiles> {
	const cwd = await mkdtemp(join(tmpdir(), "codex-cli-cwd-"));
	let privateDir: string | undefined;
	try {
		privateDir = await mkdtemp(join(tmpdir(), "codex-cli-private-"));
		const systemPromptFile = join(privateDir, "system-prompt.md");
		const promptFile = join(privateDir, "prompt.md");
		await writeFile(systemPromptFile, systemPrompt, { mode: PRIVATE_FILE_MODE });
		await writeFile(promptFile, prompt, { mode: PRIVATE_FILE_MODE });
		if (mcpConfig === undefined) return { cwd, privateDir, systemPromptFile, promptFile };
		const mcpConfigFile = join(privateDir, "mcp.json");
		await writeFile(mcpConfigFile, mcpConfig, { mode: PRIVATE_FILE_MODE });
		return { cwd, privateDir, systemPromptFile, promptFile, mcpConfigFile };
	} catch (error) {
		await Promise.all([rm(cwd, { recursive: true, force: true }), ...(privateDir ? [rm(privateDir, { recursive: true, force: true })] : [])]);
		throw error;
	}
}

async function removeTurnResources(bridge: ToolBridge | null, files: TurnFiles): Promise<void> {
	await Promise.all([
		bridge?.close(),
		rm(files.cwd, { recursive: true, force: true }),
		rm(files.privateDir, { recursive: true, force: true }),
	]);
}

function exitMessage(code: number | null, stderr: string): string {
	const lastLine = stderr.split("\n").map((line) => line.trim()).filter(Boolean).at(-1)?.slice(0, 300);
	return `agent-exec exited with code ${code}${lastLine ? `: ${lastLine}` : ""}`;
}

/**
 * One agent-exec process running codex. It outlives a single model request:
 * when codex calls a LearnHarness tool the request ends with that call, the
 * process stays parked on it, and the next request — the one carrying the
 * tool's result — answers the call and continues the same process.
 */
class CodexProcess implements LiveProcess {
	toolCallIds: string[] = [];
	private stderr = "";
	private closed = false;
	private stopping = false;
	private signal: AbortSignal | undefined;
	private workerOwner: AbortSignal | undefined;
	private admitted: PendingToolCall[] = [];
	/** Calls codex has announced on stdout that the bridge has not been matched to yet. */
	private intents: { name: string; arguments: JsonObject }[] = [];
	private graceTimer: NodeJS.Timeout | undefined;
	private exitTimer: NodeJS.Timeout | undefined;
	private pendingError: string | undefined;

	constructor(
		private readonly child: ChildProcess,
		private readonly bridge: ToolBridge | null,
		private readonly files: TurnFiles,
		private turn: CodexTurn,
		readonly owner: symbol,
		readonly sessionId: string | undefined,
		private readonly configuration: unknown,
		private conversation: unknown[],
	) {}

	start(signal: AbortSignal | undefined): void {
		this.child.once("close", (code: number | null) => this.handleClose(code));
		this.child.once("exit", (code: number | null) => {
			// Not unref'd: the turn's files and bridge must be released even
			// when nothing else keeps this process alive. `close` clears it.
			this.exitTimer = setTimeout(() => this.handleClose(code), EXIT_DRAIN_MS);
		});
		this.child.once("error", (error) => {
			console.error("agent-exec process failed:", error);
			this.turn.fail(START_FAILED_MESSAGE, "error");
			this.handleClose(null);
		});
		this.child.stderr?.setEncoding("utf8");
		this.child.stderr?.on("data", (chunk: string) => { this.stderr = (this.stderr + chunk).slice(-65_536); });
		if (this.child.stdout) {
			createInterface({ input: this.child.stdout }).on("line", (line) => {
				try { this.handleLine(line); }
				catch { this.fail("codex emitted malformed stream output"); }
			});
		}
		this.setSignal(signal);
	}

	canContinue(owner: symbol, sessionId: string | undefined, configuration: unknown, messages: Message[], results: ToolResultMessage[]): boolean {
		const conversation = conversationForReuse(messages);
		return !this.stopping && owner === this.owner && !!sessionId && sessionId === this.sessionId
			&& isDeepStrictEqual(configuration, this.configuration)
			&& isDeepStrictEqual(conversation.slice(0, this.conversation.length), this.conversation)
			&& conversation.length === this.conversation.length + this.admitted.length
			&& results.length === this.admitted.length
			&& new Set(results.map((result) => result.toolCallId)).size === results.length
			&& this.admitted.every((call) => results.some((result) => result.toolCallId === call.id && result.toolName === call.name));
	}

	continueTurn(turn: CodexTurn, messages: Message[], results: ToolResultMessage[], signal: AbortSignal | undefined): void {
		removeLiveProcess(this);
		const admitted = this.admitted;
		this.admitted = [];
		this.toolCallIds = [];
		this.conversation = structuredClone(conversationForReuse(messages));
		this.turn = turn;
		this.workerOwner = undefined;
		this.setSignal(signal);
		if (this.stopping) return;
		for (const call of admitted) {
			const result = results.find((candidate) => candidate.toolCallId === call.id)!;
			this.bridge?.resolveToolCall(call, result);
		}
		// A sibling call codex made alongside the answered one is already waiting.
		this.flushAdmissions();
	}

	kill(): void {
		this.pendingError = undefined;
		this.workerOwner = undefined;
		this.setSignal(undefined);
		this.stopChild();
	}

	fail(message: string): void {
		if (this.stopping || this.closed) return;
		// The request that carried these calls has already ended. Keep the
		// failure for the continuation instead of replaying as if nothing happened.
		if (this.sessionId && this.turn.finished && this.toolCallIds.length > 0) this.pendingError = message;
		this.turn.fail(message, "error");
		if (this.pendingError) {
			this.stopChild();
			addLiveProcess(this);
		} else this.kill();
	}

	consumeFailure(owner: symbol, turn: CodexTurn): boolean {
		if (owner !== this.owner || !this.pendingError) return false;
		const message = this.pendingError;
		this.pendingError = undefined;
		this.kill();
		turn.fail(message, "error");
		return true;
	}

	/** The proxy dropped a call. Ours to report only when the process is still meant to be waiting on it. */
	cancelCall(call: PendingToolCall): void {
		if (this.stopping || this.closed) return;
		if (this.admitted.some((admitted) => admitted.id === call.id)) this.fail("codex withdrew a tool call that was waiting for its result");
	}

	/** Report waiting bridge calls to pi as this message's tool calls. */
	flushAdmissions(force = false): void {
		if (this.stopping || this.turn.finished || !this.bridge) return;
		const pending = this.bridge.getPendingToolCalls();
		if (pending.length === 0) return;
		const unmatched = [...this.intents];
		let unannounced = false;
		for (const call of pending) {
			const index = unmatched.findIndex((intent) => intent.name === call.name && isDeepStrictEqual(intent.arguments, call.arguments));
			if (index >= 0) unmatched.splice(index, 1);
			else unannounced = true;
		}
		// The two sides must agree before the message closes: a call whose
		// announcement has not been read yet may still have text ahead of it,
		// and an announced call that has not arrived yet belongs to this same
		// batch. Wait for the other side, briefly.
		if ((unannounced || unmatched.length > 0) && !force) {
			this.graceTimer ??= setTimeout(() => { this.graceTimer = undefined; this.flushAdmissions(true); }, intentGraceMs.current);
			this.graceTimer.unref();
			return;
		}
		clearTimeout(this.graceTimer);
		this.graceTimer = undefined;
		this.intents = unmatched;
		this.admitted = pending;
		this.toolCallIds = pending.map((call) => call.id);
		this.turn.admit(pending.map((call) => ({ type: "toolCall", id: call.id, name: call.name, arguments: call.arguments })));
		this.conversation.push(...structuredClone(conversationForReuse([this.turn.getMessage()])));
		if (!this.sessionId) {
			// No trusted scope to continue in: return the batch, then replay afresh.
			this.kill();
			return;
		}
		addLiveProcess(this);
		const parkedTurn = this.turn;
		const request = this.signal;
		offerWorkerContinuation(request, {
			message: parkedTurn.getMessage(),
			handoff: (owner) => {
				if (this.turn !== parkedTurn || this.signal !== request || (!this.pendingError && (this.stopping || this.closed))) return;
				// Ending this request aborts its signal as cleanup. The parked
				// process now belongs to the worker run, until continueTurn
				// installs the next request's signal.
				this.workerOwner = owner;
				this.setSignal(owner);
				return () => { if (this.turn === parkedTurn && this.workerOwner === owner) this.kill(); };
			},
		});
	}

	private readonly abort = () => {
		this.turn.fail(ABORT_MESSAGE, "aborted");
		this.kill();
	};

	private setSignal(signal: AbortSignal | undefined): void {
		this.signal?.removeEventListener("abort", this.abort);
		this.signal = signal;
		signal?.addEventListener("abort", this.abort, { once: true });
		if (signal?.aborted) this.abort();
	}

	private stopChild(): void {
		removeLiveProcess(this);
		if (this.stopping || this.closed) return;
		this.stopping = true;
		clearTimeout(this.graceTimer);
		if (this.child.pid === undefined) this.child.kill("SIGKILL");
		else killProcessTree(this.child.pid);
	}

	private handleLine(line: string): void {
		if (this.stopping || !line.trim()) return;
		const event = parseCodexLine(line);
		if (!event) return;
		// Parked on tool calls whose request has ended: codex is only waiting.
		const parked = this.turn.finished;
		switch (event.type) {
			case "text":
				// What codex writes while it waits ("still waiting for the learner…") is not part of the lesson.
				if (!parked) this.turn.text(event.text);
				return;

			case "toolStarted":
				if (event.server !== BRIDGE_SERVER_NAME) {
					this.fail(nativeToolMessage(`the MCP server "${event.server}"`));
					return;
				}
				this.intents.push({ name: event.tool, arguments: event.arguments });
				this.flushAdmissions();
				return;

			case "toolFailed":
				if (event.server === BRIDGE_SERVER_NAME) this.fail(`codex could not complete the ${event.tool} tool call: ${event.message}`);
				return;

			case "nativeTool":
				this.fail(nativeToolMessage(`its own ${event.kind.replaceAll("_", " ")} tool`));
				return;

			case "completed":
				if (parked) {
					this.fail("codex ended its turn while LearnHarness tool calls were waiting for results");
					return;
				}
				this.turn.complete(event.usage);
				this.kill();
				return;

			case "failed":
				this.fail(event.message);
				return;
		}
	}

	private handleClose(code: number | null): void {
		if (this.closed) return;
		this.closed = true;
		clearTimeout(this.graceTimer);
		clearTimeout(this.exitTimer);
		removeLiveProcess(this);
		if (this.pendingError) addLiveProcess(this);
		// A parked worker still owns the pending error after the child exits.
		if (!this.pendingError || !this.workerOwner) this.setSignal(undefined);
		const stderr = this.stderr.trim();
		if (stderr) console.error("agent-exec stderr:", stderr);
		this.turn.fail(exitMessage(code, stderr), "error");
		removeTurnResources(this.bridge, this.files).catch((error: unknown) => {
			console.error("codex CLI cleanup failed:", error);
		});
	}
}

function continueLiveProcess(turn: CodexTurn, owner: symbol, sessionId: string | undefined, configuration: unknown, messages: Message[], signal: AbortSignal | undefined): boolean {
	const assistantIndex = messages.findLastIndex((message) => message.role === "assistant");
	const assistant = messages[assistantIndex];
	if (assistant?.role !== "assistant") return false;
	const ids = assistant.content.flatMap((block) => block.type === "toolCall" ? [block.id] : []);
	const process = getLiveProcess(ids, owner, sessionId);
	if (!(process instanceof CodexProcess)) return false;
	if (process.consumeFailure(owner, turn)) return true;
	const trailing = messages.slice(assistantIndex + 1);
	const results = trailing.filter((message) => message.role === "toolResult");
	if (trailing.length !== results.length || !process.canContinue(owner, sessionId, configuration, messages, results)) {
		process.kill();
		return false;
	}
	process.continueTurn(turn, messages, results, signal);
	return true;
}

async function startProcess(
	run: RunAgentExec,
	turn: CodexTurn,
	model: Model<Api>,
	context: TranscriptContext,
	options: SimpleStreamOptions | undefined,
	owner: symbol,
	configuration: unknown,
	env: NodeJS.ProcessEnv,
): Promise<void> {
	if (options?.signal?.aborted) { turn.fail(ABORT_MESSAGE, "aborted"); return; }
	const input = toCodexPrompt(context.messages);
	let process: CodexProcess | undefined;
	const bridge = input.tools.length === 0 ? null : await createToolBridge(input.tools, {
		onCall: () => process?.flushAdmissions(),
		onCancel: (call) => process?.cancelCall(call),
	});
	let files: TurnFiles;
	try {
		files = await createTurnFiles(input.systemPrompt, input.prompt, bridge?.mcpConfig);
	} catch (error) {
		await bridge?.close();
		throw error;
	}
	if (options?.signal?.aborted) {
		turn.fail(ABORT_MESSAGE, "aborted");
		await removeTurnResources(bridge, files);
		return;
	}

	let child: ChildProcess | null;
	try {
		child = await run(toAgentExecArgs({ model: model.id, ...files }), { cwd: files.cwd, env, signal: options?.signal });
	} catch (error) {
		await removeTurnResources(bridge, files);
		throw error;
	}
	if (!child) {
		turn.fail(CodexCliError.AgentExecNotFound, "error");
		await removeTurnResources(bridge, files);
		return;
	}

	process = new CodexProcess(child, bridge, files, turn, owner, options?.sessionId, configuration, structuredClone(conversationForReuse(context.messages)));
	process.start(options?.signal);
}

export function createCodexCliStreamFunction(run: RunAgentExec): StreamFunction<Api, SimpleStreamOptions> {
	const owner = Symbol("codex-cli stream owner");
	return (model, context, options) => {
		const stream = createAssistantMessageEventStream();
		const turn = new CodexTurn(stream, model);

		// codex's own sign-in decides the account and billing, so its
		// environment passes through; a live process must not outlive a change to it.
		const env = externalCliEnv();
		const configuration = { request: configurationForReuse(model, context, ""), env };
		if (continueLiveProcess(turn, owner, options?.sessionId, configuration, context.messages, options?.signal)) return stream;

		startProcess(run, turn, model, context, options, owner, configuration, env).catch((error: unknown) => {
			console.error("codex CLI turn failed:", error);
			turn.fail(options?.signal?.aborted ? ABORT_MESSAGE : error instanceof CodexLaunchError ? error.message : START_FAILED_MESSAGE, options?.signal?.aborted ? "aborted" : "error");
		});

		return stream;
	};
}

export const streamCodexCli = createCodexCliStreamFunction(createAgentExecLauncher());
