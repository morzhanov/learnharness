import { subscriptionRequestOrigin } from "./web-subscription-http.ts";

/**
 * The installation-status endpoint of an opt-in CLI provider.
 *
 * Same-origin browser intent, not user authentication. No CORS grants.
 * A public/shared server still requires its own access-control boundary.
 * Nothing is executed for a request without the intent header, from another
 * origin, or while the provider is switched off.
 */
export async function cliInstallationResponse(
	request: Request,
	cli: { name: string; header: string },
	inspect: () => Promise<unknown>,
	enabled: () => boolean,
): Promise<Response> {
	const origin = subscriptionRequestOrigin(request);
	const supplied = request.headers.get("origin");
	const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
	if (request.method !== "GET" || !origin
		|| request.headers.get(cli.header) !== "1"
		|| request.headers.get("sec-fetch-site") === "cross-site"
		|| (supplied !== null && supplied !== origin)) {
		return Response.json({ error: `${cli.name} checks require a same-origin LearnHarness request.` }, { status: 403, headers });
	}
	if (!enabled()) return Response.json({ error: `${cli.name} is disabled.` }, { status: 403, headers });
	return Response.json(await inspect(), { headers });
}
