#!/usr/bin/env node
/**
 * Stands in for `agy acp` in tests/agy-cli-stream.test.ts: an Agent Client
 * Protocol agent on stdio, replaying a scenario (FAKE_AGY_SCENARIO, one JSON
 * step per line) once it is prompted.
 *
 * It reaches LearnHarness's tools the way agy does: it launches the MCP server
 * the session was given and speaks JSON-RPC to it over stdio, after asking the
 * client's permission for each call. So the real proxy and bridge run.
 *
 * Everything the client sent is written to FAKE_AGY_RECORD as JSON.
 *
 * Steps:
 *   chunk {text}                        a piece of the reply
 *   call {name, arguments, ask?}        announce a LearnHarness tool call, ask permission, make it
 *   calls {calls: […]}                  several at once
 *   native {name}                       ask permission for one of agy's own tools
 *   chatter {name, arguments, text}     write while a call is waiting
 *   say-result                          the last tool result, as a piece of the reply
 *   tool-timeout {name}                 report a call as given up on, as agy does after three minutes
 *   end {stopReason?, usage?}           answer the prompt
 *   fail {message}                      answer the prompt with an error
 *   hold                                stay alive, doing nothing
 *   exit {code, stderr}                 stop with this exit code
 * A scenario may start with {fake: "refuse-session", message} to fail session/new.
 */
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const steps = readFileSync(process.env.FAKE_AGY_SCENARIO, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
const record = { argv: process.argv.slice(2), cwd: process.cwd(), permissions: [] };
const save = () => { if (process.env.FAKE_AGY_RECORD) writeFileSync(process.env.FAKE_AGY_RECORD, JSON.stringify(record)); };
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const SESSION = "session-1";

let nextId = 1;
const waiting = new Map();
/** A request of ours to the client. */
function ask(method, params) {
	const id = `agent-${nextId++}`;
	return new Promise((resolve) => { waiting.set(id, resolve); send({ jsonrpc: "2.0", id, method, params }); });
}
const update = (fields) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: SESSION, update: fields } });

let proxy;
let server = "";
let mcpId = 1;
let lastResult = "";
const mcpWaiting = new Map();
function mcp(method, params) {
	const id = mcpId++;
	return new Promise((resolve) => { mcpWaiting.set(id, resolve); proxy.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`); });
}
async function connect(definition) {
	server = definition.name;
	const env = Object.fromEntries(definition.env.map((entry) => [entry.name, entry.value]));
	proxy = spawn(definition.command, definition.args ?? [], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "inherit"] });
	if (process.env.FAKE_AGY_PIDFILE) writeFileSync(process.env.FAKE_AGY_PIDFILE, String(proxy.pid));
	createInterface({ input: proxy.stdout }).on("line", (line) => {
		const message = JSON.parse(line);
		mcpWaiting.get(message.id)?.(message);
		mcpWaiting.delete(message.id);
	});
	await mcp("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-agy", version: "0" } });
	proxy.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
}

let calls = 0;
function toolFields(call, status, extra = {}) {
	// agy reports the arguments with a summary of its own added.
	const rawInput = { ...(call.arguments ?? {}), toolSummary: "summary" };
	return { toolCallId: call.id, name: call.native ? call.name : `mcp_${server}_${call.name}`, args: rawInput, rawInput, status, kind: "other", ...extra };
}
/** Announce a call and ask the client's leave; resolves to whether it was given. */
async function permit(call) {
	call.id = `call_${calls++}`;
	update({ sessionUpdate: "tool_call", ...toolFields(call, "in_progress") });
	if (call.ask === false) return true;
	update({ sessionUpdate: "tool_call_update", ...toolFields(call, "pending") });
	const answer = await ask("session/request_permission", {
		sessionId: SESSION,
		toolCall: { sessionUpdate: "tool_call", ...toolFields(call, "pending") },
		options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }],
	});
	const allowed = answer.result?.outcome?.optionId === "allow";
	record.permissions.push({ name: toolFields(call, "pending").name, allowed });
	save();
	if (!allowed) update({ sessionUpdate: "tool_call_update", ...toolFields(call, "failed") });
	return allowed;
}
async function invoke(call) {
	update({ sessionUpdate: "tool_call_update", ...toolFields(call, "in_progress") });
	const response = await mcp("tools/call", { name: call.name, arguments: call.arguments ?? {} });
	const result = response.result ?? { content: [{ type: "text", text: response.error?.message ?? "" }], isError: true };
	lastResult = result.content.map((block) => block.text ?? `<${block.type}>`).join("\n");
	update({ sessionUpdate: "tool_call_update", ...toolFields(call, "completed", { rawOutput: lastResult }) });
}
const chunk = (text) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });

async function play(promptId) {
	for (const step of steps) {
		switch (step.fake) {
			case "refuse-session": break;
			case "chunk": chunk(step.text); break;
			case "call": if (await permit(step)) await invoke(step); break;
			case "calls": {
				const allowed = [];
				for (const call of step.calls) if (await permit(call)) allowed.push(call);
				await Promise.all(allowed.map(invoke));
				break;
			}
			case "native": await permit({ ...step, native: true }); break;
			case "chatter": {
				if (!await permit(step)) break;
				const pending = invoke(step);
				// Long enough for the call to reach the bridge and be admitted first.
				await new Promise((resolve) => setTimeout(resolve, 300));
				chunk(step.text);
				await pending;
				break;
			}
			case "say-result": chunk(`result: ${lastResult}`); break;
			case "tool-timeout": {
				const call = { ...step };
				await permit(call);
				update({ sessionUpdate: "tool_call_update", ...toolFields(call, "failed", { rawOutput: `MCP tool call to server "${server}" timed out after 3m0s: context deadline exceeded` }) });
				break;
			}
			case "end":
				send({ jsonrpc: "2.0", id: promptId, result: { stopReason: step.stopReason ?? "end_turn", usage: step.usage ?? {} } });
				return;
			case "fail":
				send({ jsonrpc: "2.0", id: promptId, error: { code: -32000, message: step.message } });
				return;
			case "hold":
				setInterval(() => {}, 1 << 30);
				await new Promise(() => {});
				break;
			case "exit":
				if (step.stderr) process.stderr.write(step.stderr);
				process.exit(step.code);
		}
	}
}

createInterface({ input: process.stdin }).on("line", (line) => {
	const message = JSON.parse(line);
	if (message.method === undefined) { waiting.get(message.id)?.(message); waiting.delete(message.id); return; }
	const reply = (result) => send({ jsonrpc: "2.0", id: message.id, result });
	switch (message.method) {
		case "initialize":
			record.initialize = message.params; save();
			reply({ protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } }, agentInfo: { name: "Fake Antigravity", version: "0" } });
			break;
		case "session/new": {
			record.session = message.params; save();
			const refusal = steps.find((step) => step.fake === "refuse-session");
			if (refusal) { send({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: refusal.message } }); break; }
			const [definition] = message.params.mcpServers ?? [];
			(definition ? connect(definition) : Promise.resolve()).then(() => reply({
				sessionId: SESSION,
				models: { currentModelId: "gemini-test-high", availableModels: [{ modelId: "gemini-test-high", name: "Gemini Test (High)" }, { modelId: "gemini-test-low", name: "Gemini Test (Low)" }] },
			}));
			break;
		}
		case "session/set_model":
			record.model = message.params; save();
			reply({});
			break;
		case "session/prompt":
			record.prompt = message.params; save();
			play(message.id);
			break;
		default:
			send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `method not found: ${message.method}` } });
	}
});
