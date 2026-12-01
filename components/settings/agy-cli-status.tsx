"use client";
import type { AgyCliStatus } from "@/src/core";
import { ExternalCliStatus } from "./external-cli-status";

export function agyCliStatusLabel(status: AgyCliStatus | null): string {
	switch (status?.state) {
		case "not-found": return "agy not found";
		case "found": return status.version ? `Version ${status.version} found` : "agy found · version could not be read";
		default: return "Installation could not be checked";
	}
}

function isStatus(value: unknown): value is AgyCliStatus {
	const status = value as AgyCliStatus | null;
	return status !== null && typeof status === "object"
		&& ["not-found", "found"].includes(status.state)
		&& (status.version === null || (typeof status.version === "string" && /^\d+\.\d+\.\d+$/.test(status.version)));
}

export function AgyCliInstallationStatus() {
	return <ExternalCliStatus name="Antigravity CLI" section="agyCli" endpoint="/api/agy-cli" header="x-learnharness-agy-cli" testid="agy-cli-installation" isStatus={isStatus} label={agyCliStatusLabel}>
		<p className="text-xs leading-relaxed text-muted-foreground"><strong className="font-medium">Install Antigravity&apos;s agy and sign in to it in your terminal, then select an Antigravity CLI model here.</strong> LearnHarness starts it when needed—no background process required.</p>
		<p className="text-xs leading-relaxed text-muted-foreground">Checks installation only—not authentication, model access, or quota. Antigravity controls billing. agy gives up on a tool call after three minutes, so a question left unanswered longer than that restarts it with the conversation replayed.</p>
	</ExternalCliStatus>;
}
