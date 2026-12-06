/**
 * The send button (Noema fork, 2026-12-06): shown only when the engine names a
 * device, it sends the picture there and says so.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot } from "react-dom/client";
import { SendPictureButton } from "../components/artifacts/save-picture.tsx";

it("the send button appears for the engine's device and sends the picture there", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true });
	const calls: Array<{ url: string; method: string; type: string | null }> = [];
	const savedFetch = globalThis.fetch;
	globalThis.fetch = (async (url: string, init?: RequestInit) => {
		calls.push({ url, method: init?.method ?? "GET", type: init?.headers ? new Headers(init.headers).get("content-type") : null });
		if (!init?.method) return Response.json({ target: { name: "ipad-pro-11-gen-3", label: "iPad" } });
		return Response.json({ sent: true, to: "iPad", device: "ipad-pro-11-gen-3", name: "noema-figure-2026-12-06_17-30-02.png" });
	}) as typeof fetch;
	const root = createRoot(document.querySelector("#root")!);
	try {
		const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });
		await act(async () => root.render(<SendPictureButton what="figure" picture={() => png} testId="send" />));
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
		const button = document.querySelector<HTMLButtonElement>("[data-testid=send]");
		assert.ok(button, "shown once the engine names a device");
		assert.equal(button.getAttribute("aria-label"), "Send to iPad");
		await act(async () => { button.click(); });
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
		assert.deepEqual(calls, [
			{ url: "/api/pictures/send", method: "GET", type: null },
			{ url: "/api/pictures/send?name=figure", method: "POST", type: "image/png" },
		]);
		assert.equal(document.querySelector("[role=status]")?.textContent, "Sent to iPad");
		assert.equal(button.getAttribute("title"), "Sent noema-figure-2026-12-06_17-30-02.png to ipad-pro-11-gen-3: tap Tailscale's notification there");
	} finally {
		await act(async () => root.unmount());
		globalThis.fetch = savedFetch;
	}
});
