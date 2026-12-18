// The engine for every provider other than the Claude Agent SDK: Ollama, OpenAI-compatible APIs, Claude's
// Messages API. It runs the same tools as the Claude engine through the same gates, one model call at a time:
//   call the model → validate each tool call → run them in order → send results back → until it answers.
// Bounded by model calls, time and cost; a transport error retries the model call once, never a tool call.
import { Agent, DRY, newStats, systemPrompt, lowOnRoom, resources, type Context, type TurnStats } from "./agent.ts";
import type { Native } from "./native.ts";
import type { Focus } from "./focus.ts";
import { toolSpec, validateArgs, type BlinkTool, type ToolResult } from "./tools.ts";
import { ProviderError, redact, type Capabilities, type ChatMessage, type ContentPart, type Provider } from "./providers/types.ts";
import { available, recordFailure, recordSuccess } from "./providers/health.ts";
import { canSpend, costOf, limits, recordUsage, reserve, worstCase, type CostSource } from "./providers/usage.ts";
import { isCloudModelName } from "./providers/registry.ts";
import type { Task } from "./task.ts";
import { extractIntent, ground, isQuestion } from "./intent.ts";
import { rank } from "./names.ts";
import { executePlan, handOff } from "./fastrun.ts";
import { OllamaProvider } from "./providers/ollama.ts";

export type Models = { fast: string; smart?: string; vision?: string };
const MAX_INVALID = 3;
const MAX_OUTPUT = 1024;

export class LoopAgent extends Agent {
  llm: Provider;
  models: Models;
  cloudScreenshots: boolean;
  private ctl: AbortController | null = null;
  private history: { user: string; assistant: string; reasoning?: string }[] = [];
  private caps = new Map<string, Capabilities & { sizeBytes?: number }>();

  constructor(native: Native, focus: Focus, opts: { name?: string; app?: string; provider: Provider; models: Models; cloudScreenshots?: boolean }) {
    super(native, focus, { name: opts.name, app: opts.app });
    this.llm = opts.provider;
    this.models = opts.models;
    this.model = opts.models.fast;
    this.provider = opts.provider.id;
    this.engine = "loop";
    this.cloudScreenshots = opts.cloudScreenshots ?? false;
    this.warming = false;
  }

  protected makeHelper(name: string, app: string): Agent {
    return new LoopAgent(this.native, this.focus, { name, app, provider: this.llm, models: this.models, cloudScreenshots: this.cloudScreenshots });
  }

  // Local models share this Mac's memory with the apps they control: one helper at a time when memory is tight.
  protected parallelLimit(): number {
    if (!this.llm.local) return super.parallelLimit();
    const r = resources();
    return r.memFreePct < 20 ? 1 : r.memFreePct < 40 ? 2 : 3;
  }

  start() {} // nothing to keep running between commands

  // Loads the local model ahead of the first command when there is room for it.
  async warm(): Promise<number> {
    const t = performance.now();
    if (this.llm instanceof OllamaProvider && !lowOnRoom() && process.env.BLINK_OLLAMA_PRELOAD !== "0") await this.llm.preload(this.models.fast).catch(() => {});
    return performance.now() - t;
  }

  close() { void this.interrupt(); this.closed = true; }

  async interrupt() {
    this.cancelled = true;
    if (this.busy) this.stats.cancelled = true;
    this.ctl?.abort();
    await Promise.all([...this.helpers.values()].map((h) => h.agent.interrupt()));
  }

  private async capabilities(model: string): Promise<Capabilities & { sizeBytes?: number }> {
    const hit = this.caps.get(model);
    if (hit) return hit;
    let c: Capabilities & { sizeBytes?: number } = { tools: "unknown", vision: "unknown" };
    try { const m = (await this.llm.listModels()).find((x) => x.id === model); if (m) c = { ...m.capabilities, sizeBytes: m.sizeBytes }; } catch {}
    this.caps.set(model, c);
    return c;
  }

