// Which model handles a command, decided without asking a model. Level 0 (no model) happens before this, in
// main.ts. Here a tier (fast, smart, vision) and the user's mode become an ordered list of candidates, each
// checked for availability, privacy, memory and budget. A paid candidate that follows a local one is marked
// `upgrade`: Blink asks before using it unless the user chose automatic fallback.
import type { ProviderId } from "./types.ts";

export type Mode = "native" | "local" | "economy" | "balanced" | "performance" | "custom";
export const MODES: Record<Mode, string> = {
  native: "Native commands only: no model, nothing leaves the Mac",
  local: "Local Only: models on this Mac, no cloud requests ever",
  economy: "Economy: native and local first, an inexpensive cloud model only when needed",
  balanced: "Balanced: local for quick commands, cloud for planning and writing",
  performance: "Performance: the most capable approved cloud model, within your limits",
  custom: "Custom: you choose the provider and model for each kind of task",
};
export type Tier = "fast" | "smart" | "vision";
export type Target = { provider: ProviderId; model: string; local: boolean };
export type Fallback = "never" | "ask" | "auto";

export type RouterConfig = {
  mode: Mode;
  local: Partial<Record<Tier, Target>>;
  cloud: Partial<Record<Tier, Target>>;
  custom: Partial<Record<Tier, Target[]>>;
  fallback: Fallback;
  cloudScreenshots: boolean;
};

export type Check = (t: Target) => { ok: boolean; reason?: string };
// What a task carries from one routing decision to the next, so an escalation can't forget how it started.
export type Origin = {
  startedLocal?: boolean; // the task's first model ran on this Mac (or the user approved leaving it)
  declined?: boolean; // the user said no to (or didn't answer) a paid fallback: no more cloud for this task
  approvedPaid?: ReadonlySet<string>; // provider:model the user approved for this task
};
export const targetKey = (t: Target) => `${t.provider}:${t.model}`;
export type RouteEnv = {
  available: Check; // configured, key present, circuit breaker closed
  budget: Check; // spending limits
  memory: Check; // a local model fits in free memory
  toolsVerified?: (t: Target) => boolean;
  exclude?: Target[]; // already tried for this request
  origin?: Origin;
};

export type Candidate = Target & { tier: Tier; upgrade: boolean };
export type Decision = { tier: Tier; level: 1 | 2 | 3; candidates: Candidate[]; skipped: { target: Target; reason: string }[]; refused?: string };

const same = (a: Target, b: Target) => a.provider === b.provider && a.model === b.model;
const levelOf = (t: Tier) => (t === "fast" ? 1 : t === "smart" ? 2 : 3);

function ordered(tier: Tier, c: RouterConfig, env: RouteEnv): (Target | undefined)[] {
  const L = c.local, C = c.cloud;
  const localFor = (t: Tier) => (t === "vision" ? L.vision : t === "smart" ? L.smart ?? L.fast : L.fast);
  const cloudFor = (t: Tier) => (t === "vision" ? C.vision ?? C.smart : t === "smart" ? C.smart ?? C.fast : C.fast ?? C.smart);
  switch (c.mode) {
    case "native": return [];
    case "local": return [localFor(tier)];
    // Economy uses the inexpensive cloud model, never the reasoning one.
    case "economy": return [localFor(tier), tier === "vision" ? C.vision ?? C.fast : C.fast ?? C.smart];
    case "balanced": {
      const lf = localFor(tier);
      if (tier === "fast") return lf && env.toolsVerified?.(lf) !== false ? [lf, cloudFor("fast")] : [cloudFor("fast"), lf];
      return [cloudFor(tier), lf];
    }
    case "performance": return [cloudFor(tier), localFor(tier)];
    case "custom": return [...(c.custom[tier] ?? []), ...(tier !== "fast" ? c.custom.smart ?? [] : []), ...(c.custom.fast ?? [])];
  }
}

export function route(tier: Tier, c: RouterConfig, env: RouteEnv): Decision {
  const skipped: Decision["skipped"] = [];
  const candidates: Candidate[] = [];
  // A request that starts on a local model is a local request for its whole life: every paid model after that is an
  // upgrade, in this decision and in every later one (a stronger tier, a vision retry, a provider failure).
  // One that starts on a paid model (Balanced reasoning, Performance, Custom) was paid from the start.
  const o = env.origin ?? {};
  // Economy is local first by definition: with no local model set up or available, the cheap cloud model is still a
  // fallback from local, so it needs the user's yes (or fallback=auto), never silent use.
  let sawLocal = o.startedLocal === true || (c.mode === "economy" && o.startedLocal !== false), sawPaid = o.startedLocal === false;
  for (const t of ordered(tier, c, env)) {
    if (!t || candidates.some((x) => same(x, t)) || skipped.some((x) => same(x.target, t))) continue;
    if (env.exclude?.some((x) => same(x, t))) { if (t.local) sawLocal = true; else sawPaid = true; continue; }
    const why = (reason: string) => { skipped.push({ target: t, reason }); if (t.local) sawLocal = true; };
    if (c.mode === "local" && !t.local) { why("Local Only mode"); continue; }
    if (c.mode === "native") { why("native commands only"); continue; }
    const leavesMac = !t.local && (o.startedLocal === true || (o.startedLocal === undefined && sawLocal && !sawPaid));
    if (leavesMac && o.declined) { why("you declined a paid model for this task"); continue; }
    if (leavesMac && c.fallback === "never") { why("cloud fallback is off"); continue; }
    if (tier === "vision" && !t.local && !c.cloudScreenshots) { why("screenshots stay on this Mac (privacy setting)"); continue; }
    const a = env.available(t); if (!a.ok) { why(a.reason ?? "unavailable"); continue; }
    if (t.local) { const m = env.memory(t); if (!m.ok) { why(m.reason ?? "not enough memory"); continue; } }
    else { const b = env.budget(t); if (!b.ok) { why(b.reason ?? "over budget"); continue; } }
    candidates.push({ ...t, tier, upgrade: leavesMac && !o.approvedPaid?.has(targetKey(t)) });
    if (t.local) sawLocal = true; else sawPaid = true;
  }
  const decision: Decision = { tier, level: levelOf(tier), candidates, skipped };
  if (!candidates.length) decision.refused = refusal(tier, c, skipped);
  return decision;
}

function refusal(tier: Tier, c: RouterConfig, skipped: Decision["skipped"]): string {
  if (c.mode === "native") return "That needs a model, and Blink is set to native commands only. Choose a provider with npm run setup";
  const what = tier === "vision" ? "a model that can see the screen" : tier === "smart" ? "a reasoning model" : "a model";
  if (!skipped.length) return c.mode === "local" ? `That needs ${what}, and no local one is set up. Run blink models ollama to pick one` : `That needs ${what}, and none is configured. Run npm run setup`;
  return `That needs ${what}. ${skipped.map((s) => `${s.target.provider} ${s.target.model}: ${s.reason}`).join("; ")}`;
}

// "provider:model" with the model allowed to contain colons (Ollama tags such as qwen3:1.7b).
export function parseTarget(spec: string | undefined, isLocal: (p: ProviderId) => boolean, known: readonly string[]): Target | undefined {
  if (!spec) return undefined;
  const i = spec.indexOf(":");
  if (i <= 0) return undefined;
  const provider = spec.slice(0, i) as ProviderId;
  const model = spec.slice(i + 1).trim();
  if (!known.includes(provider) || !model) return undefined;
  return { provider, model, local: isLocal(provider) };
}
