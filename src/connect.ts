// Connects Blink's MCP server to apps that bring their own model and plan: the Claude app, and the ChatGPT
// desktop app with Codex (they share ~/.codex/config.toml; https://learn.chatgpt.com/docs/extend/mcp).
// Each change keeps a backup of the file it edits.
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const MCP_ENTRY = path.join(ROOT, "src", "mcp.ts");

const home = () => process.env.HOME ?? homedir();
export const CLAUDE_CONFIG = () => path.join(home(), "Library/Application Support/Claude/claude_desktop_config.json");
export const CODEX_CONFIG = () => path.join(process.env.CODEX_HOME ?? path.join(home(), ".codex"), "config.toml");
const firstApp = (...names: string[]) => names.flatMap((n) => [`/Applications/${n}.app`, path.join(home(), `Applications/${n}.app`)]).find((p) => existsSync(p));
const which = (bin: string) => { try { return execFileSync("/usr/bin/which", [bin], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || undefined; } catch { return undefined; } };

// Apps start MCP servers without your shell's PATH, so they need a full path to node, and one that survives
// upgrades: Homebrew's /opt/homebrew/bin/node rather than the versioned Cellar path it points to.
export function stableNode(): string {
  const real = (p: string) => { try { return realpathSync(p); } catch { return ""; } };
  const me = real(process.execPath);
  for (const p of ["/opt/homebrew/bin/node", "/usr/local/bin/node", which("node") ?? ""]) if (p && real(p) === me) return p;
  return process.execPath;
}

export type Client = "claude" | "chatgpt";
export function detect() {
  return {
    claude: { app: firstApp("Claude"), connected: claudeConnected() },
    chatgpt: { app: firstApp("ChatGPT"), codex: which("codex"), config: existsSync(CODEX_CONFIG()), connected: codexConnected() },
  };
}

// ---------- Claude app: claude_desktop_config.json ----------
function readJson(file: string): Record<string, any> { try { return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}; } catch { return {}; } }
const claudeEntry = () => ({ command: stableNode(), args: [MCP_ENTRY] });
export function claudeConnected(): boolean { return !!readJson(CLAUDE_CONFIG()).mcpServers?.blink; }
export function connectClaude(remove = false): string {
  const file = CLAUDE_CONFIG();
  // A file Blink can't read is left exactly as it is: rewriting it would drop the user's other settings.
  if (existsSync(file)) { try { JSON.parse(readFileSync(file, "utf8")); } catch { return `${file} isn't valid JSON, so Blink didn't change it. Fix or remove it, then run this again.`; } }
  const cfg = readJson(file);
  if (existsSync(file) && !existsSync(file + ".before-blink")) copyFileSync(file, file + ".before-blink"); // the original, kept once
  if (remove) {
    if (!cfg.mcpServers?.blink) return "Blink wasn't connected to the Claude app.";
    delete cfg.mcpServers.blink;
  } else cfg.mcpServers = { ...cfg.mcpServers, blink: claudeEntry() };
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n");
  return remove ? "Removed Blink from the Claude app. Quit and reopen Claude." : "Connected. Quit and reopen Claude; it asks for Accessibility the first time Blink acts.";
}

// ---------- ChatGPT desktop app and Codex: config.toml ----------
const HEADER = "[mcp_servers.blink]";
// Strings in TOML basic strings accept JSON's escapes for the characters a path can contain.
const toml = (s: string) => JSON.stringify(s);
export function codexBlock(node = stableNode(), entry = MCP_ENTRY): string {
  return [
    HEADER,
    `command = ${toml(node)}`,
    `args = [${toml(entry)}]`,
    `env = { BLINK_MCP_CLIENT = "chatgpt" }`,
    "startup_timeout_sec = 20",
    "tool_timeout_sec = 120",
    "",
  ].join("\n");
}
// Replaces Blink's table (and any [mcp_servers.blink.*] subtables) or appends it, leaving everything else as it was.
export function upsertCodex(text: string, block: string | null): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const t = line.trim();
    if (t === HEADER || t.startsWith("[mcp_servers.blink.")) { skipping = true; continue; }
    if (skipping && t.startsWith("[")) skipping = false;
    if (!skipping) out.push(line);
  }
  let body = out.join("\n").replace(/\n{3,}/g, "\n\n").replace(/\s+$/, "");
  if (block) body = (body ? body + "\n\n" : "") + block;
  return body ? body.replace(/\s*$/, "\n") : "";
}
export function codexConnected(): boolean {
  try { return readFileSync(CODEX_CONFIG(), "utf8").split("\n").some((l) => l.trim() === HEADER); } catch { return false; }
}
export function connectChatGPT(remove = false): string {
  const file = CODEX_CONFIG();
  const before = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (remove && !codexConnected()) return "Blink wasn't connected to ChatGPT or Codex.";
  if (before && !existsSync(file + ".before-blink")) copyFileSync(file, file + ".before-blink"); // the original, kept once
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, upsertCodex(before, remove ? null : codexBlock()));
  return remove ? `Removed Blink from ${file}. In ChatGPT, open Settings → MCP servers and select Restart.`
    : `Added Blink to ${file}. In the ChatGPT desktop app, open Settings → MCP servers and select Restart (or restart Codex). The first time Blink acts, macOS asks to give ChatGPT (or your terminal, for the Codex CLI) Accessibility.`;
}
