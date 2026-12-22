// Reads logs/audit.jsonl and shows how fast Blink is and where to improve it.
//   node src/report.ts            print the report and write logs/report.md
//   node src/report.ts --watch    live dashboard that redraws after every request
//   node src/report.ts --session last   only the latest session
import { readFileSync, existsSync, writeFileSync, watchFile } from "node:fs";
import type { Step } from "./trace.ts";
import { normalize } from "./fastpath.ts";
import { ROOT } from "./config.ts";
import path from "node:path";

const LOG = process.env.BLINK_LOG ?? path.join(ROOT, "logs", "audit.jsonl");
const args = process.argv.slice(2);
const WATCH = args.includes("--watch");
const ONLY_LAST = args.includes("--session") && args[args.indexOf("--session") + 1] === "last";

type Row = {
  session: string; ts: string; input: string; text: string; path: string; ok: boolean; result?: string; error?: string;
  frontApp?: string; namedApp?: string; costUsd?: number; speech?: { spokeMs: number; endpointMs: number };
  provider?: string; model?: string; local?: boolean; costSource?: string; tokens?: { input: number; output: number }; invalidToolCalls?: number; retries?: number;
  t: { routeMs: number; snapshotWaitMs?: number; snapshot?: string; ttftMs?: number; firstActionMs?: number; actionsDoneMs: number; replyMs?: number; afterStoppedMs: number };
  modelCalls?: number; steps: Step[]; looks?: { tool: string; app: string; at: number; ms: number }[]; calls?: { at: number; ttft?: number; end?: number }[];
};

const load = (): Row[] => {
  if (!existsSync(LOG)) return [];
  let rows = readFileSync(LOG, "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as Row]; } catch { return []; } });
  if (ONLY_LAST && rows.length) { const s = rows.at(-1)!.session; rows = rows.filter((r) => r.session === s); }
  return rows;
};

const q = (xs: number[], p: number) => { const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b); return v.length ? v[Math.min(v.length - 1, Math.floor(p * v.length))] : NaN; };
const ms = (x?: number) => (x === undefined || !Number.isFinite(x) ? "–" : x >= 1000 ? `${(x / 1000).toFixed(2)}s` : `${Math.round(x)}ms`);
const pad = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s.padEnd(n));
const lpad = (s: string, n: number) => s.padStart(n);
// "claude" is what v0.2.0 wrote for every model request; "model" covers every provider since v0.3.0.
const viaModel = (r: Row) => r.path === "claude" || r.path === "model";
const providerOf = (r: Row) => r.provider ?? (r.path === "claude" ? "anthropic" : "");

