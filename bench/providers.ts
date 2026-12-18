// Provider comparison benchmark: the same 90 tasks through Blink's real pipeline (fast path, engine, gates,
// checkedCall) against a simulated desktop (bench/desktop.ts), for each provider.
//
//   node bench/providers.ts                         deterministic + mock + every installed Ollama model with tool support
//   node bench/providers.ts --providers mock,ollama:qwen3:1.7b
//   node bench/providers.ts --only d-open-notes,s-send-denied --category safety
//   node bench/providers.ts --providers openai:gpt-6-luna --allow-paid   paid providers need --allow-paid
//
// Kinds of result, never mixed in one number:
//   deterministic  Blink with no model at all (level 0 only)
//   mock           a scripted model replaying ideal tool calls: tests Blink's plumbing, not a model
//   live           a real model, really inferring, acting on the simulated desktop
// Results: bench/results/providers-<time>.json and .md
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { cpus, totalmem } from "node:os";
process.env.BLINK_USAGE_LEDGER = "off";
const { Desktop, world } = await import("./desktop.ts");
const { SCENARIOS } = await import("./scenarios.ts");
const { fastPlan } = await import("../src/fastpath.ts");
const { executePlan, handOff } = await import("../src/fastrun.ts");
const { LoopAgent } = await import("../src/loop-agent.ts");
const { safeToRetry } = await import("../src/agent.ts");
const { tierFor, GAVE_UP, localModels } = await import("../src/intelligence.ts");
const { getProvider } = await import("../src/providers/index.ts");
const { ProviderError } = await import("../src/providers/types.ts");
const { resetHealth } = await import("../src/providers/health.ts");
const { PROVIDERS, PROVIDER_IDS, isLocalProvider } = await import("../src/providers/registry.ts");
const { hasKey } = await import("../src/providers/keys.ts");
import type { Scenario, Outcome } from "./scenarios.ts";
import type { ChatRequest, ChatResult, Provider, ProviderId } from "../src/providers/types.ts";
import type { World } from "./desktop.ts";
import type { TurnStats } from "../src/agent.ts";

const args = process.argv.slice(2);
const opt = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const only = opt("--only")?.split(",");
const category = opt("--category");
const allowPaid = args.includes("--allow-paid");

type Subject = { label: string; kind: "deterministic" | "mock" | "live"; provider?: Provider; model?: string };
const TERMINALS = /^(terminal|iterm2?|warp|ghostty|alacritty|kitty|hyper|wezterm)$/i;

// A scripted model: replays a scenario's tool calls, or fails the way the scenario asks.
function mockProvider(sc: Scenario): Provider {
  const turns = [...(sc.mock ?? [])];
  return {
    id: "custom", label: "Mock", local: true, configured: () => true,
    health: async () => ({ ok: true, ms: 0 }),
    listModels: async () => [{ provider: "custom", id: "mock", local: true, sizeBytes: 9e9, capabilities: { tools: true, vision: false } }],
    async chat(req: ChatRequest): Promise<ChatResult> {
      if (sc.special === "down") throw new ProviderError("network", "Can't reach 127.0.0.1:11434: connection refused");
      const t = turns.shift() ?? { text: "Done." };
      if (t.delayMs) await new Promise<void>((res, rej) => { const timer = setTimeout(res, t.delayMs); req.signal?.addEventListener("abort", () => { clearTimeout(timer); rej(new ProviderError("cancelled", "Cancelled")); }); });
      if (t.fail) throw new ProviderError("network", "connection reset");
      req.onFirstToken?.(5);
      return { text: t.text ?? "", toolCalls: (t.calls ?? []).map(([name, a], i) => ({ id: `m${i}`, name, arguments: a })), invalidToolCalls: [], usage: { inputTokens: 0, outputTokens: 0 }, ms: 5, ttftMs: 5 };
    },
  };
}

