/** Quiet sessions reach the graph: a session that went quiet under the chunk budget has its rest mapped. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { coverageSlots } from "../src/core/coverage.ts";
import type { ChatSummary, CoverageEntry } from "../src/core/contracts.ts";
import { newUserMessage, type LhMessage } from "../src/core/native-messages.ts";
import { ModelsNotConfiguredError } from "../src/core/settings.ts";
import { QUIET_MS, RECENT_MS, quietSessionDue, sweepQuietSessions, type QuietSweepDeps } from "../src/server/quiet-extraction.ts";

const NOW = Date.parse("2026-12-04T15:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const teacher = (id: string, text: string) => ({
	id, role: "assistant", content: [{ type: "text", text }], api: "openai-completions", provider: "openrouter", model: "test",
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, stopReason: "stop", timestamp: 1,
}) as unknown as LhMessage;
const lesson: LhMessage[] = [newUserMessage("Teach me angles."), teacher("a1", "An angle is two rays from one point. ".repeat(20))];

function summary(id: string, over: Partial<ChatSummary> = {}): ChatSummary {
	return { id, title: id, createdAt: ago(RECENT_MS), updatedAt: ago(QUIET_MS + 60_000), kind: "teach", messageCount: lesson.length, phase: "teach", pendingQuestion: false, pendingProblem: false, ...over } as ChatSummary;
}

function deps(chats: ChatSummary[], over: Partial<QuietSweepDeps> = {}) {
	const coverage: CoverageEntry[] = [];
	const runs: string[] = [];
	const logs: string[] = [];
	const d: QuietSweepDeps = {
		listChats: () => chats,
		getMessages: () => lesson,
		readCoverage: () => coverage,
		graphEnabled: () => true,
		turnRunning: () => false,
		extracting: () => false,
		runExtraction: async (chatId) => {
			runs.push(chatId);
			for (const slot of coverageSlots(lesson)) if (slot.tokens) coverage.push({ chatId, fp: slot.fp, tokens: slot.tokens, foldedAt: new Date(NOW).toISOString() });
		},
		log: (message) => logs.push(message),
		...over,
	};
	return { d, runs, logs, coverage };
}

describe("quiet sessions reach the graph", () => {
	it("a teaching session is due once quiet for ten minutes, within the last week, with something unmapped", () => {
		const state = { uncoveredCount: 3, turnRunning: false, extracting: false };
		assert.equal(quietSessionDue({ kind: "teach", updatedAt: ago(QUIET_MS) }, NOW, state), true);
		assert.equal(quietSessionDue({ kind: "teach", updatedAt: ago(QUIET_MS - 1000) }, NOW, state), false, "not quiet yet");
		assert.equal(quietSessionDue({ kind: "teach", updatedAt: ago(RECENT_MS + 1000) }, NOW, state), false, "too old: left to the button");
		assert.equal(quietSessionDue({ kind: "practice", updatedAt: ago(QUIET_MS) }, NOW, state), false, "practice writes nothing to the graph");
		assert.equal(quietSessionDue({ kind: "teach", updatedAt: ago(QUIET_MS) }, NOW, { ...state, uncoveredCount: 0 }), false);
		assert.equal(quietSessionDue({ kind: "teach", updatedAt: ago(QUIET_MS) }, NOW, { ...state, turnRunning: true }), false);
		assert.equal(quietSessionDue({ kind: "teach", updatedAt: ago(QUIET_MS) }, NOW, { ...state, extracting: true }), false);
		assert.equal(quietSessionDue({ kind: "teach", updatedAt: ago(QUIET_MS) }, NOW, { ...state, attemptedAt: ago(QUIET_MS) }), false, "this version was tried");
	});

	it("a sweep maps a finished short lesson once; the next sweep finds nothing left", async () => {
		const { d, runs, logs } = deps([summary("chat_short"), summary("chat_busy"), summary("chat_practice", { kind: "practice" }), summary("chat_fresh", { updatedAt: ago(60_000) })], { turnRunning: (id) => id === "chat_busy" });
		const attempted = new Map<string, string>();
		assert.deepEqual(await sweepQuietSessions(d, attempted, NOW), ["chat_short"]);
		assert.match(logs[0]!, /\[chat chat_short\] quiet for 11 min with 1 unmapped message \(\d+ tokens\): mapping them/);
		assert.deepEqual(await sweepQuietSessions(d, attempted, NOW), [], "already mapped");
		assert.deepEqual(runs, ["chat_short"]);
	});

	it("a failed or skipped run is not retried until the session changes, and the graph switch stops it all", async () => {
		const chat = summary("chat_x");
		let calls = 0;
		const { d, logs } = deps([chat], { runExtraction: async () => { calls++; throw new ModelsNotConfiguredError(["cheap"]); } });
		const attempted = new Map<string, string>();
		await sweepQuietSessions(d, attempted, NOW);
		await sweepQuietSessions(d, attempted, NOW);
		assert.equal(calls, 1);
		assert.match(logs.at(-1)!, /quiet-session extraction skipped/);
		chat.updatedAt = ago(QUIET_MS + 1000);
		await sweepQuietSessions(d, attempted, NOW);
		assert.equal(calls, 2, "the session changed: tried again");
		const off = deps([summary("chat_y")], { graphEnabled: () => false });
		assert.deepEqual(await sweepQuietSessions(off.d, new Map(), NOW), []);
		assert.deepEqual(off.runs, []);
	});
});
