import { codexCliInstallationResponse } from "@/src/server";

/** Installation only; never reads auth status or makes a model request. */
export async function GET(request: Request) {
	return codexCliInstallationResponse(request);
}
