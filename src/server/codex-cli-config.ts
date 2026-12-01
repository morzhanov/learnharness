import { getAgentExecBinary } from "../agent/codex-cli/installation.ts";
import { settingsStore } from "../store/settings.ts";

/** Fresh admission state, not a process-wide cache. Existing runs retain
 * their engines; only new chat/job/extraction/compaction admissions consult it. */
export function codexCliEnabled(): boolean {
	return settingsStore.readSettings()?.codexCli?.enabled === true;
}

/** Opt-in plus an installed agent-exec, never authenticated readiness. Whether
 * that agent-exec is new enough, and whether codex itself is installed, is
 * checked when a model process starts and reported there. */
export function codexCliAvailable(): boolean {
	return codexCliEnabled() && getAgentExecBinary() !== null;
}
