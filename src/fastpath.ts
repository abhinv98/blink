// The fast path: common commands mapped straight to actions with no model call.
// Anything not matched here goes to Claude. Keep this list boring and unambiguous.

export type Step = { cmd: string; args?: Record<string, unknown> };
export type Plan = { label: string; steps: Step[]; preferTab?: string };

const KEYS: Record<string, string> = {
  "new tab": "cmd+t", "close tab": "cmd+w", "next tab": "ctrl+tab", "previous tab": "ctrl+shift+tab",
  "reload": "cmd+r", "refresh": "cmd+r", "reload page": "cmd+r", "go back": "cmd+[", "back": "cmd+[",
  "go forward": "cmd+]", "forward": "cmd+]", "copy": "cmd+c", "paste": "cmd+v", "cut": "cmd+x",
  "undo": "cmd+z", "redo": "cmd+shift+z", "select all": "cmd+a", "save": "cmd+s", "new window": "cmd+n",
  "find": "cmd+f", "scroll down": "pagedown", "scroll up": "pageup", "page down": "pagedown", "page up": "pageup",
  "enter": "return", "press enter": "return", "escape": "escape", "spotlight": "cmd+space",
  "zoom in": "cmd+=", "zoom out": "cmd+-", "mission control": "ctrl+up", "close window": "cmd+w",
  "reopen tab": "cmd+shift+t", "new incognito window": "cmd+shift+n", "address bar": "cmd+l",
};

const SITES: Record<string, string> = {
  youtube: "https://www.youtube.com", gmail: "https://mail.google.com", github: "https://github.com",
  google: "https://www.google.com", twitter: "https://x.com", x: "https://x.com", linkedin: "https://www.linkedin.com",
  instagram: "https://www.instagram.com", "google drive": "https://drive.google.com", drive: "https://drive.google.com",
  "google docs": "https://docs.google.com", "google sheets": "https://sheets.google.com", chatgpt: "https://chatgpt.com",
  claude: "https://claude.ai", netflix: "https://www.netflix.com", amazon: "https://www.amazon.in", reddit: "https://www.reddit.com",
  wikipedia: "https://en.wikipedia.org", wiki: "https://en.wikipedia.org", "google maps": "https://maps.google.com", maps: "https://maps.google.com",
  "whatsapp web": "https://web.whatsapp.com", flipkart: "https://www.flipkart.com", hotstar: "https://www.hotstar.com", "prime video": "https://www.primevideo.com",
  facebook: "https://www.facebook.com", "google calendar": "https://calendar.google.com", "google news": "https://news.google.com", perplexity: "https://www.perplexity.ai",
};

const WORD_KEYS: Record<string, string> = {
  command: "cmd", cmd: "cmd", control: "ctrl", ctrl: "ctrl", option: "opt", alt: "opt", shift: "shift",
  enter: "return", return: "return", escape: "escape", space: "space", tab: "tab", delete: "delete", backspace: "delete",
  up: "up", down: "down", left: "left", right: "right", plus: "=", minus: "-",
};

