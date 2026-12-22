// Matching what speech recognition heard against names that really exist on this Mac: installed apps and Chrome
// profiles. Recognisers mishear names they don't know ("ecultify" as "equity file", "Kiro" as "hero"), so a match
// compares how the words sound as well as how they're spelt, and only answers when one name is clearly closest.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

// A rough sound key: similar-sounding letters merged, vowels after the first letter dropped, repeats collapsed.
export function soundKey(s: string): string {
  let t = s.toLowerCase().replace(/[^a-z0-9]/g, "");
  t = t.replace(/ph/g, "f").replace(/ck/g, "k").replace(/qu/g, "k").replace(/[qc]/g, "k").replace(/x/g, "ks").replace(/z/g, "s").replace(/v/g, "f").replace(/y/g, "i");
  if (!t) return "";
  const rest = t.slice(1).replace(/[aeiouhw]/g, "");
  return (t[0] + rest).replace(/(.)\1+/g, "$1");
}
function edit(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return d[a.length][b.length];
}
const sim = (a: string, b: string) => (a && b ? 1 - edit(a, b) / Math.max(a.length, b.length) : 0);
const letters = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
// How alike a heard phrase and a name are, 0 to 1: the better of spelling and sound.
export function likeness(heard: string, name: string): number {
  const a = letters(heard), b = letters(name);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const ka = soundKey(a), kb = soundKey(b);
  // Sound keys of short words are too alike ("file" and "Fellou" are both "fl"): only longer ones count.
  return Math.max(sim(a, b), ka.length >= 3 && kb.length >= 3 ? 0.95 * sim(ka, kb) : 0);
}

const FILLER = new Set(["open", "launch", "start", "switch", "to", "go", "use", "select", "pick", "choose", "the", "a", "an", "my", "in", "on", "with", "of",
  "app", "application", "profile", "profiles", "chrome", "google", "browser", "please", "can", "could", "you", "for", "me", "tab", "window", "one", "named", "called", "and", "now", "just", "ok", "okay", "so"]);
// The words of a command that could be the name: everything but the filler.
export const nameWords = (said: string) => said.toLowerCase().replace(/[^a-z0-9@.\s]/g, " ").split(/\s+/).filter((w) => w && !FILLER.has(w));

export type Match<T> = { item: T; score: number } | { ambiguous: T[] } | null;
// The name closest to any run of one to three of the spoken words. A match needs a fair likeness and a clear lead
// over the next name; names that are the same apart from case are one candidate (the caller decides between them).
// Every item scored against runs of one to three spoken words, best first.
export function rank<T>(said: string, items: T[], name: (t: T) => string): { item: T; score: number }[] {
  const w = nameWords(said);
  const spans: string[] = [];
  for (let n = 1; n <= 3; n++) for (let i = 0; i + n <= w.length; i++) spans.push(w.slice(i, i + n).join(" "));
  return items.map((item) => ({ item, score: spans.length ? Math.max(...spans.map((s) => likeness(s, name(item)))) : 0 })).sort((a, b) => b.score - a.score);
}
export function bestMatch<T>(said: string, items: T[], name: (t: T) => string, min = 0.6): Match<T> {
  if (!nameWords(said).length || !items.length) return null;
  const scored = rank(said, items, name);
  const top = scored[0];
  if (top.score < min) return null;
  const same = scored.filter((x) => letters(name(x.item)) === letters(name(top.item)));
  if (same.length > 1) return { ambiguous: same.map((x) => x.item) };
  const next = scored.find((x) => letters(name(x.item)) !== letters(name(top.item)));
  if (next && top.score - next.score < 0.12 && top.score < 0.95) return { ambiguous: [top.item, next.item] };
  return { item: top.item, score: top.score };
}

// ---------- installed apps ----------
let appCache: { at: number; names: string[] } | undefined;
export function installedApps(): string[] {
  if (appCache && Date.now() - appCache.at < 60_000) return appCache.names;
  const dirs = ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities", path.join(homedir(), "Applications")];
  const names = new Set<string>();
  for (const d of dirs) { try { for (const f of readdirSync(d)) if (f.endsWith(".app")) names.add(f.slice(0, -4).replace(/\u200e/g, "")); } catch {} }
  appCache = { at: Date.now(), names: [...names] };
  return appCache.names;
}

