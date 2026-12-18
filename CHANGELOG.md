# Changelog

## 0.3.0 · Intelligence independence (unreleased, in review)

Blink no longer needs Claude. It uses no model for everyday commands, a model of your choice when it has to think, and the same safety checks whichever model that is.

### Added

- **Providers.** Ollama and LM Studio (local), Claude, OpenAI, Gemini, DeepSeek, OpenRouter, Groq and custom OpenAI-compatible endpoints, behind one provider interface (`src/providers/`). Each adapter streams, handles tool calls, reports tokens, supports cancellation and timeouts, and handles its provider's differences: DeepSeek reasoning sent back with tools, Gemini thought signatures, OpenAI `max_completion_tokens`, OpenRouter's reported cost, no `messages[].name` for Groq.
- **Ollama first.** Detects the app or CLI and whether the server runs, reads each model's capabilities from `/api/show`, excludes embedding models and models without tool calling, recommends models that fit the Mac's memory and free disk, downloads only after asking, tests tool calling for free, preloads the model, and unloads it when memory runs short.
- **A generic engine** (`src/loop-agent.ts`) for every provider except the Claude Agent SDK: bounded model calls, time and cost, one retry for transport errors only, sequential tool execution, short multi-turn history.
- **Small-model support.** Models under 4 GB get one flat tool per action, complete calls written as text are recovered and validated, and an answer that claims an action without taking one counts as a failure.
- **Routing without a model.** Level 0 native commands, then a quick, reasoning or vision tier chosen by keyword rules, then the mode's candidates filtered by availability, privacy, memory and budget (`src/providers/router.ts`).
- **Modes**: native, local, economy, balanced, performance, custom. A paid model after a local one is asked for first unless fallback is `auto`.
- **Spending and usage.** Per-command, daily and monthly limits, model-call and time limits, list prices checked against official pricing pages on 18 December 2026, `BLINK_PRICES` for your own, unknown prices shown as unknown, and a usage ledger with counts only.
- **Emergency stop.** Ctrl+Option+Escape (configurable with `BLINK_STOP_KEY`) from any app, and "stop", now stop every engine, parallel helper, queued streamed step and the fast path. blinkd drops actions it received before a stop.
- **ChatGPT and Codex.** `blink connect chatgpt` adds Blink's MCP server to `~/.codex/config.toml`, shared by the ChatGPT desktop app, the Codex CLI and the IDE extension.
- **`blink` command**: `doctor`, `providers`, `models`, `mode`, `config`, `keys`, `usage`, `connect`. `npm link` installs it.
- **Setup** asks how Blink should think, lists and tests models, validates keys without spending, and asks for mode, fallback, limits, screenshot privacy, the stop shortcut and app connections.
- **Provider benchmark** (`npm run bench:providers`): 90 tasks on a simulated desktop, deterministic, mock and live subjects reported separately. Results in `docs/provider-benchmark.md`.
- Docs: providers, privacy, architecture, troubleshooting, provider benchmark.

### Changed

- Tools are defined once, independent of any SDK (`src/tools.ts`), validated with zod before any handler runs, and adapted for the Claude Agent SDK, MCP and JSON Schema.
- The MCP server is built on the MCP SDK directly instead of Claude's SDK wrapper.
- Audit rows record the provider, whether it was local, the tier, every attempt, tokens and where the cost came from. Their path is `model` instead of `claude`; reports read both.
- Commands like "open a new tab and go to github.com" or "search for x and open the first result" go to a model instead of an instant action that did the wrong thing. "Launch the calculator app" opens Calculator without a model. "Search youtube for x" searches YouTube.
- The Claude session restarts with growing pauses and stops after three failures in a minute instead of restarting forever.
- Other providers' keys are removed from the environment of child processes (blinkd, whisper.cpp, the Claude Agent SDK).

### Safety

- No model can type, press keys, click or run scripts in a terminal, whichever tool it picks.
- Plans open `http` and `https` links only. Other schemes (`messages://`, `file://`, `shortcuts://`) need you to name them.
- AppleScript can't `do script`, `write text`, `open location`, `run script`, `perform action`, `set value of` or set the clipboard.
- Helpers keep your own words for private-app checks, so a task text a model wrote can't unlock Messages or a password manager. `tile` and `parallel` check private apps too.
- An action that timed out ends the task and blocks retries and escalation, since it may have happened. So do approved actions, refusals and stops.
- Streamed Claude steps run only when each step is complete and valid; script steps wait for the finished call.
- Prompts mark page and app text as untrusted content.

### Compatibility

- v0.2 setups with a Claude key keep their behaviour: Haiku, Sonnet when needed, screenshots, no new limits.
- `npm run build:native` is needed for the emergency stop shortcut. Blink still runs with the v0.2 helper, without the shortcut.

## 0.2.0 · 16 December 2026

Checks the focused control before Enter, presses and quits; single-use approvals; first-failure tracing across routes.

## 0.1.0 · 16 December 2026

Voice control for Mac: instant commands without a model, Claude for everything else, parallel helpers, the Claude app connection.
