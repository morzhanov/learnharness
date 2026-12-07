/**
 * Send a picture to the owner's iPad (Noema fork, 2026-12-06; see
 * src/server/pictures.ts): it waits in Noema's outbox until the iPad takes
 * it (app/api/pictures/outbox).
 *
 * GET: { target: { name, label } } — the device the send button is for —
 * or { target: null } when none is set, or when the request comes from that
 * device itself (it has nothing to send to itself).
 * POST: the PNG or JPEG itself, ?name= as for saving;
 * { queued: true, to, name, waiting, notified? }. Any of the owner's devices
 * may send. With a notification service set up (ntfy or Pushover, see
 * notifyDevice) the device is also notified, which runs its Shortcut;
 * `notified` says whether that worked (absent: no service).
 */
import { clientAddress, deviceAddresses, notifyDevice, queuePicture, readPictureBody, sendTarget } from "@/src/server";

export async function GET(req: Request): Promise<Response> {
	const target = sendTarget();
	if (!target) return Response.json({ target: null });
	const client = clientAddress(req.headers.get("x-forwarded-for"));
	if (client && (await deviceAddresses(target.name)).includes(client)) return Response.json({ target: null });
	return Response.json({ target });
}

export async function POST(req: Request): Promise<Response> {
	const target = sendTarget();
	if (!target) return Response.json({ error: "There is no device to send to (LH_SEND_DEVICE is not set)." }, { status: 404 });
	const picture = await readPictureBody(req);
	if ("error" in picture) return Response.json({ error: picture.error }, { status: picture.status });
	const what = new URL(req.url).searchParams.get("name") ?? "";
	try {
		const { name, waiting } = await queuePicture(picture.bytes, picture.type, what);
		const notice = await notifyDevice(waiting);
		if (notice && !notice.notified) console.warn(`[pictures] ${name} is queued, but the ${target.label} was not notified: ${notice.error}`);
		return Response.json({ queued: true, to: target.label, name, waiting, ...(notice ? notice : {}) });
	} catch (error) {
		return Response.json({ error: `The picture could not be queued: ${(error as Error).message}` }, { status: 500 });
	}
}
