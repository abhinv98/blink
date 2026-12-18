# Blink architecture (v0.3.0)

Blink should use intelligence only when intelligence is necessary. This document describes how a spoken or typed command reaches the Mac, and where models fit in.

## Audit of v0.2.0

v0.2.0 had one intelligence path: the Claude Agent SDK. These parts were coupled to it.

| Concern | Where it lived | Coupling |
| --- | --- | --- |
| Tool definitions | `src/agent.ts` `tools()` | Built with the SDK's `tool()` helper and served through `createSdkMcpServer`. |
| Agent loop | `Agent.start()`, `messages()`, `read()`, `send()` | The SDK ran the loop, executed tools and kept a warm `claude` process per agent. |
| Streaming | `read()` | Anthropic stream events: `message_start` usage, `input_json_delta` for speculative steps, canvas and draw streaming. |
| Model routing | `needsSmart()`, `GAVE_UP` in `src/main.ts` | Two Claude model IDs, set with `q.setModel()`. |
| Authentication | `src/config.ts`, `src/setup.ts` | One Keychain entry, `anthropic-api-key`. Blink ran fast-path only without it. |
| Cost | `read()` | The SDK's running `total_cost_usd`. No price table, budget or usage ledger. |
| Cancellation | `stopAll()` in `src/main.ts` | `q.interrupt()` on the main session only. Helpers, queued speculative steps and the fast-path loop kept running. |
| Helpers | `Agent.helper()`, `parallel` tool | One extra Claude process per app. |
| MCP | `src/mcp.ts` | Built with the Claude SDK's MCP wrapper. |
| Reports | `src/report.ts` | Assumed the `claude` path and Haiku or Sonnet routes. |

The safety layers were already independent of the model: the native `ActionPolicy` and `ApprovalGate` in `blinkd`, `checkedCall()` in `src/safety.ts`, and the private-app, terminal, AppleScript and shell gates in `Agent.runStep()`.

## Request flow

```
voice / typed / MCP / shortcut
        │
        ▼
src/main.ts ── Level 0: deterministic fast path (fastpath.ts, no model, no network)
        │ no match, or a fast step failed
        ▼
src/providers/router.ts ── pure function: mode, tier, capabilities, memory, privacy, budget, health
        │ ordered candidates + reason
        ▼
engine for the chosen provider
   ├─ Agent      (src/agent.ts)       Claude through the Agent SDK, unchanged behaviour
   └─ LoopAgent  (src/loop-agent.ts)  any Provider: Ollama, OpenAI-compatible, Anthropic Messages
        │ validated tool calls only
        ▼
shared tools (src/tools.ts + Agent.tools()) ── zod validation, JS gates (private apps, terminals, scripts, URLs)
        │
        ▼
src/native.ts → checkedCall() → blinkd ActionPolicy + ApprovalGate (final gate, same for every provider)
```

## Modules

| Module | Responsibility |
| --- | --- |
| `src/tools.ts` | Provider-neutral tool type, zod validation, JSON Schema export, adapters for the Agent SDK and MCP. |
| `src/providers/types.ts` | `Provider` interface: models, health, streaming chat with tools, usage, cancellation through `AbortSignal`, timeouts. |
| `src/providers/registry.ts` | Provider definitions: endpoints, key accounts, quirks, suggested models. |
| `src/providers/ollama.ts` | Native Ollama API: discovery, `/api/show` capabilities, streaming tool calls, `keep_alive` unloading. |
| `src/providers/openai-compatible.ts` | Chat Completions over SSE for OpenAI, Gemini, DeepSeek, OpenRouter, Groq, LM Studio and custom endpoints, with per-provider quirks. |
| `src/providers/anthropic.ts` | Key validation, model listing, and a Messages API client for the loop engine and benchmarks. |
| `src/providers/capabilities.ts` | Capability inspection, eligibility for agent use, memory-aware local recommendations. |
| `src/providers/health.ts` | Circuit breaker. Two consecutive transport failures mark a provider unavailable for 30 seconds. |
| `src/providers/usage.ts` | Verified price table, cost sources, usage ledger in `~/.blink/usage.jsonl`, budgets. |
| `src/providers/router.ts` | Deterministic routing by mode and tier. No model call. |
| `src/providers/keys.ts` | Keychain storage per provider. Keys never go to logs, config files or child processes that don't need them. |
| `src/loop-agent.ts` | Generic tool loop: bounded model calls, time and cost; validation; sequential execution; history; cancellation. |
| `src/intelligence.ts` | Builds the router configuration from settings and owns one engine per provider. |
| `src/cli.ts` | `blink providers`, `models`, `doctor`, `config`, `usage`, `keys`, `connect`. |

## Routing levels

| Level | Used for | Model |
| --- | --- | --- |
| 0 | Commands `fastPlan()` recognises, side by side, windows back, canvas | None |
| 1 | Unfamiliar commands, intent, short multi-step plans | Fast tier |
| 2 | Planning, writing, summaries, multi-part work (`needsSmart()`) | Reasoning tier |
| 3 | Games, canvases, captchas, pictures | Vision tier, only where privacy settings allow screenshots |

The tier comes from the same keyword rules v0.2.0 used. No model classifies commands.

## Modes

| Mode | Candidates in order | Cloud use |
| --- | --- | --- |
| `native` | none | none |
| `local` | local tier model | never |
| `economy` | local, then the cheap cloud model | only with fallback set to `ask` (asks each time) or `auto` |
| `balanced` | local fast model for level 1 when it has verified tool calling and memory allows, cloud otherwise; cloud reasoning model for level 2 | primary for level 2 |
| `performance` | cloud tier model, local if the cloud is unavailable | primary |
| `custom` | the provider and model the user assigned to each tier, then the listed fallbacks | as assigned |

A local candidate that is skipped or fails never turns into a paid request silently. The router marks such a move `needsApproval`, and Blink asks unless the user chose `auto`.

## Safety invariants

1. Every provider's tool calls go through the same zod validation, the same JS gates and the same native gate.
2. A tool call executes only after its arguments are complete and valid. The loop engine never executes a partial stream. The Claude engine's speculative steps run only complete, schema-valid step objects, and AppleScript steps always wait for the full call.
3. Approval belongs to the native helper. A model's `confirm` answer or a provider switch can't authorize an action.
4. No automatic retry or escalation after an approved consequential action, a blocked action, a stop, or a side effect with an uncertain outcome (a timeout).
5. Model requests are retried at most once, and only for transport errors. Tool calls are never re-executed by a retry.
6. Text from pages and apps is data. Prompts say so, and the gates don't depend on the model obeying.
7. Stop cancels the active engine, its helpers, queued speculative steps and the fast-path loop. No later dispatch from a stopped job.
