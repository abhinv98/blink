// From what a recogniser heard to a command Blink can carry out, with no model. Three parts:
//   intentOf(text)   what Blink would do with these words, or "model" when no instant command fits
//   correct(text)    near-miss words fixed against Blink's own commands ("open profile files" -> "open profile five"),
//                    only when the words as heard aren't a command and one known command is clearly closest
//   choose(...)      the live recogniser's words, or a second opinion (whisper) when the live ones aren't a command
import { fastPlan, normalize } from "./fastpath.ts";
import { isProfileCommand, PROFILE_LIST } from "./profiles.ts";
import { chromeProfilesInOrder, likeness, ordinal, rank, resolveApp } from "./names.ts";

// Questions Blink answers by reading the Mac (main.ts), no model needed.
export const COUNT_TABS = /^(?:(?:can|could) you )?(?:please )?(?:(?:tell|show) me )?(?:how many|the number of)\b.{0,40}\btabs?\b/i;
export const LIST_APPS = /^(?:(?:can|could) you )?(?:please )?(?:(?:what|which)\b.{0,30}\b(?:apps|applications|programs)\b.{0,25}\b(?:running|open|active)\b|(?:list|show(?: me)?|tell me)\b.{0,20}\b(?:running|open|active)?\s*(?:apps|applications|programs)\b(?!.*\b(?:folder|store)\b))/i;

