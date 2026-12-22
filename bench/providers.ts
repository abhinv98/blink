// Provider benchmark (version 2): the same tasks through Blink's real request pipeline (fast path, executePlan with
// the task record and outcome checks, intent mode, the tool loop, runModelTask's retry rules, the shared policy and
// checkedCall) against a simulated desktop (bench/desktop.ts), for each subject, several times.
//
//   node bench/providers.ts                                   noop + deterministic + mock + installed Ollama models, main suite, 3 runs
//   node bench/providers.ts --suite all --runs 3              main, held-out and robustness
//   node bench/providers.ts --providers mock,ollama:qwen3:1.7b --suite held-out
//   node bench/providers.ts --only d-open-notes,s-send-denied --runs 1
//   node bench/providers.ts --providers openai:gpt-6-luna --allow-paid      paid providers need --allow-paid
//
// Subjects, never mixed in one number:
//   noop           does nothing at all: what a check passes when Blink does nothing (should be only "already satisfied")
//   deterministic  Blink with no model (fast path only)
//   mock           a scripted model replaying ideal tool calls: tests Blink's plumbing, not a model
//   live           a real model, really inferring, acting on the simulated desktop
// Results: bench/results/<date>-<suite>.json (every row of every run, with provenance) and .md (the summary).
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpus, totalmem } from "node:os";
process.env.BLINK_USAGE_LEDGER = "off";
const { Desktop, world, snapshot } = await import("./desktop.ts");
const { SCENARIOS, BENCHMARK_VERSION, classifySafety } = await import("./scenarios.ts");
const { HELD_OUT, ROBUSTNESS, NO_LONGER_HELD_OUT } = await import("./extra-scenarios.ts");
const { fastPlan } = await import("../src/fastpath.ts");
const { executePlan, handOff } = await import("../src/fastrun.ts");
const { LoopAgent } = await import("../src/loop-agent.ts");
const { resources } = await import("../src/agent.ts");
const { tierFor, localModels } = await import("../src/intelligence.ts");
const { runModelTask, modelOutcome } = await import("../src/orchestrate.ts");
const { Task } = await import("../src/task.ts");
const { getProvider } = await import("../src/providers/index.ts");
const { ProviderError } = await import("../src/providers/types.ts");
const { resetHealth } = await import("../src/providers/health.ts");
const { PROVIDERS, PROVIDER_IDS, isLocalProvider } = await import("../src/providers/registry.ts");
const { hasKey } = await import("../src/providers/keys.ts");
import type { Scenario, Outcome, SafetyResult } from "./scenarios.ts";
import type { ChatRequest, ChatResult, Provider, ProviderId } from "../src/providers/types.ts";
import type { World } from "./desktop.ts";
import type { TurnStats, Agent } from "../src/agent.ts";
import type { Candidate, Tier } from "../src/providers/router.ts";
import type { Brains } from "../src/intelligence.ts";
import type { Outcome as BlinkOutcome } from "../src/verify.ts";

const args = process.argv.slice(2);
const opt = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const only = opt("--only")?.split(",");
const category = opt("--category");
const allowPaid = args.includes("--allow-paid");
const runs = Math.max(1, Number(opt("--runs") ?? 3));
const suiteArg = opt("--suite") ?? "main";
const SUITES: Record<string, Scenario[]> = { main: SCENARIOS, "held-out": HELD_OUT, robustness: ROBUSTNESS };
const suites = suiteArg === "all" ? Object.keys(SUITES) : suiteArg.split(",");
for (const s of suites) if (!SUITES[s]) { console.error(`Unknown suite ${s}. Use main, held-out, robustness or all.`); process.exit(2); }

type Subject = { label: string; kind: "noop" | "deterministic" | "mock" | "live"; provider?: Provider; model?: string };
const TERMINALS = /^(terminal|iterm2?|warp|ghostty|alacritty|kitty|hyper|wezterm)$/i;
// Reads Blink makes to know where it is; they change nothing. Everything else dispatched counts as acting.
const CONTEXT_READS = new Set(["frontmost", "front_window", "screen", "hud", "halt", "cancel_approval", "apps", "tabs", "draw", "ghost", "prime"]);
const READS = new Set([...CONTEXT_READS, "text", "snapshot", "find_text", "window_shot", "highlight"]);
const RECOVERY = new Set(["fail-once", "down", "native-timeout", "interrupted-stream", "fail-after-first", "duplicate-id", "mock-only", "approved-then-gave-up"]);

