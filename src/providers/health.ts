// A provider that keeps failing to answer is taken out of rotation for a while instead of being retried on every
// command. Only transport failures count (no connection, timeouts, overload); a bad key or a missing model is a
// configuration problem and is reported, not retried.
import { ProviderError, type ProviderId } from "./types.ts";

const FAILURES_TO_OPEN = 2;
const OPEN_MS = 30_000;

type State = { failures: number; openUntil: number; last?: string };
const states = new Map<ProviderId, State>();
let now = () => Date.now();
export const setClock = (fn: () => number) => { now = fn; }; // tests

export function available(p: ProviderId): { ok: boolean; reason?: string; retryInMs?: number } {
  const s = states.get(p);
  if (!s || s.openUntil <= now()) return { ok: true };
  return { ok: false, reason: `unavailable after ${s.failures} failed attempts (${s.last ?? "no answer"})`, retryInMs: s.openUntil - now() };
}

export function recordSuccess(p: ProviderId) { states.delete(p); }

export function recordFailure(p: ProviderId, err: unknown) {
  if (!(err instanceof ProviderError) || !err.retryable) return;
  const s = states.get(p) ?? { failures: 0, openUntil: 0 };
  s.failures++;
  s.last = err.message.slice(0, 120);
  if (s.failures >= FAILURES_TO_OPEN) s.openUntil = now() + OPEN_MS;
  states.set(p, s);
}

export const resetHealth = () => states.clear();
