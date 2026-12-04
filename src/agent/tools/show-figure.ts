import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import type { ShowFigureDetails, VisualResult } from "../../core/contracts.ts";
import type { JobStore } from "../../core/ports.ts";

/**
 * show_figure: show a figure the session's `visual` job already drew again,
 * at this point of the lesson. Instant and model-free, the figure twin of
 * show_image. Teacher only. Its use: an explanation after a question that
 * reasons from the figure shown before that question, so the learner need
 * not scroll back.
 *
 * The figure lands in the record (`details` → the tool part's output →
 * ShowFigureCard), whole, so the record shows it without the job file. The
 * teacher's result is one text line.
 */

const showFigureInput = Type.Object({
	job: Type.String({ minLength: 1, description: "The figure's job id, from the acknowledgement of the visual call that drew it (job_…)" }),
});

export function createShowFigureTool(ctx: { chatId: string; jobStore: Pick<JobStore, "getJob"> }): AgentTool<typeof showFigureInput> {
	return {
		name: "show_figure",
		label: "show_figure",
		description:
			"Show a figure already drawn in this session again, at this point of the lesson: instantly, at no cost. " +
			"Use it when the explanation here reasons from a figure shown earlier, above a question, so the learner need not scroll back. " +
			"Give the figure's job id from the acknowledgement of the visual call that drew it. " +
			"Call visual for a new figure only when the argument needs different marks.",
		parameters: showFigureInput,
		execute: serverExecute("show_figure", showFigureInput, async ({ job: jobId }): Promise<{ text: string; details: ShowFigureDetails }> => {
			const job = ctx.jobStore.getJob(jobId.trim());
			if (!job || job.chatId !== ctx.chatId) throw new Error(`There is no figure ${jobId} in this session.`);
			if (job.kind !== "visual") throw new Error(`${jobId} is a ${job.kind} job, not a figure.`);
			if (job.status === "running") throw new Error(`The figure ${jobId} is still being drawn. It shows where you called visual as soon as it is done.`);
			const result = job.result as VisualResult | undefined;
			if (job.status !== "done" || typeof result?.svg !== "string" || !result.svg) throw new Error(`The figure ${jobId} could not be made, so there is nothing to show.`);
			return { text: `Shown to the learner again: figure ${job.id}.`, details: { jobId: job.id, toolCallId: job.toolCallId, result } };
		}),
	};
}
