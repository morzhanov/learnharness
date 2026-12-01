import { AGY_CLI_PROVIDER } from "./agy-cli.ts";
import { CLAUDE_CODE_PROVIDER } from "./claude-code.ts";
import { CODEX_CLI_PROVIDER } from "./codex-cli.ts";

/** Providers that run through a CLI the user installed and signed in to. That
 *  CLI owns authentication, routing and billing, so LearnHarness prices none of
 *  them and never treats their usage as free. */
export function isCliProvider(provider: string): boolean {
	return provider === CLAUDE_CODE_PROVIDER || provider === CODEX_CLI_PROVIDER || provider === AGY_CLI_PROVIDER;
}

/** What the user calls each of those CLIs. */
export function cliProviderName(provider: string): string {
	switch (provider) {
		case CLAUDE_CODE_PROVIDER: return "Claude Code";
		case CODEX_CLI_PROVIDER: return "Codex";
		case AGY_CLI_PROVIDER: return "Antigravity";
		default: return provider;
	}
}
