import type { Message, Tool } from "@earendil-works/pi-ai";

import { toClaudeInput } from "../claude-code/transcript.ts";
import { BRIDGE_SERVER_NAME } from "./constants.ts";

/**
 * codex is a coding agent with a system prompt and tools of its own, and
 * agent-exec can only hand it LearnHarness's instructions as the opening of
 * the task. This preamble says what those instructions are and fences codex
 * into the tools LearnHarness gave it.
 */
const PREAMBLE = `You are the model behind LearnHarness, a tutoring application. What follows these rules is your system prompt for this conversation.

Rules for this environment:
- The only tools you may use are the \`${BRIDGE_SERVER_NAME}\` MCP tools. Do not run shell commands, read or write files, search the web, spawn agents, or use any other tool or MCP server. If something would need one, say so in your reply instead.
- A tool call can take a long time to return, for example while a learner answers a question. Wait for its result, and do not write progress updates while you wait.
- When the task is a transcript with [user], [assistant], [tool call] and [tool result] labels, it is the conversation so far. Continue it as the assistant: write only your next reply, without a label.`;

export type CodexPrompt = { systemPrompt: string; prompt: string; tools: Tool[] };

/**
 * agent-exec takes one prompt string, so the conversation goes in as text:
 * a lone user message as it is, anything longer as the same labelled replay
 * the Claude adapter uses when it has no live process to continue.
 */
export function toCodexPrompt(messages: Message[]): CodexPrompt {
	const input = toClaudeInput(messages);
	const prompt = input.userContent
		.map((block) => block.type === "text" ? block.text : "[image omitted: this model reads text only]")
		.join("\n\n");
	return {
		systemPrompt: input.systemPrompt ? `${PREAMBLE}\n\n---\n\n${input.systemPrompt}` : PREAMBLE,
		prompt,
		tools: input.tools,
	};
}
