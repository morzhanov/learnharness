"use client";

import { useContext, useRef, useState } from "react";
import { ChatActionsContext } from "@/components/chat";
import { DeliveredVisualsContext, JobsContext } from "@/components/jobs-context";
import { DownloadIcon, MaximizeIcon } from "lucide-react";
import { InvertDiscIcon } from "@/components/artifacts/invert-disc";
import { Toggle } from "@/components/settings/controls";
import { useSessionMermaid } from "@/components/session-overlay";
import { downloadFile } from "@/components/artifacts/download";
import { SavePictureButton, SendPictureButton, imagePicture } from "@/components/artifacts/save-picture";
import { DispatchCard } from "@/components/artifacts/dispatch-card";
import { SvgImage } from "@/components/artifacts/svg-image";
import { embedLearnerImage, type ArtifactPartProps, type ShowFigureDetails, type VisualResult } from "@/src/core";
import { ToolCallCard } from "@/components/artifacts/tool-call-card";
import { useImageSnapshot } from "./use-image-snapshot";

/**
 * Visual artifact card (W6 → ack protocol): the tool part's output is the
 * dispatch ack. While the figure is drawn the box is the DispatchCard (live
 * status via the chat view's jobs feed); once it is drawn, the figure itself
 * shows HERE, where the teacher placed the call in its message, at once,
 * even while a question holds back its delivery to the teacher. The delivery
 * row then shows nothing (transcript-rows shownAtCall); its record still
 * carries the figure and the invert state.
 *
 * Both display modes use an SVG image document: generated markup and its
 * styles never join the app's DOM. Downloads still contain the original SVG.
 */

/** The svg root's DECLARED width in px, when there is one — the natural
 *  size the card displays at instead of stretching to full width (owner,
 *  2026-10-07). %, em, "auto", or a missing attribute → null (the caller
 *  falls back to full-width). Pure. */
export function svgNaturalWidth(svg: string): number | null {
	const m = /<svg\b[^>]*?\bwidth\s*=\s*["']([^"']+)["'][^>]*>/i.exec(svg);
	if (!m) return null;
	const value = m[1]!.trim();
	const px = /^(\d+(?:\.\d+)?)(?:px)?$/i.exec(value);
	if (!px) return null;
	const n = Number.parseFloat(px[1]!);
	return Number.isFinite(n) && n > 0 ? n : null;
}

export function VisualCard({ part }: ArtifactPartProps) {
	const jobs = useContext(JobsContext);
	const delivered = useContext(DeliveredVisualsContext).get(part.toolCallId);
	if (part.state !== "output-available") return null;
	// The delivered record first; before delivery, the finished job's result.
	const job = jobs.find((candidate) => candidate.toolCallId === part.toolCallId);
	const result = delivered?.result ?? (job?.status === "done" ? job.result : undefined);
	if (result !== undefined) return <VisualOutputCard output={result} messageId={delivered?.messageId} initialInverted={delivered?.inverted ?? false} />;
	return <DispatchCard toolCallId={part.toolCallId} kind="visual" />;
}

function isShowFigureDetails(value: unknown): value is ShowFigureDetails {
	const v = value as Partial<ShowFigureDetails> | null | undefined;
	return typeof v?.jobId === "string" && typeof v.toolCallId === "string" && typeof v.result?.svg === "string" && v.result.svg.length > 0;
}

/** show_figure: a figure the session already drew, shown again here. It
 *  starts with the invert state saved on its first showing; switching it
 *  here changes only this copy. A refused or running call keeps the quiet
 *  tool-call card, which says why. */
export function ShowFigureCard({ part }: ArtifactPartProps) {
	const delivered = useContext(DeliveredVisualsContext);
	if (part.state !== "output-available" || !isShowFigureDetails(part.output)) return <ToolCallCard part={part} />;
	const figure = part.output;
	return <VisualOutputCard output={figure.result} initialInverted={delivered.get(figure.toolCallId)?.inverted ?? false} />;
}

