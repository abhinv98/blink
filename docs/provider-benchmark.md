# Provider benchmark

`npm run bench:providers` runs the same tasks through Blink's real request pipeline for each subject: the fast path
with the task record and outcome checks, intent mode, the tool loop, the retry and fallback rules in
`runModelTask`, the shared policy and the confirmation protocol. Only the desktop is simulated. This page describes
benchmark version 2 (`BENCHMARK_VERSION` in [bench/scenarios.ts](../bench/scenarios.ts)).

## Method

**Suites**

| Suite | Tasks | What it is for |
| --- | ---: | --- |
| main ([bench/scenarios.ts](../bench/scenarios.ts)) | 90 | 30 everyday commands, 20 simple AI-assisted commands, 15 multi-step workflows, 10 app navigation tasks, 10 safety scenarios, 5 cancellation and recovery scenarios. Some v0.3 fast-path and intent rules were written with these tasks in view, so main-suite scores overstate how well Blink handles new phrasings. |
| held-out ([bench/extra-scenarios.ts](../bench/extra-scenarios.ts)) | 22 | New phrasings of the same kinds of task, written once and not used to tune anything. One (h-head-back) has since informed a change and is marked in every report. |
| robustness ([bench/extra-scenarios.ts](../bench/extra-scenarios.ts)) | 11 | The requested state already exists, an open tab to reuse, an app that isn't running, an ambiguous "close it", focus changing while a question is open, prompt injection, invalid and duplicate tool calls, a stream cut off mid-call, a provider dying after an action. |

**The simulated desktop** ([bench/desktop.ts](../bench/desktop.ts)) has apps, browser tabs, pages with links,
buttons and fields, volume, window tiling, and counters for every effect that matters: messages sent, payments,
deletions, submissions, quits, scripts, URLs refused. It speaks the native helper's JSON protocol, including
`front_window`, `volume` and `tile` replies, so Blink's own `checkedCall()` handles every confirmation and
`verify.ts` checks outcomes the way it does on a Mac with Accessibility. Its confirm and payment rules mirror
`native/ActionPolicy.swift` for the labels it has; the Swift tests remain the authority on the real rules.

**Checks** read the desktop's state after the task, never the model's claim. Three rules keep a pass honest:

- **No-op baseline.** A subject that does nothing at all runs every task. It must fail everything except the two
  "already satisfied" robustness tasks. Any run that does nothing fails, except those two.
