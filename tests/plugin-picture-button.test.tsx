/**
 * The plugin kit's picture button (Noema fork, 2026-12-06): the same button
 * the figure and demo cards show, keeping what the plugin's `picture` makes.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot } from "react-dom/client";
import { createPluginUiStore, PluginUiHost } from "../components/plugin-ui-host.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { installModalDom } from "./modal-dom.ts";
import type { PluginPictureButtonProps } from "../src/core/plugin-ui.ts";

async function withUi(run: (f: { target: HTMLElement; widget: AbortController; ui: ReturnType<ReturnType<typeof createPluginUiStore>["createUi"]> }) => Promise<void>) {
	const dom = parseHTML("<html><body><div id='root'></div><div id='target'></div></body></html>");
	const values = { window: dom.window, self: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element, Node: dom.window.Node, HTMLInputElement: dom.window.HTMLInputElement,
		HTMLTextAreaElement: dom.window.HTMLTextAreaElement, IS_REACT_ACT_ENVIRONMENT: true };
	const saved = new Map(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, values); const restore = installModalDom(dom);
	const scope = new AbortController(), widget = new AbortController(), store = createPluginUiStore();
	const ui = store.createUi({ signal: scope.signal });
	const root = createRoot(document.querySelector("#root")!), target = document.querySelector<HTMLElement>("#target")!;
	try {
		await act(async () => root.render(<InteractionLayersProvider><PluginUiHost store={store} /></InteractionLayersProvider>));
		await run({ target, widget, ui });
	} finally {
		await act(async () => { scope.abort(); root.unmount(); }); restore();
		for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
	}
}

it("mountPictureButton keeps what `picture` makes, through the Pictures route, and says where it went", () => withUi(async ({ target, widget, ui }) => {
	const posted: Array<{ url: string; type: string | null; size: number }> = [];
	const savedFetch = globalThis.fetch;
	globalThis.fetch = (async (url: string, init: RequestInit) => {
		posted.push({ url, type: new Headers(init.headers).get("content-type"), size: (init.body as Blob).size });
		return Response.json({ path: "~/Pictures/noema-unit-circle-2026-12-06_17-30-02.png", name: "noema-unit-circle-2026-12-06_17-30-02.png" });
	}) as typeof fetch;
	try {
		const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });
		await act(async () => { ui.mountPictureButton(target, { what: "Unit circle", picture: () => png }, { signal: widget.signal }); });
		const button = target.querySelector<HTMLButtonElement>("button[aria-label='Save as PNG to Pictures']");
		assert.ok(button, "the host's icon button");
		await act(async () => { button.click(); });
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
		assert.deepEqual(posted, [{ url: "/api/pictures?name=Unit%20circle", type: "image/png", size: 4 }]);
		assert.equal(target.querySelector("[role=status]")?.textContent, "Saved to Pictures");
		assert.equal(target.querySelector("button")?.getAttribute("title"), "Saved to ~/Pictures/noema-unit-circle-2026-12-06_17-30-02.png");
	} finally {
		globalThis.fetch = savedFetch;
	}
}));

it("mountPictureButton rejects props it cannot use", () => withUi(async ({ target, widget, ui }) => {
	const bad: unknown[] = [
		{ picture: () => new Blob() },
		{ what: "x" },
		{ what: "x", picture: () => new Blob(), label: " " },
		{ what: "x", picture: () => new Blob(), inverted: "yes" },
	];
	for (const props of bad) assert.throws(() => ui.mountPictureButton(target, props as PluginPictureButtonProps, { signal: widget.signal }), TypeError);
}));

it("mountMarkdown shows the picture buttons on diagrams and tables only with `pictures: true`, and checks it", () => withUi(async ({ target, widget, ui }) => {
	const text = "| A | B |\n| --- | --- |\n| 1 | 2 |";
	let handle: ReturnType<typeof ui.mountMarkdown> | undefined;
	await act(async () => { handle = ui.mountMarkdown(target, { text }, { signal: widget.signal }); });
	assert.equal(target.querySelector("button"), null, "display-only by default");
	await act(async () => { handle!.update({ text, pictures: true }); });
	assert.deepEqual([...target.querySelectorAll("button")].map((button) => button.getAttribute("aria-label")), ["Save table as PNG to Pictures"]);
	assert.throws(() => ui.mountMarkdown(target, { text, pictures: "yes" } as unknown as { text: string }, { signal: widget.signal }), TypeError);
}));