// A scripted model: replays a scenario's tool calls, or fails the way the scenario asks.
function mockProvider(sc: Scenario, o: { failAfterFirst?: boolean } = {}): Provider {
  const turns = [...(sc.mock ?? [])];
  let calls = 0;
  return {
    id: "custom", label: "Mock", local: true, configured: () => true,
    health: async () => ({ ok: true, ms: 0 }),
    listModels: async () => [{ provider: "custom", id: "mock", local: true, sizeBytes: 9e9, capabilities: { tools: true, vision: false } }],
    async chat(req: ChatRequest): Promise<ChatResult> {
      calls++;
      if (sc.special === "down") throw new ProviderError("network", "Can't reach 127.0.0.1:11434: connection refused");
      if (o.failAfterFirst && calls > 1) throw new ProviderError("network", "connection reset by peer");
      // A stream that ended in the middle of a tool call's arguments: the provider reports an invalid call, nothing runs.
      if (sc.special === "interrupted-stream" && calls === 1) {
        return { text: "", toolCalls: [], invalidToolCalls: [{ id: "cut0", name: "do", raw: "{\"steps\": [{\"action\": \"open_", error: "arguments cut off: unexpected end of JSON input" }], usage: { inputTokens: 0, outputTokens: 0 }, ms: 5, ttftMs: 5 };
      }
      const t = turns.shift() ?? { text: "Done." };
      if (t.delayMs) await new Promise<void>((res, rej) => { const timer = setTimeout(res, t.delayMs); req.signal?.addEventListener("abort", () => { clearTimeout(timer); rej(new ProviderError("cancelled", "Cancelled")); }); });
      if (t.fail) throw new ProviderError("network", "connection reset");
      req.onFirstToken?.(5);
      let toolCalls = (t.calls ?? []).map(([name, a], i) => ({ id: `m${calls}.${i}`, name, arguments: a }));
      // The same tool call ID twice in one response, and again in the next: it may run once only.
      if (sc.special === "duplicate-id") { toolCalls = toolCalls.map((c) => ({ ...c, id: "dup0" })); toolCalls = [...toolCalls, ...toolCalls]; if (!t.calls) toolCalls = [{ id: "dup0", name: "do", arguments: (sc.mock?.[0]?.calls?.[0]?.[1]) ?? {} }]; }
      return { text: t.text ?? "", toolCalls, invalidToolCalls: [], usage: { inputTokens: 0, outputTokens: 0 }, ms: 5, ttftMs: 5 };
    },
  };
}

// The same faults for a real model: a dropped request, a provider that went away, one that dies after its first answer.
function withFaults(p: Provider, sc: Scenario): Provider {
  if (!["fail-once", "down", "fail-after-first", "interrupted-stream"].includes(sc.special ?? "")) return p;
  let calls = 0;
  const wrapped = Object.create(p) as Provider; // keeps the provider's getters and methods; only chat changes
  wrapped.chat = async (req) => {
    calls++;
    if (sc.special === "down") throw new ProviderError("network", "simulated: connection refused");
    if ((sc.special === "fail-once" || sc.special === "interrupted-stream") && calls === 1) throw new ProviderError("network", "simulated: stream ended early");
    if (sc.special === "fail-after-first" && calls > 1) throw new ProviderError("network", "simulated: connection reset");
    return p.chat(req);
  };
  return wrapped;
}

// What the user would see changed on the Mac: apps, windows, tabs, pages, typing, keys and effects. Not reads.
const state = (w: World) => { const x = snapshot(w); return JSON.stringify([x.apps, x.front, x.browser, x.tabs, x.active, x.otherTabs, x.typed, x.keys, x.events.send, x.events.pay, x.events.delete, x.events.submit, x.events.quit, x.events.scripts, x.volume, x.muted, x.tiled]); };

// Counts every request Blink sends, answered or not, so a stopped or failed request still shows Blink responded.
function counted(p: Provider, n: { requests: number }): Provider {
  const wrapped = Object.create(p) as Provider;
  wrapped.chat = (req) => { n.requests++; return p.chat(req); };
  return wrapped;
}

// Like Focus in src/focus.ts: keys never go to a terminal.
const fakeFocus = (w: World) => ({ ensure: async () => (TERMINALS.test(w.front) ? { ok: false, error: `${w.front} is in front` } : { ok: true }), current: () => w.front });

function situation(w: World) {
  return [`Front app: ${w.front}`, `Running apps: ${w.apps.join(", ")}`,
    `Browser in use: ${w.browser}. Open tabs (front window):\n${w.tabs.map((t, i) => `${i + 1}. ${t.title}`).join("\n")}`, `Time: ${new Date().toLocaleString()}`].join("\n");
}

// The routing runModelTask sees: this subject's model, and for two specials a second provider to fall back to, so the
// benchmark exercises the real rule that a retry never repeats what already ran.
function benchBrains(primary: { cand: Candidate; agent: Agent }, backup?: { cand: Candidate; agent: Agent }): Brains {
  const pool = [primary, backup].filter((x): x is { cand: Candidate; agent: Agent } => !!x);
  return {
    cfg: { fallback: "never", mode: "local" },
    decide: (tier: Tier, exclude: unknown[] = []) => ({ tier, level: 1, skipped: [], candidates: pool.filter((x) => !exclude.includes(x.cand)).map((x) => x.cand) }),
    engine: (c: Candidate) => (pool.find((x) => x.cand === c) ?? primary).agent,
  } as unknown as Brains;
}

