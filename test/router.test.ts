import { test } from "node:test";
import assert from "node:assert/strict";
process.env.BLINK_KEYCHAIN = "off";
process.env.BLINK_USAGE_LEDGER = "off";
const { route } = await import("../src/providers/router.ts");
const { tierFor, loadIntelligence, pickLocal } = await import("../src/intelligence.ts");
const { canSpend, costOf, priceFor, spent } = await import("../src/providers/usage.ts");
const { available, recordFailure, recordSuccess, resetHealth, setClock } = await import("../src/providers/health.ts");
const { ProviderError } = await import("../src/providers/types.ts");
import type { RouterConfig, RouteEnv, Target } from "../src/providers/router.ts";

const ok = () => ({ ok: true });
const env = (over: Partial<RouteEnv> = {}): RouteEnv => ({ available: ok, budget: ok, memory: ok, ...over });
const T = (provider: Target["provider"], model: string): Target => ({ provider, model, local: provider === "ollama" || provider === "lmstudio" });
const base: RouterConfig = {
  mode: "local", fallback: "ask", cloudScreenshots: false, custom: {},
  local: { fast: T("ollama", "qwen3:1.7b"), smart: T("ollama", "qwen3:4b") },
  cloud: { fast: T("openai", "gpt-6-luna"), smart: T("openai", "gpt-6.1-terra"), vision: T("openai", "gpt-6.1-terra") },
};
const ids = (d: ReturnType<typeof route>) => d.candidates.map((c) => `${c.provider}:${c.model}${c.upgrade ? "*" : ""}`);

