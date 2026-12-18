// One Task per user request, shared by every attempt, engine, provider and helper that works on it. It carries
// what must survive a fallback: where the request started (local or paid), which paid models the user approved,
// whether it was stopped, what was spent, and a record of every action so nothing irreversible runs twice.
import { randomUUID } from "node:crypto";

export type ActionStatus = "validated" | "awaiting_confirmation" | "dispatched" | "verified_success" | "verified_failed" | "blocked" | "refused" | "cancelled" | "unknown";
export type ActionRecord = {
  id: string; attemptId: string; toolCallId?: string; action: string; target: string; key: string;
  status: ActionStatus; approval?: "approved" | "denied"; at: number; error?: string; verification?: "verified" | "failed" | "unverified";
};
export type Attempt = { id: string; provider: string; model: string; tier: string; startedAt: number };

// Fields that don't change what an action does: who sent it, the label on its ghost cursor, approval tokens.
const NOISE = new Set(["agent", "label", "approval", "_received", "what"]);
export function actionKey(action: string, args: Record<string, unknown> = {}): string {
  const clean = Object.keys(args).filter((k) => !NOISE.has(k) && args[k] !== undefined).sort().map((k) => [k, args[k]]);
  return `${action}:${JSON.stringify(clean)}`;
}

export class Task {
  readonly id = randomUUID().slice(0, 8);
  readonly startedAt = performance.now();
  readonly userCommand: string;
  startedLocal?: boolean; // the first model this task used ran on this Mac
  approvedPaid = new Set<string>(); // provider:model the user approved for this task
  declined = false; // a paid fallback was declined or timed out: no more escalation
  cancelled = false;
  cancelReason?: string;
  attempts: Attempt[] = [];
  actions: ActionRecord[] = [];
  spend = { usd: 0, unknownCalls: 0, calls: 0 }; // every model call of every attempt and helper
  toolCalls = new Set<string>(); // tool-call IDs that already ran: a repeated response can't run one again
  private ctl = new AbortController();
  get signal() { return this.ctl.signal; }

  constructor(userCommand: string) { this.userCommand = userCommand; }

  cancel(reason = "Stopped by the user") {
    if (this.cancelled) return;
    this.cancelled = true;
    this.cancelReason = reason;
    for (const a of this.actions) if (a.status === "validated" || a.status === "awaiting_confirmation") a.status = "cancelled";
    this.ctl.abort();
  }

  attempt(provider: string, model: string, tier: string): string {
    const id = `${this.id}.${this.attempts.length + 1}`;
    this.attempts.push({ id, provider, model, tier, startedAt: performance.now() });
    return id;
  }
  get currentAttempt() { return this.attempts.at(-1)?.id ?? `${this.id}.0`; }

  // An earlier action may or may not have happened: nothing else may act in this task.
  get uncertain() { return this.actions.some((a) => a.status === "unknown"); }
  get approvedActions() { return this.actions.filter((a) => a.approval === "approved").length; }

  // Before dispatch: refuses a stopped task, a task with an unknown outcome, a tool call that already ran, and a
  // later attempt (a retry or another provider) repeating an action the user approved in an earlier one. Within one
  // attempt each repeat still needs its own fresh yes from the native check ("close these two tabs").
  begin(action: string, target: string, args: Record<string, unknown>, toolCallId?: string): ActionRecord | { refused: string } {
    if (this.cancelled) return { refused: this.cancelReason ?? "Stopped by the user" };
    if (this.uncertain) return { refused: "An earlier action timed out and may have happened. Blink stopped so it isn't repeated: check the screen." };
    if (toolCallId && this.actions.some((a) => a.toolCallId === toolCallId && a.status !== "refused")) return { refused: `Tool call ${toolCallId} already ran in this task` };
    const key = actionKey(action, args);
    if (this.actions.some((a) => a.key === key && a.approval === "approved" && a.attemptId !== this.currentAttempt && (a.status === "dispatched" || a.status === "verified_success"))) {
      return { refused: "That was already done and approved earlier in this task, so Blink won't repeat it after a retry. Ask again if you want it done twice." };
    }
    const rec: ActionRecord = { id: `${this.currentAttempt}.${this.actions.length + 1}`, attemptId: this.currentAttempt, toolCallId, action, target, key, status: "validated", at: Math.round(performance.now() - this.startedAt) };
    this.actions.push(rec);
    return rec;
  }

  finish(rec: ActionRecord, r: { ok: boolean; safety?: string; error?: string; uncertain?: boolean }) {
    if (r.safety === "approved") rec.approval = "approved";
    if (r.uncertain) rec.status = "unknown";
    else if (r.safety === "blocked") { rec.status = this.cancelled ? "cancelled" : "blocked"; if (/not approved|no answer|another question/i.test(r.error ?? "")) rec.approval = "denied"; }
    else rec.status = r.ok ? "dispatched" : "verified_failed";
    rec.error = r.error;
  }

  // What a second provider may know: completed steps, without page text, typed text or arguments.
  summary(): string {
    const done = this.actions.filter((a) => a.status === "dispatched" || a.status === "verified_success").map((a) => `${a.action}${a.target ? ` ${a.target.slice(0, 40)}` : ""}`);
    return done.length ? `Already done, don't repeat: ${done.slice(0, 12).join("; ")}.` : "";
  }
}

// Every task still running, so stop can reach all of them.
export const active = new Set<Task>();
export function track(t: Task) { active.add(t); return () => active.delete(t); }
export function cancelAll(reason?: string) { for (const t of active) t.cancel(reason); }
