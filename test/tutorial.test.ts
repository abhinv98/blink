import { test } from "node:test";
import assert from "node:assert/strict";
import { Tutorial } from "../src/tutorial.ts";

function fake() {
  const calls: { hud?: [string, string]; draw?: Record<string, unknown> }[] = [];
  return { calls, native: { hud: (t: string, s: string) => calls.push({ hud: [t, s] }), call: (_c: string, a: Record<string, unknown>) => { calls.push({ draw: a }); return Promise.resolve({ ok: true }); } } };
}

test("tutorial: pause holds the step, resume carries on, stop clears everything at once", () => {
  const f = fake();
  let ended = false;
  const t = new Tutorial(f.native as never, "Right Option", 1440, 900, () => { ended = true; });
  t.start();
  assert.equal(t.active, true);
  assert.ok(f.calls.some((c) => (c.draw?.items as unknown[] | undefined)?.length), "first step drawn");
  assert.equal(t.handle("pause"), true);
  assert.match(f.calls.at(-1)?.hud?.[0] ?? "", /Paused/);
  assert.equal(t.handle("resume"), true);
  assert.equal(t.active, true);
  assert.equal(t.handle("stop"), true);
  assert.equal(t.active, false);
  assert.ok(ended);
  assert.deepEqual(f.calls.findLast((c) => c.draw)?.draw, { clear: true });
});

test("tutorial: saying anything else ends the tour and lets the command through", () => {
  const f = fake();
  const t = new Tutorial(f.native as never, "Right Option", 1440, 900, () => {});
  t.start();
  assert.equal(t.handle("open safari"), false);
  assert.equal(t.active, false);
});
