# Codex CLI

LearnHarness can use an externally installed **Codex CLI** as a model provider, started through [agent-exec](https://github.com/couldmount/agent-exec). No API key and no subscription connection is involved: codex's own sign-in owns authentication, routing, model access and billing.

This provider exists in this fork only. It is not part of upstream LearnHarness.

## Set up

1. Install **agent-exec** and **Codex**, and sign in to Codex in a terminal, on **the machine running the LearnHarness server**, under its OS user.
2. Make both discoverable. agent-exec is looked up on the server's `PATH`, then in `~/.local/bin`, `~/.cargo/bin` and `/usr/local/bin`. agent-exec starts `codex` by name, so codex must be on that same `PATH`.
3. Enable **Settings → Providers → External CLI → Codex CLI**. The opt-in is **off by default**. Use **Check again** to refresh the installation status.
4. Select a Codex CLI model for a slot or a role.

agent-exec must be new enough to give codex MCP tools (the `--mcp-tool-timeout` flag, agent-exec `0a9116c` or later). An older one is reported as **update required** and refused when a model process starts. The status check runs only `agent-exec --help`; it proves neither sign-in, quota, nor that codex accepts the chosen model.

## Models

| Model | What runs |
| --- | --- |
| `default` | `codex exec` with no `--model`: whatever your codex configuration selects |
| any other id | that id, passed to `codex exec --model` unchanged |

The other ids are the models codex's own picker shows, read from the list codex caches in `~/.codex/models_cache.json` (or `$CODEX_HOME`). The file is read once, when the server starts: after codex learns of new models, restart LearnHarness to see them. Without a readable cache only `default` is offered. Codex decides which ids the signed-in account may use; an id it rejects fails the turn with codex's own message.

Pin an explicit id for a slot or role rather than `default` if you also use codex for other work: `default` follows your codex configuration, so changing the model there changes it here.

Limits of these models:

- **Text only.** They take no image input, so they cannot fill the Vision slot, and an image already in a conversation is replaced by a short note.
- **No thinking level.** agent-exec has no reasoning-effort flag for codex; the effort is the one in your codex configuration.
- **No token streaming.** `codex exec --json` reports each message whole, so a reply appears all at once.
- **Unpriced.** Menus say **CLI billing** and no dollar figure is shown. Token counts arrive once per codex turn, when it ends, and cover every request that turn made.

## What goes through the CLI

LearnHarness keeps control of its agent loop, tools, questions, saved history and jobs. Each model process is `agent-exec --provider codex`, in an empty temporary directory, with codex's sandbox set to **read-only** and its session files off.

Instructions and conversation travel in private files, never in argv. agent-exec has no system-prompt channel for codex, so LearnHarness's instructions open the task, behind a short preamble that tells codex they are its system prompt and that the LearnHarness tools are the only ones it may use.

Tools reach codex as an MCP server named `learnharness`: a small stdio proxy ([`scripts/cli-mcp-proxy.cjs`](../scripts/cli-mcp-proxy.cjs)) that forwards to a token-protected loopback endpoint the server opens for that one process. Nothing executes in the proxy. A call is queued, reported to the agent loop as the model's tool call, executed there, and answered when its result comes back.

Codex's own tools cannot be switched off, so they are **refused after the fact**: the moment codex starts a shell command, a file edit, a web search, a sub-agent, or a call to any other MCP server, the turn fails with a message naming it and the process is stopped. In a read-only sandbox such a command can still read files the server's user can read before that happens.

These are integration boundaries, **not an OS sandbox**. Two things are not isolated at all:

- Your codex configuration applies, including `~/.codex/config.toml`, `~/.codex/AGENTS.md`, and any MCP servers configured there. agent-exec has no flag to leave them out.
- The bridge token is passed to the proxy through codex's configuration overrides, so it is visible in the process list to the same OS user for the life of that one process.

## Questions, reuse and cancellation

The saved LearnHarness transcript is authoritative. A process exits after codex's final reply. While a tool call waits for its result — a learner answering a question, for instance — the process stays alive and is continued for the same session when the result arrives, if the history, tools, model and environment still match.

A waiting process is retired after **10 minutes** idle. The next request then starts a fresh process and replays the conversation as labelled text. Codex is given 30 minutes per tool call, so it does not give up first (its default is 300 seconds, after which it would fail the call and issue it again).

Abort stops agent-exec and everything it started; codex moves itself to a process group of its own, so the whole tree is found through `/proc` and killed. Outside Linux only agent-exec itself is signalled.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Model absent | Enable the opt-in; check that agent-exec is found under the server's OS user. |
| "agent-exec is too old…" | Update and reinstall agent-exec, then **Check again**. |
| "agent-exec exited with code …" | The rest of the message is the last line codex or agent-exec wrote to stderr: usually sign-in, quota, or an unknown model id. |
| "codex used its own … tool" | Codex reached for a tool outside LearnHarness. Retry; if a role does it repeatedly, give that role another model. |
| "codex could not complete the … tool call" | Codex refused or timed out a LearnHarness tool call. With "requires approval", agent-exec is too old. |

## Maintainer entry points

[`src/agent/codex-cli/`](../src/agent/codex-cli/) holds the launcher, event parser, model list and stream adaptation. What it shares with the [Antigravity provider](agy-cli.md) — the tool bridge, the parked-process lifecycle, the prompt preamble, process-tree kill — is in [`src/agent/cli-bridge/`](../src/agent/cli-bridge/), which in turn reuses the Claude adapter's live-process registry and replay format. The engine is registered in [`models.ts`](../src/agent/models.ts); settings status is exposed by [`server/codex-cli.ts`](../src/server/codex-cli.ts).

The `tests/codex-cli-*.test.ts` suites drive a stand-in for agent-exec that replays `codex exec --json` lines and calls tools through the real proxy and bridge. They cover the adapter's contract, not live account eligibility, billing, or lesson quality.
