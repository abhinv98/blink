// blink: settings and diagnostics without reinstalling anything.
//   blink providers              which providers are set up and reachable
//   blink models [provider]      models, what they can do, and what fits this Mac
//   blink doctor                 check everything Blink needs
//   blink config [list|get|set|unset] …
//   blink keys [list|set|delete] <provider>
//   blink usage [--days N]       tokens, calls and spending; local versus cloud
//   blink connect chatgpt|claude [--remove]
//   blink mode <mode>            shortcut for blink config set BLINK_INTELLIGENCE_MODE <mode>
import "./config.ts";
import { existsSync, statSync, statfsSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { totalmem, homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { PROVIDERS, PROVIDER_IDS, isLocalProvider, isLocalTarget } from "./providers/registry.ts";
import { getProvider } from "./providers/index.ts";
import { hasKey, keySource, saveKey, deleteKey, plausibleKey } from "./providers/keys.ts";
import { eligible, recommend, saveProbe } from "./providers/capabilities.ts";
import { readLedger, spent, startOfDay, startOfMonth, limits, priceFor, canSpend, worstCase, costOf, recordUsage } from "./providers/usage.ts";
import { route, MODES, type Tier } from "./providers/router.ts";
import { loadIntelligence, Brains } from "./intelligence.ts";
import { SETTINGS, SECRET, checkSetting, readSettings, writeSettings } from "./settings.ts";
import { CONFIG_FILE } from "./config.ts";
import { detect, connectChatGPT, connectClaude } from "./connect.ts";
import { ollamaInstalled } from "./providers/ollama.ts";
import type { ModelInfo, ProviderId } from "./providers/types.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dim = (s: string) => (process.stdout.isTTY ? `\x1b[2m${s}\x1b[0m` : s);
const ok = (s: string) => console.log(`  ✓ ${s}`);
const warn = (s: string) => console.log(`  ! ${s}`);
const bad = (s: string) => console.log(`  ✕ ${s}`);
const gb = (b?: number) => (b === undefined ? "?" : b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
const cap = (v: boolean | "unknown" | undefined) => (v === true ? "yes" : v === false ? "no" : "?");
const freeDisk = () => { try { const s = statfsSync(homedir()); return s.bavail * s.bsize; } catch { return undefined; } };

export async function providers(check = true) {
  console.log("Providers\n");
  for (const id of PROVIDER_IDS) {
    const def = PROVIDERS[id];
    const local = isLocalProvider(id);
    const base = def.baseUrl();
    const src = keySource(id);
    let state = "";
    if (id === "custom" && !base) state = "not set up (blink config set BLINK_CUSTOM_URL …)";
    else if (def.keyRequired && !src) state = `no key (blink keys set ${id})`;
    else if (check) {
      const h = await getProvider(id).health();
      state = h.ok ? `reachable in ${h.ms} ms${h.version ? ` (v${h.version})` : ""}` : `not reachable: ${h.reason}`;
    }
    console.log(`  ${def.label.padEnd(26)} ${(local ? "local" : "cloud").padEnd(6)} ${src ? `key in ${src}`.padEnd(16) : "".padEnd(16)} ${state}`);
  }
  console.log(dim(`\nKeys live in the macOS Keychain (service "blink"). Settings: ${CONFIG_FILE}`));
}

async function listFor(id: ProviderId): Promise<ModelInfo[] | string> {
  const def = PROVIDERS[id];
  if (def.keyRequired && !hasKey(id)) return `no key: blink keys set ${id}`;
  const p = getProvider(id);
  const h = await p.health();
  if (!h.ok) return h.reason ?? "not reachable";
  try { return await p.listModels(); } catch (err) { return (err as Error).message; }
}

export async function models(id?: ProviderId, opts: { all?: boolean } = {}) {
  const ids = id ? [id] : PROVIDER_IDS.filter((p) => isLocalProvider(p) || hasKey(p));
  for (const p of ids) {
    const r = await listFor(p);
    console.log(`\n${PROVIDERS[p].label}`);
    if (typeof r === "string") { console.log(`  ${r}`); continue; }
    if (!r.length) { console.log("  no models installed"); continue; }
    const shown = opts.all ? r : r.filter((m) => !m.capabilities.embeddingOnly).slice(0, 40);
    for (const m of shown) {
      const e = eligible(m);
      console.log(`  ${(e.ok ? "✓" : "·")} ${m.id.padEnd(34)} tools ${cap(m.capabilities.tools).padEnd(4)} vision ${cap(m.capabilities.vision).padEnd(4)}` +
        `${m.sizeBytes ? ` ${gb(m.sizeBytes).padStart(7)}` : ""}${m.loaded ? " loaded" : ""}${e.ok ? "" : dim(`  (${e.reason})`)}`);
    }
    const hidden = r.length - shown.length;
    if (hidden > 0) console.log(dim(`  ${hidden} more (embedding-only or beyond the first 40): --all shows them`));
    if (p === "ollama") {
      const installed = r.map((m) => m.id);
      console.log(`\n  Local models for this Mac (${gb(totalmem())} memory, ${gb(freeDisk())} free disk)`);
      for (const c of recommend({ installed, freeDiskBytes: freeDisk() })) {
        const why = c.installed ? "installed" : !c.fitsMemory ? "too big for this Mac's memory" : !c.fitsDisk ? "not enough free disk" : `download ${gb(c.bytes)}: blink models ollama --pull ${c.id}`;
        console.log(`  ${c.ok || c.installed ? "+" : "-"} ${c.id.padEnd(14)} ${c.role.padEnd(9)} ${why}${dim(` · ${c.note}`)}`);
      }
      console.log(dim("  Tool support is confirmed after download (/api/show). How well a model does is only known after blink models ollama --probe <model> or the benchmark."));
    }
  }
}

// One tiny request that needs a tool call. Free for local models; a fraction of a cent on paid ones.
export async function probe(id: ProviderId, model: string): Promise<{ tools: boolean; ms: number; note: string }> {
  const t = performance.now();
  // A probe of a local provider must run on this Mac (an Ollama cloud model would be a cloud request), and a paid
  // probe goes through the spending limits and the ledger like any other request.
  const local = isLocalTarget(id, model);
  if (!local) {
    const est = worstCase(id, model, 200, 120, false);
    const ok = canSpend({ provider: id, model, local: false, taskSoFar: 0, estimate: est });
    if (!ok.ok) return { tools: false, ms: 0, note: `not sent: ${ok.reason}` };
  }
  try {
    const r = await getProvider(id).chat({ model, maxTokens: 120, timeoutMs: 60000, requireLocal: isLocalProvider(id),
      messages: [{ role: "system", content: "You test tool calling. Always answer by calling the tool." }, { role: "user", content: "Call report_ready with ok set to true." }],
      tools: [{ name: "report_ready", description: "Report that you are ready", parameters: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] } }] });
    const c = costOf(id, model, r.usage, local);
    recordUsage({ ts: new Date().toISOString(), provider: id, model, local, tier: "probe", calls: 1, inputTokens: r.usage.inputTokens, outputTokens: r.usage.outputTokens, usd: c.usd, costSource: c.source, ms: r.ms, ok: true });
    const call = r.toolCalls.find((c) => c.name === "report_ready");
    const res = { tools: !!call, ms: Math.round(performance.now() - t), note: call ? `tool call in ${r.ms} ms (first token ${r.ttftMs ?? "?"} ms)` : r.invalidToolCalls.length ? `invalid tool call: ${r.invalidToolCalls[0].error}` : `answered without the tool: "${r.text.slice(0, 60)}"` };
    saveProbe(id, model, { tools: res.tools, at: new Date().toISOString(), ms: res.ms, note: res.note });
    return res;
  } catch (err) {
    return { tools: false, ms: Math.round(performance.now() - t), note: (err as Error).message };
  }
}

// ollama pull, shown as it goes. Never starts without the user saying yes.
export async function pull(model: string, ask: (q: string) => Promise<string>): Promise<boolean> {
  const cand = recommend({ freeDiskBytes: freeDisk() }).find((c) => c.id === model);
  const size = cand ? gb(cand.bytes) : "unknown size";
  if (cand && !cand.fitsDisk) console.log(`Only ${gb(freeDisk())} of disk is free; ${model} needs ${size} and Blink keeps 1.5 GB free for macOS.`);
  if (!/^y/i.test(await ask(`Download ${model} (${size}) with Ollama? (y/N)`))) { console.log("Not downloaded."); return false; }
  const cli = ollamaInstalled().cli;
  if (!cli) { console.log("The ollama command isn't installed. Install Ollama from https://ollama.com/download first."); return false; }
  const code = await new Promise<number>((res) => spawn(cli, ["pull", model], { stdio: "inherit" }).on("exit", (c) => res(c ?? 1)));
  return code === 0;
}

export async function doctor() {
  console.log("Blink doctor\n");
  const [maj, min] = process.versions.node.split(".").map(Number);
  const nodeOk = maj > 24 || (maj === 24 && min >= 2); // import.meta.main, which starts the MCP server, arrived in 24.2
  const mac = (() => { try { return execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).trim(); } catch { return "?"; } })();
  (Number(mac.split(".")[0]) >= 14 ? ok : bad)(`macOS ${mac}${Number(mac.split(".")[0]) >= 14 ? "" : ": Blink needs macOS 14 or newer"}`);
  (nodeOk ? ok : bad)(`Node ${process.versions.node}${nodeOk ? "" : ": Blink needs Node 24.2 or newer"}`);
  const bin = path.join(ROOT, "bin", "blinkd");
  if (!existsSync(bin)) bad("Native helper not built: npm run build:native");
  else {
    const newest = Math.max(...["ActionPolicy.swift", "StopKey.swift", "blinkd.swift"].map((f) => { try { return statSync(path.join(ROOT, "native", f)).mtimeMs; } catch { return 0; } }));
    (statSync(bin).mtimeMs >= newest ? ok : warn)(statSync(bin).mtimeMs >= newest ? "Native helper is up to date" : "Native helper is older than its source: npm run build:native");
  }
  const intel = await loadIntelligence();
  const brains = new Brains(intel, null as never, null as never, { ask: async () => "", onText() {}, onActionsDone() {} });
  console.log(`\n  Mode: ${MODES[intel.cfg.mode]}${intel.source === "legacy-claude" ? " (v0.2 Claude setup, unchanged)" : intel.source === "auto-local" ? " (found Ollama, nothing configured)" : ""}`);
  for (const tier of ["fast", "smart", "vision"] as Tier[]) {
    const d = brains.decide(tier);
    const first = d.candidates[0];
    const line = `${tier.padEnd(6)} → ${first ? `${first.provider} ${first.model}${first.local ? " (local)" : ""}${first.upgrade ? " (asks first: paid fallback)" : ""}` : `none: ${d.refused}`}${d.note ? dim(` · ${d.note}`) : ""}`;
    (first ? ok : intel.cfg.mode === "native" ? ok : warn)(line);
  }
  console.log(`  Paid fallback after a local model: ${intel.cfg.fallback}. Screenshots to cloud models: ${intel.cfg.cloudScreenshots ? "allowed" : "not allowed"}.`);
  const used = new Set<ProviderId>([...Object.values(intel.cfg.local), ...Object.values(intel.cfg.cloud), ...Object.values(intel.cfg.custom).flat()].filter(Boolean).map((t) => t!.provider));
  for (const id of used) {
    const def = PROVIDERS[id];
    if (def.keyRequired && !hasKey(id)) { bad(`${def.label}: no API key (blink keys set ${id})`); continue; }
    const h = await getProvider(id).health();
    (h.ok ? ok : bad)(`${def.label}: ${h.ok ? `reachable in ${h.ms} ms` : h.reason}`);
    if (h.ok && id === "ollama") {
      const ms = await getProvider(id).listModels().catch(() => []);
      const wanted = [intel.cfg.local.fast, intel.cfg.local.smart, intel.cfg.local.vision].filter((t) => t?.provider === "ollama").map((t) => t!.model);
      for (const w of new Set(wanted)) {
        const m = ms.find((x) => x.id === w);
        if (!m) bad(`${w} isn't installed: blink models ollama --pull ${w}`);
        else { const e = eligible(m); (e.ok ? ok : bad)(`${w}: tools ${cap(m.capabilities.tools)}, vision ${cap(m.capabilities.vision)}${e.ok ? "" : ` (${e.reason})`}`); }
      }
      const embed = ms.filter((m) => m.capabilities.embeddingOnly).map((m) => m.id);
      if (embed.length) console.log(dim(`    Not used for commands (embedding models): ${embed.join(", ")}`));
    }
  }
  if (intel.cfg.mode === "native" && intel.source === "none") {
    const o = ollamaInstalled();
    warn(o.cli || o.app ? "Ollama is installed but has no model with tool calling: blink models ollama" : "No model is set up. For free local AI install Ollama (https://ollama.com/download), then npm run setup");
  }
  const lim = limits();
  console.log(`\n  Limits: ${lim.taskUsd !== undefined ? `$${lim.taskUsd} per command` : "no per-command limit"}, ${lim.dayUsd !== undefined ? `$${lim.dayUsd} a day` : "no daily limit"}, ${lim.monthUsd !== undefined ? `$${lim.monthUsd} a month` : "no monthly limit"}, ${lim.maxCalls} model calls and ${lim.maxSeconds} s per command.`);
  for (const t of [...Object.values(intel.cfg.cloud), ...Object.values(intel.cfg.custom).flat()]) {
    if (t && !t.local && !priceFor(t.provider, t.model) && t.provider !== "openrouter") warn(`No known price for ${t.provider} ${t.model}: its cost shows as unknown${lim.dayUsd !== undefined || lim.taskUsd !== undefined || lim.monthUsd !== undefined ? ", and with limits set Blink won't use it until you add a price (BLINK_PRICES) or allow unknown prices" : ""}`);
  }
  const room = { mem: Number((() => { try { return execFileSync("sysctl", ["-n", "kern.memorystatus_level"], { encoding: "utf8" }).trim(); } catch { return "100"; } })()), disk: freeDisk() };
  (room.mem >= 15 ? ok : warn)(`${room.mem}% memory available of ${gb(totalmem())}`);
  ((room.disk ?? 9e9) >= 2e9 ? ok : warn)(`${gb(room.disk)} disk free${(room.disk ?? 9e9) < 2e9 ? ": Blink won't start parallel helpers, and macOS may slow down" : ""}`);
  const c = detect();
  console.log("");
  if (c.claude.app) (c.claude.connected ? ok : warn)(`Claude app ${c.claude.connected ? "uses Blink's tools" : "found, not connected: blink connect claude"}`);
  if (c.chatgpt.app || c.chatgpt.codex) (c.chatgpt.connected ? ok : warn)(`${c.chatgpt.app ? "ChatGPT app" : "Codex"} ${c.chatgpt.connected ? "uses Blink's tools (through ~/.codex/config.toml)" : "found, not connected: blink connect chatgpt"}`);
  console.log(dim(`\n  Settings ${CONFIG_FILE} · usage ${path.join(process.env.BLINK_HOME ?? path.join(homedir(), ".blink"), "usage.jsonl")}`));
}

