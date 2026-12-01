import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { externalCliEnv } from "../../core/auth-env.ts";
import type { CodexCliStatus } from "../../core/contracts/codex-cli.ts";

/** The flag that arrived with agent-exec's codex MCP support. Without it
 *  codex refuses every tool call, so an older agent-exec cannot run a lesson. */
const REQUIRED_FLAG = "--mcp-tool-timeout";

function isExecutableFile(filePath: string): boolean {
	try {
		fs.accessSync(filePath, fs.constants.X_OK);
		return fs.statSync(filePath).isFile();
	} catch {
		return false;
	}
}

function findOnPath(name: string, extraDirs: string[] = [], env: NodeJS.ProcessEnv = process.env): string | null {
	const dirs = [...(env.PATH ?? "").split(path.delimiter).filter(Boolean), ...extraDirs];
	for (const dir of dirs) {
		const candidate = path.resolve(dir, name);
		if (isExecutableFile(candidate)) return candidate;
	}
	return null;
}

/** agent-exec is started by absolute path, so the usual install locations
 *  count even when a desktop launch left them off PATH. */
export function getAgentExecBinary(): string | null {
	const home = os.homedir();
	return findOnPath("agent-exec", [path.join(home, ".local", "bin"), path.join(home, ".cargo", "bin"), "/usr/local/bin"]);
}

/** agent-exec starts codex by name, so only PATH counts here. */
export function getCodexBinary(): string | null {
	return findOnPath("codex");
}

export type ReadAgentExecHelp = (binary: string) => Promise<string>;

/** No shell, no model call, no credential-file inspection. */
export const readAgentExecHelp: ReadAgentExecHelp = (binary) => new Promise((resolve, reject) => {
	execFile(binary, ["--help"], {
		cwd: os.tmpdir(), env: externalCliEnv(), windowsHide: true,
		timeout: 5_000, killSignal: "SIGKILL", maxBuffer: 262_144,
	}, (error, stdout) => error ? reject(error) : resolve(stdout));
});

// One `--help` per installed build, not per model request: a rebuilt binary
// has a new mtime and is probed again.
const supportCache = new Map<string, boolean>();

export async function agentExecSupportsCodexTools(binary: string, readHelp: ReadAgentExecHelp = readAgentExecHelp): Promise<boolean> {
	let key = binary;
	try { key = `${binary}:${fs.statSync(binary).mtimeMs}`; } catch { /* probe without caching below */ }
	const cached = supportCache.get(key);
	if (cached !== undefined) return cached;
	let supported = false;
	try { supported = (await readHelp(binary)).includes(REQUIRED_FLAG); } catch { return false; }
	supportCache.set(key, supported);
	return supported;
}

export async function inspectCodexCliInstallation(
	findAgentExec: () => string | null = getAgentExecBinary,
	findCodex: () => string | null = getCodexBinary,
	readHelp: ReadAgentExecHelp = readAgentExecHelp,
): Promise<CodexCliStatus> {
	const codex = findCodex() ? "found" : "not-found";
	const binary = findAgentExec();
	if (!binary) return { agentExec: "not-found", codex };
	return { agentExec: await agentExecSupportsCodexTools(binary, readHelp) ? "ready" : "update-required", codex };
}
