"use client";

/**
 * Save as PNG (Noema fork, 2026-12-06): the picture button beside a figure's,
 * demo's or image's other controls, and in the corner of a chat diagram or
 * table (md-blocks.tsx; element-picture.ts draws those). It saves the picture
 * AS SHOWN, inverted when the invert switch is on, in one click and without a
 * dialog:
 *
 * - on the computer the engine runs on, into its Pictures folder
 *   (app/api/pictures, src/server/pictures.ts);
 * - on a phone or tablet, through the device's share sheet ("Save Image");
 * - on any other device, as a download.
 *
 * The SVG and HTML download buttons stay as they were.
 *
 * Beside it, when a device is set for it, the send button (a tablet icon)
 * sends the same picture to the owner's iPad instead: it waits in Noema's
 * outbox until the iPad's Shortcut takes it (app/api/pictures/send, …/outbox).
 * It shows on every device but that iPad.
 */

import { useEffect, useRef, useState } from "react";
import { CheckIcon, ImageDownIcon, TabletIcon, TriangleAlertIcon, type LucideIcon } from "lucide-react";
import { downloadFile, slugFilename } from "@/components/artifacts/download";
import { cn } from "@/lib/utils";

/** Pictures are drawn at twice their size on screen, sharp on a tablet. */
export const PICTURE_SCALE = 2;
/** The longest side a picture is drawn at, whatever it is shown at. */
export const MAX_PICTURE_SIDE = 8192;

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

/** The canvas as a PNG. */
export function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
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
	const scale = Math.min(Math.max(PICTURE_SCALE, image.naturalWidth / width), MAX_PICTURE_SIDE / Math.max(width, height));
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

/** The device the send button sends to (src/server/pictures.ts SendTarget). */
export interface SendTarget { name: string; label: string }

/** Queue the picture for the device; resolves to its file name, how many wait,
 *  and whether the device was told (undefined: the engine notifies no one). */
export async function sendPicture(picture: Blob, what: string): Promise<{ name: string; to: string; waiting: number; notified?: boolean; error?: string }> {
	const type = picture.type === "image/jpeg" ? "image/jpeg" : "image/png";
	const response = await fetch(`/api/pictures/send?name=${encodeURIComponent(what)}`, { method: "POST", headers: { "Content-Type": type }, body: picture });
	const body = (await response.json().catch(() => null)) as { name?: string; to?: string; waiting?: number; notified?: boolean; error?: string } | null;
	if (response.ok && typeof body?.name === "string") {
		return {
			name: body.name,
			to: body.to ?? "device",
			waiting: typeof body.waiting === "number" ? body.waiting : 1,
			...(typeof body.notified === "boolean" ? { notified: body.notified } : {}),
			...(body.notified === false && typeof body.error === "string" ? { error: body.error } : {}),
		};
	}
	throw new Error(body?.error ?? `The picture could not be sent (${response.status}).`);
}

// Asked once per page: the engine's setting does not change under it.
let sendTargetRequest: Promise<SendTarget | null> | undefined;
function loadSendTarget(): Promise<SendTarget | null> {
	sendTargetRequest ??= Promise.resolve()
		.then(() => fetch("/api/pictures/send", { cache: "no-store" }))
		.then((response) => (response.ok ? response.json() : null))
		.then((body: { target?: SendTarget | null } | null) => {
			const target = body?.target;
			return target && typeof target.name === "string" && typeof target.label === "string" ? target : null;
		})
		.catch(() => null);
	return sendTargetRequest;
}

/** The device to send to, once known; null when there is none (or this is it). */
export function useSendTarget(): SendTarget | null {
	const [target, setTarget] = useState<SendTarget | null>(null);
	useEffect(() => {
		let live = true;
		void loadSendTarget().then((found) => { if (live) setTarget(found); });
		return () => { live = false; };
	}, []);
	return target;
}

type ButtonState = { phase: "idle" | "busy" } | { phase: "done" | "failed"; note: string; detail: string };

/** How long the saved / failed note stays beside the button. */
const NOTE_MS = 4000;

interface PictureButtonProps {
	/** What the picture shows; it names the file. */
	what: string;
	/** Makes the picture when clicked. */
	picture: () => Blob | Promise<Blob>;
	label?: string;
	/** Invert what `picture` returns, as the invert switch shows it. */
	inverted?: boolean;
	testId?: string;
	className?: string;
	/** In a Markdown block's corner beside Copy (md-blocks.tsx): the corner's
	 *  small icon, shown on hover (and while busy or saying what happened), its
	 *  note on the page's background so it reads over the block. */
	corner?: boolean;
}

