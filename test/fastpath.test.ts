import { test } from "node:test";
import assert from "node:assert/strict";
import { fastPlan } from "../src/fastpath.ts";
import { appName, closestProfile } from "../src/fastpath.ts";

const step = (t: string) => fastPlan(t)?.steps[0] ?? null;

test("shortcuts", () => {
  assert.deepEqual(step("hey blink open a new tab please"), { cmd: "key", args: { combo: "cmd+t" } });
  assert.deepEqual(step("Close tab."), { cmd: "key", args: { combo: "cmd+w" } });
  assert.deepEqual(step("press command shift t"), { cmd: "key", args: { combo: "cmd+shift+t" } });
});
test("apps and sites", () => {
  assert.deepEqual(step("Open Safari"), { cmd: "open_app", args: { name: "safari" } });
  assert.deepEqual(step("open github.com"), { cmd: "open_url", args: { url: "github.com" } });
  assert.deepEqual(step("go to youtube"), { cmd: "open_url", args: { url: "https://www.youtube.com" } });
  assert.deepEqual(step("quit calculator"), { cmd: "quit_app", args: { name: "calculator" } });
});
test("a URL in a named browser", () => {
  assert.deepEqual(step("in chrome open a new tab and go to en.wikipedia.org/wiki/Mowgli"),
    { cmd: "open_url", args: { url: "en.wikipedia.org/wiki/Mowgli", app: "chrome" } });
  assert.equal(fastPlan("in chrome find the cheapest flight to goa"), null);
});
test("from real use: websites and closing", () => {
  assert.deepEqual(step("Open Wikipedia"), { cmd: "open_url", args: { url: "https://en.wikipedia.org" } });
  assert.equal(fastPlan("Close the browser setting"), null); // never "quit an app called the browser setting"
  assert.equal(fastPlan("Can you close close all the tabs"), null);
  assert.equal(fastPlan("close this"), null);
  assert.deepEqual(step("quit spotify"), { cmd: "quit_app", args: { name: "spotify" } });
});
test("search and type", () => {
  assert.equal(step("search lofi music on youtube")?.args?.url, "https://www.youtube.com/results?search_query=lofi%20music");
  assert.deepEqual(step("type Hello World"), { cmd: "type", args: { text: "Hello World" } });
});
test("anything with intent goes to Claude", () => {
  assert.equal(fastPlan("open my latest email and reply thanks"), null);
  assert.equal(fastPlan("In Notes create a note called groceries"), null);
  assert.equal(fastPlan("close the window and then open notes"), null);
});

import { completedSteps } from "../src/agent.ts";
test("streamed steps are picked up as each one completes", () => {
  const full = '{"steps":[{"action":"press","ref":"ca1"},{"action":"type","text":"a \\"quoted\\" } brace"},{"action":"key","combo":"return"}],"done":true}';
  assert.equal(completedSteps(full.slice(0, 30)).length, 0);
  assert.equal(completedSteps(full.slice(0, 41)).length, 1);
  assert.deepEqual(completedSteps(full.slice(0, 90))[1], { action: "type", text: 'a "quoted" } brace' });
  assert.equal(completedSteps(full).length, 3);
});

import { fenced } from "../src/agent.ts";
test("open tabs are switched to, not reopened", () => {
  assert.deepEqual(step("go to the twitch tab"), { cmd: "switch_tab", args: { query: "twitch" } });
  assert.deepEqual(step("go back to the wikipedia tab"), { cmd: "switch_tab", args: { query: "wikipedia" } });
  assert.equal(fastPlan("open youtube")?.preferTab, "youtube");
  assert.deepEqual(step("new tab"), { cmd: "key", args: { combo: "cmd+t" } });
});
test("private apps stay closed unless you name them", () => {
  assert.match(fenced("Messages", "check what's new on my screen") ?? "", /private/);
  assert.match(fenced('tell application "Tailscale" to activate', "show me something cool") ?? "", /private/);
  assert.equal(fenced("Messages", "open messages and read the last one"), null);
  assert.equal(fenced("Google Chrome", "anything"), null);
});

