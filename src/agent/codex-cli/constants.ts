export { CODEX_CLI_PROVIDER } from "../../core/contracts/codex-cli.ts";

export const CODEX_CLI_API = "codex-cli-agent-exec";

/** The MCP server name codex sees LearnHarness's tools under. */
export const BRIDGE_SERVER_NAME = "learnharness";

/** Selecting this model passes no `--model`: codex uses its own configured default. */
export const CODEX_DEFAULT_MODEL = "default";

export enum CodexCliError {
	AgentExecNotFound = "agent-exec not found",
	AgentExecOutdated = "agent-exec is too old to give codex LearnHarness's tools; update agent-exec",
}
