// Files that ship with Blink live under resources; files Blink writes live under its writable home.
// This module only computes paths: callers create directories when they actually need them.
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const APP_MODE = process.env.BLINK_APP === "1";
export const RESOURCES_ROOT = process.env.BLINK_RESOURCES ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const resourcePath = (...parts: string[]) => path.join(RESOURCES_ROOT, ...parts);

export const BLINK_HOME = process.env.BLINK_HOME ?? (APP_MODE
  ? path.join(homedir(), "Library", "Application Support", "Blink")
  : path.join(homedir(), ".blink"));
export const writablePath = (...parts: string[]) => path.join(BLINK_HOME, ...parts);

export const CONFIG_FILE = writablePath("config.json");
export const LEGACY_CONFIG_FILE = path.join(homedir(), ".blink", "config.json");
export const AUDIT_LOG = APP_MODE
  ? path.join(homedir(), "Library", "Logs", "Blink", "audit.jsonl")
  : path.join(RESOURCES_ROOT, "logs", "audit.jsonl"); // the Blink folder, wherever Blink is started from
export const NATIVE_SOCKET = process.env.BLINK_NATIVE_SOCKET;
