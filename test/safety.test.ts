import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { checkedCall } from "../src/safety.ts";
import { Agent } from "../src/agent.ts";
import { fastPlan } from "../src/fastpath.ts";
import { summarizeSteps } from "../src/trace.ts";
import type { Native, NativeReply } from "../src/native.ts";
import type { Focus } from "../src/focus.ts";

test("native policy and single-use approvals", { skip: process.platform !== "darwin" }, () => {
  const input = ["native/ActionPolicy.swift", "test/action-policy.swift"].map(p => readFileSync(p, "utf8")).join("\n");
  assert.match(execFileSync("swift", ["-"], { input, encoding: "utf8" }), /approval lifecycle checks/);
});

test("emergency stop shortcut parsing and stop ordering", { skip: process.platform !== "darwin" }, () => {
  const input = ["native/StopKey.swift", "test/stop-key.swift"].map(p => readFileSync(p, "utf8")).join("\n");
  assert.match(execFileSync("swift", ["-"], { input, encoding: "utf8" }), /stop key checks passed/);
});

const yes = { id: 1, ok: true, ms: 3 } as const;
const ask = { id: 1, ok: false, ms: 2, safety: "confirm", question: "Send?", challenge: "once" } as const;
const stop = { id: 1, ok: false, ms: 2, safety: "blocked", error: "Target changed" } as const;

test("fast keys and presses reuse only their own native challenge", async () => {
  for (const command of ["press enter", "click the send button", "quit calculator"]) {
    const { cmd, args = {} } = fastPlan(command)!.steps[0];
    const calls: unknown[] = [];
    const r = await checkedCall(async (name, params) => {
      calls.push([name, params]);
      return calls.length === 1 ? ask : yes;
    }, cmd, args, async () => "Yes.");
    assert.equal(r.safety, "approved");
    assert.deepEqual(calls, [[cmd, args], [cmd, { ...args, approval: "once" }]]);
  }
});

test("no, ambiguous replies, timeout and missing MCP confirmation cancel without retry", async () => {
  for (const answer of ["no", "yes but wait", "no answer within 60 s", "", undefined]) {
    const calls: string[] = [];
    const reply = await checkedCall(async cmd => {
      calls.push(cmd);
      return cmd === "cancel_approval" ? yes : ask;
    }, "key", { combo: "return" }, answer === undefined ? undefined : async () => answer);
    assert.equal(reply.safety, "blocked");
    assert.deepEqual(calls, ["key", "cancel_approval"]);
    assert.ok(!("challenge" in reply));
  }
});

test("safe actions and hard stops never prompt or retry", async () => {
  for (const response of [yes, stop]) {
    let calls = 0;
    const reply = await checkedCall(async () => { calls++; return response; }, "key", {}, async () => assert.fail());
    assert.equal(reply, response);
    assert.equal(calls, 1);
  }
});

function fakeAgent(responses: NativeReply[]) {
  const calls: string[] = [];
  const native = {
    hud() {},
    call(cmd: string, args: Record<string, unknown>) {
      return checkedCall(async name => {
        calls.push(name);
        const response = responses.shift();
        assert.ok(response, "unexpected dispatch");
        return response;
      }, cmd, args, async () => "yes");
    },
  };
  const agent = new Agent(native as unknown as Native, {} as Focus);
  agent.busy = true;
  agent.model = "claude-haiku-5-5";
  const tool = (name: string) => agent.tools().find(t => t.name === name)!.handler as (args: unknown) => Promise<unknown>;
  return { calls, agent, tool };
}

test("a changed target after confirmation ends the batch and prevents another attempt", async () => {
  const { calls, agent, tool } = fakeAgent([ask, stop, yes]);
  const args = { steps: [{ action: "press", ref: "a1" }, { action: "press", ref: "a2" }], done: true };
  await tool("do")(args);
  await tool("do")(args);
  assert.equal(agent.stats.blocked, stop.error);
  assert.deepEqual(calls, ["press", "press", "cancel_approval"]);
  assert.equal(agent.stats.trace.steps[0].route, "haiku");
  assert.equal(agent.stats.actionsDoneAt, undefined);
});

test("click and type happen once when the following Enter is blocked", async () => {
  const { calls, agent, tool } = fakeAgent([{ ...yes, pid: 123 }, stop]);
  agent.shots.set("browser", { x: 0, y: 0, w: 400, h: 400, wx: 0, wy: 0, scale: 1 });
  await tool("click")({ app: "Browser", x: 1, y: 2, type: "draft", enter: true });
  assert.deepEqual(calls, ["mouse", "key"]);
  assert.deepEqual(agent.stats.trace.steps.map(s => s.action), ["click", "key"]);
  assert.equal(agent.stats.blocked, stop.error);
});

test("first execution failure survives fallback and out-of-order completion", () => {
  const step = { action: "press", target: "", ms: 10, ok: false };
  const trace = summarizeSteps([
    { ...step, at: 12, route: "sonnet", ok: true },
    { ...step, at: 9, route: "haiku" },
    { ...step, at: 4 },
  ], "deterministic");
  assert.deepEqual(trace.steps.map(s => s.route), ["deterministic", "haiku", "sonnet"]);
  assert.equal(trace.firstFailure?.route, "deterministic");
  assert.equal(summarizeSteps([{ ...step, at: 0, safety: "blocked" }], "haiku").firstFailure, undefined);
});

