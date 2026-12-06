/**
 * The iPad's side of "Send to iPad" (Noema fork, 2026-12-06; see
 * src/server/pictures.ts). Its Shortcut, run when Notability opens or from
 * Control Center:
 *
 *   Get Contents of URL  https://noema.home/api/pictures/outbox  (POST)
 *   If Contents of URL has any value
 *     Extract Archive
 *     Save to Photo Album (Recents)
 *
 * POST takes every waiting picture: 200 with a ZIP of them, or 204 when none
 * waits. A taken picture is kept a week in the outbox's taken/ folder.
 * GET lists what waits, taking nothing: { waiting: [names] }.
 */
import { takePictures, waitingPictures, zipStored } from "@/src/server";

export async function GET(): Promise<Response> {
	return Response.json({ waiting: await waitingPictures() });
}

export async function POST(): Promise<Response> {
	const pictures = await takePictures();
	if (!pictures.length) return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
	return new Response(Buffer.from(zipStored(pictures)), {
		headers: {
			"Content-Type": "application/zip",
			"Content-Disposition": 'attachment; filename="noema-pictures.zip"',
			"Cache-Control": "no-store",
		},
	});
}
