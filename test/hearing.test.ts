// From heard words to a command: near-miss words corrected against Blink's commands, but never a sentence that
// isn't one; and whisper consulted only when the live words aren't a command.
import { test } from "node:test";
import assert from "node:assert/strict";
import { correct, intentOf, choose } from "../src/hearing.ts";

test("near misses from the owner's recordings become the command", () => {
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
