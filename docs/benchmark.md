# Blink vs Skydive

For the comparison of model providers (local, cloud, none) on 90 tasks, see [provider-benchmark.md](provider-benchmark.md).

Measured 16 Dec 2026. Everything below is either OpenAI's own published figure (marked) or something we measured
ourselves; nothing is estimated from marketing claims.

## What OpenAI has published for Skydive

- One benchmark: OSWorld 2.1. About **2 minutes per task**, against 11 minutes for ChatGPT's previous computer use and a
  human median of about 1.6 hours. Accuracy only described as "similar" to the previous feature; no absolute success rate.
- "Reaction time" (new information on screen → click) **17x faster** (Default) and **26x faster** (Fastest) than the
  previous feature. No milliseconds published.
- **No per-task, per-app or per-action times.** OSWorld 2.x is 108 long professional tasks on Linux virtual machines
  with self-hosted websites, so it can't be run on a Mac as published, and its tasks aren't the quick voice commands
  Blink is built for.

Sources: [The Decoder](https://the-decoder.com/openai-launches-skydive-to-let-chatgpt-control-computers-via-live-video/),
[OrcaRouter](https://www.orcarouter.ai/blog/openai-skydive-gpt-6-1-terra), [Vanja](https://vanja.io/chatgpt-skydive/),
[OSWorld 2.0](https://osworld-v2.xlang.ai/), [cua-speedrun](https://arxiv.org/abs/2609.40284).

## So we measured Skydive ourselves

From Theo's 25-minute live demo ([video](https://youtu.be/UJMrCTgJi0I)): word-level timestamps (whisper.cpp) give the
moment he finishes each command; frames at 15 fps (facecam and Skydive's own pill masked) show when the screen changes;
every number was then checked by eye on frame strips at half-second steps. Times are from **the end of his sentence to
the action being visibly done**. Because Skydive streams your voice, it often starts while you are still talking, so
simple actions can be done at about 0 s. Precision about ±0.3 s. Scripts and raw results: [bench/skydive-video](../bench/skydive-video).

## Blink on the same kinds of actions

`npm run bench:parity` replays the demo's actions on public pages in a dedicated Chrome window through Blink's real
pipeline, timed from the command to done, with automatic checks where possible (tab URL, front app). Three runs; the
last run is after two fixes the benchmark itself exposed. Typed input, so speech is not included: with push-to-talk,
Blink acts on release (0–0.45 s later, near 0 when your words stopped changing before you let go).

| Action in Theo's demo | Skydive (measured from video) | Blink equivalent | Blink (3 runs) | Faster |
| --- | --- | --- | --- | --- |
| "Go to the Twitch tab" | ≈ 0 s (during speech) | "go to the wikipedia tab" | 0.20 – 0.25 s | Skydive, by streaming |
| "Go back to T3 Code" (switch app) | ≈ 0 s (during speech) | "switch to chrome" | 0.01 – 0.16 s | about even |
| "Go back to my Twitch" (via ⌘-Tab) | 1.5 s | "switch to chrome" | 0.01 – 0.16 s | **Blink, ~10x** |
| "Go back to the blog post" | 2.5 s | "go back to the wikipedia tab" | 0.07 – 0.30 s | **Blink, ~10–30x** |
| "Open up things people miss…" (open item) | ≈ 0 s (during speech) | "open the Rudyard Kipling link on this page" | 2.0 – 2.9 s, then **0.24 s** after the fix | about even now |
| "Go to classic.minecraft.net" | ≈ 0 s (during speech) | "in chrome go to example.com" | 0.13 – 0.28 s | about even |
| "Command F for terra on the page" | 4.7 – 6.3 s | "command f for jungle on the page" | 0.82 – 0.96 s (every match boxed) | **Blink, ~5–6x** |
| "Mute the tab and zoom out a little" | 2.4 s | "zoom out" (no mute) | 0.005 – 0.01 s | **Blink** (zoom only) |
| "Make the chat small" | 1.8 s | — | not tested | — |
| "Go back to the other thread" | 1.3 s | — | not tested | — |
| "Find useful messages about T3 code" (+ highlight) | first box 1.0 s, done 3.3 s | "find the parts of this page about the 1967 Disney film and highlight them" | 3.8 – 5.4 s | **Skydive** |
| "Take a look at the GitHub issues" | long, not measurable | "go to the github tab and tell me what the newest issue is about" | 2.6 – 3.5 s, answered | — |
| "Open Excalidraw and draw a self-portrait" | app at ≈ 0 s, drawing 6 s+ | "open a canvas and draw how a web request travels from a browser to a database" | full diagram + gap notes 4.5 – 4.8 s | different medium |
| "Go to Twitter, find posts about Skydive" | started during speech | "search the web for posts about OpenAI Skydive" | 0.03 – 0.06 s (search only) | — |
| "Drag that to the recorded column" | done | — | **not supported** | Skydive |
| Games, CAPTCHAs, ARC-AGI, Minecraft building | attempted, mixed | — | **not supported** (needs vision) | Skydive |

The [saved run](../bench/parity-results.json) recorded 12 commands without an execution error. Seven passed a URL or front-app check. Five had no independent check. The two unsupported tasks are outside the twelve. See the [per-command breakdown](https://use2blink.dev/benchmarks/#results).

## Cost and limits

- Blink: commands on the fast path cost nothing (no model). Claude requests on Haiku 5.5 cost about $0.001–0.005; on
  Sonnet 5.5 (planning, writing, canvas) about $0.02–0.05. A whole bench run costs a few cents.
- Skydive: draws on the ChatGPT plan's weekly allowance: 5 h on Pro $100, 10 h on Pro $200, 25 h on Pro $500, 2.7 h on
  Pro $500 Fastest (OpenAI Help Center, as reported).

## What this historical comparison shows

- Blink recorded shorter times for some tab switches and find-on-page examples. The different input methods, starting states and tasks prevent a general speed ranking.
- Skydive sometimes acted during speech, and it finished the visual highlighting example sooner.
- Next for Blink: act on stable partial speech before you finish (to match Skydive's "done as you finish"), faster
  find-and-highlight without two model calls, drag-and-drop, and a vision fallback for apps with no accessibility tree.

## Robot games: the vision test from Theo's demo

In the demo, Skydive played neal.fun's "I'm Not a Robot" and then a hard handwriting captcha from
[captchastrophe](https://captchastrophe.pcstyle.dev/) ("Handwrite I'm not a robot"), one after the other. Blink got
both as a single command to do at the same time: one helper agent in Chrome, one in Opera GX, windows side by side.
It used window screenshots, a real mouse and Claude Sonnet 5.5. Recorded with `bench/robot-demo.sh`, 16 Dec 2026.

| | Skydive (Theo's demo) | Blink |
| --- | --- | --- |
| neal.fun "I'm Not a Robot" | reached level 6 (tic-tac-toe), with Theo's help on level 5 (rotation) | run 2: levels 1–4 on its own, stuck on level 5 (rotation). Run 3: stuck on level 3 (misread the wiggly text) |
| captchastrophe handwriting | failed, then passed on a retry | run 1 failed (the drawing box ran past the window edge), run 2 failed 2 of 8 forensic checks, run 3 passed first try with all 8 checks ("Verdict: human") |
| Both tasks | one after the other | at the same time, side by side; about 2 min 20 s for the pair |

How the handwriting passes: Blink writes with a single-stroke font, and the pen moves the way hands do. It slows down
in curves following the two-thirds power law (speed ∝ curvature^-⅓), varies its speed by ±40–50%, eases in and out of
every stroke, pauses unevenly between strokes, shakes slightly, and reports positions at a mouse's event rate. The
captcha's forensics are open source, and they were used to check the pen model while it was being built: the speed
profile was tuned until it passed that judge. So treat this pass as "can pass a published human-likeness test", not as
a blind result.

What still loses: puzzles that need fine visual reasoning (tile rotation, distorted text). Skydive watches a live
video stream, while Blink takes a screenshot when it decides to look.
