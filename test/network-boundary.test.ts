// Local Only, tested on the real process: starts Blink (src/main.ts, typed input, dry run) with a cloud provider and
// key configured, a local Ollama stand-in, and commands that make the local model give up and fail. Every TCP
// connection the process opens is recorded. Only the local server may appear.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { mockServer, json, ndjson, sse, openaiTurn } from "./helpers/mock-server.ts";

const ready = process.platform === "darwin" && existsSync("bin/blinkd");

async function runBlink(config: Record<string, string>, lines: string[], ollamaReply: (n: number) => string) {
  let n = 0;
  const ollama = await mockServer({
    "GET /api/version": json({ version: "0.40.23" }),
    "GET /api/tags": json({ models: [{ name: "qwen3:1.7b", model: "qwen3:1.7b", size: 1.4e9 }, { name: "gpt-oss:120b-cloud", model: "gpt-oss:120b-cloud", size: 384 }] }),
    "GET /api/ps": json({ models: [] }),
    "POST /api/show": (req, res) => json(req.body.model.includes("cloud") ? { capabilities: ["completion", "tools"], remote_host: "https://ollama.com:443", remote_model: "gpt-oss:120b" } : { capabilities: ["completion", "tools"] })(req, res),
    "POST /api/generate": json({ done: true }),
    "POST /api/chat": (req, res) => ndjson([{ message: { role: "assistant", content: ollamaReply(n++) }, done: false }, { message: { role: "assistant", content: "" }, done: true, prompt_eval_count: 5, eval_count: 2 }])(req, res),
  });
  const cloud = await mockServer({ "GET /models": json({ data: [] }), "POST /chat/completions": sse(openaiTurn({ text: "cloud" })) });
  const home = mkdtempSync(path.join(tmpdir(), "blink-net-"));
  const log = path.join(home, "connections.txt");
  writeFileSync(path.join(home, "config.json"), JSON.stringify(config));
  writeFileSync(log, "");
  // Only this test's settings: none inherited from the shell running the tests.
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("BLINK_")));
  const env = { ...inherited, BLINK_HOME: home, BLINK_KEYCHAIN: "off", BLINK_DRY: "1", BLINK_LOG: path.join(home, "audit.jsonl"), BLINK_OLLAMA_URL: ollama.url,
    BLINK_OPENAI_URL: cloud.url.replace("127.0.0.1", "127.0.0.3"), OPENAI_API_KEY: "sk-test-not-real-000000", BLINK_CONNECTION_LOG: log, BLINK_RETRY_DELAY_MS: "0", BLINK_INTENT: "0" };
  delete (env as Record<string, string | undefined>).ANTHROPIC_API_KEY;
  const child = spawn(process.execPath, ["--import", path.resolve("test/helpers/record-connections.mjs"), "src/main.ts", "--text"], { env, stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  await new Promise<void>((r) => { const t = setInterval(() => { if (out.includes("Blink ready")) { clearInterval(t); r(); } }, 50); setTimeout(() => { clearInterval(t); r(); }, 20000); });
  for (const l of lines) { child.stdin.write(l + "\n"); await new Promise((r) => setTimeout(r, 1500)); }
  child.stdin.end();
  await new Promise((r) => { child.on("exit", r); setTimeout(() => { child.kill(); r(null); }, 20000); });
  const ollamaPort = new URL(ollama.url).port, cloudPort = new URL(cloud.url).port;
  const conns = readFileSync(log, "utf8").split("\n").filter(Boolean);
  const cloudChats = cloud.seen.length;
  await ollama.close(); await cloud.close();
  return { conns, ollamaPort, cloudPort, cloudChats, out, audit: existsSync(env.BLINK_LOG) ? readFileSync(env.BLINK_LOG, "utf8") : "" };
}

test("Local Only: the running Blink process connects to nothing but the local model server", { skip: !ready, timeout: 90000 }, async () => {
  const r = await runBlink({ BLINK_INTELLIGENCE_MODE: "local", BLINK_LOCAL_FAST_MODEL: "qwen3:1.7b", BLINK_LOCAL_SMART_MODEL: "qwen3:1.7b", BLINK_CLOUD_PROVIDER: "openai", BLINK_CLOUD_FALLBACK: "auto" },
    ["what is on this page", "summarize and compare these two tabs", "zoom in"], () => "I couldn't find it.");
  assert.match(r.out, /Blink ready · local mode/);
  const outside = r.conns.filter((c) => !c.startsWith("unix:") && !c.endsWith(`:${r.ollamaPort}`));
  assert.deepEqual(outside, [], `unexpected connections: ${outside.join(", ")}`);
  assert.ok(r.conns.some((c) => c.endsWith(`:${r.ollamaPort}`)), "the local model was used");
  assert.equal(r.cloudChats, 0);
  assert.match(r.audit, /"provider":"ollama"/);
});

test("an Ollama cloud model is not local: Local Only never picks one or sends it a request", { skip: !ready, timeout: 90000 }, async () => {
  const r = await runBlink({ BLINK_INTELLIGENCE_MODE: "local", BLINK_LOCAL_FAST_MODEL: "gpt-oss:120b-cloud" }, ["what is on this page"], () => "hi");
  assert.doesNotMatch(r.audit, /"model":"gpt-oss:120b-cloud".*"modelCalls":[1-9]/);
  assert.match(r.audit, /Local Only|no local one|isn't|couldn't|needs/i);
});
