import { execFile } from "node:child_process";
import * as os from "node:os";
import * as path from "node:path";

import { externalCliEnv } from "../../core/auth-env.ts";
import type { AgyCliStatus } from "../../core/contracts/agy-cli.ts";
import { findOnPath } from "../cli-bridge/binary.ts";

/** agy's self-updater replaces the binary it was started from; a managed
 *  install must not be rewritten behind its manager's back. agy honours only
 *  the value `true`. */
export function agyEnv(): NodeJS.ProcessEnv {
	return { ...externalCliEnv(), AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
}

/** agy is started by absolute path, so the usual install locations count even
 *  when a desktop launch left them off PATH. */
export function getAgyBinary(): string | null {
	return findOnPath("agy", [path.join(os.homedir(), ".local", "bin"), "/usr/local/bin"]);
}

export type RunAgyCommand = (binary: string, args: string[]) => Promise<string>;

/** No shell, no model call, no credential-file inspection. */
export const runAgyCommand: RunAgyCommand = (binary, args) => new Promise((resolve, reject) => {
	execFile(binary, args, {
		cwd: os.tmpdir(), env: agyEnv(), windowsHide: true,
		timeout: 15_000, killSignal: "SIGKILL", maxBuffer: 262_144,
	}, (error, stdout) => error ? reject(error) : resolve(stdout));
});

export async function inspectAgyCliInstallation(
	findBinary: () => string | null = getAgyBinary,
	run: RunAgyCommand = runAgyCommand,
): Promise<AgyCliStatus> {
	const binary = findBinary();
	if (!binary) return { state: "not-found", version: null };
	try {
		// Expose only a version, never arbitrary CLI output or an absolute path.
		const match = /^(\d+\.\d+\.\d+)$/.exec((await run(binary, ["--version"])).trim());
		return { state: "found", version: match?.[1] ?? null };
	} catch {
		return { state: "found", version: null };
	}
}