  // Small local models get one flat tool per action (measured: qwen3:0.6b fails with the nested do batch).
  // BLINK_TOOLSET=lite|full overrides the choice.
  lite(caps: { sizeBytes?: number }): boolean {
    const set = process.env.BLINK_TOOLSET;
    if (set === "lite" || set === "full") return set === "lite";
    return this.llm.local && (caps.sizeBytes ?? 0) < 4e9;
  }

  // Small models do better with fewer tools: the core set always, the rest when the task and the model call for it.
  private offered(caps: Capabilities & { sizeBytes?: number }, smart: boolean, vision: boolean): BlinkTool[] {
    const seeOk = caps.vision === true && (this.llm.local || this.cloudScreenshots);
    if (this.lite(caps)) {
      // No confirm tool: small models answer "Confirm: yes" instead of acting. Native checks still ask the user.
      const keep = new Set(["switch_tab", "find_text", "read_page", "apps"]);
      return this.tools().filter((t) => t.group === "lite" || keep.has(t.name) || (t.group === "vision" && seeOk && vision));
    }
    return this.tools().filter((t) => t.group === "core" || t.group === "ask" || t.group === "memory"
      || (t.group === "vision" && seeOk && vision)
      || (t.group === "creative" && (smart || vision))
      || (t.group === "parallel" && smart && !this.app));
  }

  async send(command: string, ctx: Context = {}, smart = false, warmUp = false, model?: string, task?: Task): Promise<TurnStats> {
    if (warmUp) return newStats();
    const t = task ?? this.inheritTask;
    if (t?.cancelled) return { ...newStats(), ok: false, cancelled: true, result: "Stopped" };
    if (this.busy) { // barge-in: the running turn stops first, so its result can't be taken for this one
      await this.interrupt();
      await Promise.race([this.current, new Promise((r) => setTimeout(r, 3000))]);
    }
    this.begin(command, t);
    const turn = this.loop(command, ctx, smart, model);
    this.current = turn;
    return turn;
  }

  // Returns the reply when intent mode finished the command (or must stop: a block, a partial run), or null to hand
  // the command to the tool loop. Nothing it rejects has run.
  private async intentTurn(task: Task, ctx: Context, signal: AbortSignal): Promise<string | null> {
    const st = this.stats;
    const at = performance.now();
    const x = await extractIntent(this.llm, this.model, this.userCommand, signal);
    if (x.result) {
      task.spend.calls++;
      st.modelCalls++;
      st.tokens!.input += x.result.usage.inputTokens ?? 0;
      st.tokens!.output += x.result.usage.outputTokens ?? 0;
      if (st.ttftMs === undefined) st.ttftMs = x.result.ttftMs;
      st.trace.calls.push({ at: Math.round(at - this.sentAt), ttft: x.result.ttftMs, end: Math.round(performance.now() - this.sentAt) });
      recordUsage({ ts: new Date().toISOString(), provider: this.llm.id, model: this.model, local: true, tier: "intent", calls: 1,
        inputTokens: x.result.usage.inputTokens, outputTokens: x.result.usage.outputTokens, usd: 0, costSource: "local", ms: x.result.ms, ok: !!x.steps });
    }
    if (!x.steps) { st.intent = { used: false, reason: x.error ?? "no steps" }; return null; }
    const g = ground(this.userCommand, x.steps);
    if (!g.ok) { st.intent = { used: false, reason: g.reason, steps: x.steps }; return null; }
    if (this.stopped) { st.cancelled = true; return "Stopped"; }
    const browser = ctx.currentApp && /chrome|safari|opera|brave|edge|arc|firefox|vivaldi/i.test(ctx.currentApp) ? ctx.currentApp : undefined;
    const run = await executePlan(g.plan, { native: this.native, focus: this.focus, app: ctx.currentApp, browser, dry: DRY, task, userCommand: this.userCommand, origin: "intent",
      stopped: () => this.stopped, t0: this.sentAt });
    st.intent = { used: true, steps: x.steps, outcome: run.outcome };
    st.trace.steps.push(...run.steps.map((r) => ({ ...r, route: this.model })));
    st.steps += run.steps.filter((r) => r.ok).length;
    if (run.steps.length && !st.firstActionAt) st.firstActionAt = this.sentAt + run.steps[0].at;
    if (!run.error) { st.actionsDoneAt = performance.now(); this.onActionsDone(st); return g.plan.label; }
    if (run.steps.some((r) => r.safety === "blocked")) { st.blocked = run.error; return run.error; }
    if (run.steps.some((r) => r.ok) || !handOff(run)) { st.providerError = { kind: "intent_failed", message: run.error }; return run.error; }
    st.intent = { used: false, reason: `native step failed: ${run.error}`, steps: x.steps, outcome: run.outcome };
    return null; // nothing happened: the tool loop gets the command
  }

