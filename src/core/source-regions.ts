import type { GraphChain, GraphNode, Region } from "./contracts.ts";
import { attachImpToCommunities, birthSessionPartition } from "./session-clusters.ts";
import { placementOf, type SourceOrganization } from "./source-organization.ts";

/**
 * THE FOLDER HIERARCHY (owner, 2026-12-02): the map's groups follow the
 * Sources folders. Universe (everything) → galaxy (a top-level folder, e.g.
 * a curriculum) → system (its subfolder, e.g. a module) → planet (the
 * deepest folder, e.g. a lesson holding its notes file AND its sessions)
 * → propositions. This amends the wave-7 ruling (a cluster IS the birth
 * session) for presentation only: birth is still what places a
 * proposition — it joins the folder its birth source sits in — and a
 * source in no folder stays its own group, exactly as before.
 *
 * Derived on read from provenance + the source organization, like the
 * birth-session partition it builds on; never stored. Server-side (the
 * partition lives in session-clusters.ts, outside the browser barrel); the
 * browser reads the result from the snapshot (core/region-tree.ts cuts it).
 */

/** The group a source's propositions join: the folder it is placed in, when
 *  that folder still exists; otherwise the source itself (stale placements
 *  fall back to "no folder", as the Sources tree treats them). */
export function leafKeyOf(organization: SourceOrganization, sourceId: string): string {
	const folderId = placementOf(organization, sourceId)?.folderId;
	return folderId && organization.folders.some((folder) => folder.id === folderId) ? folderId : sourceId;
}

/** A folder and its ancestors, innermost first. A corrupt parent cycle ends
 *  the walk where it would repeat (the parser refuses cycles; this guard
 *  keeps a hand-edited file from hanging a read). */
export function folderAncestry(organization: SourceOrganization, folderId: string): string[] {
	const byId = new Map(organization.folders.map((folder) => [folder.id, folder]));
	const chain: string[] = [];
	for (let id: string | null = folderId; id !== null && byId.has(id) && !chain.includes(id);) {
		chain.push(id);
		id = byId.get(id)!.parentId;
	}
	return chain;
}

/**
 * The regions over the graph's propositions: each birth community joins its
 * source's folder (sources in one folder merge), implication nodes join by
 * the premise majority counted over regions, and every ancestor folder of a
 * populated folder appears too (with no direct members of its own unless
 * sources sit there directly). Folders with nothing in their subtree are
 * left out. Parents come before children; siblings by size, then id.
 */
export function sourceRegions(
	graph: { nodes: readonly GraphNode[]; chains: readonly GraphChain[] },
	organization: SourceOrganization,
	labelOf: (sourceId: string) => string | null,
): Region[] {
	const folders = new Map(organization.folders.map((folder) => [folder.id, folder]));
	const keyOf = (birth: string) => leafKeyOf(organization, birth);
	// Leaf groups: birth communities merged by their source's folder.
	const leaves = new Map<string, { id: string; members: string[]; propositions: number }>();
	for (const community of birthSessionPartition(graph.nodes)) {
		const key = keyOf(community.id);
		const leaf = leaves.get(key);
		if (leaf) {
			leaf.members.push(...community.members);
			leaf.propositions += community.members.length;
		} else leaves.set(key, { id: key, members: [...community.members], propositions: community.members.length });
	}
	const groups = [...leaves.values()];
	attachImpToCommunities(groups, graph.nodes, graph.chains, keyOf);

	const regions = new Map<string, Region>();
	const subtree = new Map<string, number>();
	for (const group of groups) {
		const folder = folders.get(group.id);
		if (!folder) {
			regions.set(group.id, { id: group.id, label: labelOf(group.id), parentId: null, depth: 0, propositions: group.propositions, members: group.members });
			subtree.set(group.id, group.propositions);
			continue;
		}
		const ancestry = folderAncestry(organization, folder.id);
		ancestry.forEach((id, index) => {
			const depth = ancestry.length - 1 - index;
			const parentId = index + 1 < ancestry.length ? ancestry[index + 1]! : null;
			if (!regions.has(id)) regions.set(id, { id, label: folders.get(id)!.name, parentId, depth, propositions: 0, members: [] });
			subtree.set(id, (subtree.get(id) ?? 0) + group.propositions);
		});
		const own = regions.get(folder.id)!;
		own.members = group.members;
		own.propositions = group.propositions;
	}
	// Parents before children; siblings biggest first (ties by id): a stable,
	// deterministic order every consumer can rely on.
	const children = new Map<string | null, Region[]>();
	for (const region of regions.values()) {
		const list = children.get(region.parentId);
		if (list) list.push(region); else children.set(region.parentId, [region]);
	}
	const ordered: Region[] = [];
	const visit = (parentId: string | null) => {
		const list = (children.get(parentId) ?? []).sort((a, b) => (subtree.get(b.id) ?? 0) - (subtree.get(a.id) ?? 0) || (a.id < b.id ? -1 : 1));
		for (const region of list) {
			ordered.push(region);
			visit(region.id);
		}
	};
	visit(null);
	return ordered;
}
