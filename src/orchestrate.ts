// Runs one request that needs a model, from the first routing decision to at most one fallback, with the task's
// origin, approvals, stop and action record carried through every step. main.ts calls it; the fallback tests call
// it against local HTTP servers to count what actually reaches a cloud provider.
import type { Agent, Context, TurnStats } from "./agent.ts";
import { safeToRetry } from "./agent.ts";
import type { Brains } from "./intelligence.ts";
import { GAVE_UP } from "./intelligence.ts";
import { targetKey, type Candidate, type Decision, type Tier } from "./providers/router.ts";
import { PROVIDERS } from "./providers/registry.ts";
import type { Task } from "./task.ts";
import { outcome as outcomeOf, type Outcome } from "./verify.ts";

export type AttemptInfo = { provider: string; model: string; tier: string; ok: boolean; why?: string };
export type ModelRun = {
  stats?: TurnStats; first?: TurnStats; engine?: Agent; candidate?: Candidate;
  decision: Decision & { note?: string }; attempts: AttemptInfo[];
  refused?: string; // nothing was sent to a model, and why
};

const label = (c: Candidate) => `${PROVIDERS[c.provider]?.label ?? c.provider} ${c.model}`;

export async function runModelTask(o: {
  brains: Brains; task: Task; tier: Tier; command: string; ctx: Context; retryCtx?: Context;
  ask: (q: string) => Promise<string>; prepare?: (eng: Agent) => void; log?: (s: string) => void;
}): Promise<ModelRun> {
  const { brains, task } = o;
  const origin = () => ({ startedLocal: task.startedLocal, declined: task.declined, approvedPaid: task.approvedPaid });
  const attempts: AttemptInfo[] = [];

  // A paid model for a task that started locally needs the user's yes, unless they chose automatic fallback for the
  // models they set up. No, silence or a stop ends all escalation for this task.
  const approve = async (c: Candidate, why: string) => {
    if (!c.upgrade) return true;
    if (brains.cfg.fallback === "auto") { task.approvedPaid.add(targetKey(c)); return true; }
    if (brains.cfg.fallback !== "ask" || task.declined || task.cancelled) return false;
    const answer = await o.ask(`${why}. Use ${label(c)} instead? It's a paid cloud model.`);
    if (!task.cancelled && /^yes[.!]?$/i.test(answer.trim())) { task.approvedPaid.add(targetKey(c)); return true; }
    task.declined = true;
    return false;
  };

  const decision = brains.decide(o.tier, [], origin());
  let cand = decision.candidates[0];
  if (!cand) return { decision, attempts, refused: decision.refused ?? "No model can do that" };
  const why = decision.skipped[0] ? `${decision.skipped[0].target.model} isn't available (${decision.skipped[0].reason})` : "The local model isn't available";
  if (!(await approve(cand, why))) return { decision, attempts, refused: task.cancelled ? "Stopped" : "Stayed local: no cloud request was made" };
  // An approved upgrade still started locally: later fallbacks stay upgrades.
  task.startedLocal ??= cand.local || cand.upgrade;
  if (task.cancelled) return { decision, attempts, refused: "Stopped" };

  let eng = brains.engine(cand);
  o.prepare?.(eng);
  task.attempt(cand.provider, cand.model, cand.tier);
  let s = await eng.send(o.command, o.ctx, o.tier !== "fast", false, cand.model, task);
  attempts.push({ provider: cand.provider, model: cand.model, tier: cand.tier, ok: s.ok, why: s.providerError?.kind ?? s.limit });
  const first = s;

  // One more try at most: a stronger tier when the model gave up, the next provider when this one failed. Never after a
  // stop, a block, a limit, an approved action, an action whose outcome is unknown, or anything that changed the Mac
  // (typing, keys, presses, scripts, new pages), anywhere in the task: a second model can't be sure what's done.
  const gaveUp = s.ok && GAVE_UP.test(s.result ?? "");
  const retryable = !task.cancelled && !task.declined && safeToRetry(s) && !task.uncertain && task.approvedActions === 0 && !s.limit && !task.changed;
  if (retryable && (gaveUp || s.providerError)) {
    const nextTier: Tier = gaveUp && o.tier === "fast" ? "smart" : o.tier;
    const next = brains.decide(nextTier, [cand], origin()).candidates[0];
    const reason = gaveUp ? `${cand.model} couldn't do it` : `${cand.model} failed (${s.providerError!.message.slice(0, 80)})`;
    if (next && (await approve(next, reason)) && !task.cancelled) {
      o.log?.(`${reason}; trying ${next.provider} ${next.model}`);
      eng = brains.engine(next);
      o.prepare?.(eng);
      task.attempt(next.provider, next.model, next.tier);
      const done = task.summary();
      s = await eng.send(`${o.command}\n\n(A first try ended with: "${String(first.result).slice(0, 300)}".${done ? ` ${done}` : ""} Try harder: use the site's search, open the most relevant page and read it, try a second route before giving up.)`,
        o.retryCtx ?? o.ctx, nextTier !== "fast", false, next.model, task);
      attempts.push({ provider: next.provider, model: next.model, tier: next.tier, ok: s.ok, why: s.providerError?.kind ?? s.limit });
      cand = next;
    }
  }
  return { stats: s, first: s === first ? undefined : first, engine: eng, candidate: cand, decision, attempts };
}

// A model request's outcome: from its actions, and never "completed" from the model's word alone. Its actions are
// unverified unless a check ran; an answer to a question with no action counts as completed if the model answered.
export function modelOutcome(s: TurnStats, t: Task): Outcome {
  if (t.cancelled || s.cancelled) return "cancelled";
  if (t.uncertain) return "unknown";
  if (s.blocked) return t.actions.some((a) => a.status === "dispatched" || a.status === "verified_success") ? "partial" : "blocked";
  if (!s.ok) return t.actions.some((a) => a.status === "dispatched") ? "partial" : "failed";
  if (!t.actions.length) return "completed"; // an answer, with nothing to do on screen
  return outcomeOf(t.actions.map((a) => ({ ok: a.status !== "verified_failed", check: a.verification === "verified" ? "verified" : a.verification === "failed" ? "failed" : "unverified" })));
}
