import { inspectCodexCliInstallation } from "../agent/codex-cli/installation.ts";
import { cliInstallationResponse } from "./cli-status.ts";
import { codexCliEnabled } from "./codex-cli-config.ts";
import { initAuthEnv } from "./keys.ts";

/** The Settings status seam: initialize provenance before any child env is copied. */
export async function codexCliInstallationStatus() {
	initAuthEnv();
	return inspectCodexCliInstallation();
}

export function codexCliInstallationResponse(request: Request, inspect = codexCliInstallationStatus, enabled = codexCliEnabled): Promise<Response> {
	return cliInstallationResponse(request, { name: "Codex CLI", header: "x-learnharness-codex-cli" }, inspect, enabled);
}
