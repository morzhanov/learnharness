"use client";

/**
 * Save as PNG (Noema fork, 2026-12-06): the picture button beside a figure's,
 * demo's or image's other controls. It saves the picture AS SHOWN, inverted
 * when the invert switch is on, in one click and without a dialog:
 *
 * - on the computer the engine runs on, into its Pictures folder
 *   (app/api/pictures, src/server/pictures.ts);
 * - on a phone or tablet, through the device's share sheet ("Save Image");
 * - on any other device, as a download.
 *
 * The SVG and HTML download buttons stay as they were.
 */

import { useEffect, useRef, useState } from "react";
import { CheckIcon, ImageDownIcon, TriangleAlertIcon } from "lucide-react";
import { downloadFile, slugFilename } from "@/components/artifacts/download";
import { cn } from "@/lib/utils";

/** Pictures are drawn at twice their size on screen, sharp on a tablet. */
export const PICTURE_SCALE = 2;
/** The longest side a picture is drawn at, whatever it is shown at. */
const MAX_SIDE = 8192;

export type PictureOutcome =
	| { kind: "saved"; path: string }
	| { kind: "shared" }
	| { kind: "downloaded"; name: string }
	| { kind: "cancelled" };

/** What CSS `invert(1) hue-rotate(180deg)` does to each pixel — the invert
 *  switch's filter — applied to RGBA data in place. Lightness flips; hues stay.
 *  Pure. */
export function invertPixels(data: Uint8ClampedArray): void {
	for (let i = 0; i < data.length; i += 4) {
		const r = 255 - data[i]!, g = 255 - data[i + 1]!, b = 255 - data[i + 2]!;
		// hue-rotate(180deg)'s matrix (Filter Effects 1); the array clamps and rounds.
		data[i] = -0.574 * r + 1.43 * g + 0.144 * b;
		data[i + 1] = 0.426 * r + 0.43 * g + 0.144 * b;
		data[i + 2] = 0.426 * r + 1.43 * g - 0.856 * b;
	}
}

function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
	return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The picture could not be drawn."))), "image/png"));
}

/** Draw a picture onto white at `width` x `height` pixels, inverted if asked. */
async function drawPicture(source: CanvasImageSource, width: number, height: number, inverted: boolean): Promise<Blob> {
	const canvas = document.createElement("canvas");
	canvas.width = Math.max(1, Math.round(width));
	canvas.height = Math.max(1, Math.round(height));
	const context = canvas.getContext("2d");
	if (!context) throw new Error("The picture could not be drawn.");
	context.fillStyle = "#ffffff";
	context.fillRect(0, 0, canvas.width, canvas.height);
	context.drawImage(source, 0, 0, canvas.width, canvas.height);
	if (inverted) {
		const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
		invertPixels(pixels.data);
		context.putImageData(pixels, 0, 0);
	}
	return canvasBlob(canvas);
}

/** The image as shown, as a PNG: twice its size on screen (or its own size,
 *  if larger), on the white its figure sits on. */
export async function imagePicture(image: HTMLImageElement, { inverted = false }: { inverted?: boolean } = {}): Promise<Blob> {
	await image.decode().catch(() => {});
	const box = image.getBoundingClientRect();
	const width = box.width || image.naturalWidth, height = box.height || image.naturalHeight;
	if (!width || !height) throw new Error("The picture is not on screen.");
	const scale = Math.min(Math.max(PICTURE_SCALE, image.naturalWidth / width), MAX_SIDE / Math.max(width, height));
	return drawPicture(image, width * scale, height * scale, inverted);
}

/** A PNG inverted the way the invert switch shows it. */
export async function invertedPicture(picture: Blob): Promise<Blob> {
	const bitmap = await createImageBitmap(picture);
	try {
		return await drawPicture(bitmap, bitmap.width, bitmap.height, true);
	} finally {
		bitmap.close();
	}
}

function prefersShareSheet(): boolean {
	return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
}