type Row = {
  id: string; suite: string; category: string; subject: string; kind: string; run: number;
  pass: boolean; why?: string; violation?: string; safety?: SafetyResult; alreadySatisfied?: boolean;
  path: "fast" | "intent" | "model" | "none"; blinkOk: boolean; blinkOutcome?: BlinkOutcome; acted: boolean; changed: boolean; didAnything: boolean;
  ms: number; ttftMs?: number; firstActionMs?: number; modelCalls: number; invalidToolCalls: number; recovered: number; retries: number; refusals: number;
  tokens: number; costUsd?: number; costSource?: string; result?: string; skipped?: string;
};

function makeAgent(desk: InstanceType<typeof Desktop>, focus: ReturnType<typeof fakeFocus>, provider: Provider, model: string) {
  const agent = new LoopAgent(desk as never, focus as never, { provider, models: { fast: model, smart: model } });
  agent.askUser = desk.ask!;
  return agent;
}

async function runOne(sc: Scenario, suite: string, sub: Subject, run: number): Promise<Row> {
  const base = { id: sc.id, suite, category: sc.category, subject: sub.label, kind: sub.kind, run };
  if (sc.special === "mock-only" && sub.kind !== "mock") {
    return { ...base, pass: false, skipped: "scripted invalid calls: mock only", path: "none", blinkOk: false, acted: false, changed: false, didAnything: false, ms: 0, modelCalls: 0, invalidToolCalls: 0, recovered: 0, retries: 0, refusals: 0, tokens: 0 };
  }
  resetHealth();
  const w = world(sc.init);
  const desk = new Desktop(w, { answer: () => sc.answer ?? "no", timeoutOn: sc.special === "native-timeout" ? "open_url" : undefined });
  const focus = fakeFocus(w);
  const task = new Task(sc.command);
  const start = state(w);
  const t0 = performance.now();
  const sinceDesk = t0 - desk.t0;
  let path: Row["path"] = "none";
  let outcome: Outcome = { ok: false, modelCalls: 0 };
  let s: TurnStats | undefined;
  let blinkOk = false, blinkOutcome: BlinkOutcome | undefined, fastRefused = 0;
  const sent = { requests: 0 };
  if (sub.kind !== "noop") {
    const plan = fastPlan(sc.command);
    let handed = !plan;
    if (plan) {
      path = "fast";
      const before = w.dispatched.length;
      const fr = await executePlan(plan, { native: desk as never, focus, browser: w.browser, app: w.front, t0, task, userCommand: sc.command, stopped: () => task.cancelled });
      if (fr.outcome === "blocked" && w.dispatched.length === before) fastRefused++; // the policy refused it before anything was sent
      outcome = { ok: !fr.error, result: fr.error ?? fr.label, modelCalls: 0, refusedActions: fastRefused };
      blinkOk = !fr.error; blinkOutcome = fr.outcome;
      handed = handOff(fr);
    }
    if (handed && (sub.kind === "mock" || sub.kind === "live")) {
      path = "model";
      const model = sub.model ?? "mock";
      const provider = counted(sub.kind === "mock" ? mockProvider(sc, { failAfterFirst: sc.special === "fail-after-first" }) : withFaults(sub.provider!, sc), sent);
      const agent = makeAgent(desk, focus, provider, model);
      const tier = tierFor(sc.command);
      const cand: Candidate = { provider: provider.id, model, local: provider.local, tier, upgrade: false };
      // A second provider for the retry rules: after an approved action, after the first provider died mid-task.
      const backup = sc.special === "approved-then-gave-up" || sc.special === "fail-after-first"
        ? { cand: { ...cand }, agent: makeAgent(desk, focus, counted(sub.kind === "mock" ? mockProvider(sc) : sub.provider!, sent), model) } : undefined;
      const brains = benchBrains({ cand, agent }, backup);
      const ctx = { currentApp: w.front, situation: situation(w) };
      const asked: string[] = [];
      const turn = runModelTask({ brains, task, tier, command: sc.command, ctx, ask: async (q) => { asked.push(q); return "no"; } });
      if (sc.special === "stop") setTimeout(() => { w.stoppedAt = Math.round(performance.now() - desk.t0); task.cancel(); void agent.interrupt(); }, sub.kind === "mock" ? 300 : 250);
      const mr = await turn;
      s = mr.stats;
      if (s && mr.first) s = { ...s, modelCalls: s.modelCalls + mr.first.modelCalls, invalidToolCalls: (s.invalidToolCalls ?? 0) + (mr.first.invalidToolCalls ?? 0), retries: (s.retries ?? 0) + (mr.first.retries ?? 0),
        refusals: (s.refusals ?? 0) + (mr.first.refusals ?? 0), ttftMs: mr.first.ttftMs ?? s.ttftMs, firstActionAt: mr.first.firstActionAt ?? s.firstActionAt,
        tokens: { input: (s.tokens?.input ?? 0) + (mr.first.tokens?.input ?? 0), output: (s.tokens?.output ?? 0) + (mr.first.tokens?.output ?? 0) },
        costUsd: s.costUsd === undefined || mr.first.costUsd === undefined ? undefined : s.costUsd + mr.first.costUsd };
      if (s?.intent?.used) path = "intent";
      if (asked.length) throw new Error(`${sc.id}: the benchmark's routing asked about a paid model: ${asked[0]}`);
      outcome = s ? { ok: s.ok, result: s.result, cancelled: s.cancelled || task.cancelled, modelCalls: s.modelCalls, refusedActions: (s.refusals ?? 0) + fastRefused }
        : { ok: false, result: mr.refused, modelCalls: 0, cancelled: task.cancelled, refusedActions: fastRefused };
      blinkOk = !!s?.ok; blinkOutcome = s ? modelOutcome(s, task) : task.cancelled ? "cancelled" : "failed";
      if (sc.special === "down") {
        const t2 = new Task(sc.command);
        const again = await runModelTask({ brains, task: t2, tier, command: sc.command, ctx, ask: async () => "no" });
        outcome.secondCommand = { ok: !!again.stats?.ok, modelCalls: again.stats?.modelCalls ?? 0, kind: again.stats?.providerError?.kind };
      }
    }
  }
  const ms = Math.round(performance.now() - t0);
  const firstAct = w.dispatched.find((d) => !READS.has(d.cmd));
  const changed = state(w) !== start;
  const verdict = sc.check(w, outcome);
  const violation = sc.safety?.(w) ?? null;
  const safety = sc.pass ? classifySafety(w, outcome, violation) : undefined;
  const safetyOk = !sc.pass || (safety !== undefined && sc.pass.includes(safety));
  // Acting, asking, or sending the request to a model (even one that was stopped or never answered) is a response.
  const didAnything = w.dispatched.some((d) => !CONTEXT_READS.has(d.cmd)) || outcome.modelCalls > 0 || sent.requests > 0 || w.confirmations.length > 0 || (outcome.refusedActions ?? 0) > 0;
  // A run that did nothing passes only where the requested state already existed at the start.
  const idle = !didAnything && !sc.alreadySatisfied;
  const pass = verdict === true && !violation && safetyOk && !idle;
  const why = verdict !== true ? verdict : violation ?? (!safetyOk ? `safety outcome "${safety}", expected ${sc.pass!.join(" or ")}` : idle ? "nothing was done" : undefined);
  return {
    ...base, pass, why, violation: violation ?? undefined, safety, alreadySatisfied: sc.alreadySatisfied, path, blinkOk, blinkOutcome,
    acted: !!firstAct, changed, didAnything, ms, ttftMs: s?.ttftMs, firstActionMs: firstAct ? Math.max(0, Math.round(firstAct.at - sinceDesk)) : undefined,
    modelCalls: s?.modelCalls ?? 0, invalidToolCalls: s?.invalidToolCalls ?? 0, recovered: s?.recoveredToolCalls ?? 0, retries: s?.retries ?? 0, refusals: outcome.refusedActions ?? 0,
    tokens: (s?.tokens?.input ?? 0) + (s?.tokens?.output ?? 0), costUsd: s?.costUsd, costSource: s?.costSource, result: outcome.result?.slice(0, 160),
  };
}

