import { getAgyBinary } from "../agent/agy-cli/installation.ts";
import { refreshAgyModels } from "../agent/agy-cli/provider.ts";
import { settingsStore } from "../store/settings.ts";

/** Fresh admission state, not a process-wide cache. Existing runs retain
 * their engines; only new chat/job/extraction/compaction admissions consult it. */
export function agyCliEnabled(): boolean {
	return settingsStore.readSettings()?.agyCli?.enabled === true;
}

/** Opt-in plus an installed agy, never authenticated readiness. */
export function agyCliAvailable(): boolean {
	const available = agyCliEnabled() && getAgyBinary() !== null;
	// agy keeps no list of its models on disk. Ask it once, in the background,
	// the first time it is known to be wanted; never while the opt-in is off.
	if (available) void refreshAgyModels();
	return available;
}
