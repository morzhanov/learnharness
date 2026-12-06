/**
 * A block of the page as a PNG, as shown (Noema fork, 2026-12-06): what the
 * picture buttons in the corner of a chat diagram or table save or send
 * (components/md-blocks.tsx, save-picture.tsx).
 *
 * The block is copied with its styles written onto the copy (each property
 * that differs from the browser's default for the element or from its
 * parent), the web fonts its text uses embedded, and drawn through an SVG
 * image onto a canvas at twice its size, on the background it sits on, with a
 * margin around it. An <svg> is drawn as itself; anything else goes inside a
 * foreignObject, which Chromium draws but Safari will not let a page read
 * back (the button then says the picture was not saved).
 */

import { canvasBlob, MAX_PICTURE_SIDE, PICTURE_SCALE } from "@/components/artifacts/save-picture";

const SVG_NS = "http://www.w3.org/2000/svg";
const XHTML_NS = "http://www.w3.org/1999/xhtml";

/** The margin around the block, in CSS pixels, in the block's background. */
export const BLOCK_MARGIN = 16;

/** Never drawn, or there only for screen readers (KaTeX's MathML copy). */
const LEFT_OUT = "script, style, template, noscript, .katex-mathml, .sr-only, [data-picture-skip]";

type Styles = ReadonlyMap<string, string>;

/** Widths that compute to 0 while their line style is none, as a default
 *  element's do: with a style set (Tailwind's `border: 0 solid` on every
 *  element) the same 0 must be written, or the copy gets the 3px default. */
const LINE_WIDTHS = [
	["border-top-style", "border-top-width"],
	["border-right-style", "border-right-width"],
	["border-bottom-style", "border-bottom-width"],
	["border-left-style", "border-left-width"],
	["outline-style", "outline-width"],
	["column-rule-style", "column-rule-width"],
] as const;

/** The declarations to write on a copy: each property whose value differs from
 *  the element's default or from its parent's. A property left out gets one of
 *  those two on the copy, which is the same value. Shorthands the browser
 *  lists too (`text-decoration`; `vertical-align`, which resets
 *  `baseline-source`) come first, so their
 *  longhands win. Custom properties are already resolved into the others;
 *  transitions and animations do not draw; scrollbars are hidden, as a
 *  picture cannot scroll. Pure. */
export function styleDeclarations(own: Styles, defaults: Styles, parent: Styles | null, shorthands: ReadonlySet<string> = new Set()): string {
	const first: string[] = [], out: string[] = [], written = new Set<string>();
	for (const [name, value] of own) {
		if (name.startsWith("--") || name.startsWith("transition") || name.startsWith("animation")) continue;
		if (value === defaults.get(name) && (parent === null || value === parent.get(name))) continue;
		(shorthands.has(name) ? first : out).push(`${name}:${value}`);
		written.add(name);
	}
	for (const [style, width] of LINE_WIDTHS) {
		const line = own.get(style);
		if (line && line !== "none" && line !== "hidden" && !written.has(width) && own.has(width)) out.push(`${width}:${own.get(width)}`);
	}
	if (/^(auto|scroll)$/.test(own.get("overflow-x") ?? "") || /^(auto|scroll)$/.test(own.get("overflow-y") ?? "")) out.push("scrollbar-width:none");
	return [...first, ...out].join(";");
}

/** The names in a font-family list, unquoted and lower-cased. Pure. */
export function fontFamilies(list: string): string[] {
	const names: string[] = [];
	for (const match of list.matchAll(/\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^,]+)\s*(?:,|$)/g)) {
		const name = match[1]!.trim().replace(/^(["'])(.*)\1$/, "$2").trim().toLowerCase();
		if (name) names.push(name);
	}
	return names;
}

/** Does a unicode-range descriptor cover any of these code points? An empty
 *  range covers everything. Pure. */
export function rangeCovers(range: string, points: Iterable<number>): boolean {
	if (!range.trim()) return true;
	const spans = range.split(",").map((part) => part.trim().replace(/^u\+/i, "")).filter(Boolean).map((part) => {
		if (part.includes("?")) return [Number.parseInt(part.replace(/\?/g, "0"), 16), Number.parseInt(part.replace(/\?/g, "f"), 16)] as const;
		const [low = "", high = low] = part.split("-");
		return [Number.parseInt(low, 16), Number.parseInt(high, 16)] as const;
	});
	for (const point of points) {
		for (const [low, high] of spans) if (point >= low && point <= high) return true;
	}
	return false;
}

/** The url(...)s in an @font-face src, in order. Pure. */
export function fontUrls(src: string): string[] {
	return [...src.matchAll(/url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)\s]*))\s*\)/g)].map((match) => match[1] ?? match[2] ?? match[3] ?? "").filter(Boolean);
}