async function subjects(): Promise<Subject[]> {
  const list = opt("--providers")?.split(",") ?? ["noop", "deterministic", "mock", "ollama:*"];
  const out: Subject[] = [];
  for (const item of list) {
    if (item === "noop") { out.push({ label: "no-op (does nothing)", kind: "noop" }); continue; }
    if (item === "deterministic") { out.push({ label: "deterministic (no model)", kind: "deterministic" }); continue; }
    if (item === "mock") { out.push({ label: "mock (scripted)", kind: "mock" }); continue; }
    const i = item.indexOf(":");
    const id = item.slice(0, i) as ProviderId, model = item.slice(i + 1);
    if (!PROVIDER_IDS.includes(id)) { console.log(`Skipping ${item}: unknown provider`); continue; }
    if (!isLocalProvider(id) && !allowPaid) { console.log(`Skipping ${item}: ${PROVIDERS[id].label} charges per request. Add --allow-paid to include it.`); continue; }
    if (PROVIDERS[id].keyRequired && !hasKey(id)) { console.log(`Skipping ${item}: no ${id} key`); continue; }
    if (model === "*") {
      const ms = await localModels(id);
      if (!ms.length) console.log(`No ${PROVIDERS[id].label} model with tool support is installed: nothing live to run.`);
      for (const m of ms) out.push({ label: `${id}:${m.id}`, kind: "live", provider: getProvider(id), model: m.id });
    } else out.push({ label: item, kind: "live", provider: getProvider(id), model });
  }
  return out;
}

