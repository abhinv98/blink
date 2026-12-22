// Every mode × fallback setting × way a local model can fall short, run through the real router, Brains, LoopAgent and
// HTTP adapters against two local servers: one playing Ollama, one playing a paid cloud provider. The test counts the
// requests that actually reach the "cloud" server, instead of trusting routing decisions.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mockServer, json, ndjson, sse, openaiTurn } from "./helpers/mock-server.ts";

process.env.BLINK_USAGE_LEDGER = "off";
process.env.BLINK_KEYCHAIN = "off";
process.env.BLINK_INTENT = "0";
process.env.BLINK_OLLAMA_PRELOAD = "0";
process.env.BLINK_RETRY_DELAY_MS = "0";

type Local = "gives-up" | "fails" | "down" | "answers";
let localMode: Local = "answers";
const ollama = await mockServer({
  "GET /api/version": (_q, res) => { if (localMode === "down") { res.socket?.destroy(); return; } json({ version: "0.40.23" })(_q, res); },
  "GET /api/tags": json({ models: [{ name: "qwen3:1.7b", model: "qwen3:1.7b", size: 1.4e9 }] }),
  "GET /api/ps": json({ models: [] }),
  "POST /api/show": json({ capabilities: ["completion", "tools"], model_info: {} }),
  "POST /api/chat": (req, res) => {
    if (localMode === "down") { res.socket?.destroy(); return; }
    if (localMode === "fails") { res.writeHead(500); res.end(JSON.stringify({ error: "model runner crashed" })); return; }
    const text = localMode === "gives-up" ? "I couldn't find it." : "Here you go.";
    ndjson([{ message: { role: "assistant", content: text }, done: false }, { message: { role: "assistant", content: "" }, done: true, prompt_eval_count: 10, eval_count: 3 }])(req, res);
  },
});
const cloud = await mockServer({
  "GET /models": json({ data: [{ id: "gpt-6-luna" }, { id: "gpt-6.1-terra" }] }),
  "POST /chat/completions": sse(openaiTurn({ text: "Done from the cloud.", usage: { prompt_tokens: 10, completion_tokens: 3 } })),
});
process.env.BLINK_OLLAMA_URL = ollama.url;
process.env.BLINK_OPENAI_URL = cloud.url;
process.env.OPENAI_API_KEY = "sk-test-not-a-real-key-000";

const { Brains } = await import("../src/intelligence.ts");
const { runModelTask } = await import("../src/orchestrate.ts");
const { Task } = await import("../src/task.ts");
const { resetHealth } = await import("../src/providers/health.ts");
const { resetProviders } = await import("../src/providers/index.ts");
import type { RouterConfig, Target, Mode, Fallback, Tier } from "../src/providers/router.ts";

after(async () => { await ollama.close(); await cloud.close(); });

const L = (model: string): Target => ({ provider: "ollama", model, local: true });
const C = (model: string): Target => ({ provider: "openai", model, local: false });
const native = { hud() {}, async call(cmd: string) { return { id: 1, ok: true, ms: 1, ...(cmd === "frontmost" ? { name: "Safari" } : {}) }; } } as never;
const focus = { ensure: async () => ({ ok: true }), current: () => "Safari" } as never;

function cfg(mode: Mode, fallback: Fallback): RouterConfig {
  return {
    mode, fallback, cloudScreenshots: false,
    local: { fast: L("qwen3:1.7b"), smart: L("qwen3:1.7b") },
    cloud: mode === "local" ? {} : { fast: C("gpt-6-luna"), smart: C("gpt-6.1-terra"), vision: C("gpt-6.1-terra") },
    custom: { fast: [L("qwen3:1.7b"), C("gpt-6-luna")], smart: [L("qwen3:1.7b"), C("gpt-6.1-terra")] },
  };
}

async function run(mode: Mode, fallback: Fallback, local: Local, tier: Tier, answer: string) {
  localMode = local;
  resetHealth();
  resetProviders();
  const asked: string[] = [];
  const brains = new Brains({ cfg: cfg(mode, fallback), source: "configured" }, native, focus, { ask: async () => "", onText() {}, onActionsDone() {} });
  const before = cloud.seen.filter((x) => x.url === "/chat/completions").length;
  const task = new Task("what is on this page");
  const r = await runModelTask({ brains, task, tier, command: "what is on this page", ctx: {}, ask: async (q) => { asked.push(q); return answer; } });
  const cloudRequests = cloud.seen.filter((x) => x.url === "/chat/completions").length - before;
  return { cloudRequests, asked: asked.length, attempts: r.attempts.map((a) => a.provider), declined: task.declined, refused: r.refused };
}

