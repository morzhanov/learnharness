import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { createProvider, type Api, type Model, type Provider, type SimpleStreamOptions, type StreamFunction } from "@earendil-works/pi-ai";

import { CODEX_CLI_API, CODEX_CLI_PROVIDER, CODEX_DEFAULT_MODEL } from "./constants.ts";

const SHARED_MODEL_FIELDS = {
	api: CODEX_CLI_API,
	provider: CODEX_CLI_PROVIDER,
	baseUrl: "",
	// Text only: codex takes an image as a file it opens with its own tools,
	// and this provider allows it none of those.
	input: ["text"],
	// Pi-required placeholders, not prices: codex's own sign-in determines
	// charges. Server pricing and the client catalog report unpriced.
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	// agent-exec has no reasoning-effort flag for codex, so the effort is
	// whatever the user's codex configuration says. Offer no level to pick.
	reasoning: false,
	// Placeholders as well: the catalog reports both as unknown.
	contextWindow: 200_000,
	maxTokens: 32_000,
} satisfies Omit<Model<Api>, "id" | "name">;

export type CodexModelEntry = { id: string; name: string };

/** An id is passed to `codex exec --model` as one argument. */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * The models codex's own picker offers, from the list codex caches after
 * asking its service (`models_cache.json`: `{ models: [{ slug, display_name,
 * visibility }] }`). Entries codex hides from its picker are left out here too.
 * Anything unexpected yields no models rather than an error: the file is
 * codex's private cache, and its shape is not a contract.
 */
export function parseCodexModelsCache(raw: unknown): CodexModelEntry[] {
	const models = (raw as { models?: unknown } | null)?.models;
	if (!Array.isArray(models)) return [];
	const entries: CodexModelEntry[] = [];
	for (const model of models as Record<string, unknown>[]) {
		if (model === null || typeof model !== "object" || model.visibility !== "list") continue;
		const id = model.slug;
		if (typeof id !== "string" || !MODEL_ID.test(id) || id === CODEX_DEFAULT_MODEL || entries.some((entry) => entry.id === id)) continue;
		entries.push({ id, name: typeof model.display_name === "string" && model.display_name.trim() ? model.display_name.trim() : id });
	}
	return entries;
}

function readCodexModelsCache(): CodexModelEntry[] {
	try {
		const home = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
		return parseCodexModelsCache(JSON.parse(fs.readFileSync(path.join(home, "models_cache.json"), "utf8")));
	} catch {
		return [];
	}
}

let cached: readonly Model<Api>[] | undefined;

/**
 * `default` — no `--model`, so codex uses its own configured model — followed
 * by the models codex lists. Read once per server process: codex refreshes its
 * cache on its own schedule, and a restart picks up what it found. Without a
 * readable cache only `default` is offered, since any other id would be a guess.
 */
export function codexCliModels(read: () => CodexModelEntry[] = readCodexModelsCache): readonly Model<Api>[] {
	if (read === readCodexModelsCache && cached) return cached;
	const models = [{ id: CODEX_DEFAULT_MODEL, name: "Codex default" }, ...read()].map((entry) => ({ ...SHARED_MODEL_FIELDS, ...entry }));
	if (read === readCodexModelsCache) cached = models;
	return models;
}

export function createCodexCliProvider(streamSimple: StreamFunction<Api, SimpleStreamOptions>): Provider {
	return createProvider({
		id: CODEX_CLI_PROVIDER,
		name: "Codex CLI",
		auth: { apiKey: { name: "Codex CLI", resolve: async () => ({ auth: {}, source: "codex CLI" }) } },
		models: [...codexCliModels()],
		api: { stream: streamSimple, streamSimple },
	});
}