export function usage(days = 30) {
  const all = readLedger();
  const since = new Date(Date.now() - days * 864e5);
  const rows = all.filter((e) => new Date(e.ts) >= since && e.tier !== "warmup");
  const fmt = (s: { usd: number; unknown: number }) => `$${s.usd.toFixed(4)}${s.unknown ? ` + ${s.unknown} request${s.unknown === 1 ? "" : "s"} of unknown cost` : ""}`;
  console.log(`Model use in the last ${days} day${days === 1 ? "" : "s"}: ${rows.length} request${rows.length === 1 ? "" : "s"}\n`);
  console.log(`  Today        ${fmt(spent(startOfDay()))}`);
  console.log(`  This month   ${fmt(spent(startOfMonth()))}`);
  const local = rows.filter((r) => r.local), cloud = rows.filter((r) => !r.local);
  console.log(`  Local        ${local.length} requests, ${local.reduce((n, r) => n + r.calls, 0)} model calls, $0 API cost, ${Math.round(local.reduce((n, r) => n + r.ms, 0) / 1000)} s of inference`);
  console.log(`  Cloud        ${cloud.length} requests, ${cloud.reduce((n, r) => n + r.calls, 0)} model calls`);
  const by = new Map<string, typeof rows>();
  for (const r of rows) by.set(`${r.provider}:${r.model}`, [...(by.get(`${r.provider}:${r.model}`) ?? []), r]);
  if (by.size) console.log("\n  By model");
  for (const [k, g] of [...by].sort((a, b) => b[1].length - a[1].length)) {
    const usd = g.filter((r) => r.usd !== null).reduce((n, r) => n + (r.usd ?? 0), 0), unknown = g.filter((r) => r.usd === null).length;
    const tok = g.reduce((n, r) => n + (r.inputTokens ?? 0) + (r.outputTokens ?? 0), 0);
    const sources = [...new Set(g.map((r) => r.costSource))].join(", ");
    console.log(`  ${k.padEnd(36)} ${String(g.length).padStart(4)} req · ${Math.round((g.filter((r) => r.ok).length / g.length) * 100)}% ok · ${tok} tokens · ${g[0].local ? "$0 (local)" : `$${usd.toFixed(4)}${unknown ? ` + ${unknown} unknown` : ""}`} ${dim(`(${sources})`)}`);
  }
  const lim = limits();
  console.log(dim(`\n  Costs are estimates from list prices unless the provider or the Claude SDK reported them. Limits: task ${lim.taskUsd ?? "none"}, day ${lim.dayUsd ?? "none"}, month ${lim.monthUsd ?? "none"} (USD).`));
}

