/**
 * THE FOLDER HIERARCHY (owner, 2026-12-02): the map's groups follow the
 * Sources folders — galaxy (top folder) → system (subfolder) → planet (the
 * deepest folder: a lesson's notes and sessions together). Regions derive
 * from provenance + the organization (source-regions.ts); the cuts, levels
 * and nested pull are pure (region-tree.ts); the canvas names each level
 * on its own zoom band (graph-canvas.ts). A source in no folder is its own
 * group, so a graph without folders is the flat picture, unchanged.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { bandAlphas, canvasHierarchy, labelAlpha } from "../components/graph-canvas.ts";
import type { GraphChain, GraphNode, Position, Region } from "../src/core/contracts.ts";
import { settleGraphLayout } from "../src/core/layout-settle.ts";
import { regionCuts, regionLevels, regionPullLayers, REGION_PULL_SHARES } from "../src/core/region-tree.ts";
import { birthSessionPartition, impClusterKey } from "../src/core/session-clusters.ts";
import { folderTrail, type SourceOrganization } from "../src/core/source-organization.ts";
import { folderAncestry, leafKeyOf, sourceRegions } from "../src/core/source-regions.ts";

const node = (id: string, birth: string): GraphNode => ({ id, name: id, statement: `${id} statement`, aliases: [], createdAt: "2026-12-02T00:00:00.000Z", provenance: [{ chatId: birth, messageId: "m1" }] } as GraphNode);
const chain = (id: string, premises: string[], conclusion: string, birth: string): GraphChain => ({ id, premises, conclusion, provenance: [{ chatId: birth, messageId: "m1" }], createdAt: "2026-12-02T00:00:00.000Z" } as GraphChain);
const folder = (id: string, name: string, parentId: string | null) => ({ id, name, parentId, createdAt: "2026-12-02T00:00:00.000Z" });

/** Math Foundations › Algebra › {Logarithms, Powers}: Logarithms holds its notes file and a session. */
const organization: SourceOrganization = {
	version: 1,
	folders: [folder("f_math", "Math Foundations", null), folder("f_alg", "Algebra", "f_math"), folder("f_log", "Logarithms", "f_alg"), folder("f_pow", "Powers", "f_alg")],
	placements: { src_log: { folderId: "f_log", name: "Logarithms" }, chat_log: { folderId: "f_log" }, src_pow: { folderId: "f_pow" }, src_gone: { folderId: "f_deleted" } },
};
const nodes = [
	...["l1", "l2", "l3"].map((id) => node(id, "src_log")),
	...["s1", "s2"].map((id) => node(id, "chat_log")),
	...["p1", "p2", "p3"].map((id) => node(id, "src_pow")),
	...["f1", "f2", "f3"].map((id) => node(id, "chat_free")),
	node("g1", "src_gone"),
];
const chains = [chain("arg_x", ["l1", "s1"], "l2", "chat_log"), chain("arg_y", ["p1", "l1", "p2"], "p3", "src_pow")];
const labelOf = (id: string) => ({ chat_free: "Teach me sets", src_gone: "Stale" } as Record<string, string>)[id] ?? null;