/** One icon button that makes the picture and does `act` with it, then says
 *  what happened in a short note beside it (the detail in its tooltip). */
function PictureActionButton({
	what,
	picture,
	label,
	inverted = false,
	testId,
	className,
	corner = false,
	icon: Idle,
	act,
	failedNote,
}: Omit<PictureButtonProps, "label"> & {
	label: string;
	icon: LucideIcon;
	/** Keep the picture; null when the person cancelled. */
	act: (picture: Blob) => Promise<{ note: string; detail: string } | null>;
	failedNote: string;
}) {
	const [state, setState] = useState<ButtonState>({ phase: "idle" });
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	useEffect(() => () => clearTimeout(timer.current), []);
	const show = (next: ButtonState) => {
		clearTimeout(timer.current);
		setState(next);
		if (next.phase === "done" || next.phase === "failed") timer.current = setTimeout(() => setState({ phase: "idle" }), NOTE_MS);
	};
	const run = async () => {
		if (state.phase === "busy") return;
		show({ phase: "busy" });
		try {
			const made = await picture();
			const outcome = await act(inverted ? await invertedPicture(made) : made);
			show(outcome ? { phase: "done", ...outcome } : { phase: "idle" });
		} catch (error) {
			show({ phase: "failed", note: failedNote, detail: error instanceof Error ? error.message : String(error) });
		}
	};
	const settled = state.phase === "done" || state.phase === "failed" ? state : undefined;
	const Icon = state.phase === "done" ? CheckIcon : state.phase === "failed" ? TriangleAlertIcon : Idle;
	return (
		<span className={cn("inline-flex items-center gap-1", className)}>
			<span role="status" className={cn("text-xs", settled?.phase === "failed" ? "text-error" : "text-muted-foreground", !settled && "sr-only", corner && settled && "rounded bg-background/90 px-1.5 py-0.5")} title={settled?.detail}>
				{settled?.note ?? ""}
			</span>
			<button
				type="button"
				aria-label={label}
				title={settled?.detail ?? label}
				onClick={() => void run()}
				disabled={state.phase === "busy"}
				aria-busy={state.phase === "busy"}
				data-testid={testId}
				className={corner
					? cn("flex size-6 items-center justify-center rounded-md text-muted-foreground/70 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 disabled:opacity-60",
						state.phase === "idle" && "opacity-0 pointer-coarse:opacity-60 group-hover/md:opacity-100")
					: "rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-60"}
			>
				<Icon className={cn("size-3.5", state.phase === "busy" && "animate-pulse")} />
			</button>
		</span>
	);
}

/**
 * The picture button: an image-with-arrow icon in the row of icon buttons.
 * `picture` makes the picture when clicked; `what` names the file. After a
 * save a short note says where it went, the full path in its tooltip.
 */
export function SavePictureButton({ label = "Save as PNG to Pictures", ...props }: PictureButtonProps) {
	return (
		<PictureActionButton
			{...props}
			label={label}
			icon={ImageDownIcon}
			failedNote="Not saved"
			act={async (made) => {
				const outcome = await savePicture(made, props.what);
				if (outcome.kind === "cancelled") return null;
				if (outcome.kind === "saved") return { note: "Saved to Pictures", detail: `Saved to ${outcome.path}` };
				if (outcome.kind === "downloaded") return { note: "Downloaded", detail: `Downloaded ${outcome.name}` };
				return { note: "Shared", detail: "Shared" };
			}}
		/>
	);
}

/**
 * The send button (a tablet icon): the same picture, ready for the owner's
 * iPad to take. Nothing at all when no device is set, or on that device.
 */
export function SendPictureButton({ label, ...props }: PictureButtonProps) {
	const target = useSendTarget();
	if (!target) return null;
	return (
		<PictureActionButton
			{...props}
			label={label ?? `Send to ${target.label}`}
			icon={TabletIcon}
			failedNote="Not sent"
			act={async (made) => {
				const sent = await sendPicture(made, props.what);
				const others = sent.waiting > 1 ? ` (${sent.waiting} waiting)` : "";
				if (sent.notified) return { note: `Sent to ${sent.to}`, detail: `${sent.name} is on its way to the ${sent.to}${others}: its notification fetches it into Photos` };
				const unnotified = sent.notified === false ? ` The ${sent.to} was not notified (${sent.error ?? "unknown error"}).` : "";
				return { note: `Ready for ${sent.to}`, detail: `${sent.name} waits for the ${sent.to}${others}: it arrives in Photos when Notability opens or from the Control Center button.${unnotified}` };
			}}
		/>
	);
}
