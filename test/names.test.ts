// Misheard names matched to what is really on the Mac, from the owner's first hands-free session.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rank, resolveApp, ordinal, spelled } from "../src/names.ts";
import { fastPlan } from "../src/fastpath.ts";
const { recoverTextCall, recoveredValueSaid } = await import("../src/loop-agent.ts");

const PROFILES = ["abhinav", "Anjali", "Asiaverse", "Dummy", "ecultify", "Harshita", "Khushi", "Metaevents", "Nickelodeon", "PM", "Podar", "proj", "Simple", "Work", "Yati"];
const top = (said: string) => { const r = rank(said, PROFILES, (x) => x); return { name: r[0].item, score: r[0].score, lead: r[0].score - r[1].score }; };

test("profile names: exact names match clearly; mishearings rank the right profile first", () => {
  for (const said of ["open the anjali profile", "open podar profile", "OK open the Abhinav profile"]) assert.ok(top(said).score >= 0.95, said);
  // What Apple's recogniser heard for "ecultify": not clear enough to open, but first when Blink asks which one.
  for (const said of ["Open the equal file profile", "Open equity file profile", "Open prequalify profile", "open equity advertising profile"]) assert.equal(top(said).name, "ecultify", said);
  assert.ok(top("open the zebra profile").score < 0.6, "nothing like it");
});

test("ordinals: 'the fifth profile', 'profile 5', 'the 2nd one'", () => {
  assert.equal(ordinal("open the fifth profile"), 5);
  assert.equal(ordinal("open profile 5"), 5);
  assert.equal(ordinal("the 2nd one"), 2);
  assert.equal(ordinal("open the abhinav profile"), undefined);
});

test("apps: spelled names, misheard names and 'open app' with no name", () => {
  const apps = ["Kiro", "Calculator", "Notes", "Google Chrome", "Fellou", "App Store", "Safari"];
  assert.deepEqual(resolveApp("the hero app hero spelt SKIRO", apps), { name: "Kiro", changed: true });
  assert.deepEqual(resolveApp("K I R O", apps), { name: "Kiro", changed: true });
  assert.deepEqual(resolveApp("app", apps), { generic: true });
  assert.deepEqual(resolveApp("calculator", apps), { name: "Calculator", changed: true }, "an exact name, as installed");
  assert.deepEqual(resolveApp("calc", apps), { name: "calc", changed: false }, "a prefix: blinkd finds it itself");
  assert.deepEqual(resolveApp("equal file profile", apps), { unknown: true }, "no wild guesses");
  assert.equal(spelled("open the hero app spelt K I R O"), "KIRO");
  assert.deepEqual(fastPlan("open the hero app hero spelt skiro")?.steps, [{ cmd: "open_app", args: { name: "skiro" } }]);
});

test("a one-argument call written as text runs, but only on a target the user named", () => {
  const names = ["open_app", "open_url", "click_named", "switch_tab"];
  const one = (n: string) => ({ open_app: "name", open_url: "url", click_named: "query", switch_tab: "query" } as Record<string, string>)[n];
  const rec = (said: string, text: string) => recoverTextCall(text, names, () => false, one, (n: string, v: string) => recoveredValueSaid(n, v, said));
  assert.deepEqual(rec("Open the app KIRO", "open_app Kiro"), { name: "open_app", arguments: { name: "Kiro" } });
  assert.deepEqual(rec("open notes", "open_app(Notes)"), { name: "open_app", arguments: { name: "Notes" } });
  assert.deepEqual(rec("open the abhinav profile", 'click_named "Open abhinav profile"'), { name: "click_named", arguments: { query: "Open abhinav profile" } });
  assert.equal(rec("Open the first one", "open_url https://www.google.com"), null, "a site nobody named");
  assert.equal(rec("open spotify", "open_app Messages"), null, "an app nobody named");
  assert.equal(rec("type hello", 'type_text "hello"'), null, "typing is never recovered");
});

test("from the second session: closing tabs isn't a profile command; close all tabs is instant and asks first", async () => {
  const { isProfileCommand } = await import("../src/profiles.ts");
  assert.equal(isProfileCommand("No can you close all the current tabs that are open in the ecultify chrome profile"), false);
  assert.equal(isProfileCommand("can you open the ecultify profile"), true);
  assert.equal(isProfileCommand("open profile 5"), true);
  assert.deepEqual(fastPlan("close all the tabs")?.steps, [{ cmd: "key", args: { combo: "cmd+shift+w" } }]);
  assert.deepEqual(fastPlan("can you close all the current tabs")?.steps, [{ cmd: "key", args: { combo: "cmd+shift+w" } }]);
  assert.equal(fastPlan("Can you close close all the tabs"), null, "a garbled command still goes to a model");
  const { checkStep } = await import("../src/policy.ts");
  assert.equal(checkStep({ cmd: "key", args: { combo: "cmd+shift+w" } }, { userCommand: "close all the tabs", origin: "user" }).kind, "ok", "the native check asks before the window closes");
});

test("intent mode doesn't search the web unless asked to", async () => {
  const { ground } = await import("../src/intent.ts");
  assert.equal(ground("Scanner of the number of pro apps in chrome", [{ action: "web_search", value: "number of pro apps in chrome" }]).ok, false);
  assert.equal(ground("search for pro apps in chrome", [{ action: "web_search", value: "pro apps in chrome" }]).ok, true);
});
