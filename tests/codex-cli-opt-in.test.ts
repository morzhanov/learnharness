/**
 * Codex CLI opt-in: the settings section, what it makes available, and the
 * installation-status endpoint. No agent-exec or codex is ever executed.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test, { after, type TestContext } from "node:test";

const testData = mkdtempSync(join(tmpdir(), "lh-codex-opt-in-data-"));
process.env.LH_DATA_DIR = testData;
after(() => rmSync(testData, { recursive: true, force: true }));
const { SETTINGS_FILE } = await import("../config.ts");
const { PUT } = await import("../app/api/settings/[section]/route.ts");
const { sanitizeUserSettings, providerKeyMissing } = await import("../src/core/settings.ts");
const { parseCodexCliSettingsBody } = await import("../src/server/settings-body.ts");
const { codexCliAvailable, codexCliEnabled } = await import("../src/server/codex-cli-config.ts");
const { codexCliInstallationResponse } = await import("../src/server/codex-cli.ts");
const { modelCatalog, validateModelsSettings } = await import("../src/server/model-catalog.ts");
const { providerKeyPresent } = await import("../src/server/keys.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { createJobRunner } = await import("../src/agent/subagents/runner.ts");
const { CODEX_CLI_MODELS } = await import("../src/agent/codex-cli/provider.ts");

function setup(t: TestContext) {
	const previous = readSettings();
	const path = process.env.PATH;
	const dir = mkdtempSync(join(tmpdir(), "codex-opt-in-"));
	// Never executed: only installation discovery observes this marker.
	writeFileSync(join(dir, "agent-exec"), "", { mode: 0o755 });
	process.env.PATH = `${dir}${delimiter}${path ?? ""}`;
	t.after(() => {
		if (previous) writeSettings(previous); else rmSync(SETTINGS_FILE, { force: true });
		if (path === undefined) delete process.env.PATH; else process.env.PATH = path;
		rmSync(dir, { recursive: true, force: true });
	});
	writeSettings({ version: 1 });
}
async function save(body: unknown) {
	return PUT(new Request("http://test/api/settings/codexCli", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
		{ params: Promise.resolve({ section: "codexCli" }) });
}
function statusRequest(headers: Record<string, string> = {}) {
	return new Request("http://localhost:3000/api/codex-cli", { headers: { "x-learnharness-codex-cli": "1", ...headers } });
}
const STATUS = { agentExec: "ready" as const, codex: "found" as const };

test("opt-in parses strictly and malformed stored values never enable the CLI", () => {
	assert.deepEqual(parseCodexCliSettingsBody({}), { ok: true, settings: {} });
	assert.deepEqual(parseCodexCliSettingsBody({ enabled: true, ignored: true }), { ok: true, settings: { enabled: true } });
	assert.deepEqual(parseCodexCliSettingsBody({ enabled: false }), { ok: true, settings: { enabled: false } });
	for (const raw of [true, null, [], "on", { enabled: "true" }, { enabled: 1 }]) assert.equal(parseCodexCliSettingsBody(raw).ok, false);
	for (const raw of [null, [], true, "on", { enabled: "true" }, { enabled: 1 }]) {
		assert.notEqual(sanitizeUserSettings({ version: 1, codexCli: raw })?.codexCli?.enabled, true);
	}
	assert.equal(sanitizeUserSettings({ version: 1 })?.codexCli, undefined);
});

test("default off even with agent-exec installed; the section toggles availability and leaves the rest of the record alone", async (t) => {
	setup(t);
	const models = { cheap: { model: { provider: "codex-cli", id: "default" } } };
	writeSettings({ version: 1, models, claudeCode: { enabled: true }, futureSection: { keep: 1 } });
	assert.equal(codexCliEnabled(), false); assert.equal(codexCliAvailable(), false);
	assert.equal(providerKeyPresent("codex-cli"), false);
	assert(!modelCatalog().models.some((m) => m.provider === "codex-cli"));

	assert.equal((await save({ enabled: true })).status, 200);
	assert.equal(codexCliEnabled(), true); assert.equal(codexCliAvailable(), true);
	assert.equal(providerKeyPresent("codex-cli"), true);
	const listed = modelCatalog().models.filter((m) => m.provider === "codex-cli");
	assert.deepEqual(listed.map((m) => m.id).sort(), CODEX_CLI_MODELS.map((m) => m.id).sort());
	for (const model of listed) {
		assert.equal(model.cost, null, "CLI billing is never shown as a price");
		assert.equal(model.contextWindow, null); assert.equal(model.maxTokens, null);
		assert.deepEqual(model.input, ["text"]);
		assert.deepEqual(model.supportedLevels, ["off"]);
	}
	assert.equal(modelCatalog().providers.find((p) => p.id === "codex-cli")?.keyPresent, true);

	assert.equal((await save({ enabled: false })).status, 200);
	assert.equal(codexCliAvailable(), false);
	assert(!modelCatalog().models.some((m) => m.provider === "codex-cli"));
	assert.deepEqual(readSettings()?.models, models);
	assert.deepEqual(readSettings()?.claudeCode, { enabled: true });
	assert.deepEqual(readSettings()?.futureSection, { keep: 1 });
	assert.equal(validateModelsSettings(models, models).ok, true, "saved unavailable pins remain repairable, not silently removed");
	assert.equal((await save({ enabled: "true" })).status, 400); assert.equal(codexCliEnabled(), false);
});

test("a saved codex background job is refused before model execution while opt-in is off", async (t) => {
	setup(t);
	const chat = chatStore.createChat("Codex opt-in job fixture");
	t.after(() => { jobStore.deleteJobsForChat(chat.id); chatStore.deleteChat(chat.id); });
	const job = jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: "codex-off-job" });
	let calls = 0;
	const runner = createJobRunner({ chatStore, jobStore, deliver: async () => {},
		engineFor: () => ({ model: CODEX_CLI_MODELS[0]!, streamFn: () => { calls++; assert.fail("must not run a disabled CLI model"); } }),
		providerKeyMissing: (provider, tier) => providerKeyPresent(provider) ? null : providerKeyMissing(provider, [tier]),
	});
	await runner.runJob(job.id, { question: "Synthetic fixture only" });
	assert.equal(calls, 0);
	const refused = jobStore.getJob(job.id)!;
	assert.equal(refused.status, "error");
	assert.match(JSON.stringify(refused.result), /Codex CLI is unavailable\. Enable and set it up in Settings/);
});

for (const headers of [
	{ origin: "https://attacker.invalid" },
	{ "sec-fetch-site": "cross-site" },
	{ origin: "null" },
	{ "x-learnharness-codex-cli": "" },
] as Record<string, string>[]) test(`unsafe status request ${JSON.stringify(headers)} never invokes the probe`, async () => {
	let probes = 0;
	const response = await codexCliInstallationResponse(statusRequest(headers), async () => { probes++; return STATUS; }, () => true);
	assert.equal(response.status, 403); assert.equal(probes, 0);
	assert.equal(response.headers.get("access-control-allow-origin"), null);
});

test("disabled opt-in never starts a probe; an enabled same-origin request reports the installation", async () => {
	let probes = 0;
	const inspect = async () => { probes++; return STATUS; };
	assert.equal((await codexCliInstallationResponse(statusRequest(), inspect, () => false)).status, 403);
	assert.equal(probes, 0);
	const response = await codexCliInstallationResponse(statusRequest({ origin: "http://localhost:3000", "sec-fetch-site": "same-origin" }), inspect, () => true);
	assert.equal(response.status, 200); assert.equal(probes, 1);
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.deepEqual(await response.json(), STATUS);
});
