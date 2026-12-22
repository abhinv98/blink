// Settings, loaded before anything else reads process.env.
// Order: real environment > .env in the Blink folder (not in the app) > config.json (written by `npm run setup` or the app).
// The .env is the one next to package.json, never one in whatever folder `blink` happens to run from: another
// project's .env could hold its own keys and settings.
// The API key lives in the macOS Keychain (service "blink"), never in a file.
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { APP_MODE, BLINK_HOME, CONFIG_FILE, LEGACY_CONFIG_FILE, RESOURCES_ROOT } from "./paths.ts";

export { BLINK_HOME, CONFIG_FILE } from "./paths.ts";
// The Blink folder (a checkout, or the app's resources): where bin/, native/ and .env live.
export const ROOT = RESOURCES_ROOT;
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

// Where the Claude key came from. v0.2.0 kept it in Blink's .env or the Keychain; a key that is only in your shell
// (set for some other tool) doesn't make this a v0.2 Claude setup.
export const keySource: { anthropic?: "shell" | "dotenv" | "keychain" } = { anthropic: process.env.ANTHROPIC_API_KEY ? "shell" : undefined };
// A checkout reads the .env next to package.json (never one in the folder Blink runs from); the app reads none.
const DOTENV = path.join(ROOT, ".env");
if (!APP_MODE && existsSync(DOTENV)) process.loadEnvFile(DOTENV);
if (!keySource.anthropic && process.env.ANTHROPIC_API_KEY) keySource.anthropic = "dotenv";
for (const [k, v] of Object.entries(readConfig())) if (!process.env[k] && v !== "") process.env[k] = String(v);
if (!process.env.ANTHROPIC_API_KEY && process.env.BLINK_KEYCHAIN !== "off") { const k = keychainKey(); if (k) { process.env.ANTHROPIC_API_KEY = k; keySource.anthropic = "keychain"; } }
