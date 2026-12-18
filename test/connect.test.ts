// Connecting MCP clients, tested only in temporary homes: the user's real Claude, ChatGPT and Codex settings are
// never read or written here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const root = mkdtempSync(path.join(tmpdir(), "blink-connect-"));
process.env.HOME = path.join(root, "home");
process.env.CODEX_HOME = path.join(root, "codex");
process.env.BLINK_HOME = path.join(root, "blink");
process.env.BLINK_KEYCHAIN = "off";
const { connectClaude, claudeConnected, CLAUDE_CONFIG, connectChatGPT, CODEX_CONFIG, MCP_ENTRY } = await import("../src/connect.ts");
const which = (bin: string) => { try { return execFileSync("/usr/bin/which", [bin], { encoding: "utf8" }).trim(); } catch { return ""; } };

test("the paths used are the temporary ones", () => {
  assert.ok(CLAUDE_CONFIG().startsWith(root));
  assert.ok(CODEX_CONFIG().startsWith(root));
});

test("Claude app: Blink is added next to other servers, with a backup, and removed cleanly", () => {
  const file = CLAUDE_CONFIG();
  mkdirSync(path.dirname(file), { recursive: true });
  const before = { mcpServers: { other: { command: "npx", args: ["-y", "other"] } }, globalShortcut: "Alt+Space" };
  writeFileSync(file, JSON.stringify(before, null, 2));
  connectClaude();
  const cfg = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(cfg.mcpServers.other, before.mcpServers.other, "other servers kept");
  assert.equal(cfg.globalShortcut, "Alt+Space", "other settings kept");
  assert.ok(path.isAbsolute(cfg.mcpServers.blink.command), "an absolute node path: apps don't have your shell's PATH");
  assert.deepEqual(cfg.mcpServers.blink.args, [MCP_ENTRY]);
  assert.ok(existsSync(file + ".before-blink"), "backup kept");
  assert.equal(claudeConnected(), true);
  connectClaude(true);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), before);
  assert.equal(claudeConnected(), false);
});

test("Claude app: a config that isn't valid JSON is left exactly as it is", () => {
  const file = CLAUDE_CONFIG();
  writeFileSync(file, "{ not json");
  assert.match(connectClaude(), /isn't valid JSON/);
  assert.equal(readFileSync(file, "utf8"), "{ not json");
});

test("ChatGPT / Codex: the Codex CLI reads Blink's entry as a stdio server", { skip: !which("codex") && "codex CLI not installed" }, () => {
  mkdirSync(process.env.CODEX_HOME!, { recursive: true });
  writeFileSync(CODEX_CONFIG(), 'model = "x"\n\n[mcp_servers.other]\ncommand = "npx"\nargs = ["-y", "x"]\n');
  connectChatGPT();
  const env = { ...process.env, HOME: process.env.HOME!, CODEX_HOME: process.env.CODEX_HOME! };
  const got = JSON.parse(execFileSync(which("codex"), ["mcp", "get", "blink", "--json"], { encoding: "utf8", env }));
  assert.equal(got.enabled, true);
  assert.equal(got.transport.type, "stdio");
  assert.deepEqual(got.transport.args, [MCP_ENTRY]);
  assert.equal(got.transport.env.BLINK_MCP_CLIENT, "chatgpt");
  assert.match(execFileSync(which("codex"), ["mcp", "list"], { encoding: "utf8", env }), /other/, "the other server is still there");
});

const helper = path.join(import.meta.dirname, "..", "bin", "blinkd");
test("MCP round trip: an MCP client starts Blink's server, lists its tools, and the policy applies to its calls",
  { skip: (process.platform !== "darwin" || !existsSync(helper)) && "needs macOS and bin/blinkd" }, async () => {
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
    const t = new StdioClientTransport({ command: process.execPath, args: [MCP_ENTRY], env: { ...process.env as Record<string, string>, BLINK_MCP_CLIENT: "test", BLINK_USAGE_LEDGER: "off" }, stderr: "pipe" });
    const c = new Client({ name: "blink-test", version: "1" });
    await c.connect(t);
    try {
      assert.equal(c.getServerVersion()?.name, "blink");
      const { tools } = await c.listTools();
      const names = tools.map((x) => x.name);
      for (const n of ["do", "snapshot", "read_page", "switch_tab", "find_text", "apps"]) assert.ok(names.includes(n), n);
      assert.ok(!names.includes("confirm") && !names.includes("parallel"), "the client asks the user itself; no helper models");
      const apps = await c.callTool({ name: "apps", arguments: {} });
      assert.notEqual(apps.isError, true);
      const bad = await c.callTool({ name: "do", arguments: { steps: [{ action: "format_disk" }] } });
      assert.equal(bad.isError, true, "invalid arguments never run");
      const term = await c.callTool({ name: "do", arguments: { steps: [{ action: "type", app: "Terminal", text: "ls" }], done: true } });
      assert.match(JSON.stringify(term.content), /never types or clicks in Terminal/);
    } finally { await c.close(); }
  });
