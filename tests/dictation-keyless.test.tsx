/** Without a Deepgram key there is no dictation, so the composer shows no
 *  dictation button; with one, or before the keys are known, it does. */
import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { DictationBar, dictationKeyPresent, type Dictation } from "../components/dictation.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";

test("dictationKeyPresent: only a present Deepgram key counts", () => {
	assert.equal(dictationKeyPresent([{ id: "DEEPGRAM_API_KEY", present: true }]), true);
	assert.equal(dictationKeyPresent([{ id: "DEEPGRAM_API_KEY", present: false }, { id: "OPENROUTER_API_KEY", present: true }]), false);
	assert.equal(dictationKeyPresent([]), false);
});

test("the dictation button is gone once the keys say there is no Deepgram key, and back when one is saved", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	let present = false;
	let reads = 0;
	const globals: Record<string, unknown> = {
		React, window: dom.window, document: dom.document, Node: dom.window.Node, HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent,
		IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} disconnect() {} }, navigator: { userAgent: "", platform: "" },
		fetch: async (url: string) => {
			assert.equal(url, "/api/keys");
			reads++;
			return Response.json({ keys: [{ id: "DEEPGRAM_API_KEY", present }] });
		},
	};
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries(globals)) { previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, writable: true, value }); }
	try {
		const dictation = { phase: "idle", error: null, levelRef: { current: 0 }, toggle() {}, active: false, clearError() {}, blocked: false } as unknown as Dictation;
		const { createRoot } = await import("react-dom/client");
		const root = createRoot(dom.document.getElementById("root")!);
		const toggle = () => dom.document.querySelector("[data-testid='dictation-toggle']");
		await act(async () => { root.render(<><DictationBar dictation={dictation} /><DictationBar dictation={dictation} /></>); });
		assert.equal(toggle(), null, "no key: no button");
		assert.equal(reads, 1, "one read serves every composer");
		present = true;
		await act(async () => { notifySettingsSaved("keys"); });
		assert.ok(toggle(), "a saved key brings it back");
		await act(async () => { root.unmount(); });
	} finally {
		for (const [key, descriptor] of previous) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key];
	}
});
