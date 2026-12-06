"use client";

import { useSyncExternalStore } from "react";

/**
 * The phone layout (Noema fork, 2026-12-06): below Tailwind's `sm` (640px)
 * the window is a phone held upright, the only width this layout targets.
 * Tablets and every desktop window (the Electron floor is 640) keep the
 * desktop layout unchanged. CSS takes the same cut through `max-sm:` and
 * the phone block in app/globals.css; this hook is for behavior CSS cannot
 * express, such as the sidebar becoming a drawer.
 */
export const PHONE_QUERY = "(max-width: 639.98px)";

/** Whether the window is phone-width now. False without matchMedia (the
 *  server, test DOMs). */
export function isPhone(): boolean {
	return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(PHONE_QUERY).matches;
}

function subscribe(onChange: () => void): () => void {
	if (typeof window.matchMedia !== "function") return () => {};
	const query = window.matchMedia(PHONE_QUERY);
	query.addEventListener("change", onChange);
	return () => query.removeEventListener("change", onChange);
}

/** True on a phone-width window. False on the server and the first client
 *  render, so hydration matches; it settles right after. */
export function usePhone(): boolean {
	return useSyncExternalStore(subscribe, isPhone, () => false);
}
