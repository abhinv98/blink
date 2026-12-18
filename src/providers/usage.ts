// Cost, usage and spending limits.
// Prices below were copied from each provider's official pricing page on 18 December 2026 (standard tier,
// per million tokens, short context). They are list-price estimates, labelled as such. A model missing here
// has unknown cost unless the provider reports it (OpenRouter), the Agent SDK reports it (Claude), or you add
// a price yourself with BLINK_PRICES. Local inference has no API cost.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ProviderId, Usage } from "./types.ts";

export type Price = { inPerM: number; outPerM: number; cachedInPerM?: number; source: string; checked: string; from?: string; until?: string };
type PriceRule = Price | ((at: Date) => Price);

const OPENAI = "https://developers.openai.com/api/docs/pricing";
const GEMINI = "https://aistudio.google.com/docs/pricing";
const DEEPSEEK = "https://api-docs.deepseek.com/quick_start/pricing";
const CHECKED = "2026-12-18";

// DeepSeek charges half outside 01:00–04:00 and 06:00–10:00 UTC on weekdays. Chinese public holidays are also
// off-peak, which Blink can't know, so a holiday estimate is too high, never too low.
const deepseekPeak = (at: Date) => {
  const d = at.getUTCDay(), h = at.getUTCHours();
  return d >= 1 && d <= 5 && ((h >= 1 && h < 4) || (h >= 6 && h < 10));
};
const deepseek = (peak: Price, offPeak: Price): PriceRule => (at) => deepseekPeak(at) ? peak : offPeak;

const ANTHROPIC = "https://platform.claude.com/docs/en/about-claude/pricing";

export const PRICES: Record<string, PriceRule[]> = {
  // Claude: prompts up to 100,000 tokens for Haiku. Cache writes cost more than base input; this estimate uses base input.
  "anthropic:claude-haiku-5-5": [{ inPerM: 0.10, outPerM: 0.50, cachedInPerM: 0.01, source: ANTHROPIC, checked: CHECKED }],
  "anthropic:claude-sonnet-5-5": [{ inPerM: 2.00, outPerM: 10.00, cachedInPerM: 0.10, source: ANTHROPIC, checked: CHECKED }],
  "anthropic:claude-opus-5-5": [{ inPerM: 4.00, outPerM: 20.00, cachedInPerM: 0.20, source: ANTHROPIC, checked: CHECKED }],
  "openai:gpt-6-luna": [{ inPerM: 0.10, outPerM: 0.50, cachedInPerM: 0.01, source: OPENAI, checked: CHECKED }],
  "openai:gpt-6.1-terra": [{ inPerM: 1.00, outPerM: 5.00, cachedInPerM: 0.05, source: OPENAI, checked: CHECKED }],
  "openai:gpt-6.2-sol": [{ inPerM: 2.00, outPerM: 10.00, cachedInPerM: 0.10, source: OPENAI, checked: CHECKED }],
  "openai:gpt-4.1-mini": [{ inPerM: 0.40, outPerM: 1.60, cachedInPerM: 0.10, source: OPENAI, checked: CHECKED }],
  "openai:gpt-4o-mini": [{ inPerM: 0.15, outPerM: 0.60, cachedInPerM: 0.075, source: OPENAI, checked: CHECKED }],
  "gemini:gemini-3.8-flash": [
    { inPerM: 0.75, outPerM: 3.75, source: GEMINI, checked: CHECKED, until: "2026-12-31T23:59:59-08:00" },
    { inPerM: 1.50, outPerM: 7.50, source: GEMINI, checked: CHECKED, from: "2027-01-01T00:00:00-08:00" },
  ],
  "gemini:gemini-3.5-flash-lite": [{ inPerM: 0.30, outPerM: 2.50, cachedInPerM: 0.03, source: GEMINI, checked: CHECKED }],
  "deepseek:deepseek-flash": [deepseek(
    { inPerM: 0.30, outPerM: 1.20, cachedInPerM: 0.006, source: DEEPSEEK, checked: CHECKED },
    { inPerM: 0.15, outPerM: 0.60, cachedInPerM: 0.003, source: DEEPSEEK, checked: CHECKED })],
  "deepseek:deepseek-v4-pro": [deepseek(
    { inPerM: 1.32, outPerM: 3.96, cachedInPerM: 0.044, source: DEEPSEEK, checked: CHECKED },
    { inPerM: 0.66, outPerM: 1.98, cachedInPerM: 0.022, source: DEEPSEEK, checked: CHECKED })],
};

