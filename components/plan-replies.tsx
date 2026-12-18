"use client";

/**
 * The learner's two replies to a presented plan (owner, 2026-12-18): start
 * the lesson as planned, or ask for a plan a little more compact. They show
 * above the composer while the tutor waits on the plan, and send the reply
 * as an ordinary message, so typing one still works the same.
 *
 * Compacting is bounded (owner: a 16-block plan must not come back as 4 or
 * 5 blocks): each request asks for about two-thirds of the blocks, never
 * fewer than half of the first plan's. The tutor's side of it is in
 * src/agent/prompts/teacher/10-planning.md, "A more compact plan".
 */
import type { Phase3 } from "@/src/core";
import { Button } from "@/components/ui/button";

interface ReplyMessage {
	role: string;
	parts: ReadonlyArray<{ type: string; state?: string; output?: unknown }>;
}

export interface PlanReplyState {
	/** Blocks in the plan on screen. */
	blocks: number;
	/** Blocks in the first plan presented. */
	first: number;
	/** Blocks a more compact plan should have, or null when it is as compact as it goes. */
	target: number | null;
	/** The fewest blocks a compact plan may have: half of the first plan's. */
	floor: number;
}

/** The share of the blocks one request keeps ("a little" more compact). */
const KEEP = 2 / 3;

export const PLAN_START_TEXT = "The plan looks good. Let's start.";

function planSize(message: ReplyMessage): number | null {
	for (let p = message.parts.length - 1; p >= 0; p--) {
		const part = message.parts[p]!;
		if (part.type !== "tool-plan_init" || part.state !== "output-available") continue;
		const nodes = (part.output as { tree?: { nodes?: unknown } } | undefined)?.tree?.nodes;
		if (Array.isArray(nodes) && nodes.length) return nodes.length;
	}
	return null;
}

/** Whether the tutor is waiting on a plan it just presented: the last message
 *  is the tutor's, in the plan phase, and holds the plan. A reply typed in
 *  between (a question about the plan) hides the buttons until the plan is
 *  presented again. */
export function planReplyState(messages: readonly ReplyMessage[], phase: Phase3 | undefined): PlanReplyState | null {
	const last = messages.at(-1);
	if (phase !== "plan" || last?.role !== "assistant") return null;
	const blocks = planSize(last);
	if (!blocks) return null;
	let first = blocks;
	for (const message of messages) {
		const size = message.role === "assistant" ? planSize(message) : null;
		if (size) { first = size; break; }
	}
	const floor = Math.ceil(first / 2);
	const target = Math.max(floor, Math.round(blocks * KEEP));
	return { blocks, first, floor, target: target < blocks ? target : null };
}

export function compactRequestText(state: PlanReplyState): string {
	return `Please make the plan a little more compact: about ${state.target} blocks instead of ${state.blocks}, and no fewer than ${state.floor}. Merge blocks that belong together and keep every objective.`;
}

export function PlanReplies({ state, disabled, onReply }: { state: PlanReplyState; disabled?: boolean; onReply: (text: string) => void }) {
	return (
		<div data-testid="plan-replies" className="pointer-events-auto mb-2 flex flex-wrap justify-end gap-1.5">
			<Button
				type="button"
				variant="outline"
				size="sm"
				data-testid="plan-compact"
				disabled={disabled || state.target === null}
				title={state.target === null ? `A plan is kept to at least half of the first one's ${state.first} blocks` : `Ask for about ${state.target} blocks instead of ${state.blocks}, with every objective kept`}
				onClick={() => { if (state.target !== null) onReply(compactRequestText(state)); }}
			>
				{state.target === null ? "As compact as it goes" : "A little more compact"}
			</Button>
			<Button type="button" size="sm" data-testid="plan-start" disabled={disabled} title="Start the lesson as planned" onClick={() => onReply(PLAN_START_TEXT)}>
				Looks good, start
			</Button>
		</div>
	);
}
