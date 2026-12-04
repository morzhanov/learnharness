/** The curricula kept apart on the map (owner, 2026-12-04): groups, the rigid shift, the force, and labels that move aside. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { labelShift } from "../components/graph-canvas.ts";
import type { Position, Region } from "../src/core/contracts.ts";
import { SEPARATION_GAP, SEPARATION_SPREAD, createGraphSimulation, separateGroups, type LayoutNode } from "../src/core/layout.ts";
import { regionSeparationGroups } from "../src/core/region-tree.ts";

const region = (id: string, parentId: string | null, depth: number, members: string[]): Region => ({ id, label: id, parentId, depth, propositions: members.length, members });

function cloud(prefix: string, n: number, cx: number, cy: number): Map<string, Position> {
	const out = new Map<string, Position>();
	for (let i = 0; i < n; i++) out.set(`${prefix}${i}`, { x: cx + Math.cos(i * 2.4) * (20 + i * 3), y: cy + Math.sin(i * 2.4) * (20 + i * 3) });
	return out;
}

function spread(positions: Map<string, Position>, ids: readonly string[]) {
	const pts = ids.map((id) => positions.get(id)!);
	const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length, cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
	return { cx, cy, r: Math.sqrt(pts.reduce((s, p) => s + (p.x - cx) ** 2 + (p.y - cy) ** 2, 0) / pts.length) };
}

describe("curricula kept apart", () => {
	it("a curriculum is a top folder holding folders; a loose source or a folder of files only is not kept apart", () => {
		const regions = [
			region("found", null, 0, []), region("alg", "found", 1, []), region("l1", "alg", 2, ["a", "b"]), region("l2", "alg", 2, ["c"]),
			region("hm", null, 0, []), region("calc", "hm", 1, ["m"]), region("l3", "calc", 2, ["d", "e"]),
			region("chat_x", null, 0, ["f"]), region("imports", null, 0, []), region("file", "imports", 1, ["g"]),
		];
		assert.deepEqual(regionSeparationGroups(regions), [{ members: ["a", "b", "c"] }, { members: ["d", "e", "m"] }]);
		assert.deepEqual(regionSeparationGroups(regions.filter((r) => !["hm", "calc", "l3"].includes(r.id))), [], "one curriculum: nothing to keep apart");
	});

	it("overlapping curricula move apart rigidly, the smaller further, each keeping its own arrangement", () => {
		const a = cloud("a", 60, 0, 0), b = cloud("b", 30, 40, 10);
		const positions = new Map([...a, ...b]);
		const groups = [{ members: [...a.keys()] }, { members: [...b.keys()] }];
		const before = new Map(positions);
		separateGroups(positions, groups);
		const A = spread(positions, groups[0]!.members), B = spread(positions, groups[1]!.members);
		const d = Math.hypot(A.cx - B.cx, A.cy - B.cy);
		assert.ok(d >= (A.r + B.r) * SEPARATION_SPREAD + SEPARATION_GAP - 1, `apart: ${d.toFixed(0)}`);
		const moved = (id: string) => Math.hypot(positions.get(id)!.x - before.get(id)!.x, positions.get(id)!.y - before.get(id)!.y);
		assert.ok(moved("b0") > moved("a0") * 1.5, "the smaller group moves further");
		const offset = (p: Map<string, Position>, x: string, y: string) => [p.get(x)!.x - p.get(y)!.x, p.get(x)!.y - p.get(y)!.y].map((v) => v.toFixed(6)).join();
		assert.equal(offset(positions, "a5", "a20"), offset(before, "a5", "a20"), "a curriculum's own arrangement is kept");
		const again = new Map(positions);
		separateGroups(again, groups);
		assert.deepEqual([...again], [...positions], "apart already: nothing moves");
	});

	it("the force pushes two linked curricula apart where they would otherwise grow into one another", () => {
		const run = (apart: boolean) => {
			const nodes: LayoutNode[] = [];
			for (let i = 0; i < 40; i++) nodes.push({ id: `a${i}`, x: Math.cos(i) * 50, y: Math.sin(i) * 50 }, { id: `b${i}`, x: Math.cos(i + 0.5) * 50, y: Math.sin(i + 0.5) * 50 });
			const edges = [];
			for (let i = 1; i < 40; i++) edges.push({ from: `a${i}`, to: `a${i - 1}` }, { from: `b${i}`, to: `b${i - 1}` });
			for (let i = 0; i < 40; i += 4) edges.push({ from: `a${i}`, to: `b${i}` });
			const groups = [{ members: nodes.filter((n) => n.id.startsWith("a")).map((n) => n.id) }, { members: nodes.filter((n) => n.id.startsWith("b")).map((n) => n.id) }];
			const sim = createGraphSimulation(nodes, edges, { clusterPull: { clusters: groups, strength: 0.015 }, ...(apart ? { clusterSeparation: { groups, gap: SEPARATION_GAP, strength: 0.3 } } : {}) });
			sim.stop();
			for (let t = 0; t < 300; t++) sim.tick();
			const at = new Map(nodes.map((n) => [n.id, { x: n.x!, y: n.y! }]));
			const A = spread(at, groups[0]!.members), B = spread(at, groups[1]!.members);
			return Math.hypot(A.cx - B.cx, A.cy - B.cy) / (A.r + B.r);
		};
		const together = run(false), apart = run(true);
		assert.ok(apart > together * 2 && apart > 1, `apart ${apart.toFixed(2)} vs together ${together.toFixed(2)}`);
	});

	it("a curriculum's label moves aside to stay visible; a lesson's is left out until zooming in makes room", () => {
		const placed: Array<[number, number, number, number]> = [[0, 0, 100, 20]];
		assert.equal(labelShift([200, 0, 300, 20], placed, false), 0, "no overlap: where it is");
		assert.equal(labelShift([50, 5, 150, 25], placed, false), null, "a lesson's label overlapping: left out");
		const dy = labelShift([50, 5, 150, 25], placed, true)!;
		assert.ok(dy !== 0 && Math.abs(dy) <= 25, `a curriculum's label moved by ${dy}`);
		const crowded: Array<[number, number, number, number]> = Array.from({ length: 30 }, (_, i) => [0, -300 + i * 20, 100, -280 + i * 20]);
		assert.equal(labelShift([50, 5, 150, 25], crowded, true), 0, "nowhere free: drawn at its centroid anyway");
	});
});
