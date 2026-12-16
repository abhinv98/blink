// Skydive parity benchmark: the kinds of actions Theo gave Skydive in his demo, replayed on public pages through
// Blink's real pipeline (typed, so no speech endpoint), each timed from the command to the action being done and checked.
//   node bench/parity.ts            run it (opens its own Chrome window; don't touch the mouse or keyboard for ~3 min)
//   BLINK_DRY=1 node bench/parity.ts   plan only, nothing on screen
// Results: logs/bench-parity.jsonl (raw) and bench/parity-results.json (summary).
import { spawn, execFileSync } from "node:child_process";
import { readFileSync, existsSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { createInterface } from "node:readline";

const LOG = "logs/bench-parity.jsonl";
const BROWSER = "Google Chrome";
const osa = (s: string) => { try { return execFileSync("osascript", ["-e", s], { encoding: "utf8" }).trim(); } catch (e) { return `ERR ${String(e).slice(0, 80)}`; } };
const activeUrl = () => osa(`tell application "${BROWSER}" to get URL of active tab of front window`);
const frontApp = () => osa(`tell application "System Events" to name of first process whose frontmost is true`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Act = { id: string; skydive: string; command: string; check?: () => boolean | string; gap?: string; after?: string };
const ACTS: Act[] = [
  { id: "twitch-tab", skydive: "Go to the Twitch tab", command: "go to the wikipedia tab", check: () => activeUrl().includes("wikipedia.org") },
  { id: "find-chat", skydive: "Scroll through chat and find useful messages about T3 code (highlighted them)", command: "find the parts of this page about the 1967 Disney film and highlight them" },
  { id: "open-page", skydive: "Open up things people miss about T3 code", command: "open the Rudyard Kipling link on this page", check: () => /Rudyard_Kipling/i.test(activeUrl()) },
  { id: "scroll", skydive: "Scroll down so we can see what's in this list", command: "scroll down" },
  { id: "github-issues", skydive: "Take a look at the GitHub repo and the issues there", command: "go to the github tab and tell me what the newest issue is about", check: () => activeUrl().includes("github.com") },
  { id: "excalidraw", skydive: "Open Excalidraw and draw me a self-portrait", command: "open a canvas and draw how a web request travels from a browser to a database", after: "close canvas" },
  { id: "game-site", skydive: "Go to games.tslop.org", command: "in chrome go to example.com", check: () => activeUrl().includes("example.com") },
  { id: "twitter", skydive: "Go to Twitter and find some cool posts about Skydive", command: "search the web for posts about OpenAI Skydive", check: () => /google\.[a-z.]+\/search/.test(activeUrl()) },
  { id: "t3-back", skydive: "Go back to T3 code (switch app)", command: "switch to chrome", check: () => frontApp() === BROWSER },
  { id: "blog-post", skydive: "Go back to the blog post about Skydive", command: "go back to the wikipedia tab", check: () => activeUrl().includes("wikipedia.org") },
  { id: "cmd-f", skydive: "Command F for terra on the page", command: "command f for jungle on the page" },
  { id: "mute-zoom", skydive: "Mute the tab and zoom out a little", command: "zoom out" },
  { id: "drag", skydive: "Drag that to the recorded column", command: "", gap: "Blink has no drag-and-drop yet" },
  { id: "game", skydive: "Win the SlopQuap race / CAPTCHAs / ARC-AGI / Minecraft", command: "", gap: "needs vision (games, canvases, CAPTCHAs); Blink acts on app structure, not pixels" },
];

async function main() {
  const dry = process.env.BLINK_DRY === "1";
  mkdirSync("logs", { recursive: true });
  if (existsSync(LOG)) rmSync(LOG);
  // Setup, not timed: a fresh Chrome window with three known tabs, so nothing of yours is touched.
  let windowId = "";
  if (!dry) {
    windowId = osa(`tell application "${BROWSER}"
      set w to make new window
      set URL of active tab of front window to "https://github.com/anthropics/claude-code/issues"
      tell front window to make new tab with properties {URL:"https://en.wikipedia.org/wiki/Mowgli"}
      tell front window to make new tab with properties {URL:"https://en.wikipedia.org/wiki/Computer_mouse"}
      activate
      return id of w
    end tell`);
    await sleep(4000);
  }
  const blink = spawn("node", ["src/main.ts", "--text"], { env: { ...process.env, BLINK_LOG: LOG }, stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: blink.stdout! });
  let ready: () => void;
  const isReady = new Promise<void>((r) => (ready = r));
  lines.on("line", (l) => { process.stdout.write(`  │ ${l}\n`); if (l.includes("Blink ready")) ready(); });
  await isReady;
  const count = () => (existsSync(LOG) ? readFileSync(LOG, "utf8").split("\n").filter(Boolean).length : 0);
  const results: unknown[] = [];
  for (const a of ACTS) {
    if (a.gap) { results.push({ id: a.id, skydive: a.skydive, gap: a.gap }); continue; }
    const before = count();
    console.log(`\n▶ ${a.id}: ${a.command}`);
    blink.stdin!.write(a.command + "\n");
    const t = Date.now();
    while (count() === before && Date.now() - t < 60000) await sleep(100);
    await sleep(1200); // let the page settle before checking
    const rec = JSON.parse(readFileSync(LOG, "utf8").split("\n").filter(Boolean).at(-1)!);
    const check = dry ? undefined : a.check?.();
    const verdict = dry ? "dry" : !rec.ok ? "fail" : a.check ? (check === true ? "pass" : "fail") : rec.steps.every((s: { ok: boolean }) => s.ok) ? "ran ok" : "fail";
    results.push({ id: a.id, skydive: a.skydive, blink: a.command, path: rec.path, model: rec.model, doneMs: rec.t.afterStoppedMs,
      routes: rec.steps.map((s: { route?: string }) => s.route), firstFailure: rec.firstFailure,
      outcomeMismatch: check !== undefined && check !== true || undefined,
      firstActionMs: rec.t.firstActionMs ?? (rec.path === "fast" ? rec.t.actionsDoneMs : undefined), verdict, result: rec.result, costUsd: rec.costUsd });
    console.log(`  = ${verdict} in ${rec.t.afterStoppedMs} ms (${rec.path}${rec.model ? " " + rec.model : ""})`);
    if (a.after) { const b = count(); blink.stdin!.write(a.after + "\n"); const t2 = Date.now(); while (count() === b && Date.now() - t2 < 10000) await sleep(100); await sleep(500); }
  }
  blink.stdin!.end();
  blink.kill("SIGINT");
  if (!dry) {
    if (/^\d+$/.test(windowId)) osa(`tell application "${BROWSER}" to close (every window whose id is ${windowId})`); // only the bench's own window
  }
  writeFileSync("bench/parity-results.json", JSON.stringify(results, null, 1));
  console.log("\nSaved bench/parity-results.json");
  process.exit(0);
}
void main();
