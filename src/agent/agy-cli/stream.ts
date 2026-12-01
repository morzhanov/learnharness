import type { ChildProcess } from "node:child_process";

import {
	createAssistantMessageEventStream,
	type Api,
	type JsonObject,
	type Model,
	type SimpleStreamOptions,
	type StreamFunction,
	type TranscriptContext,
} from "@earendil-works/pi-ai";

import { configurationForReuse, conversationForReuse } from "../claude-code/reuse-context.ts";
import { BRIDGE_SERVER_NAME } from "../cli-bridge/constants.ts";
import { ABORT_MESSAGE, HeldToolProcess, continueLiveProcess, createTurnDirs, removeTurnResources, type TurnDirs } from "../cli-bridge/process.ts";
import { toCliInput, withPreamble, type CliContentBlock } from "../cli-bridge/prompt.ts";
import { createToolBridge, type BridgeServer, type ToolBridge } from "../cli-bridge/tool-bridge.ts";
import { AssistantTurn, type TurnUsage } from "../cli-bridge/turn.ts";
import { AcpConnection, AcpError } from "./acp.ts";
import { AGY_DEFAULT_MODEL, AgyCliError } from "./constants.ts";
import { agyEnv } from "./installation.ts";
import { createAgyLauncher, type RunAgy } from "./launch.ts";
import { parseAcpModels, setAgyModels } from "./provider.ts";

/** agy names an MCP tool `mcp_<server>_<tool>`. */
const TOOL_PREFIX = `mcp_${BRIDGE_SERVER_NAME}_`;

// agy fails an MCP tool call it has waited three minutes for, and nothing in a
// session's MCP server entry raises that. A parked process is retired before
// then; the tool's result replays into a fresh one.
export const AGY_HOLD_LIMIT_MS = 150_000;

/** Test seam (the liveProcessIdleTimeoutMs idiom). */
export const agyHoldLimitMs = { current: AGY_HOLD_LIMIT_MS };

const START_FAILED_MESSAGE = "agy failed to start";
const REFUSAL_MESSAGE = "The model refused to complete the request";

type AgyStart = { cwd: string; model: string; systemPrompt: string; content: CliContentBlock[]; server: BridgeServer | undefined };

/** The stdio MCP server entry of an ACP `session/new`. */
export function toAcpMcpServer(server: BridgeServer): { name: string; command: string; args: string[]; env: { name: string; value: string }[] } {
	return { name: server.name, command: server.command, args: server.args, env: Object.entries(server.env).map(([name, value]) => ({ name, value })) };
}

function count(value: unknown): number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/** agy's `inputTokens` excludes what it read from cache. */
function toUsage(value: unknown): TurnUsage {
	const usage = (value !== null && typeof value === "object" ? value : {}) as Record<string, unknown>;
	return { input: count(usage.inputTokens), output: count(usage.outputTokens), cacheRead: count(usage.cachedReadTokens), cacheWrite: count(usage.cachedWriteTokens) };
}

