// Chrome profile commands, with no model: "what profiles do I have", "open the ecultify profile", "open profile 5",
// "open the fifth one" (after a list). Names are matched against Chrome's real profile list, because speech
// recognition mishears names it doesn't know. A doubtful match is asked about with options, never guessed.
import { chromeProfilesInOrder, ordinal, rank, type ChromeProfile } from "./names.ts";
import { executePlan, type FastRun } from "./fastrun.ts";
import type { Native } from "./native.ts";
import type { Task } from "./task.ts";

export const PROFILE_LIST = /^(?:(?:ok|okay|so)[, ]+)?(?:(?:can|could) you )?(?:please )?(?:(?:what|which) (?:are )?(?:the |my )?(?:chrome )?profiles|(?:list|show(?: me)?|tell me)\b.{0,25}\bprofiles?\b(?!.*\b(?:open|launch|switch)\b))/i;
// Opening has to be what the command starts with: "close the tabs that are open in my ecultify profile" is about tabs.
const OPEN = /^(?:(?:ok|okay|so|now|yes|no|hey blink|blink)[, ]+)*(?:(?:can|could|would) you |please |just |i want to |i'd like to )*(?:open|launch|start|switch to|use|select|pick|choose|go to)\b/i;
const NOT_OPENING = /\b(close|quit|shut|delete|remove|tabs?|bookmark|history|download)\b/i;
const NTH = /^(?:(?:ok|okay|so|now)[, ]+)?(?:(?:can|could) you )?(?:please )?(?:open|select|pick|choose|use)?\s*(?:the\s+)?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last|\d{1,2}(?:st|nd|rd|th)?)\s*(?:one|profile)?$/i;

let listedAt = 0;
// Is this a profile command? "open the fifth one" counts only shortly after Blink listed the profiles.
export const isProfileCommand = (said: string) => PROFILE_LIST.test(said) || (OPEN.test(said.trim()) && /\bprofiles?\b/i.test(said) && !NOT_OPENING.test(said)) || (NTH.test(said.trim()) && Date.now() - listedAt < 180_000);

export type ProfileResult = { ok: boolean; message: string; run?: FastRun };
export async function profileCommand(said: string, o: { native: Pick<Native, "call">; ask: (q: string, options?: string[]) => Promise<string>; task: Task; focus: { ensure(): Promise<{ ok: boolean }> }; dry?: boolean }): Promise<ProfileResult | null> {
  const profiles = chromeProfilesInOrder();
  if (!profiles.length) return null; // no Chrome profiles here: the rest of Blink handles it
  const twins = (p: ChromeProfile) => profiles.filter((x) => x.name.toLowerCase() === p.name.toLowerCase()).length > 1;
  const label = (p: ChromeProfile) => (twins(p) ? `${p.name} (${p.email || p.dir})` : p.name);
  if (PROFILE_LIST.test(said)) {
    listedAt = Date.now();
    return { ok: true, message: `Chrome profiles: ${profiles.map((p) => `${p.n}. ${label(p)}`).join(", ")}. Say "open profile 5" or its name.` };
  }
  const choose = async (options: ChromeProfile[], why: string) => {
    const shown = options.slice(0, 4);
    const answer = await o.ask(`${why} Which one?`, shown.map(label));
    if (o.task.cancelled || /^(no\b|no answer|stop|cancel|never ?mind)/i.test(answer.trim())) return undefined;
    const n = ordinal(answer);
    if (n) return n === -1 ? shown.at(-1) : shown[n - 1];
    // A word only one option has ("databank", "98abrai"): that one.
    const words = answer.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3 && !["gmail", "yes", "that", "this", "with", "the", "one", "profile"].includes(w));
    const only = shown.filter((p) => words.some((w) => `${p.name} ${p.email}`.toLowerCase().includes(w)));
    if (only.length === 1) return only[0];
    const m = rank(answer, shown, (p) => `${p.name} ${p.email}`)[0];
    if (m && m.score >= 0.5) return m.item;
    // "Yes" (or "yes, that one") takes the first option, which is the closest.
    return /^(yes|yeah|yep|sure|ok|okay|that one|this one)\b/i.test(answer.trim()) ? shown[0] : undefined;
  };
  let pick: ChromeProfile | undefined;
  const n = ordinal(said);
  if (n) pick = n === -1 ? profiles.at(-1) : profiles.find((p) => p.n === n);
  else {
    const ranked = rank(said, profiles, (p) => p.name);
    const top = ranked[0];
    const same = ranked.filter((x) => x.item.name.toLowerCase() === top.item.name.toLowerCase());
    const next = ranked.find((x) => x.item.name.toLowerCase() !== top.item.name.toLowerCase());
    const clear = top.score >= 0.72 && (!next || top.score - next.score >= 0.12);
    if (clear && same.length === 1) pick = top.item;
    else if (clear) pick = await choose(same.map((x) => x.item), `There are ${same.length} profiles called ${top.item.name}.`);
    // Misheard: the closest names, for the user to pick from (a likeness under 0.4 isn't worth offering).
    else if (top.score >= 0.4) pick = await choose(ranked.filter((x) => x.score >= 0.4).map((x) => x.item), "I'm not sure which profile you mean.");
    else return { ok: false, message: `I couldn't find a Chrome profile like that. Say "what profiles do I have" to hear the list.` };
  }
  if (!pick) return { ok: false, message: n ? `There's no profile ${n}: Chrome has ${profiles.length}.` : "No profile opened." };
  const run = await executePlan({ label: `Chrome (${pick.name})`, steps: [{ cmd: "open_app", args: { name: "Google Chrome", profile: pick.dir, profileName: pick.name } }] },
    { native: o.native, focus: o.focus, task: o.task, userCommand: said, dry: o.dry, stopped: () => o.task.cancelled });
  return { ok: !run.error, message: run.error ? `Couldn't open ${label(pick)}: ${run.error}` : `Opened Chrome as ${label(pick)}.`, run };
}