// BLINK_PRICES='{"groq:openai/gpt-oss-120b":{"inPerM":0.15,"outPerM":0.6}}' adds or overrides prices.
function userPrices(): Record<string, Price> {
  try { return process.env.BLINK_PRICES ? JSON.parse(process.env.BLINK_PRICES) : {}; } catch { return {}; }
}

export function priceFor(provider: ProviderId, model: string, at = new Date()): (Price & { user?: boolean }) | null {
  const user = userPrices()[`${provider}:${model}`];
  if (user && typeof user.inPerM === "number" && typeof user.outPerM === "number") return { ...user, source: "BLINK_PRICES", checked: "user", user: true };
  for (const rule of PRICES[`${provider}:${model}`] ?? []) {
    const p = typeof rule === "function" ? rule(at) : rule;
    if (p.from && at < new Date(p.from)) continue;
    if (p.until && at > new Date(p.until)) continue;
    return p;
  }
  return null;
}

export type CostSource = "local" | "provider-reported" | "sdk-reported" | "list-price-estimate" | "user-price-estimate" | "worst-case-estimate" | "unknown";
export type Cost = { usd: number | null; source: CostSource };

export function costOf(provider: ProviderId, model: string, usage: Usage, local: boolean, at = new Date()): Cost {
  if (local) return { usd: 0, source: "local" };
  if (typeof usage.costUsd === "number") return { usd: usage.costUsd, source: "provider-reported" };
  const p = priceFor(provider, model, at);
  if (!p || usage.inputTokens === undefined || usage.outputTokens === undefined) return { usd: null, source: "unknown" };
  const cached = Math.min(usage.cachedInputTokens ?? 0, usage.inputTokens);
  const usd = ((usage.inputTokens - cached) * p.inPerM + cached * (p.cachedInPerM ?? p.inPerM) + usage.outputTokens * p.outPerM) / 1e6;
  return { usd: Math.round(usd * 1e7) / 1e7, source: p.user ? "user-price-estimate" : "list-price-estimate" };
}

// The most one more call could cost, for checking a budget before it is made.
export function worstCase(provider: ProviderId, model: string, inputTokens: number, maxOutput: number, local: boolean): number | null {
  if (local) return 0;
  const p = priceFor(provider, model);
  return p ? (inputTokens * p.inPerM + maxOutput * p.outPerM) / 1e6 : null;
}

// ---------- the usage ledger: counts and costs only, never prompts, page text or screenshots ----------
export type UsageEntry = {
  ts: string; provider: ProviderId; model: string; local: boolean; tier?: string; calls: number;
  inputTokens?: number; outputTokens?: number; usd: number | null; costSource: CostSource; ms: number; ok: boolean;
};
const LEDGER = () => path.join(process.env.BLINK_HOME ?? path.join(process.env.HOME ?? "", ".blink"), "usage.jsonl");
let cache: UsageEntry[] | null = null;

// Lines that don't parse (a crash mid-write, a hand edit) are skipped, never fatal.
const valid = (e: unknown): e is UsageEntry => !!e && typeof e === "object" && typeof (e as UsageEntry).ts === "string" && typeof (e as UsageEntry).provider === "string";
export function readLedger(): UsageEntry[] {
  if (cache) return cache;
  const f = LEDGER();
  cache = existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).flatMap((l) => { try { const e = JSON.parse(l); return valid(e) ? [e] : []; } catch { return []; } }) : [];
  return cache!;
}
// One line per write with O_APPEND, so concurrent writers (Blink and the blink command) don't interleave lines.
export function recordUsage(e: UsageEntry) {
  if (process.env.BLINK_USAGE_LEDGER === "off") { readLedger().push(e); return; }
  const f = LEDGER();
  mkdirSync(path.dirname(f), { recursive: true });
  appendFileSync(f, JSON.stringify(e) + "\n", { mode: 0o600 });
  readLedger().push(e);
}

