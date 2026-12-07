/**
 * Save as PNG (Noema fork, 2026-12-06). The owner was screenshotting figures to
 * send them to an iPad, from ~/Pictures where the screenshots land. A figure, a
 * demo as it stands, or one of the learner's images now goes straight there in
 * one click, named like the screenshots so the two sort together
 * (screenshot-2026-12-06_17-28-13.png beside noema-figure-2026-12-06_17-30-02.png).
 *
 * Only the computer the engine runs on saves there: the folder is that
 * computer's. A phone or tablet gets its own share sheet or a download instead
 * (components/artifacts/save-picture.tsx), and a request from one is refused.
 *
 * Send to iPad (owner, 2026-12-06): the same picture can instead wait in
 * Noema's outbox for one device, named the same way. The iPad takes
 * everything waiting with one request, from a Shortcut that saves it to
 * Photos: run by itself when Notability opens, or from a Control Center
 * button. A picture sent while the iPad sleeps simply waits. (The first
 * version used Taildrop, which needed a tap on Tailscale's notification and
 * a second Shortcut on the iPad for every picture.) The device is
 * LH_SEND_DEVICE, its tailnet name; without it there is no send button.
 *
 * With LH_SEND_NOTIFY_URL (an ntfy topic URL, kept as a lab secret) each send
 * also posts a short "Noema" notification there. On the iPad the ntfy app
 * shows it, and a Shortcuts automation on that notification takes the
 * pictures at once: no tap at all, even with Notability already open.
 * (2026-12-07) ntfy's pushes to the iPad stopped arriving, so Pushover can
 * carry the notification instead (LH_SEND_NOTIFY_VIA=pushover, see
 * notifyDevice); ntfy stays, to switch back to.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { crc32 } from "node:zlib";
import { PATHS } from "../../config.ts";

export const PICTURE_TYPES = { "image/png": "png", "image/jpeg": "jpg" } as const;
export type PictureType = keyof typeof PICTURE_TYPES;

/** A demo at 2x is a few MB; this only stops a runaway body. */
export const MAX_PICTURE_BYTES = 40 * 1024 * 1024;

export function isPictureType(value: string): value is PictureType {
	return Object.hasOwn(PICTURE_TYPES, value);
}

/** Where pictures are saved: LH_PICTURES_DIR, else the desktop's XDG pictures
 *  folder (the environment, then ~/.config/user-dirs.dirs), else ~/Pictures. */
export function picturesDir(
	env: Record<string, string | undefined> = process.env,
	home: string = os.homedir(),
	readFile: (file: string) => string = (file) => fs.readFileSync(file, "utf8"),
): string {
	const usable = (dir: string | undefined) => {
		if (!dir) return undefined;
		const expanded = dir.replace(/^(?:\$HOME|~)(?=\/|$)/, home);
		// user-dirs.dirs points a disabled folder at "$HOME/".
		return path.isAbsolute(expanded) && path.resolve(expanded) !== path.resolve(home) ? path.resolve(expanded) : undefined;
	};
	const configured = usable(env.LH_PICTURES_DIR) ?? usable(env.XDG_PICTURES_DIR);
	if (configured) return configured;
	try {
		const dirs = readFile(path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "user-dirs.dirs"));
		const listed = usable(/^\s*XDG_PICTURES_DIR\s*=\s*"([^"]*)"/m.exec(dirs)?.[1]);
		if (listed) return listed;
	} catch {
		// No user-dirs file: the conventional folder.
	}
	return path.join(home, "Pictures");
}

/** The file name, in the screenshots' pattern: noema-<what>-YYYY-MM-DD_HH-MM-SS.<ext>,
 *  local time. Pure. */
