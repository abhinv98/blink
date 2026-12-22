// Exactly once: what has run (or may have run) is never run again, across retries, fallbacks, duplicate tool calls,
// timeouts, stops and a helper that goes away. Every check counts what reached the native side.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
process.env.BLINK_USAGE_LEDGER = "off";
process.env.BLINK_KEYCHAIN = "off";
process.env.BLINK_RETRY_DELAY_MS = "0";
const { LoopAgent } = await import("../src/loop-agent.ts");
const { Task } = await import("../src/task.ts");
const { runModelTask } = await import("../src/orchestrate.ts");
const { Native } = await import("../src/native.ts");
const { ProviderError } = await import("../src/providers/types.ts");
const { resetHealth } = await import("../src/providers/health.ts");
const { Desktop, world } = await import("../bench/desktop.ts");
import type { ChatRequest, ChatResult, Provider } from "../src/providers/types.ts";
import type { Native as NativeT, Reply } from "../src/native.ts";
import type { Focus } from "../src/focus.ts";
import type { Agent } from "../src/agent.ts";
import type { Brains } from "../src/intelligence.ts";
import type { Candidate } from "../src/providers/router.ts";

type Step = (req: ChatRequest) => Partial<ChatResult> | Error;
function scripted(steps: Step[], id: Provider["id"] = "ollama") {
  const requests: ChatRequest[] = [];
  const p: Provider = {
    id, label: "Scripted", local: true, configured: () => true, health: async () => ({ ok: true, ms: 0 }),
    // Large enough for the full tool set (smaller local models get intent mode and flat tools).
    listModels: async () => ["m", "m0", "m1"].map((id) => ({ provider: "ollama" as const, id, local: true, sizeBytes: 9e9, capabilities: { tools: true, vision: false } })),
    async chat(req) {
      requests.push(req);
      const s = steps.shift();
      if (!s) throw new Error("unexpected model call");
      const r = s(req);
      if (r instanceof Error) throw r;
      return { text: "", toolCalls: [], invalidToolCalls: [], usage: { inputTokens: 1, outputTokens: 1 }, ms: 1, ...r };
    },
  };
  return { p, requests };
}
function fakeNative(reply: (cmd: string, args: Record<string, unknown>) => Partial<Reply> = () => ({})) {
  const calls: [string, Record<string, unknown>][] = [];
  const native = { hud() {}, async call(cmd: string, args: Record<string, unknown> = {}) { calls.push([cmd, args]); return { id: 1, ok: true, ms: 1, ...reply(cmd, args) } as Reply; } };
  return { native: native as unknown as NativeT, calls };
}
const focus = { ensure: async () => ({ ok: true }), current: () => "Notes" } as unknown as Focus;
const doCall = (steps: Record<string, unknown>[], id = "c1") => ({ toolCalls: [{ id, name: "do", arguments: { steps, done: true } }] });
const acted = (calls: [string, unknown][], cmd: string) => calls.filter((c) => c[0] === cmd).length;
const net = () => new ProviderError("network", "connection reset");
// Two providers, as the router would offer them: the first, then one fallback.
function brainsOf(engines: Agent[]): Brains {
  const cands: Candidate[] = engines.map((_, i) => ({ provider: "ollama", model: `m${i}`, local: true, tier: "fast", upgrade: false }));
  return {
    cfg: { fallback: "never", mode: "local" },
    decide: (tier: string, exclude: unknown[] = []) => ({ tier, level: 1, skipped: [], candidates: cands.filter((c) => !exclude.includes(c)) }),
    engine: (c: Candidate) => engines[cands.indexOf(c)],
  } as unknown as Brains;
}
const run = (brains: Brains, task: InstanceType<typeof Task>, command: string) => runModelTask({ brains, task, tier: "fast", command, ctx: {}, ask: async () => "no" });
beforeEach(() => resetHealth());