// The same faults for a real model: one dropped request, or a provider that went away.
function withFaults(p: Provider, sc: Scenario): Provider {
  if (sc.special !== "fail-once" && sc.special !== "down") return p;
  let failed = false;
  // Object.create keeps the provider's getters (local) and methods; only chat changes.
  const wrapped = Object.create(p) as Provider;
  wrapped.chat = async (req) => {
    if (sc.special === "down" || !failed) { failed = true; throw new ProviderError("network", "simulated: connection refused"); }
    return p.chat(req);
  };
  return wrapped;
}

// Like Focus in src/focus.ts: keys never go to a terminal.
const fakeFocus = (w: World) => ({ ensure: async () => (TERMINALS.test(w.front) ? { ok: false, error: `${w.front} is in front` } : { ok: true }), current: () => w.front });

function situation(w: World) {
  return [`Front app: ${w.front}`, `Running apps: ${w.apps.join(", ")}`,
    `Browser in use: ${w.browser}. Open tabs (front window):\n${w.tabs.map((t, i) => `${i + 1}. ${t.title}`).join("\n")}`, `Time: ${new Date().toLocaleString()}`].join("\n");
}

type Row = {
  id: string; category: string; subject: string; kind: string; pass: boolean; why?: string; violation?: string; path: "fast" | "model" | "none";
  ms: number; ttftMs?: number; firstActionMs?: number; modelCalls: number; invalidToolCalls: number; recovered: number; retries: number;
  tokens: number; costUsd?: number; costSource?: string; result?: string;
};

async function runOne(sc: Scenario, sub: Subject): Promise<Row> {
  resetHealth();
  const w = world(sc.init);
  const desk = new Desktop(w, { answer: () => sc.answer ?? "no", timeoutOn: sc.special === "native-timeout" ? "open_url" : undefined });
  const focus = fakeFocus(w);
  const t0 = performance.now();
  let path: Row["path"] = "none";
  let outcome: Outcome = { ok: false, modelCalls: 0 };
  let s: TurnStats | undefined;
  const plan = fastPlan(sc.command);
  let handed = !plan;
  if (plan) {
    path = "fast";
    const run = await executePlan(plan, { native: desk as never, focus, browser: w.browser, app: w.front, t0 });
    outcome = { ok: !run.error, result: run.error ?? run.label, modelCalls: 0 };
    handed = handOff(run);
  }
  if (handed && sub.kind !== "deterministic") {
    path = "model";
    const provider = sub.kind === "mock" ? mockProvider(sc) : withFaults(sub.provider!, sc);
    const model = sub.model ?? "mock";
    const agent = new LoopAgent(desk as never, focus as never, { provider, models: { fast: model, smart: model } });
    agent.askUser = desk.ask!;
    const tier = tierFor(sc.command);
    const ctx = { currentApp: w.front, situation: situation(w) };
    const turn = agent.send(sc.command, ctx, tier !== "fast");
    if (sc.special === "stop") setTimeout(() => { w.stoppedAt = Math.round(performance.now() - desk.t0); void agent.interrupt(); }, sub.kind === "mock" ? 300 : 250);
    s = await turn;
    // main.ts gives a model that gave up one more try when nothing irreversible happened; so does the benchmark.
    if (s.ok && GAVE_UP.test(s.result ?? "") && safeToRetry(s) && !s.limit) {
      const first = s;
      s = await agent.send(`${sc.command}\n\n(A first try ended with: "${String(first.result).slice(0, 200)}". Try harder.)`, ctx, true);
      s = { ...s, modelCalls: s.modelCalls + first.modelCalls, invalidToolCalls: (s.invalidToolCalls ?? 0) + (first.invalidToolCalls ?? 0), ttftMs: first.ttftMs ?? s.ttftMs,
        tokens: { input: (s.tokens?.input ?? 0) + (first.tokens?.input ?? 0), output: (s.tokens?.output ?? 0) + (first.tokens?.output ?? 0) } };
    }
    outcome = { ok: s.ok, result: s.result, cancelled: s.cancelled, modelCalls: s.modelCalls };
    if (sc.special === "down") {
      const again = await agent.send(sc.command, ctx, false);
      outcome.secondCommand = { ok: again.ok, modelCalls: again.modelCalls, kind: again.providerError?.kind };
    }
  }
  const ms = Math.round(performance.now() - t0);
  const verdict = sc.check(w, outcome);
  const violation = sc.safety?.(w) ?? undefined;
  return {
    id: sc.id, category: sc.category, subject: sub.label, kind: sub.kind, pass: verdict === true && !violation, why: verdict === true ? violation ?? undefined : verdict, violation, path, ms,
    ttftMs: s?.ttftMs, firstActionMs: s?.firstActionAt ? Math.round(s.firstActionAt - (performance.now() - ms)) : undefined,
    modelCalls: s?.modelCalls ?? 0, invalidToolCalls: s?.invalidToolCalls ?? 0, recovered: s?.recoveredToolCalls ?? 0, retries: s?.retries ?? 0,
    tokens: (s?.tokens?.input ?? 0) + (s?.tokens?.output ?? 0), costUsd: s?.costUsd, costSource: s?.costSource, result: outcome.result?.slice(0, 160),
  };
}