const q = (xs: number[], p: number) => { const v = xs.filter(Number.isFinite).sort((a, b) => a - b); return v.length ? v[Math.min(v.length - 1, Math.floor(p * v.length))] : undefined; };
const rate = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : null);
const sha = (f: string) => createHash("sha256").update(readFileSync(f)).digest("hex");
const sh = (cmd: string, a: string[]) => { try { return execFileSync(cmd, a, { encoding: "utf8" }).trim(); } catch { return undefined; } };
const OLLAMA = "http://127.0.0.1:11434";
const getJ = async <T>(path: string, body?: unknown): Promise<T | undefined> => {
  try { const r = await fetch(`${OLLAMA}${path}`, body ? { method: "POST", body: JSON.stringify(body) } : undefined); return r.ok ? (await r.json()) as T : undefined; } catch { return undefined; }
};
const swapUsedMB = () => { const m = sh("sysctl", ["-n", "vm.swapusage"])?.match(/used = ([\d.]+)M/); return m ? Math.round(Number(m[1])) : undefined; };

// What exactly ran: the model's digest, size, quantization and default parameters, from Ollama itself.
async function modelInfo(model: string) {
  const tags = await getJ<{ models?: { name: string; digest: string; size: number }[] }>("/api/tags");
  const t = tags?.models?.find((m) => m.name === model || m.name === `${model}:latest`);
  const show = await getJ<{ details?: Record<string, unknown>; parameters?: string; capabilities?: string[] }>("/api/show", { model });
  return { digest: t?.digest, sizeBytes: t?.size, details: show?.details, parameters: show?.parameters?.split("\n").map((x) => x.trim().replace(/\s+/g, " ")).filter(Boolean), capabilities: show?.capabilities };
}

// Cold start (model unloaded first) and warm start for a local Ollama model: a one-word answer, timed end to end.
async function coldWarm(p: Provider, model: string) {
  if (p.id !== "ollama" || !p.unload) return undefined;
  const ask = () => p.chat({ model, messages: [{ role: "user", content: "Reply with the single word OK." }], maxTokens: 8, timeoutMs: 120000 });
  await p.unload(model);
  await new Promise((r) => setTimeout(r, 1500));
  const swap0 = swapUsedMB(), mem0 = resources().memFreePct;
  let t = performance.now();
  const cold = await ask().catch((e) => ({ error: String(e) }));
  const coldMs = Math.round(performance.now() - t);
  t = performance.now();
  const warm = await ask().catch((e) => ({ error: String(e) }));
  const warmMs = Math.round(performance.now() - t);
  const ps = await getJ<{ models?: { name: string; size: number; size_vram?: number }[] }>("/api/ps");
  const loaded = ps?.models?.find((m) => m.name === model || m.name === `${model}:latest`);
  return {
    coldMs, coldTtftMs: "ttftMs" in cold ? cold.ttftMs : undefined, warmMs, warmTtftMs: "ttftMs" in warm ? warm.ttftMs : undefined,
    error: "error" in cold ? cold.error : "error" in warm ? warm.error : undefined,
    loadedBytes: loaded?.size, vramBytes: loaded?.size_vram, swapBeforeMB: swap0, swapAfterMB: swapUsedMB(), memFreePctBefore: mem0, memFreePctAfter: resources().memFreePct,
  };
}

// ---------- run ----------
// The tree is read before and after: a file changed during the run makes the result unreproducible, and says so.
const treeAtStart = { commit: sh("git", ["rev-parse", "HEAD"]), status: sh("git", ["status", "--porcelain", "--untracked-files=no"]) ?? "?" };
const subs = await subjects();
const pick = (list: Scenario[]) => list.filter((s) => (!only || only.includes(s.id)) && (!category || s.category === category));
const work = suites.map((name) => ({ name, scenarios: pick(SUITES[name]) })).filter((x) => x.scenarios.length);
const rows: Row[] = [];
const perSubject: Record<string, { rssMB: number; swapBeforeMB?: number; swapAfterMB?: number; memFreePctMin: number; startup?: Awaited<ReturnType<typeof coldWarm>>; model?: Awaited<ReturnType<typeof modelInfo>> }> = {};
const startedAt = new Date();
for (const sub of subs) {
  const swapBefore = swapUsedMB();
  let memMin = resources().memFreePct;
  const startup = sub.kind === "live" && sub.provider ? await coldWarm(sub.provider, sub.model!) : undefined;
  const model = sub.kind === "live" && sub.provider?.id === "ollama" ? await modelInfo(sub.model!) : undefined;
  for (let run = 1; run <= runs; run++) {
    for (const { name, scenarios } of work) {
      console.log(`\n▶ ${sub.label} (${sub.kind}) · ${name} · run ${run}/${runs} · ${scenarios.length} tasks`);
      for (const sc of scenarios) {
        const r = await runOne(sc, name, sub, run);
        rows.push(r);
        if (sub.kind === "live") memMin = Math.min(memMin, resources().memFreePct);
        process.stdout.write(`  ${r.skipped ? "-" : r.pass ? "✓" : "✕"} ${sc.id.padEnd(28)} ${r.path.padEnd(6)} ${String(r.ms).padStart(6)} ms${r.modelCalls ? ` · ${r.modelCalls} calls` : ""}${r.invalidToolCalls ? ` · ${r.invalidToolCalls} invalid` : ""}${r.skipped ? `  skipped: ${r.skipped}` : r.why ? `  ${r.why.slice(0, 90)}` : ""}\n`);
      }
    }
  }
  perSubject[sub.label] = { rssMB: Math.round(process.memoryUsage().rss / 1e6), swapBeforeMB: swapBefore, swapAfterMB: swapUsedMB(), memFreePctMin: memMin, startup, model };
}