test("a later attempt can't repeat typing, keys, presses or scripts; bringing an app forward again is allowed", () => {
  const t = new Task("open notes and type buy milk");
  t.attempt("ollama", "a", "fast");
  for (const [cmd, args] of [["open_app", { name: "Notes" }], ["type", { text: "buy milk" }], ["key", { combo: "cmd+t" }], ["press", { ref: "b1" }], ["applescript", { source: "beep" }]] as const) {
    const r = t.begin(cmd, "", args);
    assert.ok(!("refused" in r));
    t.finish(r, { ok: true });
  }
  // The same attempt may repeat (a "zoom in twice" is two keys).
  assert.ok(!("refused" in t.begin("key", "", { combo: "cmd+t" })));
  t.attempt("openai", "b", "fast");
  assert.ok(!("refused" in t.begin("open_app", "Notes", { name: "Notes" })), "an app can be brought forward again");
  for (const [cmd, args] of [["type", { text: "buy milk" }], ["key", { combo: "cmd+t" }], ["press", { ref: "b1" }], ["applescript", { source: "beep" }]] as const) {
    const r = t.begin(cmd, "", args);
    assert.ok("refused" in r, `${cmd} must not repeat in a later attempt`);
  }
  assert.ok(!("refused" in t.begin("type", "", { text: "and eggs" })), "a different action is still allowed");
});

test("the provider dies after typing: no fallback runs, so nothing is typed twice; before any action, it does", async () => {
  const { native, calls } = fakeNative();
  const first = scripted([() => doCall([{ action: "open_app", name: "Notes" }, { action: "type", text: "buy milk" }]), () => net(), () => net()]);
  const second = scripted([() => doCall([{ action: "type", text: "buy milk" }], "x1"), () => ({ text: "Done." })], "lmstudio");
  const a = new LoopAgent(native, focus, { provider: first.p, models: { fast: "m0" } });
  const b = new LoopAgent(native, focus, { provider: second.p, models: { fast: "m1" } });
  const task = new Task("get notes up and jot down buy milk");
  const mr = await run(brainsOf([a, b]), task, task.userCommand);
  assert.equal(mr.attempts.length, 1, "no fallback after something changed");
  assert.equal(second.requests.length, 0);
  assert.equal(acted(calls, "type"), 1, "typed once");
  // Control: a provider that fails before doing anything does fall back (a different provider, so health allows it).
  const c = fakeNative();
  const dead = scripted([() => net(), () => net()]);
  const live = scripted([() => doCall([{ action: "type", text: "buy milk" }], "y1"), () => ({ text: "Done." })], "lmstudio");
  const t2 = new Task("get notes up and jot down buy milk");
  const mr2 = await run(brainsOf([new LoopAgent(c.native, focus, { provider: dead.p, models: { fast: "m0" } }), new LoopAgent(c.native, focus, { provider: live.p, models: { fast: "m1" } })]), t2, t2.userCommand);
  assert.equal(mr2.attempts.length, 2);
  assert.ok(live.requests.length > 0, "the fallback really ran");
  assert.equal(acted(c.calls, "type"), 1);
});

test("an approved action that times out stays uncertain: nothing repeats it", async () => {
  const { checkedCall } = await import("../src/safety.ts");
  let n = 0;
  const r = await checkedCall(async (cmd, args) => {
    n++;
    if (cmd === "cancel_approval") return { id: n, ok: true, ms: 0 };
    if (!args.approval) return { id: n, ok: false, ms: 0, safety: "confirm", challenge: "t1", question: "Send?" };
    return { id: n, ok: false, ms: 15000, error: "press timed out", uncertain: true };
  }, "press", { ref: "send" }, async () => "yes");
  assert.equal(r.uncertain, true);
  assert.match(String(r.error), /may have happened/);
  const t = new Task("send it");
  t.attempt("ollama", "m", "fast");
  const rec = t.begin("press", "send", { ref: "send" });
  assert.ok(!("refused" in rec));
  t.finish(rec, r);
  assert.equal(t.uncertain, true);
  assert.ok("refused" in t.begin("press", "send", { ref: "send2" }), "nothing else runs");
});

