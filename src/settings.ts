// Every setting Blink reads from ~/.blink/config.json (or the environment, which wins). `blink config` and
// `npm run setup` validate against this list. API keys are not settings: they go to the Keychain.
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import path from "node:path";
import { CONFIG_FILE } from "./config.ts";
import { PROVIDER_IDS } from "./providers/registry.ts";

type Check = (v: string) => string | null; // an error message, or null when the value is fine
const oneOf = (...xs: string[]): Check => (v) => (xs.includes(v) ? null : `use one of: ${xs.join(", ")}`);
const usd: Check = (v) => (v === "" || (Number.isFinite(Number(v)) && Number(v) >= 0) ? null : "use a dollar amount such as 0.25, or leave it empty for no limit");
const int = (min: number, max: number): Check => (v) => (/^\d+$/.test(v) && Number(v) >= min && Number(v) <= max ? null : `use a whole number from ${min} to ${max}`);
const flag: Check = oneOf("0", "1");
const url: Check = (v) => { if (v === "") return null; try { const u = new URL(v); return /^https?:$/.test(u.protocol) ? null : "use an http:// or https:// address"; } catch { return "not a valid address"; } };
const targets: Check = (v) => (v.split(",").every((x) => { const i = x.indexOf(":"); return i > 0 && PROVIDER_IDS.includes(x.slice(0, i).trim() as never) && x.slice(i + 1).trim(); }) ? null : `use provider:model, separated by commas (providers: ${PROVIDER_IDS.join(", ")})`);
const any: Check = () => null;
const json: Check = (v) => { try { JSON.parse(v); return null; } catch { return "not valid JSON"; } };