  // Does this model run on this Mac? The provider can be local while the model isn't (an Ollama cloud model).
  modelLocal(model: string) { return this.llm.local && !isCloudModelName(this.llm.id, model); }

  private async loop(command: string, ctx: Context, smart: boolean, model?: string): Promise<TurnStats> {
    const st = this.stats, lim = limits(), task = this.task!;
    const vision = !!model && model === this.models.vision;
    this.model = model ?? (smart ? this.models.smart ?? this.models.fast : this.models.fast);
    const local = this.modelLocal(this.model);
    Object.assign(st, { provider: this.llm.id, model: this.model, local, invalidToolCalls: 0, retries: 0, tokens: { input: 0, output: 0 } });
    const caps = await this.capabilities(this.model);
    // A small model asked a question ("which tabs did you close?") can look, not act: it gets read-only tools.
    const tools = this.offered(caps, smart, vision).filter((t) => !(this.lite(caps) && isQuestion(command)) || t.annotations?.readOnlyHint || ["read_page", "find_text", "apps"].includes(t.name));
    const lite = this.lite(caps);
    this.currentApp = ctx.currentApp;
    const byName = new Map(tools.map((x) => [x.name, x]));
    const specs = tools.map(toolSpec);
    const messages: ChatMessage[] = [{ role: "system", content: systemPrompt("", local, lite) }];
    // Small local models repeat an earlier answer instead of answering the new command ("Hello" -> "There are 13 tabs"),
    // so they get each command on its own.
    if (!lite) for (const h of this.history) messages.push({ role: "user", content: h.user }, { role: "assistant", content: h.assistant, reasoning: h.reasoning });
    messages.push({ role: "user", content: this.prompt(command, ctx) });
    // The turn's requests stop when this turn is interrupted or when the whole task is stopped.
    const ctl = new AbortController();
    this.ctl = ctl;
    const onTaskStop = () => ctl.abort();
    task.signal.addEventListener("abort", onTaskStop, { once: true });
    const remainingMs = () => lim.maxSeconds * 1000 - (performance.now() - task.startedAt);
    const deadline = setTimeout(() => { st.limit = `took longer than ${lim.maxSeconds} s`; ctl.abort(); }, Math.max(0, remainingMs()));
    let costSource: CostSource = local ? "local" : "unknown", priced = true, final = "", lastReasoning: string | undefined, turnUsd = 0;
    let invalid = 0, retried = false;
    try {
      // Intent mode: a small local model on a quick command translates it into known native steps; Blink runs them.
      if (lite && local && !smart && !vision && this.llm.id === "ollama" && process.env.BLINK_INTENT !== "0" && task.spend.calls < lim.maxCalls && !isQuestion(command)) {
        const done = await this.intentTurn(task, ctx, ctl.signal);
        if (done !== null) final = done;
      }
      for (;;) {
        if (final || st.blocked || (st.steps > 0 && !st.ok)) break;
        if (this.stopped) { st.cancelled = true; break; }
        if (st.limit) break;
        // Limits count the whole task: earlier attempts, other providers and helpers included.
        if (task.spend.calls >= lim.maxCalls) { st.limit = `more than ${lim.maxCalls} model calls`; break; }
        if (remainingMs() <= 0) { st.limit = `took longer than ${lim.maxSeconds} s`; break; }
        const health = available(this.llm.id);
        if (!health.ok) { st.providerError = { kind: "unavailable", message: `${this.llm.label} is ${health.reason}` }; break; }
        // The tool definitions and any screenshot are part of every request's input too.
        const estimate = worstCase(this.llm.id, this.model, approxTokens(messages) + Math.ceil(JSON.stringify(specs).length / 3.5), MAX_OUTPUT, local);
        // In-flight requests of this task (helpers running at once) count against its limit, not only finished ones.
        const spend = canSpend({ provider: this.llm.id, model: this.model, local, taskSoFar: task.spend.usd + task.spend.inflight, estimate });
        if (!spend.ok) { st.limit = spend.reason; break; }
        const held = local ? 0 : estimate ?? 0;
        task.spend.inflight += held;
        const unreserve = local ? () => {} : reserve(estimate);
        let released = false;
        const release = () => { if (released) return; released = true; task.spend.inflight -= held; unreserve(); };
        const at = performance.now();
        let res;
        try {
          res = await this.llm.chat({ model: this.model, messages, tools: specs, signal: ctl.signal, maxTokens: MAX_OUTPUT, reasoning: smart && !local ? "medium" : undefined, temperature: temperature(),
            requireLocal: local, timeoutMs: Math.max(5000, remainingMs()),
            onFirstToken: (ms) => { if (st.ttftMs === undefined) st.ttftMs = ms; } });
          recordSuccess(this.llm.id);
        } catch (err) {
          release();
          recordFailure(this.llm.id, err);
          if (this.stopped || (err instanceof ProviderError && err.kind === "cancelled")) { st.cancelled = !st.limit; break; }
          const e = err instanceof ProviderError ? err : new ProviderError("protocol", String(err));
          // One retry, for transport errors only. Tool results already sent stay in the conversation, and the task's
          // action record refuses a tool call ID that already ran, so no action repeats.
          if (e.retryable && !retried && available(this.llm.id).ok) {
            retried = true; st.retries = (st.retries ?? 0) + 1;
            await sleepUnless(Number(process.env.BLINK_RETRY_DELAY_MS ?? 600), ctl.signal);
            continue;
          }
          st.providerError = { kind: e.kind, message: redact(e.message) };
          break;
        }
        // Every finished call is in the ledger at once, so daily and monthly limits see it before the next one.
        let c = costOf(this.llm.id, this.model, res.usage, local);
        // A priced model that didn't report its tokens is charged the worst case, never nothing.
        if (c.usd === null && estimate !== null && !local) c = { usd: estimate, source: "worst-case-estimate" };
        recordUsage({ ts: new Date().toISOString(), provider: this.llm.id, model: this.model, local, tier: smart ? "smart" : "fast", calls: 1,
          inputTokens: res.usage.inputTokens, outputTokens: res.usage.outputTokens, usd: c.usd, costSource: c.source, ms: res.ms, ok: true });
        release();
        task.spend.calls++;
        if (c.usd === null) { priced = false; task.spend.unknownCalls++; } else { turnUsd += c.usd; task.spend.usd += c.usd; }
        if (c.source !== "unknown") costSource = c.source;
        st.modelCalls++;
        st.trace.calls.push({ at: Math.round(at - this.sentAt), ttft: res.ttftMs, end: Math.round(performance.now() - this.sentAt) });
        st.tokens!.input += res.usage.inputTokens ?? 0;
        st.tokens!.output += res.usage.outputTokens ?? 0;
        lastReasoning = res.reasoning;
        // A complete call a small local model wrote as text: recovered only in narrow, read-only or navigation forms.
        if (lite && !res.toolCalls.length && !res.invalidToolCalls.length) {
          const rec = recoverTextCall(res.text, [...byName.keys()].filter((n) => RECOVERABLE.has(n)), (n) => { const x = byName.get(n); return !!x && validateArgs(x, {}).ok; },
            (n) => { const x = byName.get(n); const req = x ? Object.entries(x.inputSchema).filter(([, v]) => !(v as { isOptional?: () => boolean }).isOptional?.()) : []; return req.length === 1 ? req[0][0] : undefined; },
            (n, v) => recoveredValueSaid(n, v, this.userCommand));
          if (rec) { res = { ...res, text: "", toolCalls: [{ id: `text_${task.currentAttempt}_${st.modelCalls}`, ...rec }] }; st.recoveredToolCalls = (st.recoveredToolCalls ?? 0) + 1; }
        }
        messages.push({ role: "assistant", content: res.text, toolCalls: res.toolCalls, reasoning: res.reasoning });
        if (res.text) this.onText(res.text);
        if (res.invalidToolCalls.length) {
          invalid += res.invalidToolCalls.length;
          st.invalidToolCalls! += res.invalidToolCalls.length;
          if (!res.toolCalls.length) messages.push({ role: "user", content: `Your tool call ${res.invalidToolCalls.map((x) => `${x.name || "(no name)"}: ${x.error}`).join("; ")} was not run. Call the tool again with complete, valid JSON arguments.` });
        }
        if (!res.toolCalls.length && !res.invalidToolCalls.length) { final = res.text; break; }
        const images: ContentPart[] = [];
        for (const call of res.toolCalls) {
          const x = byName.get(call.name);
          const reply = (content: string) => messages.push({ role: "tool", toolCallId: call.id, name: call.name, content });
          if (this.stopped || st.blocked) { reply("Not run: the task was stopped."); continue; }
          // A tool call ID that already ran (a repeated response, a duplicate in one response) never runs again.
          if (task.toolCalls.has(call.id)) { invalid++; st.invalidToolCalls!++; reply("Not run: this tool call already ran."); continue; }
          if (!x) { invalid++; st.invalidToolCalls!++; reply(`There is no tool called ${call.name}. Use one of: ${[...byName.keys()].join(", ")}.`); continue; }
          const v = validateArgs(x, call.arguments);
          if (!v.ok) { invalid++; st.invalidToolCalls!++; reply(`Not run, invalid arguments: ${v.error}`); continue; }
          task.toolCalls.add(call.id);
          const out = await x.handler(v.value as never).catch((err): ToolResult => ({ content: [{ type: "text", text: `Tool failed: ${redact(String(err)).slice(0, 300)}` }], isError: true }));
          reply(toolText(out));
          for (const part of out.content) if (part.type === "image") images.push(part);
        }
        if (images.length) messages.push({ role: "user", content: [{ type: "text", text: "The look you asked for:" }, ...images.slice(-1)] });
        if (st.blocked || this.stopped) break; // a blocked or stopped action ends the task: no model gets another try at it
        if (invalid > MAX_INVALID) { st.providerError = { kind: "invalid_tool_calls", message: `${this.model} kept producing invalid tool calls (${invalid})` }; break; }
      }
    } finally {
      clearTimeout(deadline);
      task.signal.removeEventListener("abort", onTaskStop);
      this.ctl = null;
    }
    if (this.stopped && !st.limit) st.cancelled = true;
    st.costUsd = local ? 0 : priced ? Math.round(turnUsd * 1e7) / 1e7 : undefined;
    st.costSource = local ? "local" : priced ? costSource : "unknown";
    // No action taken means nothing changed: an empty reply, or a claim that an action command is done, is not a success.
    const clean = !st.blocked && !st.cancelled && !st.limit && !st.providerError && st.modelCalls > 0 && st.steps === 0;
    // A reply that starts with a tool's name ("type_text …", "Type text: …", "<apps>") is a call the model wrote out
    // instead of making. After other actions it means the request was left part done, which isn't a success either.
    // (Intent mode's reply is Blink's own label for the plan it ran, not model text.) Any tool's name counts, offered or not.
    const ended = !st.blocked && !st.cancelled && !st.limit && !st.providerError && st.modelCalls > 0 && !st.intent?.used;
    const names = new Set([...byName.keys(), ...this.tools().map((t) => t.name)]);
    const wroteCall = ended && [...names].some((n) => writtenCall(n).test(final.trim()));
    // A short order instead of a report ("Go to GitHub.", "Press sign in.") is the next step, written instead of done.
    const narrated = ended && !wroteCall && !isQuestion(command) && final.trim().length < 80 && NEXT_STEP.test(final.trim());
    if (clean && !final.trim()) st.providerError = { kind: "empty_answer", message: `${this.model} gave no answer and took no action` };
    else if (narrated && st.steps > 0) st.providerError = { kind: "partial", message: `Partly done: ${this.model} described its next step instead of doing it ("${final.slice(0, 60)}")` };
    else if (narrated) st.providerError = { kind: "no_action", message: `${this.model} described a step instead of doing it ("${final.slice(0, 60)}")` };
    else if (wroteCall && st.steps > 0) st.providerError = { kind: "partial", message: `Partly done: ${this.model} wrote its next step as text instead of doing it ("${final.slice(0, 60)}")` };
    else if (wroteCall) st.providerError = { kind: "no_action", message: `${this.model} wrote a tool call as text instead of making it ("${final.slice(0, 60)}")` };
    else if (clean && ACTION.test(command.trim()) && !QUESTION_FIRST.test(command.trim())) st.providerError = { kind: "no_action", message: `${this.model} answered without doing anything ("${final.slice(0, 60)}")` };
    st.ok = !st.blocked && !st.cancelled && !st.limit && !st.providerError && st.modelCalls > 0;
    st.result = st.blocked ?? (st.cancelled ? "Stopped" : st.limit ? `Stopped: ${st.limit}` : st.providerError ? st.providerError.message : final || "Done");
    if (st.ok && !st.actionsDoneAt && st.steps) st.actionsDoneAt = performance.now();
    if (st.ok) {
      this.history.push({ user: command, assistant: final || "Done", reasoning: lastReasoning });
      while (this.history.length > 4 || this.history.reduce((n, h) => n + h.user.length + h.assistant.length, 0) > 3000) this.history.shift();
    }
    // A local model left loaded on a Mac that's short of memory slows everything else down.
    if (this.llm instanceof OllamaProvider && lowOnRoom()) void this.llm.unload(this.model).catch(() => {});
    this.busy = false;
    return st;
  }
}

