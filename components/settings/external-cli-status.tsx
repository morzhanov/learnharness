"use client";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { UserSettings } from "@/src/core";
import { notifySettingsSaved, useSettingsSaved, type SettingsSection } from "@/components/settings-signal";
import { Button } from "@/components/ui/button";
import { Toggle } from "./controls";

type CliSection = Extract<SettingsSection, "codexCli" | "agyCli">;

/**
 * The opt-in row of a CLI provider this fork adds: a toggle stored in its own
 * settings section, and — once on — the installation status its endpoint
 * reports. The status type and its wording belong to the caller.
 */
export function ExternalCliStatus<Status>({ name, section, endpoint, header, testid, isStatus, label, children }: {
	name: string;
	section: CliSection;
	endpoint: string;
	header: string;
	testid: string;
	isStatus: (value: unknown) => value is Status;
	label: (status: Status | null) => string;
	children: ReactNode;
}) {
	const [enabled, setEnabled] = useState(false);
	const [loaded, setLoaded] = useState(false);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [status, setStatus] = useState<Status | null>(null);
	const [busy, setBusy] = useState(false);
	const request = useRef<AbortController | null>(null);
	const settingsRead = useRef<AbortController | null>(null);
	const settingsWrite = useRef<AbortController | null>(null);

	const read = useCallback(async () => {
		settingsRead.current?.abort();
		const controller = new AbortController();
		settingsRead.current = controller;
		setLoaded(false);
		try {
			const response = await fetch("/api/settings", { cache: "no-store", signal: controller.signal });
			if (!response.ok) throw new Error("settings unavailable");
			const body = await response.json() as { settings: UserSettings | null };
			if (!controller.signal.aborted) {
				setEnabled(body.settings?.[section]?.enabled === true);
				setLoaded(true);
				setError(null);
			}
		} catch {
			if (!controller.signal.aborted) setError(`Could not load ${name} settings.`);
		}
	}, [name, section]);
	useEffect(() => {
		void read();
		return () => { settingsRead.current?.abort(); settingsWrite.current?.abort(); };
	}, [read]);
	useSettingsSaved((saved) => { if (saved === section) void read(); });

	const save = async (next: boolean) => {
		const controller = new AbortController();
		settingsWrite.current = controller;
		settingsRead.current?.abort();
		setSaving(true);
		setError(null);
		try {
			const response = await fetch(`/api/settings/${section}`, { method: "PUT", headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ enabled: next }), signal: controller.signal });
			if (!response.ok) throw new Error("settings write failed");
			const body = await response.json() as { settings: UserSettings };
			const saved = body.settings?.[section]?.enabled;
			if (typeof saved !== "boolean") throw new Error("invalid settings response");
			if (!controller.signal.aborted) {
				setEnabled(saved);
				notifySettingsSaved(section);
			}
		} catch {
			if (!controller.signal.aborted) setError(`Could not save ${name} settings.`);
		} finally {
			if (!controller.signal.aborted) setSaving(false);
		}
	};

	const refresh = useCallback(async () => {
		if (!enabled) return;
		request.current?.abort();
		const controller = new AbortController();
		request.current = controller;
		setBusy(true);
		try {
			const response = await fetch(endpoint, { cache: "no-store", signal: controller.signal, headers: { [header]: "1" } });
			if (!response.ok) throw new Error("status unavailable");
			const value: unknown = await response.json();
			if (!isStatus(value)) throw new Error("invalid status");
			if (!controller.signal.aborted) {
				setStatus(value);
				// A CLI's model list can arrive with its status; let the pickers read it.
				notifySettingsSaved("cliModels");
			}
		} catch {
			if (!controller.signal.aborted) setStatus(null);
		} finally {
			if (!controller.signal.aborted) setBusy(false);
		}
	}, [enabled, endpoint, header, isStatus]);
	useEffect(() => {
		if (enabled) void refresh();
		else { request.current?.abort(); setStatus(null); setBusy(false); }
		return () => request.current?.abort();
	}, [enabled, refresh]);

	return <div className="space-y-2" data-testid={testid}>
		<div className="flex items-center gap-3">
			<span className="font-prose text-(length:--lh-prose-size) text-foreground">{name}</span>
			<Toggle label={name} checked={enabled} disabled={!loaded || saving} onChange={(next) => void save(next)} />
		</div>
		{error && <p role="alert" className="text-xs text-error">{error}</p>}
		{enabled && <>
			<div className="flex flex-wrap items-center gap-3">
				<span role="status" className="text-xs text-muted-foreground">{busy ? "Checking…" : label(status)}</span>
				<Button type="button" size="xs" variant="outline" className="cursor-pointer disabled:cursor-not-allowed" disabled={busy} onClick={() => void refresh()} data-testid={`${testid}-check-again`}>Check again</Button>
			</div>
			{children}
			<p className="text-xs leading-relaxed text-muted-foreground">Verify AI claims independently—they may be inaccurate, incomplete, misleading, or outdated.</p>
		</>}
	</div>;
}
