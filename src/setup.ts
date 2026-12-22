// `npm run setup`: checks the Mac, builds the native helper, then asks how Blink should think (local, a cloud
// provider with your own key, or no model at all), how it may spend and what may leave the Mac. Settings go to
// ~/.blink/config.json, keys to the Keychain. Run it again any time; `blink config` changes single settings.
import { BLINK_HOME, CONFIG_FILE, PTT_KEYS, readConfig, ROOT } from "./config.ts";
import { legacyClaudeSetup } from "./intelligence.ts";
import { existsSync, mkdirSync, createWriteStream, renameSync, statSync, statfsSync } from "node:fs";
import { homedir, totalmem } from "node:os";
import path from "node:path";
import { WHISPER_MODEL, WHISPER_MODEL_URL, whisperBinary } from "./whisper.ts";
import { execFileSync, spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { PROVIDERS, isLocalProvider } from "./providers/registry.ts";
import { getProvider } from "./providers/index.ts";
import { hasKey, saveKey, plausibleKey, keySource } from "./providers/keys.ts";
import { eligible, looksNonChat, recommend } from "./providers/capabilities.ts";
import { ollamaInstalled } from "./providers/ollama.ts";
import { MODES, type Mode } from "./providers/router.ts";
import { checkSetting, writeSettings } from "./settings.ts";
import { probe, pull } from "./cli.ts";
import { detect, connectChatGPT, connectClaude } from "./connect.ts";
import type { ModelInfo, ProviderId } from "./providers/types.ts";

const rl = createInterface({ input: process.stdin, terminal: false });
const lines = rl[Symbol.asyncIterator]();
const ask = async (q: string, def = "") => {
  process.stdout.write(def ? `${q} [${def}]: ` : `${q}: `);
  const r = await lines.next();
  if (r.done) process.stdout.write("\n");
  return (r.done ? "" : String(r.value)).trim() || def;
};
const yes = async (q: string, def: boolean) => /^y/i.test(await ask(`${q} (y/n)`, def ? "y" : "n"));
const pick = async (q: string, options: Record<string, string>, def: string) => {
  const keys = Object.keys(options);
  keys.forEach((k, i) => console.log(`  [${i + 1}] ${options[k]}`));
  const a = await ask(q, String(keys.indexOf(def) + 1 || 1));
  return keys[Number(a) - 1] ?? (keys.includes(a) ? a : def);
};
// Typed without echo in a terminal, so the key doesn't stay on screen.
const secret = async (q: string) => {
  const tty = process.stdin.isTTY;
  if (tty) spawnSync("stty", ["-echo"], { stdio: "inherit" });
  try { return await ask(q); } finally { if (tty) { spawnSync("stty", ["echo"], { stdio: "inherit" }); process.stdout.write("\n"); } }
};
const gb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
const freeDisk = () => { try { const s = statfsSync(homedir()); return s.bavail * s.bsize; } catch { return undefined; } };
const old = readConfig();
const next: Record<string, string> = { ...old };
const set = (k: string, v: string | undefined) => { if (v === undefined || v === "") delete next[k]; else next[k] = v; };

console.log("\nWelcome to Blink\n");

// 1. The Mac and the native helper (rebuilt when its source is newer than the binary)
if (process.platform !== "darwin") { console.log("Blink runs on macOS only."); process.exit(1); }
const newest = Math.max(...["ActionPolicy.swift", "StopKey.swift", "blinkd.swift"].map((f) => { try { return statSync(path.join(ROOT, "native", f)).mtimeMs; } catch { return 0; } }));
const helperBin = path.join(ROOT, "bin", "blinkd"); // the Blink folder, wherever setup is run from
if (!existsSync(helperBin) || statSync(helperBin).mtimeMs < newest) {
  try { execFileSync("xcrun", ["--find", "swiftc"], { stdio: "ignore" }); }
  catch { console.log("Blink needs Apple's command line tools to build its helper. Run: xcode-select --install, then npm run setup again."); process.exit(1); }
  console.log("Building the native helper (about a minute the first time)…");
  execFileSync("sh", [path.join(ROOT, "scripts", "build-native.sh")], { stdio: "inherit", cwd: ROOT });
}

// 2. How Blink thinks
const legacyClaude = !old.BLINK_INTELLIGENCE_MODE && hasKey("anthropic") && legacyClaudeSetup();
const was = old.BLINK_INTELLIGENCE_MODE === "native" ? "native"
  : old.BLINK_INTELLIGENCE_MODE === "local" ? (old.BLINK_LOCAL_PROVIDER || "ollama")
  : old.BLINK_CLOUD_PROVIDER || (legacyClaude ? "anthropic" : old.BLINK_LOCAL_PROVIDER || "ollama");
console.log("How would you like Blink to think?");
const choice = await pick("Choose", {
  ollama: "Local AI with Ollama — no API fees, nothing leaves your Mac",
  anthropic: "Claude", openai: "OpenAI", gemini: "Gemini", deepseek: "DeepSeek", openrouter: "OpenRouter", groq: "Groq",
  lmstudio: "LM Studio — local", custom: "Custom provider (any OpenAI-compatible endpoint)",
  native: "Native commands only — no model, no key",
}, was) as ProviderId | "native";

type Picked = { fast?: string; smart?: string; vision?: string };
const ids = (ms: ModelInfo[]) => ms.map((m) => m.id);

// A local model must be one that's installed. A cloud model not in the provider's list is accepted only if you confirm.
async function chooseModels(label: string, ms: ModelInfo[], defaults: Picked, local: boolean): Promise<Picked> {
  const usable = ms.filter((m) => !m.capabilities.embeddingOnly && !looksNonChat(m.id));
  if (usable.length && usable.length <= 30) {
    console.log(`\n${label} models:`);
    for (const m of usable) console.log(`  ${m.id}${m.capabilities.tools === true ? " · tools" : m.capabilities.tools === false ? " · no tools" : ""}${m.capabilities.vision === true ? " · vision" : ""}${m.sizeBytes ? ` · ${gb(m.sizeBytes)}` : ""}`);
  } else if (usable.length) console.log(`\n${label} lists ${usable.length} models (blink models shows them).`);
  const known = (v: string) => !usable.length || usable.some((m) => m.id === v);
  const one = async (q: string, def: string, optional = false): Promise<string | undefined> => {
    for (let i = 0; i < 3; i++) {
      const v = await ask(q, def);
      if (optional && (!v || v === "none")) return undefined;
      if (v && known(v)) return v;
      if (v && !local && (await yes(`${v} isn't in ${label}'s model list. Use it anyway?`, false))) return v;
      console.log(v ? `  ${v} isn't ${local ? "installed" : "available"}. Choose one of the models above.` : "  Choose a model.");
    }
    return optional ? undefined : def || undefined;
  };
  const first = defaults.fast && known(defaults.fast) ? defaults.fast : usable[0]?.id ?? defaults.fast ?? "";
  const fast = await one("Model for quick commands", first);
  const smart = await one("Model for planning, writing and summaries", defaults.smart && known(defaults.smart) ? defaults.smart : fast ?? "");
  const vision = await one("Model that may look at screenshots (Enter for none)", defaults.vision && known(defaults.vision) ? defaults.vision : "", true);
  return { fast, smart, vision };
}

async function setupOllama(): Promise<Picked | null> {
  const o = ollamaInstalled();
  const p = getProvider("ollama");
  if (!o.cli && !o.app && !(await p.health()).ok) {
    console.log("\nOllama isn't installed. Get it from https://ollama.com/download (or: brew install ollama), then run npm run setup again.");
    return null;
  }
  if (!(await p.health()).ok) {
    if (o.app && (await yes("Ollama isn't running. Start it now?", true))) {
      spawnSync("open", ["-a", "Ollama"]);
      for (let i = 0; i < 20 && !(await p.health()).ok; i++) await new Promise((r) => setTimeout(r, 500));
    }
    if (!(await p.health()).ok) { console.log("Ollama still isn't answering. Start it (open the app, or run ollama serve) and run setup again."); return null; }
  }
  let ms = await p.listModels();
  const embeds = ms.filter((m) => m.capabilities.embeddingOnly).map((m) => m.id);
  if (embeds.length) console.log(`\nNot usable for commands (embedding models): ${embeds.join(", ")}`);
  let usable = ms.filter((m) => eligible(m).ok);
  const fits = recommend({ installed: ids(ms), freeDiskBytes: freeDisk() });
  console.log(`\nThis Mac has ${gb(totalmem())} of memory and ${gb(freeDisk() ?? 0)} of free disk. Models that fit:`);
  for (const c of fits) console.log(`  ${c.installed ? "✓" : c.ok ? "+" : "-"} ${c.id.padEnd(13)} ${c.role.padEnd(9)} ${c.installed ? "installed" : c.ok ? gb(c.bytes) : !c.fitsMemory ? "too big for this Mac" : "not enough free disk"} · ${c.note}`);
  const suggestion = fits.find((c) => c.ok && !c.installed && c.role === "fast")?.id;
  if (suggestion) {
    const want = await ask(`Download a model? Type its name (e.g. ${suggestion}), or press Enter to skip`, "");
    if (want && !/^[a-z0-9][\w.\-]*(\/[\w.\-]+)?(:[\w.\-]+)?$/i.test(want)) console.log(`  "${want}" isn't a model name. Skipped.`);
    else if (want && (await pull(want, (q) => ask(q, "n")))) ms = await p.listModels();
    usable = ms.filter((m) => eligible(m).ok);
  }
  if (!usable.length) { console.log("\nNo installed model can call tools, so Blink can't act with Ollama yet. Download one (blink models ollama --pull qwen3:1.7b) and run setup again."); return null; }
  const bySize = [...usable].sort((a, b) => (a.sizeBytes ?? 0) - (b.sizeBytes ?? 0));
  const text = bySize.filter((m) => m.capabilities.vision !== true);
  const picked = await chooseModels("Ollama", usable, {
    fast: old.BLINK_LOCAL_FAST_MODEL && ids(usable).includes(old.BLINK_LOCAL_FAST_MODEL) ? old.BLINK_LOCAL_FAST_MODEL : text[0]?.id,
    smart: old.BLINK_LOCAL_SMART_MODEL && ids(usable).includes(old.BLINK_LOCAL_SMART_MODEL) ? old.BLINK_LOCAL_SMART_MODEL : text.at(-1)?.id,
    vision: bySize.find((m) => m.capabilities.vision === true)?.id,
  }, true);
  for (const m of new Set([picked.fast, picked.smart].filter(Boolean) as string[])) {
    process.stdout.write(`Testing ${m} (free, on this Mac)… `);
    const r = await probe("ollama", m);
    console.log(r.tools ? `tool calling works (${r.note})` : `tool calling didn't work: ${r.note}`);
  }
  return picked;
}

async function setupKey(id: ProviderId): Promise<boolean> {
  const def = PROVIDERS[id];
  if (!def.keyRequired && id !== "custom") return true;
  const have = hasKey(id);
  if (have && !(await yes(`A ${def.label} key is already set (${keySource(id) === "env" ? "environment variable" : "Keychain"}). Replace it?`, false))) return true;
  console.log(def.keyUrl ? `Create a key at ${def.keyUrl}` : "");
  const key = await secret(`${def.label} API key${def.keyRequired ? "" : " (Enter if none)"}`);
  if (!key) return have || !def.keyRequired;
  if (!plausibleKey(key)) { console.log("That doesn't look like an API key. Nothing saved."); return have; }
  const { OpenAICompatibleProvider } = await import("./providers/openai-compatible.ts");
  const { AnthropicProvider } = await import("./providers/anthropic.ts");
  const h = await (def.kind === "anthropic" ? new AnthropicProvider({ key }) : new OpenAICompatibleProvider(id, { key })).health();
  if (!h.ok) { console.log(`${def.label} didn't accept the key: ${h.reason}. Nothing saved.`); return have; }
  console.log((await saveKey(id, key)) ? "Key checked and saved to your Keychain." : "The key works but couldn't be saved to the Keychain.");
  return true;
}

async function setupCloud(id: ProviderId): Promise<Picked | null> {
  const def = PROVIDERS[id];
  if (id === "custom") {
    const url = await ask("Endpoint (ends in /v1, e.g. http://127.0.0.1:8000/v1)", old.BLINK_CUSTOM_URL ?? "");
    const err = checkSetting("BLINK_CUSTOM_URL", url);
    if (!url || err) { console.log(err ?? "No endpoint given."); return null; }
    set("BLINK_CUSTOM_URL", url);
    process.env.BLINK_CUSTOM_URL = url;
  }
  if (!(await setupKey(id))) return null;
  const p = getProvider(id);
  const h = await p.health();
  if (!h.ok) { console.log(`${def.label} isn't reachable: ${h.reason}`); if (id === "lmstudio") console.log("Open LM Studio, load a model and start its server (Developer tab), then run setup again."); return null; }
  const ms = await p.listModels().catch(() => [] as ModelInfo[]);
  const s = def.suggested ?? {};
  const local = isLocalProvider(id);
  const prefix = local ? "BLINK_LOCAL" : "BLINK_CLOUD";
  const picked = await chooseModels(def.label, ms, {
    fast: old[`${prefix}_FAST_MODEL`] ?? (id === "anthropic" ? old.BLINK_MODEL : undefined) ?? s.fast,
    smart: old[`${prefix}_SMART_MODEL`] ?? (id === "anthropic" ? old.BLINK_SMART_MODEL : undefined) ?? s.smart,
    vision: old[`${prefix}_VISION_MODEL`] ?? s.vision,
  }, local);
  if (!picked.fast) { console.log("No model chosen."); return null; }
  if (local) { const r = await probe(id, picked.fast); console.log(`Testing ${picked.fast}: ${r.tools ? "tool calling works" : `tool calling didn't work (${r.note})`}`); }
  else if (await yes(`Send one tiny test request to ${picked.fast}? It costs a fraction of a cent.`, false)) {
    const r = await probe(id, picked.fast);
    console.log(r.tools ? `Tool calling works (${r.note}).` : `Tool calling didn't work: ${r.note}`);
  }
  return picked;
}

let localPicked: Picked | null = null, cloudPicked: Picked | null = null;
let localProvider: ProviderId | undefined, cloudProvider: ProviderId | undefined;
if (choice === "ollama") { localPicked = await setupOllama(); localProvider = localPicked ? "ollama" : undefined; }
else if (choice === "lmstudio" || (choice === "custom" && isLocalProvider("custom"))) { localPicked = await setupCloud(choice); localProvider = localPicked ? choice : undefined; }
else if (choice !== "native") { cloudPicked = await setupCloud(choice); cloudProvider = cloudPicked ? choice : undefined; }

// 3. Mode
let mode: Mode = "native";
if (localPicked || cloudPicked) {
  const suggested: Mode = localPicked ? "local" : legacyClaude && choice === "anthropic" ? "performance" : "balanced";
  console.log("\nWhich mode?");
  mode = await pick("Choose", MODES, (old.BLINK_INTELLIGENCE_MODE as Mode) && (old.BLINK_INTELLIGENCE_MODE !== "native") ? old.BLINK_INTELLIGENCE_MODE as Mode : suggested) as Mode;
  // Economy and Balanced use both kinds; add whichever is missing.
  if ((mode === "economy" || mode === "balanced" || mode === "performance") && localPicked && !cloudPicked) {
    const id = await pick("Which cloud provider may Blink use when it needs one?", { none: "None for now", anthropic: "Claude", openai: "OpenAI", gemini: "Gemini", deepseek: "DeepSeek", openrouter: "OpenRouter", groq: "Groq" }, old.BLINK_CLOUD_PROVIDER ?? "none");
    if (id !== "none") { cloudPicked = await setupCloud(id as ProviderId); cloudProvider = cloudPicked ? id as ProviderId : undefined; }
    if (!cloudPicked) { console.log("No cloud provider: using Local Only."); mode = "local"; }
  }
  if ((mode === "economy" || mode === "balanced") && cloudPicked && !localPicked && (await getProvider("ollama").health()).ok && (await yes("Also use local models from Ollama for quick commands?", true))) {
    localPicked = await setupOllama(); localProvider = localPicked ? "ollama" : undefined;
  }
  if (mode === "custom") {
    console.log("\nCustom mode: list provider:model pairs, best first, separated by commas.");
    const d = (t: keyof Picked) => [localPicked?.[t] && `${localProvider}:${localPicked[t]}`, cloudPicked?.[t] && `${cloudProvider}:${cloudPicked[t]}`].filter(Boolean).join(",");
    for (const [tier, key] of [["fast", "BLINK_CUSTOM_FAST"], ["smart", "BLINK_CUSTOM_SMART"], ["vision", "BLINK_CUSTOM_VISION"]] as const) {
      const v = await ask(`For ${tier === "fast" ? "quick commands" : tier === "smart" ? "planning and writing" : "screenshots"}`, old[key] ?? d(tier));
      const err = v ? checkSetting(key, v) : null;
      if (err) console.log(`  skipped: ${err}`); else set(key, v);
    }
  }
}
set("BLINK_INTELLIGENCE_MODE", mode);
set("BLINK_LOCAL_PROVIDER", localProvider);
set("BLINK_LOCAL_FAST_MODEL", localPicked?.fast); set("BLINK_LOCAL_SMART_MODEL", localPicked?.smart); set("BLINK_LOCAL_VISION_MODEL", localPicked?.vision);
set("BLINK_CLOUD_PROVIDER", cloudProvider);
set("BLINK_CLOUD_FAST_MODEL", cloudPicked?.fast); set("BLINK_CLOUD_SMART_MODEL", cloudPicked?.smart); set("BLINK_CLOUD_VISION_MODEL", cloudPicked?.vision);

// 4. Fallback, spending and privacy, only when a paid model is involved
if (cloudPicked && mode !== "local" && mode !== "native") {
  if (localPicked) {
    console.log("\nWhen a local model can't do something, may Blink use the paid cloud model?");
    set("BLINK_CLOUD_FALLBACK", await pick("Choose", { ask: "Ask me each time (recommended)", auto: "Yes, without asking (shown on screen)", never: "Never" }, old.BLINK_CLOUD_FALLBACK ?? "ask"));
  }
  console.log("\nSpending limits for paid models (USD; Enter accepts, \"none\" for no limit). Local models are never limited.");
  for (const [key, label, def] of [["BLINK_BUDGET_TASK_USD", "Per command", "0.10"], ["BLINK_BUDGET_DAY_USD", "Per day", "1.00"], ["BLINK_BUDGET_MONTH_USD", "Per month", "10.00"]] as const) {
    const v = await ask(label, old[key] ?? def);
    set(key, v === "none" ? undefined : checkSetting(key, v) ? old[key] : v);
  }
  const def = PROVIDERS[cloudProvider!];
  console.log(`\nWhat goes to ${def.label} when a command needs it: your words, the front app's name, open tab titles,`);
  console.log("and the text of the current page or window when relevant. Native commands send nothing to a model. Speech is recognised on the");
  console.log("Mac when macOS has an on-device model for your language (or with whisper.cpp); otherwise Apple's recogniser may use Apple's servers.");
  set("BLINK_CLOUD_SCREENSHOTS", (await yes(`Also allow window screenshots to ${def.label} for games, canvases and captchas?`, old.BLINK_CLOUD_SCREENSHOTS ? old.BLINK_CLOUD_SCREENSHOTS === "1" : legacyClaude)) ? "1" : "0");
} else if (mode === "local") {
  set("BLINK_CLOUD_FALLBACK", "never");
  console.log("\nLocal Only: commands that need a model run on this Mac. No request goes to a cloud model.");
}

// 5. Emergency stop
const stopKey = await ask("\nEmergency stop shortcut (stops everything Blink is doing, from any app)", old.BLINK_STOP_KEY ?? "ctrl+opt+escape");
set("BLINK_STOP_KEY", stopKey === "ctrl+opt+escape" ? undefined : stopKey);

// 6. Apps with their own plans: Claude and ChatGPT can use Blink's tools on your subscription, no API key needed
const apps = detect();
if (apps.claude.app) {
  console.log("\nFound the Claude app. With Blink's tools, Claude plans on your Claude plan and Blink does it on screen, reading windows as text.");
  const want = await yes(apps.claude.connected ? "It's connected. Keep it?" : "Connect Blink to the Claude app?", apps.claude.connected); // a new connection is opt-in
  if (want !== apps.claude.connected) console.log(connectClaude(!want));
}
if (apps.chatgpt.app || apps.chatgpt.codex) {
  console.log(`\nFound ${apps.chatgpt.app ? "the ChatGPT app" : "Codex"}. With Blink's tools, ChatGPT plans on your ChatGPT plan and Blink acts on screen.`);
  const want = await yes(apps.chatgpt.connected ? "It's connected. Keep it?" : "Connect Blink to ChatGPT (and Codex)?", apps.chatgpt.connected);
  if (want !== apps.chatgpt.connected) console.log(connectChatGPT(!want));
}

// 7. Listening
console.log("\nHow should Blink listen?");
const listen = await pick("Choose", { ptt: "Hold a key while you talk (recommended)", wake: "Always listening, acts only on \"Blink, …\"", always: "Always listening, acts on everything" }, old.BLINK_MODE ?? "ptt");
let ptt = old.BLINK_PTT_KEYCODE ?? "61";
if (listen === "ptt") { console.log("\nWhich key?"); ptt = await pick("Choose", PTT_KEYS, ptt); }
console.log("\nWhich language will you speak?");
const lang = await pick("Choose", {
  en: "English (fastest: Apple's on-device speech, words appear as you talk)",
  one: "One other language (Apple's on-device speech, e.g. hi-IN, es-ES, fr-FR)",
  any: "Any language, detected automatically (whisper.cpp on this Mac, a 180 MB download)",
}, old.BLINK_STT === "whisper" ? "any" : old.BLINK_LOCALE && old.BLINK_LOCALE !== "en-US" ? "one" : "en");
let locale = "en-US", stt = "apple";
if (lang === "one") locale = await ask("Language code", old.BLINK_LOCALE && old.BLINK_LOCALE !== "en-US" ? old.BLINK_LOCALE : "hi-IN");
if (lang === "any") {
  stt = "whisper";
  if (!whisperBinary()) {
    const brew = (() => { try { return execFileSync("/usr/bin/which", ["brew"]).toString().trim(); } catch { return ""; } })();
    if (brew && (await yes("whisper.cpp isn't installed. Install it with Homebrew now?", true))) execFileSync(brew, ["install", "whisper-cpp"], { stdio: "inherit" });
    else console.log("Install it later with: brew install whisper-cpp (Blink uses Apple speech until then).");
  }
  if (!existsSync(WHISPER_MODEL)) {
    console.log("Downloading the speech model (about 180 MB)…");
    mkdirSync(path.dirname(WHISPER_MODEL), { recursive: true });
    const res = await fetch(WHISPER_MODEL_URL);
    if (!res.ok || !res.body) console.log(`Download failed (${res.status}). Run npm run setup again later.`);
    else {
      const total = Number(res.headers.get("content-length") ?? 0);
      const out = createWriteStream(WHISPER_MODEL + ".part");
      let got = 0, shown = 0;
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        out.write(chunk); got += chunk.length;
        if (total && got - shown > total / 20) { shown = got; process.stdout.write(`  ${Math.round((100 * got) / total)}%\r`); }
      }
      await new Promise((r) => out.end(r));
      renameSync(WHISPER_MODEL + ".part", WHISPER_MODEL);
      console.log("  done.      ");
    }
  }
}
const priv = await ask("\nApps Blink must never open unless you name them", old.BLINK_PRIVATE_APPS ?? "Messages,Tailscale,1Password,Passwords,Keychain Access,Bitwarden,Dashlane");
const shell = await yes("Allow shell commands through AppleScript?", old.BLINK_ALLOW_SHELL === "1");
Object.assign(next, { BLINK_MODE: listen, BLINK_PTT_KEYCODE: ptt, BLINK_LOCALE: locale, BLINK_STT: stt, BLINK_PRIVATE_APPS: priv, BLINK_ALLOW_SHELL: shell ? "1" : "0" });

mkdirSync(BLINK_HOME, { recursive: true });
writeSettings(next);
const summary = mode === "native" ? "native commands only"
  : `${MODES[mode].split(":")[0]}${localPicked ? ` · local ${localProvider} ${localPicked.fast}` : ""}${cloudPicked ? ` · cloud ${PROVIDERS[cloudProvider!].label} ${cloudPicked.fast}` : ""}`;
console.log(`\nSaved to ${CONFIG_FILE}: ${summary}.`);
console.log(`
Last step: macOS will ask your terminal app for Accessibility, Microphone and Speech Recognition the first time.
Allow all three (System Settings > Privacy & Security), then restart Blink.

Start it with: npm start${listen === "ptt" ? `   (hold ${PTT_KEYS[ptt]} while you talk)` : ""}
Change things later: npm run setup, or npm run blink -- config / doctor / models / usage
`);
rl.close();
