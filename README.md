# Blink

Voice control for your Mac. Hold a key, say what you want, let go, and Blink does it.

"Go to the GitHub tab." "Find jungle on this page." "Open the Kipling link." "Search the web for posts about Skydive." "Open a canvas and draw how our checkout works."

It's my take on what OpenAI showed with Skydive, built the other way round. Skydive streams your screen as video to a big model the whole time. Blink reads what's on screen through macOS Accessibility (the same thing screen readers use), does the common stuff without any model at all, and only calls Claude when it actually has to think.

That makes it fast and cheap at everyday things, and worse at anything that needs eyes. Numbers below.

## What it can do today

- Push-to-talk (Right Option by default) with Apple's on-device speech recognition. Your voice never leaves the Mac.
- Instant commands with no model call: open apps and sites, switch tabs and apps, search, find on page, press a link or button by its name, scroll, zoom, type, shortcuts. Usually 10 to 300 ms.
- Everything else goes to Claude (Haiku for quick things, Sonnet for planning and writing), which acts through the same Accessibility tools: read the page, press things, fill fields, switch tabs, run AppleScript.
- Puts boxes around what it finds and scrolls to it.
- A live canvas: say "open a canvas" and keep talking, and it draws the diagram as you go.
- Asks before anything that matters (sending, deleting, buying, quitting), and you answer yes or no by voice.
- Never types into a terminal, and won't open private apps (Messages, password managers) unless you name them.
- Remembers things you tell it ("the blue Chrome profile is Work").
- Logs every request with a timing breakdown. `npm run watch` shows a live dashboard.

## Speed and cost

Measured on a Mac mini (M-series, 8 GB). Time is from the end of the command to the action being done.

| | Typical time | Cost per command |
| --- | --- | --- |
| Instant commands (no model) | 70 ms median | free |
| Claude Haiku 5.5 | about 2 s | about $0.003 median, up to $0.03 |
| Claude Sonnet 5.5 (planning, writing, diagrams) | about 4.5 s | about $0.07 |

I compared it action by action with Skydive in Theo's live demo. On switching tabs and apps, find-on-page and zoom, Blink was 5 to 30 times faster. On a few simple actions Skydive was already done by the time Theo finished speaking, because it listens and acts at the same time. Skydive is clearly better at anything visual: dragging, games, finding things by looking at them. Full results, method and caveats: [docs/benchmark.md](docs/benchmark.md).

## Install

You need macOS 14 or newer, [Node 23.6+](https://nodejs.org), Apple's command line tools (`xcode-select --install`) and an Anthropic API key ([create one here](https://platform.claude.com/settings/keys)).

```sh
git clone https://github.com/abhinv98/blink && cd blink
npm install
npm run setup
npm start
```

`npm run setup` builds the small native helper, checks your API key and saves it in your Keychain. Then it asks how you want Blink to listen (push-to-talk key, wake word or always on), the speech language, which Claude models to use, and which apps are off limits. Run it again whenever you want to change something. Settings live in `~/.blink/config.json`.

The first time you start Blink, macOS asks your terminal app for Accessibility, Microphone and Speech Recognition. Allow all three in System Settings > Privacy & Security, then start Blink again.

Then hold the key, talk, let go. You can also type commands in the terminal. `npm run text` is typing only, and `node src/main.ts --no-agent` runs only the instant commands, with no Claude at all.

Why an API key and not your Claude subscription: Anthropic doesn't allow third-party apps to sign in with a Claude.ai account or use its plan limits, so Blink uses the API like any other app built on Claude. You pay only for what you use, which at the numbers above is a few cents a day.

## What leaves your Mac

Speech is recognised on the device. When a command needs Claude, Blink sends the command text plus what Claude needs to act: the front app, open tab titles, and when relevant the text of the current page or window. Instant commands send nothing anywhere.

## How it works

```
mic -> blinkd (Swift): speech, overlay, Accessibility actions
           |  your words
           v
      node orchestrator -> instant commands (no model)
           |
           +-> Claude session kept warm (Agent SDK) -> steps -> blinkd
```

- `native/blinkd.swift`: speech, the overlay and every action, in one small process.
- `src/fastpath.ts`: the instant commands.
- `src/agent.ts`: the Claude session and its tools. Each step starts running as soon as it's written, while Claude is still writing the next.
- `src/main.ts`: routing, timings and the audit log.
- `src/setup.ts`: the setup wizard.
- `ui/`: what Blink draws on screen (the island at the top, ghost cursors, highlight boxes). A small React page using the Dynamic Island from [cult-ui](https://cult-ui.com), built into `native/overlay.html` with `npm run build:ui`.

How the Claude path went from 10.7 s to under 2 s: [docs/latency.md](docs/latency.md). What I learned from watching Skydive used live: [docs/skydive-lessons.md](docs/skydive-lessons.md).

## Limits

- macOS only.
- No vision yet. Apps that don't expose Accessibility (games, canvases, some Electron apps) are out of reach, and so are drag-and-drop and CAPTCHAs.
- It can mishear. Watch the overlay, say "stop" to cancel, or press Ctrl+C in the terminal.
- It can press anything in any app. Shell commands stay off unless you turn them on in setup.
- It's early. Expect rough edges, and please open an issue when something breaks.

## Next

1. Acting on your words before you let go of the key.
2. Several agents working in different apps at once.
3. Replaying a learned sequence with no model call.
4. A vision fallback for apps with no Accessibility tree.
5. An MCP server so Claude Desktop and Claude Code can use Blink as their hands.

## Development

`npm test` runs the tests. `BLINK_DEBUG=1 npm start` prints a millisecond timeline for every command. `BLINK_DRY=1` plans and logs everything but does nothing. `npm run bench:parity` replays the Skydive comparison in its own Chrome window (keep your hands off the keyboard for a few minutes).

## License

MIT
