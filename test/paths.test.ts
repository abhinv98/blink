import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const PATHS_URL = new URL("../src/paths.ts", import.meta.url).href;

function loadPaths(overrides: NodeJS.ProcessEnv = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("BLINK_")) delete env[key];
  Object.assign(env, overrides);
  const script = `import * as p from ${JSON.stringify(PATHS_URL)}; console.log(JSON.stringify({
    app: p.APP_MODE, resources: p.RESOURCES_ROOT, canvas: p.resourcePath("native", "canvas.html"),
    home: p.BLINK_HOME, memory: p.writablePath("memory.md"), config: p.CONFIG_FILE,
    log: p.AUDIT_LOG, socket: p.NATIVE_SOCKET
  }));`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: ROOT, env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout) as Record<string, string | boolean | undefined>;
}

test("development paths retain the legacy layout", () => {
  const p = loadPaths();
  assert.equal(p.app, false);
  assert.equal(p.resources, ROOT);
  assert.equal(p.canvas, path.join(ROOT, "native", "canvas.html"));
  assert.equal(p.home, path.join(homedir(), ".blink"));
  assert.equal(p.config, path.join(homedir(), ".blink", "config.json"));
  // The audit log lives in the Blink folder, not wherever Blink was started from.
  assert.equal(p.log, path.join(ROOT, "logs", "audit.jsonl"));
});

test("app mode separates bundled resources, writable state, and logs", () => {
  const resources = path.join(tmpdir(), "Blink-test-resources");
  const p = loadPaths({ BLINK_APP: "1", BLINK_RESOURCES: resources, BLINK_NATIVE_SOCKET: "/tmp/blink-test.sock" });
  assert.equal(p.app, true);
  assert.equal(p.resources, resources);
  assert.equal(p.canvas, path.join(resources, "native", "canvas.html"));
  assert.equal(p.home, path.join(homedir(), "Library", "Application Support", "Blink"));
  assert.equal(p.memory, path.join(homedir(), "Library", "Application Support", "Blink", "memory.md"));
  assert.equal(p.log, path.join(homedir(), "Library", "Logs", "Blink", "audit.jsonl"));
  assert.equal(p.socket, "/tmp/blink-test.sock");
});

test("BLINK_HOME wins and importing paths creates no directories", (t) => {
  const temp = mkdtempSync(path.join(tmpdir(), "blink-paths-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const home = path.join(temp, "not-created", "Blink");
  const p = loadPaths({ BLINK_APP: "1", BLINK_HOME: home });
  assert.equal(p.home, home);
  assert.equal(p.config, path.join(home, "config.json"));
  assert.equal(existsSync(home), false);
});
