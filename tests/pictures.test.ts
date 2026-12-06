/**
 * Save as PNG (Noema fork, 2026-12-06): pictures go into the Pictures folder of
 * the computer the engine runs on, named like its screenshots, and only that
 * computer may put them there. The browser side draws them as shown.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { clientAddress, deviceAddresses, deviceLabel, displayPath, isLocalClient, isPictureBytes, pictureFileName, picturesDir, savePicture, sendFailure, sendPicture, sendTarget, type RunCommand } from "../src/server/pictures.ts";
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

	it("sends to the device LH_TAILDROP_TARGET names, called what it is", () => {
		assert.deepEqual(sendTarget({ LH_TAILDROP_TARGET: "ipad-pro-11-gen-3" }), ipad);
		assert.deepEqual(sendTarget({ LH_TAILDROP_TARGET: "iphone-14-pro" }), { name: "iphone-14-pro", label: "iPhone" });
		assert.deepEqual(sendTarget({ LH_TAILDROP_TARGET: "tab", LH_TAILDROP_LABEL: "Tablet" }), { name: "tab", label: "Tablet" });
		assert.equal(deviceLabel("pixel-9a"), "pixel-9a");
		assert.equal(sendTarget({}), null, "no device, no send button");
		assert.equal(sendTarget({ LH_TAILDROP_TARGET: "--help" }), null, "only a device name: it becomes a command argument");
		assert.equal(sendTarget({ LH_TAILDROP_TARGET: "a b" }), null);
	});

	it("hands Taildrop a file named like a saved picture, and keeps nothing here", async () => {
		const calls: Array<{ command: string; args: string[]; bytes: Uint8Array }> = [];
		const run: RunCommand = async (command, args) => {
			calls.push({ command, args, bytes: new Uint8Array(fs.readFileSync(args[2]!)) });
			return { stdout: "", stderr: "" };
		};
		const name = await sendPicture(PNG, "image/png", "The hinge", ipad, { run, now: new Date(2026, 11, 6, 17, 30, 2) });
		assert.equal(name, "noema-the-hinge-2026-12-06_17-30-02.png");
		assert.equal(calls.length, 1);
		assert.equal(calls[0]!.command, "tailscale");
		assert.deepEqual([calls[0]!.args[0], calls[0]!.args[1], path.basename(calls[0]!.args[2]!), calls[0]!.args[3]], ["file", "cp", name, "ipad-pro-11-gen-3:"]);
		assert.deepEqual(calls[0]!.bytes, PNG);
		assert.equal(fs.existsSync(path.dirname(calls[0]!.args[2]!)), false, "the copy handed over is gone");
	});

	it("says in words why a send failed", async () => {
		const failing: RunCommand = async () => { throw Object.assign(new Error("exit status 1"), { stderr: "target ipad-pro-11-gen-3 is offline" }); };
		await assert.rejects(sendPicture(PNG, "image/png", "figure", ipad, { run: failing }), /The iPad is not reachable on Tailscale right now\./);
		assert.equal(sendFailure({ killed: true }, ipad), "The iPad did not take the picture in time. Is it awake and on Tailscale?");
		assert.equal(sendFailure({ code: "ENOENT" }, ipad), "Tailscale is not installed on this computer.");
		assert.match(sendFailure({ stderr: "access denied" }, ipad), /^Sending to the iPad failed: access denied/);
	});

	it("knows the device's own addresses, so the iPad itself gets no send button", async () => {
		const run: RunCommand = async (_command, args) => ({ stdout: args[1] === "ipad-pro-11-gen-3" ? "100.93.250.0\nfd7a:115c:a1e0::1\n" : "", stderr: "" });
		assert.deepEqual(await deviceAddresses("ipad-pro-11-gen-3", run), ["100.93.250.0", "fd7a:115c:a1e0::1"]);
		assert.deepEqual(await deviceAddresses("x", async () => { throw new Error("no such peer"); }), []);
		assert.equal(clientAddress("100.93.250.0"), "100.93.250.0");
		assert.equal(clientAddress("1.2.3.4, 100.93.250.0"), "100.93.250.0");
		assert.equal(clientAddress(null), null);
	});

	it("the send route names the device, and refuses without one", async () => {
		const { GET, POST } = await import("../app/api/pictures/send/route.ts");
		const before = process.env.LH_TAILDROP_TARGET;
		try {
			delete process.env.LH_TAILDROP_TARGET;
			assert.deepEqual(await (await GET(new Request("http://127.0.0.1/api/pictures/send"))).json(), { target: null });
			const refused = await POST(new Request("http://127.0.0.1/api/pictures/send?name=x", { method: "POST", headers: { "Content-Type": "image/png" }, body: PNG }));
			assert.equal(refused.status, 404);
			process.env.LH_TAILDROP_TARGET = "ipad-pro-11-gen-3";
			assert.deepEqual(await (await GET(new Request("http://127.0.0.1/api/pictures/send"))).json(), { target: ipad });
			const wrong = await POST(new Request("http://127.0.0.1/api/pictures/send?name=x", { method: "POST", headers: { "Content-Type": "image/png" }, body: JPEG }));
			assert.equal(wrong.status, 400, "the body is checked before anything is sent");
		} finally {
			if (before === undefined) delete process.env.LH_TAILDROP_TARGET; else process.env.LH_TAILDROP_TARGET = before;
		}
	});
});
