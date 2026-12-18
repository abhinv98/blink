// Runs a fast-path plan (no model): fills in the browser and app the user means, tries an open tab first when the
// plan prefers one, then runs the steps in order and stops at the first failure. Used by main.ts and the benchmark.
import type { Plan } from "./fastpath.ts";
import type { Native, Reply } from "./native.ts";
import type { Step } from "./trace.ts";

export type FastRun = { steps: Step[]; error?: string; waited: number; uncertain: boolean; switchedTab?: string; label: string };
type FocusLike = { ensure(): Promise<{ ok: boolean; switchedTo?: string; error?: string }> };

export async function executePlan(plan: Plan, o: { native: Pick<Native, "call">; focus: FocusLike; browser?: string; app?: string; dry?: boolean; stopped?: () => boolean; t0?: number }): Promise<FastRun> {
  const t0 = o.t0 ?? performance.now();
  for (const s of plan.steps) {
    if (s.cmd === "switch_tab" || s.cmd === "find_text") s.args = { ...s.args, app: o.browser };
    if (s.cmd === "press_text") s.args = { ...s.args, app: o.app };
    // a site or search opens in the browser you're using, not just the system default
    if (s.cmd === "open_url" && !s.args?.app && o.browser) s.args = { ...s.args, app: o.browser };
  }
  if (plan.preferTab && o.browser && !o.dry) {
    const at = performance.now();
    const r = await o.native.call("switch_tab", { app: o.browser, query: plan.preferTab });
    if (r.ok) return { label: `Switched to the ${plan.preferTab} tab`, switchedTab: String(r.tab ?? ""), waited: 0, uncertain: false,
      steps: [{ action: "switch_tab", target: String(r.tab ?? ""), at: Math.round(at - t0), ms: r.ms, ok: true }] };
  }
  const steps: Step[] = [];
  let waited = 0, error: string | undefined, uncertain = false;
  for (const s of plan.steps) {
    const at = performance.now();
    if (o.stopped?.()) { error = "Stopped"; steps.push({ action: s.cmd, target: "", at: Math.round(at - t0), ms: 0, ok: false, safety: "blocked", error }); break; }
    if (s.cmd === "key" || s.cmd === "type") {
      const f = await o.focus.ensure();
      if (!f.ok) { steps.push({ action: "focus", target: "", at: Math.round(at - t0), ms: Math.round(performance.now() - at), ok: false, error: f.error }); error = f.error; break; }
      if (f.switchedTo) steps.push({ action: "focus", target: f.switchedTo, at: Math.round(at - t0), ms: Math.round(performance.now() - at), ok: true });
    }
    const r: Reply = o.dry ? { id: 0, ok: true, ms: 0 } : await o.native.call(s.cmd, s.args ?? {});
    if (o.dry) console.log(`   [dry] ${s.cmd} ${JSON.stringify(s.args ?? {})}`);
    waited += r.waitMs ?? 0;
    if (r.uncertain) uncertain = true;
    steps.push({ action: s.cmd, safety: r.safety, waitMs: r.waitMs, target: s.cmd === "type" ? "" : String(Object.values(s.args ?? {})[0] ?? ""),
      at: Math.round(at - t0), ms: Math.max(0, Math.round(performance.now() - at) - (r.waitMs ?? 0)), ok: r.ok, error: r.error });
    if (!r.ok) { error = r.error ?? "Action failed"; break; }
  }
  return { steps, error, waited, uncertain, label: plan.label };
}

// After a failed fast step, a model may try the same words, but not after a block, a stop or an uncertain outcome.
export const handOff = (run: FastRun) => !!run.error && !run.uncertain && run.steps.at(-1)?.safety !== "blocked";
