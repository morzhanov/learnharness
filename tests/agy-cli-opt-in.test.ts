/**
 * Antigravity CLI opt-in: the settings section, what it makes available, and
 * the installation-status endpoint. agy itself is never executed.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test, { after, type TestContext } from "node:test";

const testData = mkdtempSync(join(tmpdir(), "lh-agy-opt-in-data-"));
process.env.LH_DATA_DIR = testData;
after(() => rmSync(testData, { recursive: true, force: true }));
const { SETTINGS_FILE } = await import("../config.ts");
const { PUT } = await import("../app/api/settings/[section]/route.ts");
const { sanitizeUserSettings, providerKeyMissing } = await import("../src/core/settings.ts");
const { parseAgyCliSettingsBody } = await import("../src/server/settings-body.ts");
const { agyCliEnabled } = await import("../src/server/agy-cli-config.ts");
const { agyCliInstallationResponse } = await import("../src/server/agy-cli.ts");
const { modelCatalog } = await import("../src/server/model-catalog.ts");
const { providerKeyPresent } = await import("../src/server/keys.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { refreshAgyModels, resetAgyModels } = await import("../src/agent/agy-cli/provider.ts");

function setup(t: TestContext) {
	const previous = readSettings();
	const path = process.env.PATH;
	const dir = mkdtempSync(join(tmpdir(), "agy-opt-in-"));
	// An inert marker: installation discovery sees it, and running it prints nothing.
	writeFileSync(join(dir, "agy"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	process.env.PATH = `${dir}${delimiter}${path ?? ""}`;
	resetAgyModels();
	t.after(() => {
		if (previous) writeSettings(previous); else rmSync(SETTINGS_FILE, { force: true });
		if (path === undefined) delete process.env.PATH; else process.env.PATH = path;
		rmSync(dir, { recursive: true, force: true });
		resetAgyModels();
	});
	writeSettings({ version: 1 });
}
async function save(body: unknown) {
	return PUT(new Request("http://test/api/settings/agyCli", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
		{ params: Promise.resolve({ section: "agyCli" }) });
}
function statusRequest(headers: Record<string, string> = {}) {
	return new Request("http://localhost:3000/api/agy-cli", { headers: { "x-learnharness-agy-cli": "1", ...headers } });
}
const STATUS = { state: "found" as const, version: "1.5.21" };

test("opt-in parses strictly and malformed stored values never enable the CLI", () => {
	assert.deepEqual(parseAgyCliSettingsBody({}), { ok: true, settings: {} });
	assert.deepEqual(parseAgyCliSettingsBody({ enabled: true, ignored: true }), { ok: true, settings: { enabled: true } });
	for (const raw of [true, null, [], "on", { enabled: "true" }, { enabled: 1 }]) assert.equal(parseAgyCliSettingsBody(raw).ok, false);
	for (const raw of [null, [], true, "on", { enabled: "true" }, { enabled: 1 }]) {
		assert.notEqual(sanitizeUserSettings({ version: 1, agyCli: raw })?.agyCli?.enabled, true);
	}
	assert.equal(sanitizeUserSettings({ version: 1 })?.agyCli, undefined);
});

test("default off even with agy installed; the section toggles availability and leaves the rest of the record alone", async (t) => {
	setup(t);
	writeSettings({ version: 1, codexCli: { enabled: true }, futureSection: { keep: 1 } });
	assert.equal(agyCliEnabled(), false);
	assert.equal(providerKeyPresent("agy-cli"), false);
	assert(!modelCatalog().models.some((m) => m.provider === "agy-cli"));
	assert.match(providerKeyMissing("agy-cli", ["cheap"]).error, /Antigravity CLI is unavailable\. Enable and set it up in Settings/);

	assert.equal((await save({ enabled: true })).status, 200);
	assert.equal(agyCliEnabled(), true);
	assert.equal(providerKeyPresent("agy-cli"), true);
	const listed = modelCatalog().models.filter((m) => m.provider === "agy-cli");
	assert.deepEqual(listed.map((m) => m.id), ["default"], "the marker lists no models, so only the default is offered");
	assert.equal(listed[0]?.cost, null, "CLI billing is never shown as a price");
	assert.equal(listed[0]?.contextWindow, null);
	assert.deepEqual(listed[0]?.input, ["text", "image"]);
	assert.equal(modelCatalog().providers.find((p) => p.id === "agy-cli")?.keyPresent, true);
	await refreshAgyModels(); // Let the background lookup the catalog started finish.

	assert.equal((await save({ enabled: false })).status, 200);
	assert(!modelCatalog().models.some((m) => m.provider === "agy-cli"));
	assert.deepEqual(readSettings()?.codexCli, { enabled: true });
	assert.deepEqual(readSettings()?.futureSection, { keep: 1 });
	assert.equal((await save({ enabled: "true" })).status, 400);
});

for (const headers of [
	{ origin: "https://attacker.invalid" },
	{ "sec-fetch-site": "cross-site" },
	{ "x-learnharness-agy-cli": "" },
] as Record<string, string>[]) test(`unsafe status request ${JSON.stringify(headers)} never invokes the probe`, async () => {
	let probes = 0;
	const response = await agyCliInstallationResponse(statusRequest(headers), async () => { probes++; return STATUS; }, () => true);
	assert.equal(response.status, 403); assert.equal(probes, 0);
});

test("disabled opt-in never starts a probe; an enabled same-origin request reports the installation", async () => {
	let probes = 0;
	const inspect = async () => { probes++; return STATUS; };
	assert.equal((await agyCliInstallationResponse(statusRequest(), inspect, () => false)).status, 403);
	assert.equal(probes, 0);
	const response = await agyCliInstallationResponse(statusRequest({ origin: "http://localhost:3000", "sec-fetch-site": "same-origin" }), inspect, () => true);
	assert.equal(response.status, 200); assert.equal(probes, 1);
	assert.deepEqual(await response.json(), STATUS);
});
