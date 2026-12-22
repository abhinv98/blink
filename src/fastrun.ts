// Runs a plan with no model in it: a fast-path command, or an intent a local model extracted. Fills in the browser and
// app the user means, checks every step against the shared policy before the first one runs, tries an open tab first
// when the plan prefers one, runs the steps in order, stops at the first failure, and checks each outcome afterwards.
import type { Plan } from "./fastpath.ts";
import type { Native, Reply } from "./native.ts";
import type { Step } from "./trace.ts";
import { checkStep, type Origin } from "./policy.ts";
import type { Task } from "./task.ts";
import { before, check, outcome, type Check, type Outcome } from "./verify.ts";
import { resolveApp } from "./names.ts";

export type FastRun = { steps: (Step & { check?: Check; uncertain?: boolean })[]; error?: string; waited: number; uncertain: boolean; switchedTab?: string; label: string; outcome: Outcome };
type FocusLike = { ensure(): Promise<{ ok: boolean; switchedTo?: string; error?: string }> };

export async function executePlan(plan: Plan, o: {
  native: Pick<Native, "call">; focus: FocusLike; browser?: string; app?: string; dry?: boolean; stopped?: () => boolean; t0?: number;
  task?: Task; userCommand?: string; origin?: Origin; verify?: boolean;
}): Promise<FastRun> {
  const t0 = o.t0 ?? performance.now();
  const verify = o.verify ?? !o.dry;
  for (const s of plan.steps) {
    if (s.cmd === "switch_tab" || s.cmd === "find_text") s.args = { ...s.args, app: s.args?.app ?? o.browser };
    if (s.cmd === "press_text") s.args = { ...s.args, app: s.args?.app ?? o.app };
    // a site or search opens in the browser you're using, not just the system default
    if (s.cmd === "open_url" && !s.args?.app && o.browser) s.args = { ...s.args, app: o.browser };
  }
  // Spoken app names are matched to installed apps ("hero spelt K I R O" is Kiro). "open app" names no app.
  for (const s of plan.steps) {
    if ((s.cmd !== "open_app" && s.cmd !== "quit_app") || typeof s.args?.name !== "string" || s.args.profile) continue;
    const r = resolveApp(s.args.name);
    if ("generic" in r) return { label: plan.label, error: "Which app? Say its name.", waited: 0, uncertain: false, outcome: "failed",
      steps: [{ action: "open_app", target: s.args.name, at: 0, ms: 0, ok: false, check: "failed", error: "Which app? Say its name." }] };
    if ("name" in r && r.changed) s.args = { ...s.args, name: r.name };
  }
  // The whole plan is checked before its first step, so a refused later step can't leave the first ones half done.
  const said = o.userCommand ?? o.task?.userCommand ?? "";
  for (const s of plan.steps) {
    const v = checkStep(s, { userCommand: said, origin: o.origin ?? "user" });
    if (v.kind !== "ok") return { label: plan.label, error: v.reason, waited: 0, uncertain: false, outcome: "blocked",
      steps: [{ action: s.cmd, target: String(Object.values(s.args ?? {})[0] ?? ""), at: 0, ms: 0, ok: false, safety: "blocked", error: v.reason }] };
  }
  if (plan.preferTab && o.browser && !o.dry && !o.stopped?.()) {
    const at = performance.now();
    const r = await o.native.call("switch_tab", { app: o.browser, query: plan.preferTab });
    if (r.ok) return { label: `Switched to the ${plan.preferTab} tab`, switchedTab: String(r.tab ?? ""), waited: 0, uncertain: false, outcome: "unverified",
      steps: [{ action: "switch_tab", target: String(r.tab ?? ""), at: Math.round(at - t0), ms: r.ms, ok: true, check: "unverified" }] };
  }
  const steps: FastRun["steps"] = [];
  let waited = 0, error: string | undefined, uncertain = false, cancelled = false;
  for (const s of plan.steps) {
    const at = performance.now();
    const target = s.cmd === "type" ? "" : String(Object.values(s.args ?? {})[0] ?? "");
    if (o.stopped?.() || o.task?.cancelled) { cancelled = true; error = "Stopped"; steps.push({ action: s.cmd, target, at: Math.round(at - t0), ms: 0, ok: false, safety: "blocked", error }); break; }
    if (s.cmd === "key" || s.cmd === "type") {
      const f = await o.focus.ensure();
      if (!f.ok) { steps.push({ action: "focus", target: "", at: Math.round(at - t0), ms: Math.round(performance.now() - at), ok: false, error: f.error }); error = f.error; break; }
      if (f.switchedTo) steps.push({ action: "focus", target: f.switchedTo, at: Math.round(at - t0), ms: Math.round(performance.now() - at), ok: true });
    }
    const rec = o.task?.begin(s.cmd, target, s.args ?? {});
    if (rec && "refused" in rec) {
      if (rec.already) { steps.push({ action: s.cmd, target, at: Math.round(at - t0), ms: 0, ok: true, check: "already", error: "already done: skipped" }); continue; }
      error = rec.refused; steps.push({ action: s.cmd, target, at: Math.round(at - t0), ms: 0, ok: false, safety: "blocked", error }); break;
    }
    const b = verify ? await before(o.native, s.cmd, s.args) : {};
    const r: Reply = o.dry ? { id: 0, ok: true, ms: 0 } : await o.native.call(s.cmd, s.args ?? {});
    if (rec) o.task!.finish(rec, r);
    if (o.dry) console.log(`   [dry] ${s.cmd} ${JSON.stringify(s.args ?? {})}`);
    waited += r.waitMs ?? 0;
    if (r.uncertain) uncertain = true;
    const dispatchedMs = Math.max(0, Math.round(performance.now() - at) - (r.waitMs ?? 0));
    const c: Check | undefined = verify && r.ok ? await check(o.native, s.cmd, s.args ?? {}, r, b) : undefined;
    if (rec && c) rec.verification = c === "already" ? "verified" : c;
    if (rec && c === "verified") rec.status = "verified_success";
    if (rec && c === "failed") rec.status = "verified_failed";
    steps.push({ action: s.cmd, safety: r.safety, waitMs: r.waitMs, target, at: Math.round(at - t0), ms: dispatchedMs, ok: r.ok, error: r.error, check: c, uncertain: r.uncertain });
    if (!r.ok) { error = r.error ?? "Action failed"; break; }
    if (c === "failed") { error = `${s.cmd} didn't take effect`; break; }
  }
  return { steps, error, waited, uncertain, label: plan.label, outcome: outcome(steps, cancelled) };
}

// After a failed native step, a model may try the same words, but not after a block, a stop or an uncertain outcome,
// and not after a step that ran but didn't take effect (the model would repeat it).
export const handOff = (run: FastRun) => !!run.error && !run.uncertain && run.steps.at(-1)?.safety !== "blocked" && run.steps.at(-1)?.check !== "failed" && run.outcome !== "cancelled";
