# Blink · Open-source computer use for macOS

**Control your Mac by voice or text.** Hold Right Option, say “Go back to the GitHub tab” and release. Blink finds the open tab without calling an LLM. You can run built-in commands without an API key or a subscription.

Blink is [GroundUP’s open-source alternative to OpenAI Skydive](https://use2blink.dev/skydive-alternative/). A Swift helper reads controls through macOS Accessibility. A TypeScript command router handles familiar actions locally. For requests that need reasoning, you can enable Claude or [connect Blink’s MCP server](https://use2blink.dev/mcp-server/) to Claude Desktop.

[Blink by GroundUP](https://use2blink.dev/) · [Low-cost computer use](https://use2blink.dev/low-cost-computer-use/) · [Try the browser demo](https://use2blink.dev/#try) · [Install](#install) · [Voice commands](https://use2blink.dev/macos-voice-commands/) · [Benchmark data](https://use2blink.dev/benchmarks/) · [Release timeline](https://use2blink.dev/progress/)

| What you want to do | How to run it | What it costs |
| --- | --- | --- |
| “Open Safari” or “Find pricing on this page” | Built-in commands, even with no key configured | No LLM fees |
| “Tell me what the newest GitHub issue is about” | Enable Claude in Blink with an Anthropic API key | Metered API usage |
| Give Claude Desktop access to Mac tools | Enable the local MCP connection in setup and ask inside Claude | Your Claude account limits apply |

I built Blink because switching tabs shouldn't require a model. The goal is to keep expanding what it can do locally. Try it on your Mac and [report a command that surprised you](https://github.com/abhinv98/blink/issues) with the app, your words and what happened. Remove private information first.

## What it does

- Push-to-talk (Right Option by default). Speech is recognised on your Mac: Apple's recogniser for one language, or whisper.cpp for any language, detected by itself. Blink replies in the language you spoke.
- Instant commands with no model call: switch tabs and apps, open sites, search, find on page, press a link or button by its name, scroll, zoom, type, shortcuts, put apps side by side, bring windows back. Usually 10 to 300 ms.
- Everything else goes to the smallest model that can do it, chosen by rules rather than by another model: a quick model for simple commands, a reasoning model for planning, writing and summaries, and a model that can see only when a page has no accessibility tree (games, canvases, captchas). Six modes decide which may be used, from Native and Local Only to Performance. See [docs/providers.md](docs/providers.md).
- No key needed: with Ollama and a small model installed, Blink runs entirely on your Mac. Paid models never take over silently; Blink asks first unless you chose automatic fallback, and stays within per-command, daily and monthly limits.
- Two or three jobs at once: "in Chrome do this, and at the same time in Opera GX do that". Each app gets its own helper, side by side.
- An island at the top of the screen shows what it heard and its answer. It draws on the screen in ink: boxes around what it finds, arrows, notes written by hand, speech bubbles.
- A sketched tour the first time it starts. Say "pause", "resume" or "stop" at any point; "show me the tutorial" plays it again.
- Works with the ChatGPT desktop app, Codex and the Claude app. `blink connect chatgpt` or `blink connect claude` (or setup) adds Blink's tools to them: you give ChatGPT or Claude a task, it runs on your plan, and Blink does it on screen by reading windows as text, so it uses less of your limits than screenshots would.
- An emergency stop: Ctrl+Option+Escape, from any app, stops the current model, its helpers, queued steps and the rest of a native command. Saying "stop" does the same.
- Asks before recognized sends, deletions and quits. Detected payments stay manual. Asks which Chrome profile to use when you have several.
- Includes checks for terminal input, private apps and locked screens. Read the [safety limits](#before-blink-acts) before enabling control.
- Light on the Mac: reuses open tabs and windows, closes idle helpers, starts fresh conversations instead of resending old ones, and backs off when memory or disk runs low.
- Logs every request with a timing breakdown, provider, tokens and cost; `npm run watch` shows a live dashboard and `blink usage` totals spending.

## Speed and cost

Historical measurements on one M-series Mac mini with 8 GB of memory. The typed replay excludes speech recognition. Costs below are estimates from the original runs and can change.

| | Recorded time | Cost per command |
| --- | --- | --- |
| Return to an open Wikipedia tab | 72 ms in the saved run | No model fee |
| "Bring my windows back" | 55 ms | free |
| "Open Chrome and Opera GX side by side" | 1.6 s after you pick a profile | free |
| Claude Haiku 5.5 | about 2 s | about $0.003 median |
| Desktop note with arrows (Haiku) | first stroke at 5.8 s | about $0.002 |
| Claude Sonnet 5.5 (planning, pictures) | about 4.5 s | about $0.07 |

The [Skydive comparison](docs/benchmark.md) pairs similar actions from a recorded voice demo with typed Blink commands. Input methods, machines and tasks differ. [Inspect the saved run](bench/parity-results.json) to see which commands had outcome checks.

## Install

You need macOS 14 or newer, [Node 24.2+](https://nodejs.org) and Apple's command line tools (`xcode-select --install`). For commands that need a model, add one of: [Ollama](https://ollama.com/download) with a small model (free, local), an API key from a provider you like, or the ChatGPT or Claude app. Without any of them, the instant commands still work. For "any language" speech you also need [Homebrew](https://brew.sh); setup installs whisper.cpp with it.

```sh
git clone https://github.com/abhinv98/blink && cd blink
npm install
npm run setup
npm start
```

`npm run setup` builds the native helper, then asks how Blink should think:

```
How would you like Blink to think?
  [1] Local AI with Ollama — no API fees, nothing leaves your Mac
  [2] Claude
  [3] OpenAI
  [4] Gemini
  [5] DeepSeek
  [6] OpenRouter
  [7] Groq
  [8] LM Studio — local
  [9] Custom provider (any OpenAI-compatible endpoint)
  [10] Native commands only — no model, no key
```

It lists the models you have (and, for Ollama, which fit your Mac's memory and disk, downloading one only if you say so), checks your key without spending anything and keeps it in the Keychain, tests tool calling, then asks for a mode, paid fallback, spending limits, whether cloud models may see screenshots, the emergency stop shortcut, the ChatGPT and Claude apps, how you want to talk to Blink and which apps are off limits. Run it again whenever you want to change something. Settings live in `~/.blink/config.json`.

`npm link` installs the `blink` command for single changes without setup (`npm run blink -- <command>` works without installing):

```sh
blink doctor                  # check everything, and which model each kind of task would use
blink providers               # keys and reachability
blink models ollama           # installed models, what they can do, and what fits this Mac
blink mode local              # native | local | economy | balanced | performance | custom
blink config set BLINK_BUDGET_DAY_USD 1
blink keys set openai
blink usage                   # tokens, calls and spending, local and cloud
blink connect chatgpt         # let ChatGPT and Codex use Blink's tools
```

v0.2 setups with a Claude key keep working unchanged: Haiku for quick commands, Sonnet when needed.

The first time you start Blink, macOS asks your terminal app for Accessibility, Microphone and Speech Recognition. Allow all three in System Settings > Privacy & Security, then start Blink again. The sketched tour follows.

Using your ChatGPT plan: `blink connect chatgpt` adds Blink to `~/.codex/config.toml`, which the ChatGPT desktop app, the Codex CLI and the Codex IDE extension share. In ChatGPT, open Settings → MCP servers and select Restart, then ask ChatGPT for anything on your Mac (allow ChatGPT in Accessibility the first time). To add it by hand, use Settings → MCP servers → Add server, STDIO, command `node` with argument `/path/to/blink/src/mcp.ts`.

Using your Claude plan: `blink connect claude` does the same for the Claude app. By hand, add this to `~/Library/Application Support/Claude/claude_desktop_config.json` and reopen Claude:

To try typed built-in commands without the microphone, run `npm run text -- --no-agent`. Try `Open Safari`, then `Zoom in`. Use Ctrl+C to exit.


```json
{ "mcpServers": { "blink": { "command": "/absolute/path/to/node", "args": ["/path/to/blink/src/mcp.ts"] } } }
```

Why spoken commands to Blink itself don't use your ChatGPT or Claude subscription: those plans work inside OpenAI's and Anthropic's own apps. Anthropic doesn't allow third-party apps to sign in with a Claude.ai account, and Blink has no supported way to use ChatGPT plan limits either, so its own commands use a local model or an API key. The apps themselves can drive Blink's tools, as above.

## Desktop app test build

The native desktop app includes Home, Activity, Skills, Models, Settings and Help views, the existing overlay, the full TypeScript engine, bundled Node and whisper.cpp. It currently targets **Apple Silicon with macOS 14 or later**.

Build an ad-hoc-signed test DMG on a Mac:

```sh
npm run build:app
npm run verify:app
```

The outputs are `dist/Blink-arm64-test.dmg` and its SHA-256 file. The `.github/workflows/macos-test-app.yml` workflow runs the same build on macOS CI and uploads the test DMG as an artifact. Ad-hoc builds are for testing, not public distribution: Gatekeeper warnings are expected. Developer ID signing, notarization and a review of Anthropic binary redistribution rights are required before a public release.

Packaged settings and models live in `~/Library/Application Support/Blink`; logs live in `~/Library/Logs/Blink`. Existing `~/.blink/config.json` is read as a legacy fallback. The desktop UI can also be previewed in a browser with `ui/desktop.html?demo=1`; demo entries are explicitly marked as samples.

## What leaves your Mac

Your voice stays on the Mac when macOS has an on-device speech model for your language, or with whisper.cpp; in Local Only, Blink won't listen otherwise. Instant commands send nothing anywhere, and in Local Only mode nothing goes to a cloud model at all. When a command needs a cloud model, Blink sends the words plus what the model needs to act: the front app, open tab titles, and the text of the current page or window when relevant. Window screenshots go to a cloud model only if you allowed it in setup. Keys stay in the Keychain. Details: [docs/privacy.md](docs/privacy.md).

## How it works

```
mic -> blinkd (Swift): speech, overlay, Accessibility, mouse, the final safety check
           |  your words (or a recording -> whisper.cpp, any language)
           v
      node orchestrator -> level 0: instant commands (no model)
           |
           +-> router (rules, no model): mode, kind of task, memory, privacy, budget, provider health
           +-> Claude: one session (Agent SDK) ────────┐
           +-> Ollama, LM Studio, OpenAI, Gemini,      ├─> the same tools and checks -> blinkd
               DeepSeek, OpenRouter, Groq, custom ─────┘
           +-> helpers, one per app, for jobs done at the same time
```

- `native/blinkd.swift`: speech, the overlay window and every action, in one small process. `native/ActionPolicy.swift`: which actions need a yes and which stay manual. `native/StopKey.swift`: the emergency stop shortcut.
- `src/fastpath.ts`, `src/fastrun.ts`: the instant commands. `src/main.ts`: routing, timings, the audit log. `src/orchestrate.ts`: one request from the first model to at most one fallback.
- `src/policy.ts`: the checks every route shares. `src/task.ts`: one record per request, so nothing runs twice. `src/verify.ts`: reading the Mac back after acting. `src/intent.ts`: small local models translating a command into known steps. `src/netguard.ts`: Local Only's network guard.
- `src/providers/`: one adapter per kind of API, capabilities, the router, prices, limits and the usage ledger. `src/intelligence.ts`: settings to routes and engines.
- `src/agent.ts`: Blink's tools and the Claude engine. `src/loop-agent.ts`: the engine for every other provider. `src/tools.ts`: tool definitions and validation shared by both.
- `src/mcp.ts`: Blink's tools as an MCP server for ChatGPT, Codex and the Claude app. `src/cli.ts`: the `blink` command. `src/setup.ts`: setup.
- `src/whisper.ts`: any-language speech. `src/tutorial.ts`: the first-run tour. `src/handwriting-core.ts`: pen strokes for writing on screen and for handwriting with the mouse.
- `ui/`: the desktop app and what Blink draws (the island, ink sketches, highlight boxes). Small React pages using the Dynamic Island and halo from [cult-ui](https://cult-ui.com), built into `native/desktop.html` and `native/overlay.html` with `npm run build:ui`.
- `site/`: the website.

## Before Blink acts

After updating an existing checkout, run `npm run build:native` and restart Blink and any MCP clients. Blink refuses to start with a helper older than v0.2, and works without the emergency stop shortcut with a v0.2 helper.

Every provider's actions go through the same checks: arguments are validated before anything runs, a tool call whose arguments didn't arrive complete is never executed, and nothing is retried automatically after a stop, a refusal, an approved action or an action that timed out.

The native helper checks controls just before a key or button press. A plain Return in a recognized search field goes through. A possible send, deletion, submission, window close or quit asks for a fresh **yes**. Say or type it within 60 seconds. A changed target, a different answer, or a timeout stops the action. Detected payment actions stay manual. The MCP server has no direct confirmation channel, so it leaves these steps to you.

Checks use macOS accessibility metadata and English labels. A custom control, an unlabeled canvas, a shortcut, a script, or a non-English interface can hide the actual consequence. Keep watching Blink. The checks cannot guarantee every action is safe.

## Limits

- macOS only for now. A Windows version is in the works.
- Fine visual puzzles are hard for it (in our runs it got stuck on neal.fun's rotation and nested stop-sign levels), and so are drag-heavy apps.
- It can mishear. Watch the island, say "stop", press Ctrl+Option+Escape, or press Ctrl+C in the terminal.
- Small local models are much weaker than cloud models. On the 8 GB test Mac, qwen3:0.6b passed 31% of the simulated tasks that needed a model, and 1 of 15 multi-step workflows ([results](docs/provider-benchmark.md)). Larger local models and cloud models haven't been measured yet.
- Shell commands stay off unless you turn them on in setup.
- It's early. Please open an issue when something breaks.

## Development

`npm test` runs the tests. `BLINK_DEBUG=1 npm start` prints a millisecond timeline for every command. `BLINK_DRY=1` plans and logs everything but does nothing. `npm run bench:providers` compares providers on 123 tasks in three suites against a simulated desktop (no paid requests unless you add `--allow-paid`; see [docs/provider-benchmark.md](docs/provider-benchmark.md)). `npm run bench:parity` replays the Skydive comparison; `node bench/webvoyager.ts` runs the WebVoyager subset (both take over Chrome for a while).

Use `npm run report` to see which route hit the first execution failure in each request, and each provider's requests, tokens and costs. The audit records the provider, model, kind of task and every attempt when a fallback runs. Safety stops are separate. The parity benchmark flags failed outcome checks even when every tool returned success. A wrong but successful click still needs an independent check or human review to identify the exact step.

### Updating the public tracker

For each new package version, prepend a version link and matching article to the timeline in `site/progress/index.html`. Move `data-current`, the “Latest” label, the cover link and `aria-current` to the new version. Keep earlier results linked to the commits that produced them. Update the planned work and run `npm test` to check the timeline against the package version.

## License

MIT. The handwriting font is the Hershey Roman Simplex; see `src/rowmans.NOTICE`.