/** The text of a pseudo-element's `content` when it is plain strings; null
 *  for anything else (counters, attr(), images). Pure. */
export function contentText(content: string): string | null {
	const strings = [...content.matchAll(/"((?:[^"\\]|\\[\s\S])*)"|'((?:[^'\\]|\\[\s\S])*)'/g)];
	if (!strings.length || content.replace(/"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'/g, "").trim()) return null;
	return strings.map((match) => (match[1] ?? match[2] ?? "").replace(/\\([0-9a-fA-F]{1,6})\s?|\\([\s\S])/g, (_, hex: string | undefined, char: string | undefined) => (hex ? String.fromCodePoint(Number.parseInt(hex, 16)) : char ?? ""))).join("");
}

function styleMap(style: CSSStyleDeclaration): Map<string, string> {
	const map = new Map<string, string>();
	for (let i = 0; i < style.length; i++) {
		const name = style.item(i);
		map.set(name, style.getPropertyValue(name));
	}
	return map;
}

// The browser's own styles for each kind of element; they never change.
const defaultStyles = new Map<string, Map<string, string>>();
// Which listed property names are shorthands: setting one sets several.
// Chrome's `vertical-align` resets `baseline-source` without saying so (its
// declaration alone stays in the style), so it is named here.
const shorthandNames = new Map<string, boolean>([["vertical-align", true]]);

/** The shorthands among a computed style's names. */
function shorthandsOf(own: Styles): Set<string> {
	const found = new Set<string>();
	for (const [name, value] of own) {
		let shorthand = shorthandNames.get(name);
		if (shorthand === undefined) {
			const probe = document.createElement("span").style;
			probe.setProperty(name, value);
			shorthand = probe.length > 1;
			shorthandNames.set(name, shorthand);
		}
		if (shorthand) found.add(name);
	}
	return found;
}

/** The browser's default styles, read in a blank frame that lives as long as
 *  one picture is being made. */
class StyleDefaults {
	#frame: HTMLIFrameElement | null = null;

	of(element: Element): Styles {
		const namespace = element.namespaceURI ?? XHTML_NS;
		const key = `${namespace} ${element.localName}`;
		const known = defaultStyles.get(key);
		if (known) return known;
		const blank = this.#document();
		const holder = namespace === SVG_NS && element.localName !== "svg" ? blank.body.appendChild(blank.createElementNS(SVG_NS, "svg")) : blank.body;
		const probe = holder.appendChild(blank.createElementNS(namespace, element.localName));
		try {
			const found = styleMap(blank.defaultView!.getComputedStyle(probe));
			defaultStyles.set(key, found);
			return found;
		} finally {
			probe.remove();
			if (holder !== blank.body) holder.remove();
		}
	}

	#document(): Document {
		if (!this.#frame) {
			const frame = document.createElement("iframe");
			frame.setAttribute("aria-hidden", "true");
			frame.tabIndex = -1;
			frame.style.cssText = "position:fixed;left:-10000px;top:0;width:1000px;height:1000px;border:0;visibility:hidden;pointer-events:none";
			document.body.append(frame);
			this.#frame = frame;
		}
		const blank = this.#frame.contentDocument;
		if (!blank?.body || !blank.defaultView) throw new Error("The browser's default styles could not be read.");
		return blank;
	}

	dispose(): void {
		this.#frame?.remove();
		this.#frame = null;
	}
}

interface Copying {
	defaults: StyleDefaults;
	shorthands?: Set<string>;
	families: Set<string>;
	text: string[];
	waits: Promise<void>[];
}

const loaded = new Map<string, Promise<string>>();