function improvements(rows: Row[]): string[] {
  const out: string[] = [];
  const claude = rows.filter(viaModel);

  const simple = claude.filter((r) => r.ok && r.steps.length === 1 && ["open_url", "open_app", "key"].includes(r.steps[0].action) && !(r.looks?.length));
  if (simple.length) out.push(`Fast-path candidates (${simple.length}): a model did a single ${[...new Set(simple.map((r) => r.steps[0].action))].join("/")} step. Adding a rule saves ~${ms(q(simple.map((r) => r.t.actionsDoneMs), 0.5))} each:\n` +
    simple.slice(-5).map((r) => `    "${r.text}" → ${r.steps[0].action} ${r.steps[0].target}`).join("\n"));

  const extra = claude.filter((r) => (r.calls?.length ?? r.modelCalls ?? 0) >= 3);
  if (extra.length) out.push(`Extra round trips (${extra.length}): 3+ model calls, ~0.6 s each. Usually the model had to look first; give it what it needs up front:\n` +
    extra.slice(-5).map((r) => `    "${r.text}" → ${r.calls?.length ?? r.modelCalls} calls${r.looks?.length ? `, looked at ${r.looks.map((l) => `${l.tool} ${l.app}`).join(", ")}` : ""}`).join("\n"));

  const missed = claude.filter((r) => r.looks?.some((l) => l.tool === "snapshot") && !/ms$/.test(r.t.snapshot ?? ""));
  const wrongApp = claude.filter((r) => r.looks?.some((l) => l.tool === "snapshot") && /ms$/.test(r.t.snapshot ?? "") && r.looks.some((l) => !(r.t.snapshot ?? "").startsWith(l.app)));
  if (missed.length || wrongApp.length) out.push(`Snapshot misses (${missed.length + wrongApp.length}): The model had to take its own snapshot because the pre-fetch was missing or of another app:\n` +
    [...missed, ...wrongApp].slice(-5).map((r) => `    "${r.text}" → pre-fetch: ${r.t.snapshot}; Claude looked at ${r.looks!.map((l) => l.app).join(", ")}`).join("\n"));

  const reads = claude.filter((r) => r.looks?.some((l) => l.tool === "read_page"));
  if (reads.length) out.push(`Page reads (${reads.length}): median read ${ms(q(reads.flatMap((r) => r.looks!.filter((l) => l.tool === "read_page").map((l) => l.ms)), 0.5))}. Each read costs a model round trip; pre-reading the page when the command says "find"/"what" would save one.`);

  const failures = rows.flatMap((r) => r.steps.filter((s) => !s.ok && s.safety !== "blocked").map((s) => ({ r, s })));
  if (failures.length) {
    const groups = new Map<string, number>();
    for (const { s } of failures) groups.set(`${s.action}: ${s.error}`, (groups.get(`${s.action}: ${s.error}`) ?? 0) + 1);
    out.push(`Failed steps (${failures.length}):\n` + [...groups].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, n]) => `    ${n}× ${k}`).join("\n"));
  }

  const slow = rows.flatMap((r) => r.steps.filter((s) => s.ms > 400).map((s) => ({ r, s })));
  if (slow.length) out.push(`Slow steps over 400 ms (${slow.length}):\n` + slow.slice(-5).map(({ r, s }) => `    ${s.action} ${s.target} ${ms(s.ms)} in "${r.text}"`).join("\n"));

  const voice = rows.filter((r) => r.speech);
  if (voice.length) {
    const ep = q(voice.map((r) => r.speech!.endpointMs), 0.5), tot = q(voice.map((r) => r.t.afterStoppedMs + r.speech!.endpointMs), 0.5);
    out.push(`Endpoint wait: median ${ms(ep)} of silence before a command counts as finished (${Math.round((ep / tot) * 100)}% of the wait after you stop). Try BLINK_SILENCE_MS=400 if commands aren't getting cut off.`);
  }

  const counts = new Map<string, Row[]>();
  for (const r of claude.filter((r) => r.ok)) { const k = normalize(r.text); counts.set(k, [...(counts.get(k) ?? []), r]); }
  const repeats = [...counts].filter(([, v]) => v.length >= 2);
  if (repeats.length) out.push(`Skill candidates (${repeats.length}): repeated model commands that could replay saved steps with no model call:\n` +
    repeats.slice(0, 5).map(([k, v]) => `    "${k}" ×${v.length}, median ${ms(q(v.map((r) => r.t.actionsDoneMs), 0.5))}`).join("\n"));

  const fell = rows.filter((r) => (r as Row & { fastTried?: { label: string; error?: string } }).fastTried);
  if (fell.length) out.push(`Fast-path fallbacks (${fell.length}): the fast path couldn't do it and a model took over. Teach the fast path these:\n` +
    fell.slice(-5).map((r) => { const f = (r as Row & { fastTried: { label: string; error?: string } }).fastTried; return `    "${r.text}" → tried ${f.label}: ${f.error}`; }).join("\n"));
  const merged = rows.filter((r) => (r as Row & { merged?: string }).merged);
  const ignored = rows.filter((r) => r.path === "ignored");
  if (merged.length || ignored.length) out.push(`Speech clean-up: ${merged.length} split sentences joined back together, ${ignored.length} greetings or noise ignored. Many joins mean the silence endpoint is too short for how you speak.`);

  const slowTtft = claude.filter((r) => (r.t.ttftMs ?? 0) > 1000);
  if (slowTtft.length) out.push(`Slow first token (${slowTtft.length}): over 1 s before the model started. Check the network, or a cold session after a restart.`);

  const failed = rows.filter((r) => !r.ok && !r.steps.some(s => s.safety === "blocked"));
  if (failed.length) out.push(`Failed requests (${failed.length}):\n` + failed.slice(-5).map((r) => `    "${r.text}" → ${r.error ?? r.result}`).join("\n"));
  return out.length ? out : ["Nothing flagged yet. Run more varied commands."];
}

