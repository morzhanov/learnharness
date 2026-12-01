/**
 * Antigravity CLI stream function (src/agent/agy-cli/stream.ts).
 *
 * The run seam spawns tests/fixtures/agy-cli/fake-agy-acp.mjs, an Agent Client
 * Protocol agent that replays a scenario and calls tools through the real MCP
 * proxy (scripts/cli-mcp-proxy.cjs) and loopback bridge, so the handshake,
 * permission requests, held tool calls, exit and kill run end to end without
 * agy or a model.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";

import type { AssistantMessage, AssistantMessageEvent, AssistantMessageEventStream, Message, SimpleStreamOptions, StreamFunction, Tool, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";

import { AgyCliError } from "../src/agent/agy-cli/constants.ts";
import { createAgyLauncher, type RunAgy } from "../src/agent/agy-cli/launch.ts";
import { agyCliModels, createAgyCliProvider, resetAgyModels, setAgyModels } from "../src/agent/agy-cli/provider.ts";
import { agyHoldLimitMs, createAgyCliStreamFunction } from "../src/agent/agy-cli/stream.ts";
import { createWorkerRequestScope } from "../src/agent/worker-request-admission.ts";

const FAKE_AGY = fileURLToPath(new URL("./fixtures/agy-cli/fake-agy-acp.mjs", import.meta.url));
const SESSION_ID = "agy-stream-test-chat";
const CLEANUP_TIMEOUT_MS = 3000;

const READ_TOOL: Tool = { name: "read", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } } } };
const HI: Message = { role: "user", content: "hi", timestamp: 0 };
const END = { fake: "end", usage: { inputTokens: 20, outputTokens: 7, cachedReadTokens: 100, cachedWriteTokens: 0, thoughtTokens: 3, totalTokens: 127 } };

type Step = Record<string, unknown>;
type Recorded = {
	cwd: string;
	initialize?: { clientCapabilities: unknown };
	session?: { cwd: string; mcpServers: { name: string; command: string; args: string[]; env: { name: string; value: string }[] }[]; _meta: { antigravity: { systemPrompt: { append: string } } } };
	model?: { sessionId: string; modelId: string };
	prompt?: { sessionId: string; prompt: unknown[] };
	permissions: { name: string; allowed: boolean }[];
};
type RunCall = { cwd: string; cwdEntries: string[]; env: NodeJS.ProcessEnv; child: ChildProcess; proxyPidFile: string; recorded: () => Recorded };

const chunk = (text: string): Step => ({ fake: "chunk", text });
const call = (name: string, args: Record<string, unknown> = {}, extra: Step = {}): Step => ({ fake: "call", name, arguments: args, ...extra });

function createFakeRun(t: TestContext, ...scenarios: Step[][]): { run: RunAgy; calls: RunCall[] } {
	const dir = mkdtempSync(join(tmpdir(), "agy-cli-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const calls: RunCall[] = [];

	const run: RunAgy = (options) => {
		// One scenario per process; the last one repeats.
		const scenario = scenarios[Math.min(calls.length, scenarios.length - 1)] ?? [];
		const scenarioFile = join(dir, `scenario-${calls.length}.jsonl`);
		const recordFile = join(dir, `record-${calls.length}.json`);
		const proxyPidFile = join(dir, `proxy-${calls.length}.pid`);
		writeFileSync(scenarioFile, `${scenario.map((step) => JSON.stringify(step)).join("\n")}\n`);
		const child = spawn(process.execPath, [FAKE_AGY, "acp"], {
			cwd: options.cwd,
			env: { ...options.env, FAKE_AGY_SCENARIO: scenarioFile, FAKE_AGY_RECORD: recordFile, FAKE_AGY_PIDFILE: proxyPidFile },
			stdio: ["pipe", "pipe", "pipe"],
		});
		t.after(() => { child.kill("SIGKILL"); });
		calls.push({ cwd: options.cwd, cwdEntries: readdirSync(options.cwd), env: options.env, child, proxyPidFile, recorded: () => JSON.parse(readFileSync(recordFile, "utf8")) as Recorded });
		return child;
	};

	return { run, calls };
}

async function collectEvents(stream: AssistantMessageEventStream): Promise<AssistantMessageEvent[]> {
	const events: AssistantMessageEvent[] = [];
	for await (const event of stream) events.push(event);
	return events;
}

function getModel(id = "default") {
	const model = agyCliModels().find((candidate) => candidate.id === id);
	assert.ok(model, `no agy model ${id}`);
	return model;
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

test.beforeEach(() => resetAgyModels());

test("a reply streams chunk by chunk; instructions go in as a system-prompt addition", async (t) => {
	const { run, calls } = createFakeRun(t, [chunk("Hello "), chunk("there."), END]);
	const events = await collectEvents(createAgyCliStreamFunction(run)(getModel(), context([HI], []), { sessionId: SESSION_ID }));

	assert.deepEqual(events.map((event) => event.type), ["start", "text_start", "text_delta", "text_delta", "text_end", "done"]);
	const done = events.at(-1);
	assert.ok(done?.type === "done" && done.reason === "stop");
	assert.deepEqual(textOf(done.message), ["Hello there."]);
	// agy's inputTokens excludes what it read from cache.
	assert.deepEqual({ ...done.message.usage, cost: undefined }, { input: 20, output: 7, cacheRead: 100, cacheWrite: 0, totalTokens: 127, cost: undefined });
	assert.equal(done.message.provider, "agy-cli");

	const [only] = calls;
	assert.ok(only && calls.length === 1);
	assert.deepEqual(only.cwdEntries, [], "agy starts in an empty directory");
	assert.equal(only.env.AGY_CLI_DISABLE_AUTO_UPDATE, "true");
	const recorded = only.recorded();
	assert.deepEqual(recorded.initialize?.clientCapabilities, { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, "no file or terminal access is offered");
	assert.equal(recorded.session?.cwd, only.cwd);
	assert.deepEqual(recorded.session?.mcpServers, [], "no tools, no bridge");
	const instructions = recorded.session?._meta.antigravity.systemPrompt.append ?? "";
	assert.match(instructions, /only tools you may use are the tools whose names start with `mcp_learnharness_`/);
	assert.ok(instructions.endsWith("You are a tutor."));
	assert.deepEqual(recorded.prompt?.prompt, [{ type: "text", text: "hi" }]);
	assert.equal(recorded.model, undefined, "the default model sets none");
	await assertCleanedUp(only);
});

test("a chosen model is set on the session, and every session refreshes the model list", async (t) => {
	setAgyModels([{ id: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" }]);
	const { run, calls } = createFakeRun(t, [chunk("ok"), END]);
	const message = await createAgyCliStreamFunction(run)(getModel("gemini-4-neon-high"), context([HI], []), { sessionId: SESSION_ID }).result();

	assert.equal(message.stopReason, "stop");
	assert.equal(calls[0]!.recorded().model?.modelId, "gemini-4-neon-high");
	assert.deepEqual(agyCliModels().map((model) => model.id), ["default", "gemini-test-high", "gemini-test-low"], "the list the session reported replaces the old one");
});

test("an image in the conversation reaches agy as an image", async (t) => {
	const { run, calls } = createFakeRun(t, [chunk("Red"), END]);
	const withImage: Message = { role: "user", content: [{ type: "text", text: "What colour?" }, { type: "image", data: "AAAA", mimeType: "image/png" }], timestamp: 0 };
	await createAgyCliStreamFunction(run)(getModel(), context([withImage], []), {}).result();
	assert.deepEqual(calls[0]!.recorded().prompt?.prompt, [{ type: "text", text: "What colour?" }, { type: "image", mimeType: "image/png", data: "AAAA" }]);
});

test("a tool call is permitted, ends the request, and its result continues the same process", async (t) => {
	const { run, calls } = createFakeRun(t, [chunk("Let me look."), call("read", { path: "a" }), { fake: "say-result" }, END]);
	const streamFunction = createAgyCliStreamFunction(run);

	const first = await runTurn(streamFunction, [HI]);
	assert.equal(first.stopReason, "toolUse");
	assert.deepEqual(textOf(first), ["Let me look."], "text written before the call precedes it");
	const [toolCall] = toolCallsOf(first);
	assert.ok(toolCall);
	assert.equal(toolCall.name, "read");
	assert.deepEqual(toolCall.arguments, { path: "a" }, "the arguments are the ones the tool received, without agy's summary");

	const second = await runTurn(streamFunction, [HI, first, toToolResult(toolCall, "contents of a")]);
	assert.equal(second.stopReason, "stop");
	assert.deepEqual(textOf(second), ["result: contents of a"]);
	assert.equal(calls.length, 1, "one process served both requests");

	const recorded = calls[0]!.recorded();
	assert.deepEqual(recorded.permissions, [{ name: "mcp_learnharness_read", allowed: true }]);
	const [server] = recorded.session?.mcpServers ?? [];
	assert.equal(server?.name, "learnharness");
	assert.match(server?.args[0] ?? "", /scripts\/cli-mcp-proxy\.cjs$/);
	assert.deepEqual(server?.env.map((entry) => entry.name).sort(), ["LH_TOOL_BRIDGE_TOKEN", "LH_TOOL_BRIDGE_URL"]);
	await assertCleanedUp(calls[0]!);
});

test("several calls made at once are one message, answered together", async (t) => {
	const { run, calls } = createFakeRun(t, [{ fake: "calls", calls: [{ name: "read", arguments: { path: "a" } }, { name: "read", arguments: { path: "b" } }] }, { fake: "say-result" }, END]);
	const streamFunction = createAgyCliStreamFunction(run);

	const first = await runTurn(streamFunction, [HI]);
	const toolCalls = toolCallsOf(first);
	assert.deepEqual(toolCalls.map((toolCall) => String(toolCall.arguments.path)).sort(), ["a", "b"]);
	const second = await runTurn(streamFunction, [HI, first, ...toolCalls.map((toolCall) => toToolResult(toolCall, `got ${String(toolCall.arguments.path)}`))]);
	assert.equal(second.stopReason, "stop");
	assert.equal(calls.length, 1);
});

test("what agy writes while a call is waiting is not part of the reply", async (t) => {
	const { run } = createFakeRun(t, [{ fake: "chatter", name: "read", arguments: { path: "a" }, text: "Still waiting." }, chunk("Final answer."), END]);
	const streamFunction = createAgyCliStreamFunction(run);
	const first = await runTurn(streamFunction, [HI]);
	const [toolCall] = toolCallsOf(first);
	assert.ok(toolCall);
	await sleep(500);
	const second = await runTurn(streamFunction, [HI, first, toToolResult(toolCall, "A")]);
	assert.deepEqual(textOf(second), ["Final answer."]);
});

test("agy's own tools are refused before they run, and the turn says so", async (t) => {
	const { run, calls } = createFakeRun(t, [chunk("Checking."), { fake: "native", name: "run_command" }, END]);
	const events = await collectEvents(createAgyCliStreamFunction(run)(getModel(), context([HI]), { sessionId: SESSION_ID }));
	const last = events.at(-1);
	assert.ok(last?.type === "error" && last.reason === "error");
	assert.equal(last.error.errorMessage, "agy asked to use its own run command tool, which LearnHarness does not allow");
	await assertCleanedUp(calls[0]!);
	assert.deepEqual(calls[0]!.recorded().permissions.filter((entry) => entry.allowed), [], "permission was never given");
});

test("a waiting process is retired before agy's own three-minute limit, and the result replays", async (t) => {
	const previous = agyHoldLimitMs.current;
	agyHoldLimitMs.current = 150;
	t.after(() => { agyHoldLimitMs.current = previous; });
	const { run, calls } = createFakeRun(t, [call("read", { path: "a" }), { fake: "hold" }], [chunk("Replayed."), END]);
	const streamFunction = createAgyCliStreamFunction(run);

	const first = await runTurn(streamFunction, [HI]);
	const [toolCall] = toolCallsOf(first);
	assert.ok(toolCall);
	await assertCleanedUp(calls[0]!);

	const second = await runTurn(streamFunction, [HI, first, toToolResult(toolCall, "contents of a")]);
	assert.equal(second.stopReason, "stop");
	assert.deepEqual(textOf(second), ["Replayed."]);
	assert.equal(calls.length, 2);
	assert.deepEqual(calls[1]!.recorded().prompt?.prompt, [{ type: "text", text: '[user]\nhi\n\n[tool call read] {"path":"a"}\n\n[tool result read]\ncontents of a' }]);
});

test("a call agy gave up on is reported with agy's reason", async (t) => {
	const { run } = createFakeRun(t, [{ fake: "tool-timeout", name: "read", ask: false }, chunk("I could not ask."), END]);
	const message = await runTurn(createAgyCliStreamFunction(run), [HI]);
	assert.equal(message.stopReason, "error");
	assert.equal(message.errorMessage, 'agy could not complete the read tool call: MCP tool call to server "learnharness" timed out after 3m0s: context deadline exceeded');
});

test("agy's own errors are the turn's error", async (t) => {
	const refused = createFakeRun(t, [{ fake: "refuse-session", message: "Authentication required" }]);
	const first = await runTurn(createAgyCliStreamFunction(refused.run), [HI]);
	assert.equal(first.stopReason, "error");
	assert.equal(first.errorMessage, "Authentication required");

	const failed = createFakeRun(t, [{ fake: "fail", message: "You have reached your quota limit." }]);
	assert.equal((await runTurn(createAgyCliStreamFunction(failed.run), [HI])).errorMessage, "You have reached your quota limit.");

	const stopped = createFakeRun(t, [{ fake: "end", stopReason: "refusal" }]);
	assert.equal((await runTurn(createAgyCliStreamFunction(stopped.run), [HI])).errorMessage, "The model refused to complete the request");

	const cut = createFakeRun(t, [chunk("Half an ans"), { fake: "end", stopReason: "max_tokens" }]);
	assert.equal((await runTurn(createAgyCliStreamFunction(cut.run), [HI])).stopReason, "length");
});

test("an exit before the turn completes reports the code and the last stderr line", async (t) => {
	const { run, calls } = createFakeRun(t, [{ fake: "exit", code: 3, stderr: "warming up\nError: not logged in\n" }]);
	const message = await runTurn(createAgyCliStreamFunction(run), [HI]);
	assert.equal(message.stopReason, "error");
	assert.equal(message.errorMessage, "agy exited with code 3: Error: not logged in");
	await assertCleanedUp(calls[0]!);
});

test("agy dying while a call is held is reported on the next request, and nothing is left behind", async (t) => {
	const { run, calls } = createFakeRun(t, [call("read", { path: "a" }), { fake: "hold" }]);
	const streamFunction = createAgyCliStreamFunction(run);
	const first = await runTurn(streamFunction, [HI]);
	const [toolCall] = toolCallsOf(first);
	assert.ok(toolCall);

	calls[0]!.child.kill("SIGKILL");
	await assertCleanedUp(calls[0]!);

	const second = await runTurn(streamFunction, [HI, first, toToolResult(toolCall, "A")]);
	assert.equal(second.stopReason, "error");
	assert.equal(second.errorMessage, "agy withdrew a tool call that was waiting for its result");
	assert.equal(calls.length, 1);
});

test("a worker run keeps the parked process when its request ends", async (t) => {
	const { run, calls } = createFakeRun(t, [call("read", { path: "a" }), { fake: "say-result" }, END]);
	const models = createModels();
	models.setProvider(createAgyCliProvider(createAgyCliStreamFunction(run)));
	const scope = createWorkerRequestScope(models.streamSimple.bind(models)); // The production engine's lazy forwarding.
	t.after(() => scope.close());

	const first = await collectEvents(scope.streamFn(getModel(), context([HI]), { sessionId: SESSION_ID }));
	const done = first.at(-1);
	assert.ok(done?.type === "done" && done.reason === "toolUse");
	const [toolCall] = toolCallsOf(done.message);
	assert.ok(toolCall);
	await sleep(200);
	assert.equal(calls[0]!.child.exitCode, null, "the parked process survived its request");

	const second = await scope.streamFn(getModel(), context([HI, done.message, toToolResult(toolCall, "worker result")]), { sessionId: SESSION_ID }).result();
	assert.deepEqual(textOf(second), ["result: worker result"]);
	assert.equal(calls.length, 1);
});

test("abort stops agy and everything it started", async (t) => {
	const { run, calls } = createFakeRun(t, [call("read", { path: "a" }), { fake: "hold" }]);
	const controller = new AbortController();
	const first = await createAgyCliStreamFunction(run)(getModel(), context([HI]), { sessionId: SESSION_ID, signal: controller.signal }).result();
	assert.equal(first.stopReason, "toolUse");
	const proxyPid = Number(readFileSync(calls[0]!.proxyPidFile, "utf8"));
	assert.ok(isAlive(proxyPid));

	controller.abort();
	await assertCleanedUp(calls[0]!);
	assert.equal(calls[0]!.child.signalCode, "SIGKILL");
});

test("an already aborted request never starts a process; a missing agy is reported", async (t) => {
	const { run, calls } = createFakeRun(t, [chunk("never"), END]);
	assert.equal((await runTurn(createAgyCliStreamFunction(run), [HI], { signal: AbortSignal.abort() })).stopReason, "aborted");
	assert.equal(calls.length, 0);

	const missing = await runTurn(createAgyCliStreamFunction(createAgyLauncher({ findBinary: () => null })), [HI]);
	assert.equal(missing.stopReason, "error");
	assert.equal(missing.errorMessage, AgyCliError.NotFound);
});
