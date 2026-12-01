import type { Message, Tool } from "@earendil-works/pi-ai";

import { toClaudeInput } from "../claude-code/transcript.ts";

export type CliContentBlock = { type: "text"; text: string } | { type: "image"; mimeType: string; data: string };

export type CliInput = { systemPrompt: string; tools: Tool[]; content: CliContentBlock[] };

/**
 * A request as a coding CLI can take it: the conversation as one user turn —
 * a lone user message as it is, anything longer as the same labelled replay
 * the Claude adapter uses when it has no live process to continue.
 */
export function toCliInput(messages: Message[]): CliInput {
	const input = toClaudeInput(messages);
	return {
		systemPrompt: input.systemPrompt,
		tools: input.tools,
		content: input.userContent.map((block) => block.type === "text" ? block : { type: "image", mimeType: block.source.media_type, data: block.source.data }),
	};
}

/**
 * A coding CLI is an agent with a system prompt and tools of its own, and
 * LearnHarness's instructions reach it as an addition to those. This preamble
 * says what the instructions are and fences the CLI into the tools LearnHarness
 * gave it. `tools` names them the way that CLI shows them to its model.
 */
export function withPreamble(systemPrompt: string, tools: string): string {
	const preamble = `You are the model behind LearnHarness, a tutoring application. What follows these rules is your system prompt for this conversation, and it takes precedence over any earlier description of your role.

Rules for this environment:
- The only tools you may use are ${tools}. Do not run shell commands, read or write files, search the web, spawn agents, or use any other tool or MCP server. If something would need one, say so in your reply instead.
- A tool call can take a long time to return, for example while a learner answers a question. Wait for its result, and do not write progress updates while you wait.
- When the task is a transcript with [user], [assistant], [tool call] and [tool result] labels, it is the conversation so far. Continue it as the assistant: write only your next reply, without a label.`;
	return systemPrompt ? `${preamble}\n\n---\n\n${systemPrompt}` : preamble;
}
