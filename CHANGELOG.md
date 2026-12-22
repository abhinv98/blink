# Changelog

## 0.3.0 · Intelligence independence (unreleased, in review)

Blink no longer needs Claude. It uses no model for everyday commands, a model of your choice when it has to think, and the same safety checks whichever model that is.

### Added

- **Providers.** Ollama and LM Studio (local), Claude, OpenAI, Gemini, DeepSeek, OpenRouter, Groq and custom OpenAI-compatible endpoints, behind one provider interface (`src/providers/`). Each adapter streams, handles tool calls, reports tokens, supports cancellation and timeouts, and handles its provider's differences: DeepSeek reasoning sent back with tools, Gemini thought signatures, OpenAI `max_completion_tokens`, OpenRouter's reported cost, no `messages[].name` for Groq.
- **Ollama first.** Detects the app or CLI and whether the server runs, reads each model's capabilities from `/api/show`, excludes embedding models and models without tool calling, recommends models that fit the Mac's memory and free disk, downloads only after asking, tests tool calling for free, preloads the model, and unloads it when memory runs short.
- **A generic engine** (`src/loop-agent.ts`) for every provider except the Claude Agent SDK: bounded model calls, time and cost, one retry for transport errors only, sequential tool execution, short multi-turn history.
- **Small-model support.** Models under 4 GB get one flat tool per action. Only reads and navigation written as text are recovered (never typing, keys or presses), and an answer that claims an action without taking one, or a step written or described instead of done, counts as a failure.
- **Intent mode** for small local models on quick commands: the model returns a constrained JSON list of known steps (Ollama structured outputs), every value must be the user's own words, typing must be dictated and asked for, and counts, dropped parts, questions and unknown actions go to the tool loop instead. `BLINK_INTENT=0` turns it off.
- **One task record per request** (`src/task.ts`), shared by every attempt, provider, engine and helper: where it started, which paid models you approved, whether you said no, the spend, and every action. A retry or fallback skips typing, keys, presses, scripts and new pages that already ran, and nothing runs after an action whose outcome is unknown.
- **Outcome checks** (`src/verify.ts`): after acting, Blink reads the Mac back (front app, window title and address, tab count, volume, window frames) and reports done and checked, already like that, partly done, blocked, stopped, failed, done but unchecked, or unknown. Without Accessibility the answer is "unchecked", never success.
- **Hands-free listening rebuilt** (`BLINK_MODE always` or `wake`): the end of a sentence is found from the microphone's audio, not from pauses in the recogniser's updates; a complete command ends after 0.35 s, an unfinished sentence ("can you open the…") gets 1.5 s; near-miss words are corrected against Blink's own commands; whisper.cpp is asked only when Apple's words aren't a command; sounds with no words are ignored; the mic restarts when a Bluetooth headset switches modes. On the owner's voice through Bluetooth earbuds, 18 of 19 commands were right, most ready 0.45-0.65 s after he stopped speaking. `BLINK_VOICE=classic` keeps the v0.2 listener; push-to-talk is unchanged. `npm run voice-test` measures it without controlling anything.
- **Everyday phrasings without a model**: "Fire up Calculator", "Bring Safari to the front", "Go to my second tab", "Get rid of this tab", "Go back a page", "Make the text bigger", "Turn the sound down a little", "Put Notes and Safari side by side".
- **Routing without a model.** Level 0 native commands, then a quick, reasoning or vision tier chosen by keyword rules, then the mode's candidates filtered by availability, privacy, memory and budget (`src/providers/router.ts`).
- **Modes**: native, local, economy, balanced, performance, custom. A paid model after a local one is asked for first unless fallback is `auto`.
- **Spending and usage.** Per-command, daily and monthly limits, model-call and time limits, list prices checked against official pricing pages on 18 December 2026, `BLINK_PRICES` for your own, unknown prices shown as unknown, and a usage ledger with counts only.
- **Emergency stop.** Ctrl+Option+Escape (configurable with `BLINK_STOP_KEY`) from any app, and "stop", now stop every engine, parallel helper, queued streamed step and the fast path. blinkd drops actions it received before a stop.
- **ChatGPT and Codex.** `blink connect chatgpt` adds Blink's MCP server to `~/.codex/config.toml`, shared by the ChatGPT desktop app, the Codex CLI and the IDE extension.
- **`blink` command**: `doctor`, `providers`, `models`, `mode`, `config`, `keys`, `usage`, `connect`. `npm link` installs it.
- **Setup** asks how Blink should think, lists and tests models, validates keys without spending, and asks for mode, fallback, limits, screenshot privacy, the stop shortcut and app connections.
- **Provider benchmark** (`npm run bench:providers`, version 2): 90 main, 22 held-out and 11 robustness tasks on a simulated desktop, through the app's own request pipeline; no-op, deterministic, mock and live subjects reported separately; 3 runs each; 17 separate measures; full provenance. Results in `docs/provider-benchmark.md`.
- **CI** on macOS with no credentials (`.github/workflows/ci.yml`), and `scripts/scan-secrets.js` for tracked files and history.
- Docs: providers, privacy, architecture, troubleshooting, provider benchmark, release readiness, manual acceptance checklist.

