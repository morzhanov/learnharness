import type { ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import type { JsonObject, Message, ToolResultMessage } from "@earendil-works/pi-ai";

import { addLiveProcess, getLiveProcess, removeLiveProcess, type LiveProcess } from "../claude-code/live-processes.ts";
import { conversationForReuse } from "../claude-code/reuse-context.ts";
import { offerWorkerContinuation } from "../worker-request-admission.ts";
import { killProcessTree } from "./process-tree.ts";
import type { PendingToolCall, ToolBridge } from "./tool-bridge.ts";
import type { AssistantTurn } from "./turn.ts";

// A tool call reaches the bridge over HTTP while the CLI reports its progress
// on stdout, two channels with no shared order. Admission waits until both
// agree on the batch; past this, the authenticated calls are admitted as they are.
export const BATCH_GRACE_MS = 2_000;

/** Test seam (the liveProcessIdleTimeoutMs idiom). */
export const batchGraceMs = { current: BATCH_GRACE_MS };

// A CLI exiting normally closes its pipes at once. A process that inherited
// one of them can hold it open, and then `close` never comes; past this, the
// exit alone ends the turn and frees its resources.
const EXIT_DRAIN_MS = 1_000;

export const ABORT_MESSAGE = "Request was aborted";

export type TurnDirs = { cwd: string; privateDir: string };

/** An empty working directory for the CLI, and a private one for the files handed to it. */
export async function createTurnDirs(prefix: string): Promise<TurnDirs> {
	const cwd = await mkdtemp(join(tmpdir(), `${prefix}-cwd-`));
	try {
		return { cwd, privateDir: await mkdtemp(join(tmpdir(), `${prefix}-private-`)) };
	} catch (error) {
		await rm(cwd, { recursive: true, force: true });
		throw error;
	}
}

export async function removeTurnResources(bridge: ToolBridge | null, dirs: TurnDirs): Promise<void> {
	await Promise.all([
		bridge?.close(),
		rm(dirs.cwd, { recursive: true, force: true }),
		rm(dirs.privateDir, { recursive: true, force: true }),
	]);
}

/** A tool call the CLI has reported on stdout. Arguments are compared only when
 *  the CLI reports them as it sends them. */
type Announcement = { name: string; arguments?: JsonObject };

/**
 * One CLI process standing in for a model. It outlives a single model request:
 * when the CLI calls a LearnHarness tool the request ends with that call, the
 * process stays parked on it, and the next request — the one carrying the
 * tool's result — answers the call and continues the same process.
 *
 * A subclass reads its CLI's protocol and feeds `turn`; this class owns the
 * lifecycle every such CLI shares.
 */
export abstract class HeldToolProcess implements LiveProcess {
	toolCallIds: string[] = [];
	protected closed = false;
	protected stopping = false;
	private stderr = "";
	private signal: AbortSignal | undefined;
	private workerOwner: AbortSignal | undefined;
	private admitted: PendingToolCall[] = [];
	private graceTimer: NodeJS.Timeout | undefined;
	private exitTimer: NodeJS.Timeout | undefined;
	private holdTimer: NodeJS.Timeout | undefined;
	private pendingError: string | undefined;
	/** Calls the CLI has announced that no bridge call has been matched to yet. */
	private announced: Announcement[] = [];

	constructor(
		/** How the process is named in errors: the executable the user installed. */
		private readonly label: string,
		protected readonly child: ChildProcess,
		protected readonly bridge: ToolBridge | null,
		private readonly dirs: TurnDirs,
		protected turn: AssistantTurn,
		readonly owner: symbol,
		readonly sessionId: string | undefined,
		private readonly configuration: unknown,
		private conversation: unknown[],
	) {}

	/** How long a parked call may wait before the process is retired, for a
	 *  CLI that gives up on a tool call sooner than the shared idle timeout. */
	protected get holdLimitMs(): number | undefined { return undefined; }

	/** The process is gone; release whatever the subclass still holds open. */
	protected onClosed(): void {}

	/** Parked on tool calls whose request has ended: the CLI is only waiting. */
	protected get parked(): boolean { return this.turn.finished; }

	/** The CLI reported, on stdout, a tool call it is making through the bridge. */
	protected announce(name: string, args?: JsonObject): void {
		this.announced.push({ name, arguments: args });
		this.flushAdmissions();
	}

	/** What is left of the announcements once each waiting call has taken its own. */
	private matchAnnounced(pending: PendingToolCall[]): { unannounced: boolean; left: Announcement[] } {
		const left = [...this.announced];
		let unannounced = false;
		for (const call of pending) {
			const index = left.findIndex((entry) => entry.name === call.name && (entry.arguments === undefined || isDeepStrictEqual(entry.arguments, call.arguments)));
			if (index >= 0) left.splice(index, 1);
			else unannounced = true;
		}
		return { unannounced, left };
	}

	/** Start watching the process. The subclass has attached its protocol reader. */
	protected watch(signal: AbortSignal | undefined): void {
		this.child.once("close", (code: number | null) => this.handleClose(code));
		this.child.once("exit", (code: number | null) => {
			// Not unref'd: the turn's files and bridge must be released even
			// when nothing else keeps this process alive. `close` clears it.
			this.exitTimer = setTimeout(() => this.handleClose(code), EXIT_DRAIN_MS);
		});
		this.child.once("error", (error) => {
			console.error(`${this.label} process failed:`, error);
			this.turn.fail(`${this.label} failed to start`, "error");
			this.handleClose(null);
		});
		this.child.stderr?.setEncoding("utf8");
		this.child.stderr?.on("data", (chunk: string) => { this.stderr = (this.stderr + chunk).slice(-65_536); });
		this.setSignal(signal);
	}

	canContinue(owner: symbol, sessionId: string | undefined, configuration: unknown, messages: Message[], results: ToolResultMessage[]): boolean {
		const conversation = conversationForReuse(messages);
		return !this.stopping && owner === this.owner && !!sessionId && sessionId === this.sessionId
			&& isDeepStrictEqual(configuration, this.configuration)
			&& isDeepStrictEqual(conversation.slice(0, this.conversation.length), this.conversation)
			&& conversation.length === this.conversation.length + this.admitted.length
			&& results.length === this.admitted.length
			&& new Set(results.map((result) => result.toolCallId)).size === results.length
			&& this.admitted.every((call) => results.some((result) => result.toolCallId === call.id && result.toolName === call.name));
	}

	continueTurn(turn: AssistantTurn, messages: Message[], results: ToolResultMessage[], signal: AbortSignal | undefined): void {
		removeLiveProcess(this);
		const admitted = this.admitted;
		this.admitted = [];
		this.toolCallIds = [];
		this.conversation = structuredClone(conversationForReuse(messages));
		this.turn = turn;
		this.workerOwner = undefined;
		this.setSignal(signal);
		clearTimeout(this.holdTimer);
		if (this.stopping) return;
		for (const call of admitted) {
			const result = results.find((candidate) => candidate.toolCallId === call.id)!;
			this.bridge?.resolveToolCall(call, result);
		}
		// A sibling call the CLI made alongside the answered one is already waiting.
		this.flushAdmissions();
	}

	kill(): void {
		this.pendingError = undefined;
		this.workerOwner = undefined;
		this.setSignal(undefined);
		this.stopChild();
	}

	fail(message: string): void {
		if (this.stopping || this.closed) return;
		// The request that carried these calls has already ended. Keep the
		// failure for the continuation instead of replaying as if nothing happened.
		if (this.sessionId && this.turn.finished && this.toolCallIds.length > 0) this.pendingError = message;
		this.turn.fail(message, "error");
		if (this.pendingError) {
			this.stopChild();
			addLiveProcess(this);
		} else this.kill();
	}

	consumeFailure(owner: symbol, turn: AssistantTurn): boolean {
		if (owner !== this.owner || !this.pendingError) return false;
		const message = this.pendingError;
		this.pendingError = undefined;
		this.kill();
		turn.fail(message, "error");
		return true;
	}

	/** A call reached the bridge. */
	onBridgeCall(): void {
		this.flushAdmissions();
	}

	/** The proxy dropped a call. Ours to report only when the process is still meant to be waiting on it. */
	cancelCall(call: PendingToolCall): void {
		if (this.stopping || this.closed) return;
		if (this.admitted.some((admitted) => admitted.id === call.id)) this.fail(`${this.label} withdrew a tool call that was waiting for its result`);
	}

	/** Report waiting bridge calls to pi as this message's tool calls. */
	protected flushAdmissions(force = false): void {
		if (this.stopping || this.turn.finished || !this.bridge) return;
		const pending = this.bridge.getPendingToolCalls();
		if (pending.length === 0) return;
		// The two sides must agree before the message closes: a call whose
		// announcement has not been read yet may still have text ahead of it,
		// and an announced call that has not arrived yet belongs to this same
		// batch. Wait for the other side, briefly.
		const { unannounced, left } = this.matchAnnounced(pending);
		if (!force && (unannounced || left.length > 0)) {
			this.graceTimer ??= setTimeout(() => { this.graceTimer = undefined; this.flushAdmissions(true); }, batchGraceMs.current);
			this.graceTimer.unref();
			return;
		}
		clearTimeout(this.graceTimer);
		this.graceTimer = undefined;
		this.announced = left;
		this.admitted = pending;
		this.toolCallIds = pending.map((call) => call.id);
		this.turn.admit(pending.map((call) => ({ type: "toolCall", id: call.id, name: call.name, arguments: call.arguments })));
		this.conversation.push(...structuredClone(conversationForReuse([this.turn.getMessage()])));
		if (!this.sessionId) {
			// No trusted scope to continue in: return the batch, then replay afresh.
			this.kill();
			return;
		}
		addLiveProcess(this);
		const limit = this.holdLimitMs;
		if (limit !== undefined) {
			// Retired here, before the CLI gives up on the call by itself: the
			// result then replays into a fresh process.
			this.holdTimer = setTimeout(() => this.kill(), limit);
			this.holdTimer.unref();
		}
		const parkedTurn = this.turn;
		const request = this.signal;
		offerWorkerContinuation(request, {
			message: parkedTurn.getMessage(),
			handoff: (owner) => {
				if (this.turn !== parkedTurn || this.signal !== request || (!this.pendingError && (this.stopping || this.closed))) return;
				// Ending this request aborts its signal as cleanup. The parked
				// process now belongs to the worker run, until continueTurn
				// installs the next request's signal.
				this.workerOwner = owner;
				this.setSignal(owner);
				return () => { if (this.turn === parkedTurn && this.workerOwner === owner) this.kill(); };
			},
		});
	}

	private readonly abort = () => {
		this.turn.fail(ABORT_MESSAGE, "aborted");
		this.kill();
	};

	private setSignal(signal: AbortSignal | undefined): void {
		this.signal?.removeEventListener("abort", this.abort);
		this.signal = signal;
		signal?.addEventListener("abort", this.abort, { once: true });
		if (signal?.aborted) this.abort();
	}

	private stopChild(): void {
		removeLiveProcess(this);
		if (this.stopping || this.closed) return;
		this.stopping = true;
		clearTimeout(this.graceTimer);
		clearTimeout(this.holdTimer);
		if (this.child.pid === undefined) this.child.kill("SIGKILL");
		else killProcessTree(this.child.pid);
	}

	private handleClose(code: number | null): void {
		if (this.closed) return;
		this.closed = true;
		clearTimeout(this.graceTimer);
		clearTimeout(this.exitTimer);
		clearTimeout(this.holdTimer);
		this.onClosed();
		removeLiveProcess(this);
		if (this.pendingError) addLiveProcess(this);
		// A parked worker still owns the pending error after the child exits.
		if (!this.pendingError || !this.workerOwner) this.setSignal(undefined);
		const stderr = this.stderr.trim();
		if (stderr) console.error(`${this.label} stderr:`, stderr);
		const lastLine = stderr.split("\n").map((line) => line.trim()).filter(Boolean).at(-1)?.slice(0, 300);
		this.turn.fail(`${this.label} exited with code ${code}${lastLine ? `: ${lastLine}` : ""}`, "error");
		removeTurnResources(this.bridge, this.dirs).catch((error: unknown) => {
			console.error(`${this.label} cleanup failed:`, error);
		});
	}
}

type ProcessClass<T extends HeldToolProcess> = abstract new (...args: never[]) => T;

/** Answer the tool calls a parked process of this kind is waiting on, if the
 *  request is the continuation of the one that parked it. */
export function continueLiveProcess<T extends HeldToolProcess>(
	kind: ProcessClass<T>,
	turn: AssistantTurn,
	owner: symbol,
	sessionId: string | undefined,
	configuration: unknown,
	messages: Message[],
	signal: AbortSignal | undefined,
): boolean {
	const assistantIndex = messages.findLastIndex((message) => message.role === "assistant");
	const assistant = messages[assistantIndex];
	if (assistant?.role !== "assistant") return false;
	const ids = assistant.content.flatMap((block) => block.type === "toolCall" ? [block.id] : []);
	const process = getLiveProcess(ids, owner, sessionId);
	if (!(process instanceof kind)) return false;
	if (process.consumeFailure(owner, turn)) return true;
	const trailing = messages.slice(assistantIndex + 1);
	const results = trailing.filter((message) => message.role === "toolResult");
	if (trailing.length !== results.length || !process.canContinue(owner, sessionId, configuration, messages, results)) {
		process.kill();
		return false;
	}
	process.continueTurn(turn, messages, results, signal);
	return true;
}
