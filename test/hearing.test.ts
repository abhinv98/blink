// From heard words to a command: near-miss words corrected against Blink's commands, but never a sentence that
// isn't one; and whisper consulted only when the live words aren't a command.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { correct, intentOf, choose } from "../src/hearing.ts";

// Chrome profiles are read from the home folder; a fixed set of five makes "profile five" mean the same on any Mac.
function withFiveChromeProfiles(t: { after(fn: () => void): void }) {
  const home = mkdtempSync(path.join(tmpdir(), "blink-hearing-"));
  const dir = path.join(home, "Library", "Application Support", "Google", "Chrome");
  mkdirSync(dir, { recursive: true });
  const order = ["Default", "Profile 1", "Profile 2", "Profile 3", "Profile 4"];
  const info_cache = Object.fromEntries(order.map((d, i) => [d, { name: `Person ${i + 1}`, user_name: "" }]));
  writeFileSync(path.join(dir, "Local State"), JSON.stringify({ profile: { profiles_order: order, info_cache } }));
  const realHome = process.env.HOME;
  process.env.HOME = home;
  t.after(() => { process.env.HOME = realHome; rmSync(home, { recursive: true, force: true }); });
}

test("near misses from the owner's recordings become the command", (t) => {
  withFiveChromeProfiles(t);
  assert.equal(correct("Make a text figure please").text, "make the text bigger");
  assert.equal(correct("Get rid of the stab").text, "get rid of this tab");
  assert.equal(correct("Quirt VS Code").text, "quit vs code");
  assert.equal(intentOf(correct("Open profile files").text), "profile#5");
});

test("sentences that aren't commands stay as they are", () => {
  for (const s of ["make a cup of tea", "close the door", "turn the light down a little", "what time is it", "go back home", "summarize this page", "send this message", "it's over please go to the next screen"]) {
    assert.equal(correct(s).from, undefined, s);
  }
  assert.notEqual(intentOf("go to bed"), "open_app:Zed", "a short word isn't a loose app match");
});

test("whisper is asked only when the live words aren't a command", async () => {
  let asked = 0;
  const second = async () => { asked++; return "Quit VS Code"; };
  const a = await choose("Close all tabs", second);
  assert.equal(a.intent, "key:cmd+shift+w"); assert.equal(asked, 0);
  const b = await choose("Quit me a score", second);
  assert.equal(b.used, "second"); assert.equal(b.intent.startsWith("quit_app:"), true); assert.equal(asked, 1);
});

test("the long ways of saying close all tabs and turn it down", () => {
  assert.equal(intentOf("Now close all tabs that are open in chrome right now"), "key:cmd+shift+w");
  assert.equal(intentOf("tabs that are open close them all"), "key:cmd+shift+w");
  assert.equal(intentOf("Turn the sound down a little bit"), "volume:down");
});
