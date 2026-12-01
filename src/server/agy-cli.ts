import { inspectAgyCliInstallation } from "../agent/agy-cli/installation.ts";
import { refreshAgyModels } from "../agent/agy-cli/provider.ts";
import { agyCliEnabled } from "./agy-cli-config.ts";
import { cliInstallationResponse } from "./cli-status.ts";
import { initAuthEnv } from "./keys.ts";

/** The Settings status seam: initialize provenance before any child env is
 * copied. It also waits for agy's model list, so the catalog the page reads
 * next already has it. */
export async function agyCliInstallationStatus() {
	initAuthEnv();
	const [status] = await Promise.all([inspectAgyCliInstallation(), refreshAgyModels()]);
	return status;
}

export function agyCliInstallationResponse(request: Request, inspect = agyCliInstallationStatus, enabled = agyCliEnabled): Promise<Response> {
	return cliInstallationResponse(request, { name: "Antigravity CLI", header: "x-learnharness-agy-cli" }, inspect, enabled);
}
