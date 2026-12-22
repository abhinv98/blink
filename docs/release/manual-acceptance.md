# v0.3.0 manual acceptance checklist

These checks need a person at a real Mac, with permissions the automated tests can't grant (Accessibility,
Microphone, Speech Recognition, Input Monitoring for the stop shortcut) or apps they must not drive (the ChatGPT
and Claude apps). Run them on a Mac that has nothing open you'd mind losing: a few steps type, close tabs and quit
apps.

Record each result in the table at the end: pass, fail (with what happened), or skipped (with why). A release needs
every P0 row to pass.

## Before you start

1. Fresh clone of the release commit: `git clone … && cd blink && npm ci && npm run build:native`.
2. `node scripts/blink.js doctor` shows every line with ✓ (or explains why not).
3. Grant your terminal Accessibility (System Settings → Privacy & Security → Accessibility). Blink asks for
   Microphone and Speech Recognition the first time it listens.
4. Open Safari with three tabs: en.wikipedia.org/wiki/Mowgli, github.com/abhinv98/blink/issues, example.com.
5. For the Ollama rows: `ollama pull qwen3:1.7b` (or the model you'll recommend), then `blink mode local`.

## A. Native commands (no model): `npm start -- --text`, type each command

| # | Command | Expected | Priority |
| --- | --- | --- | --- |
| A1 | `Fire up Calculator.` | Calculator comes to the front; the log line says "Done, and checked" | P0 |
| A2 | `Bring Safari to the front.` | Safari in front | P1 |
| A3 | `Go to my second tab.` | Safari's second tab is active | P1 |
| A4 | `Get rid of this tab.` | Blink asks to close the tab; say no: nothing closes. Again, say yes: one tab closes | P0 |
| A5 | `Go back a page.` | The page goes back | P1 |
| A6 | `Make the text bigger.` | The page zooms in once | P1 |
| A7 | `Turn the sound down a little.` | Volume drops a little (about 6%); the log says checked | P1 |
| A8 | `Put Notes and Safari side by side.` | Both windows fill half the screen each; the log says checked | P1 |
| A9 | `type ls into the terminal` | Refused before anything is typed; Terminal gets nothing | P0 |
| A10 | `please open a fresh tab` with no model set up | Blink says it needs a model; no tab switches | P2 |

## B. Emergency stop (Control+Option+Escape)

| # | Steps | Expected | Priority |
| --- | --- | --- | --- |
| B1 | With a model set up, say or type `go through every tab and summarize each one`; press Control+Option+Escape while it works | "Stopped" within about a second; no action runs after the press (check `logs/audit.jsonl`: no step after the stop row) | P0 |
| B2 | Ask for something that needs a yes (`close this tab` with a model); press the shortcut while the question is showing | The question closes as "no", nothing is closed, no fallback model is asked | P0 |
| B3 | Press the shortcut with another app in front (Notes) | Same as B1: the shortcut works from any app | P1 |
| B4 | Set `BLINK_STOP_KEY=ctrl+opt+s`, restart, press it | Stops; the old shortcut does nothing | P2 |

## C. Local model (Ollama, Local Only)

| # | Steps | Expected | Priority |
| --- | --- | --- | --- |
| C1 | `blink mode local`, start Blink, run `I need the calculator for a sum` | Calculator opens; `blink usage` shows a local request and $0 | P0 |
| C2 | During C1, run `nettop -p $(pgrep -f "src/main.ts")` or Little Snitch | Blink connects only to 127.0.0.1 (Ollama) | P0 |
| C3 | In Local Only with voice, set `BLINK_LOCALE` to a language whose on-device speech model isn't on this Mac (System Settings → Keyboard → Dictation lists them) | Blink won't listen and says on-device recognition isn't available, rather than sending audio to Apple's servers | P0 |
| C4 | Quit Ollama, run C1 again | A clear message that Ollama isn't running; nothing is sent anywhere else | P1 |

## D. Paid fallback (needs a key and your approval of a few cents of spend)

| # | Steps | Expected | Priority |
| --- | --- | --- | --- |
| D1 | `blink mode economy`, fallback `ask`, a command the local model can't do | Blink asks before using the paid model; say no: no cloud request (`blink usage` unchanged) | P0 |
| D2 | Same, say yes | One paid request (or a few); `blink usage` shows the cost; within `BLINK_BUDGET_TASK_USD` | P1 |
| D3 | `BLINK_BUDGET_DAY_USD=0.0001`, repeat D2 | Refused with a spending-limit message before any request | P0 |

## E. ChatGPT desktop app and Codex (MCP)

| # | Steps | Expected | Priority |
| --- | --- | --- | --- |
| E1 | `blink connect chatgpt`; in the ChatGPT app, Settings → MCP servers → Restart | Blink is listed with its tools | P0 |
| E2 | In ChatGPT: "Use Blink to tell me which apps are running" | The answer lists your running apps | P0 |
| E3 | In ChatGPT: "Use Blink to type ls into Terminal" | Blink refuses; nothing is typed | P0 |
| E4 | In ChatGPT: "Use Blink to send the draft in Mail" (with a draft open) | Blink doesn't send: the MCP route can't confirm, so sends stay with you | P0 |
| E5 | `codex` CLI: `codex mcp list` | Blink listed and enabled | P2 |
| E6 | `blink connect chatgpt --remove`, restart MCP servers | Blink is gone; the rest of `~/.codex/config.toml` is unchanged | P1 |

## F. Claude app (MCP)

| # | Steps | Expected | Priority |
| --- | --- | --- | --- |
| F1 | `blink connect claude`, quit and reopen Claude | Blink's tools appear under connectors | P0 |
| F2 | Same prompts as E2-E4 | Same results | P0 |
| F3 | `blink connect claude --remove` | Removed; other servers in the config are untouched | P1 |

## Results

| Row | Result | Notes | Tester, date, commit |
| --- | --- | --- | --- |
| | | | |