describe("source regions (folder hierarchy, owner 2026-12-02)", () => {
	it("a source joins its folder; a stale or missing folder leaves it on its own", () => {
		assert.equal(leafKeyOf(organization, "src_log"), "f_log");
		assert.equal(leafKeyOf(organization, "src_gone"), "src_gone");
		assert.equal(leafKeyOf(organization, "chat_free"), "chat_free");
		assert.deepEqual(folderAncestry(organization, "f_log"), ["f_log", "f_alg", "f_math"]);
		const cyclic: SourceOrganization = { ...organization, folders: [folder("a", "A", "b"), folder("b", "B", "a")] };
		assert.deepEqual(folderAncestry(cyclic, "a"), ["a", "b"], "a corrupt cycle ends the walk");
	});

	it("sources in one folder merge into one region, ancestors appear, parents before children, imp nodes join by the majority over regions", () => {
		const regions = sourceRegions({ nodes, chains }, organization, labelOf);
		assert.deepEqual(regions.map((r) => [r.id, r.label, r.parentId, r.depth, r.propositions, r.members]), [
			["f_math", "Math Foundations", null, 0, 0, []],
			["f_alg", "Algebra", "f_math", 1, 0, []],
			["f_log", "Logarithms", "f_alg", 2, 5, ["arg_x", "l1", "l2", "l3", "s1", "s2"]],
			["f_pow", "Powers", "f_alg", 2, 3, ["arg_y", "p1", "p2", "p3"]],
			["chat_free", "Teach me sets", null, 0, 3, ["f1", "f2", "f3"]],
			["src_gone", "Stale", null, 0, 1, ["g1"]],
		]);
		assert.equal(impClusterKey(chains[1]!, (id) => nodes.find((n) => n.id === id)!.provenance[0]!.chatId, (birth) => leafKeyOf(organization, birth)), "f_pow");
	});

	it("with no folders the regions are the birth-session partition: the flat picture", () => {
		const empty: SourceOrganization = { version: 1, folders: [], placements: {} };
		const regions = sourceRegions({ nodes, chains: [] }, empty, () => null);
		assert.deepEqual(regions.map((r) => [r.id, r.members]), birthSessionPartition(nodes).map((c) => [c.id, c.members]));
		assert.ok(regions.every((r) => r.depth === 0 && r.parentId === null));
	});

	it("cuts: galaxy, system and planet partitions; a folderless source is all three; levels drop a cut equal to its finer one", () => {
		const regions = sourceRegions({ nodes, chains }, organization, labelOf);
		const [galaxy, system, planet] = regionCuts(regions);
		assert.deepEqual(galaxy.map((g) => [g.id, g.propositions]), [["f_math", 8], ["chat_free", 3], ["src_gone", 1]]);
		assert.deepEqual(system.map((g) => [g.id, g.propositions]), [["f_alg", 8], ["chat_free", 3], ["src_gone", 1]]);
		assert.deepEqual(planet.map((g) => [g.id, g.propositions]), [["f_log", 5], ["f_pow", 3], ["chat_free", 3], ["src_gone", 1]]);
		assert.deepEqual(regionLevels([galaxy, system, planet]).map((level) => level.kind), ["galaxy", "system", "planet"]);
		const flat = sourceRegions({ nodes, chains: [] }, { version: 1, folders: [], placements: {} }, () => null);
		assert.deepEqual(regionLevels(regionCuts(flat)).map((level) => level.kind), ["planet"], "no folders: one level");
	});

	it("nested pull: shares per level, a group the same at every level pulled once at exactly the base, small groups out", () => {
		const regions = sourceRegions({ nodes, chains }, organization, labelOf);
		const layers = regionPullLayers(regions, 0.2, 3);
		const strengths = layers.map((layer) => layer.clusters.map((c) => [c.members.length, Number(c.strength.toFixed(4))]));
		assert.deepEqual(strengths, [
			[[3, 0.2], [6, 0.2 * REGION_PULL_SHARES.planet], [4, 0.2 * REGION_PULL_SHARES.planet]],
			[[10, 0.2 * REGION_PULL_SHARES.system]],
			[[10, 0.2 * REGION_PULL_SHARES.galaxy]],
		].map((layer) => layer.map(([n, s]) => [n, Number(s!.toFixed(4))])), "planets, then the module, then the curriculum; the free session at full base; the one-node stale source below the minimum");
		const flat = regionPullLayers(sourceRegions({ nodes, chains: [] }, { version: 1, folders: [], placements: {} }, () => null), 0.15);
		assert.equal(flat.length, 1);
		assert.ok(flat[0]!.clusters.every((c) => c.strength === 0.15), "no folders: one layer, every group at the base — the flat pull");
	});

	it("the settle pulls by folders when asked, and is the flat settle without them", () => {
		const settle = (regions: Parameters<typeof settleGraphLayout>[1]) => {
			const written: Record<string, Position>[] = [];
			settleGraphLayout({ readNodes: () => nodes, readChains: () => [], readPositions: () => ({}), writePositions: (p) => void written.push(p) }, regions);
			return written[0]!;
		};
		const flat = settle({ regions: null });
		assert.deepEqual(settle({ regions: { organization: { version: 1, folders: [], placements: {} }, groupByFolders: true } }), flat, "no folders: identical positions");
		assert.deepEqual(settle({ regions: { organization, groupByFolders: false } }), flat, "grouping off: the flat settle");
		assert.notDeepEqual(settle({ regions: { organization, groupByFolders: true } }), flat, "folders change the pull");
	});

	it("the item card's trail names the folders, outermost first", () => {
		assert.deepEqual(folderTrail(organization, "chat_log"), ["Math Foundations", "Algebra", "Logarithms"]);
		assert.deepEqual(folderTrail(organization, "chat_free"), []);
		assert.deepEqual(folderTrail(organization, "src_gone"), [], "a stale folder id is no trail");
	});
});

