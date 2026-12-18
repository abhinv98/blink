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
| `src/fastrun.ts` | Runs a plan with no model in it (a fast-path command or a grounded intent): checks every step against the policy first, records each action in the task, checks outcomes. Shared by `main.ts`, intent mode and the benchmark. |
| `src/policy.ts` | The checks every route shares, before dispatch: private apps, terminals, scripts, URL schemes, shell. One function, `checkStep()`, for the fast path, intent mode, both engines, helpers and MCP. |
| `src/task.ts` | One record per request, shared by every attempt, provider, engine and helper: origin, approved paid models, a declined fallback, stop, spend, every action and its status. Refuses a repeat of a changing action in a later attempt, and anything after an action with an unknown outcome. |
| `src/orchestrate.ts` | One model request from the first routing decision to at most one fallback, carrying the task through. |
| `src/verify.ts` | Outcome checks after acting, read from the Mac, and one outcome per request. |
| `src/intent.ts` | Intent mode for small local models: constrained JSON steps, each grounded in the user's words. |
| `src/netguard.ts` | Local Only: refuses any `fetch` that isn't to this Mac. |
| `src/settings.ts`, `src/connect.ts` | Validated settings (keys refused); MCP connections for ChatGPT/Codex (`~/.codex/config.toml`) and the Claude app. |
| `native/StopKey.swift` | The emergency stop shortcut and the stop clock that makes blinkd drop actions received before a stop. |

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
2. A tool call executes only after its arguments are complete and valid, and a batch only after every step in it has passed the policy. Neither engine executes anything from a partial stream; the Claude engine only previews streamed steps on the island.
3. Approval belongs to the native helper. A model's `confirm` answer or a provider switch can't authorize an action.
4. No automatic retry or escalation after an approved consequential action, a blocked action, a stop, or a side effect with an uncertain outcome (a timeout, or the helper exiting mid-call). When a retry or fallback does run, the task record skips typing, keys, presses, scripts and new pages that already ran.
5. Model requests are retried at most once, and only for transport errors. Tool calls are never re-executed by a retry.
6. Text from pages and apps is data. Prompts say so, and the gates don't depend on the model obeying.
7. Stop cancels every running task: its engines, helpers, retries, fallbacks and the fast-path loop. No later dispatch from a stopped task.
8. A paid model is used for a task that started locally only with the user's yes, or `fallback=auto` for models they set up; a "no", silence or a stop ends escalation for that task.

## Small local models

Measured on qwen3:0.6b: with the full tool set (the nested `do` batch, snapshots, refs) it mostly returned nothing. Models under 4 GB now get one flat tool per action (`open_app`, `open_url`, `press_keys`, `type_text`, `click_named`) plus `switch_tab`, `find_text`, `read_page` and `apps`, a shorter system prompt, and no `confirm` tool (it answered "Confirm: yes" instead of acting; native checks still ask the user). Each flat tool calls the same `step()` as `do`, so the gates are identical.

When such a model writes a complete call as text (`<tool_call>{"name": …}</tool_call>`, or a bare name for a tool without arguments), the loop recovers it and validates it like any other call. Anything else that names a tool, and any action command answered without an action, ends as a failure rather than a false success.

## Stop

`stopAll()` in `main.ts` (voice, typed, or the `emergency_stop` event from blinkd):

1. bumps the stop epoch, so a fast-path plan halts before its next step;
2. sends `halt` to blinkd, which then drops any acting command it received earlier;
3. cancels every running task (`cancelAll()`), which aborts its model requests and makes every later action refuse;
4. answers a pending question "no";
5. interrupts every engine: Claude (`q.interrupt()`) and LoopAgent (aborts the HTTP request, including a retry pause), and each of their helpers;
6. writes a `stop` audit row.

Every tool dispatch goes through `traced()`, which refuses once the agent or its task is cancelled.
