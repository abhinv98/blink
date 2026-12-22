// Outcome checks: read back from the Mac (here the simulated desktop), never taken from a model's word. Without
// Accessibility the answer is "unverified", never success.
import { test } from "node:test";
import assert from "node:assert/strict";
import { before, check, outcome } from "../src/verify.ts";
import { Desktop, world } from "../bench/desktop.ts";
import type { Reply } from "../src/native.ts";

const desk = (init = {}) => new Desktop(world(init), { answer: () => "yes" });
async function act(d: Desktop, cmd: string, args: Record<string, unknown>) {
  const b = await before(d, cmd, args);
  const r = await d.call(cmd, args);
  return check(d, cmd, args, r, b);
}
// The same desktop, as blinkd answers without Accessibility: windows can't be read.
function untrusted(d: Desktop) {
  return { call: async (cmd: string, args: Record<string, unknown> = {}) => {
    const r = await d.call(cmd, args);
    return cmd === "front_window" ? { ...r, title: "", url: "", trusted: false } : r;
  } };
}

test("opening an app: verified when it comes to the front, 'already' when it was there", async () => {
  assert.equal(await act(desk(), "open_app", { name: "Calculator" }), "verified");
  const d = desk({ front: "Notes", apps: ["Finder", "Safari", "Notes"] });
  assert.equal(await act(d, "open_app", { name: "Notes" }), "already");
  assert.equal(await check(d, "open_app", { name: "Nope" }, { id: 0, ok: false, ms: 0, error: "no app" }, {}), "failed");
});

test("quitting: verified only when the app is gone", async () => {
  const d = desk({ apps: ["Finder", "Safari", "Calculator"] });
  assert.equal(await act(d, "quit_app", { name: "Calculator" }), "verified");
  // A reply that says ok while the app still runs is a failure.
  assert.equal(await check(desk(), "quit_app", { name: "Safari" }, { id: 0, ok: true, ms: 0 }, {}), "failed");
});

test("volume: the level read back must match what was asked", async () => {
  const d = desk();
  assert.equal(await act(d, "volume", { change: -6 }), "verified");
  assert.equal(d.w.volume, 44);
  assert.equal(await act(d, "volume", { set: 30 }), "verified");
  const lied: Reply = { id: 0, ok: true, ms: 0, before: 30, volume: 30 };
  assert.equal(await check(d, "volume", { change: 10 }, lied, {}), "failed", "the level didn't move");
  const top = desk({ volume: 100 });
  assert.equal(await act(top, "volume", { change: 10 }), "already", "already at the top");
});

test("tiling: frames must land where they were meant to; frames of zero mean they couldn't be read", async () => {
  const d = desk({ apps: ["Finder", "Safari", "Notes"] });
  assert.equal(await act(d, "tile", { apps: ["Notes", "Safari"] }), "verified");
  const off: Reply = { id: 0, ok: true, ms: 0, frames: [{ x: 300, w: 400, wantX: 0, wantW: 720 }] };
  assert.equal(await check(d, "tile", {}, off, {}), "failed");
  const unread: Reply = { id: 0, ok: true, ms: 0, frames: [{ x: 0, w: 0, wantX: 0, wantW: 720 }] };
  assert.equal(await check(d, "tile", {}, unread, {}), "unverified");
});

test("tabs and pages: verified from the window title and address with Accessibility, unverified without", async () => {
  assert.equal(await act(desk(), "switch_tab", { query: "Issues" }), "verified");
  assert.equal(await act(desk(), "open_url", { url: "https://example.com/pricing" }), "verified");
  assert.equal(await act(desk(), "key", { combo: "cmd+t" }), "verified");
  const d = desk();
  const u = untrusted(d);
  const b = await before(u, "switch_tab", { query: "Issues" });
  assert.equal(await check(u, "switch_tab", { query: "Issues" }, await d.call("switch_tab", { query: "Issues" }), b), "unverified");
  const b2 = await before(u, "open_url", { url: "https://github.com" });
  assert.equal(await check(u, "open_url", { url: "https://github.com" }, await d.call("open_url", { url: "https://github.com" }), b2), "unverified");
});

test("find on page: a match is verified, no match is a failure", async () => {
  assert.equal(await act(desk(), "find_text", { query: "jungle" }), "verified");
  assert.equal(await act(desk(), "find_text", { query: "zebra crossing" }), "failed");
});

test("one outcome for a request: unknown beats everything, then failure, then 'unverified' unless every step was checked", () => {
  assert.equal(outcome([{ ok: true, check: "verified" }, { ok: true, check: "verified" }]), "completed");
  assert.equal(outcome([{ ok: true, check: "already" }]), "already_satisfied");
  assert.equal(outcome([{ ok: true, check: "verified" }, { ok: true, check: "unverified" }]), "unverified");
  assert.equal(outcome([{ ok: true, check: "verified" }, { ok: false, error: "x" }]), "partial");
  assert.equal(outcome([{ ok: false, safety: "blocked", error: "Action not approved" }]), "blocked");
  assert.equal(outcome([{ ok: true, check: "verified" }, { ok: false, uncertain: true }]), "unknown");
  assert.equal(outcome([], true), "cancelled");
  assert.equal(outcome([]), "unverified", "no steps is never 'completed'");
});
