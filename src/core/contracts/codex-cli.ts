export const CODEX_CLI_PROVIDER = "codex-cli";

/** Installation only. Never an authentication, quota, or billing verdict. */
export interface CodexCliStatus {
	/** agent-exec launches codex. "update-required": it is too old to hand
	 *  codex LearnHarness's tools (no `--mcp-tool-timeout`). */
	agentExec: "not-found" | "update-required" | "ready";
	codex: "not-found" | "found";
}
