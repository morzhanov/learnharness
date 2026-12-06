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
import { displayPath, isLocalClient, readPictureBody, savePicture } from "@/src/server";

export async function POST(req: Request): Promise<Response> {
	if (!isLocalClient(req.headers.get("x-forwarded-for"))) {
		return Response.json({ error: "not-local" }, { status: 403 });
	}
	const picture = await readPictureBody(req);
	if ("error" in picture) return Response.json({ error: picture.error }, { status: picture.status });
	const what = new URL(req.url).searchParams.get("name") ?? "";
	try {
		const file = await savePicture(picture.bytes, picture.type, what);
		return Response.json({ path: displayPath(file), name: path.basename(file) });
	} catch (error) {
		return Response.json({ error: `The picture could not be saved: ${(error as Error).message}` }, { status: 500 });
	}
}
