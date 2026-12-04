/**
 * Quiet sessions reach the graph (Noema fork, 2026-12-04).
 *
 * A session's extraction fires after a turn only once its unmapped
 * transcript reaches the chunk budget (turn-service triggerExtraction), so a
 * session that ends under it, a whole short lesson, never reached the graph
 * without the manual Extract button. A sweep now maps the rest of any
 * teaching session that has been quiet for QUIET_MS: no turn in flight, no
 * extraction running for it (the run registries are process-wide), the
 * graph on, and not a practice session (practice writes nothing to the
 * graph). An attempt is not repeated until the session changes, so a failing
 * or skipped run does not retry every sweep. The sweep starts when the
 * server's composition root first loads, so after a restart it catches up
 * sessions that went quiet meanwhile; sessions quiet for longer than
 * RECENT_MS are left to the manual button, so an old library of sessions is
 * never mapped wholesale behind the learner's back.
 */
import { coverageOf } from "../core/coverage.ts";
import type { ChatKind, ChatSummary, CoverageEntry } from "../core/contracts.ts";
import type { LhMessage } from "../core/native-messages.ts";
import { ModelsNotConfiguredError, ProviderKeyMissingError } from "../core/settings.ts";

export const QUIET_MS = 10 * 60_000;
export const RECENT_MS = 7 * 24 * 60 * 60_000;
export const SWEEP_MS = 60_000;

/** Whether a session is due to have its rest mapped now. Pure. */
export function quietSessionDue(
	chat: { kind: ChatKind; updatedAt: string },
	now: number,
	state: { uncoveredCount: number; turnRunning: boolean; extracting: boolean; attemptedAt?: string },
): boolean {
	if (chat.kind === "practice" || state.turnRunning || state.extracting || state.uncoveredCount === 0) return false;
	const at = Date.parse(chat.updatedAt);
	if (!Number.isFinite(at) || now - at < QUIET_MS || now - at > RECENT_MS) return false;
	return state.attemptedAt !== chat.updatedAt;
}

export interface QuietSweepDeps {
	listChats(): ChatSummary[];
	getMessages(chatId: string): ReadonlyArray<LhMessage> | null;
	readCoverage(): ReadonlyArray<CoverageEntry>;
	graphEnabled(): boolean;
	turnRunning(chatId: string): boolean;
	extracting(chatId: string): boolean;
	runExtraction(chatId: string): Promise<unknown>;
	log(message: string): void;
}

/** One sweep: map the rest of each due session, one at a time. `attempted`
 *  remembers, per session, the version last tried. Returns the sessions run. */
export async function sweepQuietSessions(deps: QuietSweepDeps, attempted: Map<string, string>, now: number): Promise<string[]> {
	if (!deps.graphEnabled()) return [];
	const ran: string[] = [];
	let coverage: ReadonlyArray<CoverageEntry> | undefined;
	for (const chat of deps.listChats()) {
		// The cheap filters first: most sessions are old, busy or practice.
		if (!quietSessionDue(chat, now, { uncoveredCount: 1, turnRunning: deps.turnRunning(chat.id), extracting: deps.extracting(chat.id), attemptedAt: attempted.get(chat.id) })) continue;
		const messages = deps.getMessages(chat.id);
		if (!messages) continue;
		coverage ??= deps.readCoverage();
		const { uncoveredCount, uncoveredTokens } = coverageOf(messages, coverage, chat.id);
		if (uncoveredCount === 0) continue;
		attempted.set(chat.id, chat.updatedAt);
		deps.log(`[chat ${chat.id}] quiet for ${Math.round((now - Date.parse(chat.updatedAt)) / 60_000)} min with ${uncoveredCount} unmapped message${uncoveredCount === 1 ? "" : "s"} (${uncoveredTokens} tokens): mapping them`);
		try {
			await deps.runExtraction(chat.id);
			coverage = undefined;
			ran.push(chat.id);
		} catch (err) {
			if (err instanceof ModelsNotConfiguredError || err instanceof ProviderKeyMissingError) deps.log(`[chat ${chat.id}] quiet-session extraction skipped: ${err.envelope.error}`);
			else deps.log(`[chat ${chat.id}] quiet-session extraction failed: ${err instanceof Error ? err.message : String(err)}`);
		}
	}
	return ran;
}

type QuietGlobal = { __lhQuietExtraction?: true };

/** Start the sweep, once per process (the composition root may load in more
 *  than one module instance). Never under tests. */
export function startQuietSessionExtraction(deps: QuietSweepDeps): void {
	if (process.env.NODE_ENV === "test") return;
	const g = globalThis as typeof globalThis & QuietGlobal;
	if (g.__lhQuietExtraction) return;
	g.__lhQuietExtraction = true;
	const attempted = new Map<string, string>();
	let busy = false;
	const timer = setInterval(() => {
		if (busy) return;
		busy = true;
		sweepQuietSessions(deps, attempted, Date.now())
			.catch((err: unknown) => deps.log(`quiet-session sweep failed: ${err instanceof Error ? err.message : String(err)}`))
			.finally(() => { busy = false; });
	}, SWEEP_MS);
	timer.unref?.();
}
