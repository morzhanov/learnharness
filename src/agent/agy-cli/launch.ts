import { spawn, type ChildProcess } from "node:child_process";

import { getAgyBinary } from "./installation.ts";

type RunOptions = { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal };

/** Starts `agy acp`, the Agent Client Protocol server on stdio. null means agy is not installed. */
export type RunAgy = (options: RunOptions) => ChildProcess | null | Promise<ChildProcess | null>;

/** Injectable seams keep all verification offline; production uses the installed agy. */
export function createAgyLauncher({
	findBinary = getAgyBinary,
	spawnProcess = spawn,
}: {
	findBinary?: () => string | null;
	spawnProcess?: typeof spawn;
} = {}): RunAgy {
	return (options) => {
		const binary = findBinary();
		if (!binary) return null;
		return spawnProcess(binary, ["acp"], { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"] });
	};
}
