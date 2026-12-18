// Voice test: hands-free capture and transcription only. Nothing on the Mac is controlled: Blink isn't running, no
// model is asked, and "what Blink would do" is worked out on paper (the fast path and name matching, no dispatch).
//
//   npm run voice-test                 guided: 20 commands, say each one, press Enter for the next
//   npm run voice-test -- --free       say anything; Ctrl+C to finish
//   npm run voice-test -- --file x.wav replay a recording through the same pipeline
//   options: --locales en-US,en-IN  --no-whisper  --complete 500  --incomplete 1500  --margin 10
//
// Each utterance goes through the lab's own audio-based voice detection (bin/voicelab), then Apple's on-device
// recogniser in each locale and whisper.cpp on the same audio. Results: ~/.blink/voicelab/<time>/ (results.jsonl,
// summary.md and every utterance as a WAV file, so recordings can be replayed after a change).
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
import path from "node:path";
import { BLINK_HOME, ROOT } from "../src/config.ts";
import { startWhisper, transcribe, whisperBinary, WHISPER_MODEL } from "../src/whisper.ts";
import { chromeProfilesInOrder, installedApps, resolveApp } from "../src/names.ts";
import { fastPlan } from "../src/fastpath.ts";
import { isProfileCommand } from "../src/profiles.ts";
import { choose, completeNow } from "../src/hearing.ts";

const args = process.argv.slice(2);
const opt = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const FREE = args.includes("--free"), FILE = opt("--file"), WHISPER = !args.includes("--no-whisper");
const LOCALES = (opt("--locales") ?? "en-US,en-IN").split(",");
const BIN = path.join(ROOT, "bin", "voicelab");

export const PROMPTS = [
  "Open Chrome", "Close all the tabs", "Now close all the tabs that are open in Chrome right now", "Quit VS Code", "Close Apple Music",
  "Open Kiro", "Open the ecultify profile", "Open profile five", "What profiles do I have", "How many tabs do I have",
  "What apps are running", "Switch to Chrome", "Go to my second tab", "Get rid of this tab", "Turn the sound down a little",
  "Open Notes and type buy milk", "Can you open the ... (pause one second) ... ecultify profile in Chrome",
  "Search for ... (pause one second) ... best pizza near me", "Open the Abhinav profile", "Make the text bigger",
];
const spoken = (p: string) => p.replace(/\s*\.\.\.\s*\([^)]*\)\s*\.\.\.\s*/g, " ");

// ---------- scoring ----------
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
function wordErrors(ref: string[], hyp: string[]): number {
  const d = Array.from({ length: ref.length + 1 }, (_, i) => [i, ...Array(hyp.length).fill(0)]);
  for (let j = 1; j <= hyp.length; j++) d[0][j] = j;
  for (let i = 1; i <= ref.length; i++) for (let j = 1; j <= hyp.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1));
  return d[ref.length][hyp.length];
}
const accuracy = (ref: string, hyp: string) => { const r = words(ref); return r.length ? Math.max(0, 1 - wordErrors(r, words(hyp)) / r.length) : 0; };
// What Blink would do with these words, without doing it.
function wouldDo(text: string): string {
  if (!text.trim()) return "nothing heard";
  if (isProfileCommand(text)) return "Chrome profile command";
  const plan = fastPlan(text);
  if (!plan) return "→ model";
  return plan.steps.map((s) => {
    if (s.cmd === "open_app" || s.cmd === "quit_app") { const r = resolveApp(String(s.args?.name ?? "")); return `${s.cmd} ${"name" in r ? r.name : "generic" in r ? "(which app?)" : `${s.args?.name} (not installed)`}`; }
    return `${s.cmd} ${JSON.stringify(s.args ?? {})}`;
  }).join(", ");
}

// ---------- run ----------
if (!existsSync(BIN)) { console.log("Build the voice lab first: sh scripts/build-native.sh"); process.exit(1); }
const blinkRunning = (() => { try { return execFileSync("pgrep", ["-f", "node src/main.ts"], { encoding: "utf8" }).trim(); } catch { return ""; } })();
if (blinkRunning && !FILE) { console.log("Blink is running and would act on what you say. Quit it first (Ctrl+C in its terminal), then run this again."); process.exit(1); }