export const SETTINGS: Record<string, { about: string; check: Check; group: string }> = {
  BLINK_INTELLIGENCE_MODE: { group: "Intelligence", about: "native, local, economy, balanced, performance or custom", check: oneOf("native", "local", "economy", "balanced", "performance", "custom") },
  BLINK_LOCAL_PROVIDER: { group: "Intelligence", about: "where local models run: ollama, lmstudio or custom", check: oneOf("ollama", "lmstudio", "custom") },
  BLINK_LOCAL_FAST_MODEL: { group: "Intelligence", about: "local model for quick commands, e.g. qwen3:1.7b", check: any },
  BLINK_LOCAL_SMART_MODEL: { group: "Intelligence", about: "local model for planning and writing", check: any },
  BLINK_LOCAL_VISION_MODEL: { group: "Intelligence", about: "local model that can see screenshots", check: any },
  BLINK_CLOUD_PROVIDER: { group: "Intelligence", about: "cloud provider: anthropic, openai, gemini, deepseek, openrouter, groq or custom", check: oneOf(...PROVIDER_IDS) },
  BLINK_CLOUD_FAST_MODEL: { group: "Intelligence", about: "cloud model for quick commands", check: any },
  BLINK_CLOUD_SMART_MODEL: { group: "Intelligence", about: "cloud model for planning and writing", check: any },
  BLINK_CLOUD_VISION_MODEL: { group: "Intelligence", about: "cloud model for screenshots", check: any },
  BLINK_CUSTOM_FAST: { group: "Intelligence", about: "custom mode: provider:model list for quick commands", check: targets },
  BLINK_CUSTOM_SMART: { group: "Intelligence", about: "custom mode: provider:model list for planning and writing", check: targets },
  BLINK_CUSTOM_VISION: { group: "Intelligence", about: "custom mode: provider:model list for screenshots", check: targets },
  BLINK_CLOUD_FALLBACK: { group: "Intelligence", about: "after a local model: never, ask (each time) or auto", check: oneOf("never", "ask", "auto") },
  BLINK_TOOLSET: { group: "Intelligence", about: "lite (one tool per action) or full; unset chooses by model size", check: oneOf("lite", "full") },
  BLINK_CLAUDE_ENGINE: { group: "Intelligence", about: "sdk (default, the Claude Agent SDK) or loop (Messages API)", check: oneOf("sdk", "loop") },
  BLINK_MODEL: { group: "Intelligence", about: "v0.2 setting: Claude model for quick commands", check: any },
  BLINK_SMART_MODEL: { group: "Intelligence", about: "v0.2 setting: Claude model for planning", check: any },

  BLINK_CLOUD_SCREENSHOTS: { group: "Privacy", about: "1 lets cloud models see window screenshots when a task needs eyes", check: flag },
  BLINK_PRIVATE_APPS: { group: "Privacy", about: "apps Blink never opens or reads unless you name them", check: any },
  BLINK_ALLOW_SHELL: { group: "Privacy", about: "1 allows shell commands through AppleScript", check: flag },
  BLINK_CUSTOM_LOCAL: { group: "Privacy", about: "1 says the custom server's model runs on this Mac (only for a loopback address)", check: flag },
  BLINK_PAID_WARMUP: { group: "Spending", about: "1 lets the Claude engine send a paid warm-up request, within limits", check: flag },
  BLINK_CUSTOM_STREAM_USAGE: { group: "Intelligence", about: "1 asks the custom server for token counts in the stream", check: flag },
  BLINK_INTENT: { group: "Intelligence", about: "0 turns off intent mode for small local models", check: flag },

  BLINK_BUDGET_TASK_USD: { group: "Spending", about: "most one command may spend on paid models", check: usd },
  BLINK_BUDGET_DAY_USD: { group: "Spending", about: "most paid models may spend per day", check: usd },
  BLINK_BUDGET_MONTH_USD: { group: "Spending", about: "most paid models may spend per calendar month", check: usd },
  BLINK_MAX_MODEL_CALLS: { group: "Spending", about: "most model calls per command (default 12)", check: int(1, 100) },
  BLINK_MAX_TASK_SECONDS: { group: "Spending", about: "most seconds per command (default 180)", check: int(5, 3600) },
  BLINK_ALLOW_UNKNOWN_PRICE: { group: "Spending", about: "1 allows paid models whose price Blink doesn't know while limits are set", check: flag },
  BLINK_PRICES: { group: "Spending", about: 'your own prices per million tokens, e.g. {"groq:model":{"inPerM":0.1,"outPerM":0.3}}', check: json },

  BLINK_OLLAMA_URL: { group: "Endpoints", about: "Ollama address (default http://127.0.0.1:11434)", check: url },
  BLINK_OLLAMA_KEEP_ALIVE: { group: "Endpoints", about: "how long Ollama keeps a model loaded (default 10m)", check: any },
  BLINK_OLLAMA_NUM_CTX: { group: "Endpoints", about: "context size for Ollama models (default 8192)", check: int(2048, 262144) },
  BLINK_OLLAMA_PRELOAD: { group: "Endpoints", about: "0 skips loading the local model at start-up", check: flag },
  BLINK_LMSTUDIO_URL: { group: "Endpoints", about: "LM Studio address (default http://127.0.0.1:1234/v1)", check: url },
  BLINK_CUSTOM_URL: { group: "Endpoints", about: "your OpenAI-compatible endpoint, ending in /v1", check: url },

  BLINK_STOP_KEY: { group: "Control", about: "emergency stop shortcut, e.g. ctrl+opt+escape, or off", check: any },
  BLINK_MODE: { group: "Listening", about: "ptt (hold a key), wake (\"Blink, …\") or always", check: oneOf("ptt", "wake", "always") },
  BLINK_PTT_KEYCODE: { group: "Listening", about: "61 Right Option, 54 Right Command, 62 Right Control, 63 Fn", check: oneOf("61", "54", "62", "63") },
  BLINK_LOCALE: { group: "Listening", about: "speech language, e.g. en-US", check: any },
  BLINK_STT: { group: "Listening", about: "apple or whisper", check: oneOf("apple", "whisper") },
  BLINK_VOICE: { group: "Listening", about: "auto: hands-free listening finds the end of a sentence from the audio; classic: Apple's listener as in v0.2", check: oneOf("auto", "classic") },
  BLINK_WHISPER_FALLBACK: { group: "Listening", about: "0 stops asking whisper when Apple's words aren't a command (hands-free)", check: flag },
  BLINK_SILENCE_MS: { group: "Listening", about: "silence that ends a command, in ms", check: int(200, 3000) },
};

export const SECRET = /(_API_KEY|_TOKEN|SECRET|PASSWORD)$/i;
export function checkSetting(key: string, value: string): string | null {
  if (SECRET.test(key)) return "keys don't go in the config file: use blink keys set <provider>";
  const s = SETTINGS[key];
  if (!s) return `unknown setting ${key} (blink config list shows them all)`;
  return s.check(value);
}

export function readSettings(file = CONFIG_FILE): Record<string, string> {
  try { return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}; } catch { return {}; }
}
// Written atomically, so a crash can't leave half a config file.
export function writeSettings(values: Record<string, string>, file = CONFIG_FILE) {
  mkdirSync(path.dirname(file), { recursive: true });
  const clean = Object.fromEntries(Object.entries(values).filter(([k, v]) => v !== undefined && !SECRET.test(k)));
  writeFileSync(file + ".tmp", JSON.stringify(clean, null, 2) + "\n", { mode: 0o600 });
  renameSync(file + ".tmp", file);
}
