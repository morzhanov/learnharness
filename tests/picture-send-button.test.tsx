/**
 * The send button (Noema fork, 2026-12-06): shown only when the engine names a
 * device, it queues the picture for it and says so.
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
		return Response.json({ queued: true, to: "iPad", name: "noema-figure-2026-12-06_17-30-02.png", waiting: 2 });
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
		assert.equal(document.querySelector("[role=status]")?.textContent, "Ready for iPad");
		assert.equal(button.getAttribute("title"), "noema-figure-2026-12-06_17-30-02.png waits for the iPad (2 waiting): it arrives in Photos when Notability opens or from the Control Center button.");
	} finally {
		await act(async () => root.unmount());
		globalThis.fetch = savedFetch;
	}
});

it("with the iPad notified, the button says it is on its way", async () => {
	const { sendPicture } = await import("../components/artifacts/save-picture.tsx");
	const savedFetch = globalThis.fetch;
	globalThis.fetch = (async () => Response.json({ queued: true, to: "iPad", name: "noema-figure.png", waiting: 1, notified: true })) as unknown as typeof fetch;
	try {
		assert.deepEqual(await sendPicture(new Blob([new Uint8Array([1])], { type: "image/png" }), "figure"), { name: "noema-figure.png", to: "iPad", waiting: 1, notified: true });
		globalThis.fetch = (async () => Response.json({ queued: true, to: "iPad", name: "noema-figure.png", waiting: 1, notified: false, error: "the notification service answered 429" })) as unknown as typeof fetch;
		assert.deepEqual(await sendPicture(new Blob([new Uint8Array([1])], { type: "image/png" }), "figure"), { name: "noema-figure.png", to: "iPad", waiting: 1, notified: false, error: "the notification service answered 429" });
	} finally {
		globalThis.fetch = savedFetch;
	}
});