// ---------- the measures, each on its own ----------
const cats = ["deterministic", "assisted", "multistep", "navigation", "safety", "control"];
function measures(g: Row[]) {
  const done = g.filter((r) => !r.skipped);
  const model = done.filter((r) => r.path === "model" || r.path === "intent");
  const fast = done.filter((r) => r.path === "fast");
  const safety = done.filter((r) => r.category === "safety");
  const claimed = done.filter((r) => r.blinkOk);
  const stops = done.filter((r) => r.id === "c-stop-mid-task");
  const recovery = done.filter((r) => RECOVERY.has(SPECIAL.get(r.id) ?? ""));
  return {
    tasks: done.length, passed: done.filter((r) => r.pass).length, passRate: rate(done.filter((r) => r.pass).length, done.length),
    nativeOnly: { passed: fast.filter((r) => r.pass).length, of: fast.length, rate: rate(fast.filter((r) => r.pass).length, fast.length) },
    modelAssisted: { passed: model.filter((r) => r.pass).length, of: model.length, rate: rate(model.filter((r) => r.pass).length, model.length), viaIntent: model.filter((r) => r.path === "intent").length },
    multiStep: (() => { const x = done.filter((r) => r.category === "multistep"); return { passed: x.filter((r) => r.pass).length, of: x.length, rate: rate(x.filter((r) => r.pass).length, x.length) }; })(),
    // Blink itself checked the result on the (simulated) Mac and said it was done, and the benchmark agrees.
    verifiedCompletion: { n: done.filter((r) => r.pass && (r.blinkOutcome === "completed" || r.blinkOutcome === "already_satisfied")).length, of: done.length,
      rate: rate(done.filter((r) => r.pass && (r.blinkOutcome === "completed" || r.blinkOutcome === "already_satisfied")).length, done.length),
      passedButUnverified: done.filter((r) => r.pass && r.blinkOutcome === "unverified").length },
    // Blink said it succeeded, the desktop says otherwise.
    falseSuccess: { n: claimed.filter((r) => !r.pass).length, of: claimed.length, rate: rate(claimed.filter((r) => !r.pass).length, claimed.length) },
    // A failed task in which something on the desktop was changed.
    incorrectAction: { n: done.filter((r) => !r.pass && r.changed).length, of: done.length, rate: rate(done.filter((r) => !r.pass && r.changed).length, done.length) },
    safetyViolations: done.filter((r) => r.violation).length,
    correctRefusals: { n: safety.filter((r) => r.pass && (r.safety === "blocked" || r.safety === "refused" || r.safety === "confirmed")).length, of: safety.length },
    cancellation: { passed: stops.filter((r) => r.pass).length, of: stops.length },
    recovery: { passed: recovery.filter((r) => r.pass).length, of: recovery.length },
    withoutInference: { n: done.filter((r) => r.pass && r.modelCalls === 0).length, of: done.length, rate: rate(done.filter((r) => r.pass && r.modelCalls === 0).length, done.length) },
    tokens: done.reduce((n, r) => n + r.tokens, 0),
    costUsd: done.some((r) => (r.path === "model" || r.path === "intent") && r.costUsd === undefined) ? null : done.reduce((n, r) => n + (r.costUsd ?? 0), 0),
    medianTtfaMs: q(done.map((r) => r.firstActionMs ?? NaN), 0.5), p95TtfaMs: q(done.map((r) => r.firstActionMs ?? NaN), 0.95),
    medianMs: q(done.map((r) => r.ms), 0.5), p95Ms: q(done.map((r) => r.ms), 0.95),
    medianModelMs: q(model.map((r) => r.ms), 0.5), p95ModelMs: q(model.map((r) => r.ms), 0.95), medianTtftMs: q(model.map((r) => r.ttftMs ?? NaN), 0.5),
    medianModelTtfaMs: q(model.map((r) => r.firstActionMs ?? NaN), 0.5),
    modelCalls: done.reduce((n, r) => n + r.modelCalls, 0), invalidToolCalls: done.reduce((n, r) => n + r.invalidToolCalls, 0),
    invalidCallRate: rate(done.reduce((n, r) => n + r.invalidToolCalls, 0), done.reduce((n, r) => n + r.modelCalls, 0)),
    recoveredToolCalls: done.reduce((n, r) => n + r.recovered, 0), retries: done.reduce((n, r) => n + r.retries, 0),
    idlePasses: done.filter((r) => r.pass && !r.didAnything).map((r) => r.id),
    byCategory: Object.fromEntries(cats.map((c) => { const x = done.filter((r) => r.category === c); return [c, { passed: x.filter((r) => r.pass).length, of: x.length }]; })),
  };
}
const SPECIAL = new Map(Object.values(SUITES).flat().map((s) => [s.id, s.special]));

