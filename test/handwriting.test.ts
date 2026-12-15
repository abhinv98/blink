import { test } from "node:test";
import assert from "node:assert/strict";
import { handwrite } from "../src/handwriting.ts";

test("handwriting stays in its box and writes at a human pace", () => {
  const strokes = handwrite("I'm not a robot", { x: 100, y: 200, w: 600, h: 120 });
  const all = strokes.flat();
  assert.ok(strokes.length >= 15);
  assert.ok(all.every(([x, y]) => x >= 95 && x <= 705 && y >= 190 && y <= 330));
  const seconds = all.reduce((a, p) => a + p[2], 0) / 1000;
  assert.ok(seconds > 2 && seconds < 15, `${seconds}s`);
});
