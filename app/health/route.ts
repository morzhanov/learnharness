/** Liveness for a supervisor or an uptime check: the server is answering.
 * It carries no data and reads none. It sits outside /api on purpose, so the
 * host and origin checks there do not apply: a check that has no browser and
 * no allowed host name can still ask. */
export const dynamic = "force-dynamic";

export function GET() {
	return Response.json({ status: "ok" }, { headers: { "Cache-Control": "no-store" } });
}
