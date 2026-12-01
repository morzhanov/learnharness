export { AGY_CLI_PROVIDER } from "../../core/contracts/agy-cli.ts";

export const AGY_CLI_API = "agy-cli-acp";

/** Selecting this model sets none: agy uses its own configured default. */
export const AGY_DEFAULT_MODEL = "default";

export enum AgyCliError {
	NotFound = "agy not found",
}
