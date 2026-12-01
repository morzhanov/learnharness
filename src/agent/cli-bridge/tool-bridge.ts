import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as path from "node:path";

import type { ImageContent, JsonObject, TextContent, Tool, ToolResultMessage } from "@earendil-works/pi-ai";

import { BRIDGE_SERVER_NAME } from "./constants.ts";

const LOOPBACK_HOST = "127.0.0.1";
const TOKEN_BYTES = 32;
const MAX_CALL_BODY_BYTES = 8 * 1024 * 1024;

export type PendingToolCall = { id: string; name: string; arguments: JsonObject };

type BridgeCallbacks = { onCall(): void; onCancel?(call: PendingToolCall): void };

type BridgeResult = { content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[]; isError: boolean };

/** How a CLI starts the stdio MCP server that leads to a bridge. Each adapter
 *  writes this out in the shape its CLI takes MCP servers in. */
export type BridgeServer = { name: string; command: string; args: string[]; env: Record<string, string> };

export type ToolBridge = {
	server: BridgeServer;
	getPendingToolCalls(): PendingToolCall[];
	resolveToolCall(call: PendingToolCall, result: ToolResultMessage): void;
	close(): Promise<void>;
};

/** Shipped beside the app like scripts/plugin-loader.cjs, outside Next's module graph. */
export function mcpProxyScript(): string {
	return path.join(process.cwd(), "scripts", "cli-mcp-proxy.cjs");
}

function toBridgeContent(block: TextContent | ImageContent): BridgeResult["content"][number] {
	return block.type === "text" ? { type: "text", text: block.text } : { type: "image", data: block.data, mimeType: block.mimeType };
}

function isAuthorized(header: string | undefined, expected: Buffer): boolean {
	if (header === undefined) return false;
	const actual = Buffer.from(header);
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function readBody(request: http.IncomingMessage): Promise<string> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		request.on("data", (chunk: Buffer) => {
			size += chunk.length;
			if (size > MAX_CALL_BODY_BYTES) { reject(new Error("tool call body too large")); request.destroy(); return; }
			chunks.push(chunk);
		});
		request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
		request.on("error", reject);
	});
}

/**
 * A loopback HTTP endpoint for one model process: `GET /tools` lists the tools
 * of this request, `POST /call` holds its answer until pi has executed the
 * tool. Nothing runs here — a call is only queued and handed to the stream,
 * which reports it to pi as the model's tool call.
 */
export async function createToolBridge(tools: Tool[], callbacks: BridgeCallbacks): Promise<ToolBridge> {
	const authorization = `Bearer ${randomBytes(TOKEN_BYTES).toString("hex")}`;
	const expected = Buffer.from(authorization);
	const pending = new Map<PendingToolCall, (result: BridgeResult) => void>();
	const descriptors = tools.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.parameters }));

	const send = (response: http.ServerResponse, status: number, body: unknown) => {
		if (response.writableEnded) return;
		response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
	};

	const call = async (request: http.IncomingMessage, response: http.ServerResponse) => {
		const body = JSON.parse(await readBody(request)) as { name?: unknown; arguments?: unknown };
		if (typeof body.name !== "string" || !tools.some((tool) => tool.name === body.name)) {
			send(response, 400, { error: "not a tool of this request" });
			return;
		}
		const args = body.arguments !== null && typeof body.arguments === "object" && !Array.isArray(body.arguments) ? body.arguments as JsonObject : {};
		const entry: PendingToolCall = { id: `call_${randomUUID()}`, name: body.name, arguments: args };
		pending.set(entry, (result) => {
			pending.delete(entry);
			send(response, 200, result);
		});
		// The proxy going away (codex was killed, or gave up) withdraws the call.
		response.on("close", () => {
			if (pending.delete(entry)) callbacks.onCancel?.(entry);
		});
		callbacks.onCall();
	};

	const server = http.createServer((request, response) => {
		if (!isAuthorized(request.headers.authorization, expected)) { response.writeHead(401).end(); return; }
		if (request.method === "GET" && request.url === "/tools") { send(response, 200, { tools: descriptors }); return; }
		if (request.method === "POST" && request.url === "/call") {
			call(request, response).catch(() => send(response, 400, { error: "invalid tool call" }));
			return;
		}
		response.writeHead(404).end();
	});

	const { port } = await new Promise<AddressInfo>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, LOOPBACK_HOST, () => resolve(server.address() as AddressInfo));
	});

	return {
		server: {
			name: BRIDGE_SERVER_NAME,
			command: process.execPath,
			args: [mcpProxyScript()],
			env: { LH_TOOL_BRIDGE_URL: `http://${LOOPBACK_HOST}:${port}`, LH_TOOL_BRIDGE_TOKEN: authorization.slice("Bearer ".length) },
		},
		getPendingToolCalls: () => [...pending.keys()],
		resolveToolCall: (entry, result) => pending.get(entry)?.({ content: result.content.map(toBridgeContent), isError: result.isError }),
		close: async () => {
			for (const settle of [...pending.values()]) settle({ content: [{ type: "text", text: "LearnHarness tool bridge closed" }], isError: true });
			server.closeAllConnections();
			await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
		},
	};
}