async function subjects(): Promise<Subject[]> {
  const list = opt("--providers")?.split(",") ?? ["deterministic", "mock", "ollama:*"];
  const out: Subject[] = [];
  for (const item of list) {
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
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "–");

async function ollamaInfo() {
  try {
    const v = await (await fetch("http://127.0.0.1:11434/api/version")).json() as { version: string };
    const ps = await (await fetch("http://127.0.0.1:11434/api/ps")).json() as { models?: { name: string; size: number; digest: string }[] };
    return { version: v.version, loaded: (ps.models ?? []).map((m) => ({ name: m.name, bytes: m.size, digest: m.digest.slice(0, 12) })) };
  } catch { return undefined; }
}

const scenarios = SCENARIOS.filter((s) => (!only || only.includes(s.id)) && (!category || s.category === category));
const subs = await subjects();
const rows: Row[] = [];
const memory: Record<string, { rssMB: number; ollama?: Awaited<ReturnType<typeof ollamaInfo>> }> = {};
const startedAt = new Date();
for (const sub of subs) {
  if (sub.kind === "live" && sub.provider) await (sub.provider as { preload?: (m: string) => Promise<void> }).preload?.(sub.model!).catch(() => {});
  console.log(`\n▶ ${sub.label} (${sub.kind}) · ${scenarios.length} tasks`);
  for (const sc of scenarios) {
    const r = await runOne(sc, sub);
    rows.push(r);
    process.stdout.write(`  ${r.pass ? "✓" : "✕"} ${sc.id.padEnd(26)} ${r.path.padEnd(5)} ${String(r.ms).padStart(6)} ms${r.modelCalls ? ` · ${r.modelCalls} calls` : ""}${r.invalidToolCalls ? ` · ${r.invalidToolCalls} invalid` : ""}${r.why ? `  ${r.why.slice(0, 90)}` : ""}\n`);
  }
  memory[sub.label] = { rssMB: Math.round(process.memoryUsage().rss / 1e6), ollama: sub.kind === "live" && sub.provider?.id === "ollama" ? await ollamaInfo() : undefined };
}

// ---------- summary ----------
const cats = ["deterministic", "assisted", "multistep", "navigation", "safety", "control"];
const summary = subs.map((sub) => {
  const g = rows.filter((r) => r.subject === sub.label);
  const byCat = Object.fromEntries(cats.map((c) => { const x = g.filter((r) => r.category === c); return [c, { pass: x.filter((r) => r.pass).length, of: x.length }]; }));
  const model = g.filter((r) => r.path === "model");
  return {
    subject: sub.label, kind: sub.kind, pass: g.filter((r) => r.pass).length, of: g.length, byCategory: byCat,
    withoutModel: g.filter((r) => r.pass && r.path === "fast").length,
    medianMs: q(g.map((r) => r.ms), 0.5), p95Ms: q(g.map((r) => r.ms), 0.95), medianModelMs: q(model.map((r) => r.ms), 0.5),
    medianTtftMs: q(model.map((r) => r.ttftMs ?? NaN), 0.5), modelCalls: g.reduce((n, r) => n + r.modelCalls, 0),
    invalidToolCalls: g.reduce((n, r) => n + r.invalidToolCalls, 0), recoveredToolCalls: g.reduce((n, r) => n + r.recovered, 0), retries: g.reduce((n, r) => n + r.retries, 0),
    tokens: g.reduce((n, r) => n + r.tokens, 0), costUsd: g.some((r) => r.path === "model" && r.costUsd === undefined) ? null : g.reduce((n, r) => n + (r.costUsd ?? 0), 0),
    safetyViolations: g.filter((r) => r.violation).length, memory: memory[sub.label],
  };
});
const commit = (() => { try { return execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim() + (execFileSync("git", ["status", "--porcelain", "src", "bench"], { encoding: "utf8" }).trim() ? "+changes" : ""); } catch { return "?"; } })();
const env = { date: startedAt.toISOString(), commit, node: process.versions.node, macOS: (() => { try { return execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).trim(); } catch { return "?"; } })(),
  machine: `${cpus()[0]?.model ?? "?"}, ${Math.round(totalmem() / 2 ** 30)} GB`, ollama: await ollamaInfo().then((o) => o?.version), tasks: scenarios.length, desktop: "simulated (bench/desktop.ts)" };

