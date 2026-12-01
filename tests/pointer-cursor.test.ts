import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { before, it } from "node:test";
import { fileURLToPath } from "node:url";
import { compile } from "tailwindcss";

const require = createRequire(import.meta.url);
const stylesheet = fileURLToPath(new URL("../app/globals.css", import.meta.url));
let css: string;

before(async () => {
	const compiler = await compile(await fs.readFile(stylesheet, "utf8"), {
		base: path.dirname(stylesheet),
		loadStylesheet: async (id, base) => {
			const resolved = require.resolve(id === "tailwindcss" ? "tailwindcss/index.css" : id, { paths: [base] });
			return { path: resolved, base: path.dirname(resolved), content: await fs.readFile(resolved, "utf8") };
		},
	});
	css = compiler.build(["cursor-not-allowed"]);
});

/** The selector of the compiled rule that gives clickable controls the hand. */
function pointerRule(): { selector: string; layer: string | undefined } {
	const match = /([^{}]+)\{\s*cursor:\s*pointer;\s*\}/.exec(css.replace(/\.cursor-pointer\s*\{[^}]*\}/g, ""));
	assert.ok(match, "a cursor: pointer rule for controls is compiled");
	const before = css.slice(0, match.index);
	const layer = /@layer\s+([\w-]+)\s*\{[^{}]*$/.exec(before)?.[1];
	return { selector: match[1]!.replace(/\s+/g, " ").trim(), layer };
}

it("buttons and other clickable controls show the pointer, not Tailwind v4's arrow", () => {
	const { selector } = pointerRule();
	for (const control of ["button", "select", "summary", '[role="button"]', '[role="tab"]', '[role="menuitem"]', '[role="option"]', '[role="switch"]', '[type="checkbox"]', '[type="radio"]']) {
		assert.ok(selector.includes(control), control);
	}
});

it("disabled controls keep the arrow", () => {
	assert.match(pointerRule().selector, /:not\(:disabled, \[aria-disabled="true"\]\)$/);
});

it("the rule sits in the base layer, so an explicit cursor utility on a component still wins", () => {
	assert.equal(pointerRule().layer, "base");
	assert.match(css, /@layer theme, base, components, utilities;/);
});
