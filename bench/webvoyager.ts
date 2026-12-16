// WebVoyager on live sites (He et al. 2024): https://github.com/MinorJerry/WebVoyager
// Runs a subset through Blink's normal pipeline (typed command -> fast path or Claude), one fresh Chrome window per
// task, then a Claude judge decides success from the task, the reference answer, Blink's answer and the final page,
// the way WebVoyager's own auto-evaluator does. Writes bench/webvoyager-results.json.
//   node bench/webvoyager.ts [perSite=2] [data dir]
import { spawn, execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { Native } from "../src/native.ts";
import { resources, lowOnRoom } from "../src/agent.ts";

const PER_SITE = Number(process.argv[2] ?? 2);
const DATA = process.argv[3] ?? `${process.env.HOME}/blink-research/webvoyager`;
const SKIP = new Set(["Booking", "Google Flights"]); // their tasks name 2023-24 travel dates that can't be searched any more
const LOG = "logs/bench-webvoyager.jsonl";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const osa = (src: string) => execFileSync("osascript", ["-e", src]).toString().trim();

type Task = { web_name: string; id: string; ques: string; web: string };
const all: Task[] = readFileSync(`${DATA}/tasks.jsonl`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const refs = JSON.parse(readFileSync(`${DATA}/reference.json`, "utf8")) as Record<string, { answers: { id: number; type: string; ans: string }[] }>;
const bySite = new Map<string, Task[]>();
for (const t of all) if (!SKIP.has(t.web_name)) bySite.set(t.web_name, [...(bySite.get(t.web_name) ?? []), t]);
// spread the picks through each site's list rather than taking the first few
const tasks = [...bySite.values()].flatMap((ts) => Array.from({ length: PER_SITE }, (_, i) => ts[Math.floor((i * ts.length) / PER_SITE + ts.length / (2 * PER_SITE))]));
const refFor = (t: Task) => refs[t.web_name]?.answers.find((a) => a.id === Number(t.id.split("--")[1]));
const only = process.env.WV_ONLY ? new Set(process.env.WV_ONLY.split(",")) : null; // rerun chosen ids

writeFileSync(LOG, ""); // a fresh log for this run
const blink = spawn("node", ["src/main.ts", "--text"], { env: { ...process.env, BLINK_LOG: LOG }, stdio: ["pipe", "pipe", "inherit"] });
let out = "";
blink.stdout.on("data", (d) => { out += d; });
while (!out.includes("Blink ready")) await sleep(300);
const eyes = new Native(); // for the final screenshot the judge sees
await eyes.ready;

const audits = () => existsSync(LOG) ? readFileSync(LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
const results: Record<string, unknown>[] = [];
let win = ""; // the one Chrome window the whole run uses
const todo = tasks.filter((t) => !only || only.has(t.id));
for (const [i, t] of todo.entries()) {
  // never push the Mac over: wait (up to 2 minutes) for memory and disk to recover before opening another window
  for (let w = 0; w < 24 && lowOnRoom(); w++) { if (w === 0) console.log(`   waiting: Mac short on room ${JSON.stringify(resources())}`); await sleep(5000); }
  const host = new URL(t.web).hostname.replace(/^www\./, "");
  // every task runs in the same one window: its tab is pointed at the task's site
  let ready = false;
  for (let tries = 0; tries < 3 && !ready; tries++) { // a busy Chrome sometimes times out the script: wait and retry
    try {
      if (!win) win = osa(`tell application "Google Chrome"\nset w to make new window\nreturn id of w\nend tell`);
      osa(`tell application "Google Chrome"\nset w to (first window whose id is ${win})\nset URL of active tab of w to "${t.web}"\nset index of w to 1\nactivate\nend tell`);
      ready = true;
    } catch { win = ""; await sleep(5000); }
  }
  if (!ready) { console.log(`${i + 1}/${todo.length} skipped ${t.id}: Chrome didn't respond (harness, not Blink)`); continue; }
  await sleep(2500);
  const n0 = audits().length;
  const started = Date.now();
  blink.stdin.write(`On ${host}, in the Chrome window that's open: ${t.ques} Tell me the answer.\n`);
  let a: Record<string, any> = {};
  for (;;) {
    const got = audits()[n0];
    if (got) { a = got; break; }
    await sleep(500);
    if (Date.now() - started > 240_000) { blink.stdin.write("stop\n"); await sleep(3000); a = audits()[n0] ?? { ok: false, result: "timed out after 4 minutes", t: { afterStoppedMs: 240000 } }; break; }
  }
  try {
  const shot = await eyes.call("window_shot", { app: "Google Chrome", maxWidth: 1100 });
  const ref = refFor(t);
  const verdict = await judge(t, ref?.ans ?? "(none)", String(a.result ?? ""), shot.ok ? String(shot.path) : undefined);
  const r = { id: t.id, site: t.web_name, task: t.ques, reference: ref?.ans, answer: a.result, success: verdict.success, why: verdict.why,
    seconds: Math.round((a.t?.afterStoppedMs ?? Date.now() - started) / 100) / 10, costUsd: a.costUsd ?? 0, model: a.model, path: a.path,
    modelCalls: a.modelCalls, steps: a.steps?.length ?? 0, looks: a.looks?.length ?? 0 };
  results.push(r);
  console.log(`${i + 1}/${todo.length} ${verdict.success ? "✓" : "✗"} ${t.id} ${r.seconds}s $${Number(r.costUsd).toFixed(4)} mem ${resources().memFreePct}%  ${String(a.result ?? "").slice(0, 90)}`);
  writeFileSync(process.env.WV_OUT ?? "bench/webvoyager-results.json", JSON.stringify(results, null, 1));
  } finally { // tabs the task opened go; the window and its first tab stay for the next task
    try { osa(`tell application "Google Chrome"\nset w to (first window whose id is ${win})\nrepeat while (count of tabs of w) > 1\nclose last tab of w\nend repeat\nend tell`); } catch {}
  }
  await sleep(800);
}

const ok = results.filter((r) => r.success).length;
const secs = results.map((r) => Number(r.seconds)).sort((x, y) => x - y);
const cost = results.reduce((s, r) => s + Number(r.costUsd), 0);
console.log(`\nWebVoyager subset: ${ok}/${results.length} (${Math.round((100 * ok) / results.length)}%) · median ${secs[Math.floor(secs.length / 2)]}s · mean $${(cost / results.length).toFixed(4)}/task · total $${cost.toFixed(3)}`);
try { if (win) osa(`tell application "Google Chrome" to close (every window whose id is ${win})`); } catch {}
blink.stdin.end(); eyes.close();
process.exit(0);

// A strict judge, as in WebVoyager's auto-evaluation: success only if the answer (backed by the final page) does the task.
async function judge(t: Task, reference: string, answer: string, shotPath?: string): Promise<{ success: boolean; why: string }> {
  const content: any[] = [{ type: "text", text: `You judge a web agent on the WebVoyager benchmark. Be strict.
Task (on ${t.web}): ${t.ques}
Reference answer from the benchmark (may be outdated; live sites change, so a different but correct and current answer counts): ${reference}
Agent's final answer: ${answer || "(none)"}
The screenshot is the agent's final browser page.
Did the agent complete the task? Every requirement in the task must be met, and the answer must be supported by the page or be plainly correct.
Reply with exactly one line: SUCCESS: <short reason> or FAIL: <short reason>.` }];
  if (shotPath) content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: readFileSync(shotPath).toString("base64") } });
  async function* msg() { yield { type: "user" as const, message: { role: "user" as const, content }, parent_tool_use_id: null, session_id: "" }; }
  let text = "";
  for await (const m of query({ prompt: msg(), options: { model: "claude-sonnet-5-5", tools: [], settingSources: [], strictMcpConfig: true, maxTurns: 1,
    env: { ...process.env, ENABLE_CLAUDEAI_MCP_SERVERS: "false", MAX_THINKING_TOKENS: "0" } } })) {
    if (m.type === "result" && m.subtype === "success") text = m.result;
  }
  return { success: /^\s*SUCCESS/i.test(text), why: text.replace(/^\s*(SUCCESS|FAIL):?\s*/i, "").slice(0, 200) };
}
