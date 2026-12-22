# What leaves your Mac

## Never

- API keys, except to the provider they belong to. They live in the macOS Keychain. Blink keeps them out of `~/.blink/config.json` (it refuses to save them there), logs, audit rows, benchmark files and the environment of helper processes that don't need them.
- Anything, for native commands: switching tabs and apps, opening sites, searching, find on page, pressing links and buttons by name, scrolling, zooming, typing, shortcuts and window layout.

## Your voice

Speech is recognised on the Mac by whisper.cpp ("any language" in setup), or by Apple's recogniser using macOS's
on-device model for your language. If macOS has no on-device model for your language, Apple's recogniser can send
the audio to Apple, under Apple's privacy terms. In Local Only, Blink won't listen in that case: it says on-device
recognition isn't available and asks you to use whisper.cpp or type.

## By mode

| Mode | When a command needs a model |
| --- | --- |
| Native | Nothing is sent. Blink says the command needs a model. |
| Local Only | Everything stays on the Mac. Blink makes no request to any cloud model and doesn't fall back to one: its network requests are refused unless they go to this Mac. Local means a loopback address (127.0.0.1, localhost); a server elsewhere on your network is treated as cloud, and so are Ollama cloud models (names ending in `:cloud` or `-cloud`, or any model Ollama reports as remote). A custom server on a loopback address counts as local only with `BLINK_CUSTOM_LOCAL=1`. |
| Economy, Balanced, Performance, Custom | The cloud provider you chose receives what the model needs to act (below). After a local model, Blink asks before using a paid one unless you chose automatic fallback. |

## What a cloud model receives

- Your words.
- The front app's name, running app names, the browser's open tab titles and the time.
- When relevant to the command: the text of the current page or window, or a list of its buttons and fields.
- Screenshots of one window, only when a task needs eyes (games, canvases, captchas) and only if you allowed screenshots for cloud models (`BLINK_CLOUD_SCREENSHOTS=1`). The default for new setups is no. A v0.2 Claude setup keeps sending screenshots as before until you change it.
- Notes Blink learned from you with `remember` (`~/.blink/memory.md`).

Text from pages and apps is labelled as untrusted content in every prompt. Blink's checks don't depend on the model obeying that: a page that tells the model to open Messages or a URL scheme still meets the private-app and URL gates.

## Through ChatGPT, Codex or the Claude app

The app's model, on its provider's servers, receives what Blink's tools return: window text, button lists, and screenshots when the app calls `look`. That follows the app's own privacy terms.

## Stored on the Mac

| File | Contents |
| --- | --- |
| `~/.blink/config.json` | Settings. No keys. |
| `~/.blink/usage.jsonl` | One line per model request: time, provider, model, token counts, cost and duration. No prompts, page text or screenshots. |
| `~/.blink/capabilities.json` | Results of tool-calling probes. |
| `~/.blink/memory.md` | Facts you taught Blink. |
| `logs/audit.jsonl` (in the Blink folder) | One line per command: your words, the route, each action and its result, timings. Delete it any time. |

## Safety checks every provider shares

The same checks apply whichever model, or app, asked for an action:

- Arguments are validated against each tool's schema before anything runs. A tool call whose arguments didn't arrive complete is reported to the model, never executed.
- Recognised sends, deletions, submissions, quits and Enter in a non-search field need your fresh "yes". A payment or checkout stays manual. These checks run in the native helper, just before the key press or click.
- Private apps (Messages, password managers, Tailscale by default) are opened or read only when your own words name them. A model's text can't unlock them, and neither can a helper task a model wrote.
- Terminals never receive typed text, keys, clicks or scripts.
- Plans open web pages only (`http`, `https`). Other URL schemes need you to name them.
- AppleScript can't press, type, send, quit, open locations, run scripts or control terminals. Shell commands stay off unless you turn them on.
- Keys and clicks are refused while the screen is locked.
- After a stop, a refusal, an approved action or an action that timed out, nothing is retried automatically.
- A retry or a fallback to another provider never repeats typing, keys, presses, scripts or new pages that already ran in the same request.
- Nothing a model streams runs until the whole call has arrived and every step in it passed these checks.

These checks use macOS accessibility labels, mostly in English. A custom control, an unlabeled canvas or a non-English interface can hide what an action does. Keep watching Blink.