// What people call apps, by the installed app's name.
const SPOKEN_ALIASES: Record<string, string> = { "vs code": "Visual Studio Code", "vscode": "Visual Studio Code", "code": "Visual Studio Code", "chrome": "Google Chrome",
  "google chrome": "Google Chrome", "apple music": "Music", "itunes": "Music", "settings": "System Settings", "system preferences": "System Settings",
  "word": "Microsoft Word", "excel": "Microsoft Excel", "powerpoint": "Microsoft PowerPoint", "teams": "Microsoft Teams", "outlook": "Microsoft Outlook" };
// Words that aren't an app's name: "open app" must not open whichever app has "app" in its name.
const GENERIC = /^(app|apps|application|applications|it|that|this|one|something|thing|program|the app)$/i;
// "K I R O", "hero spelt K I R O": spelled letters are the name.
export function spelled(said: string): string | undefined {
  const m = said.match(/\b(?:spelt|spelled|spelling|spell(?:ed)?(?: it)?(?: as)?|that'?s)\s+((?:[a-z]\b[\s.,-]*){2,}|[a-z0-9]{2,})\s*$/i);
  if (m) return m[1].replace(/[\s.,-]+/g, "");
  const letters = said.match(/(?:^|\s)((?:[a-z]\s+){2,}[a-z])\s*$/i);
  return letters ? letters[1].replace(/\s+/g, "") : undefined;
}
export type AppResolution = { name: string; changed: boolean } | { generic: true } | { unknown: true };
// The installed app a spoken name means. An exact, prefix or contained name is left as it is (blinkd finds those
// itself); otherwise the closest-sounding installed app, if one is clearly closest.
export function resolveApp(spoken: string, apps = installedApps()): AppResolution {
  const raw = (spelled(spoken) ?? spoken).replace(/\b(the|my|app|application)\b/gi, " ").replace(/\s+/g, " ").trim();
  if (!raw || GENERIC.test(raw) || GENERIC.test(spoken.trim())) return { generic: true };
  const alias = SPOKEN_ALIASES[raw.toLowerCase()];
  if (alias && apps.some((a) => a.toLowerCase() === alias.toLowerCase())) return { name: alias, changed: true };
  const q = raw.toLowerCase();
  const exact = apps.find((a) => a.toLowerCase() === q);
  if (exact) return { name: exact, changed: exact !== spoken.trim() };
  if (!apps.length || apps.some((a) => { const n = a.toLowerCase(); return n === q || n.startsWith(q) || (q.length > 3 && n.includes(q)); })) return { name: raw, changed: raw !== spoken.trim() };
  if (/^(google )?chrome$|^opera( gx)?$|^vs ?code$|^settings$|^word$|^excel$|^teams$/i.test(q)) return { name: raw, changed: false }; // blinkd's aliases
  // A short name has to be almost exact: "bed" is not Zed.
  const m = bestMatch(raw, apps, (a) => a, letters(raw).length <= 3 ? 0.8 : 0.62);
  return m && "item" in m ? { name: m.item, changed: true } : { unknown: true };
}

// ---------- Chrome profiles ----------
export type ChromeProfile = { dir: string; name: string; email: string; n: number };
// In the order Chrome's profile picker shows them (profiles_order), numbered from 1.
export function chromeProfilesInOrder(): ChromeProfile[] {
  const file = path.join(homedir(), "Library/Application Support/Google/Chrome/Local State");
  if (!existsSync(file)) return [];
  try {
    const p = JSON.parse(readFileSync(file, "utf8")).profile ?? {};
    const cache: Record<string, { name?: string; user_name?: string }> = p.info_cache ?? {};
    const order: string[] = Array.isArray(p.profiles_order) && p.profiles_order.length ? p.profiles_order : Object.keys(cache);
    return order.filter((d) => cache[d]).map((dir, i) => ({ dir, name: String(cache[dir].name ?? dir), email: String(cache[dir].user_name ?? ""), n: i + 1 }));
  } catch { return []; }
}
const ORDINALS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  eleventh: 11, twelfth: 12, last: -1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
// "the fifth one", "profile 5", "number five", "the 5th profile".
export function ordinal(said: string): number | undefined {
  const t = said.toLowerCase();
  const m = t.match(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|last)\b/) ?? t.match(/\b(?:number|profile|no\.?)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\b/) ?? t.match(/\b(\d{1,2})(?:st|nd|rd|th)\b/);
  if (!m) return undefined;
  return ORDINALS[m[1]] ?? Number(m[1]);
}
