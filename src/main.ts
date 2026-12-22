// Blink: speak, and the Mac does it.
//   node src/main.ts            voice + typed commands
//   node src/main.ts --text     typed commands only (no microphone)
//   node src/main.ts --no-agent fast path only (no model)
// Every request is written to logs/audit.jsonl with a full timing breakdown; `npm run report` summarises it.
import { pttKeyName } from "./config.ts"; // first: loads settings before other modules read them
import { existsSync, mkdirSync, appendFileSync, createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { Native, type Reply } from "./native.ts";
import { summarizeSteps, type Step } from "./trace.ts";
import { fastPlan, normalize, appName, closestProfile } from "./fastpath.ts";
import { type Trace, CANVAS_HTML, SCOLD, PARALLEL, chromeProfiles, DRY, resources, lowOnRoom, safeToRetry, type TurnStats } from "./agent.ts";
import { Brains, loadIntelligence, tierFor, GAVE_UP } from "./intelligence.ts";
import { executePlan, handOff } from "./fastrun.ts";
import { runModelTask, modelOutcome } from "./orchestrate.ts";
import { installLocalOnlyGuard } from "./netguard.ts";
import { fenced } from "./policy.ts";
import { isProfileCommand, profileCommand } from "./profiles.ts";
import { COUNT_TABS, LIST_APPS } from "./hearing.ts";
import { startHandsFree, VOICELAB, type Hearing } from "./listen.ts";
import { chromeProfilesInOrder, installedApps } from "./names.ts";
import { Task, track, cancelAll } from "./task.ts";
import type { Candidate } from "./providers/router.ts";
import { PROVIDERS } from "./providers/registry.ts";
import { redact } from "./providers/types.ts";
import { OUTCOME_TEXT, check, type Outcome } from "./verify.ts";
import type { ProviderId } from "./providers/types.ts";
const PROVIDER_LABEL = (p: ProviderId) => PROVIDERS[p]?.label ?? p;
import { Focus } from "./focus.ts";
import { startWhisper, stopWhisper, transcribe, whisperBinary, WHISPER_MODEL } from "./whisper.ts";
import { Tutorial } from "./tutorial.ts";
import { BLINK_HOME, ROOT } from "./config.ts";
import { APP_MODE, AUDIT_LOG } from "./paths.ts";
import { writeFileSync } from "node:fs";
import path from "node:path";

const args = new Set(process.argv.slice(2));
const VOICE = !args.has("--text");
// Which models Blink may think with: none (native commands only), local, cloud, or a mix. See src/intelligence.ts.
const INTEL = await loadIntelligence({ noAgent: args.has("--no-agent") });
// Local Only and native modes: this process refuses any network request that isn't to this Mac (src/netguard.ts),
// and speech must be recognised on the Mac.
const LOCAL_ONLY = INTEL.cfg.mode === "local" || INTEL.cfg.mode === "native";
if (LOCAL_ONLY && process.env.BLINK_NETWORK_GUARD !== "0") installLocalOnlyGuard();
const SILENCE_MS = Number(process.env.BLINK_SILENCE_MS ?? 550);
const LOCALE = process.env.BLINK_LOCALE ?? "en-US";
// ptt: hold the push-to-talk key (Right Option by default) while you talk (exact, never hears what isn't for it). wake: always listening, acts only on "Blink, …".
// always: acts on everything it hears.
const MODE = (process.env.BLINK_MODE ?? "ptt") as "ptt" | "wake" | "always";
const SPEECH_SILENCE_MS = MODE === "ptt" ? SILENCE_MS : Math.max(SILENCE_MS, 900);
const SESSION = randomUUID().slice(0, 8);
const LOG = process.env.BLINK_LOG ?? AUDIT_LOG; // a checkout: <blink>/logs, wherever it starts from; the app: ~/Library/Logs/Blink
mkdirSync(path.dirname(LOG), { recursive: true });

const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const sec = (ms: number) => `${(ms / 1000).toFixed(2)}s`;

// "Any language" needs whisper.cpp and its model; without them, Apple's recogniser in the set language takes over.
if (process.env.BLINK_STT === "whisper" && (!whisperBinary() || !existsSync(WHISPER_MODEL))) {
  console.log(`Any-language speech needs ${whisperBinary() ? "its model" : "whisper.cpp (brew install whisper-cpp)"}: run npm run setup. Using Apple speech (${process.env.BLINK_LOCALE ?? "en-US"}) for now.`);
  process.env.BLINK_STT = "apple";
}
const native = new Native();
const ready = await native.ready;
if (ready.actionPolicy !== 1) {
  native.close();
  throw new Error("Outdated blinkd. Run npm run build:native and restart Blink.");
}
const STOP_KEY = ready.emergencyStop as string | undefined;
if (!STOP_KEY) console.log(dim("The emergency stop shortcut needs the new native helper: run npm run build:native."));
else if (STOP_KEY === "off" && process.env.BLINK_STOP_KEY && !/^(off|none)$/i.test(process.env.BLINK_STOP_KEY)) console.log(`BLINK_STOP_KEY "${process.env.BLINK_STOP_KEY}" isn't usable: it needs one key plus ctrl, option or cmd. The emergency stop shortcut is off.`);
if (!ready.accessibility) {
  console.log(APP_MODE
    ? "Accessibility permission is missing. Open System Settings → Privacy & Security → Accessibility and allow Blink.app, then restart Blink."
    : "Accessibility permission is missing. Open System Settings → Privacy & Security → Accessibility and allow your terminal app, then restart.");
}
void native.call("prime"); // browsers and Electron apps build their accessibility trees only when asked
void native.call("canvas", { action: "preload", html: CANVAS_HTML }); // so "open a canvas" appears instantly

const focus = new Focus(native);
let pendingConfirm: ((answer: string) => void) | null = null; // a confirm question from Claude waiting for your answer
let brains: Brains | null = null;
let canvasOpen = false; // shared by every engine: what the user sees doesn't depend on which model drew it
let stopEpoch = 0; // bumped by stop: a fast-path plan in progress checks it before each step
// Asks you something on the island and waits for the spoken (or typed) answer.
function ask(question: string, options?: string[]): Promise<string> {
  if (pendingConfirm) return Promise.resolve("no, another question is pending");
  return new Promise((resolve) => {
    native.hud([question, ...(options ?? [])].join("\u001f"), "confirm"); // the island shows the options as chips
    console.log(`? ${question}${options?.length ? `  ${options.map((o, i) => `${i + 1}. ${o}`).join("  ")}` : ""}  ${dim(options?.length ? "(say or type the number or name; yes takes 1)" : "(answer by voice or type yes / no)")}`);
    const timer = setTimeout(() => { pendingConfirm = null; resolve("no answer within 60 s: do not proceed"); }, 60000);
    pendingConfirm = (answer: string) => { clearTimeout(timer); pendingConfirm = null; console.log(dim(`   answer: ${answer}`)); resolve(answer); };
  });
}
native.ask = ask;
{ const scr = await native.call("screen"); if (scr.ok) process.env.BLINK_SCREEN = `${scr.w}x${scr.h}`; }
if (INTEL.cfg.mode !== "native") {
  brains = new Brains(INTEL, native, focus, { ask, onText: (t) => native.hud(t, "done"), onActionsDone: () => native.hud("Done", "done") });
  if (INTEL.note) console.log(dim(INTEL.note));
  const first = brains.primary();
  if (first && !first.upgrade) { // a paid model waiting for your yes isn't warmed up
    // Warming up must not hold up instant commands or the microphone: commands for this engine wait on the same promise.
    const eng = brains.engine(first);
    eng.ready = eng.warm().then((ms) => { console.log(dim(`${first.provider} ${first.model} ready in ${sec(ms)}`)); return ms; })
      .catch((err) => { console.error(`${first.provider} warm-up failed: ${redact(String((err as Error)?.message ?? err)).slice(0, 200)}`); return 0; });
  }
}

if (!brains && !args.has("--no-agent")) console.log("No model set up: Blink runs its instant commands by voice (tabs, apps, links, find, zoom, scroll, windows). For anything that needs thinking, run npm run setup to use a free local model with Ollama or your own API key, or ask in the Claude or ChatGPT app, which can use Blink's tools.");

{ const room = resources(); if (lowOnRoom(room)) console.log(`⚠ The Mac is short on room: ${room.memFreePct}% memory available, ${room.diskFreeGB} GB disk free. Blink will reuse windows and won't start parallel helpers until there's more.`); }

// ---------- app-aware snapshot, taken while you are still talking ----------
let appNames: string[] = [];
async function refreshApps() { const r = await native.call("apps"); if (r.ok) appNames = (r.apps as { name: string }[]).map((a) => a.name.replace(/‎/g, "")); }
await refreshApps();
setInterval(refreshApps, 5000).unref();

function namedApp(text: string): string | undefined {
  const t = ` ${normalize(text)} `;
  // "chrome" should find "Google Chrome"; longest match wins
  return appNames
    .filter((n) => n.length > 2)
    .map((n) => ({ n, key: n.toLowerCase().replace(/^google /, "") }))
    .filter(({ key }) => t.includes(` ${key} `) || t.includes(` ${key}'`))
    .sort((a, b) => b.key.length - a.key.length)[0]?.n;
}

// While you talk to Blink its terminal is often in front, so "this page" means the app you were using before it.
const currentApp = (front: string) => focus.current(front);

const BROWSERS = /chrome|safari|opera|brave|edge|arc|firefox|comet|vivaldi/i;
// The browser a command means: one it names, else the one you were using.
function currentBrowser(text: string, front: string): string | undefined {
  const named = namedApp(text);
  if (named && BROWSERS.test(named)) return named;
  const cur = currentApp(front);
  return cur && BROWSERS.test(cur) ? cur : appNames.find((n) => BROWSERS.test(n));
}
const QUESTION = /\b(find|what|what's|whats|which|who|when|where|how (many|much|long|old|big)|tell me|read|summari[sz]e|look for|is there|are there|does it|price|cost|show me)\b/i;

let prefetch: { at: number; app?: string; snap: Promise<Reply> } | null = null;
// A private app in front (Messages, a password manager) isn't read unless the command names it.
async function startPrefetch(app?: string, said = "") {
  if (!app) {
    const f = String((await native.call("frontmost")).name ?? "");
    app = currentApp(f);
    if (!app) { prefetch = null; return; }
  }
  if (fenced(app, said)) { prefetch = null; return; }
  prefetch = { at: Date.now(), app, snap: native.call("snapshot", { app, max: 160 }, 700) };
}
async function takeSnapshot(text: string): Promise<{ snap?: Reply; waitedMs: number; note: string }> {
  const t = Date.now();
  const named = namedApp(text);
  if (named && prefetch?.app !== named) await startPrefetch(named, text);
  else if (!prefetch || Date.now() - prefetch.at > 8000) await startPrefetch(undefined, text);
  if (prefetch && fenced(prefetch.app, text)) prefetch = null;
  if (!prefetch) return { waitedMs: Date.now() - t, note: "skipped (terminal or private app in front)" };
  const p = prefetch.snap;
  prefetch = null;
  const snap = await Promise.race([p, new Promise<undefined>((r) => setTimeout(() => r(undefined), 300))]);
  const note = snap?.ok ? `${snap.app} ${snap.ms}ms` : snap ? `failed: ${snap.error}` : "not back within 300ms";
  return { snap: snap?.ok ? snap : undefined, waitedMs: Date.now() - t, note };
}

// ---------- what Claude should know about the moment ----------
async function situation(text: string, front: string): Promise<string> {
  const cur = currentApp(front);
  const browser = currentBrowser(text, front);
  const tabs = browser ? await native.call("tabs", { app: browser }, 400) : undefined;
  const lines = [
    `Front app: ${front || "unknown"}${cur && cur !== front ? ` (Blink's own terminal; the user means ${cur})` : ""}`,
    `Running apps: ${appNames.join(", ")}`,
  ];
  if (browser && tabs?.ok) {
    const list = (tabs.tabs as string[]).slice(0, 30).map((t, i) => `${i + 1}. ${t.slice(0, 70)}`);
    lines.push(`Browser in use: ${browser}. Open tabs (front window):\n${list.join("\n")}`);
  } else if (browser) lines.push(`Browser in use: ${browser}`);
  lines.push(`Time: ${new Date().toLocaleString()}`);
  if (spokenLanguage && spokenLanguage !== "en") lines.push(`The user spoke ${spokenLanguage} (language code): reply in that language.`);
  const room = resources();
  if (lowOnRoom(room)) lines.push(`The Mac is short on room (${room.memFreePct}% memory available, ${room.diskFreeGB} GB disk free): reuse open tabs and windows, open nothing extra, and mention it if a task needs more.`);
  return lines.join("\n");
}

const CANVAS_SHOW = /^(?:(?:open|show|start|give me|i want|i need|bring up)(?: me)?(?: a| the| my)? (?:canvas|whiteboard|blank canvas)|hide (?:the|my) screen)$/;
const CANVAS_HIDE = /^(?:close|hide|exit|dismiss|clear away)(?: the)? (?:canvas|whiteboard)$/;

// ---------- audit log ----------
type Heard = { text: string; input: "voice" | "typed" | "shortcut"; speechStart?: number; lastPartial?: number; final: number; merged?: string; hearing?: Hearing };
// path: fast (no model), model (any provider; v0.2.0 logs say "claude"), none, ignored, stop.
type Audit = {
  session: string; ts: string; input: Heard["input"]; text: string; hearing?: Hearing; path: "fast" | "model" | "none" | "ignored" | "stop"; ok: boolean; result?: string; error?: string;
  provider?: string; local?: boolean; route?: { mode: string; tier: string; level: number; skipped?: string[]; note?: string; attempts: { provider: string; model: string; tier: string; ok: boolean; why?: string }[] };
  tokens?: { input: number; output: number }; costSource?: string; invalidToolCalls?: number; retries?: number; cancelled?: boolean; limit?: string; providerError?: { kind: string; message: string };
  task?: ReturnType<typeof taskRecord>; outcome?: Outcome;
  fastTried?: { label: string; error?: string }; merged?: string; superseded?: boolean;
  frontApp?: string; namedApp?: string; model?: string; smart?: boolean; costUsd?: number; waitedForYouMs?: number; preRead?: { app: string; chars: number; ms: number; ok: boolean };
  speech?: { spokeMs: number; endpointMs: number };
  t: { routeMs: number; snapshotWaitMs?: number; snapshot?: string; ttftMs?: number; firstActionMs?: number; actionsDoneMs: number; replyMs?: number; afterStoppedMs: number };
  modelCalls?: number; steps: Step[];
  looks?: Trace["looks"]; calls?: Trace["calls"]; helpers?: { app: string; model: string; ms: number; costUsd: number; looks: number; steps: number; ok: boolean }[];
};
function writeAudit(a: Audit) {
  const trace = summarizeSteps(a.steps, a.path === "fast" ? "deterministic" : a.model ?? a.path);
  const record = { ...a, ...trace };
  appendFileSync(LOG, JSON.stringify(record) + "\n", { mode: 0o600 }); // your words: readable by you only
  if (APP_MODE) void native.call("desktop_event", { name: "audit", data: record }).catch(() => {});
}

const WINDOWS_BACK = /\b(bring|put|get)\b.*\bwindows? back\b|\brestore (my |the )?windows\b|\bhide (the )?desktop\b/i;
const DESKTOP = /\b(show|reveal|go to|clear)\b.*\bdesktop\b|\bon my desktop\b/i;

// ---------- one request ----------
let inflight = 0;
async function handle(h: Heard) {
  inflight++;
  const task = new Task(h.text);
  const untrack = track(task);
  try { await run(h, task); }
  catch (err) { console.error(`request failed: ${redact(String((err as Error)?.message ?? err)).slice(0, 300)}`); native.hud("Something went wrong. Blink stopped this command.", "error"); }
  finally { untrack(); inflight--; }
}

async function run(h: Heard, task: Task) {
  const t0 = Date.now(), p0 = performance.now();
  const stopped = h.lastPartial ?? t0;
  const front = String((await native.call("frontmost")).name ?? "");
  const base = {
    session: SESSION, ts: new Date(t0).toISOString(), input: h.input, text: h.text, hearing: h.hearing, frontApp: front,
    speech: h.lastPartial ? { spokeMs: Math.round(h.lastPartial - (h.speechStart ?? h.lastPartial)), endpointMs: Math.round(h.final - h.lastPartial) } : undefined,
  };
  const spoke = base.speech ? `spoke ${sec(base.speech.spokeMs)}, endpoint ${base.speech.endpointMs}ms + ` : "";

  let fastTried: Audit["fastTried"];
  const attempted: Step[] = [];
  const nt = normalize(h.text);
  if (CANVAS_SHOW.test(nt) || CANVAS_HIDE.test(nt)) {
    const show = CANVAS_SHOW.test(nt);
    const r = process.env.BLINK_DRY === "1" ? { id: 0, ok: true, ms: 0 } : await native.call("canvas", show ? { action: "show", html: CANVAS_HTML } : { action: "hide" });
    canvasOpen = show;
    for (const a of brains?.all() ?? []) a.canvasOpen = show;
    native.hud(show ? "Canvas open. Describe what to draw" : "Canvas closed", "done");
    writeAudit({ ...base, path: "fast", ok: r.ok, result: show ? "canvas show" : "canvas hide", error: r.error, steps: [{ action: "canvas", target: show ? "show" : "hide", at: 0, ms: r.ms, ok: r.ok }],
      t: { routeMs: 0, actionsDoneMs: Math.round(performance.now() - p0), afterStoppedMs: Date.now() - stopped } });
    console.log(`⚡ canvas ${show ? "open" : "closed"}  ${dim(`${Math.round(performance.now() - p0)}ms`)}`);
    return;
  }
  // "bring my windows back": the desktop view ends, drawings go, no model needed
  if (WINDOWS_BACK.test(h.text)) {
    const [r]: Reply[] = DRY ? [{ id: 0, ok: true, ms: 0 }] : await Promise.all([native.call("show_desktop", { on: false }), native.call("draw", { clear: true })]);
    const msg = r.ok ? "Windows are back." : `Couldn't bring them back: ${r.error}`;
    native.hud(msg, r.ok ? "done" : "error");
    writeAudit({ ...base, path: "fast", ok: r.ok, result: msg, steps: [{ action: "show_desktop", target: "off", at: 0, ms: r.ms, ok: r.ok, error: r.error }],
      t: { routeMs: 0, actionsDoneMs: Math.round(performance.now() - p0), afterStoppedMs: Date.now() - stopped } });
    console.log(`⚡ ${msg}  ${dim(`${Math.round(performance.now() - p0)}ms`)}`);
    return;
  }
  // "open Chrome and Opera GX side by side": no model needed, only the profile question when Chrome has several
  const side = canvasOpen ? null : h.text.match(/\b(?:open|put|bring up|show)\s+(?:up\s+)?(.+?)\s+and\s+(.+?)\s+side[- ]by[- ]side\b/i);
  if (side) {
    const apps = [side[1], side[2]].map(appName);
    let waited = 0, label = apps.join(" and ");
    const steps: Audit["steps"] = [];
    for (const app of apps) {
      let profile: { dir: string; name: string } | undefined;
      if (app === "Google Chrome") {
        const profiles = chromeProfiles();
        profile = profiles.find((p) => p.name.length > 2 && nt.includes(normalize(p.name)));
        if (!profile && profiles.length > 1) {
          const options = [...new Map(profiles.map((p) => [p.name.toLowerCase(), p])).values()].slice(0, 4);
          const w0 = performance.now();
          const answer = await ask("Which Chrome profile should I open?", options.map((p) => p.name));
          waited += performance.now() - w0;
          // A stop, a no or no answer ends the command: it never falls back to the first profile.
          if (task.cancelled || /^(no\b|no answer|stop)/i.test(answer.trim())) { native.hud("Stopped", "done"); console.log(dim("   side by side: no profile chosen, nothing opened")); return; }
          profile = closestProfile(answer, profiles) ?? options[0];
        }
        if (profile) label = label.replace("Google Chrome", `Chrome (${profile.name})`);
      }
      const at = performance.now();
      const r = DRY ? { id: 0, ok: true, ms: 0 } : await native.call("open_app", { name: app, profile: profile?.dir, profileName: profile?.name });
      steps.push({ action: "open_app", target: app, at: Math.round(at - p0), ms: Math.round(performance.now() - at), ok: r.ok, error: r.error });
    }
    await new Promise((r) => setTimeout(r, 700)); // new windows appear
    const at = performance.now();
    const r = DRY ? { id: 0, ok: true, ms: 0 } : await native.call("tile", { apps });
    // The frames each window ended up with: verified, failed, or unverified when they can't be read (no Accessibility).
    const c = r.ok && !DRY ? await check(native, "tile", { apps }, r, {}) : undefined;
    steps.push({ action: "tile", target: apps.join(" | "), at: Math.round(at - p0), ms: Math.round(performance.now() - at), ok: r.ok && c !== "failed", error: c === "failed" ? "the windows didn't land side by side" : r.error });
    const ok = steps.every((s) => s.ok);
    const msg = !ok ? `Couldn't put them side by side: ${steps.find((s) => !s.ok)?.error ?? r.error}` : c === "verified" ? `${label} are side by side.` : `${label} should be side by side (Blink couldn't check the windows).`;
    native.hud(msg, ok ? "done" : "error");
    const after = Date.now() - stopped - waited;
    writeAudit({ ...base, path: "fast", ok, result: msg, steps, outcome: !ok ? (steps.some((x) => x.ok) ? "partial" : "failed") : c === "verified" ? "completed" : "unverified", waitedForYouMs: Math.round(waited), t: { routeMs: 0, actionsDoneMs: Math.round(performance.now() - p0 - waited), afterStoppedMs: Math.round(after) } });
    console.log(`⚡ ${msg}  ${dim(`${Math.round(performance.now() - p0 - waited)}ms (not counting ${sec(waited)} waiting for you)`)}`);
    return;
  }
  // Chrome profiles: listed and opened by Blink itself, matched against the real profile list (src/profiles.ts).
  if (!canvasOpen && isProfileCommand(h.text)) {
    const pr = await profileCommand(h.text, { native, ask, task, focus, dry: DRY });
    if (pr) {
      native.hud(pr.message, pr.ok ? "done" : "error");
      writeAudit({ ...base, path: "fast", ok: pr.ok, result: pr.message, steps: pr.run?.steps ?? [], outcome: pr.run?.outcome, task: taskRecord(task),
        t: { routeMs: 0, actionsDoneMs: Math.round(performance.now() - p0), afterStoppedMs: Date.now() - stopped } });
      console.log(`${pr.ok ? "⚡" : "✕"} ${h.text}  →  ${pr.message}  ${dim(`${Math.round(performance.now() - p0)}ms`)}`);
      return;
    }
  }
  // "How many tabs do I have?", "what apps are running?": Blink can read these itself, so no model guesses at them.
  const ask4 = canvasOpen ? null : COUNT_TABS.test(h.text) ? "tabs" : LIST_APPS.test(h.text) ? "apps" : null;
  if (ask4) {
    const browser = currentBrowser(h.text, front);
    const r: Reply = ask4 === "tabs" ? await native.call("tabs", { app: browser }) : await native.call("apps");
    const names = ((ask4 === "tabs" ? r.tabs : r.apps) as (string | { name: string })[] | undefined ?? []).map((x) => (typeof x === "string" ? x : x.name));
    const msg = !r.ok ? `Couldn't read that: ${r.error}` : ask4 === "tabs" ? `${names.length} tab${names.length === 1 ? "" : "s"} open in ${String(r.app ?? browser ?? "the browser")}'s front window.`
      : `Running: ${names.join(", ")}.`;
    native.hud(msg, r.ok ? "done" : "error");
    writeAudit({ ...base, path: "fast", ok: r.ok, result: msg, steps: [{ action: ask4, target: ask4 === "tabs" ? browser ?? "" : "", at: 0, ms: r.ms, ok: r.ok, error: r.error }],
      t: { routeMs: 0, actionsDoneMs: Math.round(performance.now() - p0), afterStoppedMs: Date.now() - stopped } });
    console.log(`⚡ ${msg}  ${dim(`${Math.round(performance.now() - p0)}ms`)}`);
    return;
  }
  const plan = canvasOpen ? null : fastPlan(h.text); // with the canvas open, speech is about the diagram
  if (plan) {
    native.hud(plan.label, "fast");
    const routeMs = Math.round(performance.now() - p0);
    const epoch = stopEpoch;
    const run = await executePlan(plan, { native, focus, browser: currentBrowser(h.text, front), app: currentApp(front), dry: DRY, stopped: () => epoch !== stopEpoch || task.cancelled, t0: p0, task, userCommand: h.text });
    attempted.push(...run.steps);
    if (run.switchedTab !== undefined) {
      native.hud(run.label, "done");
      writeAudit({ ...base, path: "fast", ok: true, result: run.label, steps: run.steps, outcome: run.outcome, task: taskRecord(task), t: { routeMs: 0, actionsDoneMs: Math.round(performance.now() - p0), afterStoppedMs: Date.now() - stopped } });
      console.log(`⚡ ${run.label}  ${dim(`${spoke}act ${Math.round(performance.now() - p0)}ms`)}`);
      return;
    }
    const { error, waited } = run;
    const doneMs = Math.round(performance.now() - p0) - waited;
    const after = Date.now() - stopped - waited;
    if (!brains || !handOff(run)) {
      const note = run.outcome === "already_satisfied" ? " (already like that)" : run.outcome === "failed" && !error ? " didn't take effect" : "";
      native.hud(error ? `${plan.label}: ${error}` : `${plan.label}${note}`, error ? "error" : "done");
      writeAudit({ ...base, path: "fast", ok: !error, error, result: plan.label, steps: run.steps, outcome: run.outcome, task: taskRecord(task), waitedForYouMs: waited || undefined, t: { routeMs, actionsDoneMs: doneMs, afterStoppedMs: after } });
      console.log(`${error ? "✕" : "⚡"} ${plan.label}${error ? `: ${error}` : ""}  ${dim(`${spoke}act ${doneMs}ms = ${sec(after)} after you stopped · ${OUTCOME_TEXT[run.outcome]}`)}`);
      return;
    }
    // The fast path never fails you: anything it can't do goes to a model with the same words.
    console.log(dim(`   fast path couldn't (${error}); asking a model`));
    fastTried = { label: plan.label, error };
  }
  if (!brains) {
    native.hud("That needs a model: run npm run setup (Ollama is free), or ask in the Claude or ChatGPT app", "error");
    writeAudit({ ...base, path: "none", ok: false, error: "no fast match and no model is set up", steps: attempted, fastTried, t: { routeMs: 0, actionsDoneMs: 0, afterStoppedMs: Date.now() - stopped } });
    return;
  }
  // Level 1-3: which model, decided by rules, not by a model.
  const forDesktop = DESKTOP.test(h.text);
  const delegating = PARALLEL.test(h.text) && (h.text.match(/\b(chrome|opera|safari|arc|firefox|brave|edge|finder|notes|slack)\b/gi) ?? []).length >= 2; // a split-up job only needs delegating
  const tier = tierFor(h.text, { canvasOpen, desktop: forDesktop, delegating });
  const decision = brains.decide(tier, [], {});
  const routeInfo: NonNullable<Audit["route"]> = { mode: brains.cfg.mode, tier: decision.tier, level: decision.level, note: decision.note,
    skipped: decision.skipped.length ? decision.skipped.map((x) => `${x.target.provider}:${x.target.model}: ${x.reason}`) : undefined, attempts: [] };
  const refuse = (why: string) => {
    native.hud(why, "error");
    console.log(`✕ ${h.text}  →  ${why}`);
    writeAudit({ ...base, path: "none", ok: false, error: why, fastTried, route: routeInfo, steps: attempted, t: { routeMs: Math.round(performance.now() - p0), actionsDoneMs: 0, afterStoppedMs: Date.now() - stopped } });
  };
  if (SCOLD.test(h.text)) { // the pout goes up the moment you finish, no model in the way
    const [w, ht] = (process.env.BLINK_SCREEN ?? "1920x1080").split("x").map(Number);
    void native.call("draw", { ttl: 8000, items: [{ type: "sticker", name: "pout", say: "boohoo", x: Math.round(w / 2 - 230), y: Math.round(ht / 2 - 160), size: 230 }] });
  }
  native.hud(h.text, "command");
  const me = { text: h.text, final: h.final, superseded: false, stopped: false };
  lastClaude = me;
  // Questions about a page: read it now, in parallel with the snapshot, so the model can answer in one call.
  const target = namedApp(h.text) ?? currentApp(front);
  const pageP = !forDesktop && target && BROWSERS.test(target) && QUESTION.test(h.text) && !/\b(go to|open|search for)\b/i.test(h.text) && !/\b(tabs?|apps?|applications?)\b/i.test(h.text)
    ? native.call("text", { app: target, max: 6000, settle: true }, 3500) : undefined;
  const first = brains.decide(tier, [], {}).candidates[0];
  if (first && !first.upgrade) brains.engine(first).prewarmFor(h.text); // helpers start now, while the main agent is still planning
  // "show me my desktop and…": windows go away and the icons are read now, so the model can draw straight away
  const desktopP = forDesktop && !DRY && first && !first.upgrade ? brains.engine(first).scanDesktop() : undefined;
  const [look, page, situ, desktop] = await Promise.all([forDesktop ? { snap: undefined, waitedMs: 0, note: "" } : takeSnapshot(h.text), pageP, situation(h.text, front), desktopP]);
  if (task.cancelled) { refuse("Stopped"); return; }
  const sentPerf = performance.now();
  const ctx = { snapshot: desktop ? undefined : look.snap, page, currentApp: target, situation: situ, desktop };
  const mr = await runModelTask({ brains, task, tier, command: h.text, ctx, retryCtx: { currentApp: target, situation: situ }, ask,
    prepare: (e) => { e.canvasOpen = canvasOpen; }, log: (m) => console.log(dim(`   ${m}`)) });
  routeInfo.attempts = mr.attempts;
  if (!mr.stats || !mr.engine || !mr.candidate) { refuse(mr.refused ?? "No model can do that"); return; }
  const eng = mr.engine, cand = mr.candidate;
  canvasOpen = eng.canvasOpen;
  if (task.cancelled) me.stopped = true;
  let s = mr.stats;
  if (mr.first) s = merge(mr.first, s, Math.round((s.trace.calls[0]?.at ?? 0)));
  const end = performance.now();
  const actionsDone = s.actionsDoneAt ?? end;
  const afterStopped = Math.round(Date.now() - (end - actionsDone) - stopped - s.waitedForUserMs);
  const fromStart = (t?: number) => (t === undefined ? undefined : Math.round(t - p0));
  const shift = Math.round(sentPerf - p0); // trace times are relative to sending to the model; the log is relative to the request
  writeAudit({
    ...base, path: "model", ok: s.ok && !me.superseded && !me.stopped, result: s.result,
    error: me.stopped ? "stopped by the user" : me.superseded ? "superseded: merged into the next utterance" : s.ok ? undefined : s.result,
    superseded: me.superseded || undefined, merged: h.merged, fastTried, namedApp: namedApp(h.text), model: s.model ?? eng.model, provider: s.provider ?? cand.provider, local: s.local,
    smart: tier !== "fast", costUsd: s.costUsd, costSource: s.costSource, tokens: s.tokens, helpers: s.helpers, route: routeInfo,
    invalidToolCalls: s.invalidToolCalls || undefined, retries: s.retries || undefined, cancelled: s.cancelled || me.stopped || undefined, limit: s.limit, providerError: s.providerError,
    preRead: page ? { app: String(page.app ?? ""), chars: Number(page.chars ?? 0), ms: page.ms, ok: page.ok } : undefined,
    t: { routeMs: Math.round(sentPerf - p0 - look.waitedMs), snapshotWaitMs: look.waitedMs, snapshot: look.note, ttftMs: s.ttftMs,
      firstActionMs: fromStart(s.firstActionAt), actionsDoneMs: fromStart(actionsDone)!, replyMs: fromStart(end), afterStoppedMs: afterStopped },
    modelCalls: s.modelCalls, waitedForYouMs: s.waitedForUserMs ? Math.round(s.waitedForUserMs) : undefined,
    steps: [...attempted.map(x => ({ ...x, route: "deterministic" })), ...s.trace.steps.map((x) => ({ ...x, at: x.at + shift }))], task: taskRecord(task),
    outcome: modelOutcome(s, task),
    looks: s.trace.looks.map((x) => ({ ...x, at: x.at + shift })),
    calls: s.trace.calls.map((c) => ({ at: c.at + shift, ttft: c.ttft, end: c.end === undefined ? undefined : c.end + shift })),
  });
  if (me.stopped) return;
  if (me.superseded) { console.log(dim(`   ↳ "${h.text}" merged into the next utterance`)); return; }
  const failed = s.trace.steps.filter((x) => !x.ok);
  const cost = s.costSource === "local" ? "local, $0" : s.costUsd !== undefined ? `$${s.costUsd.toFixed(4)}` : "cost unknown";
  console.log(`${s.ok && !failed.length ? "◆" : "✕"} ${h.text}  →  ${s.result ?? ""}  ${dim(`[${(s.provider ?? cand.provider) === "anthropic" ? "" : `${s.provider ?? cand.provider} `}${(s.model ?? eng.model).replace("claude-", "")}]`)}`);
  console.log(dim(`   ${spoke}snapshot ${look.note}${page ? ` · page read ${page.ms}ms (${page.chars} chars)` : ""} · ttft ${s.ttftMs ?? "?"}ms · ${s.modelCalls} model calls, ${s.steps} steps` +
    ` · first action ${fromStart(s.firstActionAt) ?? "–"}ms · done ${fromStart(actionsDone)}ms = ${sec(afterStopped)} after you stopped · ${cost}`));
  for (const f of failed) console.log(dim(`   step failed: ${f.action} ${f.target}: ${f.error}`));
  if (!s.ok) native.hud(`Failed: ${s.result}`, "error");
}

// The task's action record for the audit log: what was asked, what ran, what was confirmed and what's unknown.
// No arguments or typed text, only action names and short targets.
function taskRecord(t: Task) {
  return { id: t.id, attempts: t.attempts.map((a) => ({ id: a.id, provider: a.provider, model: a.model, tier: a.tier })), startedLocal: t.startedLocal, declined: t.declined || undefined,
    cancelled: t.cancelled || undefined, actions: t.actions.map((a) => ({ id: a.id, action: a.action, target: a.target.slice(0, 60), status: a.status, approval: a.approval, verification: a.verification })) };
}

// Two attempts at one request, as one audit row: every step and model call kept, costs added (unknown stays unknown).
function merge(first: TurnStats, s: TurnStats, offset: number): TurnStats {
  return {
    ...s,
    trace: {
      steps: [...first.trace.steps, ...s.trace.steps.map((x) => ({ ...x, at: x.at + offset }))],
      looks: [...first.trace.looks, ...s.trace.looks.map((x) => ({ ...x, at: x.at + offset }))],
      calls: [...first.trace.calls, ...s.trace.calls.map((x) => ({ ...x, at: x.at + offset, end: x.end === undefined ? undefined : x.end + offset }))],
    },
    firstActionAt: first.firstActionAt ?? s.firstActionAt, ttftMs: first.ttftMs ?? s.ttftMs,
    costUsd: first.costUsd === undefined || s.costUsd === undefined ? undefined : first.costUsd + s.costUsd,
    costSource: first.costSource === s.costSource ? s.costSource : first.costUsd === undefined || s.costUsd === undefined ? "unknown" : s.costSource,
    tokens: { input: (first.tokens?.input ?? 0) + (s.tokens?.input ?? 0), output: (first.tokens?.output ?? 0) + (s.tokens?.output ?? 0) },
    modelCalls: s.modelCalls + first.modelCalls, steps: first.steps + s.steps, waitedForUserMs: s.waitedForUserMs + first.waitedForUserMs,
    invalidToolCalls: (first.invalidToolCalls ?? 0) + (s.invalidToolCalls ?? 0), retries: (first.retries ?? 0) + (s.retries ?? 0),
  };
}

// ---------- voice ----------
let speechStart: number | undefined;
let lastPartial: number | undefined;
native.on("speech_start", (e) => { speechStart = e.t as number; void startPrefetch(); });
const STOP = /^(stop|cancel|wait|no stop|stop it|stop stop|hold on|never ?mind|abort|no no|stop that|no stop doing that|ruko|ruk jao|bas|band karo|para|alto|detente|arrête|arrete|stopp|halt)$/;
// Stop: a pending question is answered no, the fast path halts before its next step, and every engine and helper
// stops dispatching. The emergency shortcut and the spoken or typed word all land here.
async function stopAll(h: Heard) {
  const at = Date.now();
  stopEpoch++;
  void native.call("halt"); // blinkd drops any action it received before this moment
  cancelAll(); // every running task: its engines, helpers, retries and fallbacks all check this
  if (pendingConfirm) pendingConfirm("no, stop");
  const busy = brains?.busy();
  if (busy && lastClaude) lastClaude.stopped = true;
  if (tutorial?.active) tutorial.handle("stop");
  await brains?.interruptAll();
  native.hud("Stopped", "done");
  console.log(`■ stopped${busy ? ` ${busy.provider} ${busy.model}` : ""}  ${dim(`${Date.now() - at}ms`)}`);
  writeAudit({ session: SESSION, ts: new Date().toISOString(), input: h.input, text: h.text, path: "stop", ok: true, result: "stop", provider: busy?.provider,
    steps: [{ action: "interrupt", target: busy ? `${busy.provider}:${busy.model}` : "", at: 0, ms: Date.now() - at, ok: true }], t: { routeMs: 0, actionsDoneMs: Date.now() - at, afterStoppedMs: Date.now() - (h.lastPartial ?? at) } });
}
native.on("emergency_stop", () => void stopAll({ text: "emergency stop", input: "shortcut", final: Date.now() }));
// Words speech recognition should expect: Chrome profile names, running and installed app names, Blink's own name.
function speechHints(): string[] {
  const profiles = chromeProfilesInOrder().map((p) => p.name);
  const apps = [...appNames, ...installedApps()].filter((n) => !/^(com\.|\.)/.test(n));
  return [...new Set(["Blink", ...profiles, ...apps].map((s) => s.trim()).filter((s) => s.length > 1 && s.length < 40))].slice(0, 100);
}
let fragment: Heard | null = null;
let lastClaude: { text: string; final: number; superseded: boolean; stopped?: boolean } | null = null; // the latest request sent to a model
const GREETING = /^(hello|hi|hey|thanks|thank you|ok|okay|yes|no|yeah|hmm|um|uh|listen)( listen)*$/;
// "pause listening" makes Blink ignore speech (talking to someone, or dictating elsewhere) until "resume listening".
let paused = false;
const PAUSE = /^(pause|stop) listening$|^blink (pause|sleep)$|^go to sleep$/;
const RESUME = /^(resume|start) listening$|^blink (resume|wake up)$|^wake up$/;
native.on("partial", (e) => { lastPartial = e.t as number; if (!paused) native.hud(e.text as string, "listening"); });
native.on("final", (e) => {
  const h: Heard = { text: e.text as string, input: "voice", speechStart, lastPartial, final: e.t as number };
  speechStart = lastPartial = undefined;
  onFinal(h);
});
function onFinal(h: Heard) {
  if (tutorial?.active && tutorial.handle(h.text)) return; // "pause", "resume", "stop" are for the tour while it's on
  if (TUTORIAL_ASK.test(h.text)) { startTutorial(); return; }
  const n = normalize(h.text);
  if (!paused && PAUSE.test(n)) { paused = true; native.hud("Paused. Say “resume listening”", "done"); console.log(dim("⏸ paused (say \"resume listening\")")); return; }
  if (paused) {
    if (RESUME.test(n)) { paused = false; native.hud("Listening", "done"); console.log(dim("▶ listening again")); }
    return;
  }
  // "stop" acts instantly, even while a question is open: it answers the question no and stops everything.
  if (STOP.test(n)) { void stopAll(h); return; }
  // An answer to a confirm question is not a new command.
  if (pendingConfirm) { pendingConfirm(h.text); return; }
  if (MODE === "wake") {
    // Only "Blink, …" is for Blink; everything else is you talking to someone (or to another app).
    const m = h.text.match(/^\s*(?:hey |ok |okay )?(?:blink|blinky|blank|link)[,.!]?\s*(.*)$/i);
    if (!m) return;
    h.text = m[1];
    if (!h.text.trim()) { native.hud("Yes?", "listening"); return; }
  }
  // "Hello", "thanks", "ok": answered at once, never sent to a model (a small one answers a greeting with the last
  // thing it talked about).
  if (GREETING.test(n)) { native.hud("Hi. What should I do?", "done"); console.log(`⚡ ${h.text}  →  Hi. What should I do?`); return; }
  if (MODE === "ptt") { void handle(h); return; } // a held key means a whole thought: no fragment guessing needed
  // A fragment said a moment ago ("open", pause, "wikipedia") is the start of this sentence.
  if (fragment && h.final - fragment.final < 3000) { h.text = `${fragment.text} ${h.text}`; h.merged = fragment.text; h.speechStart = fragment.speechStart ?? h.speechStart; }
  fragment = null;
  const words = normalize(h.text).split(" ").filter(Boolean);
  if (GREETING.test(normalize(h.text))) { native.hud(`Ignored “${h.text}”`, "done"); writeAudit({ session: SESSION, ts: new Date().toISOString(), input: "voice", text: h.text, path: "ignored", ok: true, result: "greeting", steps: [], t: { routeMs: 0, actionsDoneMs: 0, afterStoppedMs: 0 } }); return; }
  if (words.length <= 1 && !fastPlan(h.text)) { fragment = h; native.hud(`${h.text}…`, "listening"); return; }
  // Said again before anything happened: it continues the command in flight, so merge instead of starting over.
  const inFlight = brains?.busy();
  if (lastClaude && inFlight && !inFlight.stats.firstActionAt && h.final - lastClaude.final < 2500) {
    lastClaude.superseded = true;
    h.merged = lastClaude.text;
    h.text = `${lastClaude.text} ${h.text}`;
  }
  void handle(h);
}
native.on("hold", (e) => { if (!paused) native.hud(`… ${e.word}`, "listening"); });
native.on("listening", (e) => console.log(dim(`listening (${e.locale}, ${e.onDevice ? "on-device" : "server"} recognition, ${MODE === "ptt" ? "push-to-talk" : `${MODE} mode, ${SPEECH_SILENCE_MS}ms endpoint`})`)));
// "Any language" mode: the recording goes to Whisper, which says what was said and in which language.
let spokenLanguage: string | undefined;
native.on("ptt_audio", async (e) => {
  native.hud("Understanding…", "listening");
  const t0 = Date.now();
  try {
    const r = await transcribe(String(e.path));
    if (!r.text) { native.hud("Didn't catch that", "error"); return; }
    spokenLanguage = r.language;
    console.log(dim(`   heard (${r.language ?? "?"}, ${Date.now() - t0}ms): ${r.text}`));
    native.hud(r.text, "listening");
    onFinal({ text: r.text, input: "voice", speechStart: t0 - Number(e.ms ?? 0), lastPartial: t0, final: Date.now() });
  } catch (err) { native.hud(`Speech recognition failed: ${err}`, "error"); }
});
native.on("ptt_down", () => { void startPrefetch(); native.hud(pendingConfirm ? "Answer: yes or no…" : `Listening… release ${pttKeyName()} to send`, "listening"); });
// Tells you why nothing was heard: no audio at all, a silent microphone, or speech it couldn't make out.
let lastPtt: { buffers: number; peak: number; mic: string; engineRunning: boolean } | null = null;
native.on("ptt_up", (e) => { lastPtt = e as never; });
native.on("ptt_empty", () => {
  const p = lastPtt;
  const why = !p ? "Didn't hear anything"
    : !p.engineRunning || p.buffers === 0 ? `No audio from the microphone (${p.mic}). Check it isn't in use or muted.`
    : p.peak < 0.01 ? `Microphone “${p.mic}” is silent (level ${p.peak.toFixed(3)}). Check System Settings → Sound → Input.`
    : `Heard sound (level ${p.peak.toFixed(2)}) but no words. Speak a little longer?`;
  native.hud(why, "error");
  console.log(dim(`   nothing recognised: ${why}`));
});
native.on("audio_restart", (e) => console.log(dim(`   microphone reconnected (${e.reason})`)));
native.on("audio_error", (e) => console.log(`microphone problem: ${e.error}`));
native.on("no_mic", () => { console.log("No microphone connected (is your headset on?). Blink will start listening as soon as one connects; typing works meanwhile."); native.hud("No microphone. Connect your headset", "error"); });
native.on("mic_connected", (e) => { console.log(dim(`microphone connected: ${e.mic}. Listening.`)); native.hud(`Listening on ${e.mic}`, "done"); });
native.on("mic_lost", (e) => { console.log(`microphone disconnected: ${e.mic}. Waiting for it to come back…`); native.hud(`${e.mic} disconnected`, "error"); });
native.on("exit", (code) => { console.error(`blinkd exited (${code})`); process.exit(1); });

// The tour: once, after setup, the first time Blink starts with voice; again whenever you ask for it.
const TUTORIAL_DONE = path.join(BLINK_HOME, "tutorial-done");
const TUTORIAL_ASK = /\b(show me the|start the|replay the|play the) tutorial\b|^tutorial$|\bhow do i use (you|blink)\b/i;
let tutorial: Tutorial | null = null;
function startTutorial() {
  const [w, h] = (process.env.BLINK_SCREEN ?? "1920x1080").split("x").map(Number);
  tutorial = new Tutorial(native, pttKeyName(), w, h, () => { try { writeFileSync(TUTORIAL_DONE, new Date().toISOString()); } catch {} });
  tutorial.start();
}
console.log(`Blink ready · ${brains ? brains.describe() : "native commands only"} · logging to ${LOG} (session ${SESSION}). ${VOICE ? "Speak, or type" : "Type"} a command; Ctrl+C quits.`);
if (STOP_KEY && STOP_KEY !== "off") console.log(dim(`Emergency stop: ${STOP_KEY} (from any app) stops everything Blink is doing.`));
if (VOICE) console.log(MODE === "ptt"
  ? `Hold ${pttKeyName()} while you talk; release to send. (Change this with npm run setup.)`
  : MODE === "wake" ? "Start commands with \"Blink, …\". Everything else is ignored."
  : dim("Say \"pause listening\" before talking to anyone else; \"resume listening\" to continue."));

if (VOICE && !existsSync(TUTORIAL_DONE)) setTimeout(startTutorial, 800);

// Typed commands take the same path. The packaged app submits them through its native UI instead.
// Announce readiness before optional voice authorization, which may wait for a user response.
native.on("desktop_input", (e) => onLine(String(e.text ?? "")));
if (APP_MODE) void native.call("desktop_event", { name: "orchestrator_ready", data: { ready: true } }).catch(() => {});
// Hands-free (always or wake): the voice pipeline in src/listen.ts. Push-to-talk, "any language" speech and
// BLINK_VOICE=classic keep blinkd's own listener.
const HANDS_FREE = VOICE && MODE !== "ptt" && process.env.BLINK_VOICE !== "classic" && process.env.BLINK_STT !== "whisper" && existsSync(VOICELAB);
if (HANDS_FREE) {
  console.log(dim("starting the microphone (first run: allow Microphone and Speech Recognition)…"));
  const whisper = process.env.BLINK_WHISPER_FALLBACK !== "0" && !lowOnRoom();
  const r = await startHandsFree({ locale: LOCALE, hints: speechHints(), whisper, file: process.env.BLINK_VOICE_FILE,
    onSpeechStart: () => { speechStart = Date.now(); void startPrefetch(); },
    onPartial: (t) => { lastPartial = Date.now(); if (!paused) native.hud(t, "listening"); },
    onHold: (w) => { if (!paused) native.hud(`… ${w}`, "listening"); },
    onHeard: (v) => { speechStart = lastPartial = undefined; onFinal({ text: v.text, input: "voice", speechStart: v.speechStart, lastPartial: v.lastPartial, final: v.final, hearing: v.hearing }); },
    log: (m) => console.log(dim(`   ${m}`)) });
  if (r.ok) console.log(dim(`listening hands-free on ${r.mic} (${LOCALE}, on-device; the end of a sentence is found from the audio${whisper ? "; whisper is asked when the words aren't a command" : ""})`));
  else console.log(`Voice is off: ${r.error}. Type commands instead.`);
} else if (VOICE) {
  console.log(dim("starting the microphone (first run: click Allow on the Speech Recognition and Microphone prompts)…"));
  const [r, werr] = await Promise.all([
    native.call("listen", { on: true, locale: LOCALE, silenceMs: SPEECH_SILENCE_MS, mode: MODE, onDeviceOnly: LOCAL_ONLY, hints: speechHints(),
      pttKeyCode: Number(process.env.BLINK_PTT_KEYCODE ?? "61"), stt: process.env.BLINK_STT === "whisper" ? "whisper" : "apple" }, 120000),
    process.env.BLINK_STT === "whisper" ? startWhisper() : Promise.resolve(null),
  ]);
  if (!r.ok) console.log(`Voice is off: ${r.error}. Type commands instead.`);
  if (werr) console.log(`Any-language speech is off: ${werr}.`);
  else if (process.env.BLINK_STT === "whisper") console.log(dim("speech: any language, detected automatically (whisper.cpp, on this Mac)"));
}

const rl = APP_MODE ? null : createInterface({ input: process.stdin });
// BLINK_INPUT=<fifo>: commands can also arrive through a pipe (recorded demos drive Blink this way).
if (process.env.BLINK_INPUT) createInterface({ input: createReadStream(process.env.BLINK_INPUT) }).on("line", onLine);
rl?.on("line", onLine);
function onLine(line: string) {
  const text = line.trim();
  if (!text) return;
  if (PAUSE.test(normalize(text))) { paused = true; console.log(dim("⏸ voice paused (type \"resume listening\")")); return; }
  if (RESUME.test(normalize(text))) { paused = false; console.log(dim("▶ voice listening again")); return; }
  // "voice:<ms>:<words>" plays a spoken command through the voice pipeline: the island shows the words arriving
  // over <ms>, as push-to-talk would, then it is handled exactly like speech (demos and tests without a microphone).
  if (!text.startsWith("voice:")) {
    if (tutorial?.active && tutorial.handle(text)) return;
    if (TUTORIAL_ASK.test(text)) { startTutorial(); return; }
  }
  const sim = text.match(/^voice:(\d+):(.+)$/);
  if (sim) { void simulateVoice(sim[2], Number(sim[1])); return; }
  if (STOP.test(normalize(text))) { void stopAll({ text, input: "typed", final: Date.now() }); return; }
  if (pendingConfirm) { pendingConfirm(text); return; }
  void handle({ text, input: "typed", final: Date.now() });
}
async function simulateVoice(words: string, ms: number) {
  const start = Date.now();
  native.hud(`Listening… release ${pttKeyName()} to send`, "listening");
  void startPrefetch();
  const list = words.split(" ");
  for (let i = 1; i <= list.length; i++) {
    await new Promise((r) => setTimeout(r, ms / list.length));
    lastPartial = Date.now();
    native.hud(list.slice(0, i).join(" "), "listening");
  }
  await new Promise((r) => setTimeout(r, 120)); // the key comes up
  onFinal({ text: words, input: "voice", speechStart: start, lastPartial, final: Date.now() });
}
rl?.on("close", () => {
  if (VOICE) return;
  const quit = setInterval(() => { if (inflight === 0) { clearInterval(quit); native.close(); process.exit(0); } }, 100);
});
function shutdown() { native.close(); stopWhisper(); process.exit(0); }
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
