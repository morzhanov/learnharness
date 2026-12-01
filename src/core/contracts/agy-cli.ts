export const AGY_CLI_PROVIDER = "agy-cli";

/** Installation only. Never an authentication, quota, or billing verdict. */
export interface AgyCliStatus {
	state: "not-found" | "found";
	/** `agy --version`, when it printed a plain version. */
	version: string | null;
}
