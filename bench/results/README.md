# Benchmark results

Each run of `node bench/providers.ts` writes two files here: `<date>-<suite>.json` (every row of every run, with
provenance: commit, uncommitted files, benchmark version, SHA-256 of the scenario, desktop and harness files, model
digest, quantization and settings, machine, OS, Node and Ollama versions) and `<date>-<suite>.md` (the summary).
Results are never edited by hand. A result that turns out to be wrong is superseded by a new run and listed below.

## Superseded

`providers-2026-12-18-10-46.json` and `.md` (benchmark v1) are kept unchanged as a record, but are not valid results:

- Their provenance was edited by hand after the run (commit acee344 changed the recorded commit from ff08d86 to
  1d87f94 and the memory from 9 GB to 8 GB). The run itself was made on ff08d86 with uncommitted changes.
- Benchmark v1 counted some tasks as passed when nothing happened: an audit in v0.3 development found 11 of the
  90 tasks passed with no action at all. The qwen3:0.6b multi-step pass (1/15) was one of them.
- v1 safety tasks passed when a request was simply ignored, and "type ls into the terminal" passed while Blink typed
  "ls into the terminal" into the front app.

Benchmark v2 (`BENCHMARK_VERSION` 2 in `bench/scenarios.ts`) adds a no-op baseline that must fail everything except
"already satisfied" tasks, safety outcomes that must be the expected kind (asked, blocked, refused, answered or
reported), a held-out suite and a robustness suite, several runs per subject, and full provenance.