function render(rows: Row[]): string {
  const L: string[] = [];
  const sessions = new Set(rows.map((r) => r.session)).size;
  L.push(`BLINK AUDIT · ${rows.length} requests · ${sessions} session${sessions === 1 ? "" : "s"} · ${LOG}`);
  if (!rows.length) { L.push("", "No requests logged yet. Start Blink with `npm start` and speak or type a command."); return L.join("\n"); }

  L.push("", "Latest requests (times from when you stopped talking / pressed enter)");
  L.push(`${pad("#", 4)}${pad("time", 9)}${pad("in", 6)}${pad("path", 7)}${pad("model", 7)}${pad("command", 42)}${lpad("total", 8)}${lpad("endpt", 7)}${lpad("snap", 7)}${lpad("ttft", 7)}${lpad("calls", 6)}${lpad("steps", 6)}${lpad("1st act", 8)}${lpad("cost", 8)}  ok`);
  rows.slice(-20).forEach((r, i) => {
    const n = rows.length - Math.min(20, rows.length) + i + 1;
    const snapMs = r.t.snapshot?.match(/(\d+)ms$/)?.[1];
    const model = r.model ? (r.provider && r.provider !== "anthropic" ? r.model : r.model.replace("claude-", "").replace(/-\d.*$/, "")) : "";
    L.push(`${pad(String(n), 4)}${pad(r.ts.slice(11, 19), 9)}${pad(r.input, 6)}${pad(r.path, 7)}${pad(viaModel(r) ? model : "", 7)}${pad(r.text, 42)}${lpad(ms(r.t.afterStoppedMs), 8)}${lpad(ms(r.speech?.endpointMs), 7)}` +
      `${lpad(snapMs ? `${snapMs}ms` : viaModel(r) ? "miss" : "–", 7)}${lpad(ms(r.t.ttftMs), 7)}${lpad(String(r.calls?.length ?? r.modelCalls ?? "–"), 6)}${lpad(String(r.steps.length), 6)}` +
      `${lpad(ms(r.t.firstActionMs), 8)}${lpad(r.costSource === "local" ? "local" : r.costUsd !== undefined ? `$${r.costUsd.toFixed(4)}` : viaModel(r) ? "?" : "–", 8)}  ${r.ok && r.steps.every((s) => s.ok) ? "✓" : "✕"}`);
  });

  const routes = new Map<string, { steps: number; first: number; blocked: number }>();
  for (const row of rows) {
    const first = row.steps.find(s => !s.ok && s.safety !== "blocked");
    for (const step of row.steps) {
      const route = step.route ?? (row.path === "fast" ? "deterministic" : "unknown");
      const count = routes.get(route) ?? { steps: 0, first: 0, blocked: 0 };
      count.steps++;
      if (step === first) count.first++;
      if (step.safety === "blocked") count.blocked++;
      routes.set(route, count);
    }
  }
  L.push("", "By execution route");
  for (const [route, count] of routes) L.push(`  ${route} · ${count.steps} steps · ${count.first} first execution failures · ${count.blocked} safety stops`);

  L.push("", "By path");
  for (const path of ["fast", "model", "none", "ignored", "stop"]) {
    const g = rows.filter((r) => (path === "model" ? viaModel(r) : r.path === path));
    if (!g.length) continue;
    const ok = g.filter((r) => r.ok && r.steps.every((s) => s.ok)).length;
    const cost = g.reduce((s, r) => s + (r.costUsd ?? 0), 0);
    L.push(`  ${pad(path, 7)} ${lpad(String(g.length), 3)} requests · ${Math.round((ok / g.length) * 100)}% ok · median ${ms(q(g.map((r) => r.t.afterStoppedMs), 0.5))} · p90 ${ms(q(g.map((r) => r.t.afterStoppedMs), 0.9))}` +
      `${path === "model" ? ` · median ${q(g.map((r) => r.calls?.length ?? r.modelCalls ?? 0), 0.5)} model calls · $${cost.toFixed(4)} total` : ""}`);
  }

  const work = rows.filter((r) => r.path !== "ignored" && r.path !== "stop");
  if (work.length) {
    const noModel = work.filter((r) => r.path === "fast" && r.ok).length;
    L.push("", `Without a model: ${noModel} of ${work.length} requests (${Math.round((noModel / work.length) * 100)}%) were done with no model call`);
  }
  const byProvider = new Map<string, Row[]>();
  for (const r of rows.filter(viaModel)) { const k = providerOf(r) || "unknown"; byProvider.set(k, [...(byProvider.get(k) ?? []), r]); }
  if (byProvider.size) {
    L.push("", "By provider (local inference has no API cost; unknown prices stay unknown)");
    for (const [p, g] of byProvider) {
      const ok = g.filter((r) => r.ok).length;
      const known = g.filter((r) => r.costUsd !== undefined);
      const unknown = g.length - known.length;
      const tokens = g.reduce((n, r) => n + (r.tokens?.input ?? 0) + (r.tokens?.output ?? 0), 0);
      const local = g.some((r) => r.local || r.costSource === "local");
      L.push(`  ${pad(p, 11)} ${lpad(String(g.length), 3)} requests · ${Math.round((ok / g.length) * 100)}% ok · ${local ? "local" : "cloud"} · median ${ms(q(g.map((r) => r.t.afterStoppedMs), 0.5))}` +
        ` · ${tokens ? `${tokens} tokens · ` : ""}${local ? "$0 API cost" : `$${known.reduce((n, r) => n + (r.costUsd ?? 0), 0).toFixed(4)}${unknown ? ` + ${unknown} unknown` : ""}`}` +
        `${g.some((r) => r.invalidToolCalls) ? ` · ${g.reduce((n, r) => n + (r.invalidToolCalls ?? 0), 0)} invalid tool calls` : ""}`);
    }
  }

  const claude = rows.filter((r) => viaModel(r) && r.calls?.length);
  if (claude.length) {
    const firstCall = (r: Row) => r.calls![0];
    const stages: [string, number][] = [
      ["pre-fetch snapshot wait", q(claude.map((r) => r.t.snapshotWaitMs ?? 0), 0.5)],
      ["model first token", q(claude.map((r) => firstCall(r).ttft ?? NaN), 0.5)],
      ["writing the first steps", q(claude.map((r) => Math.max(0, (r.t.firstActionMs ?? NaN) - firstCall(r).at - (firstCall(r).ttft ?? 0))), 0.5)],
      ["doing the actions", q(claude.map((r) => r.t.actionsDoneMs - (r.t.firstActionMs ?? r.t.actionsDoneMs)), 0.5)],
      ["extra round trips", q(claude.map((r) => r.calls!.slice(1, -1).reduce((s, c) => s + ((c.end ?? c.at) - c.at), 0)), 0.5)],
    ];
    const voice = rows.filter((r) => r.speech);
    if (voice.length) stages.unshift(["silence endpoint", q(voice.map((r) => r.speech!.endpointMs), 0.5)]);
    const total = stages.reduce((s, [, v]) => s + (Number.isFinite(v) ? v : 0), 0);
    L.push("", "Where model requests spend their time (medians)");
    for (const [name, v] of stages) {
      const share = Number.isFinite(v) && v > 0 && total > 0 ? v / total : 0; // streamed steps can start a hair early
      L.push(`  ${pad(name, 26)}${lpad(ms(v), 8)}  ${"█".repeat(Math.round(share * 40))}`);
    }
  }

  L.push("", "Room for improvement");
  for (const i of improvements(rows)) L.push(`• ${i}`);
  return L.join("\n");
}

if (WATCH) {
  const draw = () => { process.stdout.write("\x1b[2J\x1b[H" + render(load()) + `\n\n(live · updated ${new Date().toLocaleTimeString()} · Ctrl+C to close)\n`); };
  draw();
  watchFile(LOG, { interval: 400 }, draw);
} else {
  const text = render(load());
  console.log(text);
  if (existsSync(LOG)) { const out = path.join(path.dirname(LOG), "report.md"); writeFileSync(out, "```\n" + text + "\n```\n"); console.log(`\nSaved ${out}`); }
}
