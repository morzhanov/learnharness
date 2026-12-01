import { createProvider, type Api, type Model, type Provider, type SimpleStreamOptions, type StreamFunction } from "@earendil-works/pi-ai";

import { AGY_CLI_API, AGY_CLI_PROVIDER, AGY_DEFAULT_MODEL } from "./constants.ts";
import { getAgyBinary, runAgyCommand, type RunAgyCommand } from "./installation.ts";

const SHARED_MODEL_FIELDS = {
	api: AGY_CLI_API,
	provider: AGY_CLI_PROVIDER,
	baseUrl: "",
	input: ["text", "image"],
	// Pi-required placeholders, not prices: agy's own sign-in determines
	// charges. Server pricing and the client catalog report unpriced.
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	// agy's model ids carry their thinking level (`…-high`, `…-low`), so the
	// level is chosen by choosing the model. Offer no separate one.
	reasoning: false,
	// Placeholders as well: the catalog reports both as unknown.
	contextWindow: 1_000_000,
	maxTokens: 64_000,
} satisfies Omit<Model<Api>, "id" | "name">;

export type AgyModelEntry = { id: string; name: string };

/** An id is sent to agy as one `modelId`. */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function accept(entries: AgyModelEntry[], id: unknown, name: unknown): void {
	if (typeof id !== "string" || !MODEL_ID.test(id) || id === AGY_DEFAULT_MODEL || entries.some((entry) => entry.id === id)) return;
	entries.push({ id, name: typeof name === "string" && name.trim() ? name.trim() : id });
}

/** `agy models`: one `id<TAB>name` per line. */
export function parseAgyModels(stdout: string): AgyModelEntry[] {
	const entries: AgyModelEntry[] = [];
	for (const line of stdout.split("\n")) {
		const [id, name] = line.split("\t");
		accept(entries, id?.trim(), name);
	}
	return entries;
}

/** The `models.availableModels` every new ACP session reports. */
export function parseAcpModels(session: unknown): AgyModelEntry[] {
	const available = (session as { models?: { availableModels?: unknown } } | null)?.models?.availableModels;
	const entries: AgyModelEntry[] = [];
	if (!Array.isArray(available)) return entries;
	for (const model of available as ({ modelId?: unknown; name?: unknown } | null)[]) accept(entries, model?.modelId, model?.name);
	return entries;
}

// Route handlers can have separate module instances in Next.js; the list is
// one fact about the installed agy and must be the same in all of them.
type Known = { entries: AgyModelEntry[]; loading?: Promise<void> };
const KNOWN_KEY = Symbol.for("lh.agy-cli.models");
const knownGlobal = globalThis as typeof globalThis & { [KNOWN_KEY]?: Known };
function known(): Known {
	return knownGlobal[KNOWN_KEY] ??= { entries: [] };
}

/** An empty list is a failed lookup, not news that agy has no models. */
export function setAgyModels(entries: AgyModelEntry[]): void {
	if (entries.length > 0) known().entries = entries;
}

/**
 * `default` — no model is set, so agy uses its own configured one — followed
 * by the models agy lists. agy has no cache to read them from, so until one
 * lookup has succeeded only `default` is offered.
 */
export function agyCliModels(): Model<Api>[] {
	return [{ id: AGY_DEFAULT_MODEL, name: "agy default" }, ...known().entries].map((entry) => ({ ...SHARED_MODEL_FIELDS, ...entry }));
}

/** Ask the installed agy for its models, once per server process. Every new
 *  session refreshes the list again for free. Failure leaves it as it was. */
export function refreshAgyModels(findBinary: () => string | null = getAgyBinary, run: RunAgyCommand = runAgyCommand): Promise<void> {
	const state = known();
	return state.loading ??= (async () => {
		const binary = findBinary();
		if (!binary) return;
		try { setAgyModels(parseAgyModels(await run(binary, ["models"]))); } catch { /* signed out, offline: `default` still works */ }
	})();
}

/** Test seam: forget what was learned. */
export function resetAgyModels(): void {
	delete knownGlobal[KNOWN_KEY];
}

export function createAgyCliProvider(streamSimple: StreamFunction<Api, SimpleStreamOptions>): Provider {
	const provider = createProvider({
		id: AGY_CLI_PROVIDER,
		name: "Antigravity CLI",
		auth: { apiKey: { name: "Antigravity CLI", resolve: async () => ({ auth: {}, source: "agy CLI" }) } },
		models: agyCliModels(),
		api: { stream: streamSimple, streamSimple },
	});
	// The list is learned after the provider is created, and changes when agy does.
	return { ...provider, getModels: () => agyCliModels(), getAllModels: () => agyCliModels() };
}