test("Local Only never offers a cloud model, and says so when local can't do it", () => {
  assert.deepEqual(ids(route("fast", base, env())), ["ollama:qwen3:1.7b"]);
  assert.deepEqual(ids(route("smart", base, env())), ["ollama:qwen3:4b"]);
  const down = route("fast", base, env({ available: (t) => (t.local ? { ok: false, reason: "Ollama isn't running" } : { ok: true }) }));
  assert.deepEqual(down.candidates, []);
  assert.match(down.refused!, /Ollama isn't running/);
  const vision = route("vision", base, env());
  assert.deepEqual(vision.candidates, []);
  assert.match(vision.refused!, /see the screen/);
});

test("Economy and Balanced mark every move from local to paid as an upgrade that needs approval", () => {
  assert.deepEqual(ids(route("fast", { ...base, mode: "economy" }, env())), ["ollama:qwen3:1.7b", "openai:gpt-6-luna*"]);
  assert.deepEqual(ids(route("smart", { ...base, mode: "economy" }, env())), ["ollama:qwen3:4b", "openai:gpt-6-luna*"], "economy never picks the expensive model");
  const localDown = env({ available: (t) => (t.local ? { ok: false, reason: "down" } : { ok: true }) });
  assert.deepEqual(ids(route("fast", { ...base, mode: "economy" }, localDown)), ["openai:gpt-6-luna*"], "still an upgrade when local is skipped");
  assert.deepEqual(ids(route("fast", { ...base, mode: "economy", fallback: "never" }, env())), ["ollama:qwen3:1.7b"]);
  assert.deepEqual(ids(route("fast", { ...base, mode: "balanced" }, env())), ["ollama:qwen3:1.7b", "openai:gpt-6-luna*"]);
  assert.deepEqual(ids(route("smart", { ...base, mode: "balanced" }, env())), ["openai:gpt-6.1-terra", "ollama:qwen3:4b"], "cloud first is not an upgrade");
  assert.deepEqual(ids(route("fast", { ...base, mode: "balanced" }, env({ toolsVerified: () => false }))), ["openai:gpt-6-luna", "ollama:qwen3:1.7b"]);
  assert.deepEqual(ids(route("fast", { ...base, mode: "performance" }, env())), ["openai:gpt-6-luna", "ollama:qwen3:1.7b"]);
});

test("screenshots reach a cloud model only when the privacy setting allows it", () => {
  const c = { ...base, mode: "performance" as const, local: { ...base.local, vision: T("ollama", "qwen3-vl:2b") } };
  assert.deepEqual(ids(route("vision", c, env())), ["ollama:qwen3-vl:2b"]);
  assert.match(route("vision", c, env()).skipped[0].reason, /privacy/);
  assert.deepEqual(ids(route("vision", { ...c, cloudScreenshots: true }, env())), ["openai:gpt-6.1-terra", "ollama:qwen3-vl:2b"]);
});

test("budget, memory, exclusions and custom assignments", () => {
  const c = { ...base, mode: "performance" as const };
  const broke = route("fast", c, env({ budget: () => ({ ok: false, reason: "today's $1 limit is reached" }) }));
  assert.deepEqual(ids(broke), ["ollama:qwen3:1.7b"]);
  const tight = route("smart", { ...base }, env({ memory: () => ({ ok: false, reason: "only 6% memory available" }) }));
  assert.match(tight.refused!, /6% memory/);
  assert.deepEqual(ids(route("fast", { ...base, mode: "economy" }, env({ exclude: [T("ollama", "qwen3:1.7b")] }))), ["openai:gpt-6-luna*"]);
  const custom: RouterConfig = { ...base, mode: "custom", custom: { fast: [T("groq", "openai/gpt-oss-20b")], smart: [T("deepseek", "deepseek-v4-pro"), T("ollama", "qwen3:4b")] } };
  assert.deepEqual(ids(route("smart", custom, env())), ["deepseek:deepseek-v4-pro", "ollama:qwen3:4b", "groq:openai/gpt-oss-20b"]);
  assert.match(route("fast", { ...base, mode: "native" }, env()).refused!, /native commands only/);
});

test("tiers come from keyword rules, not a model", () => {
  assert.equal(tierFor("open the second link"), "fast");
  assert.equal(tierFor("summarize this page and draft a reply"), "smart");
  assert.equal(tierFor("play this game"), "vision");
  assert.equal(tierFor("solve the captcha"), "vision");
  assert.equal(tierFor("what's on my screen"), "vision");
  assert.equal(tierFor("make it bigger", { canvasOpen: true }), "smart");
  assert.equal(tierFor("show me my desktop and put a note on it about my folders", { desktop: true }), "fast");
});

test("a v0.2.0 Claude setup keeps Haiku, Sonnet and its screenshots; local is used when nothing is set", async () => {
  const saved = { ...process.env };
  try {
    for (const k of ["BLINK_INTELLIGENCE_MODE", "BLINK_MODEL", "BLINK_SMART_MODEL", "BLINK_CLOUD_SCREENSHOTS"]) delete process.env[k];
    process.env.ANTHROPIC_API_KEY = "sk-ant-test-legacy";
    const { keySource } = await import("../src/config.ts");
    // A v0.2.0 setup kept its key in the Keychain (or Blink's .env).
    keySource.anthropic = "keychain";
    const legacy = await loadIntelligence();
    assert.equal(legacy.source, "legacy-claude");
    assert.deepEqual([legacy.cfg.mode, legacy.cfg.cloud.fast?.model, legacy.cfg.cloud.smart?.model, legacy.cfg.cloudScreenshots, legacy.cfg.fallback], ["performance", "claude-haiku-5-5", "claude-sonnet-5-5", true, "never"]);
    // A key that is only in the shell (set for another tool) doesn't turn on paid Claude with screenshots.
    keySource.anthropic = "shell";
    process.env.BLINK_OLLAMA_URL = "http://127.0.0.1:9"; // nothing there
    const shellOnly = await loadIntelligence();
    assert.notEqual(shellOnly.source, "legacy-claude");
    assert.equal(shellOnly.cfg.cloudScreenshots, false);
    delete process.env.ANTHROPIC_API_KEY;
    keySource.anthropic = undefined;
    const none = await loadIntelligence();
    assert.equal(none.source, "none");
    assert.equal(none.cfg.mode, "native");
    process.env.BLINK_INTELLIGENCE_MODE = "economy";
    process.env.BLINK_LOCAL_FAST_MODEL = "qwen3:1.7b";
    process.env.BLINK_CLOUD_PROVIDER = "gemini";
    const econ = await loadIntelligence();
    assert.deepEqual([econ.cfg.mode, econ.cfg.local.fast?.model, econ.cfg.cloud.fast?.model, econ.cfg.cloudScreenshots, econ.cfg.fallback], ["economy", "qwen3:1.7b", "gemini-3.5-flash-lite", false, "ask"]);
    assert.equal((await loadIntelligence({ noAgent: true })).cfg.mode, "native");
  } finally { process.env = saved; }
});

test("pickLocal: smallest text model for quick commands, largest for reasoning, a vision model only if one is installed", () => {
  const m = (id: string, size: number, vision = false) => ({ provider: "ollama" as const, id, local: true, sizeBytes: size, capabilities: { tools: true, vision } });
  assert.deepEqual(pickLocal([m("qwen3:4b", 2.5e9), m("qwen3:1.7b", 1.4e9), m("qwen3-vl:2b", 1.9e9, true)]), { fast: "qwen3:1.7b", smart: "qwen3:4b", vision: "qwen3-vl:2b" });
  assert.deepEqual(pickLocal([m("qwen3:0.6b", 5e8)]), { fast: "qwen3:0.6b", smart: "qwen3:0.6b", vision: undefined });
});

test("costs: local is $0, reported beats estimated, unknown stays unknown", () => {
  assert.deepEqual(costOf("ollama", "qwen3:0.6b", { inputTokens: 5000, outputTokens: 50 }, true), { usd: 0, source: "local" });
  assert.deepEqual(costOf("openrouter", "x/y", { inputTokens: 10, outputTokens: 2, costUsd: 0.0123 }, false), { usd: 0.0123, source: "provider-reported" });
  const luna = costOf("openai", "gpt-6-luna", { inputTokens: 1_000_000, outputTokens: 100_000, cachedInputTokens: 500_000 }, false);
  assert.equal(luna.source, "list-price-estimate");
  assert.ok(Math.abs(luna.usd! - (0.5 * 0.10 + 0.5 * 0.01 + 0.1 * 0.50)) < 1e-9);
  assert.deepEqual(costOf("groq", "anything", { inputTokens: 10, outputTokens: 2 }, false), { usd: null, source: "unknown" });
  assert.equal(priceFor("gemini", "gemini-3.8-flash", new Date("2026-12-20T12:00:00Z"))!.inPerM, 0.75);
  assert.equal(priceFor("gemini", "gemini-3.8-flash", new Date("2027-01-02T12:00:00Z"))!.inPerM, 1.5);
  assert.equal(priceFor("deepseek", "deepseek-flash", new Date("2026-12-21T07:00:00Z"))!.inPerM, 0.30, "Monday 07:00 UTC is peak");
  assert.equal(priceFor("deepseek", "deepseek-flash", new Date("2026-12-20T07:00:00Z"))!.inPerM, 0.15, "Sunday is off-peak");
  process.env.BLINK_PRICES = JSON.stringify({ "groq:anything": { inPerM: 1, outPerM: 2 } });
  assert.equal(costOf("groq", "anything", { inputTokens: 1e6, outputTokens: 0 }, false).source, "user-price-estimate");
  delete process.env.BLINK_PRICES;
});

test("spending limits: per task, per day and month from the ledger, unknown prices refused when limits are set", () => {
  const lim = { taskUsd: 0.05, dayUsd: 1, monthUsd: 5, maxCalls: 12, maxSeconds: 180, allowUnknownPrice: false };
  const o = { provider: "openai" as const, model: "gpt-6-luna", local: false, lim };
  assert.equal(canSpend({ ...o, taskSoFar: 0.01, estimate: 0.001 }).ok, true);
  assert.match(canSpend({ ...o, taskSoFar: 0.049, estimate: 0.002 }).reason!, /task/);
  assert.match(canSpend({ ...o, provider: "groq", model: "unpriced", taskSoFar: 0, estimate: null }).reason!, /unknown/);
  assert.equal(canSpend({ ...o, provider: "groq", model: "unpriced", taskSoFar: 0, estimate: null, lim: { ...lim, allowUnknownPrice: true } }).ok, true);
  assert.equal(canSpend({ ...o, local: true, taskSoFar: 99, estimate: null }).ok, true, "local models are never limited by money");
  const ledger = [
    { ts: "2026-12-18T08:00:00Z", provider: "openai" as const, model: "m", local: false, calls: 1, usd: 0.5, costSource: "list-price-estimate" as const, ms: 1, ok: true },
    { ts: "2026-12-18T09:00:00Z", provider: "ollama" as const, model: "m", local: true, calls: 1, usd: 0, costSource: "local" as const, ms: 1, ok: true },
    { ts: "2026-12-18T09:30:00Z", provider: "groq" as const, model: "m", local: false, calls: 1, usd: null, costSource: "unknown" as const, ms: 1, ok: true },
  ];
  assert.deepEqual(spent(new Date("2026-12-18T00:00:00Z"), ledger), { usd: 0.5, unknown: 1 });
});

test("circuit breaker: two transport failures pause a provider for 30 s; config errors never do", () => {
  let now = 1_000_000;
  setClock(() => now);
  resetHealth();
  recordFailure("groq", new ProviderError("auth", "401"));
  recordFailure("groq", new ProviderError("auth", "401"));
  assert.equal(available("groq").ok, true);
  recordFailure("groq", new ProviderError("network", "refused"));
  assert.equal(available("groq").ok, true);
  recordFailure("groq", new ProviderError("timeout", "slow"));
  assert.equal(available("groq").ok, false);
  now += 30_001;
  assert.equal(available("groq").ok, true);
  recordSuccess("groq");
  setClock(() => Date.now());
  resetHealth();
});

test("what counts as local: loopback only; a custom server only when you say so; Ollama cloud models never", async () => {
  const { isLocalProvider, isLocalTarget, isLoopback } = await import("../src/providers/registry.ts");
  const saved = { url: process.env.BLINK_CUSTOM_URL, local: process.env.BLINK_CUSTOM_LOCAL, ollama: process.env.BLINK_OLLAMA_URL };
  try {
    assert.equal(isLoopback("http://127.0.0.1:8000/v1"), true);
    assert.equal(isLoopback("http://[::1]:8000"), true);
    assert.equal(isLoopback("http://192.168.1.20:11434"), false, "a LAN server is not this Mac");
    process.env.BLINK_CUSTOM_URL = "http://127.0.0.1:8000/v1";
    delete process.env.BLINK_CUSTOM_LOCAL;
    assert.equal(isLocalProvider("custom"), false, "a loopback proxy may forward to a cloud model");
    process.env.BLINK_CUSTOM_LOCAL = "1";
    assert.equal(isLocalProvider("custom"), true);
    process.env.BLINK_CUSTOM_URL = "https://api.example.com/v1";
    assert.equal(isLocalProvider("custom"), false, "the flag never makes a remote server local");
    process.env.BLINK_OLLAMA_URL = "http://127.0.0.1:11434";
    assert.equal(isLocalTarget("ollama", "qwen3:1.7b"), true);
    assert.equal(isLocalTarget("ollama", "gpt-oss:120b-cloud"), false);
    assert.equal(isLocalTarget("ollama", "gemma4:cloud"), false);
    process.env.BLINK_OLLAMA_URL = "http://10.0.0.5:11434";
    assert.equal(isLocalProvider("ollama"), false, "Ollama on another machine is not local");
  } finally {
    for (const [k, v] of [["BLINK_CUSTOM_URL", saved.url], ["BLINK_CUSTOM_LOCAL", saved.local], ["BLINK_OLLAMA_URL", saved.ollama]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

test("Economy with no local model set up still asks before the paid model; with fallback off it refuses", () => {
  const cfg: RouterConfig = { mode: "economy", local: {}, cloud: { fast: { provider: "openai", model: "gpt-6-luna", local: false } }, custom: {}, fallback: "ask", cloudScreenshots: false };
  const ok = { ok: true };
  const env: RouteEnv = { available: () => ok, budget: () => ok, memory: () => ok };
  const d = route("fast", cfg, env);
  assert.equal(d.candidates[0]?.provider, "openai");
  assert.equal(d.candidates[0]?.upgrade, true, "a paid model in Economy is a fallback: it needs a yes");
  assert.equal(route("fast", { ...cfg, fallback: "never" }, env).candidates.length, 0);
  assert.equal(route("fast", { ...cfg, fallback: "auto" }, env).candidates[0]?.upgrade, true, "auto approves it later, in runModelTask");
});
