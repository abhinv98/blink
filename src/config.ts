// Settings, loaded before anything else reads process.env.
// Order: real environment > .env in the project > ~/.blink/config.json (written by `npm run setup`).
// The API key lives in the macOS Keychain (service "blink"), never in a file.
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { APP_MODE, BLINK_HOME, CONFIG_FILE, LEGACY_CONFIG_FILE } from "./paths.ts";

export { BLINK_HOME, CONFIG_FILE } from "./paths.ts";
export const KEYCHAIN = { service: "blink", account: "anthropic-api-key" };

export const PTT_KEYS: Record<string, string> = { "61": "Right Option", "54": "Right Command", "62": "Right Control", "63": "Fn" };
export const pttKeyName = () => PTT_KEYS[process.env.BLINK_PTT_KEYCODE ?? "61"] ?? `key ${process.env.BLINK_PTT_KEYCODE}`;

export function readConfig(): Record<string, string> {
  const file = !existsSync(CONFIG_FILE) && APP_MODE && existsSync(LEGACY_CONFIG_FILE) ? LEGACY_CONFIG_FILE : CONFIG_FILE;
  try { return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}; } catch { return {}; }
}

export function keychainKey(): string | undefined {
  try {
    return execFileSync("security", ["find-generic-password", "-s", KEYCHAIN.service, "-a", KEYCHAIN.account, "-w"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || undefined;
  } catch { return undefined; }
}

if (!APP_MODE && existsSync(".env")) process.loadEnvFile(".env");
for (const [k, v] of Object.entries(readConfig())) if (!process.env[k] && v !== "") process.env[k] = String(v);
if (!process.env.ANTHROPIC_API_KEY) { const k = keychainKey(); if (k) process.env.ANTHROPIC_API_KEY = k; }
