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
 * Send to iPad (owner, 2026-12-06): the same picture can instead go to one
 * device over Tailscale's Taildrop (`tailscale file cp`), named the same way.
 * The device is LH_TAILDROP_TARGET (its tailnet name); without it there is no
 * send button. On iOS it arrives as a Tailscale notification and lands in
 * Files, where the owner's Shortcut moves it to Photos.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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

// ─── Send to iPad (Taildrop) ────────────────────────────────────────────────

export interface SendTarget {
	/** The device's tailnet name, as `tailscale file cp --targets` lists it. */
	name: string;
	/** What the button calls it: "iPad". */
	label: string;
}

/** How long a send may take: Taildrop waits until the device has the file. */
export const SEND_TIMEOUT_MS = 60_000;

/** "iPad" for ipad-pro-11-gen-3, and so on. Pure. */
export function deviceLabel(name: string): string {
	const lower = name.toLowerCase();
	if (lower.includes("ipad")) return "iPad";
	if (lower.includes("iphone")) return "iPhone";
	if (lower.includes("mac")) return "Mac";
	return name;
}

/** The device "Send to …" sends to, from LH_TAILDROP_TARGET (and an optional
 *  LH_TAILDROP_LABEL); null when none is set or the name is not a device name. */
export function sendTarget(env: Record<string, string | undefined> = process.env): SendTarget | null {
	const name = env.LH_TAILDROP_TARGET?.trim();
	// A device name only: it becomes a command argument.
	if (!name || !/^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/.test(name)) return null;
	return { name, label: env.LH_TAILDROP_LABEL?.trim() || deviceLabel(name) };
}

export type RunCommand = (command: string, args: string[], options: { timeout: number }) => Promise<{ stdout: string; stderr: string }>;

const runCommand: RunCommand = (command, args, options) =>
	new Promise((resolve, reject) => {
		execFile(command, args, { timeout: options.timeout, maxBuffer: 1 << 20 }, (error, stdout, stderr) => {
			if (error) reject(Object.assign(error, { stdout, stderr }));
			else resolve({ stdout, stderr });
		});
	});

/** The device's own Tailscale addresses (none when they cannot be had). */
export async function deviceAddresses(name: string, run: RunCommand = runCommand): Promise<string[]> {
	try {
		const { stdout } = await run("tailscale", ["ip", name], { timeout: 5000 });
		return stdout.split(/\s+/).filter(Boolean).map(normalizeAddress);
	} catch {
		return [];
	}
}

/** What went wrong with a send, in words for the button's note. Pure. */
export function sendFailure(error: unknown, target: SendTarget): string {
	const e = (error ?? {}) as { code?: unknown; killed?: boolean; stderr?: string; message?: string };
	if (e.code === "ENOENT") return "Tailscale is not installed on this computer.";
	if (e.killed) return `The ${target.label} did not take the picture in time. Is it awake and on Tailscale?`;
	const detail = (e.stderr?.trim() || e.message || "unknown error").trim();
	if (/offline|not online|unreachable|no route|timed? ?out|connection refused/i.test(detail)) return `The ${target.label} is not reachable on Tailscale right now.`;
	return `Sending to the ${target.label} failed: ${detail.slice(0, 300)}`;
}

/** Send the picture to the device with Taildrop, under the same name a save
 *  would give it. Resolves to that name; nothing is left behind here. */
export async function sendPicture(bytes: Uint8Array, type: PictureType, what: string, target: SendTarget, options: { run?: RunCommand; now?: Date } = {}): Promise<string> {
	const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "noema-send-"));
	const file = path.join(dir, pictureFileName(what, options.now ?? new Date(), type));
	try {
		await fs.promises.writeFile(file, bytes);
		await (options.run ?? runCommand)("tailscale", ["file", "cp", file, `${target.name}:`], { timeout: SEND_TIMEOUT_MS });
		return path.basename(file);
	} catch (error) {
		throw new Error(sendFailure(error, target));
	} finally {
		await fs.promises.rm(dir, { recursive: true, force: true });
	}
}
