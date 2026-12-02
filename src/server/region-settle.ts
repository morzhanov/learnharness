import * as fs from "node:fs";
import * as path from "node:path";

import { POSITIONS_FILE } from "../../config.ts";
import { emit } from "../core/events.ts";
import { getGraph } from "../core/graph.ts";
import { provideSettleRegions, settleGraphLayout } from "../core/layout-settle.ts";
import { sourceRegions } from "../core/source-regions.ts";
import { DEFAULT_RENDER_SETTINGS, readRenderSettings } from "../store/render-settings.ts";
import { stores } from "./stores.ts";

/**
 * THE FOLDER HIERARCHY, kept laid out (owner, 2026-12-02). Every settle
 * pulls by the Sources folders when "Group by folders" is on: this module
 * wires that (provideSettleRegions), so the extraction pipeline's and the
 * position commit's settles need nothing new.
 *
 * And when the folders themselves change — a source or folder moved or
 * removed, a folder renamed, the setting toggled, or the server started on
 * a hierarchy that changed while it was down — the layout follows: a short
 * debounce gathers a burst of changes (a plugin filing twenty sessions is
 * twenty actions), then the regions are compared with the ones last laid
 * out. A different shape is settled again, looser than a merge's settle so
 * the new groups can actually form; a rename alone only relabels. Either
 * way "layout-changed" tells open views to refetch.
 *
 * The last shape laid out is kept beside the positions ledger
 * (region-layout.json), so a restart neither repeats nor misses a settle.
 */

provideSettleRegions(() => ({
	organization: stores.sourceOrganizationStore.read(),
	groupByFolders: (readRenderSettings() ?? DEFAULT_RENDER_SETTINGS).groupByFolders,
}));

/** A reorganization's anchor re-blend (layout.ts: 1 = free, 0 = pinned):
 *  looser than a merge's 0.85, so moved groups travel to their new place. */
export const REORGANIZE_ANCHOR_RETENTION = 0.97;
const DEBOUNCE_MS = 500;
const STARTUP_DELAY_MS = 5_000;
const LAYOUT_FILE = path.join(/* turbopackIgnore: true */ path.dirname(POSITIONS_FILE), "region-layout.json");

/** Test seam: scheduling is off under test (a background settle must not
 *  race tests that byte-compare the data folder); tests call settleRegionsNow. */
export const regionSettleScheduling = { enabled: process.env.NODE_ENV !== "test" };

const STATE = Symbol.for("learnharness.regionSettle");
const state = ((globalThis as Record<symbol, unknown>)[STATE] ??= { timer: undefined }) as { timer: ReturnType<typeof setTimeout> | undefined };

/** The hierarchy's shape (what the pull depends on) and its labels. */
function currentShape(): { structure: string; labels: string } {
	const settings = readRenderSettings() ?? DEFAULT_RENDER_SETTINGS;
	const organization = stores.sourceOrganizationStore.read();
	const graph = getGraph(stores.graphStore);
	const regions = settings.groupByFolders ? sourceRegions(graph, organization, () => null) : [];
	return {
		structure: JSON.stringify([settings.groupByFolders, regions.map((region) => [region.id, region.parentId, region.members.length])]),
		labels: JSON.stringify(organization.folders.map((folder) => [folder.id, folder.name]).sort()),
	};
}

function lastShape(): { structure?: string; labels?: string } {
	try { return JSON.parse(fs.readFileSync(LAYOUT_FILE, "utf8")) as { structure?: string; labels?: string }; }
	catch { return {}; }
}

/** Compare the hierarchy with the one last laid out; settle again when its
 *  shape changed, announce when anything did. What happened, for tests. */
export function settleRegionsNow(): "settled" | "relabeled" | "unchanged" {
	const now = currentShape();
	const before = lastShape();
	if (now.structure === before.structure && now.labels === before.labels) return "unchanged";
	const reshaped = now.structure !== before.structure;
	if (reshaped) settleGraphLayout(stores.graphStore, { anchorRetention: REORGANIZE_ANCHOR_RETENTION });
	fs.mkdirSync(path.dirname(LAYOUT_FILE), { recursive: true });
	fs.writeFileSync(LAYOUT_FILE, `${JSON.stringify(now)}\n`);
	emit("layout-changed", {});
	return reshaped ? "settled" : "relabeled";
}

/** Settle by the folders shortly; a burst of changes settles once. */
export function scheduleRegionSettle(delay = DEBOUNCE_MS): void {
	if (!regionSettleScheduling.enabled) return;
	clearTimeout(state.timer);
	state.timer = setTimeout(() => {
		state.timer = undefined;
		try { settleRegionsNow(); }
		catch (error) { console.warn("[graph] settling by folders failed:", error instanceof Error ? error.message : String(error)); }
	}, delay);
	state.timer.unref?.();
}

// A hierarchy that changed while the server was down (or a first start on
// this version) is laid out once, shortly after start.
scheduleRegionSettle(STARTUP_DELAY_MS);
