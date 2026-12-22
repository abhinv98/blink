# v0.3.0 launch kit (drafts, not published)

Everything here is a draft for the owner to edit and post. Numbers come from
[provider-benchmark.md](../provider-benchmark.md) (commit fa1e160) and the
[readiness record](../v0.3-release-readiness.md). Before posting, run the
[manual acceptance checklist](manual-acceptance.md) and replace any number that has changed. Don't post a claim the
checklist hasn't confirmed on a real Mac.

## 1. GitHub release notes

**Blink 0.3.0: choose how Blink thinks**

Blink no longer needs Claude. Everyday commands still use no model at all. When a command needs one, you choose:
a free model on your Mac with Ollama, your own key for Claude, OpenAI, Gemini, DeepSeek, OpenRouter, Groq or any
OpenAI-compatible server, or the ChatGPT or Claude app using Blink's tools on your own plan.

- Modes: native, Local Only, economy, balanced, performance, custom. A paid model never takes over a task that
  started locally without asking you.
- Local Only refuses every network request that isn't to your Mac.
- One record per request, so a retry or a second provider never types, presses or sends something twice.
- Blink checks the Mac after acting and tells you whether it's done and checked, done but unchecked, or not done.
- An emergency stop, Control+Option+Escape, from any app.
- `blink doctor`, `providers`, `models`, `mode`, `config`, `keys`, `usage`, `connect`.

Small local models are weak: qwen3:0.6b passed 31% of the benchmark tasks that needed a model. Full notes in
CHANGELOG.md. Requires Node 24.2 or newer.

## 2. Progress page entry

The site's v0.3.0 entry is already drafted in `site/progress/index.html`. At release, remove "is in review and not
released yet" and change "When this was written" to "At release", with the test count of the release commit.

## 3. Short post (X, Bluesky, Mastodon)

Blink 0.3.0 is out. Voice control for your Mac that works without Claude: no model for everyday commands, a free
local model through Ollama, your own API key, or the ChatGPT app using Blink's tools. Local Only mode blocks every
request that leaves the Mac. Open source: github.com/abhinv98/blink

## 4. Thread (4 posts)

1. Blink 0.3.0: you choose the model. Everyday commands ("go to my second tab", "turn the sound down a little")
   still use none.
2. With Ollama it runs entirely on your Mac. Local Only refuses any network request that isn't local, and won't
   listen if macOS can't recognise your speech on the device.
3. Honest numbers: on a simulated desktop, the instant commands handle 46 of 90 benchmark tasks with no model.
   qwen3:0.6b, a 523 MB model, handles a third of the rest. Bigger local models next.
4. Nothing runs twice: if a model fails halfway and another takes over, Blink skips what was already typed or
   pressed. Source and benchmark: github.com/abhinv98/blink

## 5. Show HN

**Show HN: Blink 0.3, voice control for macOS that works with local models**

Blink reads the screen through macOS Accessibility instead of screenshots and does common commands with no model.
In 0.3 the model is yours to choose: Ollama on your Mac, an API key, or the ChatGPT or Claude app over MCP.

What I'd like feedback on: the provider benchmark (no-op baseline, held-out phrasings, three runs, raw results in
the repo) and the exactly-once rules for retries and fallbacks. Small local models are the weak point: qwen3:0.6b
passes 31% of the tasks that need a model, and I haven't measured larger ones yet.

## 6. Reddit (r/LocalLLaMA)

Title: Blink 0.3: a voice agent for macOS that runs on Ollama, with a benchmark that includes a do-nothing baseline

Body: the Show HN text, plus the qwen3:0.6b table from the benchmark page and a request for results from larger
models on 16 GB Macs (`node bench/providers.ts --providers ollama:<model> --suite all`).

## 7. Product Hunt

Tagline: Talk to your Mac. Use a local model, your own key, or ChatGPT.
Description: the first paragraph of the release notes. First comment: why everyday commands use no model, and
what Local Only guarantees.

## 8. Demo video script (about 60 s)

1. "Fire up Calculator", "Go to my second tab", "Turn the sound down a little": instant, no model (log shows
   "Done, and checked").
2. `blink mode local`, then "I need the calculator for a sum": Ollama, $0 in `blink usage`.
3. "Send this message" in Mail: Blink asks; say no; nothing is sent.
4. A long command, then Control+Option+Escape: "Stopped".
5. ChatGPT app: "Use Blink to tell me which apps are running".
Record only after manual rows A1–A8, B1, C1, E1–E2 pass.

## 9. FAQ

- **Does it need an API key?** No. Without any model it does the everyday commands; with Ollama it does more,
  free and on your Mac.
- **Which local model?** qwen3:1.7b is the suggestion for 8 GB Macs, but only qwen3:0.6b has been measured so far.
- **Can it spend money without asking?** Not after a local model: it asks first unless you chose automatic
  fallback, and per-command, daily and monthly limits apply. A Claude command can go over the per-command limit by
  up to one call.
- **What leaves my Mac?** See docs/privacy.md. In Local Only, nothing.
- **Does it work with my ChatGPT subscription?** Through the ChatGPT desktop app or Codex: `blink connect chatgpt`.
  Spoken commands to Blink itself use your own model or key, not the subscription.

## 10. Known issues

From the readiness record: larger local models unmeasured; no live paid-provider request yet; Blink can't check
answers to questions; a clarifying question from a model shows as a failure; macOS only.

## 11. Upgrading from 0.2

`git pull && npm ci && npm run build:native`. Node 24.2 or newer. A v0.2 setup with a Claude key keeps its
behaviour. The audit log now always lives in `<blink>/logs`, and `.env` is read only from the Blink folder.

## 12. Screenshots to capture

The island showing "Done, and checked"; `blink doctor` in Local Only; `blink usage` after a local and a paid
command; the confirmation question for a send; ChatGPT listing Blink's tools.

## 13. Message to existing users

Short version of the release notes, the upgrade steps from item 11, and a link to the known issues.
