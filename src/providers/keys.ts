// API keys live in the macOS Keychain (service "blink", one account per provider), or in the provider's usual
// environment variable. They are read only when a request needs them and are never written to config files,
// logs, audit rows or benchmark output.
import { execFileSync, spawn } from "node:child_process";
import type { ProviderId } from "./types.ts";
import { PROVIDERS } from "./registry.ts";

export const SERVICE = "blink";
export const keyAccount = (p: ProviderId) => `${p}-api-key`; // "anthropic-api-key" is the account v0.2.0 used
const cache = new Map<ProviderId, string | null>();
const keychainOff = () => process.env.BLINK_KEYCHAIN === "off" || process.platform !== "darwin";

function fromKeychain(p: ProviderId): string | undefined {
  if (keychainOff()) return undefined;
  try {
    return execFileSync("security", ["find-generic-password", "-s", SERVICE, "-a", keyAccount(p), "-w"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }).trim() || undefined;
  } catch { return undefined; }
}

export function readKey(p: ProviderId): string | undefined {
  const env = PROVIDERS[p].keyEnv;
  if (env && process.env[env]) return process.env[env];
  if (!cache.has(p)) cache.set(p, fromKeychain(p) ?? null);
  return cache.get(p) ?? undefined;
}

export const hasKey = (p: ProviderId) => !!readKey(p);
export const keySource = (p: ProviderId): "env" | "keychain" | null => {
  const env = PROVIDERS[p].keyEnv;
  if (env && process.env[env]) return "env";
  return readKey(p) ? "keychain" : null;
};

// Printable ASCII without quotes or spaces: real keys look like this, and it keeps the `security -i` line unambiguous.
export const plausibleKey = (key: string) => /^[!#-&(-~]{8,512}$/.test(key);

// Written through `security -i` on stdin so the key never appears in a process list.
export async function saveKey(p: ProviderId, key: string): Promise<boolean> {
  if (!plausibleKey(key)) return false;
  if (keychainOff()) return false;
  const sec = spawn("security", ["-i"], { stdio: ["pipe", "ignore", "ignore"] });
  sec.stdin.end(`add-generic-password -U -s ${SERVICE} -a ${keyAccount(p)} -w "${key}"\n`);
  await new Promise((res) => sec.on("exit", res));
  cache.delete(p);
  return fromKeychain(p) === key;
}

export function deleteKey(p: ProviderId): boolean {
  cache.delete(p);
  if (keychainOff()) return false;
  try { execFileSync("security", ["delete-generic-password", "-s", SERVICE, "-a", keyAccount(p)], { stdio: "ignore" }); return true; }
  catch { return false; }
}

// Child processes that don't need a provider's key don't get it.
// Child processes get no credentials they don't need: provider keys, and anything named like a key or token.
const CREDENTIAL = /(_API_KEY|_AUTH_TOKEN|_ACCESS_TOKEN|_BEARER_TOKEN\w*|_SECRET(_ACCESS)?_KEY|_SECRET|_TOKEN)$/i;
export function envWithout(...except: string[]): NodeJS.ProcessEnv {
  const keep = new Set(except);
  const claude = keep.has("ANTHROPIC_API_KEY"); // the Claude Agent SDK may also need ANTHROPIC_AUTH_TOKEN
  const env = { ...process.env };
  for (const def of Object.values(PROVIDERS)) if (def.keyEnv && !keep.has(def.keyEnv)) delete env[def.keyEnv];
  for (const k of Object.keys(env)) if (CREDENTIAL.test(k) && !keep.has(k) && !(claude && k.startsWith("ANTHROPIC_"))) delete env[k];
  return env;
}