### Changed

- Tools are defined once, independent of any SDK (`src/tools.ts`), validated with zod before any handler runs, and adapted for the Claude Agent SDK, MCP and JSON Schema.
- The MCP server is built on the MCP SDK directly instead of Claude's SDK wrapper.
- Audit rows record the provider, whether it was local, the tier, every attempt, tokens and where the cost came from. Their path is `model` instead of `claude`; reports read both.
- Commands like "open a new tab and go to github.com" or "search for x and open the first result" go to a model instead of an instant action that did the wrong thing. "Launch the calculator app" opens Calculator without a model. "Search youtube for x" searches YouTube.
- The Claude session restarts with growing pauses and stops after three failures in a minute instead of restarting forever.
- Other providers' keys are removed from the environment of child processes (blinkd, whisper.cpp, the Claude Agent SDK).
- `.env` is read from the Blink folder only, and the audit log is written to `<blink>/logs`, wherever Blink is started. Before, running `blink` in another project's folder loaded that project's `.env`.
- Node 24.2 or newer is required: the MCP server starts only when `import.meta.main` is set, which arrived in Node 24.2.
- If the native helper exits, waiting calls end at once (a side effect is marked uncertain) instead of after their 15 s timeout.
- `blink connect claude` leaves a `claude_desktop_config.json` it can't parse untouched.

### Safety

- No model can type, press keys, click or run scripts in a terminal, whichever tool it picks.
- Plans open `http` and `https` links only. Other schemes (`messages://`, `file://`, `shortcuts://`) need you to name them.
- AppleScript can't `do script`, `write text`, `open location`, `run script`, `perform action`, `set value of` or set the clipboard.
- Helpers keep your own words for private-app checks, so a task text a model wrote can't unlock Messages or a password manager. `tile` and `parallel` check private apps too.
- An action that timed out ends the task and blocks retries and escalation, since it may have happened. So do approved actions, refusals and stops.
- Nothing a model streams runs before the whole call has arrived and every step in it has passed the policy; streamed steps are only shown on the island.
- One shared policy (`src/policy.ts`) for the fast path, intent mode, every engine, helpers and MCP.
- A paid model is never used for a task that started locally without your yes (or `fallback=auto` for models you set up), and "no", silence or a stop ends all escalation for that task.
- **Local Only** refuses any network request that isn't to this Mac, treats Ollama cloud models as not local, and needs on-device speech recognition.
- Paid requests reserve their worst-case cost while in flight, each call is in the ledger at once, and limits count the whole task across attempts and helpers. The Claude engine no longer sends a paid warm-up request unless `BLINK_PAID_WARMUP=1`, and then only within limits.
- "type ls into the terminal" is refused; before, it typed "ls into the terminal" into the front app.
- Prompts mark page and app text as untrusted content.

### Compatibility

- v0.2 setups with a Claude key keep their behaviour: Haiku, Sonnet when needed, screenshots, no new limits.
- `npm run build:native` is needed for the emergency stop shortcut. Blink still runs with the v0.2 helper, without the shortcut.

## 0.2.0 · 16 December 2026

Checks the focused control before Enter, presses and quits; single-use approvals; first-failure tracing across routes.

## 0.1.0 · 16 December 2026

Voice control for Mac: instant commands without a model, Claude for everything else, parallel helpers, the Claude app connection.
