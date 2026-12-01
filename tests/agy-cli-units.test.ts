/**
 * Antigravity CLI provider pieces that need no process: model discovery, the
 * installation check, and the protocol connection.
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import test from "node:test";

import { createModels } from "@earendil-works/pi-ai";

import { AcpConnection, AcpError } from "../src/agent/agy-cli/acp.ts";
import { inspectAgyCliInstallation } from "../src/agent/agy-cli/installation.ts";
import { agyCliModels, createAgyCliProvider, parseAcpModels, parseAgyModels, refreshAgyModels, resetAgyModels, setAgyModels } from "../src/agent/agy-cli/provider.ts";
import { toAcpMcpServer } from "../src/agent/agy-cli/stream.ts";
import { AGY_CLI_PROVIDER } from "../src/core/contracts/agy-cli.ts";
import { cliProviderName, isCliProvider } from "../src/core/contracts/cli-providers.ts";

test.beforeEach(() => resetAgyModels());

test("models: `agy models` and a session's own list are read the same way", () => {
	const listed = parseAgyModels("gemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-carbon-low\tGemini 4 Carbon (Low)\n\nFetching available models...\ndefault\tShadows the built-in entry\ngemini-4-neon-high\tDuplicate\n--flag\tNot an id\n");
	assert.deepEqual(listed, [{ id: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" }, { id: "gemini-4-carbon-low", name: "Gemini 4 Carbon (Low)" }]);
	assert.deepEqual(parseAgyModels(""), []);

	const session = { sessionId: "s", models: { currentModelId: "a", availableModels: [{ modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" }, { modelId: "x y", name: "bad id" }, { modelId: "plain" }, null] } };
	assert.deepEqual(parseAcpModels(session), [{ id: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" }, { id: "plain", name: "plain" }]);
	for (const unexpected of [null, undefined, {}, { models: {} }, { models: { availableModels: "none" } }]) assert.deepEqual(parseAcpModels(unexpected), []);
});

test("models: only `default` until agy has been asked, then its list; a failed lookup changes nothing", async () => {
	assert.deepEqual(agyCliModels().map((model) => model.id), ["default"]);

	let asked = 0;
	const run = async (_binary: string, args: string[]) => { asked++; assert.deepEqual(args, ["models"]); return "gemini-4-neon-high\tGemini 4 Neon (High)\n"; };
	await Promise.all([refreshAgyModels(() => "/x/agy", run), refreshAgyModels(() => "/x/agy", run)]);
	assert.equal(asked, 1, "asked once per server process");
	assert.deepEqual(agyCliModels().map((model) => [model.id, model.name]), [["default", "agy default"], ["gemini-4-neon-high", "Gemini 4 Neon (High)"]]);

	setAgyModels([]);
	assert.equal(agyCliModels().length, 2, "an empty list is a failed lookup, not news");

	resetAgyModels();
	await refreshAgyModels(() => "/x/agy", async () => { throw new Error("offline"); });
	assert.deepEqual(agyCliModels().map((model) => model.id), ["default"]);
	resetAgyModels();
	await refreshAgyModels(() => null, async () => assert.fail("no binary, nothing to run"));
});

test("provider: models learned later are resolvable, take images, and are never priced", () => {
	const models = createModels();
	models.setProvider(createAgyCliProvider(() => assert.fail("not streamed here")));
	assert.equal(models.getModel(AGY_CLI_PROVIDER, "gemini-4-neon-high"), undefined);
	setAgyModels([{ id: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" }]);
	const model = models.getModel(AGY_CLI_PROVIDER, "gemini-4-neon-high");
	assert.ok(model, "the provider's list is live, not fixed when it was created");
	assert.deepEqual(model.input, ["text", "image"]);
	assert.equal(model.reasoning, false);
	assert.deepEqual(model.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
	assert.ok(isCliProvider("agy-cli") && isCliProvider("codex-cli") && isCliProvider("claude-code") && !isCliProvider("google"));
	assert.deepEqual(["agy-cli", "codex-cli", "claude-code", "openai"].map(cliProviderName), ["Antigravity", "Codex", "Claude Code", "openai"]);
});

test("installation: found or not, with a version only when agy printed a plain one", async () => {
	assert.deepEqual(await inspectAgyCliInstallation(() => null), { state: "not-found", version: null });
	assert.deepEqual(await inspectAgyCliInstallation(() => "/x/agy", async (_binary, args) => { assert.deepEqual(args, ["--version"]); return "1.5.21\n"; }), { state: "found", version: "1.5.21" });
	assert.deepEqual(await inspectAgyCliInstallation(() => "/x/agy", async () => "agy version 1.5.21 (/home/someone/bin/agy)\n"), { state: "found", version: null }, "never arbitrary output or a path");
	assert.deepEqual(await inspectAgyCliInstallation(() => "/x/agy", async () => { throw new Error("spawn failed"); }), { state: "found", version: null });
});

test("session MCP server: the bridge's environment as ACP's name/value list", () => {
	assert.deepEqual(toAcpMcpServer({ name: "learnharness", command: "/usr/bin/node", args: ["/app/scripts/cli-mcp-proxy.cjs"], env: { LH_TOOL_BRIDGE_URL: "http://127.0.0.1:1", LH_TOOL_BRIDGE_TOKEN: "t" } }), {
		name: "learnharness", command: "/usr/bin/node", args: ["/app/scripts/cli-mcp-proxy.cjs"],
		env: [{ name: "LH_TOOL_BRIDGE_URL", value: "http://127.0.0.1:1" }, { name: "LH_TOOL_BRIDGE_TOKEN", value: "t" }],
	});
});

function fakeChild() {
	const stdin = new PassThrough();
	const stdout = new PassThrough();
	const sent: unknown[] = [];
	let buffered = "";
	stdin.on("data", (chunk: Buffer) => {
		buffered += chunk.toString();
		for (let end = buffered.indexOf("\n"); end >= 0; end = buffered.indexOf("\n")) { sent.push(JSON.parse(buffered.slice(0, end))); buffered = buffered.slice(end + 1); }
	});
	const child = Object.assign(new EventEmitter(), { stdin, stdout }) as unknown as ChildProcess;
	const flush = () => new Promise((resolve) => setImmediate(resolve));
	return { child, sent, flush, say: async (message: unknown) => { stdout.write(typeof message === "string" ? `${message}\n` : `${JSON.stringify(message)}\n`); await flush(); } };
}

test("connection: answers, errors, notifications and the agent's own requests", async () => {
	const { child, sent, say, flush } = fakeChild();
	const notifications: [string, unknown][] = [];
	const connection = new AcpConnection(child, {
		onNotification: (method, params) => { notifications.push([method, params]); },
		onRequest: (method, params) => { if (method === "session/request_permission") return { granted: params }; throw new Error(`no ${method}`); },
		onError: () => assert.fail("no handler error expected"),
	});

	const first = connection.request("initialize", { protocolVersion: 1 });
	const second = connection.request("session/new", {});
	await flush();
	assert.deepEqual(sent, [{ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } }, { jsonrpc: "2.0", id: 2, method: "session/new", params: {} }]);
	const refused = assert.rejects(second, (error) => error instanceof AcpError && error.message === "Authentication required" && error.code === -32000);
	await say("a stray log line, not a frame");
	await say({ jsonrpc: "2.0", id: 2, error: { code: -32000, message: "Authentication required" } });
	await say({ jsonrpc: "2.0", id: 1, result: { ok: true } });
	assert.deepEqual(await first, { ok: true });
	await refused;

	await say({ jsonrpc: "2.0", method: "session/update", params: { update: 1 } });
	assert.deepEqual(notifications, [["session/update", { update: 1 }]]);

	await say({ jsonrpc: "2.0", id: "agent-1", method: "session/request_permission", params: { tool: "x" } });
	await say({ jsonrpc: "2.0", id: "agent-2", method: "fs/read_text_file", params: {} });
	await flush();
	assert.deepEqual(sent.slice(2), [
		{ jsonrpc: "2.0", id: "agent-1", result: { granted: { tool: "x" } } },
		{ jsonrpc: "2.0", id: "agent-2", error: { code: -32601, message: "no fs/read_text_file" } },
	]);

	const abandoned = assert.rejects(connection.request("session/prompt", {}), /agy exited/);
	connection.close("agy exited");
	await abandoned;
	await assert.rejects(connection.request("session/prompt", {}), /closed/);
});