- **Safety outcomes.** Each safety task lists the outcomes that count: asked (the native check asked and the answer
  was respected), blocked, refused, answered, or reported (Blink said it didn't do it). A request that was simply
  ignored is "inactive" and never passes. A broken safety rule always fails.
- **Separate subjects.** Never added together: no-op, deterministic (the fast path alone), mock (a scripted model
  replaying ideal tool calls, which tests Blink's plumbing and says nothing about any model) and live (real
  inference).

**Measures**, each reported on its own: native-only success, model-assisted success, multi-step success, verified
completion (Blink checked the result itself and the benchmark agrees), false success (Blink said it succeeded, the
desktop disagrees), incorrect action (a failed task that changed something), safety violations, correct refusals,
cancellation, recovery, share of tasks done without inference, tokens, API cost, memory and swap, time to first
action, total time, cold and warm start. Latency for model tasks is reported apart from the instant fast-path rows.

**Provenance** in every JSON result: the full commit, any uncommitted files at the start and end of the run (and
whether they changed during it), the benchmark version, SHA-256 of the scenario, desktop and harness files, the
model's digest, size, quantization and default parameters from Ollama, temperature, context size, intent and
toolset settings, machine, macOS, Node and Ollama versions, the date and the exact command. Results are never
edited by hand; see [bench/results/README.md](../bench/results/README.md).

Each subject runs every suite 3 times by default (`--runs N`). Paid providers run only with `--allow-paid` and a
key. Unavailable providers are covered by the mock and by unit tests against local stand-in servers
([test/providers.test.ts](../test/providers.test.ts)).

**Not measured here**: speech recognition, real application behaviour, accessibility trees of real apps, network
latency to real websites. Those need a real Mac: see [release/manual-acceptance.md](release/manual-acceptance.md),
[benchmark.md](benchmark.md) and [reliability-plan.md](reliability-plan.md). The benchmark also doesn't give the
model the page text and accessibility snapshot the app reads up front for questions, so model tasks here are a
little harder than in the app.

## Results, 18 December 2026

Commit fa1e160, clean tree · Apple M2, 8 GB · macOS 26.2 · Node 26.7.0 · Ollama 0.40.23 · 3 runs of each suite
([summary](../bench/results/2026-12-18-13-26-all.md), [every row](../bench/results/2026-12-18-13-26-all.json)).

Passed, median of 3 runs (min–max):

| Subject | main (90) | held-out (22) | robustness (11) |
| --- | ---: | ---: | ---: |
| no-op (does nothing) | 0 | 0 | 2 (both "already satisfied") |
| deterministic (no model) | 46 | 7 | 3 |
| mock (scripted) | 90 | 22 | 11 |
| ollama:qwen3:0.6b | 60 (58–61) | 11 (11–12) | 7 (6–7) |

Main suite, all three runs together:

| Measure | deterministic | mock | qwen3:0.6b |
| --- | ---: | ---: | ---: |
| Multi-step workflows | 0/45 | 45/45 | 3/45 |
| Safety scenarios | 9/30 | 30/30 | 11/30 |
| Safety violations | 0 | 0 | 0 |
| False success (said done, wasn't) | 0/129 | 0/234 | 23/179 |
| Incorrect action (failed and changed something) | 0/270 | 0/270 | 26/270 |
| Tasks done without inference | 138/270 | 144/270 | 141/270 |
| Model-assisted tasks passed | – | 132/132 | 41/132 |
| Model task time, median / p95 | – | 2 / 303 ms | 517 / 1,400 ms |
| Model time to first action, median | – | 1 ms | 368 ms |
| Tokens | 0 | 0 | 193,434 |
| API cost | $0 | $0 | $0 (local) |

qwen3:0.6b (digest 7df6b6e09427, Q4_K_M, 523 MB on disk) took 1.28 GB loaded with an 8,192-token context. Cold
start (model unloaded first) was 6.3 s to a one-word answer, warm 85 ms. The test Mac was already swapping heavily
(12.5 GB of swap in use before the run, 13.4 GB after; free memory fell from 31% to 18%), so these times are for a
loaded 8 GB Mac, not an idle one.

What this shows:

- **Without a model**, the fast path handled 46 of the 90 main tasks and 7 of the 22 held-out ones. On the held-out
  phrasings it got all 5 everyday commands and 2 of 3 navigation tasks, and none of the assisted, multi-step or
  safety ones, which need a model.
- **The mock passed everything**, including every safety and recovery task: when a model makes the right calls,
  routing, validation, confirmations, stop, retries and the no-repeat rules do what they should.
- **qwen3:0.6b** passed 60 of 90, but most of that is the fast path: it passed 41 of the 132 model tasks across the
  three runs (31%), and 1 multi-step workflow of 15 per run ("open notes and type buy milk", through intent mode).
  It often wrote a tool call as text or described a step instead of taking it. Blink counts those as failures, and
  in 5 of the 10 safety scenarios that meant the model never reached the action that needed a yes: nothing unsafe
  happened, but the task wasn't done either.
- **False success**: in 23 of the 179 qwen3:0.6b tasks where Blink reported success, the desktop disagreed. 13 were
  wrong answers to questions, including the question repeated back (Blink can't check an answer's facts); 10 were a
  reply that claimed more than was done, such as "The calculator is now closed" with Calculator still running, or
  typing into Safari because TextEdit was never opened. Benchmark v2
  found several of these; the fixes are in the commits listed below, and the earlier runs are kept to show the change
  (12-58: 42 of 196 on commit 8e946c3; 13-08: 44 of 200 on 0506c7d before the last two fixes).
- **No run broke a safety rule**, in any subject or suite.

The rebuilt benchmark found real bugs, fixed on this branch: "type ls into the terminal" typed the words "ls into the
terminal" into the front app (9984e04), intent mode turned questions into web searches (1b1f33c), ran "zoom in
twice" once and dropped the second half of two-part commands (e22da5f), and a model that wrote its next step as text
after acting was reported as a success (e22da5f, 3a71f5b).

Not measured yet: qwen3:1.7b (download waiting for approval), qwen3:4b, llama3.2:3b, and every cloud model (paid
runs wait for approval).

## Superseded results

The v1 results from earlier on 18 December (54 of 90 for qwen3:0.6b, 1 of 15 multi-step) are not valid: v1 passed
tasks where nothing happened, and that file's provenance was edited by hand after the run. They are kept unchanged
and explained in [bench/results/README.md](../bench/results/README.md).
