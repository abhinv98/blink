// Replays a voice test's saved recordings through macOS 26's recognisers (bin/transcribe26) and compares them with
// what the earlier recognisers heard on the same audio. Nothing is controlled.
//   node scripts/voice-replay.ts [~/.blink/voicelab/<run>]   (default: the latest run with guided prompts)
import { readFileSync, readdirSync, existsSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import path from "node:path";
import { BLINK_HOME, ROOT } from "../src/config.ts";

const runs = path.join(BLINK_HOME, "voicelab");
const dir = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? readdirSync(runs).sort().reverse().map((d) => path.join(runs, d)).find((d) => existsSync(path.join(d, "results.jsonl")) && readFileSync(path.join(d, "results.jsonl"), "utf8").includes('"prompt"'));
if (!dir) { console.log("No voice test with guided prompts found. Run npm run voice-test first."); process.exit(1); }
type Row = { prompt?: string; file: string; results: Record<string, { text: string; ms: number; accuracy?: number }> };
const rows: Row[] = readFileSync(path.join(dir, "results.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((r: Row) => r.prompt);
const spoken = (p: string) => p.replace(/\s*\.\.\.\s*\([^)]*\)\s*\.\.\.\s*/g, " ");
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
function errors(r: string[], h: string[]) { const d = Array.from({ length: r.length + 1 }, (_, i) => [i, ...Array(h.length).fill(0)]); for (let j = 1; j <= h.length; j++) d[0][j] = j; for (let i = 1; i <= r.length; i++) for (let j = 1; j <= h.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1)); return d[r.length][h.length]; }
const acc = (ref: string, hyp: string) => { const r = words(ref); return Math.max(0, 1 - errors(r, words(hyp)) / r.length); };

const t = spawn(path.join(ROOT, "bin", "transcribe26"), ["--hints", path.join(dir, "hints.txt"), ...(process.argv.includes("--install") ? ["--install"] : [])], { stdio: ["pipe", "pipe", "inherit"] });
const lines = createInterface({ input: t.stdout! });
const got = new Map<string, Record<string, { text: string; ms: number; error?: string }>>();
let missing = false;
lines.on("line", (l) => {
  const e = JSON.parse(l);
  if (e.event === "status" && e.status !== "installed") { missing = true; console.log(`Apple ${e.engine} ${e.locale}: ${e.status}`); }
  if (e.event === "installing") console.log(`Downloading Apple's ${e.engine} model for ${e.locale}…`);
  if (e.event === "error") console.log(`${e.engine ?? ""} ${e.locale ?? ""}: ${e.error}`);
  if (e.event === "result") got.set(e.file, e.results);
});
for (const r of rows) t.stdin!.write(r.file + "\n");
t.stdin!.end();
await new Promise((r) => t.on("exit", r));
if (!got.size || [...got.values()].every((x) => !Object.keys(x).length)) { console.log(missing ? "\nApple's new models aren't installed. Run this again with --install to download them (Apple's own models; you'll see their progress here)." : "No results."); process.exit(1); }

const engines = [...new Set(rows.flatMap((r) => [...Object.keys(r.results), ...Object.keys(got.get(r.file) ?? {}).map((k) => `apple26 ${k}`)]))];
const score = (r: Row, k: string) => { const x = k.startsWith("apple26 ") ? got.get(r.file)?.[k.slice(8)] : r.results[k]; return x ? { a: acc(spoken(r.prompt!), x.text), ms: x.ms, text: x.text } : undefined; };
const md = [`# Replay of ${path.basename(dir)}: ${rows.length} recordings`, "", "| Recogniser | Word accuracy | Exactly right | Median recognition time |", "| --- | ---: | ---: | ---: |"];
for (const k of engines) {
  const xs = rows.map((r) => score(r, k)).filter((x): x is NonNullable<typeof x> => !!x);
  const ms = xs.map((x) => x.ms).sort((a, b) => a - b);
  md.push(`| ${k} | ${Math.round((xs.reduce((n, x) => n + x.a, 0) / xs.length) * 100)}% | ${xs.filter((x) => x.a === 1).length}/${xs.length} | ${ms[Math.floor(ms.length / 2)]} ms |`);
}
md.push("", "Recognition time is after the recording ends; Blink also waits for the silence that ends a sentence (500 ms in the test).", "", "## Each recording", "");
for (const r of rows) md.push(`- **${spoken(r.prompt!)}**: ${engines.map((k) => { const x = score(r, k); return x ? `${k} "${x.text}"` : ""; }).filter(Boolean).join(" · ")}`);
writeFileSync(path.join(dir, "replay.md"), md.join("\n") + "\n");
console.log("\n" + md.slice(0, 4 + engines.length).join("\n") + `\n\nDetails: ${path.join(dir, "replay.md")}`);
