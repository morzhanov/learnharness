import type { Message, Tool } from "@earendil-works/pi-ai";

import { BRIDGE_SERVER_NAME } from "../cli-bridge/constants.ts";
import { toCliInput, withPreamble } from "../cli-bridge/prompt.ts";

export type CodexPrompt = { systemPrompt: string; prompt: string; tools: Tool[] };

/**
 * agent-exec takes one prompt string and has no system-prompt channel for
 * codex, so the conversation goes in as text and LearnHarness's instructions
 * open the task. An image cannot travel that way and is replaced by a note.
 */
export function toCodexPrompt(messages: Message[]): CodexPrompt {
	const input = toCliInput(messages);
	return {
		systemPrompt: withPreamble(input.systemPrompt, `the \`${BRIDGE_SERVER_NAME}\` MCP tools`),
		prompt: input.content.map((block) => block.type === "text" ? block.text : "[image omitted: this model reads text only]").join("\n\n"),
		tools: input.tools,
	};
}
