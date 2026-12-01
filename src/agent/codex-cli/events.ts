import type { JsonObject } from "@earendil-works/pi-ai";

export type CodexUsage = { input: number; output: number; cacheRead: number; cacheWrite: number };

export type CodexEvent =
	| { type: "text"; text: string }
	/** codex has dispatched a call to an MCP server: the streamed side of a tool call. */
	| { type: "toolStarted"; server: string; tool: string; arguments: JsonObject }
	/** codex reports that an MCP call did not complete. */
	| { type: "toolFailed"; server: string; tool: string; message: string }
	/** codex used a tool of its own — a shell command, a file edit, a web search. */
	| { type: "nativeTool"; kind: string }
	| { type: "completed"; usage: CodexUsage }
	| { type: "failed"; message: string };

/** Item types that mean codex acted outside LearnHarness's tools. */
const NATIVE_TOOL_ITEMS = new Set(["command_execution", "file_change", "web_search", "collab_tool_call"]);

function asObject(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function asString(value: unknown): string {
	return typeof value === "string" ? value : "";
}

function count(value: unknown): number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function errorMessage(value: unknown): string {
	const object = asObject(value);
	if (!object) return asString(value);
	return asString(object.message) || asString(asObject(object.error)?.message) || asString(object.error);
}

/** codex's `input_tokens` already includes its `cached_input_tokens` subset. */
function toUsage(value: unknown): CodexUsage {
	const usage = asObject(value) ?? {};
	const cacheRead = count(usage.cached_input_tokens);
	return {
		input: Math.max(0, count(usage.input_tokens) - cacheRead),
		output: count(usage.output_tokens),
		cacheRead,
		cacheWrite: count(usage.cache_write_input_tokens),
	};
}

/**
 * One line of `codex exec --json`, as agent-exec passes it through.
 *
 * Deliberately narrow: only what a turn needs is recognised, and anything else
 * — reasoning summaries, plan updates, event kinds a newer codex adds — is
 * ignored rather than treated as an error.
 */
export function parseCodexLine(line: string): CodexEvent | null {
	let parsed: unknown;
	try { parsed = JSON.parse(line); } catch { return null; }
	const event = asObject(parsed);
	if (!event) return null;

	switch (event.type) {
		case "item.started":
		case "item.completed": {
			const item = asObject(event.item);
			if (!item) return null;
			const kind = asString(item.type);
			if (NATIVE_TOOL_ITEMS.has(kind)) return event.type === "item.started" ? { type: "nativeTool", kind } : null;
			if (kind === "mcp_tool_call") {
				const server = asString(item.server);
				const tool = asString(item.tool);
				if (event.type === "item.started") return { type: "toolStarted", server, tool, arguments: (asObject(item.arguments) ?? {}) as JsonObject };
				return item.status === "failed" ? { type: "toolFailed", server, tool, message: errorMessage(item.error) || "the call failed" } : null;
			}
			if (event.type !== "item.completed") return null;
			if (kind === "agent_message") return asString(item.text) ? { type: "text", text: asString(item.text) } : null;
			if (kind === "error") return { type: "failed", message: errorMessage(item) || "codex reported an error" };
			return null;
		}
		case "turn.completed":
			return { type: "completed", usage: toUsage(event.usage) };
		case "turn.failed":
			return { type: "failed", message: errorMessage(event.error) || "codex could not complete the turn" };
		case "error":
			return { type: "failed", message: errorMessage(event) || "codex reported an error" };
		default:
			return null;
	}
}
