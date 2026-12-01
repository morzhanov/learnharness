#!/usr/bin/env node
/**
 * Stands in for `agent-exec --provider codex` in tests/codex-cli-stream.test.ts.
 *
 * It replays a scenario (FAKE_AGENT_EXEC_SCENARIO, one JSON step per line) as
 * `codex exec --json` output, and reaches LearnHarness's tools the way codex
 * does: by launching the MCP server named in `--mcp-config` and speaking
 * JSON-RPC to it over stdio. So the real proxy and the real bridge run.
 *
 * A step is either a codex event, printed as it is, or a `{fake: …}` directive:
 *   tools                         list the tools, report their names as a message
 *   call {name, arguments, announce?}   announce and make one tool call, wait for it
 *   calls {calls: […]}            announce several calls and make them at once
 *   chatter {name, arguments, text}     write a message while a call is waiting
 *   say-result                    report the last tool result as a message
 *   hold                          stay alive, doing nothing
 *   exit {code, stderr}           stop with this exit code
 */
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const steps = readFileSync(process.env.FAKE_AGENT_EXEC_SCENARIO, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);

let proxy;
let server = "";
let nextId = 1;
let lastResult = "";
let items = 0;
const waiting = new Map();

function rpc(method, params) {
	const id = nextId++;
	return new Promise((resolve) => {
		waiting.set(id, resolve);
		proxy.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
	});
}

async function connect() {
	if (proxy) return;
	const config = JSON.parse(readFileSync(flag("--mcp-config"), "utf8"));
	const [name, definition] = Object.entries(config.mcpServers)[0];
	server = name;
	proxy = spawn(definition.command, definition.args ?? [], { env: { ...process.env, ...definition.env }, stdio: ["pipe", "pipe", "inherit"] });
	if (process.env.FAKE_AGENT_EXEC_PIDFILE) writeFileSync(process.env.FAKE_AGENT_EXEC_PIDFILE, String(proxy.pid));
	createInterface({ input: proxy.stdout }).on("line", (line) => {
		const message = JSON.parse(line);
		waiting.get(message.id)?.(message);
		waiting.delete(message.id);
	});
	await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-codex", version: "0" } });
	proxy.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
}

function toolItem(call, status, extra = {}) {
	return { id: call.item, type: "mcp_tool_call", server: call.server ?? server, tool: call.name, arguments: call.arguments ?? {}, result: null, error: null, status, ...extra };
}

async function callTool(call) {
	const response = await rpc("tools/call", { name: call.name, arguments: call.arguments ?? {} });
	const result = response.result ?? { content: [{ type: "text", text: response.error?.message ?? "" }], isError: true };
	lastResult = result.content.map((block) => block.text ?? `<${block.type}>`).join("\n");
	emit({ type: "item.completed", item: toolItem(call, "completed", { result }) });
}

function announce(call) {
	call.item = `item_${items++}`;
	if (call.announce !== false) emit({ type: "item.started", item: toolItem(call, "in_progress") });
}

function message(text) {
	emit({ type: "item.completed", item: { id: `item_${items++}`, type: "agent_message", text } });
}

for (const step of steps) {
	switch (step.fake) {
		case undefined:
			emit(step);
			break;
		case "tools": {
			await connect();
			const listed = await rpc("tools/list", {});
			message(`tools: ${listed.result.tools.map((tool) => tool.name).join(",")}`);
			break;
		}
		case "call":
			await connect();
			announce(step);
			await callTool(step);
			break;
		case "calls":
			await connect();
			for (const call of step.calls) announce(call);
			await Promise.all(step.calls.map(callTool));
			break;
		case "chatter": {
			await connect();
			announce(step);
			const pending = callTool(step);
			// Long enough for the call to reach the bridge and be admitted first.
			await new Promise((resolve) => setTimeout(resolve, 300));
			message(step.text);
			await pending;
			break;
		}
		case "say-result":
			message(`result: ${lastResult}`);
			break;
		case "hold":
			setInterval(() => {}, 1 << 30);
			await new Promise(() => {});
			break;
		case "exit":
			if (step.stderr) process.stderr.write(step.stderr);
			process.exit(step.code);
	}
}
proxy?.stdin.end();
process.exit(0);
