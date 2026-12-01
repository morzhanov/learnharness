import * as fs from "node:fs";

/** `pid (comm) state ppid …` — comm may contain spaces and parentheses, so the
 *  fields are read after the last `)`. */
export function parseStatPpid(stat: string): number | null {
	const close = stat.lastIndexOf(")");
	if (close < 0) return null;
	const ppid = Number(stat.slice(close + 1).trim().split(/\s+/)[1]);
	return Number.isSafeInteger(ppid) ? ppid : null;
}

/** `root` and everything descended from it, parents first. */
export function descendantsOf(root: number, parents: ReadonlyMap<number, number>): number[] {
	const children = new Map<number, number[]>();
	for (const [pid, ppid] of parents) children.set(ppid, [...(children.get(ppid) ?? []), pid]);
	const targets = [root];
	for (let index = 0; index < targets.length; index++) {
		for (const child of children.get(targets[index]!) ?? []) {
			if (!targets.includes(child)) targets.push(child);
		}
	}
	return targets;
}

function readParents(): Map<number, number> {
	const parents = new Map<number, number>();
	for (const entry of fs.readdirSync("/proc")) {
		const pid = Number(entry);
		if (!Number.isSafeInteger(pid)) continue;
		try {
			const ppid = parseStatPpid(fs.readFileSync(`/proc/${pid}/stat`, "utf8"));
			if (ppid !== null) parents.set(pid, ppid);
		} catch { /* the process exited between the listing and the read */ }
	}
	return parents;
}

/**
 * Kill a CLI process together with what it started: for agent-exec that is
 * codex and the MCP proxy.
 *
 * Signalling the root alone orphans them — agent-exec does not forward
 * signals — and a process-group kill misses codex, which moves itself into a
 * group of its own. So the tree is read from /proc and every process in it is killed, from
 * one snapshot: killing reparents the survivors and would truncate a second
 * walk. Elsewhere than Linux there is no /proc and only `root` is signalled.
 */
export function killProcessTree(root: number): void {
	let targets = [root];
	try { targets = descendantsOf(root, readParents()); } catch { /* no /proc */ }
	for (const pid of targets) {
		try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
	}
}
