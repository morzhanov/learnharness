"use client";
import type { CodexCliStatus } from "@/src/core";
import { ExternalCliStatus } from "./external-cli-status";

export function codexCliStatusLabel(status: CodexCliStatus | null): string {
	switch (status?.agentExec) {
		case "not-found": return "agent-exec not found";
		case "update-required": return "agent-exec found · update required";
		case "ready": return status.codex === "found" ? "agent-exec and codex found" : "agent-exec found · codex not found on PATH";
		default: return "Installation could not be checked";
	}
}

function isStatus(value: unknown): value is CodexCliStatus {
	const status = value as CodexCliStatus | null;
	return status !== null && typeof status === "object"
		&& ["not-found", "update-required", "ready"].includes(status.agentExec)
		&& ["not-found", "found"].includes(status.codex);
}

export function CodexCliInstallationStatus() {
	return <ExternalCliStatus name="Codex CLI" section="codexCli" endpoint="/api/codex-cli" header="x-learnharness-codex-cli" testid="codex-cli-installation" isStatus={isStatus} label={codexCliStatusLabel}>
		<p className="text-xs leading-relaxed text-muted-foreground"><strong className="font-medium">Install agent-exec and Codex, sign in to Codex in your terminal, then select a Codex CLI model here.</strong> LearnHarness starts it through agent-exec when needed—no background process required.</p>
		<p className="text-xs leading-relaxed text-muted-foreground">Checks installation only—not authentication, model access, or quota. Codex controls billing. Text only: these models take no image input, so they cannot fill the Vision slot.</p>
	</ExternalCliStatus>;
}