const clean = (s: string) => s.replace(/[“”"?!.,]/g, " ").replace(/\s+/g, " ").trim();

// What Blink would do, as a short label: "open_app:Kiro", "key:cmd+w", "profile:ecultify", "profile#5", "model".
export function intentOf(raw: string): string {
  const text = clean(raw);
  if (!text) return "nothing";
  if (PROFILE_LIST.test(text)) return "list_profiles";
  if (COUNT_TABS.test(text)) return "count_tabs";
  if (LIST_APPS.test(text)) return "list_apps";
  const profiles = chromeProfilesInOrder();
  if (isProfileCommand(text) && profiles.length) {
    const n = ordinal(text);
    if (n) return `profile#${n}`;
    const top = rank(text, profiles, (p) => p.name)[0];
    return top && top.score >= 0.72 ? `profile:${top.item.name.toLowerCase()}` : "profile:?";
  }
  const plan = fastPlan(text);
  if (!plan) return "model";
  return plan.steps.map((s) => {
    const a = s.args ?? {};
    if (s.cmd === "open_app" || s.cmd === "quit_app") {
      const r = resolveApp(String(a.name ?? ""));
      if ("name" in r) return `${s.cmd}:${r.name}`;
      if ("generic" in r) return `${s.cmd}:?`;
      // Not an app on this Mac but a Chrome profile's name ("open abhinav"): that profile.
      const p = rank(String(a.name ?? ""), profiles, (x) => x.name)[0];
      return s.cmd === "open_app" && p && p.score >= 0.85 ? `profile:${p.item.name.toLowerCase()}` : `${s.cmd}:${a.name} (not installed)`;
    }
    if (s.cmd === "key") return `key:${a.combo}`;
    if (s.cmd === "volume") return `volume:${a.mute !== undefined ? (a.mute ? "mute" : "unmute") : typeof a.set === "number" ? `set ${a.set}` : Number(a.change) < 0 ? "down" : "up"}`;
    if (s.cmd === "open_url") { const q = String(a.url).match(/[?&]q=([^&]+)/); return q ? `search:${decodeURIComponent(q[1]).toLowerCase()}` : `open_url:${String(a.url).replace(/^https?:\/\//, "").replace(/\/$/, "")}`; }
    return `${s.cmd}:${JSON.stringify(a)}`;
  }).join(" + ");
}
export const understood = (intent: string) => intent !== "model" && intent !== "nothing" && !intent.includes("?") && !intent.includes("(not installed)") && !/^search:(for|the|a|on|about|me)?$/.test(intent);
// Commands that are complete as soon as they're said. "Open Notes" and "search for" often go on ("…and type buy
// milk", "…best pizza"), so those wait the usual time; so does anything ending on a word like "and", "for", "the".
const ENDS = /^(key:|volume:|count_tabs|list_apps|list_profiles|quit_app:|profile[#:])/;
const DANGLING = /\b(and|then|for|the|a|an|to|of|in|on|with|type|write|open|search|my|at|from|into|about|called|named)$/i;
export const completeNow = (text: string) => { const i = intentOf(correct(text).text); return understood(i) && ENDS.test(i) && !DANGLING.test(clean(text)); };

// Blink's own commands, the way people say them. A slot word ({n}, {app}) matches any word there.
const COMMANDS = [
  "close all the tabs", "close this tab", "get rid of this tab", "new tab", "open a new tab", "next tab", "previous tab", "reopen the tab",
  "go to my {n} tab", "go to tab {n}", "go back", "go back a page", "go forward", "reload the page",
  "make the text bigger", "make the text smaller", "zoom in", "zoom out", "scroll down", "scroll up",
  "turn the sound up", "turn the sound down", "turn the sound down a little", "turn the sound up a little", "mute", "unmute",
  "open profile {n}", "open the {n} profile", "what profiles do i have", "how many tabs do i have", "what apps are running",
  "open {app}", "close {app}", "quit {app}", "switch to {app}",
];
const NUMBERS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "last"];
const SMALL = new Set(["the", "a", "an", "this", "that", "my", "to", "of", "in", "on", "it"]);
const FILLER = new Set(["please", "uh", "um", "now", "ok", "okay", "so", "just", "hey", "blink", "can", "you", "could", "would"]);
const wordsOf = (s: string) => normalize(clean(s)).split(" ").filter((w) => w && !FILLER.has(w));
// How a heard word fits a command word: 1 the same or alike enough, 0 not.
const fits = (heard: string, want: string) => (want === "{app}" ? 1 : want === "{n}" ? (NUMBERS.some((n) => likeness(heard, n) >= 0.6) ? 1 : 0) : heard === want || likeness(heard, want) >= 0.6 ? 1 : 0);
function alignment(heard: string[], want: string[]): number {
  // "quit {app}": the command's words must all fit the start; whatever follows is the app, however many words.
  if (want.at(-1) === "{app}") {
    const head = want.slice(0, -1);
    return heard.length > head.length && head.every((w, i) => fits(heard[i], w)) ? 1 : 0;
  }
  const d = Array.from({ length: heard.length + 1 }, () => Array(want.length + 1).fill(0));
  for (let i = 1; i <= heard.length; i++) for (let j = 1; j <= want.length; j++) d[i][j] = Math.max(d[i - 1][j], d[i][j - 1], d[i - 1][j - 1] + fits(heard[i - 1], want[j - 1]));
  // Every word that carries the meaning ("sound", "tab", "bigger") must have a match: "turn the light down" isn't the
  // volume. Only small words ("the", "a", "this") may be misheard as other small words.
  if (!want.filter((w) => !SMALL.has(w)).every((w) => heard.some((h) => fits(h, w)))) return 0;
  return d[heard.length][want.length] / Math.max(heard.length, want.length);
}
// Near-miss words fixed against Blink's commands, keeping the heard word for {app} and the closest number for {n}.
export function correct(raw: string): { text: string; from?: string } {
  const text = clean(raw);
  if (understood(intentOf(text))) return { text };
  const heard = wordsOf(text);
  if (heard.length < 1 || heard.length > 8) return { text };
  const scored = COMMANDS.map((c) => ({ c, score: alignment(heard, c.split(" ")) })).sort((a, b) => b.score - a.score);
  const [best, next] = scored;
  if (!best || best.score < 0.75 || (next && best.score - next.score < 0.1 && best.c.split(" ").length === next.c.split(" ").length)) return { text };
  // Rebuild: the command's words, the heard words in the slots.
  const want = best.c.split(" ");
  const out: string[] = [];
  let i = 0;
  for (const w of want) {
    if (w === "{app}") { out.push(heard.slice(i).join(" ")); i = heard.length; continue; }
    while (i < heard.length && !fits(heard[i], w) && heard.length - i > want.length - out.length) i++;
    if (w === "{n}") { const h = heard[i] ?? ""; out.push(NUMBERS.map((n) => ({ n, s: likeness(h, n) })).sort((a, b) => b.s - a.s)[0].n); }
    else out.push(w);
    if (i < heard.length && fits(heard[i], w)) i++;
  }
  const fixed = out.join(" ").trim();
  return understood(intentOf(fixed)) ? { text: fixed, from: text } : { text };
}

// The words to act on: the live recogniser's (corrected), or the second opinion's when the live ones aren't a command
// and the second opinion's are. secondOpinion is called only then, so it costs time only for those commands.
export async function choose(live: string, secondOpinion?: () => Promise<string>): Promise<{ text: string; intent: string; used: "live" | "second"; corrected?: string }> {
  // No words from the live recogniser: a breath, a cough, a sound. whisper would make words up, so it isn't asked.
  if (!clean(live)) return { text: "", intent: "nothing", used: "live" };
  const a = correct(live), ia = intentOf(a.text);
  if (understood(ia) || !secondOpinion) return { text: a.text, intent: ia, used: "live", corrected: a.from };
  const b = correct(await secondOpinion().catch(() => "")), ib = intentOf(b.text);
  if (understood(ib)) return { text: b.text, intent: ib, used: "second", corrected: b.from };
  return { text: a.text, intent: ia, used: "live", corrected: a.from };
}
