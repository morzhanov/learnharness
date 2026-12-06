/**
 * Save a picture into the Pictures folder (Noema fork, 2026-12-06; see
 * src/server/pictures.ts). The body is the PNG or JPEG itself, its
 * Content-Type says which, and ?name= says what it shows (a demo's title,
 * "figure"), which names the file.
 *
 * 403 { error: "not-local" }: the request came from another device, which
 * keeps the picture itself instead (share sheet or download).
 */
import path from "node:path";
import { MAX_PICTURE_BYTES, displayPath, isLocalClient, isPictureBytes, isPictureType, savePicture } from "@/src/server";

export async function POST(req: Request): Promise<Response> {
	if (!isLocalClient(req.headers.get("x-forwarded-for"))) {
		return Response.json({ error: "not-local" }, { status: 403 });
	}
	const type = (req.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
	if (!isPictureType(type)) return Response.json({ error: "A picture is a PNG or JPEG image." }, { status: 415 });
	if (Number(req.headers.get("content-length") ?? 0) > MAX_PICTURE_BYTES) {
		return Response.json({ error: "The picture is too large." }, { status: 413 });
	}
	const bytes = new Uint8Array(await req.arrayBuffer());
	if (bytes.length > MAX_PICTURE_BYTES) return Response.json({ error: "The picture is too large." }, { status: 413 });
	if (!isPictureBytes(bytes, type)) return Response.json({ error: "The body is not the image its type says." }, { status: 400 });
	const what = new URL(req.url).searchParams.get("name") ?? "";
	try {
		const file = await savePicture(bytes, type, what);
		return Response.json({ path: displayPath(file), name: path.basename(file) });
	} catch (error) {
		return Response.json({ error: `The picture could not be saved: ${(error as Error).message}` }, { status: 500 });
	}
}
