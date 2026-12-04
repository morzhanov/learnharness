/**
 * A figure shows where the teacher placed its `visual` call, as soon as it is
 * drawn, even while a question holds back its delivery; the delivery row then
 * shows nothing. The record is unchanged: the steer still carries the figure.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { VisualCard } from "../components/artifacts/visual-card.tsx";
import { DeliveredVisualsContext, JobsContext } from "../components/jobs-context.ts";
import { deliveredVisuals, shownAtCall, visualCallIds, type DeliveredVisual } from "../components/transcript-rows.ts";
import { buildSubagentSteer, type JobRecord } from "../src/core/contracts.ts";
import { projectView } from "../src/core/view.ts";

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><line x1="0" y1="50" x2="200" y2="50" stroke="black"/></svg>';

const call = {
	id: "a1", role: "assistant", content: [{ type: "text", text: "Here is the picture." }, { type: "toolCall", id: "call-v", name: "visual", arguments: { brief: "a line" } }],
	api: "openai-completions", provider: "openrouter", model: "test", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, stopReason: "toolUse", timestamp: 1,
} as never;
const ack = { id: "r1", role: "toolResult", toolCallId: "call-v", toolName: "visual", content: [{ type: "text", text: "Dispatched." }], details: "Dispatched.", isError: false, timestamp: 1 } as never;

function job(over: Partial<JobRecord>): JobRecord {
	return { id: "job_v", kind: "visual", chatId: "c1", toolCallId: "call-v", status: "running", activity: "drawing", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...over };
}

function card(jobs: JobRecord[], delivered: ReadonlyMap<string, DeliveredVisual> = new Map()): string {
	return renderToStaticMarkup(
		<JobsContext.Provider value={jobs}>
			<DeliveredVisualsContext.Provider value={delivered}>
				<VisualCard part={{ type: "tool-visual", state: "output-available", toolCallId: "call-v", output: "Dispatched." }} />
			</DeliveredVisualsContext.Provider>
		</JobsContext.Provider>,
	);
}

describe("figures in place", () => {
	it("the transcript knows each delivered figure by its call, and its delivery row shows nothing", () => {
		const steer = buildSubagentSteer({ id: "job_v", kind: "visual", toolCallId: "call-v" }, { svg: SVG, notes: "checked" });
		const view = projectView([call, ack, steer]);
		const delivery = view.at(-1)!;
		assert.deepEqual([...visualCallIds(view)], ["call-v"]);
		assert.deepEqual(deliveredVisuals(view).get("call-v"), { messageId: delivery.id, result: { svg: SVG, notes: "checked" }, inverted: false });
		assert.equal(shownAtCall(delivery, visualCallIds(view)), true);
		assert.equal(shownAtCall(delivery, new Set()), false, "a figure whose call is not in the transcript keeps its own row");
		const research = projectView([buildSubagentSteer({ id: "job_r", kind: "research", toolCallId: "call-r" }, { brief: "b", sources: [] })]).at(-1)!;
		assert.equal(shownAtCall(research, new Set(["call-r"])), false, "only figures move");
	});

	it("while it is drawn the call shows the live box; once drawn, the figure itself, before any delivery", () => {
		const drawing = card([job({})]);
		assert.ok(drawing.includes('data-testid="dispatch-card"'));
		assert.ok(!drawing.includes('data-testid="visual-card"'));
		const drawn = card([job({ status: "done", activity: "finished", result: { svg: SVG }, delivery: { kind: "result", status: "pending" } })]);
		assert.ok(drawn.includes('data-testid="visual-card"'), "shown at the call while delivery waits on an open question");
		assert.ok(!drawn.includes('data-testid="dispatch-settled"'));
	});

	it("a delivered figure keeps its saved inversion; a failed one shows its failure in place", () => {
		const delivered = new Map([["call-v", { messageId: "steer_job_v", result: { svg: SVG }, inverted: true }]]);
		assert.match(card([], delivered), /hue-rotate/, "the saved invert state seeds the figure");
		const failed = card([job({ status: "done", result: { svg: "", notes: "The maker gave up." } })]);
		assert.ok(failed.includes('data-testid="visual-card-failed"'));
		assert.match(failed, /The maker gave up\./);
		const error = card([job({ status: "error", error: "FAILED: crashed" })]);
		assert.ok(error.includes('data-testid="dispatch-settled"') && error.includes("failed"), "a job with no result keeps the box");
	});
});