/** A same-origin file as a data URL, fetched once per page. */
function dataUrl(url: string): Promise<string> {
	let found = loaded.get(url);
	if (!found) {
		found = fetch(url)
			.then((response) => {
				if (!response.ok) throw new Error(`${url} answered ${response.status}`);
				return response.blob();
			})
			.then((blob) => new Promise<string>((resolve, reject) => {
				const reader = new FileReader();
				reader.onload = () => resolve(String(reader.result));
				reader.onerror = () => reject(reader.error ?? new Error(`${url} could not be read`));
				reader.readAsDataURL(blob);
			}));
		found.catch(() => loaded.delete(url));
		loaded.set(url, found);
	}
	return found;
}

function notice(own: Styles, copying: Copying): void {
	for (const family of fontFamilies(own.get("font-family") ?? "")) copying.families.add(family);
}

function pseudoCopy(element: Element, which: "::before" | "::after", parent: Styles, copying: Copying): HTMLElement | null {
	const style = getComputedStyle(element, which);
	const text = contentText(style.getPropertyValue("content"));
	if (text === null) return null;
	const own = styleMap(style);
	const span = document.createElement("span");
	const declared = styleDeclarations(own, copying.defaults.of(span), parent, copying.shorthands ??= shorthandsOf(own));
	if (declared) span.setAttribute("style", declared);
	span.textContent = text;
	copying.text.push(text);
	notice(own, copying);
	return span;
}

function copyElement(element: Element, parent: Styles | null, copying: Copying): Element | null {
	if (element.matches(LEFT_OUT)) return null;
	const style = getComputedStyle(element);
	if (style.display === "none") return null;
	const own = styleMap(style);
	const copy = element.cloneNode(false) as Element;
	const declared = styleDeclarations(own, copying.defaults.of(element), parent, copying.shorthands ??= shorthandsOf(own));
	if (declared) copy.setAttribute("style", declared);
	else copy.removeAttribute("style");
	notice(own, copying);
	if (element instanceof HTMLImageElement) {
		const src = element.currentSrc || element.src;
		if (src && !src.startsWith("data:")) {
			copying.waits.push(dataUrl(src).then((url) => { copy.setAttribute("src", url); copy.removeAttribute("srcset"); }, () => {}));
		}
	}
	const html = element.namespaceURI === XHTML_NS;
	const before = html ? pseudoCopy(element, "::before", own, copying) : null;
	if (before) copy.append(before);
	for (const child of Array.from(element.childNodes)) {
		if (child.nodeType === Node.TEXT_NODE) {
			copy.append(child.cloneNode(false));
			copying.text.push(child.nodeValue ?? "");
		} else if (child.nodeType === Node.ELEMENT_NODE) {
			const inner = copyElement(child as Element, own, copying);
			if (inner) copy.append(inner);
		}
	}
	const after = html ? pseudoCopy(element, "::after", own, copying) : null;
	if (after) copy.append(after);
	return copy;
}

async function faceCss(rule: CSSFontFaceRule, base: string): Promise<string> {
	const parts: string[] = [];
	for (let i = 0; i < rule.style.length; i++) {
		const name = rule.style.item(i);
		let value = rule.style.getPropertyValue(name);
		if (name === "src") {
			const url = fontUrls(value)[0];
			if (url && !url.startsWith("data:")) value = `url("${await dataUrl(new URL(url, base).href)}")`;
		}
		parts.push(`${name}:${value}`);
	}
	return `@font-face{${parts.join(";")}}`;
}

/** @font-face rules for the web fonts the text uses, their files inlined.
 *  System fonts need none: an SVG image may use them, but not the page's. */
async function embeddedFonts(families: ReadonlySet<string>, text: string): Promise<string> {
	const points = new Set<number>();
	for (const char of text) points.add(char.codePointAt(0)!);
	const faces: Promise<string>[] = [];
	const visit = (rules: CSSRuleList, base: string) => {
		for (const rule of Array.from(rules)) {
			if (rule instanceof CSSFontFaceRule) {
				const family = fontFamilies(rule.style.getPropertyValue("font-family"))[0];
				if (!family || !families.has(family) || !rangeCovers(rule.style.getPropertyValue("unicode-range"), points)) continue;
				faces.push(faceCss(rule, base).catch(() => ""));
			} else if (rule instanceof CSSImportRule) {
				const sheet = rule.styleSheet;
				if (sheet) visit(sheet.cssRules, sheet.href ?? base);
			} else if ("cssRules" in rule) {
				visit((rule as CSSGroupingRule).cssRules, base);
			}
		}
	};
	for (const sheet of Array.from(document.styleSheets)) {
		let rules: CSSRuleList;
		try {
			rules = sheet.cssRules;
		} catch {
			continue; // another origin's sheet
		}
		visit(rules, sheet.href ?? document.baseURI);
	}
	return (await Promise.all(faces)).filter(Boolean).join("\n");
}