const dir = path.join(BLINK_HOME, "voicelab", new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-"));
mkdirSync(dir, { recursive: true });
const hints = [...new Set(["Blink", "VS Code", "Visual Studio Code", "Apple Music", "Kiro", ...chromeProfilesInOrder().map((p) => p.name), ...installedApps()])].slice(0, 100);
writeFileSync(path.join(dir, "hints.txt"), hints.join("\n"));
const prompt = hints.slice(0, 40).join(", ");

let whisperOk = false;
if (WHISPER) {
  if (!whisperBinary() || !existsSync(WHISPER_MODEL)) console.log("whisper.cpp or its model is missing: testing Apple's recogniser only.");
  else { process.stdout.write("Loading whisper… "); const err = await startWhisper({ port: 8179, language: "en" }); whisperOk = !err; console.log(err ?? "ready"); }
}

type Row = { prompt?: string; n: number; file: string; endpointMs: number; held: boolean; speechMs: number; peakDb: number; noiseDb: number; clipped: number;
  results: Record<string, { text: string; ms: number; accuracy?: number; wouldDo: string }> };
const rows: Row[] = [];
let current = FREE || FILE ? undefined : 0;
const perPrompt = new Map<number, number>();
let advance: ReturnType<typeof setTimeout> | undefined;
let lastFast = false, heardSound = false, silentSeconds = 0;
const combined: { prompt?: string; intent: string; readyMs: number; asked: boolean }[] = [];

const lab = spawn(BIN, [...(FILE ? ["--file", FILE] : []), "--out", dir, "--locales", LOCALES.join(","), "--hints", path.join(dir, "hints.txt"),
  ...["--complete", "--incomplete", "--margin"].flatMap((k) => (opt(k) ? [k, opt(k)!] : []))], { stdio: ["pipe", "pipe", "inherit"] });
const showPrompt = () => {
  if (current === undefined) return;
  if (current >= PROMPTS.length) { finish(); return; }
  console.log(`\n[${current + 1}/${PROMPTS.length}] Say:  ${PROMPTS[current]}\n        (it moves on by itself after you've said it; Enter skips)`);
};
createInterface({ input: lab.stdout! }).on("line", async (line) => {
  let e: Record<string, any>;
  try { e = JSON.parse(line); } catch { return; }
  if (e.event === "ready") { console.log(`Listening on ${e.mic ?? e.source} (${e.sampleRate} Hz, ${e.channels} channel${e.channels === 1 ? "" : "s"}). Nothing on the Mac is controlled.`); showPrompt(); }
  if (e.event === "error") console.log(`voice lab: ${e.error}`);
  if (e.event === "level") {
    silentSeconds = e.silentPct === 100 || e.peakDb < -50 ? silentSeconds + 1 : 0;
    if (e.peakDb > -45 && !heardSound) { heardSound = true; console.log(`\x1b[2m   (sound from the mic: ${e.peakDb} dB)\x1b[0m`); }
    if (silentSeconds === 6 && !heardSound) console.log(`   The mic isn't picking up a voice (loudest sound in the last 6 s: ${e.peakDb} dB; speech into a headset is usually -30 to -10 dB). If you're talking: check the earbuds aren't muted, then in System Settings → Sound → Input pick them again and watch the level bar move as you speak, or reconnect them. Then run this again.`);
  }
  if (e.event === "mic_restart") console.log(`\x1b[2m   (microphone restarted: ${e.reason}; now ${e.sampleRate} Hz)\x1b[0m`);
  if (e.event === "hold") process.stdout.write(`   … waiting (sentence looks unfinished${e.word ? `: "${e.word}"` : ""})\n`);
  // The words so far already make a complete command: the lab may end the sentence after a short pause.
  if (e.event === "partial") { const fast = completeNow(e.text); if (fast !== lastFast) { lab.stdin?.write(fast ? "fast\n" : "slow\n"); lastFast = fast; } }
  if (e.event === "speech_start") lastFast = false;
  if (e.event === "ignored") process.stdout.write(`\x1b[2m   (ignored a quiet sound: ${e.peakDb} dB, ${e.speechMs} ms)\x1b[0m\n`);
  // More speech straight after an utterance is the rest of the same sentence (it was cut off): stay on this prompt.
  if (e.event === "speech_start" && advance) { clearTimeout(advance); advance = undefined; }
  if (e.event !== "utterance") return;
  const p = current !== undefined ? PROMPTS[current] : undefined;
  // A sound with no words (a breath, a cough): not an utterance, and the prompt stays.
  const anyWords = Object.values(e.results as Record<string, { text: string }>).some((r) => /[a-z0-9]/i.test(r.text));
  if (!anyWords) { process.stdout.write(`\x1b[2m   (a sound with no words, ignored)\x1b[0m\n`); return; }
  if (current !== undefined) perPrompt.set(current, (perPrompt.get(current) ?? 0) + 1);
  const results: Row["results"] = {};
  for (const [id, r] of Object.entries(e.results as Record<string, { text: string; ms: number }>)) results[`apple ${id}`] = { text: r.text, ms: r.ms, wouldDo: wouldDo(r.text) };
  if (whisperOk) {
    const t0 = performance.now();
    const w = await transcribe(e.file, { port: 8179, prompt }).catch(() => ({ text: "" }));
    results.whisper = { text: w.text, ms: Math.round(performance.now() - t0), wouldDo: wouldDo(w.text) };
  }
  if (p) for (const r of Object.values(results)) r.accuracy = accuracy(spoken(p), r.text);
  // The way Blink would hear it: Apple's live words (US English), corrected, with whisper only when they aren't a command.
  const liveKey = `apple ${LOCALES[0]}`;
  let asked = false;
  const pick = await choose(results[liveKey]?.text ?? "", results.whisper ? async () => { asked = true; return results.whisper.text; } : undefined);
  const readyMs = e.endpointMs + (results[liveKey]?.ms ?? 0) + (asked ? results.whisper.ms : 0);
  combined.push({ prompt: p, intent: pick.intent, readyMs, asked });
  const row: Row = { prompt: p, n: e.n, file: e.file, endpointMs: e.endpointMs, held: e.heldForIncomplete, speechMs: e.speechMs, peakDb: e.peakDb, noiseDb: e.noiseDb, clipped: e.clippedSamples, results };
  rows.push(row);
  appendFileSync(path.join(dir, "results.jsonl"), JSON.stringify(row) + "\n");
  if (current !== undefined && !finished) { if (advance) clearTimeout(advance); advance = setTimeout(() => { advance = undefined; if (current !== undefined) { current++; showPrompt(); } }, 2500); }
  if (p) console.log(`   for: "${spoken(p)}"`);
  console.log(`   heard (${(e.speechMs / 1000).toFixed(1)} s of speech, ended after ${e.endpointMs} ms of silence${e.heldForIncomplete ? ", waited for the rest" : ""}; level ${e.peakDb} dB, noise ${e.noiseDb} dB${e.clippedSamples ? `, ${e.clippedSamples} clipped samples` : ""}):`);
  console.log(`   \x1b[1mBlink would: ${pick.intent}\x1b[0m  (${asked ? "whisper asked" : "Apple's words"}${pick.corrected ? `, corrected from "${pick.corrected}"` : ""}; ready about ${readyMs} ms after you stopped)`);
  for (const [k, r] of Object.entries(results)) console.log(`     ${k.padEnd(13)} ${r.accuracy !== undefined ? `${String(Math.round(r.accuracy * 100)).padStart(3)}%` : "    "}  ${String(r.ms).padStart(5)} ms  "${r.text}"  ${"\x1b[2m"}${r.wouldDo}\x1b[0m`);
});
lab.on("exit", () => finish());

if (current !== undefined) createInterface({ input: process.stdin }).on("line", (l) => {
  if (current === undefined) return;
  if (advance) { clearTimeout(advance); advance = undefined; }
  if (!perPrompt.has(current)) perPrompt.set(current, -1); // skipped
  current++; showPrompt();
});
process.on("SIGINT", () => finish());

let finished = false;
function finish() {
  if (finished) return; finished = true;
  lab.stdin?.end();
  const md: string[] = [`# Voice test ${path.basename(dir)}`, "", `Recognisers: ${[...LOCALES.map((l) => `Apple ${l}`), ...(whisperOk ? ["whisper small"] : [])].join(", ")}. ${rows.length} utterances.`, ""];
  const engines = [...new Set(rows.flatMap((r) => Object.keys(r.results)))];
  const scored = rows.filter((r) => r.prompt);
  if (scored.length) {
    md.push("| Recogniser | Word accuracy | Exactly right | Median time after you stopped |", "| --- | ---: | ---: | ---: |");
    for (const k of engines) {
      const xs = scored.map((r) => r.results[k]).filter(Boolean);
      const acc = xs.reduce((n, r) => n + (r.accuracy ?? 0), 0) / Math.max(1, xs.length);
      const exact = xs.filter((r) => (r.accuracy ?? 0) === 1).length;
      const times = scored.map((r) => r.endpointMs + (r.results[k]?.ms ?? 0)).sort((a, b) => a - b);
      md.push(`| ${k} | ${Math.round(acc * 100)}% | ${exact}/${xs.length} | ${times[Math.floor(times.length / 2)] ?? "–"} ms |`);
    }
    const cut = [...perPrompt.entries()].filter(([, n]) => n > 1).map(([i]) => PROMPTS[i]);
    const missed = PROMPTS.filter((_, i) => perPrompt.get(i) === -1);
    md.push("", `Sentences split in two (cut off early): ${cut.length ? cut.join("; ") : "none"}.`, `Skipped or not detected: ${missed.length ? missed.join("; ") : "none"}.`);
  }
  if (combined.length) {
    const ms = combined.map((c) => c.readyMs).sort((a, b) => a - b);
    md.push("", `Blink's way (Apple live + corrections + whisper when needed): median ${ms[Math.floor(ms.length / 2)]} ms after you stopped, slowest ${ms.at(-1)} ms, whisper asked ${combined.filter((c) => c.asked).length} of ${combined.length}. What it would do for each is under "Every utterance"; node scripts/voice-score.ts scores it.`);
  }
  md.push("", "## Every utterance", "");
  for (const r of rows) md.push(`- ${r.prompt ? `**${spoken(r.prompt)}**` : `#${r.n}`}: ${Object.entries(r.results).map(([k, x]) => `${k}: "${x.text}"${x.accuracy !== undefined ? ` (${Math.round(x.accuracy * 100)}%)` : ""}`).join(" · ")}`);
  writeFileSync(path.join(dir, "summary.md"), md.join("\n") + "\n");
  console.log("\n" + md.slice(0, 12).join("\n") + `\n\nSaved ${dir} (summary.md, results.jsonl and the recordings).`);
  setTimeout(() => process.exit(0), 300);
}
