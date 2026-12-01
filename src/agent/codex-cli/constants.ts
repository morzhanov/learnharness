export { CODEX_CLI_PROVIDER } from "../../core/contracts/codex-cli.ts";

export const CODEX_CLI_API = "codex-cli-agent-exec";

/** Selecting this model passes no `--model`: codex uses its own configured default. */
export const CODEX_DEFAULT_MODEL = "default";

export enum CodexCliError {
	AgentExecNotFound = "agent-exec not found",
	AgentExecOutdated = "agent-exec is too old to give codex LearnHarness's tools; update agent-exec",
}