/** Keep the picture: Pictures folder, share sheet or download (see the top). */
export async function savePicture(picture: Blob, what: string): Promise<PictureOutcome> {
	const type = picture.type === "image/jpeg" ? "image/jpeg" : "image/png";
	const name = `noema-${slugFilename(what)}.${type === "image/jpeg" ? "jpg" : "png"}`;
	if (prefersShareSheet()) {
		const file = new File([picture], name, { type });
		if (navigator.canShare?.({ files: [file] })) {
			try {
				await navigator.share({ files: [file] });
				return { kind: "shared" };
			} catch (error) {
				if ((error as Error).name === "AbortError") return { kind: "cancelled" };
				// Not allowed (the click is too long ago): fall through to the folder or a download.
			}
		}
	}
	const response = await fetch(`/api/pictures?name=${encodeURIComponent(what)}`, { method: "POST", headers: { "Content-Type": type }, body: picture });
	const body = (await response.json().catch(() => null)) as { path?: string; error?: string } | null;
	if (response.ok && typeof body?.path === "string") return { kind: "saved", path: body.path };
	if (response.status === 403 && body?.error === "not-local") {
		downloadFile(name, new Uint8Array(await picture.arrayBuffer()), type);
		return { kind: "downloaded", name };
	}
	throw new Error(body?.error ?? `The picture could not be saved (${response.status}).`);
}

type ButtonState = { phase: "idle" | "busy" } | { phase: "done" | "failed"; note: string; detail: string };

/** How long the saved / failed note stays beside the button. */
const NOTE_MS = 4000;

/**
 * The picture button: an image-with-arrow icon in the row of icon buttons.
 * `picture` makes the picture when clicked; `what` names the file. After a
 * save a short note says where it went, the full path in its tooltip.
 */
export function SavePictureButton({
	what,
	picture,
	label = "Save as PNG to Pictures",
	inverted = false,
	testId,
	className,
}: {
	what: string;
	picture: () => Blob | Promise<Blob>;
	label?: string;
	/** Invert what `picture` returns, as the invert switch shows it. */
	inverted?: boolean;
	testId?: string;
	className?: string;
}) {
	const [state, setState] = useState<ButtonState>({ phase: "idle" });
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	useEffect(() => () => clearTimeout(timer.current), []);
	const show = (next: ButtonState) => {
		clearTimeout(timer.current);
		setState(next);
		if (next.phase === "done" || next.phase === "failed") timer.current = setTimeout(() => setState({ phase: "idle" }), NOTE_MS);
	};
	const save = async () => {
		if (state.phase === "busy") return;
		show({ phase: "busy" });
		try {
			const made = await picture();
			const outcome = await savePicture(inverted ? await invertedPicture(made) : made, what);
			if (outcome.kind === "cancelled") show({ phase: "idle" });
			else if (outcome.kind === "saved") show({ phase: "done", note: "Saved to Pictures", detail: `Saved to ${outcome.path}` });
			else if (outcome.kind === "downloaded") show({ phase: "done", note: "Downloaded", detail: `Downloaded ${outcome.name}` });
			else show({ phase: "done", note: "Shared", detail: "Shared" });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			show({ phase: "failed", note: "Not saved", detail: message });
		}
	};
	const settled = state.phase === "done" || state.phase === "failed" ? state : undefined;
	const Icon = state.phase === "done" ? CheckIcon : state.phase === "failed" ? TriangleAlertIcon : ImageDownIcon;
	return (
		<span className={cn("inline-flex items-center gap-1", className)}>
			<span role="status" className={cn("text-xs", settled?.phase === "failed" ? "text-error" : "text-muted-foreground", !settled && "sr-only")} title={settled?.detail}>
				{settled?.note ?? ""}
			</span>
			<button
				type="button"
				aria-label={label}
				title={settled?.detail ?? label}
				onClick={() => void save()}
				disabled={state.phase === "busy"}
				aria-busy={state.phase === "busy"}
				data-testid={testId}
				className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-60"
			>
				<Icon className={cn("size-3.5", state.phase === "busy" && "animate-pulse")} />
			</button>
		</span>
	);
}
