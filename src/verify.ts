// Did the action do what was asked? Checked by reading the Mac afterwards, never from a model's reply. Where nothing
// can be read (no Accessibility permission, an action with no visible state), the answer is "unverified", not success.
import type { Reply } from "./native.ts";

export type Check = "verified" | "failed" | "unverified" | "already";
export type Outcome = "completed" | "already_satisfied" | "partial" | "blocked" | "cancelled" | "failed" | "unverified" | "unknown";
export const OUTCOME_TEXT: Record<Outcome, string> = {
  completed: "Done, and checked",
  already_satisfied: "Already like that, nothing to do",
  partial: "Partly done",
  blocked: "Not done: Blink refused or you said no",
  cancelled: "Stopped",
  failed: "Didn't work",
  unverified: "Done, but Blink couldn't check the result",
  unknown: "Outcome unknown: an action may or may not have happened",
};

type Caller = { call(cmd: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<Reply> };
export type Before = { front?: string; title?: string; url?: string; tabs?: number; trusted?: boolean };
const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/^google /, "").replace(/\.app$/, "").trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function poll<T>(read: () => Promise<T>, ok: (v: T) => boolean, ms: number): Promise<T> {
  const until = performance.now() + ms;
  let v = await read();
  while (!ok(v) && performance.now() < until) { await sleep(60); v = await read(); }
  return v;
}
const sameUrl = (a: string, b: string) => {
  try {
    const x = new URL(a.includes("://") ? a : `https://${a}`), y = new URL(b.includes("://") ? b : `https://${b}`);
    return x.hostname.replace(/^www\./, "") === y.hostname.replace(/^www\./, "") && (x.pathname.replace(/\/$/, "") === y.pathname.replace(/\/$/, "") || y.pathname === "/" || x.pathname === "/");
  } catch { return false; }
};

// What is worth reading before a step, so the check afterwards can compare.
export async function before(native: Caller, cmd: string, args: Record<string, unknown> = {}): Promise<Before> {
  if (!["open_app", "switch_tab", "open_url", "key", "press_text"].includes(cmd)) return {};
  const fw = await native.call("front_window", {}, 800);
  const b: Before = fw.ok ? { front: String(fw.app ?? ""), title: String(fw.title ?? ""), url: String(fw.url ?? ""), trusted: fw.trusted === true } : {};
  if (cmd === "key" && /^cmd\+[wt]$/.test(String(args.combo ?? "")) && b.front) {
    const t = await native.call("tabs", { app: b.front }, 800);
    if (t.ok) b.tabs = (t.tabs as unknown[]).length;
  }
  return b;
}

export async function check(native: Caller, cmd: string, args: Record<string, unknown>, r: Reply, b: Before): Promise<Check> {
  if (!r.ok) return "failed";
  switch (cmd) {
    case "open_app": {
      const want = norm(r.name ?? args.name);
      if (b.front && norm(b.front) === want && r.launched === false) return "already";
      const fw = await poll(() => native.call("frontmost", {}, 800), (x) => norm(x.name) === want, 2500);
      if (norm(fw.name) === want) return "verified";
      // Still launching, or opened behind another window: running but not in front is not proof of failure.
      const apps = await native.call("apps", {}, 800);
      return ((apps.apps as { name: string }[] | undefined) ?? []).some((a) => norm(a.name) === want) ? "unverified" : "failed";
    }
    case "quit_app": {
      const want = norm(args.name);
      const apps = await poll(() => native.call("apps", {}, 800), (x) => !((x.apps as { name: string }[] | undefined) ?? []).some((a) => norm(a.name) === want), 2000);
      return ((apps.apps as { name: string }[] | undefined) ?? []).some((a) => norm(a.name) === want) ? "failed" : "verified";
    }
    case "find_text": return Number(r.count ?? 0) > 0 ? "verified" : "failed";
    case "volume": {
      if (typeof r.volume !== "number") return "unverified";
      if (typeof args.set === "number") return Math.abs(r.volume - Math.max(0, Math.min(100, args.set))) <= 1 ? "verified" : "failed";
      if (typeof args.change === "number" && typeof r.before === "number") {
        const want = Math.max(0, Math.min(100, r.before + args.change));
        return want === r.before ? "already" : Math.abs(r.volume - want) <= 1 ? "verified" : "failed";
      }
      if (typeof args.mute === "boolean") return r.muted === args.mute ? "verified" : "failed";
      return "unverified";
    }
    case "tile": {
      const frames = (r.frames as { w: number; x: number; wantX: number; wantW: number }[] | undefined) ?? [];
      if (!frames.length || frames.every((f) => !f.w)) return "unverified"; // no Accessibility: frames read as zero
      return frames.every((f) => Math.abs(f.x - f.wantX) <= 24 && Math.abs(f.w - f.wantW) <= 48) ? "verified" : "failed";
    }
  }
  if (!b.trusted) return "unverified"; // the rest needs Accessibility to read window titles and addresses
  switch (cmd) {
    case "switch_tab": {
      const tab = String(r.tab ?? "").toLowerCase();
      if (!tab) return "unverified";
      if (b.title && b.title.toLowerCase().includes(tab.slice(0, 40))) return "already";
      const fw = await poll(() => native.call("front_window", {}, 800), (x) => String(x.title ?? "").toLowerCase().includes(tab.slice(0, 40)), 800);
      return String(fw.title ?? "").toLowerCase().includes(tab.slice(0, 40)) ? "verified" : "failed";
    }
    case "open_url": {
      const want = String(r.url ?? args.url ?? "");
      const fw = await poll(() => native.call("front_window", {}, 800), (x) => sameUrl(String(x.url ?? ""), want), 2500);
      return sameUrl(String(fw.url ?? ""), want) ? "verified" : "unverified"; // a slow page isn't a failure
    }
    case "press_text": {
      const fw = await poll(() => native.call("front_window", {}, 800), (x) => !!b.url && String(x.url ?? "") !== b.url, 1200);
      return b.url && fw.url && fw.url !== b.url ? "verified" : "unverified"; // a button may change nothing visible
    }
    case "key": {
      const combo = String(args.combo ?? "");
      if (b.tabs === undefined || !b.front || !/^cmd\+[wt]$/.test(combo)) return "unverified";
      const want = combo === "cmd+t" ? b.tabs + 1 : b.tabs - 1;
      const t = await poll(() => native.call("tabs", { app: b.front }, 800), (x) => ((x.tabs as unknown[] | undefined) ?? []).length === want, 1000);
      return ((t.tabs as unknown[] | undefined) ?? []).length === want ? "verified" : "failed";
    }
  }
  return "unverified";
}

// One outcome for a whole request, from its steps.
export function outcome(steps: { ok: boolean; safety?: string; check?: Check; uncertain?: boolean; error?: string }[], cancelled = false): Outcome {
  if (cancelled) return "cancelled";
  if (steps.some((s) => s.uncertain)) return "unknown";
  const failedAt = steps.findIndex((s) => !s.ok || s.check === "failed");
  if (failedAt >= 0) {
    const s = steps[failedAt];
    if (s.safety === "blocked") return /stopped/i.test(s.error ?? "") ? "cancelled" : failedAt > 0 ? "partial" : "blocked";
    return failedAt > 0 ? "partial" : "failed";
  }
  if (!steps.length) return "unverified";
  if (steps.every((s) => s.check === "already")) return "already_satisfied";
  if (steps.every((s) => s.check === "verified" || s.check === "already")) return "completed";
  return "unverified";
}