describe("zoom bands and what the canvas names (folder hierarchy, owner 2026-12-02)", () => {
	it("bands sum to 1, never go negative, and one level is the old node/cluster cross-fade", () => {
		for (const ratio of [0.1, 0.5, 0.7, 1, 1.3, 2, 3, 5, 9, 30]) {
			const three = bandAlphas(ratio, 0.5, 3);
			assert.equal(three.length, 4);
			assert.ok(Math.abs(three.reduce((a, b) => a + b, 0) - 1) < 1e-9, `sum at ${ratio}`);
			assert.ok(three.every((a) => a >= 0 && a <= 1));
			assert.deepEqual(bandAlphas(ratio, 0.5, 1), [labelAlpha(ratio, 0.5), 1 - labelAlpha(ratio, 0.5)]);
		}
		assert.deepEqual(bandAlphas(0.2, 0.5, 3), [1, 0, 0, 0], "zoomed in: item labels");
		assert.deepEqual(bandAlphas(1, 0.5, 3), [0, 1, 0, 0], "at fit: the innermost level");
		assert.deepEqual(bandAlphas(2.5, 0.5, 3), [0, 0, 1, 0], "zoomed out: the subfolders");
		assert.deepEqual(bandAlphas(10, 0.5, 3), [0, 0, 0, 1], "far out: the top folders");
	});

	it("planets are tinted; every level is named on its band; a group the same at every level is one label across them", () => {
		const regions = sourceRegions({ nodes, chains }, organization, labelOf);
		const { paint, labels, levels } = canvasHierarchy(regions, [], 3);
		assert.equal(levels, 3);
		assert.deepEqual(paint.map((g) => g.id), ["f_log", "f_pow", "chat_free"]);
		assert.deepEqual(labels.map((g) => [g.id, g.kind, g.bands, g.scale]), [
			["f_math", "galaxy", [3], 1.5],
			["chat_free", "planet", [3, 2, 1], 1],
			["f_alg", "system", [2], 1.25],
			["f_log", "planet", [1], 1],
			["f_pow", "planet", [1], 1],
		]);
		const flat = canvasHierarchy(undefined, [{ id: "c1", label: "One", members: ["a", "b", "c"] }]);
		assert.deepEqual([flat.levels, flat.paint.map((g) => g.id), flat.labels.map((g) => g.bands)], [1, ["c1"], [[1]]], "no regions: the clusters, flat");
	});
});

// Regions in the snapshot contract: the type the canvas reads.
const _contract: Region = { id: "f", label: null, parentId: null, depth: 0, propositions: 0, members: [] };
void _contract;
