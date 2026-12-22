import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const CONFIG_URL = new URL("../src/config.ts", import.meta.url).href;

function loadConfig(cwd: string, home: string, overrides: NodeJS.ProcessEnv) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("BLINK_")) delete env[key];
  Object.assign(env, overrides, {
    HOME: home,
    USERPROFILE: home,
    ANTHROPIC_API_KEY: "test-key", // keep the test independent of macOS Keychain
  });
  const script = `const c = await import(${JSON.stringify(CONFIG_URL)}); console.log(JSON.stringify({
    config: c.readConfig(), mode: process.env.BLINK_MODE, fromEnv: process.env.FROM_ENV,
    fromDotenv: process.env.FROM_DOTENV, legacyOnly: process.env.LEGACY_ONLY
  }));`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd, env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout) as {
    config: Record<string, string>; mode?: string; fromEnv?: string; fromDotenv?: string; legacyOnly?: string;
  };
}

test("app mode skips CWD .env and falls back to legacy config without overriding real env", (t) => {
  const temp = mkdtempSync(path.join(tmpdir(), "blink-config-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const home = path.join(temp, "home");
  const legacy = path.join(home, ".blink");
  const writable = path.join(temp, "writable");
  const cwd = path.join(temp, "cwd");
  mkdirSync(legacy, { recursive: true });
  mkdirSync(cwd);
  writeFileSync(path.join(legacy, "config.json"), JSON.stringify({
    BLINK_MODE: "wake", FROM_ENV: "config", FROM_DOTENV: "config", LEGACY_ONLY: "legacy",
  }));
  writeFileSync(path.join(cwd, ".env"), "BLINK_MODE=always\nFROM_ENV=dotenv\nFROM_DOTENV=dotenv\n");

  const app = loadConfig(cwd, home, {
    BLINK_APP: "1", BLINK_HOME: writable, FROM_ENV: "environment",
  });
  assert.deepEqual(app.config, { BLINK_MODE: "wake", FROM_ENV: "config", FROM_DOTENV: "config", LEGACY_ONLY: "legacy" });
  assert.equal(app.mode, "wake");
  assert.equal(app.fromEnv, "environment");
  assert.equal(app.fromDotenv, "config");
  assert.equal(app.legacyOnly, "legacy");

  mkdirSync(writable);
  writeFileSync(path.join(writable, "config.json"), JSON.stringify({ BLINK_MODE: "ptt", NEW_ONLY: "new" }));
  const primary = loadConfig(cwd, home, { BLINK_APP: "1", BLINK_HOME: writable });
  assert.deepEqual(primary.config, { BLINK_MODE: "ptt", NEW_ONLY: "new" });
  assert.equal(primary.mode, "ptt");
  assert.equal(primary.fromDotenv, undefined);
  assert.equal(primary.legacyOnly, undefined);

  // A checkout reads only the .env next to package.json, never one in the folder Blink runs from (another project's
  // .env may hold its own keys): the folder's .env here is ignored, and the config file applies.
  const dev = loadConfig(cwd, home, { BLINK_HOME: writable, FROM_ENV: "environment" });
  assert.equal(dev.mode, "ptt");
  assert.equal(dev.fromEnv, "environment");
  assert.equal(dev.fromDotenv, undefined);
});