// Paid requests in flight hold a reservation for their worst-case cost until they finish, so two requests running
// at once (parallel helpers, two commands) can't both pass the same remaining budget.
let inFlight = 0;
export function reserve(usd: number | null): () => void {
  const amount = usd ?? 0;
  inFlight += amount;
  let released = false;
  return () => { if (!released) { released = true; inFlight -= amount; } };
}
export const reserved = () => inFlight;
// A running amount that changes as a turn goes on (the Claude engine's cost so far), held against every limit.
export function hold(): { set(usd: number): void; release(): void } {
  let cur = 0;
  return { set(usd) { inFlight += usd - cur; cur = usd; }, release() { inFlight -= cur; cur = 0; } };
}
export const resetLedgerCache = () => { cache = null; };

export function spent(since: Date, entries = readLedger()): { usd: number; unknown: number } {
  let usd = 0, unknown = 0;
  for (const e of entries) {
    if (new Date(e.ts) < since || e.local) continue;
    if (e.usd === null) unknown++; else usd += e.usd;
  }
  return { usd, unknown };
}
export const startOfDay = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const startOfMonth = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), 1);

// ---------- limits ----------
export type Limits = { taskUsd?: number; dayUsd?: number; monthUsd?: number; maxCalls: number; maxSeconds: number; allowUnknownPrice: boolean };
const num = (v?: string) => (v === undefined || v === "" ? undefined : Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : undefined);
export function limits(): Limits {
  return {
    taskUsd: num(process.env.BLINK_BUDGET_TASK_USD), dayUsd: num(process.env.BLINK_BUDGET_DAY_USD), monthUsd: num(process.env.BLINK_BUDGET_MONTH_USD),
    maxCalls: num(process.env.BLINK_MAX_MODEL_CALLS) ?? 12, maxSeconds: num(process.env.BLINK_MAX_TASK_SECONDS) ?? 180,
    allowUnknownPrice: process.env.BLINK_ALLOW_UNKNOWN_PRICE === "1",
  };
}

// Can a paid call go ahead? With a limit set and no price known, the answer is no unless you allowed unknown prices.
export function canSpend(o: { provider: ProviderId; model: string; local: boolean; taskSoFar: number; estimate: number | null; lim?: Limits; at?: Date }): { ok: boolean; reason?: string } {
  if (o.local) return { ok: true };
  const lim = o.lim ?? limits();
  const anyLimit = lim.taskUsd !== undefined || lim.dayUsd !== undefined || lim.monthUsd !== undefined;
  if (!anyLimit) return { ok: true };
  const known = o.estimate !== null || priceFor(o.provider, o.model) !== null || o.provider === "openrouter";
  if (!known && !lim.allowUnknownPrice) return { ok: false, reason: `the price of ${o.provider}:${o.model} is unknown, and spending limits are set. Add its price with BLINK_PRICES or allow unknown prices in blink config` };
  const next = o.estimate ?? 0;
  if (lim.taskUsd !== undefined && o.taskSoFar + next > lim.taskUsd) return { ok: false, reason: `this task would pass its $${lim.taskUsd} limit` };
  const at = o.at ?? new Date();
  // taskSoFar is already in the ledger (each call is recorded when it finishes); in-flight reservations are not.
  const pending = inFlight + next;
  if (lim.dayUsd !== undefined && spent(startOfDay(at)).usd + pending > lim.dayUsd) return { ok: false, reason: `today's $${lim.dayUsd} limit is reached` };
  if (lim.monthUsd !== undefined && spent(startOfMonth(at)).usd + pending > lim.monthUsd) return { ok: false, reason: `this month's $${lim.monthUsd} limit is reached` };
  return { ok: true };
}