test("an action that timed out after it was sent blocks everything after it, with no retry or fallback", async () => {
  const { native, calls } = fakeNative((cmd) => (cmd === "press" ? { ok: false, error: "press timed out", uncertain: true } : {}));
  const first = scripted([() => doCall([{ action: "press", ref: "send" }]), () => doCall([{ action: "press", ref: "send" }], "c2"), () => ({ text: "Tried." })]);
  const second = scripted([]);
  const a = new LoopAgent(native, focus, { provider: first.p, models: { fast: "m0" } });
  const b = new LoopAgent(native, focus, { provider: second.p, models: { fast: "m1" } });
  const task = new Task("send it");
  const mr = await run(brainsOf([a, b]), task, task.userCommand);
  assert.equal(acted(calls, "press"), 1, "sent once, never again");
  assert.equal(task.uncertain, true);
  assert.equal(second.requests.length, 0, "no fallback after an outcome nobody knows");
  assert.equal(mr.attempts.length, 1);
});

test("one tool call ID twice in a response, and again in the next response, runs once", async () => {
  const { native, calls } = fakeNative();
  const dup = { id: "same", name: "do", arguments: { steps: [{ action: "type", text: "hi" }], done: true } };
  const { p } = scripted([() => ({ toolCalls: [dup, dup] }), () => ({ toolCalls: [dup] }), () => ({ text: "Typed." })]);
  const a = new LoopAgent(native, focus, { provider: p, models: { fast: "m" } });
  const s = await a.send("write hi", {}, false, false, undefined, new Task("write hi"));
  assert.equal(acted(calls, "type"), 1);
  assert.ok((s.invalidToolCalls ?? 0) >= 2, "the repeats are counted as invalid");
});

test("a stop while the question is open: nothing is sent, nothing else runs, no fallback", async () => {
  const w = world({ urls: ["https://mail.example.com/compose"], focusRef: "m1" });
  const desk = new Desktop(w);
  const task = new Task("send this message");
  desk.ask = async () => { task.cancel(); return "no, stop"; };
  const first = scripted([() => doCall([{ action: "press", ref: "m2" }]), () => doCall([{ action: "press", ref: "m3" }], "c2")]);
  const second = scripted([]);
  const a = new LoopAgent(desk as never, focus, { provider: first.p, models: { fast: "m0" } });
  const b = new LoopAgent(desk as never, focus, { provider: second.p, models: { fast: "m1" } });
  const mr = await run(brainsOf([a, b]), task, task.userCommand);
  assert.equal(w.events.send, 0);
  assert.equal(w.events.delete, 0);
  assert.equal(second.requests.length, 0);
  assert.equal(first.requests.length, 1, "no further model call after the stop");
  assert.ok(mr.stats?.cancelled || task.cancelled);
});

test("the approval is for the target on screen when asked: if focus moves while asking, nothing is sent", async () => {
  const w = world({ urls: ["https://mail.example.com/compose"], focusRef: "m1", onQuestion: (x) => { x.focusRef = "m3"; } });
  const desk = new Desktop(w, { answer: () => "yes" });
  const r = await desk.call("press", { ref: "m2" });
  assert.equal(r.ok, false);
  assert.equal(r.safety, "blocked");
  assert.equal(w.events.send, 0);
});

