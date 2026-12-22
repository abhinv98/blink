import { test } from "node:test";
import assert from "node:assert/strict";
import { Focus } from "../src/focus.ts";

// A fake desktop: tracks which app is in front and what was activated. No real keystrokes.
function desktop(front: string) {
  const calls: string[] = [];
  const native = {
    front,
    async call(cmd: string, args: Record<string, unknown> = {}) {
      calls.push(`${cmd}${args.name ? ` ${args.name}` : ""}`);
      if (cmd === "frontmost") return { id: 0, ok: true, ms: 0, name: native.front };
      if (cmd === "open_app") { native.front = String(args.name); return { id: 0, ok: true, ms: 0 }; }
      return { id: 0, ok: true, ms: 0 };
    },
  };
  return { native, calls };
}

test("keys go to the app you were using when Blink's terminal is in front", async () => {
  const d = desktop("Google Chrome");
  const f = new Focus(d.native as never);
  await f.track(); // you were in Chrome
  d.native.front = "Terminal"; // then switched to the terminal running Blink
  const r = await f.ensure();
  assert.deepEqual(r, { ok: true, switchedTo: "Google Chrome" });
  assert.equal(d.native.front, "Google Chrome");
});

test("refuses rather than sending keys to the terminal when there is no other app", async () => {
  const d = desktop("Terminal");
  const f = new Focus(d.native as never);
  await f.track();
  const r = await f.ensure();
  assert.equal(r.ok, false);
  assert.ok(!d.calls.some((c) => c.startsWith("open_app")));
});

test("refuses to type into Blink's own desktop window", async () => {
  const d = desktop("Google Chrome");
  const f = new Focus(d.native as never);
  await f.track();
  d.native.front = "Blink";
  assert.equal(f.current("Blink"), "Google Chrome");
  const r = await f.ensure();
  assert.deepEqual(r, { ok: true, switchedTo: "Google Chrome" });
});

test("leaves focus alone when a normal app is in front", async () => {
  const d = desktop("Opera GX");
  const f = new Focus(d.native as never);
  assert.deepEqual(await f.ensure(), { ok: true });
  assert.ok(!d.calls.some((c) => c.startsWith("open_app")));
});
