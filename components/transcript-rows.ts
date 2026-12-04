import type { LhViewMessage } from "@/src/core";

export function isSubagentSteer(message: LhViewMessage): boolean {
	return (message.metadata as { subagentResult?: unknown } | undefined)?.subagentResult != null;
}

/** Keep the latest learner turn and any live tail fully laid out. Background
 * deliveries and aborts carry teacher-facing text, not a new learner turn. */
export function newestLearnerTurnFrom(messages: readonly LhViewMessage[]): number {
	return messages.findLastIndex((message) => message.role === "user" && !isSubagentSteer(message)
		&& message.parts.some((part) => part.type === "text" || part.type === "image"));
}

/** A delivered figure, by the tool call that asked for it. */
export interface DeliveredVisual { messageId: string; result: unknown; inverted: boolean }

function steerMeta(message: LhViewMessage): { kind?: unknown; toolCallId?: unknown } | undefined {
	return (message.metadata as { subagentResult?: { kind?: unknown; toolCallId?: unknown } } | undefined)?.subagentResult;
}

function visualArtifact(message: LhViewMessage): { result?: unknown; ui?: { inverted?: unknown } } | undefined {
	const part = message.parts.find((candidate) => candidate.type === "data-subagent-artifact") as { data?: { kind?: unknown; result?: unknown; ui?: { inverted?: unknown } } } | undefined;
	return part?.data?.kind === "visual" ? part.data : undefined;
}

/** Every delivered figure, by the id of the `visual` call that asked for it:
 *  the figure is shown where that call sits in the teacher's message. */
export function deliveredVisuals(messages: readonly LhViewMessage[]): Map<string, DeliveredVisual> {
	const out = new Map<string, DeliveredVisual>();
	for (const message of messages) {
		const meta = steerMeta(message);
		const artifact = visualArtifact(message);
		if (meta?.kind !== "visual" || typeof meta.toolCallId !== "string" || !artifact) continue;
		out.set(meta.toolCallId, { messageId: message.id, result: artifact.result, inverted: artifact.ui?.inverted === true });
	}
	return out;
}

/** The ids of the `visual` calls in the transcript. */
export function visualCallIds(messages: readonly LhViewMessage[]): Set<string> {
	const out = new Set<string>();
	for (const message of messages) for (const part of message.parts) {
		const toolCallId = (part as { toolCallId?: unknown }).toolCallId;
		if (part.type === "tool-visual" && typeof toolCallId === "string") out.add(toolCallId);
	}
	return out;
}

/** A delivered figure whose call is in the transcript is shown at the call,
 *  so its delivery row shows nothing. Aborts and delivery failures still show. */
export function shownAtCall(message: LhViewMessage, calls: ReadonlySet<string>): boolean {
	const meta = steerMeta(message);
	return meta?.kind === "visual" && typeof meta.toolCallId === "string" && calls.has(meta.toolCallId) && visualArtifact(message) !== undefined;
}