function asObject(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** One `agy acp` process: an Agent Client Protocol session holding one turn. */
class AgyProcess extends HeldToolProcess {
	private connection: AcpConnection | undefined;

	protected override get holdLimitMs(): number { return agyHoldLimitMs.current; }

	protected override onClosed(): void {
		this.connection?.close("agy exited");
	}

	start(input: AgyStart, signal: AbortSignal | undefined): void {
		this.connection = new AcpConnection(this.child, {
			onNotification: (method, params) => { if (method === "session/update") this.handleUpdate(asObject(asObject(params).update)); },
			onRequest: (method, params) => this.handleRequest(method, asObject(params)),
			onError: () => this.fail("agy sent a message LearnHarness could not handle"),
		});
		this.watch(signal);
		this.run(this.connection, input).catch((error: unknown) => {
			// A process that was stopped rejects whatever was outstanding; that is not a failure of its own.
			this.fail(error instanceof AcpError ? error.message : "agy did not complete the request");
		});
	}

	private async run(connection: AcpConnection, input: AgyStart): Promise<void> {
		// No client capabilities: agy gets no file or terminal access through LearnHarness.
		await connection.request("initialize", {
			protocolVersion: 1,
			clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
			clientInfo: { name: "learnharness", version: "1" },
		});
		const session = asObject(await connection.request("session/new", {
			cwd: input.cwd,
			mcpServers: input.server ? [toAcpMcpServer(input.server)] : [],
			// agy's own extension: text appended to its system prompt for this session.
			_meta: { antigravity: { systemPrompt: { append: input.systemPrompt } } },
		}));
		const sessionId = session.sessionId;
		if (typeof sessionId !== "string" || !sessionId) throw new AcpError("agy did not open a session", undefined);
		// Every session reports the models agy currently offers: keep the catalog current for free.
		setAgyModels(parseAcpModels(session));
		if (input.model !== AGY_DEFAULT_MODEL) await connection.request("session/set_model", { sessionId, modelId: input.model });
		const result = asObject(await connection.request("session/prompt", { sessionId, prompt: input.content }));
		this.finish(result);
	}

	private finish(result: Record<string, unknown>): void {
		if (this.stopping || this.closed) return;
		if (this.parked) {
			this.fail("agy ended its turn while LearnHarness tool calls were waiting for results");
			return;
		}
		switch (result.stopReason) {
			case "end_turn": this.turn.complete(toUsage(result.usage)); break;
			case "max_tokens": this.turn.complete(toUsage(result.usage), "length"); break;
			case "refusal": this.fail(REFUSAL_MESSAGE); return;
			default: this.fail(`agy stopped the turn: ${typeof result.stopReason === "string" ? result.stopReason : "no reason given"}`); return;
		}
		this.kill();
	}

	private handleUpdate(update: Record<string, unknown>): void {
		if (this.stopping) return;
		const name = typeof update.name === "string" ? update.name : "";
		switch (update.sessionUpdate) {
			case "agent_message_chunk": {
				// What agy writes while a call is waiting is not part of the lesson.
				const text = asObject(update.content).text;
				if (!this.parked && typeof text === "string") this.turn.textDelta(text);
				return;
			}
			case "tool_call":
				// agy adds a summary of its own to what it reports; the call that
				// reaches the bridge is matched by name.
				if (name.startsWith(TOOL_PREFIX)) this.announce(name.slice(TOOL_PREFIX.length));
				return;
			case "tool_call_update":
				if (name.startsWith(TOOL_PREFIX) && update.status === "failed") {
					const reason = typeof update.rawOutput === "string" && update.rawOutput ? update.rawOutput : "the call failed";
					this.fail(`agy could not complete the ${name.slice(TOOL_PREFIX.length)} tool call: ${reason}`);
				}
				return;
		}
	}

	/** agy asks before it uses a tool. Only LearnHarness's own are allowed; its
	 *  shell, file and browser tools are refused here, before they run. */
	private handleRequest(method: string, params: Record<string, unknown>): JsonObject {
		if (method !== "session/request_permission") throw new Error(`LearnHarness does not provide ${method}`);
		const name = asObject(params.toolCall).name;
		const options = (Array.isArray(params.options) ? params.options : []).map(asObject);
		const pick = (kind: RegExp) => options.find((option) => typeof option.kind === "string" && kind.test(option.kind))?.optionId;
		if (typeof name === "string" && name.startsWith(TOOL_PREFIX)) {
			const optionId = pick(/^allow_once$/) ?? pick(/^allow/);
			if (typeof optionId === "string") return { outcome: { outcome: "selected", optionId } };
		}
		const optionId = pick(/^reject/);
		// A refused tool ends agy's turn with an empty answer, which would read
		// as a reply. Say what happened instead.
		this.fail(`agy asked to use its own ${typeof name === "string" && name ? name.replaceAll("_", " ") : "unnamed"} tool, which LearnHarness does not allow`);
		return typeof optionId === "string" ? { outcome: { outcome: "selected", optionId } } : { outcome: { outcome: "cancelled" } };
	}
}

async function startProcess(
	run: RunAgy,
	turn: AssistantTurn,
	model: Model<Api>,
	context: TranscriptContext,
	options: SimpleStreamOptions | undefined,
	owner: symbol,
	configuration: unknown,
	env: NodeJS.ProcessEnv,
): Promise<void> {
	if (options?.signal?.aborted) { turn.fail(ABORT_MESSAGE, "aborted"); return; }
	const input = toCliInput(context.messages);
	let process: AgyProcess | undefined;
	const bridge: ToolBridge | null = input.tools.length === 0 ? null : await createToolBridge(input.tools, {
		onCall: () => process?.onBridgeCall(),
		onCancel: (call) => process?.cancelCall(call),
	});
	let dirs: TurnDirs;
	try {
		dirs = await createTurnDirs("agy-cli");
	} catch (error) {
		await bridge?.close();
		throw error;
	}
	if (options?.signal?.aborted) {
		turn.fail(ABORT_MESSAGE, "aborted");
		await removeTurnResources(bridge, dirs);
		return;
	}

	let child: ChildProcess | null;
	try {
		child = await run({ cwd: dirs.cwd, env, signal: options?.signal });
	} catch (error) {
		await removeTurnResources(bridge, dirs);
		throw error;
	}
	if (!child) {
		turn.fail(AgyCliError.NotFound, "error");
		await removeTurnResources(bridge, dirs);
		return;
	}

	process = new AgyProcess("agy", child, bridge, dirs, turn, owner, options?.sessionId, configuration, structuredClone(conversationForReuse(context.messages)));
	process.start({
		cwd: dirs.cwd,
		model: model.id,
		systemPrompt: withPreamble(input.systemPrompt, `the tools whose names start with \`${TOOL_PREFIX}\``),
		content: input.content,
		server: bridge?.server,
	}, options?.signal);
}

export function createAgyCliStreamFunction(run: RunAgy): StreamFunction<Api, SimpleStreamOptions> {
	const owner = Symbol("agy-cli stream owner");
	return (model, context, options) => {
		const stream = createAssistantMessageEventStream();
		const turn = new AssistantTurn(stream, model);

		// agy's own sign-in decides the account and billing, so its environment
		// passes through; a live process must not outlive a change to it.
		const env = agyEnv();
		const configuration = { request: configurationForReuse(model, context, ""), env };
		if (continueLiveProcess(AgyProcess, turn, owner, options?.sessionId, configuration, context.messages, options?.signal)) return stream;

		startProcess(run, turn, model, context, options, owner, configuration, env).catch((error: unknown) => {
			console.error("agy CLI turn failed:", error);
			turn.fail(options?.signal?.aborted ? ABORT_MESSAGE : START_FAILED_MESSAGE, options?.signal?.aborted ? "aborted" : "error");
		});

		return stream;
	};
}

export const streamAgyCli = createAgyCliStreamFunction(createAgyLauncher());
