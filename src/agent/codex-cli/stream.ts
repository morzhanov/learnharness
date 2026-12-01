import type { ChildProcess } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";

import {
	createAssistantMessageEventStream,
	type Api,
	type Model,
	type SimpleStreamOptions,
	type StreamFunction,
	type TranscriptContext,
} from "@earendil-works/pi-ai";

import { externalCliEnv } from "../../core/auth-env.ts";
import { configurationForReuse, conversationForReuse } from "../claude-code/reuse-context.ts";
import { BRIDGE_SERVER_NAME } from "../cli-bridge/constants.ts";
import { ABORT_MESSAGE, HeldToolProcess, continueLiveProcess, createTurnDirs, removeTurnResources, type TurnDirs } from "../cli-bridge/process.ts";
import { createToolBridge, type BridgeServer, type ToolBridge } from "../cli-bridge/tool-bridge.ts";
import { AssistantTurn } from "../cli-bridge/turn.ts";
import { CODEX_DEFAULT_MODEL, CodexCliError } from "./constants.ts";
import { parseCodexLine } from "./events.ts";
import { CodexLaunchError, createAgentExecLauncher, type RunAgentExec } from "./launch.ts";
import { toCodexPrompt } from "./prompt.ts";

// A held tool call lasts until pi calls back with its result, which for a
// question tool is whenever the learner answers. codex gives a call 300 s by
// default and then calls again; this bound must outlast the live-process idle
// timeout so the process is retired here before codex gives up on its own.
const MCP_TOOL_TIMEOUT_SECS = 30 * 60;

const PRIVATE_FILE_MODE = 0o600;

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

/** The claude-style MCP config file agent-exec translates for codex. */
export function toMcpConfig(server: BridgeServer): string {
	return JSON.stringify({ mcpServers: { [server.name]: { command: server.command, args: server.args, env: server.env } } });
}

type TurnFiles = TurnDirs & { systemPromptFile: string; promptFile: string; mcpConfigFile?: string };

async function createTurnFiles(systemPrompt: string, prompt: string, server: BridgeServer | undefined): Promise<TurnFiles> {
	const dirs = await createTurnDirs("codex-cli");
	try {
		const systemPromptFile = join(dirs.privateDir, "system-prompt.md");
		const promptFile = join(dirs.privateDir, "prompt.md");
		await writeFile(systemPromptFile, systemPrompt, { mode: PRIVATE_FILE_MODE });
		await writeFile(promptFile, prompt, { mode: PRIVATE_FILE_MODE });
		if (!server) return { ...dirs, systemPromptFile, promptFile };
		const mcpConfigFile = join(dirs.privateDir, "mcp.json");
		await writeFile(mcpConfigFile, toMcpConfig(server), { mode: PRIVATE_FILE_MODE });
		return { ...dirs, systemPromptFile, promptFile, mcpConfigFile };
	} catch (error) {
		await removeTurnResources(null, dirs);
		throw error;
	}
}

/** One agent-exec process running codex, read as `codex exec --json` lines. */
class CodexProcess extends HeldToolProcess {
	start(signal: AbortSignal | undefined): void {
		if (this.child.stdout) {
			createInterface({ input: this.child.stdout }).on("line", (line) => {
				try { this.handleLine(line); }
				catch { this.fail("codex emitted malformed stream output"); }
			});
		}
		this.watch(signal);
	}

	private handleLine(line: string): void {
		if (this.stopping || !line.trim()) return;
		const event = parseCodexLine(line);
		if (!event) return;
		const parked = this.parked;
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
				this.announce(event.tool, event.arguments);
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
				// codex reports usage once, when its turn ends, for every request the turn made.
				this.turn.complete(event.usage);
				this.kill();
				return;

			case "failed":
				this.fail(event.message);
				return;
		}
	}
}

async function startProcess(
	run: RunAgentExec,
	turn: AssistantTurn,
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
	const bridge: ToolBridge | null = input.tools.length === 0 ? null : await createToolBridge(input.tools, {
		onCall: () => process?.onBridgeCall(),
		onCancel: (call) => process?.cancelCall(call),
	});
	let files: TurnFiles;
	try {
		files = await createTurnFiles(input.systemPrompt, input.prompt, bridge?.server);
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

	process = new CodexProcess("agent-exec", child, bridge, files, turn, owner, options?.sessionId, configuration, structuredClone(conversationForReuse(context.messages)));
	process.start(options?.signal);
}

export function createCodexCliStreamFunction(run: RunAgentExec): StreamFunction<Api, SimpleStreamOptions> {
	const owner = Symbol("codex-cli stream owner");
	return (model, context, options) => {
		const stream = createAssistantMessageEventStream();
		const turn = new AssistantTurn(stream, model);

		// codex's own sign-in decides the account and billing, so its
		// environment passes through; a live process must not outlive a change to it.
		const env = externalCliEnv();
		const configuration = { request: configurationForReuse(model, context, ""), env };
		if (continueLiveProcess(CodexProcess, turn, owner, options?.sessionId, configuration, context.messages, options?.signal)) return stream;

		startProcess(run, turn, model, context, options, owner, configuration, env).catch((error: unknown) => {
			console.error("codex CLI turn failed:", error);
			turn.fail(options?.signal?.aborted ? ABORT_MESSAGE : error instanceof CodexLaunchError ? error.message : START_FAILED_MESSAGE, options?.signal?.aborted ? "aborted" : "error");
		});

		return stream;
	};
}

export const streamCodexCli = createCodexCliStreamFunction(createAgentExecLauncher());
