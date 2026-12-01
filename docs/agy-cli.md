# Antigravity CLI (agy)

LearnHarness can use an externally installed **agy**, Antigravity's CLI, as a model provider. LearnHarness starts it directly, in its Agent Client Protocol mode (`agy acp`). No API key and no subscription connection is involved: agy's own sign-in owns authentication, routing, model access and billing.

This provider exists in this fork only. It is not part of upstream LearnHarness.

## Set up

1. Install agy and sign in to it in a terminal, on **the machine running the LearnHarness server**, under its OS user.
2. Make it discoverable: agy is looked up on the server's `PATH`, then in `~/.local/bin` and `/usr/local/bin`.
3. Enable **Settings → Providers → External CLI → Antigravity CLI**. The opt-in is **off by default**. Use **Check again** to refresh the installation status.
4. Select an Antigravity CLI model for a slot or a role.

The status check runs `agy --version` and `agy models`. It proves neither sign-in nor quota. Developed against agy 1.5.21; no minimum version is enforced, and an agy without `acp` fails the first turn with its own message.

## Models

| Model | What runs |
| --- | --- |
| `default` | the model agy itself is configured to use |
| any other id | that id, set on the session (`session/set_model`) |

agy keeps no list of its models on disk, so LearnHarness asks it: once with `agy models` when the provider is first known to be enabled, and again for free whenever a session starts, since every session reports the list. Until one lookup has succeeded only `default` is offered.

Each id carries its thinking level (`…-high`, `…-low`), so the level is chosen by choosing the model, and LearnHarness offers no separate one. The models take **text and images**, so they can fill the Vision slot. They are never priced: menus say **CLI billing**.

## What goes through the CLI

LearnHarness keeps control of its agent loop, tools, questions, saved history and jobs. Each model process is `agy acp` in an empty temporary directory, speaking JSON-RPC over its stdin and stdout. Nothing about the request appears in the process list: instructions, conversation and the tool bridge's token all travel over that pipe.

- **Instructions** are appended to agy's own system prompt for the session, behind a short preamble that says they take precedence and that the LearnHarness tools are the only ones it may use.
- **Tools** reach agy as an MCP server named `learnharness`, given to that one session: the same stdio proxy ([`scripts/cli-mcp-proxy.cjs`](../scripts/cli-mcp-proxy.cjs)) and token-protected loopback bridge the Codex provider uses. Nothing executes in the proxy. A call is queued, reported to the agent loop as the model's tool call, executed there, and answered when its result comes back.
- **agy's own tools are refused before they run.** agy asks its client for permission before a shell command, a browser action, or a file outside its working directory. LearnHarness allows only its own tools and fails the turn, naming the tool agy asked for. The one thing agy does without asking is read inside its working directory, which is empty.
- LearnHarness offers agy no file or terminal access of its own (it declares none of the protocol's client capabilities).

These are integration boundaries, **not an OS sandbox**. Your agy configuration still applies, including MCP servers added with `agy mcp add`, though a call to one of those is refused like any other tool that is not LearnHarness's.

## Questions, reuse and cancellation

The saved LearnHarness transcript is authoritative. A process exits after agy's final reply. While a tool call waits for its result the process stays alive and is continued for the same session when the result arrives, if the history, tools, model and environment still match.

**agy gives up on a tool call after three minutes**, and nothing in a session's MCP server entry raises that. So a waiting process is retired after **2.5 minutes**, before agy fails the call on its own; the next request then starts a fresh process and replays the conversation as labelled text. Tools that return quickly, which is every background role, never reach that limit. A learner who takes longer than 2.5 minutes over a question gets the same answer handling, through a replay.

Abort stops agy and everything it started: the process tree is found through `/proc` and killed. Outside Linux only agy itself is signalled.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Model absent | Enable the opt-in; check that agy is found under the server's OS user. |
| Only `default` is listed | agy could not list its models (signed out, offline). Fix that, then **Check again** or restart LearnHarness. |
| "agy exited with code …" | The rest of the message is the last line agy wrote to stderr. |
| An error naming sign-in or quota | That text is agy's own answer; fix it in agy. |
| "agy asked to use its own … tool" | agy reached for a tool outside LearnHarness. Retry; if a role does it repeatedly, give that role another model. |
| "agy could not complete the … tool call" | agy failed or timed out a LearnHarness tool call. |

## Maintainer entry points

[`src/agent/agy-cli/`](../src/agent/agy-cli/) holds the protocol connection, launcher, model discovery and stream adaptation. What it shares with the Codex provider — the tool bridge, the parked-process lifecycle, the prompt preamble, process-tree kill — is in [`src/agent/cli-bridge/`](../src/agent/cli-bridge/). The engine is registered in [`models.ts`](../src/agent/models.ts); settings status is exposed by [`server/agy-cli.ts`](../src/server/agy-cli.ts).

The `tests/agy-cli-*.test.ts` suites drive a stand-in agent that speaks the protocol and calls tools through the real proxy and bridge. They cover the adapter's contract, not live account eligibility, billing, or lesson quality.
