import type { Region } from "./contracts.ts";

/** The hull rule (clusters.ts — a plain constant now, safe for the browser):
 *  a group needs this many propositions to be tinted, named or pulled live. */
export { MIN_CLUSTER_SIZE } from "./clusters.ts";

/**
 * THE FOLDER HIERARCHY, cut into levels (owner, 2026-12-02 — see
 * core/source-regions.ts for how regions are derived). Browser-safe pure
 * logic: the layout (server settle + live sim) and the canvas (region tints
 * + the zoom-banded labels) take the same cuts, so what is pulled together
 * is what is drawn and named together.
 *
 * Three cuts, coarse to fine, each a partition of the nodes:
 *   galaxy — a region's top-level ancestor (or itself at the top);
 *   system — its depth-1 ancestor (or itself when shallower);
 *   planet — the region itself (the DEEPEST folder: imports make one folder
 *            per path segment, so trees can run deeper than three levels;
 *            the levels between system and planet are not drawn).
 * A folderless source is its own galaxy, system and planet: with no folders
 * at all the three cuts coincide and the picture is the flat one.
 */

/** One group of a cut: the region it is named after, and every node under it at that level. */
export interface RegionGroup {
	id: string;
	label: string | null;
	/** Propositions in the group (the hull rule's count; imp nodes excluded). */
	propositions: number;
	members: string[];
}

/** Each level's share of the cluster pull. A planet pulls as hard as a
 *  cluster always did (it IS the old cluster, folders merged), so it stays
 *  as compact as before; the system and galaxy pulls come on top, weaker —
 *  they draw the planets of one module, and the modules of one curriculum,
 *  together without squeezing the planets. A group the same at several
 *  levels (a folderless source) pulls once, at its finest level's share. */
export const REGION_PULL_SHARES = { galaxy: 0.1, system: 0.25, planet: 1 } as const;

/** The three cuts, coarse to fine: [galaxy, system, planet]. */
export function regionCuts(regions: readonly Region[]): [RegionGroup[], RegionGroup[], RegionGroup[]] {
	const byId = new Map(regions.map((region) => [region.id, region]));
	const chainOf = (region: Region): Region[] => {
		const chain: Region[] = [];
		for (let at: Region | undefined = region; at && !chain.includes(at); at = at.parentId === null ? undefined : byId.get(at.parentId)) chain.unshift(at);
		return chain;
	};
	const cuts: [Map<string, RegionGroup>, Map<string, RegionGroup>, Map<string, RegionGroup>] = [new Map(), new Map(), new Map()];
	for (const region of regions) {
		if (region.members.length === 0) continue;
		const chain = chainOf(region);
		const heads = [chain[0]!, chain[Math.min(1, chain.length - 1)]!, region];
		heads.forEach((head, level) => {
			const cut = cuts[level]!;
			let group = cut.get(head.id);
			if (!group) cut.set(head.id, group = { id: head.id, label: head.label, propositions: 0, members: [] });
			group.propositions += region.propositions;
			for (const id of region.members) group.members.push(id);
		});
	}
	const sorted = (cut: Map<string, RegionGroup>) => [...cut.values()].map((group) => ({ ...group, members: [...group.members].sort() }));
	return [sorted(cuts[0]), sorted(cuts[1]), sorted(cuts[2])];
}

/** A hierarchy level: which cut it is, and its groups. */
export type RegionLevelKind = "galaxy" | "system" | "planet";

/** The distinct levels the cuts make, coarse to fine: a cut that groups the
 *  nodes exactly like the next finer one adds nothing and is dropped (the
 *  finer one keeps its kind). One level means no folders: today's flat
 *  picture, every group a planet. */
export function regionLevels(cuts: readonly [RegionGroup[], RegionGroup[], RegionGroup[]]): Array<{ kind: RegionLevelKind; groups: RegionGroup[] }> {
	const kinds: RegionLevelKind[] = ["galaxy", "system", "planet"];
	const signature = (cut: readonly RegionGroup[]) => cut.map((group) => `${group.id}:${group.members.length}`).sort().join("|");
	const levels: Array<{ kind: RegionLevelKind; groups: RegionGroup[] }> = [];
	for (let i = 0; i < cuts.length; i++) {
		if (i + 1 < cuts.length && signature(cuts[i]!) === signature(cuts[i + 1]!)) continue;
		levels.push({ kind: kinds[i]!, groups: [...cuts[i]!] });
	}
	return levels;
}

/** One layer of the cluster pull: groups, each with its own strength. */
export interface PullLayer {
	clusters: Array<{ members: string[]; strength: number }>;
}

/**
 * The cluster pull for the hierarchy: each group of each cut pulls its
 * members toward its centroid with `base` × its level's share. A group that
 * is the same at several levels (same id, same members) is pulled once, in
 * the finest layer it belongs to, at that level's share. Layers come finest
 * first; groups under `minSize` propositions do not pull (the hull rule —
 * the server settle passes 0 and pulls every group). With no folders this
 * is ONE layer of every group at `base`: the flat pull, unchanged.
 */
export function regionPullLayers(regions: readonly Region[], base: number, minSize = 0): PullLayer[] {
	const [galaxy, system, planet] = regionCuts(regions);
	const shares = [REGION_PULL_SHARES.galaxy, REGION_PULL_SHARES.system, REGION_PULL_SHARES.planet];
	const found = new Map<string, { group: RegionGroup; share: number; finest: number }>();
	[galaxy, system, planet].forEach((cut, level) => {
		for (const group of cut) {
			const key = `${group.id}:${group.members.length}`;
			const entry = found.get(key);
			if (entry) { entry.share = shares[level]!; entry.finest = level; }
			else found.set(key, { group, share: shares[level]!, finest: level });
		}
	});
	const layers: PullLayer[] = [{ clusters: [] }, { clusters: [] }, { clusters: [] }];
	for (const { group, share, finest } of found.values()) {
		if (group.propositions < minSize) continue;
		layers[2 - finest]!.clusters.push({ members: group.members, strength: base * share });
	}
	return layers.filter((layer) => layer.clusters.length > 0);
}

/**
 * The curricula, to keep apart (owner, 2026-12-04): the top-level folders
 * that hold folders, as groups of every node under them, when there are two
 * or more. Links across curricula (calculus builds on algebra) pulled one
 * into the other and the weak galaxy pull could not hold them; the layout
 * now pushes overlapping ones apart (layout.ts clusterSeparation), so each
 * curriculum is an island and its links to another are bridges. A source in
 * no folder, or a top folder of files only, is not kept apart.
 */
export function regionSeparationGroups(regions: readonly Region[]): Array<{ members: string[] }> {
	const byId = new Map(regions.map((region) => [region.id, region]));
	const topOf = (region: Region): Region => {
		let at = region;
		for (let hops = 0; at.parentId !== null && hops < regions.length; hops++) {
			const parent = byId.get(at.parentId);
			if (!parent) break;
			at = parent;
		}
		return at;
	};
	const groups = new Map<string, string[]>();
	for (const region of regions) {
		if (region.members.length === 0 || region.depth < 2) continue;
		const top = topOf(region);
		const members = groups.get(top.id) ?? [];
		for (const id of region.members) members.push(id);
		groups.set(top.id, members);
	}
	// A curriculum's nodes sitting directly in it, or in a module folder, belong to it too.
	for (const region of regions) {
		if (region.members.length === 0 || region.depth >= 2) continue;
		const members = groups.get(topOf(region).id);
		if (members) for (const id of region.members) members.push(id);
	}
	return groups.size >= 2 ? [...groups.values()].map((members) => ({ members: [...new Set(members)].sort() })) : [];
}
