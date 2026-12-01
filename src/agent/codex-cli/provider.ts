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

// Model ids are passed to `codex exec --model` unchanged, and codex decides
// which ones the signed-in account may use. Edit this list when they change.
export const CODEX_CLI_MODELS: readonly Model<Api>[] = [
	{ ...SHARED_MODEL_FIELDS, id: CODEX_DEFAULT_MODEL, name: "Codex default" },
	{ ...SHARED_MODEL_FIELDS, id: "gpt-6-sol", name: "gpt-6-sol" },
	{ ...SHARED_MODEL_FIELDS, id: "gpt-5.6-sol", name: "gpt-5.6-sol" },
	{ ...SHARED_MODEL_FIELDS, id: "gpt-5.6-terra", name: "gpt-5.6-terra" },
	{ ...SHARED_MODEL_FIELDS, id: "gpt-5.5", name: "gpt-5.5" },
	{ ...SHARED_MODEL_FIELDS, id: "gpt-5.2", name: "gpt-5.2" },
];

export function createCodexCliProvider(streamSimple: StreamFunction<Api, SimpleStreamOptions>): Provider {
	return createProvider({
		id: CODEX_CLI_PROVIDER,
		name: "Codex CLI",
		auth: { apiKey: { name: "Codex CLI", resolve: async () => ({ auth: {}, source: "codex CLI" }) } },
		models: CODEX_CLI_MODELS,
		api: { stream: streamSimple, streamSimple },
	});
}