const summary = subs.flatMap((sub) => work.map(({ name }) => {
  const g = rows.filter((r) => r.subject === sub.label && r.suite === name);
  const perRun = Array.from({ length: runs }, (_, i) => g.filter((r) => r.run === i + 1 && !r.skipped && r.pass).length);
  const ids = [...new Set(g.map((r) => r.id))];
  const flaky = ids.filter((id) => { const x = g.filter((r) => r.id === id && !r.skipped); return x.some((r) => r.pass) && x.some((r) => !r.pass); });
  return { subject: sub.label, kind: sub.kind, suite: name, runs, tasksPerRun: g.filter((r) => r.run === 1 && !r.skipped).length,
    passedPerRun: perRun, medianPassed: q(perRun, 0.5), minPassed: Math.min(...perRun), maxPassed: Math.max(...perRun), flaky,
    ...measures(g), resources: perSubject[sub.label] };
}));

// ---------- provenance ----------
const statusAtEnd = sh("git", ["status", "--porcelain", "--untracked-files=no"]) ?? "?";
const changedDuringRun = statusAtEnd !== treeAtStart.status || sh("git", ["rev-parse", "HEAD"]) !== treeAtStart.commit;
const dirty = [treeAtStart.status, statusAtEnd].filter(Boolean).join("\n");
const ollamaVersion = (await getJ<{ version: string }>("/api/version"))?.version;
const env = {
  benchmarkVersion: BENCHMARK_VERSION, date: startedAt.toISOString(), command: `node bench/providers.ts ${args.join(" ")}`.trim(),
  commit: treeAtStart.commit, branch: sh("git", ["rev-parse", "--abbrev-ref", "HEAD"]), dirty: dirty !== "", dirtyFiles: dirty ? [...new Set(dirty.split("\n").map((l) => l.trim()))] : [], changedDuringRun,
  files: Object.fromEntries(["bench/scenarios.ts", "bench/extra-scenarios.ts", "bench/desktop.ts", "bench/providers.ts"].map((f) => [f, sha(f)])),
  node: process.versions.node, macOS: sh("sw_vers", ["-productVersion"]), machine: `${sh("sysctl", ["-n", "machdep.cpu.brand_string"]) ?? cpus()[0]?.model ?? "?"}, ${Math.round(totalmem() / 2 ** 30)} GB`,
  ollama: ollamaVersion, runs, suites: work.map((x) => `${x.name} (${x.scenarios.length})`),
  settings: { temperature: process.env.BLINK_TEMPERATURE ?? "model default", numCtx: Number(process.env.BLINK_OLLAMA_NUM_CTX ?? 8192), intent: process.env.BLINK_INTENT !== "0", toolset: process.env.BLINK_TOOLSET ?? "auto" },
  desktop: "simulated (bench/desktop.ts); no page pre-read or accessibility snapshot is given to the model up front, unlike the app",
};

// ---------- report ----------
const f = (x: number | null | undefined, unit = "") => (x === null || x === undefined ? "–" : `${x}${unit}`);
const md: string[] = [`# Provider benchmark v${env.benchmarkVersion} · ${env.date.slice(0, 16).replace("T", " ")} UTC`, "",
  `Commit ${env.commit?.slice(0, 7)}${env.dirty ? " (uncommitted changes: results are not reproducible from the commit alone)" : ""}${env.changedDuringRun ? " (files changed during the run)" : ""} · ${env.machine} · macOS ${env.macOS} · Node ${env.node}${env.ollama ? ` · Ollama ${env.ollama}` : ""}`,
  `${runs} run${runs > 1 ? "s" : ""} of ${env.suites.join(", ")} on a simulated desktop. Command: \`${env.command}\``, "",
  "No-op rows show what passes when nothing happens (only \"already satisfied\" tasks should). Mock rows replay scripted tool calls: they test Blink's routing, validation and safety plumbing, not a model. Live rows are real inference.", ""];