const NEXT_STEP = /^(?:now |next,? |then )?(?:go to|go back|open|press|click|tap|type|search|switch to|close|select|navigate to|scroll|find|enter)\b/i;

// A tool call written out as text. Two-word names ("type_text", "Type text: …") are unambiguous; one-word names ("do",
// "apps", "look") only count in call form ("<apps>", "do(", "look: {") so "Do you want…" is still an answer.
export const writtenCall = (name: string) => name.includes("_")
  ? new RegExp(`^\\W*${name.replace(/_/g, "[ _]")}\\b`, "i")
  : new RegExp(`^\\W*(<${name}\\b|${name}\\s*[({:<\\[])`, "i");

// Text recovery is limited to tools that only read or navigate. A model that writes "type_text …" or a press as
// prose gets a failure, not an action.
export const RECOVERABLE = new Set(["apps", "read_page", "find_text", "switch_tab", "open_app", "open_url", "click_named"]);
// A call recovered from text only runs on the user's own target: an app or site they named (misheard names allowed).
// click_named, switch_tab and find_text only act on what is on screen and fail if nothing matches; native checks
// still ask before a send, delete or payment.
export function recoveredValueSaid(tool: string, value: string, said: string): boolean {
  if (tool === "open_app") return rank(said, [value], (x) => x)[0].score >= 0.6;
  if (tool === "open_url") { const host = value.replace(/^https?:\/\//i, "").split(/[/?#:]/)[0].replace(/^www\./, ""); return rank(said, [host.split(".")[0]], (x) => x)[0].score >= 0.8; }
  return true;
}
const sleepUnless = (ms: number, signal: AbortSignal) => new Promise<void>((r) => { const t = setTimeout(r, ms); signal.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true }); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Unset: the provider's default. BLINK_TEMPERATURE=0.2 makes small local models pick tools more consistently.
const temperature = () => (process.env.BLINK_TEMPERATURE ? Number(process.env.BLINK_TEMPERATURE) : undefined);

// Commands that ask for something to change on screen. Answering one without a single action is a false success.
export const ACTION = /^(please |can you |could you |blink,? )?(open|launch|start|fire|load|run|get|go|switch|jump|hop|make|close|quit|kill|hide|type|search|click|press|tap|scroll|zoom|play|pause|send|write|draft|reply|create|new|move|put|arrange|tile|bring|minimi[sz]e|maximi[sz]e|turn|set|mute|unmute|navigate|visit|highlight|select|copy|paste|delete|remove|save|reload|refresh|enter|bookmark|download|sign|log|add)\b/i;
const QUESTION_FIRST = /^(what|which|who|when|where|how|why|is|are|does|do|can i|tell me)\b|\?$/i;

// Only a whole reply that is one JSON object naming an offered tool counts. Prose that mentions a tool doesn't.
// A bare tool name ("apps", "<apps>") counts too, but only for a tool that needs no arguments.
export function recoverTextCall(text: string, names: string[], noArgs: (name: string) => boolean = () => false,
  oneArg: (name: string) => string | undefined = () => undefined, said: (name: string, value: string) => boolean = () => false): { name: string; arguments: Record<string, unknown> } | null {
  const body = text.replace(/<\/?(tool_call|tool_calls|tools?|function_call|tool_function)>/gi, "").replace(/```(json)?/gi, "").trim();
  const bare = body.replace(/^<|>$/g, "").trim();
  if (/^[a-z_]+$/.test(bare) && names.includes(bare) && noArgs(bare)) return { name: bare, arguments: {} };
  // One line, a tool with one required argument, then its value: open_app Kiro, click_named "Sign in", open_url(x).
  const line = bare.match(/^([A-Za-z_]+)\s*[(:]?\s*["“'`]?([^"”'`\n]{1,160}?)["”'`]?\s*\)?\s*\.?$/);
  if (line && !bare.includes("\n")) {
    const name = line[1].toLowerCase(), param = names.includes(name) ? oneArg(name) : undefined;
    if (param && said(name, line[2].trim())) return { name, arguments: { [param]: line[2].trim() } };
  }
  if (!body.startsWith("{") || !body.endsWith("}")) return null;
  let obj: unknown;
  try { obj = JSON.parse(body); } catch { return null; }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const o = obj as { name?: unknown; arguments?: unknown; parameters?: unknown };
  const args = o.arguments ?? o.parameters ?? {};
  if (typeof o.name !== "string" || !names.includes(o.name) || !args || typeof args !== "object" || Array.isArray(args)) return null;
  return { name: o.name, arguments: args as Record<string, unknown> };
}
// About 1,600 tokens per screenshot (a large window image), 3.5 characters per token for text.
const approxTokens = (m: ChatMessage[]) => Math.ceil(m.reduce((n, x) => n + (typeof x.content === "string" ? x.content.length
  : x.content.reduce((k, p) => k + (p.type === "text" ? p.text.length : 1600 * 3.5), 0)), 0) / 3.5);
// Tool output for the model: text as-is, images described (they follow in a user message for models that can see).
function toolText(r: ToolResult): string {
  const parts = r.content.map((p) => (p.type === "text" ? p.text : "[screenshot attached below]"));
  return (parts.join("\n") || "ok").slice(0, 8000);
}
