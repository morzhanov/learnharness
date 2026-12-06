/**
 * Send a picture to the owner's iPad over Taildrop (Noema fork, 2026-12-06;
 * see src/server/pictures.ts).
 *
 * GET: { target: { name, label } } — the device the send button sends to —
 * or { target: null } when none is set, or when the request comes from that
 * device itself (it has nothing to send to itself).
 * POST: the PNG or JPEG itself, ?name= as for saving; { sent: true, to, name }.
 * Any device may send: the picture goes to the owner's own tablet.
 */
import { clientAddress, deviceAddresses, readPictureBody, sendPicture, sendTarget } from "@/src/server";

export async function GET(req: Request): Promise<Response> {
	const target = sendTarget();
	if (!target) return Response.json({ target: null });
	const client = clientAddress(req.headers.get("x-forwarded-for"));
	if (client && (await deviceAddresses(target.name)).includes(client)) return Response.json({ target: null });
	return Response.json({ target });
}

export async function POST(req: Request): Promise<Response> {
	const target = sendTarget();
	if (!target) return Response.json({ error: "There is no device to send to (LH_TAILDROP_TARGET is not set)." }, { status: 404 });
	const picture = await readPictureBody(req);
	if ("error" in picture) return Response.json({ error: picture.error }, { status: picture.status });
	const what = new URL(req.url).searchParams.get("name") ?? "";
	try {
		const name = await sendPicture(picture.bytes, picture.type, what, target);
		return Response.json({ sent: true, to: target.label, device: target.name, name });
	} catch (error) {
		return Response.json({ error: (error as Error).message }, { status: 502 });
	}
}
