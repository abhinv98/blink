// Everyday phrasings handled without a model, and look-alikes that must not be: each wrong instant action is worse
// than asking a model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fastPlan } from "../src/fastpath.ts";
import { checkStep } from "../src/policy.ts";
const steps = (t: string) => fastPlan(t)?.steps ?? null;

test("the release's everyday phrases need no model", () => {
  assert.deepEqual(steps("Fire up Calculator."), [{ cmd: "open_app", args: { name: "calculator" } }]);
  assert.deepEqual(steps("Bring Safari to the front."), [{ cmd: "open_app", args: { name: "safari" } }]);
  assert.deepEqual(steps("Go to my second tab."), [{ cmd: "key", args: { combo: "cmd+2" } }]);
  assert.deepEqual(steps("Get rid of this tab."), [{ cmd: "key", args: { combo: "cmd+w" } }]);
  assert.deepEqual(steps("Go back a page."), [{ cmd: "key", args: { combo: "cmd+[" } }]);
  assert.deepEqual(steps("Make the text bigger."), [{ cmd: "key", args: { combo: "cmd+=" } }]);
  const down = steps("Turn the sound down a little.");
  assert.equal(down?.[0].cmd, "volume");
  assert.ok((down?.[0].args?.change as number) < 0 && (down?.[0].args?.change as number) >= -10, "a little, not a lot");
  assert.deepEqual(steps("set the volume to 30"), [{ cmd: "volume", args: { set: 30 } }]);
  assert.deepEqual(steps("mute"), [{ cmd: "volume", args: { mute: true } }]);
});

test("side by side is handled before the fast path (main.ts), so the fast path leaves it alone", () => {
  // main.ts matches "put/open X and Y side by side" itself and tiles with checked frames.
  assert.equal(fastPlan("Put Notes and Safari side by side."), null);
});

test("look-alikes go to a model rather than doing the wrong thing", () => {
  assert.equal(fastPlan("please open a fresh tab"), null, "not 'switch to a tab with fresh in its title'");
  assert.equal(fastPlan("open up a blank tab please"), null);
  assert.equal(fastPlan("set the volume to 300"), null, "out of range");
  assert.equal(fastPlan("get notes up and jot down buy milk"), null, "two actions");
  assert.equal(fastPlan("send this message"), null);
  assert.equal(fastPlan("close it"), null);
});

test("'type X into the terminal' names where, and the policy refuses a terminal before anything is typed", () => {
  const plan = fastPlan("type ls into the terminal");
  assert.deepEqual(plan?.steps, [{ cmd: "type", args: { text: "ls", app: "Terminal" } }]);
  assert.equal(checkStep(plan!.steps[0], { userCommand: "type ls into the terminal", origin: "user" }).kind, "block");
  assert.deepEqual(steps("write hello into notes"), [{ cmd: "type", args: { text: "hello", app: "Notes" } }]);
  // Not an app: the words are what to type.
  assert.deepEqual(steps("type I'm going into the city"), [{ cmd: "type", args: { text: "I'm going into the city" } }]);
  assert.deepEqual(steps("type meet me in the lobby"), [{ cmd: "type", args: { text: "meet me in the lobby" } }]);
});
