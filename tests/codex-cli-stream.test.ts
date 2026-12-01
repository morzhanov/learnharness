/**
 * Codex CLI stream function (src/agent/codex-cli/stream.ts).
 *
 * The run seam spawns tests/fixtures/codex-cli/fake-agent-exec.mjs, which
 * replays `codex exec --json` lines and calls tools through the real MCP proxy
 * (scripts/codex-mcp-proxy.cjs) and the real loopback bridge, so the process
 * plumbing — argv, prompt files, stdout lines, held tool calls, exit, kill —
 * runs end to end without codex or a model.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";

import type { AssistantMessage, AssistantMessageEvent, AssistantMessageEventStream, Message, SimpleStreamOptions, StreamFunction, Tool, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";

import { CodexCliError } from "../src/agent/codex-cli/constants.ts";
import { CodexLaunchError, createAgentExecLauncher, type RunAgentExec } from "../src/agent/codex-cli/launch.ts";
import { CODEX_CLI_MODELS, createCodexCliProvider } from "../src/agent/codex-cli/provider.ts";
import { createCodexCliStreamFunction, intentGraceMs, toAgentExecArgs } from "../src/agent/codex-cli/stream.ts";
import { createWorkerRequestScope } from "../src/agent/worker-request-admission.ts";

const FAKE_AGENT_EXEC = fileURLToPath(new URL("./fixtures/codex-cli/fake-agent-exec.mjs", import.meta.url));
const SESSION_ID = "codex-stream-test-chat";
const CLEANUP_TIMEOUT_MS = 3000;

const READ_TOOL: Tool = { name: "read", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } } } };
const HI: Message = { role: "user", content: "hi", timestamp: 0 };
const USAGE = { input_tokens: 120, cached_input_tokens: 100, cache_write_input_tokens: 0, output_tokens: 7, reasoning_output_tokens: 2 };
const DONE = { type: "turn.completed", usage: USAGE };

type Step = Record<string, unknown>;

type RunCall = { args: string[]; cwd: string; env: NodeJS.ProcessEnv; systemPrompt: string; prompt: string; mcpConfig: string | undefined; child: ChildProcess; proxyPidFile: string };

const say = (text: string): Step => ({ type: "item.completed", item: { id: "m", type: "agent_message", text } });
const call = (name: string, args: Record<string, unknown> = {}, extra: Step = {}): Step => ({ fake: "call", name, arguments: args, ...extra });

function getFlagValue(args: string[], flag: string): string | undefined {
	return args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
}

function getModel(id = "default") {
	const model = CODEX_CLI_MODELS.find((candidate) => candidate.id === id);
	assert.ok(model, `no codex model ${id}`);
	return model;
}

function createFakeRun(t: TestContext, ...scenarios: Step[][]): { run: RunAgentExec; calls: RunCall[] } {
	const dir = mkdtempSync(join(tmpdir(), "codex-cli-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const calls: RunCall[] = [];

	const run: RunAgentExec = (args, options) => {
		// One scenario per process; the last one repeats.
		const scenario = scenarios[Math.min(calls.length, scenarios.length - 1)] ?? [];
		const scenarioFile = join(dir, `scenario-${calls.length}.jsonl`);
		const proxyPidFile = join(dir, `proxy-${calls.length}.pid`);
		writeFileSync(scenarioFile, `${scenario.map((step) => JSON.stringify(step)).join("\n")}\n`);
		const child = spawn(process.execPath, [FAKE_AGENT_EXEC, ...args], {
			cwd: options.cwd,
			env: { ...options.env, FAKE_AGENT_EXEC_SCENARIO: scenarioFile, FAKE_AGENT_EXEC_PIDFILE: proxyPidFile },
			stdio: ["ignore", "pipe", "pipe"],
		});
		t.after(() => { child.kill("SIGKILL"); });
		const mcpConfigFile = getFlagValue(args, "--mcp-config");
		calls.push({
			args,
			cwd: options.cwd,
			env: options.env,
			systemPrompt: readFileSync(getFlagValue(args, "--system-prompt-file")!, "utf8"),
			prompt: readFileSync(getFlagValue(args, "--prompt-file")!, "utf8"),
			mcpConfig: mcpConfigFile ? readFileSync(mcpConfigFile, "utf8") : undefined,
			child,
			proxyPidFile,
		});
		return child;
	};

	return { run, calls };
}

async function collectEvents(stream: AssistantMessageEventStream): Promise<AssistantMessageEvent[]> {
	const events: AssistantMessageEvent[] = [];
	for await (const event of stream) events.push(event);
	return events;
}

function context(messages: Message[], tools: Tool[] = [READ_TOOL]) {
	return normalizeContext({ systemPrompt: "You are a tutor.", messages, tools });
}

async function runTurn(streamFunction: StreamFunction, messages: Message[], options: SimpleStreamOptions = { sessionId: SESSION_ID }, tools: Tool[] = [READ_TOOL]): Promise<AssistantMessage> {
	return streamFunction(getModel(), context(messages, tools), options).result();
}

function textOf(message: AssistantMessage): string[] {
	return message.content.flatMap((block) => block.type === "text" ? [block.text] : []);
}

function toolCallsOf(message: AssistantMessage): ToolCall[] {
	return message.content.filter((block): block is ToolCall => block.type === "toolCall");
}

function toToolResult(toolCall: ToolCall, text: string): ToolResultMessage {
	return { role: "toolResult", toolCallId: toolCall.id, toolName: toolCall.name, content: [{ type: "text", text }], isError: false, timestamp: 0 };
}

async function waitFor(condition: () => boolean, what: string): Promise<void> {
	const deadline = Date.now() + CLEANUP_TIMEOUT_MS;
	while (!condition()) {
		assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
		await sleep(20);
	}
}

function isAlive(pid: number): boolean {
	try { process.kill(pid, 0); return true; } catch { return false; }
}

async function assertCleanedUp(run: RunCall): Promise<void> {
	await waitFor(() => run.child.exitCode !== null || run.child.signalCode !== null, "the process to exit");
	await waitFor(() => !existsSync(run.cwd), "the working directory to be removed");
	if (existsSync(run.proxyPidFile)) {
		const proxyPid = Number(readFileSync(run.proxyPidFile, "utf8"));
		await waitFor(() => !isAlive(proxyPid), "the MCP proxy to exit");
	}
}

test("agent-exec arguments: codex, read-only, prompt in files, no model flag for the default", () => {
	const base = { cwd: "/w", systemPromptFile: "/p/system-prompt.md", promptFile: "/p/prompt.md" };
	const withoutTools = toAgentExecArgs({ ...base, model: "default" });
	assert.deepEqual(withoutTools, [
		"--provider", "codex", "--output-format", "stream-json", "--sandbox", "read-only", "--skip-git-repo-check",
		"--no-session-persistence", "--workdir", "/w", "--system-prompt-file", "/p/system-prompt.md", "--prompt-file", "/p/prompt.md",
	]);
	const withTools = toAgentExecArgs({ ...base, model: "gpt-6-sol", mcpConfigFile: "/p/mcp.json" });
	assert.equal(getFlagValue(withTools, "--model"), "gpt-6-sol");
	assert.equal(getFlagValue(withTools, "--mcp-config"), "/p/mcp.json");
	assert.equal(getFlagValue(withTools, "--mcp-tool-timeout"), "1800", "must outlast the 10-minute live-process hold");
});

test("a text reply streams as one block and carries codex's usage", async (t) => {
	const { run, calls } = createFakeRun(t, [say("Hello there."), DONE]);
	const events = await collectEvents(createCodexCliStreamFunction(run)(getModel(), context([HI], []), { sessionId: SESSION_ID }));

	assert.deepEqual(events.map((event) => event.type), ["start", "text_start", "text_delta", "text_end", "done"]);
	const done = events.at(-1);
	assert.ok(done?.type === "done");
	assert.equal(done.reason, "stop");
	assert.deepEqual(textOf(done.message), ["Hello there."]);
	// codex's input_tokens includes its cached subset.
	assert.deepEqual({ ...done.message.usage, cost: undefined }, { input: 20, output: 7, cacheRead: 100, cacheWrite: 0, totalTokens: 127, cost: undefined });
	assert.equal(done.message.provider, "codex-cli");

	const [only] = calls;
	assert.ok(only && calls.length === 1);
	assert.equal(only.mcpConfig, undefined, "no tools, no bridge");
	assert.equal(only.prompt, "hi", "a lone user message goes in unlabelled");
	assert.match(only.systemPrompt, /only tools you may use are the `learnharness` MCP tools/);
	assert.ok(only.systemPrompt.endsWith("You are a tutor."));
	await assertCleanedUp(only);
});

test("a tool call ends the request, and its result continues the same process", async (t) => {
	const { run, calls } = createFakeRun(t, [{ fake: "tools" }, say("Let me look."), call("read", { path: "a" }), { fake: "say-result" }, DONE]);
	const streamFunction = createCodexCliStreamFunction(run);

	const first = await runTurn(streamFunction, [HI]);
	assert.equal(first.stopReason, "toolUse");
	assert.deepEqual(textOf(first), ["tools: read", "Let me look."], "text written before the call precedes it");
	const [toolCall] = toolCallsOf(first);
	assert.ok(toolCall);
	assert.equal(toolCall.name, "read");
	assert.deepEqual(toolCall.arguments, { path: "a" });

	const second = await runTurn(streamFunction, [HI, first, toToolResult(toolCall, "contents of a")]);
	assert.equal(second.stopReason, "stop");
	assert.deepEqual(textOf(second), ["result: contents of a"], "codex received the tool result");
	assert.equal(second.usage.totalTokens, 127);

	assert.equal(calls.length, 1, "one process served both requests");
	const config = JSON.parse(calls[0]!.mcpConfig!) as { mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }> };
	assert.deepEqual(Object.keys(config.mcpServers), ["learnharness"]);
	assert.match(config.mcpServers.learnharness!.args[0]!, /scripts\/codex-mcp-proxy\.cjs$/);
	await assertCleanedUp(calls[0]!);
});

test("several calls made at once are one message, answered together", async (t) => {
	const { run, calls } = createFakeRun(t, [{ fake: "calls", calls: [{ name: "read", arguments: { path: "a" } }, { name: "read", arguments: { path: "b" } }] }, { fake: "say-result" }, DONE]);
	const streamFunction = createCodexCliStreamFunction(run);

	const first = await runTurn(streamFunction, [HI]);
	const toolCalls = toolCallsOf(first);
	assert.deepEqual(toolCalls.map((toolCall) => toolCall.arguments).sort((a, b) => String(a.path).localeCompare(String(b.path))), [{ path: "a" }, { path: "b" }]);
	assert.equal(new Set(toolCalls.map((toolCall) => toolCall.id)).size, 2);

	const second = await runTurn(streamFunction, [HI, first, ...toolCalls.map((toolCall) => toToolResult(toolCall, `got ${String(toolCall.arguments.path)}`))]);
	assert.equal(second.stopReason, "stop");
	assert.equal(calls.length, 1);
});

test("what codex writes while a call is waiting is not part of the reply", async (t) => {
	const { run } = createFakeRun(t, [{ fake: "chatter", name: "read", arguments: { path: "a" }, text: "Still waiting for the learner." }, say("Final answer."), DONE]);
	const streamFunction = createCodexCliStreamFunction(run);

	const first = await runTurn(streamFunction, [HI]);
	const [toolCall] = toolCallsOf(first);
	assert.ok(toolCall);
	await sleep(500); // The waiting message has been written and dropped.
	const second = await runTurn(streamFunction, [HI, first, toToolResult(toolCall, "A")]);
	assert.deepEqual(textOf(second), ["Final answer."]);
});

test("a call codex never announced is still admitted, after the grace period", async (t) => {
	const previous = intentGraceMs.current;
	intentGraceMs.current = 150;
	t.after(() => { intentGraceMs.current = previous; });
	const { run } = createFakeRun(t, [call("read", { path: "a" }, { announce: false }), { fake: "hold" }]);

	const first = await runTurn(createCodexCliStreamFunction(run), [HI]);
	assert.equal(first.stopReason, "toolUse");
	assert.equal(toolCallsOf(first).length, 1);
});

test("without a session the batch is returned and the result replays into a fresh process", async (t) => {
	const { run, calls } = createFakeRun(t, [call("read", { path: "a" }), { fake: "hold" }], [say("Replayed."), DONE]);
	const streamFunction = createCodexCliStreamFunction(run);

	const first = await runTurn(streamFunction, [HI], {});
	const [toolCall] = toolCallsOf(first);
	assert.ok(toolCall);
	await assertCleanedUp(calls[0]!);

	const second = await runTurn(streamFunction, [HI, first, toToolResult(toolCall, "contents of a")], {});
	assert.deepEqual(textOf(second), ["Replayed."]);
	assert.equal(calls.length, 2);
	assert.equal(calls[1]!.prompt, '[user]\nhi\n\n[tool call read] {"path":"a"}\n\n[tool result read]\ncontents of a');
});

test("an edited history does not continue the parked process", async (t) => {
	const { run, calls } = createFakeRun(t, [call("read", { path: "a" }), { fake: "hold" }], [say("Fresh."), DONE]);
	const streamFunction = createCodexCliStreamFunction(run);

	const first = await runTurn(streamFunction, [HI]);
	const [toolCall] = toolCallsOf(first);
	assert.ok(toolCall);
	const edited: Message = { role: "user", content: "hi, edited", timestamp: 0 };
	const second = await runTurn(streamFunction, [edited, first, toToolResult(toolCall, "A")]);

	assert.deepEqual(textOf(second), ["Fresh."]);
	assert.equal(calls.length, 2);
	await assertCleanedUp(calls[0]!);
});

test("a worker run keeps the parked process when its request ends", async (t) => {
	const { run, calls } = createFakeRun(t, [call("read", { path: "a" }), { fake: "say-result" }, DONE]);
	const models = createModels();
	models.setProvider(createCodexCliProvider(createCodexCliStreamFunction(run)));
	const scope = createWorkerRequestScope(models.streamSimple.bind(models)); // The production engine's lazy forwarding.
	t.after(() => scope.close());

	const first = await collectEvents(scope.streamFn(getModel(), context([HI]), { sessionId: SESSION_ID }));
	const done = first.at(-1);
	assert.ok(done?.type === "done" && done.reason === "toolUse");
	const [toolCall] = toolCallsOf(done.message);
	assert.ok(toolCall);
	await sleep(200); // The ended request's cleanup has run.
	assert.equal(calls[0]!.child.exitCode, null, "the parked process survived its request");

	const second = await scope.streamFn(getModel(), context([HI, done.message, toToolResult(toolCall, "worker result")]), { sessionId: SESSION_ID }).result();
	assert.deepEqual(textOf(second), ["result: worker result"]);
	assert.equal(calls.length, 1);
});

test("closing a worker run retires its parked process", async (t) => {
	const { run, calls } = createFakeRun(t, [call("read", { path: "a" }), { fake: "hold" }]);
	const models = createModels();
	models.setProvider(createCodexCliProvider(createCodexCliStreamFunction(run)));
	const scope = createWorkerRequestScope(models.streamSimple.bind(models));

	const events = await collectEvents(scope.streamFn(getModel(), context([HI]), { sessionId: SESSION_ID }));
	assert.equal(events.at(-1)?.type, "done");
	scope.close();
	await assertCleanedUp(calls[0]!);
});

for (const [name, step, pattern] of [
	["a shell command", { type: "item.started", item: { id: "c", type: "command_execution", command: "ls", status: "in_progress" } }, /codex used its own command execution tool, which LearnHarness does not allow/],
	["a web search", { type: "item.started", item: { id: "w", type: "web_search", query: "x" } }, /its own web search tool/],
	["another MCP server", { type: "item.started", item: { id: "t", type: "mcp_tool_call", server: "github", tool: "list", arguments: {}, status: "in_progress" } }, /the MCP server "github"/],
] as const) {
	test(`${name} fails the turn and stops codex`, async (t) => {
		const { run, calls } = createFakeRun(t, [say("Checking."), step, { fake: "hold" }]);
		const events = await collectEvents(createCodexCliStreamFunction(run)(getModel(), context([HI]), { sessionId: SESSION_ID }));
		const last = events.at(-1);
		assert.ok(last?.type === "error" && last.reason === "error");
		assert.match(last.error.errorMessage ?? "", pattern);
		await assertCleanedUp(calls[0]!);
	});
}

test("codex's own failure is the turn's error", async (t) => {
	const { run } = createFakeRun(t, [{ type: "turn.failed", error: { message: "You've hit your usage limit." } }, { fake: "hold" }]);
	const message = await runTurn(createCodexCliStreamFunction(run), [HI]);
	assert.equal(message.stopReason, "error");
	assert.equal(message.errorMessage, "You've hit your usage limit.");
});

test("a tool call codex could not make reports why", async (t) => {
	const failed = { type: "item.completed", item: { id: "t", type: "mcp_tool_call", server: "learnharness", tool: "read", arguments: {}, status: "failed", error: { message: "MCP tool call requires approval, but approval policy is never" } } };
	const { run } = createFakeRun(t, [failed, { fake: "hold" }]);
	const message = await runTurn(createCodexCliStreamFunction(run), [HI]);
	assert.equal(message.errorMessage, "codex could not complete the read tool call: MCP tool call requires approval, but approval policy is never");
});

test("an exit before the turn completes reports the code and the last stderr line", async (t) => {
	const { run, calls } = createFakeRun(t, [{ fake: "exit", code: 3, stderr: "warming up\nError: not logged in\n" }]);
	const message = await runTurn(createCodexCliStreamFunction(run), [HI]);
	assert.equal(message.stopReason, "error");
	assert.equal(message.errorMessage, "agent-exec exited with code 3: Error: not logged in");
	await assertCleanedUp(calls[0]!);
});

test("abort stops agent-exec and everything it started", async (t) => {
	const { run, calls } = createFakeRun(t, [call("read", { path: "a" }), { fake: "hold" }]);
	const controller = new AbortController();
	const streamFunction = createCodexCliStreamFunction(run);
	const first = await streamFunction(getModel(), context([HI]), { sessionId: SESSION_ID, signal: controller.signal }).result();
	assert.equal(first.stopReason, "toolUse");
	const proxyPid = Number(readFileSync(calls[0]!.proxyPidFile, "utf8"));
	assert.ok(isAlive(proxyPid), "the proxy is running while the call is held");

	controller.abort();
	await assertCleanedUp(calls[0]!);
	assert.equal(calls[0]!.child.signalCode, "SIGKILL");
});

test("agent-exec dying while a call is held is reported on the next request, and nothing is left behind", async (t) => {
	const { run, calls } = createFakeRun(t, [call("read", { path: "a" }), { fake: "hold" }]);
	const streamFunction = createCodexCliStreamFunction(run);
	const first = await runTurn(streamFunction, [HI]);
	const [toolCall] = toolCallsOf(first);
	assert.ok(toolCall);

	// Only agent-exec itself: the proxy it started is orphaned mid-call and
	// still holds a pipe, which is what a crash looks like.
	calls[0]!.child.kill("SIGKILL");
	await assertCleanedUp(calls[0]!);

	const second = await runTurn(streamFunction, [HI, first, toToolResult(toolCall, "A")]);
	assert.equal(second.stopReason, "error");
	assert.equal(second.errorMessage, "codex withdrew a tool call that was waiting for its result");
	assert.equal(calls.length, 1, "the failure is reported, not hidden behind a silent replay");
});

test("an already aborted request never starts a process", async (t) => {
	const { run, calls } = createFakeRun(t, [say("never"), DONE]);
	const message = await runTurn(createCodexCliStreamFunction(run), [HI], { signal: AbortSignal.abort() });
	assert.equal(message.stopReason, "aborted");
	assert.equal(calls.length, 0);
});

test("a missing agent-exec is reported, not thrown", async () => {
	const message = await runTurn(createCodexCliStreamFunction(() => null), [HI]);
	assert.equal(message.stopReason, "error");
	assert.equal(message.errorMessage, CodexCliError.AgentExecNotFound);
});

test("the launcher refuses an agent-exec that cannot carry tools to codex", async () => {
	let spawned = 0;
	const launch = createAgentExecLauncher({
		findBinary: () => "/usr/bin/agent-exec",
		supportsCodexTools: async () => false,
		spawnProcess: (() => { spawned++; throw new Error("must not spawn"); }) as unknown as typeof spawn,
	});
	await assert.rejects(async () => launch([], { cwd: tmpdir(), env: process.env }), (error) => error instanceof CodexLaunchError && error.message === CodexCliError.AgentExecOutdated);
	assert.equal(spawned, 0);

	const message = await runTurn(createCodexCliStreamFunction(launch), [HI]);
	assert.equal(message.errorMessage, CodexCliError.AgentExecOutdated);

	const missing = createAgentExecLauncher({ findBinary: () => null });
	assert.equal(await missing([], { cwd: tmpdir(), env: process.env }), null);
});
