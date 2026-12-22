// Small local models are better at translating a sentence into one of a few known actions than at running a whole
// tool loop. Intent mode asks the model for a constrained JSON list of steps (Ollama structured outputs: the reply
// can only be valid JSON in this schema), checks every step against the user's own words, and only then lets Blink's
// native executor run it, through the same policy and native checks as the fast path.
// A step that isn't grounded in the user's words is rejected, never guessed at.
import type { Plan, Step } from "./fastpath.ts";
import { siteUrl } from "./fastpath.ts";
import type { ChatResult, Provider } from "./providers/types.ts";

export const INTENT_ACTIONS = ["open_app", "open_url", "web_search", "switch_tab", "new_tab", "close_tab", "go_back", "go_forward", "reload", "zoom_in", "zoom_out",
  "scroll_down", "scroll_up", "find_on_page", "press_link", "type_text", "quit_app", "volume_up", "volume_down", "mute", "answer_question", "unsupported"] as const;
export type IntentAction = (typeof INTENT_ACTIONS)[number];
export type IntentStep = { action: IntentAction; value: string };

export const INTENT_SCHEMA = {
  type: "object", required: ["steps"],
  properties: { steps: { type: "array", minItems: 1, maxItems: 4, items: { type: "object", required: ["action", "value"],
    properties: { action: { type: "string", enum: [...INTENT_ACTIONS] }, value: { type: "string" } } } } },
};

export const INTENT_PROMPT = `You turn a spoken command for a Mac into a short list of steps. Reply with JSON only.
Actions: open_app (value: the app's name), open_url (value: a web address), web_search (value: what to search for), switch_tab (value: words in the tab's title), new_tab, close_tab, go_back, go_forward, reload, zoom_in, zoom_out, scroll_down, scroll_up, find_on_page (value: the words), press_link (value: the words on the link or button), type_text (value: the exact text), quit_app (value: the app's name), volume_up, volume_down, mute, answer_question (the user asks something about the screen), unsupported (nothing here fits).
Use as few steps as the command needs, in the order said. Leave value empty when an action needs none.
Examples:
"could you get spotify running" -> {"steps":[{"action":"open_app","value":"Spotify"}]}
"look up cheap flights to lisbon" -> {"steps":[{"action":"web_search","value":"cheap flights to lisbon"}]}
"what does this page say about refunds" -> {"steps":[{"action":"answer_question","value":""}]}`;

const STOP = new Set(["the", "a", "an", "my", "to", "for", "of", "on", "in", "and", "please", "app", "application", "page", "site", "website", "tab", "me", "up"]);
const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}.\s]/gu, " ").split(/\s+/).filter((w) => w && !STOP.has(w));
// Every word the model put in a value must be one the user said (a model may not add a target of its own).
const grounded = (value: string, said: string) => { const w = words(value), c = new Set(words(said).flatMap((x) => [x, x.replace(/\.$/, ""), x.split(".")[0]])); return w.length > 0 && w.every((x) => c.has(x) || c.has(x.split(".")[0])); };
// Actions with no value need a word that says so.
const CUE: Partial<Record<IntentAction, RegExp>> = {
  new_tab: /\btabs?\b/, close_tab: /\btabs?\b/, go_back: /\bback\b|\bprevious\b/, go_forward: /\bforward\b|\bnext page\b/, reload: /\breload|refresh\b/,
  zoom_in: /\bzoom|bigger|larger\b/, zoom_out: /\bzoom|smaller\b/, scroll_down: /\bscroll|down\b/, scroll_up: /\bscroll|up\b/,
  volume_up: /\bvolume|sound|louder|audio\b/, volume_down: /\bvolume|sound|quieter|softer|audio\b/, mute: /\bmute|silence\b/,
  // "head back one page" isn't a tab called "head back": switching needs words that mean going somewhere.
  switch_tab: /\b(tabs?|go to|switch|take me|back to|return to|show|bring up|pull up|jump to|open)\b/,
};
const KEY: Partial<Record<IntentAction, string>> = { new_tab: "cmd+t", close_tab: "cmd+w", go_back: "cmd+[", go_forward: "cmd+]", reload: "cmd+r", zoom_in: "cmd+=", zoom_out: "cmd+-", scroll_down: "pagedown", scroll_up: "pageup" };
// Clauses in the command ("open notes and type buy milk" has two): a model that returns more steps than that has
// invented some.
const clauses = (said: string) => said.split(/\s*(?:,|\band then\b|\bthen\b|\band\b)\s*/i).filter((x) => x.trim()).length;