test("all 12 saved parity commands retain their original fast/model routing", () => {
  // Keep expected routes independent of the file overwritten by bench:parity.
  const fast = [
    "go to the wikipedia tab", "open the Rudyard Kipling link on this page", "scroll down",
    "in chrome go to example.com", "search the web for posts about OpenAI Skydive", "switch to chrome",
    "go back to the wikipedia tab", "command f for jungle on the page", "zoom out",
  ];
  const model = [
    "find the parts of this page about the 1967 Disney film and highlight them",
    "go to the github tab and tell me what the newest issue is about",
    "open a canvas and draw how a web request travels from a browser to a database",
  ];
  for (const command of fast) assert.ok(fastPlan(command), command);
  for (const command of model) assert.equal(fastPlan(command), null, command);
});

// v0.2 ran each streamed step as soon as its JSON object closed. v0.3 only previews them: nothing changes on the
// Mac until the complete tool call has arrived and every step in it has validated.
test("streamed steps are previewed, never dispatched, before the complete call arrives", async () => {
  const { calls, agent, tool } = fakeAgent([stop]);
  const steps = [{ action: "press", ref: "a1" }, { action: "press", ref: "a2" }];
  agent.preview = { buf: "", shown: 0 };
  agent["previewSteps"](JSON.stringify({ steps, done: true }));
  assert.deepEqual(calls, [], "a fully streamed call still waits for the tool call itself");
  await tool("do")({ steps, done: true });
  assert.deepEqual(calls, ["press"], "the first press is refused natively and the second never runs");
  assert.equal(agent.stats.trace.steps[0].safety, "blocked");
});
test("the Sonnet route rejects a scripted send before dispatch", async () => {
  const { calls, agent, tool } = fakeAgent([]);
  agent.model = "claude-sonnet-5-5";
  await tool("do")({ steps: [{ action: "applescript", source: 'tell application "Mail" to send draft' }], done: true });
  assert.deepEqual(calls, []);
  assert.equal(agent.stats.trace.steps[0].route, "sonnet");
  assert.equal(agent.stats.trace.steps[0].safety, "blocked");
});

test("after stop, the Claude engine dispatches nothing: not the next step, not a streamed one", async () => {
  const { calls, agent, tool } = fakeAgent([yes, yes, yes]);
  agent.preview = { buf: "", shown: 0 };
  await agent.interrupt();
  agent["previewSteps"](JSON.stringify({ steps: [{ action: "open_app", name: "Mail" }], done: true }));
  const out = await tool("do")({ steps: [{ action: "open_app", name: "Mail" }, { action: "key", combo: "cmd+n" }], done: true }) as { content: { text: string }[] };
  assert.deepEqual(calls, []);
  assert.match(out.content[0].text, /Stopped by the user/);
  assert.equal(agent.stats.actionsDoneAt, undefined);
});
test("truncated, interrupted or repeated streams run nothing; a bad later step stops the whole batch", async () => {
  const { calls, agent, tool } = fakeAgent([yes, yes, yes]);
  const full = JSON.stringify({ steps: [{ action: "open_url", url: "https://example.com" }, { action: "key", combo: "cmd+t" }], done: true });
  agent.preview = { buf: "", shown: 0 };
  agent["previewSteps"](full.slice(0, 40)); // truncated mid-step
  agent["previewSteps"](full.slice(40, 60));
  agent["previewSteps"](full.slice(40, 60)); // a repeated delta: the buffer is now malformed
  assert.deepEqual(calls, [], "nothing runs from a stream, whole, broken or repeated");
  const missing = await tool("do")({ steps: [{ action: "open_url", url: "https://example.com" }, { action: "press" }], done: true }) as { content: { text: string }[] };
  assert.match(missing.content[0].text, /Step 2: press needs ref\. Nothing was run/);
  const refused = await tool("do")({ steps: [{ action: "open_url", url: "https://example.com" }, { action: "type", app: "Terminal", text: "ls" }], done: true }) as { content: { text: string }[] };
  assert.match(refused.content[0].text, /Step 2: Blink never types/);
  assert.deepEqual(calls, [], "the valid first steps never ran");
  const next = fakeAgent([yes, yes]); // a new turn: after a block, the rest of a turn is refused by design
  await next.tool("do")({ steps: [{ action: "open_url", url: "https://example.com" }, { action: "key", combo: "cmd+t", app: "Safari" }], done: true });
  assert.deepEqual(next.calls, ["open_url", "key"], "a complete valid batch runs once, in order");
});
test("the Claude engine has the same terminal and URL gates as every other provider", async () => {
  for (const step of [{ action: "type", app: "Terminal", text: "ls" }, { action: "open_url", url: "shortcuts://run-shortcut?name=x" }]) {
    const { calls, agent, tool } = fakeAgent([]);
    await tool("do")({ steps: [step], done: true });
    assert.deepEqual(calls, []);
    assert.ok(agent.stats.blocked);
  }
});
