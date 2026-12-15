// The slow path: a warm Claude session (Agent SDK) that plans with Mac-control tools.
// Built for latency: one session kept open, warmed at boot, thinking off, and a single `do` tool that runs a whole
// sequence of steps per model call, so a command usually costs one round trip instead of one per click.
import { query, tool, createSdkMcpServer, type SDKUserMessage, type Query } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { Native, Reply } from "./native.ts";
import type { Focus } from "./focus.ts";
import { readFileSync, existsSync, appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const CANVAS_HTML = path.join(HERE, "..", "native", "canvas.html");
const MEMORY = path.join(homedir(), ".blink", "memory.md");
export const DRY = process.env.BLINK_DRY === "1";
export const FAST_MODEL = process.env.BLINK_MODEL ?? "claude-haiku-5-5";
export const SMART_MODEL = process.env.BLINK_SMART_MODEL ?? "claude-sonnet-5-5";

// Planning, writing, multi-part and multi-tab requests go to the stronger model; quick actions stay on the fast one.
export function needsSmart(command: string): boolean {
  const words = command.trim().split(/\s+/).length;
  return (words >= 20 && /\band\b/.test(command)) || /\b(and then|then|each|every|different|all the .* (versions|years)|versions|compare|plan|architect\w*|diagram|canvas|whiteboard|draw|reply|respond|email|mail|write|draft|summari[sz]e|research|explain|why|figure out)\b/i.test(command);
}

export function chromeProfiles(): { dir: string; name: string; email: string }[] {
  const file = path.join(homedir(), "Library/Application Support/Google/Chrome/Local State");
  if (!existsSync(file)) return [];
  try {
    const cache = JSON.parse(readFileSync(file, "utf8")).profile?.info_cache ?? {};
    return Object.entries(cache).map(([dir, v]) => ({ dir, name: String((v as { name?: string }).name ?? ""), email: String((v as { user_name?: string }).user_name ?? "") }));
  } catch { return []; }
}

export type Context = { snapshot?: Reply; page?: Reply; currentApp?: string; situation?: string };

export type StepTrace = { action: string; target: string; at: number; ms: number; ok: boolean; error?: string; streamed: boolean };
export type Trace = { calls: { at: number; ttft?: number; end?: number }[]; steps: StepTrace[]; looks: { tool: string; app: string; at: number; ms: number; chars?: number }[] };
export type TurnStats = {
  ttftMs?: number; firstActionAt?: number; actionsDoneAt?: number; modelCalls: number; steps: number;
  apiMs?: number; result?: string; costUsd?: number; ok: boolean; trace: Trace; waitedForUserMs: number;
};
const newStats = (): TurnStats => ({ modelCalls: 0, steps: 0, ok: true, waitedForUserMs: 0, trace: { calls: [], steps: [], looks: [] } });

const SYSTEM_BASE = `You are Blink, the user's hands on this Mac. They speak (push-to-talk, so each message is a whole thought); you act faster than a person could.

Understand first
- Read the whole request and work out the full intent before acting. Split multi-part requests and do every part. "Search the different versions of Mowgli through the years in different tabs" means one tab per version, each its own open_url in the browser they use.
- Scope words are literal. "Close all the tabs" closes tabs and leaves the app running; only "quit" / "close the app" quits. Never quit an app unless told to.
- Use the situation block (front app, its open tabs, running apps), the snapshot and page text, and your memory notes. If what they want is already open, use it.
- Speech gets misheard: read names and words charitably. If a message is clearly a fragment or noise, do nothing and reply "Didn't catch that".
- When the user teaches or corrects you ("the blue profile is Work", "always use Arc"), call remember so you know next time.

Act fast
- Do the whole command in ONE \`do\` call whenever you can, every step in order; set done: true on the call that completes it.
- Prefer: switch_tab / open_app for what is open; open_url with app = the browser in use (one call per tab); key for shortcuts; applescript for scriptable apps; snapshot refs with press / set_value; find_text to locate visible text (it boxes matches on screen); type last.
- read_page reads a page (it waits for the page to load); after opening pages, read only what you need.
- For a Chrome profile, call chrome_profiles and pass the profile dir to open_app.
- Steps with app act on that app in the background without moving the cursor.

Be careful
- Before anything irreversible or outward-facing (sending a message or email, deleting, submitting, buying, posting, quitting apps, closing work that may be unsaved) call confirm with a one-line question, and continue only on yes. Writing a draft needs no confirm; pressing Send does.
- Never touch private apps (messages, passwords, network tools) unless named, and never act on the terminal running Blink.

Canvas
- For a canvas, whiteboard, diagram, plan or architecture, use canvas: Mermaid source (flowchart LR/TD, sequenceDiagram, etc.), short labels. Use TD for long chains, LR for wide systems, and subgraphs to group related parts so the diagram fills the screen. Each update sends the whole diagram, evolved with what they just said, keeping what is already there.
- Have presence of mind: put gaps, risks and missing pieces you notice in notes (at most 5, short). Fix and resend if canvas returns a syntax error.
- While the canvas is open, what the user says is input to the diagram unless it is clearly another command.

Email in a browser (Zoho, Gmail…)
- Open or switch to the mail tab, find_text or search for the sender, open the newest mail, read_page to understand it, find Reply All with find_text or a snapshot, write the reply in the user's voice from what they said, then confirm before pressing Send.

Reply after acting in at most 10 plain words. Ask questions only through confirm.`;

function systemPrompt(): string {
  const mem = existsSync(MEMORY) ? readFileSync(MEMORY, "utf8").trim() : "";
  return mem ? `${SYSTEM_BASE}\n\nWhat you have learned about this user (memory):\n${mem}` : SYSTEM_BASE;
}

// Pulls every complete object out of the "steps" array of a tool input that is still streaming in.
export function completedSteps(buf: string): unknown[] {
  const at = buf.indexOf('"steps"');
  if (at < 0) return [];
  const open = buf.indexOf("[", at);
  if (open < 0) return [];
  const out: unknown[] = [];
  let depth = 0, inStr = false, esc = false, start = -1;
  for (let i = open + 1; i < buf.length; i++) {
    const c = buf[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{") { if (depth === 0) start = i; depth++; }
    else if (c === "}") { depth--; if (depth === 0 && start >= 0) { try { out.push(JSON.parse(buf.slice(start, i + 1))); } catch { return out; } start = -1; } }
    else if (c === "]" && depth === 0) break;
  }
  return out;
}

// The value of a string field in JSON that is still streaming in, as far as it has arrived (escapes decoded).
export function partialString(buf: string, key: string): string | null {
  const k = buf.indexOf(`"${key}"`);
  if (k < 0) return null;
  let i = buf.indexOf('"', buf.indexOf(":", k + key.length + 2) + 1);
  if (i < 0) return null;
  let out = "";
  for (i = i + 1; i < buf.length; i++) {
    const c = buf[i];
    if (c === "\\") {
      const n = buf[i + 1];
      if (n === undefined) break;
      if (n === "u") { if (i + 5 >= buf.length) break; out += String.fromCharCode(parseInt(buf.slice(i + 2, i + 6), 16)); i += 5; continue; }
      out += n === "n" ? "\n" : n === "t" ? "\t" : n === "r" ? "" : n;
      i++;
      continue;
    }
    if (c === '"') return out;
    out += c;
  }
  return out;
}

type Speculation = { buf: string; steps: string[]; chain: Promise<Reply | null>; results: Promise<Reply | null>[] };

// Apps Blink never opens, looks at or scripts unless your command names them (privacy, streaming, screen sharing).
export const PRIVATE_APPS = (process.env.BLINK_PRIVATE_APPS ?? "Messages,Tailscale,1Password,Passwords,Keychain Access,Bitwarden,Dashlane")
  .split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
export function fenced(target: string | undefined, command: string): string | null {
  const t = (target ?? "").toLowerCase();
  const hit = PRIVATE_APPS.find((p) => t === p || t.includes(`"${p}"`) || t.includes(`application "${p}`) || t.startsWith(p));
  if (!hit) return null;
  return command.toLowerCase().includes(hit) ? null : `${hit} is private: Blink only opens it when you name it`;
}

const text = (obj: unknown) => ({ content: [{ type: "text" as const, text: typeof obj === "string" ? obj : JSON.stringify(obj) }] });

const Step = z.object({
  action: z.enum(["press", "set_value", "type", "key", "open_app", "open_url", "applescript", "wait"]),
  profile: z.string().optional().describe("for open_app: a Chrome profile directory from chrome_profiles, e.g. Profile 14"),
  ref: z.string().optional().describe("for press / set_value"),
  text: z.string().optional().describe("for set_value / type"),
  combo: z.string().optional().describe("for key, e.g. cmd+t, return, escape"),
  app: z.string().optional().describe("target app: for type / key acts in the background; for open_url picks the browser"),
  name: z.string().optional().describe("for open_app"),
  url: z.string().optional().describe("for open_url"),
  source: z.string().optional().describe("for applescript"),
  ms: z.number().optional().describe("for wait"),
});

export class Agent {
  native: Native;
  q!: Query;
  pending: SDKUserMessage[] = [];
  wake: (() => void) | null = null;
  busy = false;
  warming = true;
  stats: TurnStats = newStats();
  finishTurn: ((s: TurnStats) => void) | null = null;
  onActionsDone: (s: TurnStats) => void = () => {};
  onText: (t: string) => void = () => {};
  model = FAST_MODEL;
  canvasOpen = false;
  askUser: ((question: string) => Promise<string>) | null = null; // set by main: shows the question, waits for your answer
  sentAt = 0;
  costSoFar = 0; // the SDK reports a running session total; each request logs its own share
  current: Promise<TurnStats> | null = null;
  command = "";
  debug = process.env.BLINK_DEBUG === "1";
  spec: Speculation | null = null; // steps already running while Claude is still writing the rest
  sketch: { buf: string; lines: number; at: number } | null = null; // a canvas diagram drawn while Claude writes it

  focus: Focus;
  constructor(native: Native, focus: Focus) { this.native = native; this.focus = focus; }

  mark(what: string) { if (this.debug && !this.warming) console.log(`   +${Math.round(performance.now() - this.sentAt)}ms ${what}`); }

  private async step(s: z.infer<typeof Step>, streamed = false): Promise<Reply> {
    const at = performance.now();
    const r = await this.runStep(s);
    this.stats.trace.steps.push({ action: s.action, target: String(s.ref ?? s.combo ?? s.name ?? s.url ?? s.app ?? (s.text ?? s.source ?? "").slice(0, 60)),
      at: Math.round(at - this.sentAt), ms: Math.round(performance.now() - at), ok: r.ok, error: r.error, streamed });
    return r;
  }

  private async runStep(s: z.infer<typeof Step>): Promise<Reply> {
    if (DRY) { // BLINK_DRY=1: plan and log everything, touch nothing
      if (!this.stats.firstActionAt) this.stats.firstActionAt = performance.now();
      this.stats.steps++;
      console.log(`   [dry] ${s.action} ${JSON.stringify({ ...s, action: undefined }).slice(0, 140)}`);
      return { id: 0, ok: true, ms: 0, dry: true };
    }
    const fence = fenced(s.action === "applescript" ? s.source : s.action === "open_app" ? s.name : s.app, this.command);
    if (fence) return { id: 0, ok: false, ms: 0, error: fence };
    if ((s.action === "key" || s.action === "type") && !s.app) {
      const f = await this.focus.ensure(); // never send keys to the terminal running Blink
      if (!f.ok) return { id: 0, ok: false, ms: 0, error: f.error };
    }
    if (s.ref) s.ref = s.ref.replace(/[^A-Za-z0-9]/g, ""); // models sometimes write ca.15 or [ca15]
    if (!this.stats.firstActionAt) this.stats.firstActionAt = performance.now();
    this.stats.steps++;
    this.mark(`step ${s.action} ${s.ref ?? s.combo ?? s.name ?? s.url ?? (s.text ?? "").slice(0, 20)}`);
    const tag = { agent: "claude" };
    switch (s.action) {
      case "press": this.native.hud(`Press ${s.ref}`, "agent"); return this.native.call("press", { ref: s.ref, ...tag });
      case "set_value": return this.native.call("set_value", { ref: s.ref, text: s.text ?? "", ...tag });
      case "type": this.native.hud(`Type “${(s.text ?? "").slice(0, 30)}”`, "agent"); return this.native.call("type", { text: s.text ?? "", app: s.app, ...tag });
      case "key": this.native.hud(`Press ${s.combo}`, "agent"); return this.native.call("key", { combo: s.combo, app: s.app, ...tag });
      case "open_app": this.native.hud(`Open ${s.name}${s.profile ? ` (${s.profile})` : ""}`, "agent"); return this.native.call("open_app", { name: s.name, profile: s.profile, ...tag });
      case "open_url": this.native.hud(`Open ${s.url}`, "agent"); return this.native.call("open_url", { url: s.url, app: s.app, ...tag });
      case "applescript":
        if (/do shell script/i.test(s.source ?? "") && process.env.BLINK_ALLOW_SHELL !== "1") return { id: 0, ok: false, ms: 0, error: "shell commands are disabled" };
        this.native.hud("Running script", "agent");
        return this.native.call("applescript", { source: s.source ?? "", ...tag });
      case "wait": await new Promise((r) => setTimeout(r, Math.min(s.ms ?? 300, 3000))); return { id: 0, ok: true, ms: s.ms ?? 300 };
    }
  }

  // Runs each step as soon as its JSON is complete. Steps only ever append, so a finished step is final.
  private speculate(delta: string) {
    const sp = this.spec!;
    sp.buf += delta;
    const done = completedSteps(sp.buf);
    for (let i = sp.steps.length; i < done.length; i++) {
      const parsed = Step.safeParse(done[i]);
      if (!parsed.success) { this.spec = null; return; } // let the real tool call handle it
      sp.steps.push(JSON.stringify(parsed.data));
      const prev = sp.chain;
      sp.chain = prev.then(async (r) => {
        if (r && !r.ok) return r; // stop after a failure, like the tool does
        if (sp.steps.length > 1 && r) await new Promise((res) => setTimeout(res, 25));
        return this.step(parsed.data, true);
      });
      sp.results.push(sp.chain);
      if (i === 0) this.mark("speculative start");
    }
  }

  // Redraws the canvas every couple of finished lines while Claude is still writing the diagram, so it grows as you watch.
  // A partial diagram that doesn't parse yet is simply skipped; the complete one is drawn by the tool call.
  private drawAsWritten(delta: string) {
    const sk = this.sketch!;
    sk.buf += delta;
    const src = partialString(sk.buf, "mermaid");
    if (!src) return;
    const lines = src.split("\n");
    const complete = lines.slice(0, -1).filter((l) => l.trim()).length;
    if (complete < 2 || complete - sk.lines < 2 || performance.now() - sk.at < 220) return;
    sk.lines = complete;
    sk.at = performance.now();
    const title = partialString(sk.buf, "title");
    if (!this.canvasOpen) this.mark("canvas sketch starts");
    void this.native.call("canvas", { action: "render", html: CANVAS_HTML, data: { mermaid: lines.slice(0, -1).join("\n"), ...(title && sk.buf.includes('"title":') && partialString(sk.buf, "title") !== null ? { title } : {}), status: "drawing…" } }, 4000);
    this.canvasOpen = true;
  }

  start() {
    const app = z.string().optional().describe("App name; omit for the frontmost app");
    const tools = [
      tool("do", "Run a sequence of actions in order, in one call. Stops at the first failure and reports every result.",
        { steps: z.array(Step).min(1), done: z.boolean().describe("true if these steps complete the user's command") },
        async ({ steps, done }) => {
          const results: unknown[] = [];
          const sp = this.spec;
          this.spec = null;
          const reuse = sp && sp.steps.length > 0 && sp.steps.every((j, i) => steps[i] && j === JSON.stringify(steps[i])) ? sp.results.length : 0;
          for (let i = 0; i < steps.length; i++) {
            const s = steps[i];
            const r = i < reuse ? ((await sp!.results[i]) ?? { id: 0, ok: false, ms: 0, error: "skipped" }) : await this.step(s);
            results.push(r.ok ? { action: s.action, ok: true, ...(r.result ? { result: r.result } : {}) } : { action: s.action, ok: false, error: r.error });
            if (!r.ok) break;
            if (steps.length > 1 && i >= reuse) await new Promise((r) => setTimeout(r, 25)); // let the app catch up between clicks
          }
          const allOk = results.every((r) => (r as { ok: boolean }).ok);
          if (done && allOk && !this.stats.actionsDoneAt) { this.stats.actionsDoneAt = performance.now(); this.onActionsDone(this.stats); }
          return text(results);
        }),
      tool("snapshot", "List the buttons, fields and text of an app's front window as [ref] lines, plus its menus.", { app },
        async (a) => {
          const fence = fenced(a.app, this.command);
          if (fence) return text({ ok: false, error: fence });
          this.mark(`snapshot ${a.app ?? ""}`);
          this.native.hud(`Looking at ${a.app ?? "the screen"}`, "agent");
          const at = performance.now();
          const r = await this.native.call("snapshot", { app: a.app, max: 220 });
          this.stats.trace.looks.push({ tool: "snapshot", app: String(r.app ?? a.app ?? ""), at: Math.round(at - this.sentAt), ms: Math.round(performance.now() - at) });
          return text(r.ok ? `${r.app} — ${r.window}\n${r.tree}` : r);
        }, { annotations: { readOnlyHint: true } }),
      tool("read_page", "Read the visible text of an app's front window: in a browser, the page's text, headings and links, plus its URL. Use it to find or answer things on screen.", { app },
        async (a) => {
          const fence = fenced(a.app, this.command);
          if (fence) return text({ ok: false, error: fence });
          this.mark(`read_page ${a.app ?? ""}`);
          this.native.hud(`Reading ${a.app ?? "the screen"}`, "agent");
          const at = performance.now();
          const r = await this.native.call("text", { app: a.app, max: 6000, settle: true }, 5000);
          this.stats.trace.looks.push({ tool: "read_page", app: String(r.app ?? a.app ?? ""), at: Math.round(at - this.sentAt), ms: Math.round(performance.now() - at), chars: r.chars as number });
          return text(r.ok ? `${r.app} — ${r.window}${r.url ? ` — ${r.url}` : ""}\n${r.text}${r.truncated ? "\n[truncated]" : ""}` : r);
        }, { annotations: { readOnlyHint: true } }),
      tool("highlight", "Draw labelled boxes on screen around things you found or want to point at, by [ref] from a snapshot. Use it when the user asks to find, show or point at something.",
        { items: z.array(z.object({ ref: z.string(), label: z.string().optional() })).min(1) },
        async ({ items }) => { this.mark(`highlight ${items.length}`); return text(await this.native.call("highlight", { items })); }),
      tool("switch_tab", "Switch to an already-open browser tab whose title matches the words given.", { query: z.string(), app },
        async (a) => { this.mark(`switch_tab ${a.query}`); return text(await this.native.call("switch_tab", { ...a, agent: "claude" })); }),
      tool("find_text", "Find text anywhere in an app's front window (e.g. a sender, a button label, a word in a chat or page), scroll the first match into view if needed, and draw a box around every match on screen. Returns the matches.",
        { query: z.string(), app, label: z.string().optional().describe("short label shown on the boxes") },
        async (a) => {
          const fence = fenced(a.app, this.command);
          if (fence) return text({ ok: false, error: fence });
          this.mark(`find_text ${a.query}`);
          const at = performance.now();
          const r = await this.native.call("find_text", { app: a.app, query: a.query, label: a.label ?? a.query, highlight: true, max: 25 });
          this.stats.trace.looks.push({ tool: "find_text", app: String(r.app ?? a.app ?? ""), at: Math.round(at - this.sentAt), ms: Math.round(performance.now() - at) });
          return text(r);
        }),
      tool("confirm", "Ask the user a one-line yes/no question before an irreversible or outward-facing action, and wait for the answer. Returns what they said.",
        { question: z.string() },
        async ({ question }) => {
          this.mark(`confirm ${question}`);
          if (!this.askUser) return text({ answer: "no answer (confirmation unavailable); do not proceed" });
          const asked = performance.now();
          const answer = await this.askUser(question);
          this.stats.waitedForUserMs += performance.now() - asked; // your thinking time is not Blink's latency
          return text({ answer });
        }),
      tool("remember", "Save a lasting fact or preference the user taught you (names, profiles, where things are, how they like things). It is loaded in every future session.",
        { fact: z.string() },
        async ({ fact }) => {
          mkdirSync(path.dirname(MEMORY), { recursive: true });
          appendFileSync(MEMORY, `- ${fact.trim()} (${new Date().toISOString().slice(0, 10)})\n`);
          this.native.hud(`Remembered: ${fact.slice(0, 50)}`, "done");
          return text({ ok: true });
        }),
      tool("chrome_profiles", "List Google Chrome profiles: directory, name and signed-in email.", {},
        async () => text(chromeProfiles()), { annotations: { readOnlyHint: true } }),
      tool("canvas", "Show the full-screen canvas and draw or update a diagram (Mermaid). Send the whole diagram each time.",
        { mermaid: z.string().optional(), title: z.string().optional(), subtitle: z.string().optional(), notes: z.array(z.string()).max(5).optional().describe("gaps, risks or missing pieces you noticed") },
        async (a) => {
          this.mark("canvas");
          this.native.hud(a.title ? `Canvas: ${a.title}` : "Updating canvas", "agent");
          if (DRY) { console.log(`   [dry] canvas ${a.title ?? ""}\n${a.mermaid ?? ""}\n   notes: ${(a.notes ?? []).join(" | ")}`); this.canvasOpen = true; return text({ ok: true }); }
          const r = await this.native.call("canvas", { action: "render", html: CANVAS_HTML, data: { ...a, status: `updated ${new Date().toLocaleTimeString()}` } }, 10000);
          if (r.ok) { this.canvasOpen = true; if (!this.stats.actionsDoneAt) { this.stats.actionsDoneAt = performance.now(); this.onActionsDone(this.stats); } }
          return text(r.ok ? { ok: true } : { ok: false, error: r.error });
        }),
      tool("canvas_hide", "Hide the canvas.", {}, async () => { this.canvasOpen = false; return text(await this.native.call("canvas", { action: "hide" })); }),
      tool("apps", "List running apps.", {}, async () => text(await this.native.call("apps")), { annotations: { readOnlyHint: true } }),
    ];
    const server = createSdkMcpServer({ name: "mac", version: "0.2.0", tools });
    this.q = query({
      prompt: this.messages(),
      options: {
        model: this.model,
        systemPrompt: systemPrompt(),
        tools: [],
        mcpServers: { mac: server },
        allowedTools: tools.map((t) => `mcp__mac__${t.name}`),
        permissionMode: "dontAsk",
        settingSources: [],
        strictMcpConfig: true, // only Blink's own tools: no user or project MCP servers
        thinking: { type: "disabled" },
        effort: (process.env.BLINK_EFFORT as "low" | "medium" | "high") ?? "low",
        includePartialMessages: true,
        // claude.ai connectors on the account would add hundreds of tool definitions to every request
        env: { ...process.env, ENABLE_CLAUDEAI_MCP_SERVERS: "false", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", MAX_THINKING_TOKENS: "0" },
      },
    });
    void this.read();
  }

  // Starts the session process and caches the prompt before the first real command.
  async warm(): Promise<number> {
    const t = performance.now();
    await this.send("Warm-up, not a command. Do not call any tool. Reply with: ready");
    this.warming = false;
    return performance.now() - t;
  }

  private async *messages(): AsyncGenerator<SDKUserMessage> {
    while (true) {
      const next = this.pending.shift();
      if (next) { yield next; continue; }
      await new Promise<void>((resolve) => (this.wake = resolve));
      this.wake = null;
    }
  }

  private async read() {
    try {
      for await (const m of this.q) {
        if (m.type === "stream_event") {
          const ev = m.event;
          if (ev.type === "message_start") {
            this.stats.modelCalls++;
            if (this.stats.ttftMs === undefined) this.stats.ttftMs = m.ttft_ms;
            if (!this.warming) this.stats.trace.calls.push({ at: Math.round(performance.now() - this.sentAt), ttft: m.ttft_ms });
            this.mark(`model call ${this.stats.modelCalls} (ttft ${m.ttft_ms ?? "?"}ms)`);
          } else if (ev.type === "content_block_start" && ev.content_block.type !== "text") {
            this.mark(`block ${ev.content_block.type}${ev.content_block.type === "tool_use" ? " " + ev.content_block.name : ""}`);
            if (ev.content_block.type === "tool_use" && ev.content_block.name.endsWith("__do") && !this.warming) {
              this.spec = { buf: "", steps: [], chain: Promise.resolve(null), results: [] };
            }
            if (ev.content_block.type === "tool_use" && ev.content_block.name.endsWith("__canvas") && !this.warming && !DRY) {
              this.sketch = { buf: "", lines: 0, at: 0 };
            }
          } else if (ev.type === "message_stop") {
            const c = this.stats.trace.calls.at(-1);
            if (c && c.end === undefined) c.end = Math.round(performance.now() - this.sentAt);
          } else if (ev.type === "content_block_delta" && ev.delta.type === "input_json_delta" && this.spec) {
            this.speculate(ev.delta.partial_json);
          } else if (ev.type === "content_block_delta" && ev.delta.type === "input_json_delta" && this.sketch) {
            this.drawAsWritten(ev.delta.partial_json);
          } else if (ev.type === "content_block_stop") {
            this.sketch = null;
          }
        } else if (m.type === "assistant") {
          if (!this.warming) for (const b of m.message.content) if (b.type === "text" && b.text.trim()) this.onText(b.text.trim());
        } else if (m.type === "result") {
          this.stats.apiMs = m.duration_api_ms;
          const total = m.total_cost_usd ?? 0;
          this.stats.costUsd = total >= this.costSoFar ? total - this.costSoFar : total;
          this.costSoFar = total;
          this.stats.ok = m.subtype === "success";
          this.stats.result = m.subtype === "success" ? m.result : m.subtype;
          this.busy = false;
          this.finishTurn?.(this.stats);
          this.finishTurn = null;
        }
      }
    } catch (err) {
      this.busy = false;
      this.finishTurn?.({ ...this.stats, ok: false, result: String(err) });
      this.finishTurn = null;
      console.error("Claude session ended, restarting:", err);
      setTimeout(() => this.start(), 500);
    }
  }

  // Sends one command. A command still running is interrupted first (barge-in).
  async send(command: string, ctx: Context = {}, smart = false): Promise<TurnStats> {
    if (this.busy) {
      // Barge-in: stop the running turn and let its result arrive before starting the next,
      // so the old result can't be mistaken for the new one.
      await this.q.interrupt().catch(() => {});
      await Promise.race([this.current, new Promise((r) => setTimeout(r, 3000))]);
    }
    const want = smart ? SMART_MODEL : FAST_MODEL;
    if (want !== this.model && !this.warming) { await this.q.setModel(want).catch(() => {}); this.model = want; }
    this.busy = true;
    this.sentAt = performance.now();
    this.stats = newStats();
    this.command = command;
    let context = "";
    if (ctx.situation) context += `\n\n<situation>\n${ctx.situation}\n</situation>`;
    else if (ctx.currentApp) context += `\n\nThe user's current app: ${ctx.currentApp}.`;
    if (this.canvasOpen) context += "\n\nThe canvas is open: treat this as input to the diagram unless it is clearly another command.";
    if (ctx.snapshot?.ok) context += `\n\nSnapshot of ${ctx.snapshot.app} (${ctx.snapshot.window}):\n${ctx.snapshot.tree}`;
    if (ctx.page?.ok) context += `\n\nPage text of ${ctx.page.app} (${ctx.page.window}${ctx.page.url ? ` — ${ctx.page.url}` : ""}):\n${ctx.page.text}`;
    const done = new Promise<TurnStats>((resolve) => (this.finishTurn = resolve));
    this.pending.push({ type: "user", message: { role: "user", content: command + context }, parent_tool_use_id: null });
    this.wake?.();
    this.current = done;
    return done;
  }
}
