/**
 * Save as PNG (Noema fork, 2026-12-06): pictures go into the Pictures folder of
 * the computer the engine runs on, named like its screenshots, and only that
 * computer may put them there. The browser side draws them as shown.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, describe, it } from "node:test";
import { clientAddress, deviceAddresses, deviceLabel, displayPath, isLocalClient, isPictureBytes, notifyDevice, pictureFileName, picturesDir, queuePicture, savePicture, sendTarget, serviceReason, takePictures, waitingPictures, zipStored, PUSHOVER_URL, TAKEN_KEEP_MS, type RunCommand } from "../src/server/pictures.ts";
import { invertPixels } from "../components/artifacts/save-picture.tsx";
import { DEMO_BRIDGE_SCRIPT, readDemoSnapshot } from "../components/artifacts/demo-card.tsx";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
const temp: string[] = [];
const tempDir = () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pictures-"));
	temp.push(dir);
	return dir;
};
afterEach(() => {
	for (const dir of temp.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("the Pictures folder", () => {
	const none = () => { throw new Error("ENOENT"); };
	it("is LH_PICTURES_DIR, then XDG_PICTURES_DIR, then the user-dirs file, then ~/Pictures", () => {
		assert.equal(picturesDir({ LH_PICTURES_DIR: "/srv/shots", XDG_PICTURES_DIR: "/x" }, "/home/u", none), "/srv/shots");
		assert.equal(picturesDir({ XDG_PICTURES_DIR: "$HOME/Bilder" }, "/home/u", none), "/home/u/Bilder");
		const dirs = 'XDG_DESKTOP_DIR="$HOME/Desktop"\nXDG_PICTURES_DIR="$HOME/Images"\n';
		assert.equal(picturesDir({}, "/home/u", (file) => {
			assert.equal(file, "/home/u/.config/user-dirs.dirs");
			return dirs;
		}), "/home/u/Images");
		assert.equal(picturesDir({ XDG_CONFIG_HOME: "/cfg" }, "/home/u", (file) => (file === "/cfg/user-dirs.dirs" ? dirs : none())), "/home/u/Images");
		assert.equal(picturesDir({}, "/home/u", none), "/home/u/Pictures");
	});

	it("ignores a disabled folder (user-dirs points it at the home folder) and relative paths", () => {
		assert.equal(picturesDir({}, "/home/u", () => 'XDG_PICTURES_DIR="$HOME/"\n'), "/home/u/Pictures");
		assert.equal(picturesDir({ XDG_PICTURES_DIR: "Pictures" }, "/home/u", none), "/home/u/Pictures");
	});
});

describe("picture file names", () => {
	const at = new Date(2026, 11, 6, 17, 30, 2);
	it("follow the screenshots' pattern, in local time", () => {
		assert.equal(pictureFileName("figure", at, "image/png"), "noema-figure-2026-12-06_17-30-02.png");
		assert.equal(pictureFileName("Triangle builder: one triangle or many?", at, "image/png"), "noema-triangle-builder-one-triangle-or-many-2026-12-06_17-30-02.png");
		assert.equal(pictureFileName("photo", at, "image/jpeg"), "noema-photo-2026-12-06_17-30-02.jpg");
	});

	it("never carry a path, and fall back to 'picture'", () => {
		assert.equal(pictureFileName("../../etc/passwd", at, "image/png"), "noema-etc-passwd-2026-12-06_17-30-02.png");
		assert.equal(pictureFileName("", at, "image/png"), "noema-picture-2026-12-06_17-30-02.png");
		assert.equal(pictureFileName("Ünïcödé ✓", at, "image/png"), "noema-unicode-2026-12-06_17-30-02.png");
		assert.ok(pictureFileName("x".repeat(300), at, "image/png").length < 90);
	});
});

it("a picture's bytes must be the image its type says", () => {
	assert.equal(isPictureBytes(PNG, "image/png"), true);
	assert.equal(isPictureBytes(JPEG, "image/jpeg"), true);
	assert.equal(isPictureBytes(JPEG, "image/png"), false);
	assert.equal(isPictureBytes(new TextEncoder().encode("<svg/>"), "image/png"), false);
	assert.equal(isPictureBytes(PNG.slice(0, 4), "image/png"), false);
});

describe("this computer", () => {
	const own = ["127.0.0.1", "::1", "192.168.0.202", "100.108.184.119"];
	it("is a request without a proxy (the engine listens on loopback) or from one of its own addresses", () => {
		assert.equal(isLocalClient(null, own), true);
		assert.equal(isLocalClient("127.0.0.1", own), true);
		assert.equal(isLocalClient("100.108.184.119", own), true, "noema.home is this computer's own Tailscale address");
		assert.equal(isLocalClient("[::1]", own), true);
		assert.equal(isLocalClient("::ffff:192.168.0.202", own), true);
	});

	it("is not a phone, and a client cannot claim to be it: the proxy's own entry, the last, decides", () => {
		assert.equal(isLocalClient("100.71.3.9", own), false);
		assert.equal(isLocalClient("100.108.184.119, 100.71.3.9", own), false);
		assert.equal(isLocalClient(",", own), false);
	});
});

describe("saving", () => {
	it("writes the bytes and never replaces a picture already there", async () => {
		const dir = tempDir();
		const now = new Date(2026, 11, 6, 17, 30, 2);
		const first = await savePicture(PNG, "image/png", "figure", { dir, now });
		const second = await savePicture(PNG, "image/png", "figure", { dir, now });
		assert.equal(path.basename(first), "noema-figure-2026-12-06_17-30-02.png");
		assert.equal(path.basename(second), "noema-figure-2026-12-06_17-30-02-2.png");
		assert.deepEqual(new Uint8Array(fs.readFileSync(first)), PNG);
	});

	it("shows a path under the home folder with ~", () => {
		assert.equal(displayPath("/home/u/Pictures/a.png", "/home/u"), "~/Pictures/a.png");
		assert.equal(displayPath("/srv/a.png", "/home/u"), "/srv/a.png");
	});
});

describe("the pictures route", () => {
	const post = async (body: Uint8Array<ArrayBuffer>, headers: Record<string, string>, name = "figure") => {
		const { POST } = await import("../app/api/pictures/route.ts");
		return POST(new Request(`http://127.0.0.1/api/pictures?name=${encodeURIComponent(name)}`, { method: "POST", headers, body }));
	};
	const withDir = async (run: (dir: string) => Promise<void>) => {
		const dir = tempDir();
		const before = process.env.LH_PICTURES_DIR;
		process.env.LH_PICTURES_DIR = dir;
		try { await run(dir); } finally {
			if (before === undefined) delete process.env.LH_PICTURES_DIR; else process.env.LH_PICTURES_DIR = before;
		}
	};

	it("saves a PNG from this computer into the folder", () => withDir(async (dir) => {
		const response = await post(PNG, { "Content-Type": "image/png" }, "Parallel cut");
		assert.equal(response.status, 200);
		const body = await response.json() as { path: string; name: string };
		assert.match(body.name, /^noema-parallel-cut-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.png$/);
		assert.deepEqual(fs.readdirSync(dir), [body.name]);
	}));

	it("refuses another device, a wrong type and bytes that are not the image", () => withDir(async (dir) => {
		const remote = await post(PNG, { "Content-Type": "image/png", "X-Forwarded-For": "100.71.3.9" });
		assert.equal(remote.status, 403);
		assert.deepEqual(await remote.json(), { error: "not-local" });
		assert.equal((await post(PNG, { "Content-Type": "image/svg+xml" })).status, 415);
		assert.equal((await post(JPEG, { "Content-Type": "image/png" })).status, 400);
		assert.deepEqual(fs.readdirSync(dir), []);
	}));
});

describe("drawing pictures as shown", () => {
	it("inverts the way the invert switch's CSS filter does: lightness flips, hue stays", () => {
		const pixels = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 128]);
		invertPixels(pixels);
		assert.deepEqual([...pixels], [0, 0, 0, 255, 255, 255, 255, 255, 255, 146, 146, 128]);
	});

	it("a demo answers a snapshot request through its bridge, and only a PNG counts", () => {
		assert.ok(DEMO_BRIDGE_SCRIPT.includes('d.type!=="demo-snapshot-request"'));
		assert.ok(DEMO_BRIDGE_SCRIPT.includes("foreignObject"));
		assert.deepEqual(readDemoSnapshot({ type: "demo-snapshot", id: "a", png: "data:image/png;base64,AAAA" }), { id: "a", png: "data:image/png;base64,AAAA" });
		assert.deepEqual(readDemoSnapshot({ type: "demo-snapshot", id: "a", error: "SecurityError" }), { id: "a", error: "SecurityError" });
		assert.deepEqual(readDemoSnapshot({ type: "demo-snapshot", id: "a", png: "data:text/html;base64,AAAA" }), { id: "a", error: "no picture came back" });
		assert.equal(readDemoSnapshot({ type: "demo-resize", height: 10 }), null);
		assert.equal(readDemoSnapshot({ type: "demo-snapshot" }), null);
	});
});

describe("send to iPad", () => {
	const ipad = { name: "ipad-pro-11-gen-3", label: "iPad" };

	it("is for the device LH_SEND_DEVICE names, called what it is", () => {
		assert.deepEqual(sendTarget({ LH_SEND_DEVICE: "ipad-pro-11-gen-3" }), ipad);
		assert.deepEqual(sendTarget({ LH_SEND_DEVICE: "iphone-14-pro" }), { name: "iphone-14-pro", label: "iPhone" });
		assert.deepEqual(sendTarget({ LH_SEND_DEVICE: "tab", LH_SEND_LABEL: "Tablet" }), { name: "tab", label: "Tablet" });
		assert.equal(deviceLabel("pixel-9a"), "pixel-9a");
		assert.equal(sendTarget({}), null, "no device, no send button");
		assert.equal(sendTarget({ LH_SEND_DEVICE: "--help" }), null, "only a device name: it becomes a command argument");
		assert.equal(sendTarget({ LH_SEND_DEVICE: "a b" }), null);
	});

	it("knows the device's own addresses, so the iPad itself gets no send button", async () => {
		const run: RunCommand = async (_command, args) => ({ stdout: args[1] === "ipad-pro-11-gen-3" ? "100.93.250.0\nfd7a:115c:a1e0::1\n" : "", stderr: "" });
		assert.deepEqual(await deviceAddresses("ipad-pro-11-gen-3", run), ["100.93.250.0", "fd7a:115c:a1e0::1"]);
		assert.deepEqual(await deviceAddresses("x", async () => { throw new Error("no such peer"); }), []);
		assert.equal(clientAddress("100.93.250.0"), "100.93.250.0");
		assert.equal(clientAddress("1.2.3.4, 100.93.250.0"), "100.93.250.0");
		assert.equal(clientAddress(null), null);
	});

	it("a sent picture waits in the outbox, named like a saved one, until it is taken, once", async () => {
		const dir = tempDir();
		const now = new Date(2026, 11, 6, 17, 30, 2);
		assert.deepEqual(await queuePicture(PNG, "image/png", "The hinge", { dir, now }), { name: "noema-the-hinge-2026-12-06_17-30-02.png", waiting: 1 });
		assert.deepEqual(await queuePicture(JPEG, "image/jpeg", "photo", { dir, now }), { name: "noema-photo-2026-12-06_17-30-02.jpg", waiting: 2 });
		assert.deepEqual(await waitingPictures(dir), ["noema-photo-2026-12-06_17-30-02.jpg", "noema-the-hinge-2026-12-06_17-30-02.png"]);
		const taken = await takePictures(dir, now);
		assert.deepEqual(taken.map((picture) => [picture.name, [...picture.bytes]]), [["noema-photo-2026-12-06_17-30-02.jpg", [...JPEG]], ["noema-the-hinge-2026-12-06_17-30-02.png", [...PNG]]]);
		assert.deepEqual(await waitingPictures(dir), [], "taken once");
		assert.deepEqual(await takePictures(dir, now), []);
		assert.deepEqual(fs.readdirSync(path.join(dir, "taken")).sort(), ["noema-photo-2026-12-06_17-30-02.jpg", "noema-the-hinge-2026-12-06_17-30-02.png"], "kept a while in case the iPad lost them");
		await takePictures(dir, new Date(now.getTime() + TAKEN_KEEP_MS + 60_000));
		assert.deepEqual(fs.readdirSync(path.join(dir, "taken")), [], "then let go");
	});

	it("tells the iPad through ntfy when LH_SEND_NOTIFY_URL is set, and never fails the send", async () => {
		const posts: Array<{ url: string; title: string | null; body: string }> = [];
		const ok = (async (url: string, init: RequestInit) => {
			posts.push({ url, title: new Headers(init.headers).get("title"), body: String(init.body) });
			return new Response("{}", { status: 200 });
		}) as typeof fetch;
		assert.equal(await notifyDevice(1, {}, ok), null, "no URL, nobody to tell");
		assert.deepEqual(await notifyDevice(1, { LH_SEND_NOTIFY_URL: "https://ntfy.sh/topic" }, ok), { notified: true });
		assert.deepEqual(await notifyDevice(3, { LH_SEND_NOTIFY_URL: "https://ntfy.sh/topic" }, ok), { notified: true });
		assert.deepEqual(posts, [
			{ url: "https://ntfy.sh/topic", title: "Noema", body: "A picture is waiting" },
			{ url: "https://ntfy.sh/topic", title: "Noema", body: "3 pictures are waiting" },
		], "titled Noema, which the iPad's automation filters on");
		const refused = (async () => new Response(`{"code":42901,"http":429,"error":"limit reached: too many requests"}`, { status: 429 })) as unknown as typeof fetch;
		assert.deepEqual(await notifyDevice(1, { LH_SEND_NOTIFY_URL: "https://ntfy.sh/topic" }, refused), { notified: false, error: "ntfy answered 429: limit reached: too many requests" });
		const offline = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
		assert.deepEqual(await notifyDevice(1, { LH_SEND_NOTIFY_URL: "https://ntfy.sh/topic" }, offline), { notified: false, error: "fetch failed" });
		assert.deepEqual(await notifyDevice(1, { LH_SEND_NOTIFY_URL: "ntfy.sh topic" }, ok), { notified: false, error: "LH_SEND_NOTIFY_URL is not a web address" });
		assert.deepEqual(await notifyDevice(1, { LH_SEND_NOTIFY_VIA: "ntfy" }, ok), { notified: false, error: "LH_SEND_NOTIFY_URL is not set" });
	});

	it("tells the iPad through Pushover when LH_SEND_NOTIFY_VIA picks it, ntfy staying set up", async () => {
		const posts: Array<{ url: string; form: Record<string, string> }> = [];
		const ok = (async (url: string, init: RequestInit) => {
			posts.push({ url, form: Object.fromEntries(init.body as URLSearchParams) });
			return new Response(`{"status":1,"request":"r1"}`, { status: 200 });
		}) as typeof fetch;
		const env = { LH_SEND_NOTIFY_VIA: "pushover", LH_SEND_NOTIFY_URL: "https://ntfy.sh/topic", LH_SEND_PUSHOVER_TOKEN: "app-token", LH_SEND_PUSHOVER_USER: "user-key", LH_SEND_PUSHOVER_DEVICE: "ipad" };
		assert.deepEqual(await notifyDevice(2, env, ok), { notified: true });
		assert.deepEqual(await notifyDevice(1, { ...env, LH_SEND_PUSHOVER_DEVICE: "" }, ok), { notified: true });
		assert.deepEqual(posts, [
			{ url: PUSHOVER_URL, form: { token: "app-token", user: "user-key", title: "Noema", message: "2 pictures are waiting", device: "ipad" } },
			{ url: PUSHOVER_URL, form: { token: "app-token", user: "user-key", title: "Noema", message: "A picture is waiting" } },
		], "only to the iPad when a device is named, else to every device of the account");
		const refused = (async () => new Response(`{"device":"invalid","errors":["device name is not valid for user"],"status":0,"request":"r2"}`, { status: 400 })) as unknown as typeof fetch;
		assert.deepEqual(await notifyDevice(1, env, refused), { notified: false, error: "Pushover answered 400: device name is not valid for user" });
		assert.deepEqual(await notifyDevice(1, { ...env, LH_SEND_PUSHOVER_USER: " " }, ok), { notified: false, error: "LH_SEND_PUSHOVER_TOKEN and LH_SEND_PUSHOVER_USER must both be set" });
		assert.deepEqual(await notifyDevice(1, { ...env, LH_SEND_NOTIFY_VIA: "Gotify" }, ok), { notified: false, error: `LH_SEND_NOTIFY_VIA is "gotify"; it must be ntfy or pushover` });
		assert.equal(serviceReason("<html>Bad gateway</html>"), "", "a reason only from the services' own JSON");
	});

	it("hands the pictures over as a ZIP a Shortcut can open", () => {
		const at = new Date(2026, 11, 6, 17, 30, 2);
		const zip = zipStored([{ name: "noema-a.png", bytes: PNG, at }, { name: "noema-b.jpg", bytes: JPEG, at }]);
		const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
		assert.equal(view.getUint32(0, true), 0x04034b50, "a local file header first");
		const end = zip.length - 22;
		assert.equal(view.getUint32(end, true), 0x06054b50, "the end record last");
		assert.equal(view.getUint16(end + 10, true), 2, "two entries");
		const central = view.getUint32(end + 16, true);
		assert.equal(view.getUint32(central, true), 0x02014b50);
		assert.equal(new TextDecoder().decode(zip.slice(30, 30 + "noema-a.png".length)), "noema-a.png");
		assert.deepEqual([...zip.slice(30 + "noema-a.png".length, 30 + "noema-a.png".length + PNG.length)], [...PNG], "stored as is");
		assert.equal(view.getUint32(14, true), zlib.crc32(PNG) >>> 0, "with its checksum");
		assert.equal(zipStored([]).length, 22, "an empty archive is the end record alone");
	});

	it("the routes: send queues for the named device, the iPad takes a ZIP, then nothing", async () => {
		const send = await import("../app/api/pictures/send/route.ts");
		const outbox = await import("../app/api/pictures/outbox/route.ts");
		const dir = tempDir();
		const before = { device: process.env.LH_SEND_DEVICE, dir: process.env.LH_PICTURE_OUTBOX_DIR };
		try {
			process.env.LH_PICTURE_OUTBOX_DIR = dir;
			delete process.env.LH_SEND_DEVICE;
			assert.deepEqual(await (await send.GET(new Request("http://127.0.0.1/api/pictures/send"))).json(), { target: null });
			assert.equal((await send.POST(new Request("http://127.0.0.1/api/pictures/send?name=x", { method: "POST", headers: { "Content-Type": "image/png" }, body: PNG }))).status, 404);
			process.env.LH_SEND_DEVICE = "ipad-pro-11-gen-3";
			assert.deepEqual(await (await send.GET(new Request("http://127.0.0.1/api/pictures/send"))).json(), { target: ipad });
			assert.equal((await send.POST(new Request("http://127.0.0.1/api/pictures/send?name=x", { method: "POST", headers: { "Content-Type": "image/png" }, body: JPEG }))).status, 400, "the body is checked first");
			const queued = await send.POST(new Request("http://127.0.0.1/api/pictures/send?name=figure", { method: "POST", headers: { "Content-Type": "image/png" }, body: PNG }));
			const body = await queued.json() as { queued: boolean; to: string; name: string; waiting: number };
			assert.equal(body.queued, true);
			assert.equal(body.to, "iPad");
			assert.equal(body.waiting, 1);
			assert.deepEqual(await (await outbox.GET()).json(), { waiting: [body.name] });
			const zip = await outbox.POST();
			assert.equal(zip.status, 200);
			assert.equal(zip.headers.get("content-type"), "application/zip");
			const bytes = new Uint8Array(await zip.arrayBuffer());
			assert.equal(new DataView(bytes.buffer).getUint32(0, true), 0x04034b50);
			assert.equal((await outbox.POST()).status, 204, "nothing left to take");
		} finally {
			if (before.device === undefined) delete process.env.LH_SEND_DEVICE; else process.env.LH_SEND_DEVICE = before.device;
			if (before.dir === undefined) delete process.env.LH_PICTURE_OUTBOX_DIR; else process.env.LH_PICTURE_OUTBOX_DIR = before.dir;
		}
	});
});
