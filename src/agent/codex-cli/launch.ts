import { spawn, type ChildProcess } from "node:child_process";

import { CodexCliError } from "./constants.ts";
import { agentExecSupportsCodexTools, getAgentExecBinary } from "./installation.ts";

export class CodexLaunchError extends Error {}

type RunOptions = { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal };

/** null means agent-exec is not installed. */
export type RunAgentExec = (args: string[], options: RunOptions) => ChildProcess | null | Promise<ChildProcess | null>;

/** Injectable seams keep all verification offline; production uses the installed agent-exec. */
export function createAgentExecLauncher({
	findBinary = getAgentExecBinary,
	supportsCodexTools = agentExecSupportsCodexTools,
	spawnProcess = spawn,
}: {
	findBinary?: () => string | null;
	supportsCodexTools?: (binary: string) => Promise<boolean>;
	spawnProcess?: typeof spawn;
} = {}): RunAgentExec {
	return async (args, options) => {
		if (options.signal?.aborted) throw new CodexLaunchError("Request was aborted");
		const binary = findBinary();
		if (!binary) return null;
		if (!await supportsCodexTools(binary)) throw new CodexLaunchError(CodexCliError.AgentExecOutdated);
		if (options.signal?.aborted) throw new CodexLaunchError("Request was aborted");
		// The prompt travels in files, so stdin stays closed.
		return spawnProcess(binary, args, { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"] });
	};
}