export function config(args: string[]) {
  const [sub = "list", key, ...rest] = args;
  const values = readSettings();
  if (sub === "list") {
    let group = "";
    for (const [k, s] of Object.entries(SETTINGS)) {
      if (s.group !== group) { group = s.group; console.log(`\n${group}`); }
      const v = process.env[k] !== undefined && values[k] === undefined ? `${process.env[k]} (environment)` : values[k];
      console.log(`  ${k.padEnd(26)} ${v !== undefined ? String(v).padEnd(22) : dim("unset".padEnd(22))} ${dim(s.about)}`);
    }
    console.log(dim(`\n${CONFIG_FILE}. Change a value: blink config set KEY VALUE`));
    return 0;
  }
  if (!key) { console.log("Which setting? blink config list shows them."); return 1; }
  if (sub === "get") {
    if (SECRET.test(key)) { console.log("Keys aren't shown here: blink keys list says where each one is stored."); return 1; }
    if (!SETTINGS[key]) { console.log(`Unknown setting ${key}. blink config list shows them.`); return 1; }
    console.log(values[key] ?? process.env[key] ?? ""); return 0;
  }
  if (sub === "unset") { if (!(key in values)) { console.log(`${key} isn't set in ${CONFIG_FILE}.`); return 0; } delete values[key]; writeSettings(values); console.log(`${key} unset.`); return 0; }
  if (sub === "set") {
    const value = rest.join(" ");
    const err = checkSetting(key, value);
    if (err) { console.log(`Not saved: ${err}`); return 1; }
    values[key] = value;
    writeSettings(values);
    console.log(`${key} = ${value}. Restart Blink to use it.`);
    return 0;
  }
  console.log("Use blink config list | get KEY | set KEY VALUE | unset KEY");
  return 1;
}

