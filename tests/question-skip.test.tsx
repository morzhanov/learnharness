import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { QuestionDock } from "../components/question-dock.tsx";
import type { QuestionAnswerData, QuizToolInput } from "../src/core/question-core.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const input = {
	type: "check", nodeId: "n", question: "Is it so?",
	options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }], correctAnswer: "yes", explanation: "It is.",
} as unknown as QuizToolInput;

async function mount(toolName: "quiz" | "probe", onSubmit: (answer: QuestionAnswerData) => void) {
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(<QuestionDock toolName={toolName} toolCallId="q1" input={input}
		expanded onExpand={() => {}} onSubmit={onSubmit} phase={toolName === "quiz" ? "teach" : "probe"} />));
	return { host, unmount: async () => { await act(async () => root.unmount()); host.remove(); } };
}

// Skip (owner, 2026-12-17): a teach-phase question is skipped to go on with
// the teaching; it is sent as an answer that carries only the skip.
test("Skip on a teaching question sends a skipped answer, whatever is selected", async () => {
	const sent: QuestionAnswerData[] = [];
	const { host, unmount } = await mount("quiz", (answer) => sent.push(answer));
	try {
		await act(async () => { host.querySelector<HTMLButtonElement>('[role="radio"]')!.click(); });
		await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="question-skip"]')!.click(); });
		assert.equal(sent.length, 1);
		assert.equal(sent[0]!.skipped, true);
		assert.deepEqual(sent[0]!.answers, []);
		assert.equal(sent[0]!.correct, undefined);
		assert.equal(sent[0]!.confidence, undefined);
	} finally { await unmount(); }
});

test("a probe question has no Skip", async () => {
	const { host, unmount } = await mount("probe", () => {});
	try {
		assert.equal(host.querySelector('[data-testid="question-skip"]'), null);
		assert.match(host.textContent!, /Submit answer/);
	} finally { await unmount(); }
});
