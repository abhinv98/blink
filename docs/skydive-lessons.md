# Lessons from Skydive, and from my own testing

Sources:
- Theo (t3.gg), "This Might Change Computers Forever", 15 Dec 2026 ([video](https://youtu.be/UJMrCTgJi0I)): 25 minutes of OpenAI Skydive used live on stream. Transcribed locally with whisper.cpp (medium.en); timestamps below are from that transcript.
- My own audit log: 25 voice requests from an early Blink session.

## What Skydive is

- The ChatGPT desktop app on macOS streams the screen as live video plus the microphone into the model, which clicks, types and navigates. OpenAI claims over 10x the speed of its earlier computer use.
- Interface: a hotkey (Control+Space), a small "Listening" orb near the cursor with the current task written beside it, a "Talk or type" bar, and a separate agent cursor.
- It draws on the screen: boxes around the things it found and short text callouts (03:58, "it's drawing on the screen… that's dope").
- It keeps context across the session: "every time I snap my fingers, hit send" worked as a standing instruction (11:27).
- It doesn't talk back. Theo liked that: "makes it feel a lot more like a professional tool" (20:31).
- macOS only, closed source, inside the ChatGPT app. It uses the weekly plan quota: about 5 h/week on Pro $100, 10 h on $200, 25 h on $500, and only 2.7 h on $500 in fastest mode (12:43). Theo couldn't switch Skydive to fast mode (07:55).

## Pain points, and what Blink does about each

| # | What happened in the video | Blink | Status |
| --- | --- | --- | --- |
| 1 | He had to work out how to mute it to talk to his chat without it acting (05:35) | "pause listening" / "resume listening" by voice or typing | done |
| 2 | Wants a dedicated push-to-talk key, double-tap to stop, or a wake word (20:47) | hold Right Option to talk (default), or `BLINK_MODE=wake` for "Blink, …" | done |
| 3 | "No, stop doing that, go back" while it kept going (04:37) | "stop" / "cancel" interrupts instantly with no model call (1 ms) | done |
| 4 | Opened his Notion lists live ("you're gonna leak things", 04:39), then his Tailscale despite being told (19:02), then went for his Messages (23:08) | private-apps fence enforced in code, not in the prompt: Messages, Tailscale, password managers are refused unless your command names them (`BLINK_PRIVATE_APPS`) | done |
| 5 | "The app's already open, so don't go to the website" (04:31) | switches to an open app or tab first; "open youtube" with a YouTube tab open switches to it; "go to the twitch tab" | done |
| 6 | Weak at precise clicking ("you're not very good at clicking", 23:20; Minecraft, CAPTCHAs, games) | Blink acts through Accessibility (press the element itself) and keys, so there's no pixel aiming for normal apps | by design |
| 7 | Can't touch the file system or run commands; only what's on screen (18:22) | AppleScript, app scripting and (opt-in) shell, so Blink can read and act without opening windows | partly (shell gated off by default) |
| 8 | Usage: one heavy afternoon can use up a $500 plan for the week | common commands never call a model; Claude Haiku on the rest, about $0.001–0.004 per request | done |
| 9 | Video streaming needs a frontier model watching the screen all the time | Blink reads structure (Accessibility, page text) and only calls Claude when needed | by design |
| 10 | Theo loved the boxes and callouts | `highlight` draws labelled boxes around what Claude found | done |
| 11 | Gave it a second job while the first was running (15:14) | parallel agents with their own cursors | next |
| 12 | Standing instructions ("when I snap my fingers…") | `remember` keeps facts and preferences across sessions; voice macros next | partly |

## Pain points from my own testing (audit log)

| What happened | Cause | Fix | Status |
| --- | --- | --- | --- |
| "close tab" closed the terminal running Blink | keystrokes went to whatever app was in front | every key action goes through a focus guard that brings back the app you were using; refuses if there is none | done, unit-tested |
| Sentences split in two: "Close the exist", "The latest" + "GTA six", "Open", "Buka" | 550 ms of silence ended the command mid-sentence | waits longer when speech ends on a dangling word ("open", "the", "and"…); joins one-word fragments with the next utterance; merges a follow-up said before any action into the same command | done |
| "Open Wikipedia" failed | fast path tried an app called Wikipedia and gave up | site names open the site; any fast-path miss falls back to Claude | done |
| "Close the browser setting" read as "quit an app" | fuzzy app matching on a destructive action | quit only on an exact app name; "close the/all/this…" never quits | done |
| "Open browser" took 4.5 s | opened whichever app had "browser" in its name | "browser" means your default browser | done |
| "Hello" went to Claude | no filter for chit-chat | greetings are ignored | done |
| Cost column read $0.115 for the session | the SDK reports a running total | per-request cost (the real total was about $0.017) | done |

## Rules: what Blink does and doesn't do

Do:
- Act on the app you were using, never on Blink's own terminal.
- Switch to what's already open before opening anything new.
- Stop the moment you say stop.
- Show what it's doing (the HUD, ghost cursor and highlight boxes) and stay silent otherwise.
- Prefer pressing the element, keys and app scripting over clicking pixels.
- Join split sentences; ignore greetings and noise.
- Fall back to Claude when the fast path can't do something, never just fail.
- Log every request with timings so the next fix comes from data.

Don't:
- Send keystrokes to a terminal.
- Open, read or script private apps (messages, passwords, network tools) unless you name them.
- Quit apps on a partial name match, or act destructively (send, delete, buy, close many things) on a vague request: say what it would do instead.
- Reopen a page that's already open, or open the website when the app is installed and running.
- Act on a fragment of a sentence.
- Talk back.

## Next, in order

1. Learned skills: replay a saved step sequence with no model call; voice macros ("when I say X, do Y").
2. Parallel agents: several Claude workers on different apps at once, each with its own cursor colour, sharing goals and locks.
3. MCP server so Claude Desktop and Claude Code can drive Blink.
4. A screenshot fallback for apps that expose no Accessibility tree (games, canvases).