/** The figure itself — exported: the steer card renders the delivered artifact. */
export function VisualOutputCard({
	output,
	messageId,
	initialInverted = false,
}: {
	output: unknown;
	messageId?: string;
	initialInverted?: boolean;
}) {
	const result = output as VisualResult | undefined;
	const snapshot = useImageSnapshot(result?.image?.snapshotId);
	const svg = result?.image && snapshot.image ? embedLearnerImage(result.svg, snapshot.image) : result?.svg ?? "";
	const overlay = useSessionMermaid();
	const actions = useContext(ChatActionsContext);
	// Brightness inversion (owner, 2026-10-07): the switch state PERSISTS on
	// the steer record (details.ui.inverted) — seeded here, written through
	// the silent artifact-ui route on toggle; without a chat page (tests,
	// previews) it stays local-only. The toggled state also feeds the
	// fullscreen overlay (openFigure).
	const [inverted, setInverted] = useState(initialInverted);
	const imageRef = useRef<HTMLImageElement>(null);
	const toggleInverted = (next: boolean) => {
		setInverted(next);
		if (!actions?.chatId || !messageId) return;
		void fetch(`/api/chats/${actions.chatId}/artifact-ui`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ input: { messageId, inverted: next } }),
		}).catch(() => {});
	};
	const natural = result && typeof result.svg === "string" ? svgNaturalWidth(result.svg) : null;
	if (!result || typeof result.svg !== "string") {
		return (
			<div className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">
				Figure completed, but the result could not be displayed.
			</div>
		);
	}
	const failed = result.svg.length === 0;
	// An annotated learner image (issue #363) is a photo: inverting it
	// shows a negative, so it never inverts and shows no switch.
	const invertible = result.image === undefined;
	const shownInverted = invertible && inverted;
	// The picture buttons draw the figure as shown (owner, 2026-12-06).
	const figurePicture = () => {
		if (!imageRef.current) throw new Error("The figure is not on screen.");
		return imagePicture(imageRef.current, { inverted: shownInverted });
	};
	if (failed) {
		return (
			<div className="rounded-xl border bg-card p-4 text-card-foreground" data-testid="visual-card-failed">
				<div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
					Figure
					<span className="rounded bg-error/15 px-1.5 py-0.5 text-error">failed</span>
				</div>
				<p className="mt-2 text-sm text-muted-foreground">{result.notes ?? "The figure could not be drawn."}</p>
			</div>
		);
	}
	if (result.image && !snapshot.image) return <div className="my-4 text-sm text-muted-foreground" role="status">{snapshot.failed ? "Image snapshot could not be loaded." : "Loading image…"}</div>;
	return (
		/* NO CARD CHROME (owner round, 2026-10-07): the figure is document
		   material — no border, no padding box. Image first, then the CAPTION
		   ROW below: "Figure" left, the controls right, both edges following
		   the IMAGE's own width (the wrapper carries the natural-sizing law,
		   so the row hugs a centered narrow figure, not the column). */
		<div
			className={
				!invertible || natural !== null
					? "my-4 mx-auto w-fit max-w-full"
					: "my-4 w-full"
			}
			data-testid="visual-card"
		>
			{/* Ordinary figures keep their natural-width/full-width sizing law.
			   Learner-image annotations use intrinsic auto sizing with a 60vh cap;
			   width and height shrink together, with no cropping or enlargement.
			   The invert filter rides the bg-white holder, so the backing flips
			   white→black together with the strokes; transparent areas ARE the
			   backing. */}
			<div
				className={
					!invertible || natural !== null
						? "w-fit max-w-full overflow-hidden rounded-lg bg-white"
						: "w-full overflow-hidden rounded-lg bg-white"
				}
				style={{ filter: shownInverted ? "invert(1) hue-rotate(180deg)" : undefined }}
				data-testid="visual-svg"
			>
				<SvgImage
					ref={imageRef}
					svg={svg}
					width={natural ?? undefined}
					className={
						!invertible
							? "block h-auto w-auto max-h-[60vh] max-w-full"
							: natural !== null ? "block h-auto max-w-full" : "block h-auto w-full"
					}
				/>
			</div>
			<div className={
				!invertible
					? "mt-2 flex w-0 min-w-full flex-wrap items-center justify-between gap-2"
					: "mt-2 flex items-center justify-between gap-2"
			}>
				<div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Figure</div>
				<div className={!invertible ? "ml-auto flex items-center gap-1.5" : "flex items-center gap-1.5"}>
					{/* The invert affordance (owner round, 2026-10-07): the disc IS
					    the half-filled contrast circle; the tooltip names it. */}
					{invertible && (
						<Toggle
							checked={inverted}
							onChange={toggleInverted}
							label="Invert figure brightness"
							title="Invert colors"
							discIcon={<InvertDiscIcon className="size-3" />}
						/>
					)}
					{/* Save as PNG, as shown (owner, 2026-12-06): beside the SVG download,
					    and the same picture sent to the iPad. */}
					<SavePictureButton what="figure" label="Save figure as PNG to Pictures" testId="visual-save-png" picture={figurePicture} />
					<SendPictureButton what="figure" testId="visual-send" picture={figurePicture} />
					<button
						type="button"
						aria-label="Download figure as SVG"
						title="Download as SVG"
						onClick={() => downloadFile("figure.svg", svg, "image/svg+xml")}
						data-testid="visual-download"
						className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<DownloadIcon className="size-3.5" />
					</button>
					{overlay && (
						<button
							type="button"
							aria-label="Open figure fullscreen"
							title="Open fullscreen"
							onClick={() => overlay.openFigure(svg, shownInverted)}
							data-testid="visual-open"
							className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
						>
							<MaximizeIcon className="size-3.5" />
						</button>
					)}
				</div>
			</div>
		</div>
	);
}
