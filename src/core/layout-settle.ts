import type { GraphChain, GraphNode, Position } from "./contracts.ts";
import { CLUSTER_PULL_STRENGTH, incrementalLayout } from "./layout.ts";
import { regionPullLayers, regionSeparationGroups } from "./region-tree.ts";
import { attachImpToCommunities, birthSessionPartition } from "./session-clusters.ts";
import { sourceRegions } from "./source-regions.ts";
import type { SourceOrganization } from "./source-organization.ts";
import { deriveView, getGraph } from "./graph.ts";

/** What the settle needs to pull by the folder hierarchy (owner,
 *  2026-12-02): the source organization, and whether grouping by folders
 *  is on (the graph's "Group by folders" setting). */
export interface SettleRegions {
	organization: SourceOrganization;
	groupByFolders: boolean;
}

const SETTLE_REGIONS = Symbol.for("learnharness.settleRegions");

/** Wire, once, how every settle finds the folder hierarchy — the server
 *  does (src/server/region-settle.ts), so the extraction pipeline's settles
 *  need no new dependency. Unwired (tests, tools) = the flat pull. Kept on
 *  globalThis so a dev reload of this module keeps the wiring. */
export function provideSettleRegions(provider: (() => SettleRegions | undefined) | undefined): void {
	(globalThis as Record<symbol, unknown>)[SETTLE_REGIONS] = provider;
}

function wiredRegions(): SettleRegions | undefined {
	const provider = (globalThis as Record<symbol, unknown>)[SETTLE_REGIONS] as (() => SettleRegions | undefined) | undefined;
	try { return provider?.(); }
	catch { return undefined; } // a corrupt organization must never fail a merge's settle
}

/**
 * The merge-time settle: recompute the resting layout from the CURRENT
 * graph + the positions ledger, and replace the ledger. Called by the
 * extraction pipeline after every merge (the sole writer) and by the
 * positions-commit endpoint when the graph grew under a live-physics
 * commit (client positions become the anchor set). Synchronous — it must
 * finish before the next /api/graph fetch reflects the change.
 *
 * CHAINS-PRIMARY (owner, 2026-09-30): the settle lays out the DERIVED
 * view — propositions AND the derived implication nodes (one per chain,
 * arg_ ids) over the derived untyped arrows — so positions exist for
 * every node the canvas renders. Implication nodes participate in the
 * physics as regular nodes (rendering specialization comes later).
 *
 * SPLIT FROM layout.ts deliberately (2026-09-13): layout.ts is in the
 * browser barrel, and the settle needs the cluster partition for the
 * cluster centroid pull — this module must not ship in the client bundle.
 * Server code imports it DIRECTLY; it is never re-exported through
 * src/core/index.ts.
 */
export function settleGraphLayout(graphStore: {
	readNodes(): GraphNode[];
	readChains(): GraphChain[];
	readPositions(): Record<string, Position>;
	writePositions(positions: Record<string, Position>): void;
}, options: {
	/** The folder hierarchy to pull by; absent = the wired provider's; null = flat. */
	regions?: SettleRegions | null;
	/** Anchor re-blend (layout.ts): a reorganization settles looser so the
	 *  new groups can actually form. */
	anchorRetention?: number;
} = {}): void {
	const graph = getGraph(graphStore);
	if (graph.nodes.length === 0) return;
	const view = deriveView(graph);
	const previous = new Map(Object.entries(graphStore.readPositions()));
	const regions = options.regions === undefined ? wiredRegions() : options.regions ?? undefined;
	// FOLDER HIERARCHY (owner, 2026-12-02): the same regions the snapshot
	// derives, every group pulled (no hull filter, like the flat path).
	if (regions?.groupByFolders) {
		const derived = sourceRegions(graph, regions.organization, () => null);
		const next = incrementalLayout(view.nodes, view.edges, previous, {
			pullLayers: regionPullLayers(derived, CLUSTER_PULL_STRENGTH),
			// The curricula kept apart (owner, 2026-12-04).
			separation: regionSeparationGroups(derived),
			logicalEdges: view.logicalEdges,
			impLinks: view.impLinks,
			...(options.anchorRetention !== undefined ? { anchorRetention: options.anchorRetention } : {}),
		});
		graphStore.writePositions(Object.fromEntries(next));
		return;
	}
	// The cluster partition for the centroid pull: the SAME birth-session
	// partition the snapshot renders (derived from provenance on read —
	// core/session-clusters.ts, wave 7) — one cluster concept everywhere.
	// PROPOSITIONS ONLY (owner, 2026-09-30): implication nodes never
	// partition; the stored world clusters, its image follows.
	const communities = birthSessionPartition(graph.nodes);
	// The SAME imp-node assignment the snapshot renders (majority among
	// premises' births — core/session-clusters.ts): the resting ledger and
	// the live sim must agree on where bundles belong, or the first live
	// tick would fight the settle. Unfiltered here (settle pulls every
	// community, hulls are a canvas-only concern).
	attachImpToCommunities(communities, graph.nodes, graph.chains);
	const next = incrementalLayout(view.nodes, view.edges, previous, {
		clusters: communities,
		logicalEdges: view.logicalEdges,
		impLinks: view.impLinks,
		...(options.anchorRetention !== undefined ? { anchorRetention: options.anchorRetention } : {}),
	});
	graphStore.writePositions(Object.fromEntries(next));
}