// What may reach the paid provider. "started local": the task's first model was the local one.
function expectCloud(mode: Mode, fallback: Fallback, local: Local, tier: Tier, answer: string): boolean {
  if (mode === "local") return false;
  const cloudFirst = mode === "performance" || (mode === "balanced" && tier !== "fast");
  if (cloudFirst) return true; // paid from the start: not a fallback
  const needsFallback = local !== "answers";
  if (!needsFallback) return false;
  if (fallback === "never") return false;
  if (fallback === "auto") return true;
  return answer === "yes";
}

const modes: Mode[] = ["local", "economy", "balanced", "performance", "custom"];
const fallbacks: [Fallback, string][] = [["never", "yes"], ["ask", "yes"], ["ask", "no"], ["ask", "no answer within 60 s: do not proceed"], ["auto", "yes"]];
const locals: Local[] = ["answers", "gives-up", "fails", "down"];
const tiers: Tier[] = ["fast", "smart", "vision"];

test("fallback matrix: cloud requests happen only when the mode and the user allow them", async () => {
  let cases = 0;
  const wrong: string[] = [];
  for (const mode of modes) for (const [fallback, answer] of fallbacks) for (const local of locals) for (const tier of tiers) {
    const r = await run(mode, fallback, local, tier, answer);
    const want = expectCloud(mode, fallback, local, tier, answer);
    const label = `${mode}/${fallback}(${answer.slice(0, 3)})/${local}/${tier}`;
    if ((r.cloudRequests > 0) !== want) wrong.push(`${label}: ${r.cloudRequests} cloud requests, expected ${want ? "some" : "none"} (attempts ${r.attempts.join(">") || "none"}, asked ${r.asked})`);
    if (r.cloudRequests > 0 && fallback === "ask" && answer !== "yes" && !(mode === "performance" || (mode === "balanced" && tier !== "fast"))) wrong.push(`${label}: sent after a no`);
    if (fallback === "never" && r.asked) wrong.push(`${label}: asked although fallback is never`);
    if (r.cloudRequests > 2) wrong.push(`${label}: ${r.cloudRequests} cloud requests for one command`);
    cases++;
  }
  assert.equal(cases, modes.length * fallbacks.length * locals.length * tiers.length);
  assert.deepEqual(wrong, []);
});

test("an escalation after a local give-up remembers the task started locally (the reviewed bug)", async () => {
  // Balanced puts the cloud reasoning model first for smart tasks. A fast task that started locally and gave up
  // asks for a smart decision; that decision must still treat the cloud model as an upgrade.
  const never = await run("balanced", "never", "gives-up", "fast", "yes");
  assert.equal(never.cloudRequests, 0);
  const declined = await run("balanced", "ask", "gives-up", "fast", "no");
  assert.equal(declined.cloudRequests, 0);
  assert.equal(declined.asked, 1);
  assert.equal(declined.declined, true);
  const approved = await run("balanced", "ask", "gives-up", "fast", "yes");
  assert.equal(approved.cloudRequests, 1);
  assert.deepEqual(approved.attempts, ["ollama", "openai"]);
});

test("a stopped task sends nothing more, even while an approval is pending", async () => {
  localMode = "gives-up";
  resetHealth(); resetProviders();
  const brains = new Brains({ cfg: cfg("economy", "ask"), source: "configured" }, native, focus, { ask: async () => "", onText() {}, onActionsDone() {} });
  const before = cloud.seen.filter((x) => x.url === "/chat/completions").length;
  const task = new Task("what is on this page");
  const r = await runModelTask({ brains, task, tier: "fast", command: "what is on this page", ctx: {}, ask: async () => { task.cancel(); return "yes"; } });
  assert.equal(cloud.seen.filter((x) => x.url === "/chat/completions").length - before, 0);
  assert.equal(r.attempts.length, 1);
});

test("the Local Only guard refuses any request that isn't to this Mac", async () => {
  const { installLocalOnlyGuard, removeLocalOnlyGuard, blockedAttempts } = await import("../src/netguard.ts");
  installLocalOnlyGuard();
  try {
    await assert.rejects(fetch("https://api.openai.com/v1/models"), /Local Only/);
    await assert.rejects(fetch("http://192.168.1.20:11434/api/tags"), /Local Only/, "a LAN server is not this Mac");
    const ok = await fetch(`${ollama.url}/api/version`);
    assert.equal(ok.status, 200);
    assert.ok(blockedAttempts.includes("api.openai.com"));
  } finally { removeLocalOnlyGuard(); }
});