export function normalize(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[,!?]/g, "")
    .replace(/\.+$/, "")
    .replace(/^(hey |ok |okay )?blink\b[, ]*/, "")
    .replace(/^(please |can you |could you |would you |kindly |just )+/, "")
    .replace(/( please| now| for me)+$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

// A spoken address may arrive as "example. com"; a sentence that merely ends in one ("a new tab and go to github.com") is not one.
const spokenUrl = (s: string) => s.replace(/\s*\.\s*/g, ".");
const looksLikeUrl = (s: string) => !/\s/.test(spokenUrl(s)) && (/^(https?:\/\/|www\.)/.test(s) || /\.(com|in|org|io|net|dev|ai|co|app|me|so)(\/|$)/.test(spokenUrl(s)));
// "… and open the first result", "… then go to …": a second action means a plan, which is a model's job.
const SECOND_ACTION = /\b(and (then )?|then |, ?)(open|click|press|go|tell|read|show|play|search|type|close|find|switch|sign)\b|\bgo to\b.*\band\b/;

// URL paths are case-sensitive, so a URL is cut from the original words, not the lower-cased ones.
function original(raw: string, piece: string): string {
  const i = raw.toLowerCase().indexOf(piece);
  return i >= 0 ? raw.slice(i, i + piece.length) : piece;
}

function urlFor(target: string, raw: string): string | null {
  const t = target.replace(/^(the )/, "").replace(/ (website|site|dot com)$/, "").trim();
  if (SITES[t]) return SITES[t];
  if (looksLikeUrl(t)) return spokenUrl(original(raw, t));
  return null;
}

function comboFromWords(words: string): string | null {
  const parts = words.replace(/\+/g, " ").split(" ").filter(Boolean).map((w) => WORD_KEYS[w] ?? w);
  if (!parts.length || parts.some((p) => p.length > 1 && !Object.values(WORD_KEYS).includes(p) && !/^(f\d+|pageup|pagedown|home|end)$/.test(p))) return null;
  return parts.join("+");
}

const BROWSER = "(chrome|google chrome|safari|opera|opera gx|brave|edge|arc|firefox)";

export function fastPlan(raw: string): Plan | null {
  const t = normalize(raw);
  if (!t) return null;

  // "in chrome (open a new tab and) go to wikipedia.org" → open the URL in that browser
  const inBrowser = t.match(new RegExp(`^(?:in|on|using) ${BROWSER},? (?:open a new tab and |open a tab and |new tab and )?(?:go to|open|visit) (.+)$`));
  if (inBrowser) {
    const url = urlFor(inBrowser[2], raw);
    if (url) return { label: `Open ${url} in ${inBrowser[1]}`, steps: [{ cmd: "open_url", args: { url, app: inBrowser[1] } }] };
  }

  const key = KEYS[t] ?? KEYS[t.replace(/^(open )?(a )?/, "")];
  if (key) return { label: t, steps: [{ cmd: "key", args: { combo: key } }] };

  // "command f for terra on the page" / "find kipling on this page": box every match on screen, no model call
  const onPage = t.match(/^(?:command f|cmd f|control f|find|highlight|look for|search for)(?: for)? (.+?)(?: on| in)(?: the| this) page$/);
  if (onPage) return { label: `Find “${onPage[1]}” on the page`, steps: [{ cmd: "find_text", args: { query: onPage[1], highlight: true } }] };

  // "open the kipling link" / "click the sign in button": press it by its text, no model call
  const press = t.match(/^(?:open|click|click on|press|tap|hit|follow)(?: the| that)? (.+?) (link|button)(?: on (?:this|the) page)?$/);
  if (press && SECOND_ACTION.test(press[1])) return null;
  if (press) return { label: `Press “${press[1]}” ${press[2]}`, steps: [{ cmd: "press_text", args: { query: press[1] } }] };

  // "go to the twitch tab": switch to an open tab instead of opening anything
  let m = t.match(/^(?:go back to|back to|return to|go to|switch to|switch back to|open|show)(?: the| my)? (.+?) tab$/);
  if (m && m[1] !== "new" && m[1] !== "next" && m[1] !== "previous" && m[1] !== "last") {
    return { label: `Switch to ${m[1]} tab`, steps: [{ cmd: "switch_tab", args: { query: m[1] } }] };
  }

  m = t.match(/^search (youtube|google) for (.+)$/);
  if (m) return fastPlan(`search ${m[2]} on ${m[1]}`);
  m = t.match(/^(?:search|google|look up)(?: the web| online| the internet| google| on google)?(?: for)? (.+?)(?: on (youtube|google))?$/);
  if (m && SECOND_ACTION.test(m[1])) return null;
  if (m) {
    const q = encodeURIComponent(m[1]);
    const url = m[2] === "youtube" ? `https://www.youtube.com/results?search_query=${q}` : `https://www.google.com/search?q=${q}`;
    return { label: `Search ${m[2] ?? "Google"}: ${m[1]}`, steps: [{ cmd: "open_url", args: { url } }] };
  }
  m = t.match(/^(?:open|launch|start|switch to|go to|show)(?: up)? (.+)$/);
  if (m) {
    const target = m[1];
    const url = urlFor(target, raw);
    const site = target.replace(/^(the )/, "").trim();
    // A known site may already be open in a tab: switch to it rather than opening it again.
    if (url) return { label: `Open ${url}`, steps: [{ cmd: "open_url", args: { url } }], preferTab: SITES[site] ? site : undefined };
    // "the calculator app" is Calculator. A possessive ("my notes") or anything longer is a model's call.
    const app = target.replace(/^the /, "").replace(/ (app|application)$/, "");
    if (app.split(" ").length <= 3 && !/\b(and|then|with|in|to|on|the|the latest|my|a|an)\b/.test(app)) {
      return { label: `Open ${app}`, steps: [{ cmd: "open_app", args: { name: app } }] };
    }
    return null;
  }

  m = raw.trim().match(/^(?:type|write)\s+(.+)$/i);
  if (m) return { label: `Type “${m[1]}”`, steps: [{ cmd: "type", args: { text: m[1] } }] };

  m = t.match(/^(?:press|hit)(?: the)? (.+?)(?: key)?$/);
  if (m) {
    const combo = comboFromWords(m[1]);
    if (combo) return { label: `Press ${combo}`, steps: [{ cmd: "key", args: { combo } }] };
  }

  m = t.match(/^(?:quit|close) (?!(?:tab|window|the|all|this|that|it|my|every|these|those)\b)(.+)$/);
  if (m && m[1].split(" ").length <= 3) {
    const name = m[1].replace(/"/g, "");
    return { label: `Quit ${name}`, steps: [{ cmd: "quit_app", args: { name } }] };
  }
  return null;
}

// Spoken app names to real ones.
export function appName(spoken: string): string {
  const s = normalize(spoken).replace(/^(the|my)\s+/, "");
  if (/^(google )?chrome$/.test(s)) return "Google Chrome";
  if (/^opera( gx)?$/.test(s)) return "Opera GX";
  return spoken.trim().replace(/[.,]$/, "");
}

// The profile a spoken answer means, forgiving mishearing ("eaglify" -> ecultify): letter-pair overlap with each name.
export function closestProfile(answer: string, profiles: { dir: string; name: string; email: string }[]) {
  const pairs = (w: string) => new Set([...w.toLowerCase().replace(/[^a-z0-9]/g, "")].map((c, i, a) => c + (a[i + 1] ?? "")).slice(0, -1));
  const words = normalize(answer).split(" ").filter((w) => w.length > 2 && !/^(select|open|the|one|profile|please|and|use|it)$/.test(w));
  let best: { p: (typeof profiles)[number]; score: number } | undefined;
  for (const p of profiles) for (const w of words) {
    const a = pairs(w), b = pairs(p.name);
    const score = (2 * [...a].filter((x) => b.has(x)).length) / Math.max(1, a.size + b.size);
    if (!best || score > best.score) best = { p, score };
  }
  return best && best.score >= 0.3 ? best.p : undefined;
}

