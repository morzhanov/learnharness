import { CLAUDE_CODE_PROVIDER } from "./claude-code.ts";

export const CODEX_CLI_PROVIDER = "codex-cli";

/** Installation only. Never an authentication, quota, or billing verdict. */
export interface CodexCliStatus {
	/** agent-exec launches codex. "update-required": it is too old to hand
	 *  codex LearnHarness's tools (no `--mcp-tool-timeout`). */
	agentExec: "not-found" | "update-required" | "ready";
	codex: "not-found" | "found";
}

/** Providers that run through a CLI the user installed and signed in to. That
 *  CLI owns authentication, routing and billing, so LearnHarness prices none of
 *  them and never treats their usage as free. */
export function isCliProvider(provider: string): boolean {
	return provider === CLAUDE_CODE_PROVIDER || provider === CODEX_CLI_PROVIDER;
}
