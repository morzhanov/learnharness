/**
 * Chat diagrams and tables as pictures (Noema fork, 2026-12-06): the picture
 * buttons in their corner, the plugin opt-in for display-only Markdown, and
 * the pure parts of the block copier (components/artifacts/element-picture.ts).
 * The drawing itself needs a browser; it was checked in Chromium.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import { HostMarkdown } from "../components/host-markdown.tsx";
import { contentText, fontFamilies, fontUrls, rangeCovers, styleDeclarations } from "../components/artifacts/element-picture.ts";

const render = (node: React.ReactNode) => parseHTML(`<div id="root">${renderMarkup(<InteractionLayersProvider>{node}</InteractionLayersProvider>)}</div>`).document;
const blocks = "| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```mermaid\ngraph TD\nA --> B\n```";

describe("picture buttons on chat diagrams and tables", () => {
	it("a transcript shows Save as PNG before Copy in both corners", () => {
		const document = render(<MessageResponse mode="static">{blocks}</MessageResponse>);
		const table = document.querySelector("[data-testid='md-table']")!;
		const tableCorner = table.querySelector("[data-testid='md-table-save-png']")!.closest("div.absolute")!;
		assert.ok(tableCorner.className.includes("top-1 right-1 z-10"), "the table corner stays inside the table");
		const tableLabels = [...tableCorner.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"));
		assert.deepEqual(tableLabels, ["Save table as PNG to Pictures", "Copy table"]);
		const diagram = document.querySelector("[data-testid='md-mermaid']")!;
		const diagramLabels = [...diagram.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"));
		assert.deepEqual(diagramLabels, ["Save diagram as PNG to Pictures", "Copy diagram source"]);
		const save = diagram.querySelector("[data-testid='md-diagram-save-png']")!;
		assert.match(save.className, /opacity-0/, "hidden until the block is hovered, like Copy");
		assert.match(save.className, /group-hover\/md:opacity-100/);
	});

	it("display-only Markdown shows them only when asked for, and never Copy", () => {
		const plain = render(<HostMarkdown text={blocks} />);
		assert.equal(plain.querySelector("button"), null);
		const asked = render(<HostMarkdown text={blocks} pictures />);
		const labels = [...asked.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"));
		assert.deepEqual(labels, ["Save table as PNG to Pictures", "Save diagram as PNG to Pictures"]);
	});
});

describe("the block copier", () => {
	it("writes what differs from the default or the parent, shorthands first", () => {
		const defaults = new Map([["color", "rgb(0, 0, 0)"], ["display", "inline"], ["font-style", "normal"], ["vertical-align", "baseline"], ["baseline-source", "auto"]]);
		const parent = new Map([["color", "rgb(230, 230, 230)"], ["display", "block"], ["font-style", "normal"]]);
		const own = new Map([["baseline-source", "first"], ["color", "rgb(230, 230, 230)"], ["display", "inline"], ["font-style", "normal"], ["vertical-align", "middle"], ["--pele-fg", "red"], ["transition-duration", "1s"]]);
		// font-style is both the default and the parent's: either way the copy gets it.
		assert.equal(styleDeclarations(own, defaults, parent, new Set(["vertical-align"])), "vertical-align:middle;baseline-source:first;color:rgb(230, 230, 230);display:inline");
		// The root has no parent: only what differs from the default.
		assert.equal(styleDeclarations(new Map([["color", "rgb(0, 0, 0)"], ["display", "block"]]), defaults, null), "display:block");
	});

	it("writes a zero line width whenever its line style is set", () => {
		const defaults = new Map([["border-top-style", "none"], ["border-top-width", "0px"], ["outline-style", "none"], ["outline-width", "0px"]]);
		const own = new Map([["border-top-style", "solid"], ["border-top-width", "0px"], ["outline-style", "none"], ["outline-width", "0px"]]);
		assert.equal(styleDeclarations(own, defaults, null), "border-top-style:solid;border-top-width:0px");
	});

	it("hides scrollbars: a picture cannot scroll", () => {
		const own = new Map([["overflow-x", "auto"], ["overflow-y", "hidden"]]);
		assert.equal(styleDeclarations(own, new Map(), null), "overflow-x:auto;overflow-y:hidden;scrollbar-width:none");
	});

	it("reads font-family lists, unicode ranges and font URLs", () => {
		assert.deepEqual(fontFamilies(`"Source Sans 3", 'KaTeX_Main', ui-sans-serif , sans-serif`), ["source sans 3", "katex_main", "ui-sans-serif", "sans-serif"]);
		assert.equal(rangeCovers("", [0x4e00]), true);
		assert.equal(rangeCovers("U+0000-00FF, U+0131", [0x41]), true);
		assert.equal(rangeCovers("U+0000-00FF, U+0131", [0x0131]), true);
		assert.equal(rangeCovers("U+0400-045F", [0x41, 0x2713]), false);
		assert.equal(rangeCovers("U+4??", [0x4ff]), true);
		assert.deepEqual(fontUrls(`url(/_next/static/media/a.woff2) format("woff2"), url("fonts/KaTeX_Main.woff") format("woff"), local(Arial)`), ["/_next/static/media/a.woff2", "fonts/KaTeX_Main.woff"]);
	});

	it("keeps a pseudo-element's text only when it is plain strings", () => {
		assert.equal(contentText(`"✓"`), "✓");
		assert.equal(contentText(`""`), "");
		assert.equal(contentText(`"a" "b"`), "ab");
		assert.equal(contentText(`"\\2713 "`), "✓");
		assert.equal(contentText("none"), null);
		assert.equal(contentText("counter(item)"), null);
		assert.equal(contentText(`"x" counter(item)`), null);
	});
});