export function pictureFileName(what: string, at: Date, type: PictureType): string {
	const slug = what
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48)
		.replace(/-+$/, "") || "picture";
	const two = (n: number) => String(n).padStart(2, "0");
	const stamp = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}_${two(at.getHours())}-${two(at.getMinutes())}-${two(at.getSeconds())}`;
	return `noema-${slug}-${stamp}.${PICTURE_TYPES[type]}`;
}

/** The bytes really are the declared kind of image. Pure. */
export function isPictureBytes(bytes: Uint8Array, type: PictureType): boolean {
	const signature = type === "image/png" ? [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] : [0xff, 0xd8, 0xff];
	return bytes.length > signature.length && signature.every((byte, i) => bytes[i] === byte);
}

function normalizeAddress(address: string): string {
	let a = address.trim().toLowerCase();
	if (a.startsWith("[")) a = a.slice(1, a.indexOf("]") > 0 ? a.indexOf("]") : undefined);
	a = a.replace(/%.*$/, "");
	if (a.startsWith("::ffff:") && a.includes(".")) a = a.slice(7);
	return a;
}

/** This computer's own addresses, on every interface. */
export function ownAddresses(): string[] {
	return Object.values(os.networkInterfaces()).flatMap((list) => (list ?? []).map((entry) => normalizeAddress(entry.address)));
}

/**
 * Whether the request comes from this computer. The engine listens on loopback
 * only, so a request without X-Forwarded-For is local. Every other device comes
 * through Caddy, which sets the header to the address it was reached from and
 * ignores one the client sent; the last entry is the one the nearest proxy
 * added. noema.home resolves to this computer's own Tailscale address, so its
 * browser arrives from an address of its own.
 */
/** The client's address as the nearest proxy saw it (the header's last
 *  entry), or null without one. */
export function clientAddress(forwardedFor: string | null): string | null {
	if (forwardedFor === null || !forwardedFor.trim()) return null;
	return normalizeAddress(forwardedFor.split(",").at(-1) ?? "");
}

export function isLocalClient(forwardedFor: string | null, own: readonly string[] = ownAddresses()): boolean {
	const client = clientAddress(forwardedFor);
	if (client === null) return true;
	if (!client) return false;
	if (client === "::1" || /^127\.\d+\.\d+\.\d+$/.test(client)) return true;
	return own.includes(client);
}

/** "~/Pictures/x.png" for a file under the home folder. Pure. */
export function displayPath(file: string, home: string = os.homedir()): string {
	const relative = path.relative(home, file);
	return relative && !relative.startsWith("..") && !path.isAbsolute(relative) ? `~/${relative}` : file;
}

/** Write the picture without replacing a file already there: a second save in
 *  the same second gets -2, -3, … Resolves to the absolute path. */
export async function savePicture(bytes: Uint8Array, type: PictureType, what: string, options: { dir?: string; now?: Date } = {}): Promise<string> {
	const dir = options.dir ?? picturesDir();
	await fs.promises.mkdir(dir, { recursive: true });
	const name = pictureFileName(what, options.now ?? new Date(), type);
	const dot = name.lastIndexOf(".");
	for (let n = 1; n <= 100; n++) {
		const file = path.join(dir, n === 1 ? name : `${name.slice(0, dot)}-${n}${name.slice(dot)}`);
		try {
			await fs.promises.writeFile(file, bytes, { flag: "wx" });
			return file;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
	}
	throw new Error("Too many pictures with the same name this second.");
}

/** A request's picture: its PNG or JPEG body, checked, or why it is refused. */
export async function readPictureBody(req: Request): Promise<{ bytes: Uint8Array; type: PictureType } | { error: string; status: number }> {
	const type = (req.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
	if (!isPictureType(type)) return { error: "A picture is a PNG or JPEG image.", status: 415 };
	if (Number(req.headers.get("content-length") ?? 0) > MAX_PICTURE_BYTES) return { error: "The picture is too large.", status: 413 };
	const bytes = new Uint8Array(await req.arrayBuffer());
	if (bytes.length > MAX_PICTURE_BYTES) return { error: "The picture is too large.", status: 413 };
	if (!isPictureBytes(bytes, type)) return { error: "The body is not the image its type says.", status: 400 };
	return { bytes, type };
}

// ─── Send to iPad: the outbox ───────────────────────────────────────────────

export interface SendTarget {
	/** The device's tailnet name, as `tailscale status` lists it. */
	name: string;
	/** What the button calls it: "iPad". */
	label: string;
}

/** "iPad" for ipad-pro-11-gen-3, and so on. Pure. */
export function deviceLabel(name: string): string {
	const lower = name.toLowerCase();
	if (lower.includes("ipad")) return "iPad";
	if (lower.includes("iphone")) return "iPhone";
	if (lower.includes("mac")) return "Mac";
	return name;
}

/** The device "Send to …" is for, from LH_SEND_DEVICE (and an optional
 *  LH_SEND_LABEL); null when none is set or the name is not a device name. */
export function sendTarget(env: Record<string, string | undefined> = process.env): SendTarget | null {
	const name = env.LH_SEND_DEVICE?.trim();
	// A device name only: it becomes a command argument (tailscale ip).
	if (!name || !/^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/.test(name)) return null;
	return { name, label: env.LH_SEND_LABEL?.trim() || deviceLabel(name) };
}

export type RunCommand = (command: string, args: string[], options: { timeout: number }) => Promise<{ stdout: string; stderr: string }>;

const runCommand: RunCommand = (command, args, options) =>
	new Promise((resolve, reject) => {
		execFile(command, args, { timeout: options.timeout, maxBuffer: 1 << 20 }, (error, stdout, stderr) => {
			if (error) reject(Object.assign(error, { stdout, stderr }));
			else resolve({ stdout, stderr });
		});
	});

/** The device's own Tailscale addresses (none when they cannot be had), so
 *  the device itself is shown no send button. */
export async function deviceAddresses(name: string, run: RunCommand = runCommand): Promise<string[]> {
	try {
		const { stdout } = await run("tailscale", ["ip", name], { timeout: 5000 });
		return stdout.split(/\s+/).filter(Boolean).map(normalizeAddress);
	} catch {
		return [];
	}
}

/** Where sent pictures wait: LH_PICTURE_OUTBOX_DIR, else picture-outbox in the
 *  engine's data folder. Taken ones are kept a week in its taken/ folder. */
export function outboxDir(env: Record<string, string | undefined> = process.env): string {
	return env.LH_PICTURE_OUTBOX_DIR ? path.resolve(env.LH_PICTURE_OUTBOX_DIR) : path.join(PATHS.data, "picture-outbox");
}

/** How long a taken picture is kept, in case the iPad lost it. */
export const TAKEN_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

const isPictureFile = (name: string) => /\.(png|jpg)$/i.test(name);

/** Put a picture in the outbox; resolves to its name and how many now wait. */
export async function queuePicture(bytes: Uint8Array, type: PictureType, what: string, options: { dir?: string; now?: Date } = {}): Promise<{ name: string; waiting: number }> {
	const dir = options.dir ?? outboxDir();
	const file = await savePicture(bytes, type, what, { dir, now: options.now });
	return { name: path.basename(file), waiting: (await waitingPictures(dir)).length };
}

/** The pictures waiting, oldest first. */
export async function waitingPictures(dir: string = outboxDir()): Promise<string[]> {
	const names = await fs.promises.readdir(dir).catch(() => [] as string[]);
	return names.filter(isPictureFile).sort();
}

/** Take every waiting picture: each is claimed by moving it into taken/ (so
 *  two takes at once never both get it), read, and handed over. Taken ones
 *  older than a week are deleted on the way. */
export async function takePictures(dir: string = outboxDir(), now: Date = new Date()): Promise<Array<{ name: string; bytes: Uint8Array; at: Date }>> {
	const taken = path.join(dir, "taken");
	await fs.promises.mkdir(taken, { recursive: true });
	const pictures: Array<{ name: string; bytes: Uint8Array; at: Date }> = [];
	for (const name of await waitingPictures(dir)) {
		const claimed = path.join(taken, name);
		try {
			await fs.promises.rename(path.join(dir, name), claimed);
		} catch {
			continue; // Another take got it first.
		}
		const [bytes, stat] = await Promise.all([fs.promises.readFile(claimed), fs.promises.stat(claimed)]);
		pictures.push({ name, bytes: new Uint8Array(bytes), at: stat.mtime });
		await fs.promises.utimes(claimed, now, now);
	}
	for (const name of await fs.promises.readdir(taken)) {
		const file = path.join(taken, name);
		const stat = await fs.promises.stat(file).catch(() => null);
		if (stat && now.getTime() - stat.mtime.getTime() > TAKEN_KEEP_MS) await fs.promises.rm(file, { force: true });
	}
	return pictures;
}

/** How long the notification may take; the picture is queued either way. */
export const NOTIFY_TIMEOUT_MS = 5000;

/** Pushover's message API. */
export const PUSHOVER_URL = "https://api.pushover.net/1/messages.json";

/** Tell the device that pictures wait, in a notification titled "Noema" (what
 *  the iPad's automation filters on) saying how many. LH_SEND_NOTIFY_VIA picks
 *  the service:
 *  - "ntfy" (also when unset): a POST to the topic URL LH_SEND_NOTIFY_URL;
 *  - "pushover": Pushover's API, with the application token
 *    LH_SEND_PUSHOVER_TOKEN and the user key LH_SEND_PUSHOVER_USER, only to
 *    the device named LH_SEND_PUSHOVER_DEVICE when set (the account's other
 *    devices carry other notifications).
 *  Both stay configured, so switching back is one word. Null when nothing is
 *  set up; never throws. */
export async function notifyDevice(
	waiting: number,
	env: Record<string, string | undefined> = process.env,
	post: typeof fetch = fetch,
): Promise<{ notified: true } | { notified: false; error: string } | null> {
	const setting = (name: string) => env[name]?.trim() || undefined;
	const via = setting("LH_SEND_NOTIFY_VIA")?.toLowerCase() ?? (setting("LH_SEND_NOTIFY_URL") ? "ntfy" : undefined);
	if (!via) return null;
	const message = waiting === 1 ? "A picture is waiting" : `${waiting} pictures are waiting`;
	let service: string, url: string, init: RequestInit;
	if (via === "ntfy") {
		const topic = setting("LH_SEND_NOTIFY_URL");
		if (!topic) return { notified: false, error: "LH_SEND_NOTIFY_URL is not set" };
		if (!/^https?:\/\/[^\s]+$/i.test(topic)) return { notified: false, error: "LH_SEND_NOTIFY_URL is not a web address" };
		[service, url, init] = ["ntfy", topic, { headers: { Title: "Noema", Tags: "framed_picture" }, body: message }];
	} else if (via === "pushover") {
		const token = setting("LH_SEND_PUSHOVER_TOKEN");
		const user = setting("LH_SEND_PUSHOVER_USER");
		if (!token || !user) return { notified: false, error: "LH_SEND_PUSHOVER_TOKEN and LH_SEND_PUSHOVER_USER must both be set" };
		const form = new URLSearchParams({ token, user, title: "Noema", message });
		const device = setting("LH_SEND_PUSHOVER_DEVICE");
		if (device) form.set("device", device);
		[service, url, init] = ["Pushover", PUSHOVER_URL, { body: form }];
	} else {
		return { notified: false, error: `LH_SEND_NOTIFY_VIA is "${via}"; it must be ntfy or pushover` };
	}
	try {
		const response = await post(url, { ...init, method: "POST", signal: AbortSignal.timeout(NOTIFY_TIMEOUT_MS) });
		if (response.ok) return { notified: true };
		const reason = serviceReason(await response.text().catch(() => ""));
		return { notified: false, error: `${service} answered ${response.status}${reason ? `: ${reason}` : ""}` };
	} catch (error) {
		return { notified: false, error: (error as Error).name === "TimeoutError" ? `${service} did not answer in time` : (error as Error).message };
	}
}

/** The reason in a refusal: Pushover's `errors` list or ntfy's `error`. Their
 *  messages name what was wrong ("device name is not valid for user"), never
 *  the token, key or topic. Pure. */
export function serviceReason(body: string): string {
	try {
		const parsed = JSON.parse(body) as { errors?: unknown; error?: unknown };
		if (Array.isArray(parsed.errors)) return parsed.errors.filter((e): e is string => typeof e === "string").join("; ");
		if (typeof parsed.error === "string") return parsed.error;
	} catch {}
	return "";
}

/** A ZIP of the files, stored as they are (PNG and JPEG are compressed
 *  already): what a Shortcut's Extract Archive opens. Pure. */
export function zipStored(files: ReadonlyArray<{ name: string; bytes: Uint8Array; at: Date }>): Uint8Array {
	const parts: Uint8Array[] = [];
	const central: Uint8Array[] = [];
	let offset = 0;
	for (const file of files) {
		const name = new TextEncoder().encode(file.name);
		const crc = crc32(file.bytes) >>> 0;
		const time = (file.at.getHours() << 11) | (file.at.getMinutes() << 5) | (file.at.getSeconds() >> 1);
		const date = ((Math.max(1980, file.at.getFullYear()) - 1980) << 9) | ((file.at.getMonth() + 1) << 5) | file.at.getDate();
		const local = new DataView(new ArrayBuffer(30));
		local.setUint32(0, 0x04034b50, true);
		local.setUint16(4, 20, true); // version needed
		local.setUint16(6, 0x0800, true); // UTF-8 names
		local.setUint16(8, 0, true); // stored
		local.setUint16(10, time, true);
		local.setUint16(12, date, true);
		local.setUint32(14, crc, true);
		local.setUint32(18, file.bytes.length, true);
		local.setUint32(22, file.bytes.length, true);
		local.setUint16(26, name.length, true);
		local.setUint16(28, 0, true);
		parts.push(new Uint8Array(local.buffer), name, file.bytes);
		const entry = new DataView(new ArrayBuffer(46));
		entry.setUint32(0, 0x02014b50, true);
		entry.setUint16(4, 20, true); // made by
		entry.setUint16(6, 20, true); // version needed
		entry.setUint16(8, 0x0800, true);
		entry.setUint16(10, 0, true);
		entry.setUint16(12, time, true);
		entry.setUint16(14, date, true);
		entry.setUint32(16, crc, true);
		entry.setUint32(20, file.bytes.length, true);
		entry.setUint32(24, file.bytes.length, true);
		entry.setUint16(28, name.length, true);
		entry.setUint32(42, offset, true);
		central.push(new Uint8Array(entry.buffer), name);
		offset += 30 + name.length + file.bytes.length;
	}
	const centralSize = central.reduce((sum, part) => sum + part.length, 0);
	const end = new DataView(new ArrayBuffer(22));
	end.setUint32(0, 0x06054b50, true);
	end.setUint16(8, files.length, true);
	end.setUint16(10, files.length, true);
	end.setUint32(12, centralSize, true);
	end.setUint32(16, offset, true);
	const all = [...parts, ...central, new Uint8Array(end.buffer)];
	const out = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
	let at = 0;
	for (const part of all) { out.set(part, at); at += part.length; }
	return out;
}
