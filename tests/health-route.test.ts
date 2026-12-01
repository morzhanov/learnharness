/** The liveness route: answers anyone, says nothing, and is not behind the API gate. */
import assert from "node:assert/strict";
import test from "node:test";

import { GET } from "../app/health/route.ts";
import { config } from "../proxy.ts";

test("GET /health says the server is up and carries no data", async () => {
	const response = GET();
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.deepEqual(await response.json(), { status: "ok" });
});

test("/health is outside the API gate, so a check with no allowed host name can reach it", () => {
	const guarded = config.matcher.map((pattern) => new RegExp(`^${pattern}$`));
	assert.equal(guarded.some((pattern) => pattern.test("/health")), false);
	assert.equal(guarded.some((pattern) => pattern.test("/api/chats")), true, "the gate itself is still in place");
});