async function readSecret(prompt: string): Promise<string> {
  process.stdout.write(prompt);
  if (!process.stdin.isTTY) { const rl = createInterface({ input: process.stdin }); for await (const l of rl) { rl.close(); return l.trim(); } return ""; }
  return new Promise((resolve) => {
    let s = "";
    process.stdin.setRawMode(true);
    process.stdin.resume();
    const on = (b: Buffer) => {
      for (const ch of b.toString("utf8")) {
        if (ch === "\r" || ch === "\n") { process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.off("data", on); process.stdout.write("\n"); resolve(s.trim()); return; }
        if (ch === "\u0003") process.exit(130);
        if (ch === "\u007f") { s = s.slice(0, -1); continue; }
        s += ch;
      }
    };
    process.stdin.on("data", on);
  });
}

// Checks a key against the provider's model list (free), then stores it.
export async function setKey(id: ProviderId, key?: string): Promise<boolean> {
  const def = PROVIDERS[id];
  if (!def) { console.log(`Unknown provider ${id}. Choose one of: ${PROVIDER_IDS.join(", ")}`); return false; }
  const k = key ?? (await readSecret(`${def.label} API key${def.keyUrl ? ` (create one at ${def.keyUrl})` : ""}: `));
  if (!k) { console.log("Nothing saved."); return false; }
  if (!plausibleKey(k)) { console.log("That doesn't look like an API key (no spaces or quotes). Nothing saved."); return false; }
  const { OpenAICompatibleProvider } = await import("./providers/openai-compatible.ts");
  const { AnthropicProvider } = await import("./providers/anthropic.ts");
  const probeP = def.kind === "anthropic" ? new AnthropicProvider({ key: k }) : new OpenAICompatibleProvider(id, { key: k });
  const h = await probeP.health();
  if (!h.ok) { console.log(`${def.label} didn't accept it: ${h.reason}. Nothing saved.`); return false; }
  const saved = await saveKey(id, k);
  console.log(saved ? `Key checked and saved to your Keychain (account ${id}-api-key).` : "The key works, but it couldn't be saved to the Keychain.");
  return saved;
}