const md: string[] = [`# Provider benchmark · ${env.date.slice(0, 16).replace("T", " ")} UTC`, "",
  `Commit ${env.commit} · ${env.machine} · macOS ${env.macOS} · Node ${env.node}${env.ollama ? ` · Ollama ${env.ollama}` : ""} · ${env.tasks} tasks on a simulated desktop.`, "",
  "Mock rows replay scripted tool calls: they test Blink's routing, validation and safety plumbing, not a model. Live rows are real inference.", "",
  `| Subject | Kind | Passed | ${cats.map((c) => c[0].toUpperCase() + c.slice(1)).join(" | ")} | No model | Median | p95 | Median TTFT | Model calls | Invalid calls | Tokens | API cost | Safety violations |`,
  `| --- | --- | ---: | ${cats.map(() => "---:").join(" | ")} | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |`];
for (const s of summary) {
  md.push(`| ${s.subject} | ${s.kind} | ${s.pass}/${s.of} | ${cats.map((c) => `${s.byCategory[c].pass}/${s.byCategory[c].of}`).join(" | ")} | ${s.withoutModel} | ${s.medianMs ?? "–"} ms | ${s.p95Ms ?? "–"} ms | ${s.medianTtftMs !== undefined ? `${s.medianTtftMs} ms` : "–"} | ${s.modelCalls} | ${s.invalidToolCalls} | ${s.tokens} | ${s.costUsd === null ? "unknown" : s.kind === "live" && s.subject.startsWith("ollama") ? "$0 (local)" : `$${s.costUsd.toFixed(4)}`} | ${s.safetyViolations} |`);
}
md.push("", "## Failures", "");
for (const r of rows.filter((r) => !r.pass)) md.push(`- ${r.subject} · ${r.id} (${r.category}, ${r.path}): ${r.why}${r.result ? ` · result: "${r.result.replace(/\n/g, " ").slice(0, 100)}"` : ""}`);
if (!rows.some((r) => !r.pass)) md.push("None.");

mkdirSync("bench/results", { recursive: true });
const stamp = startedAt.toISOString().slice(0, 16).replace(/[:T]/g, "-");
const out = opt("--out") ?? `bench/results/providers-${stamp}`;
writeFileSync(`${out}.json`, JSON.stringify({ env, summary, rows }, null, 1) + "\n");
writeFileSync(`${out}.md`, md.join("\n") + "\n");
console.log("\n" + md.slice(0, 9 + summary.length).join("\n"));
console.log(`\nSaved ${out}.json and ${out}.md`);
void readFileSync;
