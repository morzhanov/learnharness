/**
 * The phone layout (Noema fork, 2026-12-06): below 640px the sidebar is a
 * drawer over the page that never touches the desktop preference, and the
 * wheel-zoomed maps take a two-finger pinch.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { SidebarProvider, useSidebar } from "../components/sidebar.tsx";
import { PinchTracker } from "../components/pinch.ts";
import { PHONE_QUERY } from "../components/use-phone.ts";

const dom = parseHTML("<html><body></body></html>");
const stored = new Map<string, string>();
Object.assign(globalThis, {
	window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
	localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) },
});

let phone = false;
const queries: string[] = [];
(dom.window as unknown as { matchMedia: (query: string) => unknown }).matchMedia = (query: string) => {
	queries.push(query);
	return { matches: phone, addEventListener() {}, removeEventListener() {} };
};

let root: Root | undefined, host: HTMLElement | undefined;
let sidebar: ReturnType<typeof useSidebar> | undefined;
function Probe() {
	sidebar = useSidebar();
	return <span data-open={String(sidebar.open)} />;
}
async function mount() {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(<SidebarProvider><Probe /></SidebarProvider>));
}
afterEach(async () => {
	await act(async () => root?.unmount());
	host?.remove();
	root = undefined;
	sidebar = undefined;
	stored.clear();
	queries.length = 0;
});

describe("the sidebar on a phone", () => {
	it("starts closed whatever the desktop preference, and opening it is not remembered", async () => {
		phone = true;
		stored.set("lh:sidebar-open", "1");
		await mount();
		assert.ok(queries.includes(PHONE_QUERY));
		assert.equal(sidebar!.phone, true);
		assert.equal(sidebar!.open, false, "the drawer starts closed");
		await act(async () => sidebar!.toggle());
		assert.equal(sidebar!.open, true);
		assert.equal(stored.get("lh:sidebar-open"), "1", "the desktop preference is untouched");
		await act(async () => sidebar!.closeDrawer());
		assert.equal(sidebar!.open, false);
		assert.equal(stored.get("lh:sidebar-open"), "1");
	});

	it("a wider window keeps the remembered inline sidebar", async () => {
		phone = false;
		stored.set("lh:sidebar-open", "1");
		await mount();
		assert.equal(sidebar!.phone, false);
		assert.equal(sidebar!.open, true);
		await act(async () => sidebar!.toggle());
		assert.equal(sidebar!.open, false);
		assert.equal(stored.get("lh:sidebar-open"), "0", "the desktop toggle is remembered as before");
	});
});

describe("PinchTracker", () => {
	const touch = (pointerId: number, clientX: number, clientY = 0) => ({ pointerId, pointerType: "touch", clientX, clientY });

	it("one finger is not a pinch, and a mouse never is", () => {
		const pinch = new PinchTracker();
		assert.equal(pinch.down({ ...touch(1, 0), pointerType: "mouse" }), false);
		assert.equal(pinch.down(touch(2, 0)), false);
		assert.equal(pinch.move(touch(2, 50)), null);
		assert.equal(pinch.active, false);
	});

	it("two fingers report the change in their distance at their midpoint", () => {
		const pinch = new PinchTracker();
		pinch.down(touch(1, 100));
		assert.equal(pinch.down(touch(2, 200)), true, "the second finger starts the pinch");
		const spread = pinch.move(touch(2, 300));
		assert.deepEqual(spread, { factor: 2, x: 200, y: 0 });
		const pinchIn = pinch.move(touch(1, 200));
		assert.deepEqual(pinchIn, { factor: 0.5, x: 250, y: 0 });
		pinch.up({ pointerId: 2 });
		assert.equal(pinch.active, false);
		assert.equal(pinch.move(touch(1, 180)), null, "the finger left behind does not zoom");
	});
});
