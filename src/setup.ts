// `npm run setup`: checks the Mac, builds the native helper, stores your API key in the Keychain
// and saves your settings to ~/.blink/config.json. Run it again any time to change something.
import { BLINK_HOME, CONFIG_FILE, KEYCHAIN, PTT_KEYS, readConfig, keychainKey } from "./config.ts";
import { existsSync, mkdirSync, writeFileSync, createWriteStream, renameSync, readFileSync, copyFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { WHISPER_MODEL, WHISPER_MODEL_URL, whisperBinary } from "./whisper.ts";
import { execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline/promises";

const rl = createInterface({ input: process.stdin, terminal: false });
const lines = rl[Symbol.asyncIterator]();
const ask = async (q: string, def = "") => {
  process.stdout.write(def ? `${q} [${def}]: ` : `${q}: `);
  const r = await lines.next();
  if (r.done) process.stdout.write("\n");
  return (r.done ? "" : String(r.value)).trim() || def;
};
const pick = async (q: string, options: Record<string, string>, def: string) => {
  const keys = Object.keys(options);
  keys.forEach((k, i) => console.log(`  ${i + 1}. ${options[k]}`));
  const a = await ask(q, String(keys.indexOf(def) + 1 || 1));
  return keys[Number(a) - 1] ?? def;
};

console.log("\nBlink setup\n");

// 1. The Mac
if (process.platform !== "darwin") { console.log("Blink runs on macOS only."); process.exit(1); }
if (!existsSync("bin/blinkd")) {
  try { execFileSync("xcrun", ["--find", "swiftc"], { stdio: "ignore" }); }
  catch { console.log("Blink needs Apple's command line tools to build its helper. Run: xcode-select --install, then npm run setup again."); process.exit(1); }
  console.log("Building the native helper (about a minute the first time)…");
  execFileSync("sh", ["scripts/build-native.sh"], { stdio: "inherit" });
}

// 2. The Claude desktop app: Blink can lend it its Mac tools, so it runs tasks on your Claude plan instead of API credits
const CLAUDE_APP = ["/Applications/Claude.app", path.join(homedir(), "Applications/Claude.app")].find((p) => existsSync(p));
const CLAUDE_CONFIG = path.join(homedir(), "Library/Application Support/Claude/claude_desktop_config.json");
let viaClaudeApp = false;
if (CLAUDE_APP) {
  let cfg: { mcpServers?: Record<string, unknown> } = {};
  try { if (existsSync(CLAUDE_CONFIG)) cfg = JSON.parse(readFileSync(CLAUDE_CONFIG, "utf8")); } catch { cfg = {}; }
  const already = !!cfg.mcpServers?.blink;
  console.log(`Found the Claude app. Blink can add its Mac tools to it: you type (or dictate) a task in Claude, Claude plans it on your
Claude plan, and Blink does it on screen by reading windows as text instead of screenshots, which is faster and uses less of your limits.`);
  if ((await ask(already ? "It's connected. Keep it? (y/n)" : "Connect Blink to the Claude app? (y/n)", "y")).toLowerCase().startsWith("y")) {
    const entry = { command: process.execPath, args: [path.resolve("src/mcp.ts")] };
    if (JSON.stringify(cfg.mcpServers?.blink) !== JSON.stringify(entry)) {
      if (existsSync(CLAUDE_CONFIG)) copyFileSync(CLAUDE_CONFIG, CLAUDE_CONFIG + ".before-blink");
      cfg.mcpServers = { ...cfg.mcpServers, blink: entry };
      mkdirSync(path.dirname(CLAUDE_CONFIG), { recursive: true });
      writeFileSync(CLAUDE_CONFIG, JSON.stringify(cfg, null, 2) + "\n");
      console.log("Added. Quit and reopen Claude; it will ask for Accessibility the first time Blink acts. (Old config kept as .before-blink)");
    }
    viaClaudeApp = true;
  } else if (already) {
    copyFileSync(CLAUDE_CONFIG, CLAUDE_CONFIG + ".before-blink");
    delete cfg.mcpServers!.blink;
    writeFileSync(CLAUDE_CONFIG, JSON.stringify(cfg, null, 2) + "\n");
    console.log("Removed Blink from the Claude app.");
  }
}

// 3. Claude by voice
const old = readConfig();
const haveKey = !!keychainKey();
console.log(`\nVoice commands that need thinking use Claude through the Anthropic API. Create a key at https://platform.claude.com/settings/keys${viaClaudeApp ? "\n(Optional now: press Enter to skip and use the Claude app for those instead.)" : ""}`);
const key = await ask(haveKey ? "API key (Enter keeps the one saved)" : "API key (starts with sk-ant-)");
if (key && key !== "") {
  const r = await fetch("https://api.anthropic.com/v1/models?limit=1", { headers: { "x-api-key": key, "anthropic-version": "2023-06-01" } }).catch(() => undefined);
  if (!r?.ok) { console.log(`That key didn't work (${r ? r.status : "no network"}). Nothing saved.`); process.exit(1); }
  // via `security -i` so the key never shows up in a process list
  const sec = spawn("security", ["-i"], { stdio: ["pipe", "ignore", "inherit"] });
  sec.stdin.end(`add-generic-password -U -s ${KEYCHAIN.service} -a ${KEYCHAIN.account} -w ${key}\n`);
  await new Promise((res) => sec.on("exit", res));
  console.log(keychainKey() === key ? "Key checked and saved to your Keychain." : "Couldn't save the key to the Keychain.");
} else if (!haveKey) { console.log(viaClaudeApp ? "No key: voice runs the built-in commands, and the Claude app does the rest." : "No key, so only the built-in commands will work (no Claude)."); }

// 4. Settings
console.log("\nHow should Blink listen?");
const mode = await pick("Choose", { ptt: "Hold a key while you talk (recommended)", wake: "Always listening, acts only on \"Blink, …\"", always: "Always listening, acts on everything" }, old.BLINK_MODE ?? "ptt");
let ptt = old.BLINK_PTT_KEYCODE ?? "61";
if (mode === "ptt") { console.log("\nWhich key?"); ptt = await pick("Choose", PTT_KEYS, ptt); }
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
    if (brew && (await ask("whisper.cpp isn't installed. Install it with Homebrew now? (y/n)", "y")).toLowerCase().startsWith("y")) {
      execFileSync(brew, ["install", "whisper-cpp"], { stdio: "inherit" });
    } else console.log("Install it later with: brew install whisper-cpp (Blink uses Apple speech until then).");
  }
  if (!existsSync(WHISPER_MODEL)) {
    console.log("Downloading the speech model (about 180 MB)…");
    mkdirSync(path.dirname(WHISPER_MODEL), { recursive: true });
    const res = await fetch(WHISPER_MODEL_URL);
    if (!res.ok || !res.body) { console.log(`Download failed (${res.status}). Run npm run setup again later.`); }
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
console.log("\nModel for quick commands");
const fast = await pick("Choose", { "claude-haiku-5-5": "Claude Haiku 5.5 (fastest, cheapest)", "claude-sonnet-5-5": "Claude Sonnet 5.5" }, old.BLINK_MODEL ?? "claude-haiku-5-5");
console.log("\nModel for planning, writing and diagrams");
const smart = await pick("Choose", { "claude-sonnet-5-5": "Claude Sonnet 5.5", "claude-opus-5-5": "Claude Opus 5.5 (slower, best)", "claude-haiku-5-5": "Claude Haiku 5.5 (cheapest)" }, old.BLINK_SMART_MODEL ?? "claude-sonnet-5-5");
const priv = await ask("\nApps Blink must never open unless you name them", old.BLINK_PRIVATE_APPS ?? "Messages,Tailscale,1Password,Passwords,Keychain Access,Bitwarden,Dashlane");
const shell = (await ask("Allow shell commands through AppleScript? (y/n)", old.BLINK_ALLOW_SHELL === "1" ? "y" : "n")).toLowerCase().startsWith("y");

mkdirSync(BLINK_HOME, { recursive: true });
writeFileSync(CONFIG_FILE, JSON.stringify({ ...old, BLINK_MODE: mode, BLINK_PTT_KEYCODE: ptt, BLINK_LOCALE: locale, BLINK_STT: stt, BLINK_MODEL: fast,
  BLINK_SMART_MODEL: smart, BLINK_PRIVATE_APPS: priv, BLINK_ALLOW_SHELL: shell ? "1" : "0" }, null, 2) + "\n");
console.log(`\nSaved to ${CONFIG_FILE}.`);
console.log(`
Last step: macOS will ask your terminal app for Accessibility, Microphone and Speech Recognition the first time.
Allow all three (System Settings > Privacy & Security), then restart Blink.

Start it with: npm start${mode === "ptt" ? `   (hold ${PTT_KEYS[ptt]} while you talk)` : ""}
`);
rl.close();