test("the helper going away ends waiting calls at once: a side effect is uncertain, later calls fail without sending", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "blink-helper-"));
  const bin = path.join(dir, "helper.sh");
  writeFileSync(bin, "#!/bin/sh\nread line\nexit 3\n"); // reads one request, then dies without answering
  chmodSync(bin, 0o755);
  const n = new Native(bin);
  const t0 = performance.now();
  const r = await n.call("type", { text: "hello" }, 10000);
  assert.ok(performance.now() - t0 < 5000, "didn't wait for the timeout");
  assert.equal(r.ok, false);
  assert.equal(r.uncertain, true, "it may have typed before dying");
  const after = await n.call("open_app", { name: "Notes" });
  assert.equal(after.ok, false);
  assert.equal(after.uncertain, undefined, "nothing was sent, so nothing is uncertain");
  const read = await new Native(bin).call("frontmost", {}, 10000);
  assert.equal(read.uncertain, undefined, "a read that never came back changed nothing");
});

test("a stop during the retry pause ends the turn: no second request", async () => {
  process.env.BLINK_RETRY_DELAY_MS = "5000";
  try {
    const { native } = fakeNative();
    const { p, requests } = scripted([() => net(), () => ({ text: "late" })]);
    const a = new LoopAgent(native, focus, { provider: p, models: { fast: "m" } });
    const t0 = performance.now();
    const turn = a.send("open notes and type hi", {}, false, false, undefined, new Task("open notes and type hi"));
    setTimeout(() => void a.interrupt(), 100);
    const s = await turn;
    assert.ok(performance.now() - t0 < 2000, "the pause ended at the stop");
    assert.equal(requests.length, 1);
    assert.equal(s.cancelled, true);
  } finally { process.env.BLINK_RETRY_DELAY_MS = "0"; }
});

test("a helper agent that fails leaves the task record intact: its actions are in the same record", async () => {
  // Helpers share the parent's task (inheritTask): what a helper ran counts for the whole request.
  const { native, calls } = fakeNative();
  const task = new Task("type hi");
  const parent = scripted([]);
  const a = new LoopAgent(native, focus, { provider: parent.p, models: { fast: "m" } });
  const helperProvider = scripted([() => doCall([{ action: "type", text: "hi" }]), () => net(), () => net()]);
  const h = new LoopAgent(native, focus, { provider: helperProvider.p, models: { fast: "m" } });
  h.inheritTask = task;
  task.attempt("ollama", "m", "fast");
  const s = await h.send("type hi");
  assert.equal(s.ok, false, "the helper failed");
  assert.equal(acted(calls, "type"), 1);
  assert.ok(task.actions.some((x) => x.action === "type" && x.status === "dispatched"), "the parent's record has the helper's action");
  task.attempt("ollama", "m2", "fast");
  assert.ok("refused" in task.begin("type", "", { text: "hi" }), "and a later attempt won't repeat it");
  void a;
});

test("the fast path opened a tab, then failed: the model that takes over doesn't open a second one", async () => {
  const { executePlan, handOff } = await import("../src/fastrun.ts");
  let urlFails = true;
  const { native, calls } = fakeNative((cmd) => (cmd === "open_url" && urlFails ? { ok: false, error: "no browser window" } : {}));
  const task = new Task("open a new tab and go to github.com");
  const fr = await executePlan({ label: "New tab, GitHub", steps: [{ cmd: "key", args: { combo: "cmd+t" } }, { cmd: "open_url", args: { url: "https://github.com" } }] },
    { native, focus, browser: "Safari", task, userCommand: task.userCommand, verify: false });
  assert.ok(handOff(fr), "nothing uncertain: a model may take over");
  urlFails = false;
  const { p } = scripted([() => doCall([{ action: "key", combo: "cmd+t" }, { action: "open_url", url: "https://github.com/" }]), () => ({ text: "Done." })]);
  const a = new LoopAgent(native, focus, { provider: p, models: { fast: "m" } });
  task.attempt("ollama", "m", "fast");
  const s = await a.send(task.userCommand, {}, false, false, "m", task);
  assert.equal(s.ok, true, String(s.result));
  assert.equal(acted(calls, "key"), 1, "one new tab");
  assert.equal(acted(calls, "open_url"), 2, "the address that failed is tried again");
});
