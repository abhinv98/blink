import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const home = mkdtempSync(path.join(tmpdir(), "blink-cli-"));
process.env.BLINK_HOME = home;
process.env.BLINK_KEYCHAIN = "off";
process.env.CODEX_HOME = path.join(home, "codex");
const { checkSetting, writeSettings, readSettings } = await import("../src/settings.ts");
const { upsertCodex, codexBlock, connectChatGPT, codexConnected } = await import("../src/connect.ts");

test("settings are validated, and keys can never be written to the config file", () => {
  assert.equal(checkSetting("BLINK_INTELLIGENCE_MODE", "local"), null);
  assert.match(checkSetting("BLINK_INTELLIGENCE_MODE", "turbo")!, /one of/);
  assert.match(checkSetting("OPENAI_API_KEY", "sk-x")!, /blink keys set/);
  assert.match(checkSetting("BLINK_CUSTOM_API_KEY", "x")!, /blink keys set/);
  assert.equal(checkSetting("BLINK_CUSTOM_SMART", "ollama:qwen3:4b,openai:gpt-6.1-terra"), null);
  assert.match(checkSetting("BLINK_CUSTOM_SMART", "nobody:model")!, /provider:model/);
  assert.match(checkSetting("BLINK_BUDGET_DAY_USD", "-1")!, /dollar/);
  assert.match(checkSetting("BLINK_SOMETHING", "1")!, /unknown setting/);
  const file = path.join(home, "settings.json");
  writeSettings({ BLINK_INTELLIGENCE_MODE: "local", GROQ_API_KEY: "gsk_secret" }, file);
  assert.deepEqual(readSettings(file), { BLINK_INTELLIGENCE_MODE: "local" });
});

test("connecting ChatGPT keeps the rest of config.toml and can be undone", () => {
  const before = 'model = "gpt-6.1-terra"\n\n[mcp_servers.context7]\ncommand = "npx"\nargs = ["-y", "@upstash/context7-mcp"]\n';
  const added = upsertCodex(before, codexBlock("/opt/homebrew/bin/node", "/Users/me/blink/src/mcp.ts"));
  assert.ok(added.startsWith(before.trimEnd()));
  assert.match(added, /\[mcp_servers\.blink\]\ncommand = "\/opt\/homebrew\/bin\/node"\nargs = \["\/Users\/me\/blink\/src\/mcp\.ts"\]/);
  assert.equal(upsertCodex(added, codexBlock("/n", "/m")).match(/\[mcp_servers\.blink\]/g)!.length, 1, "replaced, not duplicated");
  const withSub = added + '\n[mcp_servers.blink.tools.do]\napproval_mode = "prompt"\n\n[profiles.fast]\nmodel = "x"\n';
  const removed = upsertCodex(withSub, null);
  assert.doesNotMatch(removed, /mcp_servers\.blink/);
  assert.match(removed, /\[profiles\.fast\]\nmodel = "x"/);
  assert.match(removed, /\[mcp_servers\.context7\]/);
  assert.equal(upsertCodex("", codexBlock("/n", "/m path/with \"quote\"")).includes('"/m path/with \\"quote\\""'), true, "paths are escaped");

  mkdirIfNeeded(process.env.CODEX_HOME!);
  writeFileSync(path.join(process.env.CODEX_HOME!, "config.toml"), before);
  connectChatGPT();
  assert.equal(codexConnected(), true);
  assert.ok(existsSync(path.join(process.env.CODEX_HOME!, "config.toml.before-blink")), "backup kept");
  connectChatGPT(true);
  assert.equal(codexConnected(), false);
  assert.equal(readFileSync(path.join(process.env.CODEX_HOME!, "config.toml"), "utf8"), before);
});

test("the blink command runs and refuses bad settings", () => {
  const run = (...a: string[]) => { try { return execFileSync(process.execPath, ["scripts/blink.js", ...a], { encoding: "utf8", env: { ...process.env, BLINK_HOME: home } }); } catch (e) { return String((e as { stdout?: string }).stdout ?? e); } };
  assert.match(run("help"), /blink doctor/);
  assert.match(run("config", "set", "BLINK_INTELLIGENCE_MODE", "turbo"), /Not saved/);
  assert.match(run("mode", "economy"), /BLINK_INTELLIGENCE_MODE = economy/);
  assert.equal(JSON.parse(readFileSync(path.join(home, "config.json"), "utf8")).BLINK_INTELLIGENCE_MODE, "economy");
  assert.match(run("keys", "list"), /OpenAI/);
  assert.match(run("models", "openai", "--probe", "gpt-6-luna"), /--allow-paid/, "no paid request without consent");
});

test("run from another folder, blink ignores that folder's .env and writes nothing there", () => {
  const elsewhere = mkdtempSync(path.join(tmpdir(), "blink-elsewhere-"));
  writeFileSync(path.join(elsewhere, ".env"), "BLINK_INTELLIGENCE_MODE=performance\n");
  const blink = path.join(import.meta.dirname, "..", "scripts", "blink.js");
  const env: NodeJS.ProcessEnv = { ...process.env, BLINK_HOME: mkdtempSync(path.join(tmpdir(), "blink-home-")) };
  delete env.BLINK_INTELLIGENCE_MODE;
  const out = execFileSync(process.execPath, [blink, "config"], { encoding: "utf8", cwd: elsewhere, env });
  assert.doesNotMatch(out, /BLINK_INTELLIGENCE_MODE\s+performance/, "another project's .env is not Blink's");
  assert.deepEqual(readdirSync(elsewhere), [".env"], "no logs or files left in the folder it ran from");
});

function mkdirIfNeeded(dir: string) { execFileSync("mkdir", ["-p", dir]); }
