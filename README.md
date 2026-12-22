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

- Push-to-talk (Right Option by default). Choose Apple speech recognition for a single language or local whisper.cpp for automatic language detection.
- Instant commands with no model call: switch tabs and apps, open sites, search, find on page, press a link or button by its name, scroll, zoom, type, shortcuts, put apps side by side, bring windows back. See the [recorded timings](https://use2blink.dev/benchmarks/) for individual examples.
- With an API key, other requests and some failed native actions can go to Claude (Haiku for quick jobs, Sonnet for planning, writing and pictures), using Accessibility to read the page, press controls, fill fields and switch tabs. Blink can also run AppleScript. When a page has no accessibility tree (games, canvases, captchas), it looks at the window and uses the mouse.
- Two or three jobs at once: "in Chrome do this, and at the same time in Opera GX do that". Each app gets its own helper, side by side.
- An island at the top of the screen shows what it heard and its answer. It draws on the screen in ink: boxes around what it finds, arrows, notes written by hand, speech bubbles.
- A sketched tour the first time it starts. Say "pause", "resume" or "stop" at any point; "show me the tutorial" plays it again.
- Connect Claude Desktop to Blink's local MCP tools during setup. Claude can request window text, inspect screenshots and interact with the Mac.
- Asks before recognized sends, deletions and quits. Detected payments stay manual. Asks which Chrome profile to use when you have several.
- Includes checks for terminal input, private apps and locked screens. Read the [safety limits](#before-blink-acts) before enabling control.
- Light on the Mac: reuses open tabs and windows, closes idle helpers, starts fresh conversations instead of resending old ones, and backs off when memory or disk runs low.
- Logs every request with a timing breakdown; `npm run watch` shows a live dashboard.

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

You need macOS 14 or later, [Node.js 23.6+](https://nodejs.org) and Apple’s Command Line Tools (`xcode-select --install`). For multilingual speech, setup uses [Homebrew](https://brew.sh) to install whisper.cpp.

```sh
git clone https://github.com/abhinv98/blink && cd blink
npm install
npm run setup
npm start
```

**Start with no API key.** On a fresh install, press Enter at the key prompt. Setup builds the Swift helper, offers the Claude Desktop connection if installed and asks about speech, models and app restrictions. Choosing “Any language” downloads a speech model. Run setup again to change your choices. Settings live in `~/.blink/config.json`.

To keep the Claude agent off even with a saved key, run `npm start -- --no-agent`. To try typed built-in commands without the microphone, run `npm run text -- --no-agent`. Try `Open Safari`, then `Zoom in`. Use Ctrl+C to exit.

For complex requests directly in Blink, add an [Anthropic API key](https://platform.claude.com/settings/keys) during setup. Blink stores it in macOS Keychain.

The first time you start Blink, macOS asks your terminal app for Accessibility, Microphone and Speech Recognition. Allow all three in System Settings > Privacy & Security, then start Blink again. The sketched tour follows.

For manual setup, back up `~/Library/Application Support/Claude/claude_desktop_config.json`, merge the Blink entry below into your existing servers and replace the example paths. Reopen Claude Desktop and grant it Accessibility permission when prompted.

```json
{ "mcpServers": { "blink": { "command": "/absolute/path/to/node", "args": ["/path/to/blink/src/mcp.ts"] } } }
```

The MCP connection lets Claude Desktop call Blink. It does not supply an API key to Blink’s own voice agent. See [MCP setup, tool reference and troubleshooting](https://use2blink.dev/mcp-server/).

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

Choose whisper.cpp for local speech recognition. Apple speech recognition runs on-device when supported. Built-in actions need no LLM inference, but opening a website still contacts that site. With Claude enabled, Blink can send command text, app names, tab titles, page or window text and window screenshots. An MCP client may send tool results to its own model. Local request logs in `logs/audit.jsonl` can contain sensitive text. Review them before sharing.

## How it works

```
mic -> blinkd (Swift): speech, overlay, Accessibility, mouse
           |  your words (or a recording -> whisper.cpp, any language)
           v
      node orchestrator -> instant commands (no model)
           |
           +-> Claude session kept warm (Agent SDK) -> steps -> blinkd
           +-> helper sessions, one per app, for jobs done at the same time
```

- `native/blinkd.swift`: speech, the overlay window and every action, in one small process.
- `src/fastpath.ts`: the instant commands. `src/agent.ts`: the Claude session and its tools. `src/main.ts`: routing, timings, the audit log.
- `src/mcp.ts`: Blink's tools as an MCP server for the Claude app.
- `src/whisper.ts`: any-language speech. `src/tutorial.ts`: the first-run tour. `src/handwriting-core.ts`: pen strokes for writing on screen and for handwriting with the mouse.
- `ui/`: the desktop app and what Blink draws (the island, ink sketches, highlight boxes). Small React pages using the Dynamic Island and halo from [cult-ui](https://cult-ui.com), built into `native/desktop.html` and `native/overlay.html` with `npm run build:ui`.
- `site/`: the website.

## Before Blink acts

After updating an existing checkout, run `npm run build:native` and restart Blink and any MCP clients. Blink refuses to start with the old helper.

The native helper checks controls just before a key or button press. A plain Return in a recognized search field goes through. A possible send, deletion, submission, window close or quit asks for a fresh **yes**. Say or type it within 60 seconds. A changed target, a different answer, or a timeout stops the action. Detected payment actions stay manual. The MCP server has no direct confirmation channel, so it leaves these steps to you.

Checks use macOS accessibility metadata and English labels. A custom control, an unlabeled canvas, a shortcut, a script, or a non-English interface can hide the actual consequence. Keep watching Blink. The checks cannot guarantee every action is safe.

## Limits

- macOS only for now. A Windows version is in the works.
- Fine visual puzzles are hard for it (in our runs it got stuck on neal.fun's rotation and nested stop-sign levels), and so are drag-heavy apps.
- It can mishear. Watch the island, say "stop", or press Ctrl+C in the terminal.
- Shell commands stay off unless you turn them on in setup.
- It's early. Please open an issue when something breaks.

## Development

`npm test` runs the tests. `BLINK_DEBUG=1 npm start` prints a millisecond timeline for every command. `BLINK_DRY=1` plans and logs everything but does nothing. `npm run bench:parity` replays the Skydive comparison; `node bench/webvoyager.ts` runs the WebVoyager subset (both take over Chrome for a while).

Use `npm run report` to see which route hit the first execution failure in each request. The audit records deterministic, Haiku, Sonnet or custom model routes and keeps earlier attempts when a fallback runs. Safety stops are separate. The parity benchmark flags failed outcome checks even when every tool returned success. A wrong but successful click still needs an independent check or human review to identify the exact step.

### Updating the public tracker

For each new package version, prepend a version link and matching article to the timeline in `site/progress/index.html`. Move `data-current`, the “Latest” label, the cover link and `aria-current` to the new version. Keep earlier results linked to the commits that produced them. Update the planned work and run `npm test` to check the timeline against the package version.

## License

MIT. The handwriting font is the Hershey Roman Simplex; see `src/rowmans.NOTICE`.
