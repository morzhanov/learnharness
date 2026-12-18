import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { PLAN_START_TEXT, PlanReplies, compactRequestText, planReplyState } from "../components/plan-replies.tsx";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const plan = (size: number) => ({ type: "tool-plan_init", state: "output-available", output: { ok: true, tree: { nodes: Array.from({ length: size }, (_, i) => ({ id: `n${i}`, title: `Node ${i}` })), edges: [] } } });
const text = (value: string) => ({ type: "text", text: value });
// The shape of a real session (T.06, 2026-12-17): the opening, the probe,
// the hand-off, then each plan presented in a turn of its own.
const opening = [
	{ role: "user", parts: [text("Teach me this lesson.")] },
	{ role: "assistant", parts: [{ type: "tool-probe", state: "output-available" }] },
	{ role: "user", parts: [{ type: "data-probe-handoff" }] },
];

test("the replies wait on a plan just presented, and only then", () => {
	const first = [...opening, { role: "assistant", parts: [{ type: "reasoning" }, plan(14), { type: "data-plan-block" }, text("## The approach")] }];
	assert.deepEqual(planReplyState(first, "plan"), { blocks: 14, first: 14, floor: 7, target: 9 });
	assert.equal(planReplyState(first, "teach"), null, "not once the teaching has begun");
	assert.equal(planReplyState(opening, "plan"), null, "not before there is a plan");
	assert.equal(planReplyState([...first, { role: "user", parts: [text("Why this order?")] }], "plan"), null, "not while the learner's reply is with the tutor");
	assert.equal(planReplyState([...first, { role: "user", parts: [text("Why this order?")] }, { role: "assistant", parts: [text("Because…")] }], "plan"), null, "not under an answer that does not present the plan again");
	assert.equal(planReplyState([...first.slice(0, -1), { role: "assistant", parts: [{ ...plan(14), state: "output-error" }] }], "plan"), null);
});

test("each request asks for about two-thirds of the blocks, never fewer than half of the first plan's", () => {
	const presented = (...sizes: number[]) => [...opening, ...sizes.flatMap((size, i) => [
		...(i ? [{ role: "user", parts: [text("more compact")] }] : []),
		{ role: "assistant", parts: [plan(size)] },
	])];
	// The owner's example: a plan of 16 must not come back as 4 or 5.
	assert.equal(planReplyState(presented(16), "plan")!.target, 11);
	assert.equal(planReplyState(presented(16, 11), "plan")!.target, 8);
	assert.deepEqual(planReplyState(presented(16, 11, 8), "plan"), { blocks: 8, first: 16, floor: 8, target: null }, "as compact as it goes");
	assert.equal(planReplyState(presented(15), "plan")!.target, 10);
	assert.equal(planReplyState(presented(3), "plan")!.target, 2);
	assert.equal(planReplyState(presented(1), "plan")!.target, null);
	assert.equal(compactRequestText(planReplyState(presented(14), "plan")!), "Please make the plan a little more compact: about 9 blocks instead of 14, and no fewer than 7. Merge blocks that belong together and keep every objective.");
});

async function mount(state: Parameters<typeof PlanReplies>[0]["state"], sent: string[]) {
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(<PlanReplies state={state} onReply={(value) => sent.push(value)} />));
	const button = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement;
	return { button, unmount: async () => { await act(async () => root.unmount()); host.remove(); } };
}

test("the buttons send the reply as a message: start, or more compact until it is as compact as it goes", async () => {
	const sent: string[] = [];
	const view = await mount({ blocks: 14, first: 14, floor: 7, target: 9 }, sent);
	await act(async () => view.button("plan-start").click());
	await act(async () => view.button("plan-compact").click());
	assert.deepEqual(sent, [PLAN_START_TEXT, "Please make the plan a little more compact: about 9 blocks instead of 14, and no fewer than 7. Merge blocks that belong together and keep every objective."]);
	await view.unmount();

	const floor = await mount({ blocks: 7, first: 14, floor: 7, target: null }, sent);
	assert.equal(floor.button("plan-compact").textContent, "As compact as it goes");
	assert.equal(floor.button("plan-compact").disabled, true);
	assert.equal(floor.button("plan-start").disabled, false);
	await floor.unmount();
});