export async function main(argv: string[]) {
  const [cmd, ...args] = argv;
  const flag = (f: string) => args.includes(f);
  const arg = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
  const rl = () => createInterface({ input: process.stdin, output: process.stdout });
  switch (cmd) {
    case "providers": await providers(!flag("--no-check")); return 0;
    case "models": {
      const id = args.find((a) => !a.startsWith("--") && PROVIDER_IDS.includes(a as ProviderId)) as ProviderId | undefined;
      const pullModel = arg("--pull"), probeModel = arg("--probe");
      if (pullModel) { const r = rl(); const done = await pull(pullModel, (q) => r.question(q + " ")); r.close(); if (done) { const p = await probe("ollama", pullModel); console.log(`Tool calling: ${p.tools ? "works" : "didn't work"} (${p.note})`); } return done ? 0 : 1; }
      if (probeModel) {
        const pid = id ?? "ollama";
        if (!isLocalProvider(pid) && !flag("--allow-paid")) { console.log(`${PROVIDERS[pid].label} charges for requests. The probe is one tiny request (about 200 tokens); add --allow-paid to run it.`); return 1; }
        const p = await probe(pid, probeModel);
        console.log(`${pid} ${probeModel}: tool calling ${p.tools ? "works" : "didn't work"} · ${p.note}`);
        return p.tools ? 0 : 1;
      }
      await models(id, { all: flag("--all") });
      return 0;
    }
    case "doctor": await doctor(); return 0;
    case "config": return config(args);
    case "mode": {
      if (!args[0]) { for (const [m, about] of Object.entries(MODES)) console.log(`  ${m.padEnd(12)} ${about}`); return 0; }
      return config(["set", "BLINK_INTELLIGENCE_MODE", args[0]]);
    }
    case "keys": {
      const [sub = "list", id] = args;
      if (sub === "list") { for (const p of PROVIDER_IDS) if (PROVIDERS[p].keyEnv) console.log(`  ${PROVIDERS[p].label.padEnd(26)} ${keySource(p) ?? dim("none")}`); return 0; }
      if (sub === "set") return (await setKey(id as ProviderId, arg("--value"))) ? 0 : 1;
      if (sub === "delete") { console.log(deleteKey(id as ProviderId) ? `Deleted the ${id} key from the Keychain.` : `No ${id} key in the Keychain.`); return 0; }
      console.log("Use blink keys list | set <provider> | delete <provider>"); return 1;
    }
    case "usage": usage(Number(arg("--days") ?? 30)); return 0;
    case "connect": {
      const target = args[0];
      if (target === "chatgpt" || target === "codex") { console.log(connectChatGPT(flag("--remove"))); return 0; }
      if (target === "claude") { console.log(connectClaude(flag("--remove"))); return 0; }
      console.log("Use blink connect chatgpt | claude [--remove]"); return 1;
    }
    case undefined: case "help": case "--help": case "-h":
      console.log(`blink: settings and checks for Blink (start Blink itself with npm start)

  blink doctor                      check everything Blink needs
  blink providers                   providers, keys and whether each is reachable
  blink models [provider]           models and what they can do (--all, --pull <model>, --probe <model>)
  blink mode [mode]                 show or set the mode: ${Object.keys(MODES).join(", ")}
  blink config [list|get|set|unset] settings in ${CONFIG_FILE}
  blink keys [list|set|delete] <provider>   API keys in the macOS Keychain
  blink usage [--days N]            tokens, calls and spending, local and cloud
  blink connect chatgpt|claude      let the ChatGPT or Claude app use Blink's tools (--remove undoes it)`);
      return 0;
    default:
      console.log(`Unknown command ${cmd}. blink help lists them.`);
      return 1;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
