// Transcribes a voice test's saved recordings with an Ollama speech model (default frozenlab/qwen3-asr:0.6b) and
// saves the results next to them (replay-<name>.jsonl) for node scripts/voice-score.ts. Nothing is controlled.
//   node scripts/voice-asr.ts [run dir] [--model frozenlab/qwen3-asr:0.6b] [--names]   (--names: the app and
//   profile names go in a system message, which Qwen3-ASR can use as context)
import { readFileSync, readdirSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BLINK_HOME } from "../src/config.ts";
const args = process.argv.slice(2);
const opt = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const model = opt("--model") ?? "frozenlab/qwen3-asr:0.6b", names = args.includes("--names");
const runs = path.join(BLINK_HOME, "voicelab");
const dirs = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--model");
const targets = dirs.length ? dirs : readdirSync(runs).map((d) => path.join(runs, d)).filter((d) => existsSync(path.join(d, "results.jsonl")) && readFileSync(path.join(d, "results.jsonl"), "utf8").includes('"prompt"'));
const tag = `${model.split("/").pop()!.replace(/:/g, "-")}${names ? "+names" : ""}`;
for (const dir of targets) {
  const rows = readFileSync(path.join(dir, "results.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((r) => r.prompt && existsSync(r.file));
  const hints = existsSync(path.join(dir, "hints.txt")) ? readFileSync(path.join(dir, "hints.txt"), "utf8").split("\n").slice(0, 60).join(", ") : "";
  const out: string[] = [];
  for (const r of rows) {
    const messages = [...(names && hints ? [{ role: "system", content: hints }] : []), { role: "user", content: "", images: [readFileSync(r.file).toString("base64")] }];
    const t0 = performance.now();
    const res = await fetch("http://127.0.0.1:11434/api/chat", { method: "POST", body: JSON.stringify({ model, stream: false, keep_alive: "10m", messages }) });
    const j = (await res.json()) as { message?: { content?: string }; error?: string };
    const text = (j.message?.content ?? "").replace(/^[\s\S]*<asr_text>/, "").trim();
    out.push(JSON.stringify({ file: r.file, text, ms: Math.round(performance.now() - t0), error: j.error }));
  }
  writeFileSync(path.join(dir, `replay-${tag}.jsonl`), out.join("\n") + "\n");
  console.log(`${path.basename(dir)}: ${rows.length} recordings → replay-${tag}.jsonl`);
}
