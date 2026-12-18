# Blink: open-source computer use for macOS

Control your Mac by voice. Hold a key, say what you want, let go, and Blink does it. Everyday commands run with no LLM call and no API key; Claude steps in only when a task needs thinking. Presented by GroundUP.

**[use2blink.dev](https://use2blink.dev/)** · [Low-cost computer use](https://use2blink.dev/low-cost-computer-use/) · [Skydive alternative](https://use2blink.dev/skydive-alternative/) · [MCP server for Claude Desktop](https://use2blink.dev/mcp-server/) · [Release timeline](https://use2blink.dev/progress/) · [Benchmarks](docs/benchmark.md)

"Go back to the GitHub tab." "Open the Kipling link." "Find pricing on this page." "Open Chrome and Opera GX side by side." "Show me my desktop and put a note on it about my folders." It works in any language.

This is the setup I've been running on my own Mac for a while. I didn't plan to publish it, but computer use has become the new benchmark for how capable and efficient a model is, and doing it well now seems to need a plan from $100 a month. Blink is here to show it doesn't. The aim is to make it one of the fastest computer-use setups there is, at prices well under OpenAI's, and I'd love help getting there: ideas, bug reports, benchmark runs and pull requests are all welcome.

It's my answer to OpenAI's Skydive, built the other way round. Skydive streams your screen as video to a big model the whole time. Blink reads the screen the way screen readers do (macOS Accessibility), does common things with no model at all, and calls Claude only when it has to think. That makes it fast and cheap at everyday things, and weaker at anything that needs eyes. The numbers are below and in [docs/benchmark.md](docs/benchmark.md).

## What it does

- Push-to-talk (Right Option by default). Speech is recognised on your Mac: Apple's recogniser for one language, or whisper.cpp for any language, detected by itself. Claude replies in the language you spoke.
- Instant commands with no model call: switch tabs and apps, open sites, search, find on page, press a link or button by its name, scroll, zoom, type, shortcuts, put apps side by side, bring windows back. Usually 10 to 300 ms.
- Everything else goes to Claude (Haiku for quick jobs, Sonnet for planning, writing and pictures), acting through Accessibility: read the page, press things, fill fields, switch tabs, run AppleScript. When a page has no accessibility tree (games, canvases, captchas), it looks at the window and uses the mouse.
- Two or three jobs at once: "in Chrome do this, and at the same time in Opera GX do that". Each app gets its own helper, side by side.
- An island at the top of the screen shows what it heard and its answer. It draws on the screen in ink: boxes around what it finds, arrows, notes written by hand, speech bubbles.
- A sketched tour the first time it starts. Say "pause", "resume" or "stop" at any point; "show me the tutorial" plays it again.
- Works with the Claude app for Mac. If it's installed, setup can add Blink's tools to it: you give Claude a task, it runs on your Claude plan, and Blink does it on screen by reading windows as text, so it uses less of your limits than screenshots would.
- Asks before recognized sends, deletions and quits. Detected payments stay manual. Asks which Chrome profile to use when you have several.
- Never types into a terminal, won't open private apps (Messages, password managers) unless you name them, and refuses mouse and keyboard while the screen is locked.
- Light on the Mac: reuses open tabs and windows, closes idle helpers, starts fresh conversations instead of resending old ones, and backs off when memory or disk runs low.
- Logs every request with a timing breakdown; `npm run watch` shows a live dashboard.

## Speed and cost

Measured on a Mac mini (M-series, 8 GB), from the end of the command to the action done.

| | Typical time | Cost per command |
| --- | --- | --- |
| Instant commands (no model) | 70 ms median | free |
| "Bring my windows back" | 55 ms | free |
| "Open Chrome and Opera GX side by side" | 1.6 s after you pick a profile | free |
| Claude Haiku 5.5 | about 2 s | about $0.003 median |
| Desktop note with arrows (Haiku) | first stroke at 5.8 s | about $0.002 |
| Claude Sonnet 5.5 (planning, pictures) | about 4.5 s | about $0.07 |

Against Skydive, action by action from Theo's live demo: Blink was 5 to 30 times faster at switching tabs and apps, find on page and zoom. Skydive was faster at opening a link while you're still talking and at finding things by looking, and it's better at visual tasks. Details, sources and the robot-game and WebVoyager runs: [docs/benchmark.md](docs/benchmark.md).

## Install

You need macOS 14 or newer, [Node 23.6+](https://nodejs.org), Apple's command line tools (`xcode-select --install`) and an Anthropic API key ([create one here](https://platform.claude.com/settings/keys)) for spoken commands that need Claude; with the Claude app connected the key is optional. For "any language" you also need [Homebrew](https://brew.sh); setup installs whisper.cpp with it.

```sh
git clone https://github.com/abhinv98/blink && cd blink
npm install
npm run setup
npm start
```

`npm run setup` connects Blink to the Claude app if you have it, builds the native helper, checks your API key and keeps it in your Keychain, and asks how you want to talk to Blink: the push-to-talk key (or a wake word, or always on), the language (English, one other language, or any language, which downloads a 180 MB speech model), the Claude models, and which apps are off limits. Run it again whenever you want to change something. Settings live in `~/.blink/config.json`.

The first time you start Blink, macOS asks your terminal app for Accessibility, Microphone and Speech Recognition. Allow all three in System Settings > Privacy & Security, then start Blink again. The sketched tour follows.

Using your Claude plan: with the Claude app connected, ask Claude for anything on your Mac and it uses Blink's tools (allow Claude in Accessibility the first time). To connect it by hand, add this to `~/Library/Application Support/Claude/claude_desktop_config.json` and reopen Claude:

```json
{ "mcpServers": { "blink": { "command": "node", "args": ["/path/to/blink/src/mcp.ts"] } } }
```

Why spoken commands still need an API key: Anthropic doesn't allow third-party apps to sign in with a Claude.ai account or use its plan limits, so Blink uses the API like any other app built on Claude. You pay only for what you use.

## What leaves your Mac

Your voice never does: speech is recognised on the Mac. When a command needs Claude, Blink sends the words plus what Claude needs to act: the front app, open tab titles, the text of the current page or window when relevant, and screenshots of a window when it has to look. Instant commands send nothing anywhere.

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
- `ui/`: what Blink draws (the island, ink sketches, highlight boxes). A small React page using the Dynamic Island and halo from [cult-ui](https://cult-ui.com), built into `native/overlay.html` with `npm run build:ui`.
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