/** The backgrounds behind the block, outermost first, to paint in order. */
function backgrounds(element: Element): string[] {
	const colors: string[] = [];
	for (let node = element.parentElement; node; node = node.parentElement) colors.unshift(getComputedStyle(node).backgroundColor);
	return colors;
}

/** The block (an element on screen) as a PNG, as shown: twice its size, on
 *  the background it sits on, with a margin. */
export async function elementPicture(element: Element): Promise<Blob> {
	const box = element.getBoundingClientRect();
	const width = Math.ceil(box.width), height = Math.ceil(box.height);
	if (!width || !height) throw new Error("The picture is not on screen.");
	const defaults = new StyleDefaults();
	const copying: Copying = { defaults, families: new Set(), text: [], waits: [] };
	let copy: Element | null;
	try {
		copy = copyElement(element, null, copying);
	} finally {
		defaults.dispose();
	}
	if (!copy) throw new Error("The picture is not on screen.");
	await Promise.all(copying.waits);
	const fonts = await embeddedFonts(copying.families, copying.text.join(""));

	const outerWidth = width + 2 * BLOCK_MARGIN, outerHeight = height + 2 * BLOCK_MARGIN;
	const scale = Math.min(PICTURE_SCALE, MAX_PICTURE_SIDE / Math.max(outerWidth, outerHeight));
	const drawnWidth = Math.max(1, Math.round(width * scale)), drawnHeight = Math.max(1, Math.round(height * scale));
	const placed = (copy as HTMLElement | SVGElement).style;
	for (const [name, value] of [["margin", "0"], ["position", "static"], ["transform", "none"]] as const) placed.setProperty(name, value);

	let svg: string;
	if (copy.namespaceURI === SVG_NS && copy.localName === "svg") {
		// Drawn as itself, at the scaled size; its viewBox scales what is inside.
		if (!copy.hasAttribute("viewBox")) copy.setAttribute("viewBox", `0 0 ${width} ${height}`);
		copy.setAttribute("width", String(drawnWidth));
		copy.setAttribute("height", String(drawnHeight));
		placed.setProperty("width", `${drawnWidth}px`);
		placed.setProperty("height", `${drawnHeight}px`);
		const style = document.createElementNS(SVG_NS, "style");
		style.textContent = fonts;
		copy.insertBefore(style, copy.firstChild);
		svg = new XMLSerializer().serializeToString(copy);
	} else {
		svg = `<svg xmlns="${SVG_NS}" width="${drawnWidth}" height="${drawnHeight}" viewBox="0 0 ${width} ${height}"><style><![CDATA[${fonts.replaceAll("]]>", "")}]]></style>`
			+ `<foreignObject x="0" y="0" width="${width}" height="${height}">${new XMLSerializer().serializeToString(copy)}</foreignObject></svg>`;
	}

	const image = new Image();
	image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
	try {
		await image.decode();
	} catch {
		throw new Error("The block could not be drawn.");
	}
	const canvas = document.createElement("canvas");
	canvas.width = Math.max(1, Math.round(outerWidth * scale));
	canvas.height = Math.max(1, Math.round(outerHeight * scale));
	const context = canvas.getContext("2d");
	if (!context) throw new Error("The picture could not be drawn.");
	for (const color of backgrounds(element)) {
		context.fillStyle = color;
		context.fillRect(0, 0, canvas.width, canvas.height);
	}
	const offset = Math.round(BLOCK_MARGIN * scale);
	context.drawImage(image, offset, offset, drawnWidth, drawnHeight);
	try {
		return await canvasBlob(canvas);
	} catch (error) {
		if ((error as Error).name === "SecurityError") throw new Error("This browser does not let a page read back a drawn block (use Chrome or Brave).");
		throw error;
	}
}
