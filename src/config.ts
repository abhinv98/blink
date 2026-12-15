// Settings, loaded before anything else reads process.env.
// Order: real environment > .env in the project > ~/.blink/config.json (written by `npm run setup`).
// The API key lives in the macOS Keychain (service "blink"), never in a file.
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";

export const BLINK_HOME = process.env.BLINK_HOME ?? path.join(homedir(), ".blink");
export const CONFIG_FILE = path.join(BLINK_HOME, "config.json");
export const KEYCHAIN = { service: "blink", account: "anthropic-api-key" };

export const PTT_KEYS: Record<string, string> = { "61": "Right Option", "54": "Right Command", "62": "Right Control", "63": "Fn" };
export const pttKeyName = () => PTT_KEYS[process.env.BLINK_PTT_KEYCODE ?? "61"] ?? `key ${process.env.BLINK_PTT_KEYCODE}`;

export function readConfig(): Record<string, string> {
  try { return existsSync(CONFIG_FILE) ? JSON.parse(readFileSync(CONFIG_FILE, "utf8")) : {}; } catch { return {}; }
}

export function keychainKey(): string | undefined {
  try {
    return execFileSync("security", ["find-generic-password", "-s", KEYCHAIN.service, "-a", KEYCHAIN.account, "-w"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || undefined;
  } catch { return undefined; }
}

if (existsSync(".env")) process.loadEnvFile(".env");
for (const [k, v] of Object.entries(readConfig())) if (!process.env[k] && v !== "") process.env[k] = String(v);
if (!process.env.ANTHROPIC_API_KEY) { const k = keychainKey(); if (k) process.env.ANTHROPIC_API_KEY = k; }