import { partialString } from "../src/agent.ts";
test("a diagram is read while it is still streaming in", () => {
  const full = JSON.stringify({ title: "Food app", mermaid: 'flowchart LR\n  A["Order \\"now\\""] --> B\n  B --> C' });
  assert.equal(partialString(full.slice(0, 24), "mermaid"), null); // key not arrived yet
  assert.equal(partialString(full.slice(0, 40), "mermaid"), "flowchart");
  assert.equal(partialString(full, "mermaid"), 'flowchart LR\n  A["Order \\"now\\""] --> B\n  B --> C');
  assert.ok(partialString(full.slice(0, full.length - 6), "mermaid")!.startsWith("flowchart LR\n  A"));
});

test("find on page needs no model", () => {
  assert.deepEqual(step("Command F for terra on the page"), { cmd: "find_text", args: { query: "terra", highlight: true } });
  assert.deepEqual(step("find kipling on this page"), { cmd: "find_text", args: { query: "kipling", highlight: true } });
});

import { needsSmart } from "../src/agent.ts";
test("only planning, writing and multi-part requests get the bigger model", () => {
  assert.equal(needsSmart("find the parts of this page about the 1967 Disney film and highlight them"), false);
  assert.equal(needsSmart("open opera gx and search the different versions of mowgli through the years in different tabs"), true);
  assert.equal(needsSmart("reply all to the latest mail from Sam saying thanks"), true);
  assert.equal(needsSmart("open the Rudyard Kipling link on this page"), false);
});

test("searching the web searches for what you said, not for 'the web'", () => {
  assert.equal(step("search the web for posts about OpenAI Skydive")?.args?.url, "https://www.google.com/search?q=posts%20about%20openai%20skydive");
  assert.equal(step("google best biryani in bangalore")?.args?.url, "https://www.google.com/search?q=best%20biryani%20in%20bangalore");
});

test("links and buttons are pressed by name without a model", () => {
  assert.deepEqual(step("open the Rudyard Kipling link on this page"), { cmd: "press_text", args: { query: "rudyard kipling" } });
  assert.deepEqual(step("click the sign in button"), { cmd: "press_text", args: { query: "sign in" } });
});

test("side by side: spoken app names and a misheard profile name", () => {
  assert.equal(appName("Chrome"), "Google Chrome");
  assert.equal(appName("Opera GX"), "Opera GX");
  const profiles = [{ dir: "Profile 14", name: "ecultify", email: "" }, { dir: "Profile 54", name: "Yati", email: "" }, { dir: "Profile 15", name: "abhinav", email: "" }];
  assert.equal(closestProfile("Select Ecultify and open it.", profiles)?.dir, "Profile 14");
  assert.equal(closestProfile("select eaglify", profiles)?.dir, "Profile 14");
  assert.equal(closestProfile("the yati one", profiles)?.dir, "Profile 54");
  assert.equal(closestProfile("whatever", profiles), undefined);
});

test("multi-step commands go to a model instead of a wrong instant action", () => {
  assert.equal(step("search youtube for lofi beats")?.args?.url, "https://www.youtube.com/results?search_query=lofi%20beats");
  assert.equal(fastPlan("open a new tab and go to github.com"), null, "was open_url anewtabandgotogithub.com");
  assert.equal(fastPlan("search the web for mowgli and open the wikipedia result"), null);
  assert.equal(fastPlan("open a new tab, go to example.com and open the pricing link"), null);
  assert.equal(step("search for salt and pepper chips")?.args?.url, "https://www.google.com/search?q=salt%20and%20pepper%20chips");
  assert.deepEqual(step("open the terms and conditions link"), { cmd: "press_text", args: { query: "terms and conditions" } });
  assert.deepEqual(step("go to example. com"), { cmd: "open_url", args: { url: "example.com" } });
});

test("'the calculator app' opens Calculator without a model", () => {
  assert.deepEqual(step("launch the calculator app for me please"), { cmd: "open_app", args: { name: "calculator" } });
  assert.deepEqual(step("open the notes application"), { cmd: "open_app", args: { name: "notes" } });
  assert.equal(fastPlan("open a fresh window"), null, "not an app called 'a fresh window'");
  assert.equal(fastPlan("open my latest email"), null);
});
