/**
 * Codex CLI provider pieces that need no process: the `codex exec --json` line
 * parser, the prompt built for agent-exec, installation checks, and the
 * process-tree walk.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { Message } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";

import { parseCodexLine } from "../src/agent/codex-cli/events.ts";
import { agentExecSupportsCodexTools, inspectCodexCliInstallation } from "../src/agent/codex-cli/installation.ts";
import { descendantsOf, parseStatPpid } from "../src/agent/cli-bridge/process-tree.ts";
import { toCodexPrompt } from "../src/agent/codex-cli/prompt.ts";
import { codexCliModels, parseCodexModelsCache } from "../src/agent/codex-cli/provider.ts";
import { CODEX_CLI_PROVIDER } from "../src/core/contracts/codex-cli.ts";
import { isCliProvider } from "../src/core/contracts/cli-providers.ts";

const line = (event: object) => JSON.stringify(event);

test("parser: the events a turn is made of", () => {
	assert.deepEqual(parseCodexLine(line({ type: "item.completed", item: { id: "item_0", type: "agent_message", text: "Hi." } })), { type: "text", text: "Hi." });
	assert.deepEqual(
		parseCodexLine(line({ type: "item.started", item: { id: "item_1", type: "mcp_tool_call", server: "learnharness", tool: "probe", arguments: { question: "?" }, result: null, error: null, status: "in_progress" } })),
		{ type: "toolStarted", server: "learnharness", tool: "probe", arguments: { question: "?" } },
	);
	assert.deepEqual(
		parseCodexLine(line({ type: "item.completed", item: { type: "mcp_tool_call", server: "learnharness", tool: "probe", status: "failed", error: { message: "timed out awaiting tools/call after 300s" } } })),
		{ type: "toolFailed", server: "learnharness", tool: "probe", message: "timed out awaiting tools/call after 300s" },
	);
	// codex's input_tokens includes the cached subset; pi counts them apart.
	assert.deepEqual(
		parseCodexLine(line({ type: "turn.completed", usage: { input_tokens: 18255, cached_input_tokens: 12928, cache_write_input_tokens: 0, output_tokens: 27, reasoning_output_tokens: 0 } })),
		{ type: "completed", usage: { input: 5327, output: 27, cacheRead: 12928, cacheWrite: 0 } },
	);
	assert.deepEqual(parseCodexLine(line({ type: "turn.failed", error: { message: "usage limit" } })), { type: "failed", message: "usage limit" });
	assert.deepEqual(parseCodexLine(line({ type: "error", message: "stream disconnected" })), { type: "failed", message: "stream disconnected" });
});

test("parser: codex's own tools are named, at the moment they start", () => {
	for (const kind of ["command_execution", "file_change", "web_search", "collab_tool_call"]) {
		assert.deepEqual(parseCodexLine(line({ type: "item.started", item: { type: kind } })), { type: "nativeTool", kind });
		assert.equal(parseCodexLine(line({ type: "item.completed", item: { type: kind } })), null, "reported once");
	}
});

test("parser: everything else is ignored, never an error", () => {
	for (const ignored of [
		line({ type: "thread.started", thread_id: "t" }),
		line({ type: "turn.started" }),
		line({ type: "item.completed", item: { type: "reasoning", text: "thinking" } }),
		line({ type: "item.updated", item: { type: "todo_list", items: [] } }),
		line({ type: "item.completed", item: { type: "mcp_tool_call", server: "learnharness", tool: "probe", status: "completed" } }),
		line({ type: "item.completed", item: { type: "agent_message", text: "" } }),
		line({ type: "some.future.event" }),
		"Reading additional input from stdin...",
		"[1, 2]",
		"",
	]) assert.equal(parseCodexLine(ignored), null, ignored);
});

test("prompt: instructions are fenced, a lone message is unlabelled, history is a labelled replay", () => {
	const hi: Message = { role: "user", content: "hi", timestamp: 0 };
	const single = toCodexPrompt(normalizeContext({ systemPrompt: "You are a tutor.", messages: [hi], tools: [] }).messages);
	assert.equal(single.prompt, "hi");
	assert.match(single.systemPrompt, /^You are the model behind LearnHarness/);
	assert.match(single.systemPrompt, /Do not run shell commands/);
	assert.ok(single.systemPrompt.endsWith("---\n\nYou are a tutor."));

	const withImage: Message = { role: "user", content: [{ type: "text", text: "what is this?" }, { type: "image", data: "AAAA", mimeType: "image/png" }], timestamp: 0 };
	const replay = toCodexPrompt(normalizeContext({ messages: [hi, { ...hi, content: "again" }, withImage] }).messages);
	assert.equal(replay.prompt, "[user]\nhi\n\n[user]\nagain\n\n[user]\nwhat is this?\n\n[image omitted: this model reads text only]");
	assert.doesNotMatch(replay.prompt, /AAAA/);
});

test("installation: agent-exec must exist and carry MCP tools to codex", async () => {
	const withFlag = async () => "Options:\n      --mcp-tool-timeout <MCP_TOOL_TIMEOUT>\n";
	const withoutFlag = async () => "Options:\n      --mcp-config <MCP_CONFIG>\n";
	assert.deepEqual(await inspectCodexCliInstallation(() => null, () => null, withFlag), { agentExec: "not-found", codex: "not-found" });
	assert.deepEqual(await inspectCodexCliInstallation(() => "/x/new/agent-exec", () => "/x/codex", withFlag), { agentExec: "ready", codex: "found" });
	assert.deepEqual(await inspectCodexCliInstallation(() => "/x/old/agent-exec", () => null, withoutFlag), { agentExec: "update-required", codex: "not-found" });
	assert.equal(await agentExecSupportsCodexTools("/x/broken/agent-exec", async () => { throw new Error("spawn failed"); }), false);
});

test("process tree: descendants come from one /proc snapshot, parents first", () => {
	assert.equal(parseStatPpid("4242 (codex) S 4100 4242 4242 0 -1"), 4100);
	assert.equal(parseStatPpid("77 (tmux: server (x)) S 1 77 77 0 -1"), 1, "comm may contain spaces and parentheses");
	assert.equal(parseStatPpid("garbage"), null);
	// agent-exec(10) -> codex(11) -> proxy(12); 20 is unrelated.
	const parents = new Map([[10, 1], [11, 10], [12, 11], [13, 10], [20, 1]]);
	assert.deepEqual(descendantsOf(10, parents), [10, 11, 13, 12]);
	assert.deepEqual(descendantsOf(99, parents), [99]);
});

test("models: codex's own list, as its picker shows it, behind `default`", () => {
	const cache = { fetched_at: "2026-12-01T00:00:00Z", models: [
		{ slug: "gpt-6.2-sol", display_name: "GPT-6.2-Sol", visibility: "list", context_window: 500000 },
		{ slug: "gpt-reserve", display_name: "GPT-Reserve", visibility: "hide" },
		{ slug: "gpt-6-luna", display_name: "  ", visibility: "list" },
		{ slug: "gpt-6.2-sol", display_name: "Duplicate", visibility: "list" },
		{ slug: "default", display_name: "Shadows the built-in entry", visibility: "list" },
		{ slug: "--model", display_name: "Not an id", visibility: "list" },
		{ slug: 7, visibility: "list" },
		null,
	] };
	assert.deepEqual(parseCodexModelsCache(cache), [{ id: "gpt-6.2-sol", name: "GPT-6.2-Sol" }, { id: "gpt-6-luna", name: "gpt-6-luna" }]);
	for (const unexpected of [null, undefined, "text", [], {}, { models: "none" }]) assert.deepEqual(parseCodexModelsCache(unexpected), []);

	assert.deepEqual(codexCliModels(() => parseCodexModelsCache(cache)).map((model) => [model.id, model.name]),
		[["default", "Codex default"], ["gpt-6.2-sol", "GPT-6.2-Sol"], ["gpt-6-luna", "gpt-6-luna"]]);
	assert.deepEqual(codexCliModels(() => []).map((model) => model.id), ["default"], "no cache, no guessed ids");
});

test("provider: text-only models with no price and no thinking level to pick", () => {
	assert.equal(codexCliModels()[0]?.id, "default");
	for (const model of codexCliModels()) {
		assert.equal(model.provider, CODEX_CLI_PROVIDER);
		assert.deepEqual(model.input, ["text"]);
		assert.equal(model.reasoning, false);
		assert.deepEqual(model.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
	}
	assert.ok(isCliProvider("codex-cli") && isCliProvider("claude-code"));
	assert.ok(!isCliProvider("openai") && !isCliProvider("chatgpt"));
});