// A question wants an answer, not an action: "what apps are running?" must not become a web search for the words.
// Requests phrased politely ("can you open notes?") are still requests.
const QUESTION_WORD = /^(?:what|what's|whats|which|who|whose|when|where|why|how|is|are|was|were|does|did|have i|am i|tell me|show me what|show me which|show me how)\b/i;
export const isQuestion = (said: string) => {
  const t = said.trim().replace(/^(?:hey |ok |okay )?blink[, ]+/i, "");
  return QUESTION_WORD.test(t) || (/\?\s*$/.test(t) && !/^(?:can|could|would|will) you\b/i.test(t) && !/^please\b/i.test(t));
};

// Counts and repeats ("zoom in twice") aren't in the step format: a plan for them would do it once.
const REPEAT = /\b(twice|thrice|again|(\d+|two|three|four|five|a few|several) times|each|every|all)\b/i;
// Typing needs the user to have asked for typing, outside the words to type: "send this message" is not dictation.
const TYPE_CUE = /\b(type|write|enter|jot|put|add|note|dictate|fill in|say)\b/i;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// "go to my bank" names the user's bank, not bank.com; "open my notes" is the tool loop's call.
const possessive = (value: string, said: string) => words(value).some((w) => new RegExp(`\\bmy\\s+${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(said));
// Every part of a host must be the user's words ("github.com.evil-login.ru" has parts nobody said), apart from the
// top-level domain and a few standard prefixes.
const hostSaid = (host: string, said: string) => {
  const labels = host.toLowerCase().replace(/^www\./, "").split(".");
  if (labels.length < 2) return false;
  if (said.toLowerCase().replace(/\s+dot\s+/g, ".").includes(host.toLowerCase().replace(/^www\./, ""))) return true;
  return labels.slice(0, -1).filter((l) => !["en", "m", "mobile", "www"].includes(l)).every((l) => grounded(l, said));
};
// The words after "type"/"write": typed text has to come from there, and can't carry another instruction with it.
const SECOND_ACTION = /\b(and|then|,)\s*(then\s+)?(send|press|hit|save|submit|enter|click|post|close|delete|search|open)\b/i;
const without = (said: string, values: string[]) => values.reduce((t, v) => (v ? t.replace(new RegExp(escapeRe(v), "i"), " ") : t), said);

export type Grounding = { ok: true; plan: Plan } | { ok: false; reason: string; handOff: boolean };

export function ground(said: string, steps: IntentStep[]): Grounding {
  if (!steps.length) return { ok: false, reason: "no steps", handOff: true };
  if (isQuestion(said)) return { ok: false, reason: "a question: the tool loop answers it", handOff: true };
  if (steps.some((s) => s.action === "answer_question" || s.action === "unsupported")) return { ok: false, reason: "needs the full model loop", handOff: true };
  if (steps.length > clauses(said)) return { ok: false, reason: `${steps.length} steps for a ${clauses(said)}-part command`, handOff: true };
  if (REPEAT.test(said)) return { ok: false, reason: "a count or repeat the steps can't express", handOff: true };
  // Fewer steps than the command has parts drops one ("open github and press sign in" as just "open github"). Words
  // inside a step's value ("search for salt and pepper") aren't parts.
  const parts = clauses(without(said, steps.map((x) => x.value.trim())));
  if (steps.length < parts) return { ok: false, reason: `${steps.length} step${steps.length > 1 ? "s" : ""} for a ${parts}-part command`, handOff: true };
  const s0 = said.toLowerCase();
  const out: Step[] = [];
  let site: string | undefined;
  for (const st of steps) {
    const v = st.value.trim();
    const cue = CUE[st.action];
    if (cue && !cue.test(s0)) return { ok: false, reason: `${st.action} isn't what was said`, handOff: true };
    switch (st.action) {
      case "open_app": case "quit_app": {
        if (!grounded(v, said)) return { ok: false, reason: `"${v}" wasn't said`, handOff: true };
        if (possessive(v, said)) return { ok: false, reason: `"my ${v}" isn't an app or site name`, handOff: true };
        const url = st.action === "open_app" ? siteUrl(v) : null; // "watch youtube" means the site, not an app
        if (url) site = v;
        out.push(url ? { cmd: "open_url", args: { url } } : { cmd: st.action, args: { name: v } });
        break;
      }
      case "open_url": {
        const host = v.replace(/^https?:\/\//i, "").split(/[/?#:]/)[0];
        if (!host.includes(".") || !hostSaid(host, said)) return { ok: false, reason: `"${v}" wasn't said`, handOff: true };
        if (possessive(host.split(".")[0], said)) return { ok: false, reason: `"my ${host.split(".")[0]}" isn't a site name`, handOff: true };
        out.push({ cmd: "open_url", args: { url: /^https?:\/\//i.test(v) ? v : `https://${v}` } });
        break;
      }
      case "web_search": {
        if (!grounded(v, said)) return { ok: false, reason: `"${v}" wasn't said`, handOff: true };
        if (!/\b(search|look up|google|find out|look for|search for)\b/i.test(said)) return { ok: false, reason: "a web search wasn't asked for", handOff: true };
        const q = v.replace(/^(?:search(?: the web| online| google)?(?: for)?|look up|google)\s+/i, "").trim() || v;
        out.push({ cmd: "open_url", args: { url: `https://www.google.com/search?q=${encodeURIComponent(q)}` } });
        break;
      }
      case "switch_tab": case "find_on_page": case "press_link":
        if (!grounded(v, said)) return { ok: false, reason: `"${v}" wasn't said`, handOff: true };
        out.push(st.action === "switch_tab" ? { cmd: "switch_tab", args: { query: v } } : st.action === "find_on_page" ? { cmd: "find_text", args: { query: v, highlight: true } } : { cmd: "press_text", args: { query: v } });
        break;
      case "type_text":
        // Only text the user dictated, word for word.
        if (!v || !s0.includes(v.toLowerCase())) return { ok: false, reason: "typed text must be the user's own words", handOff: true };
        if (!TYPE_CUE.test(without(said, [v]))) return { ok: false, reason: "typing wasn't asked for", handOff: true };
        { const cue = said.match(TYPE_CUE); const tail = cue ? said.slice((cue.index ?? 0) + cue[0].length).toLowerCase() : "";
          if (!tail.includes(v.toLowerCase())) return { ok: false, reason: "typed text must come after the word asking for it", handOff: true }; }
        if (SECOND_ACTION.test(v)) return { ok: false, reason: "typed text includes another instruction", handOff: true };
        out.push({ cmd: "type", args: { text: v } });
        break;
      case "volume_up": case "volume_down": out.push({ cmd: "volume", args: { change: st.action === "volume_up" ? 10 : -10 } }); break;
      case "mute": out.push({ cmd: "volume", args: { mute: true } }); break;
      default: out.push({ cmd: "key", args: { combo: KEY[st.action]! } });
    }
  }
  // Like the fast path: a site that is already open in a tab is switched to, not opened again.
  const preferTab = out.length === 1 && site ? site : undefined;
  return { ok: true, plan: { label: steps.map((x) => x.action.replace(/_/g, " ") + (x.value ? ` ${x.value}` : "")).join(", "), steps: out, ...(preferTab ? { preferTab } : {}) } };
}

export type Extracted = { steps?: IntentStep[]; error?: string; result?: ChatResult };
export async function extractIntent(p: Provider, model: string, said: string, signal?: AbortSignal): Promise<Extracted> {
  try {
    const result = await p.chat({ model, signal, temperature: 0, maxTokens: 200, timeoutMs: 20000, format: INTENT_SCHEMA, requireLocal: true,
      messages: [{ role: "system", content: INTENT_PROMPT }, { role: "user", content: said }] });
    const parsed = JSON.parse(result.text) as { steps?: { action?: string; value?: unknown }[] };
    const steps = (parsed.steps ?? []).filter((s) => INTENT_ACTIONS.includes(s.action as IntentAction)).map((s) => ({ action: s.action as IntentAction, value: String(s.value ?? "") }));
    return steps.length ? { steps, result } : { error: "no usable steps", result };
  } catch (err) {
    return { error: (err as Error).message };
  }
}