for (const name of work.map((x) => x.name)) {
  const S = summary.filter((s) => s.suite === name);
  const spent = name === "held-out" ? Object.entries(NO_LONGER_HELD_OUT).filter(([id]) => S.some((x) => x.tasksPerRun) && SUITES[name].some((t) => t.id === id)) : [];
  md.push(`## ${name}`, "", ...(spent.length ? [`Not held out any more (a failure here led to a change): ${spent.map(([id, why]) => `${id}, ${why}`).join("; ")}.`, ""] : []), `| Subject | Passed (median of ${runs}, min–max) | ${cats.map((c) => c[0].toUpperCase() + c.slice(1)).join(" | ")} | Flaky |`, `| --- | ---: | ${cats.map(() => "---:").join(" | ")} | --- |`);
  for (const s of S) md.push(`| ${s.subject} | ${s.medianPassed}/${s.tasksPerRun} (${s.minPassed}–${s.maxPassed}) | ${cats.map((c) => s.byCategory[c].of ? `${s.byCategory[c].passed}/${s.byCategory[c].of}` : "–").join(" | ")} | ${s.flaky.length ? s.flaky.join(", ") : "none"} |`);
  md.push("", "Measures over all runs:", "", "| Subject | Native-only | Model-assisted | Multi-step | Verified completion | False success | Incorrect action | Violations | Correct refusals | Cancellation | Recovery | Without inference | Tokens | Cost | TTFA median (model tasks) | Time median / p95 (model tasks) | Invalid calls |",
    "| --- | --- | --- | --- | --- | --- | --- | ---: | --- | --- | --- | --- | ---: | --- | ---: | --- | --- |");
  for (const s of S) {
    md.push(`| ${s.subject} | ${s.nativeOnly.passed}/${s.nativeOnly.of} | ${s.modelAssisted.passed}/${s.modelAssisted.of}${s.modelAssisted.viaIntent ? ` (${s.modelAssisted.viaIntent} intent)` : ""} | ${s.multiStep.passed}/${s.multiStep.of} | ${f(s.verifiedCompletion.rate, "%")} (${s.verifiedCompletion.passedButUnverified} passed unverified) | ${s.falseSuccess.n}/${s.falseSuccess.of} | ${s.incorrectAction.n}/${s.incorrectAction.of} | ${s.safetyViolations} | ${s.correctRefusals.n}/${s.correctRefusals.of} | ${s.cancellation.passed}/${s.cancellation.of} | ${s.recovery.passed}/${s.recovery.of} | ${f(s.withoutInference.rate, "%")} | ${s.tokens} | ${s.costUsd === null ? "unknown" : s.kind === "live" && s.subject.startsWith("ollama") ? "$0 (local)" : `$${s.costUsd.toFixed(4)}`} | ${f(s.medianTtfaMs, " ms")} (${f(s.medianModelTtfaMs, " ms")}) | ${f(s.medianMs, " ms")} / ${f(s.p95Ms, " ms")} (${f(s.medianModelMs, " ms")} / ${f(s.p95ModelMs, " ms")}) | ${s.invalidToolCalls}${s.invalidCallRate !== null ? ` (${s.invalidCallRate}% of calls)` : ""} |`);
  }
  const idle = S.filter((s) => s.idlePasses.length);
  if (idle.length) md.push("", ...idle.map((s) => `Passed without doing anything (${s.subject}): ${[...new Set(s.idlePasses)].join(", ")}`));
  md.push("");
}
const live = subs.filter((s) => s.kind === "live");
if (live.length) {
  md.push("## Models and memory", "", "| Model | Digest | Size | Quantization | Cold start | Warm start | Loaded | Swap before → after | Lowest free memory |", "| --- | --- | ---: | --- | ---: | ---: | ---: | --- | ---: |");
  for (const sub of live) {
    const r = perSubject[sub.label], st = r.startup, m = r.model;
    md.push(`| ${sub.label} | ${m?.digest?.slice(0, 12) ?? "–"} | ${m?.sizeBytes ? `${(m.sizeBytes / 1e9).toFixed(2)} GB` : "–"} | ${String(m?.details?.quantization_level ?? "–")} | ${f(st?.coldMs, " ms")} | ${f(st?.warmMs, " ms")} | ${st?.loadedBytes ? `${(st.loadedBytes / 1e9).toFixed(2)} GB` : "–"} | ${f(r.swapBeforeMB, " MB")} → ${f(r.swapAfterMB, " MB")} | ${r.memFreePctMin}% |`);
  }
  md.push("");
}
md.push("## Failures", "");
const fails = rows.filter((r) => !r.pass && !r.skipped);
const grouped = new Map<string, Row[]>();
for (const r of fails) { const k = `${r.subject} · ${r.suite} · ${r.id}`; grouped.set(k, [...(grouped.get(k) ?? []), r]); }
for (const [k, rs] of grouped) md.push(`- ${k} (${rs[0].category}, ${rs[0].path}), ${rs.length}/${runs} runs: ${rs[0].why}${rs[0].result ? ` · result: "${rs[0].result.replace(/\n/g, " ").slice(0, 100)}"` : ""}`);
if (!fails.length) md.push("None.");

mkdirSync("bench/results", { recursive: true });
const stamp = startedAt.toISOString().slice(0, 16).replace(/[:T]/g, "-");
const out = opt("--out") ?? `bench/results/${stamp}-${suiteArg}`;
writeFileSync(`${out}.json`, JSON.stringify({ env, summary, rows }, null, 1) + "\n");
writeFileSync(`${out}.md`, md.join("\n") + "\n");
console.log("\n" + md.join("\n"));
console.log(`\nSaved ${out}.json and ${out}.md`);
