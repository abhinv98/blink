// Scores ways of turning a voice test's recordings into commands, on what Blink would do (not word accuracy), using
// the transcripts saved by npm run voice-test. Nothing is controlled and nothing is re-recorded.
//   node scripts/voice-score.ts [~/.blink/voicelab/<run>]
import { readFileSync, readdirSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BLINK_HOME } from "../src/config.ts";
import { intentOf, correct, choose } from "../src/hearing.ts";

const runs = path.join(BLINK_HOME, "voicelab");
const dir = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? readdirSync(runs).sort().reverse().map((d) => path.join(runs, d)).find((d) => existsSync(path.join(d, "results.jsonl")) && readFileSync(path.join(d, "results.jsonl"), "utf8").includes('"prompt"'));
if (!dir) { console.log("No guided voice test found."); process.exit(1); }
type R = { text: string; ms: number };
type Row = { prompt?: string; file: string; endpointMs: number; results: Record<string, R> };
const rows: Row[] = readFileSync(path.join(dir, "results.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((r: Row) => r.prompt);
// Other recognisers run later on the same recordings (scripts/voice-asr.ts): replay-<name>.jsonl, one line per file.
const extra = readdirSync(dir).filter((f) => /^replay-.*\.jsonl$/.test(f)).map((f) => f.slice(7, -6));
for (const name of extra) {
  const byFile = new Map(readFileSync(path.join(dir, `replay-${name}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l)).map((x: { file: string; text: string; ms: number }) => [x.file, x]));
  for (const r of rows) { const x = byFile.get(r.file); if (x) r.results[name] = { text: x.text, ms: x.ms }; }
}

// What each prompt asks Blink to do. Where a recording plainly isn't the prompt (every recogniser agrees on other
// words), the expectation follows what was said, or the recording is left out as not a command.
const EXPECT: Record<string, string> = {
  "Open Chrome": "open_app:Google Chrome", "Close all the tabs": "key:cmd+shift+w", "Now close all the tabs that are open in Chrome right now": "key:cmd+shift+w",
  "Quit VS Code": "quit_app:Visual Studio Code", "Close Apple Music": "quit_app:Music", "Open Kiro": "open_app:Kiro", "Open the ecultify profile": "profile:ecultify",
  "Open profile five": "profile#5", "What profiles do I have": "list_profiles", "How many tabs do I have": "count_tabs", "What apps are running": "list_apps",
  "Switch to Chrome": "open_app:Google Chrome", "Go to my second tab": "key:cmd+2", "Get rid of this tab": "key:cmd+w", "Turn the sound down a little": "volume:down",
  "Open Notes and type buy milk": "model|buy milk", "Can you open the ... (pause one second) ... ecultify profile in Chrome": "profile:ecultify",
  "Search for ... (pause one second) ... best pizza near me": "search:best pizza near me", "Open the Abhinav profile": "profile:abhinav", "Make the text bigger": "key:cmd+=",
};
const consensus = (r: Row) => Object.values(r.results).map((x) => x.text.toLowerCase());
function expected(r: Row): string | null {
  const said = consensus(r);
  if (said.every((t) => /it's over|next screen|next thing/.test(t))) return null; // talking to the tester, not a command
  if (r.prompt === "Open Chrome" && said.filter((t) => /profile/.test(t)).length >= 2) return "profile:ecultify"; // said "open chrome with ecultify profile"
  return EXPECT[r.prompt!] ?? null;
}
const ok = (want: string, intent: string, text: string) => (want.startsWith("model|") ? intent === "model" && text.toLowerCase().includes(want.slice(6)) : intent === want);

type Way = { name: string; run: (r: Row) => Promise<{ text: string; intent: string; ms: number; second?: boolean }> };
const live = (k: string) => (r: Row) => r.results[k] ?? { text: "", ms: 0 };
const endpoint = (r: Row, understood: boolean) => (understood ? 250 : r.endpointMs); // a complete command ends sooner
const raw = (k: string): Way => ({ name: `${k}, as heard`, run: async (r) => { const x = live(k)(r); const i = intentOf(x.text); return { text: x.text, intent: i, ms: r.endpointMs + x.ms }; } });
const fixed = (k: string): Way => ({ name: `${k} + corrections`, run: async (r) => { const x = live(k)(r); const c = correct(x.text); const i = intentOf(c.text); return { text: c.text, intent: i, ms: endpoint(r, i !== "model") + x.ms }; } });
const combo = (k: string, second = "whisper"): Way => ({ name: `${k} + corrections + ${second} when needed`, run: async (r) => {
  const x = live(k)(r), w = r.results[second];
  let asked = false;
  const c = await choose(x.text, w ? async () => { asked = true; return w.text; } : undefined);
  return { text: c.text, intent: c.intent, ms: endpoint(r, !asked && c.intent !== "model") + x.ms + (asked ? w!.ms : 0), second: asked };
} });
const ways: Way[] = [raw("apple en-US"), raw("apple en-IN"), raw("whisper"), ...extra.map(raw), fixed("apple en-US"), fixed("apple en-IN"), fixed("whisper"), ...extra.map(fixed),
  combo("apple en-US"), combo("apple en-IN"), ...extra.map((e) => combo("apple en-US", e))];

const scored = rows.map((r) => ({ r, want: expected(r) })).filter((x): x is { r: Row; want: string } => !!x.want);
const md = [`# Commands from ${path.basename(dir)}: ${scored.length} recordings`, "", "Correct = Blink would do what was asked. Time = silence wait + recognition (+ whisper when asked), from the saved timings.", "",
  "| Way | Correct | Median time | Slowest | whisper asked |", "| --- | ---: | ---: | ---: | ---: |"];
const detail: string[] = [];
for (const w of ways) {
  const out = await Promise.all(scored.map(async ({ r, want }) => ({ r, want, ...(await w.run(r)) })));
  const good = out.filter((o) => ok(o.want, o.intent, o.text));
  const ms = out.map((o) => o.ms).sort((a, b) => a - b);
  md.push(`| ${w.name} | ${good.length}/${out.length} | ${ms[Math.floor(ms.length / 2)]} ms | ${ms.at(-1)} ms | ${out.filter((o) => o.second).length} |`);
  detail.push(`\n## ${w.name}\n`, ...out.filter((o) => !ok(o.want, o.intent, o.text)).map((o) => `- wanted ${o.want}: "${o.text}" → ${o.intent}`));
}
writeFileSync(path.join(dir, "commands.md"), [...md, ...detail].join("\n") + "\n");
console.log(md.join("\n") + `\n\nWhat each way got wrong: ${path.join(dir, "commands.md")}`);
