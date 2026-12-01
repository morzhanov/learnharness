#!/usr/bin/env node
/**
 * cli-mcp-proxy — the stdio MCP server a coding CLI (codex, agy) launches to
 * reach LearnHarness's tools (src/agent/cli-bridge/tool-bridge.ts).
 *
 * A dumb forwarder: it speaks newline-delimited JSON-RPC (the MCP stdio
 * transport) to the CLI and turns `tools/list` and `tools/call` into requests to
 * the loopback bridge the running LearnHarness server opened for this one
 * model process. Every tool still executes inside LearnHarness; this process
 * sees only names, arguments and results.
 *
 * Calls are served concurrently and may answer out of order (JSON-RPC ids keep
 * them matched): a question tool holds its call until the learner answers, and
 * must not block a sibling call behind it.
 *
 * Configured through the environment by the bridge:
 *   LH_TOOL_BRIDGE_URL    http://127.0.0.1:<port>
 *   LH_TOOL_BRIDGE_TOKEN  bearer token for that one bridge
 */
"use strict";

const http = require("node:http");
const readline = require("node:readline");

const PROTOCOL_VERSION = "2025-06-18";
const base = process.env.LH_TOOL_BRIDGE_URL ?? "";
const token = process.env.LH_TOOL_BRIDGE_TOKEN ?? "";

function bridge(method, pathname, body) {
	return new Promise((resolve, reject) => {
		const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
		const request = http.request(new URL(pathname, base), {
			method,
			headers: {
				Authorization: `Bearer ${token}`,
				...(payload ? { "Content-Type": "application/json", "Content-Length": payload.length } : {}),
			},
		}, (response) => {
			const chunks = [];
			response.on("data", (chunk) => chunks.push(chunk));
			response.on("error", reject);
			response.on("end", () => {
				if (response.statusCode !== 200) {
					reject(new Error(`the LearnHarness tool bridge answered ${response.statusCode}`));
					return;
				}
				try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
				catch (error) { reject(error); }
			});
		});
		request.on("error", reject);
		request.end(payload);
	});
}

// One whole frame per write, so concurrent answers never interleave.
function send(message) {
	process.stdout.write(`${JSON.stringify(message)}\n`);
}

// The CLI closing the pipe mid-answer is the end of this process, not an error.
process.stdout.on("error", () => process.exit(0));

async function handle(message) {
	const id = message.id;
	const params = message.params ?? {};
	switch (message.method) {
		case "initialize":
			send({ jsonrpc: "2.0", id, result: {
				protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : PROTOCOL_VERSION,
				capabilities: { tools: {} },
				serverInfo: { name: "learnharness", version: "1.0.0" },
			} });
			return;
		case "ping":
			send({ jsonrpc: "2.0", id, result: {} });
			return;
		case "tools/list":
			try { send({ jsonrpc: "2.0", id, result: { tools: (await bridge("GET", "/tools")).tools } }); }
			catch (error) { send({ jsonrpc: "2.0", id, error: { code: -32603, message: `failed to list tools: ${error.message}` } }); }
			return;
		case "tools/call": {
			if (typeof params.name !== "string" || !params.name) {
				send({ jsonrpc: "2.0", id, error: { code: -32602, message: "missing tool name" } });
				return;
			}
			// A failed call is a tool error the model can react to, not a
			// protocol error.
			let result;
			try { result = await bridge("POST", "/call", { name: params.name, arguments: params.arguments ?? {} }); }
			catch (error) { result = { content: [{ type: "text", text: `tool call failed: ${error.message}` }], isError: true }; }
			send({ jsonrpc: "2.0", id, result });
			return;
		}
		default:
			send({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${message.method}` } });
	}
}

readline.createInterface({ input: process.stdin })
	.on("line", (line) => {
		let message;
		try { message = JSON.parse(line); } catch { return; }
		// Notifications carry no id and are never answered.
		if (message === null || typeof message !== "object" || message.id === undefined || message.id === null) return;
		handle(message).catch(() => {});
	})
	// The CLI is gone, so no answer can reach it. Leaving at once drops the calls
	// still held at the bridge, which is how LearnHarness learns they were
	// withdrawn; waiting for them instead would keep this process, and the
	// pipes it inherited, alive for as long as a learner takes to answer.
	.on("close", () => process.exit(0));
