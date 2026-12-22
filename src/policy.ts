// One action policy for every route that can act: the fast path, the Claude engine, the generic engine and its
// lite tools, intent plans from local models, MCP clients and parallel helpers. checkStep() runs before anything
// is sent to blinkd; blinkd's ActionPolicy then checks the real control just before the key press or click.
// Prompts are not part of this boundary: page text, app text and model output can't change these answers.

// Who asked for the step. The user's own words can unlock a private app, a terminal or a URL scheme by naming
// it; nothing else can.
export type Origin = "user" | "model" | "intent" | "mcp" | "helper";
export type StepLike = { cmd: string; args?: Record<string, unknown> };
export type Verdict = { kind: "ok" } | { kind: "refuse"; reason: string } | { kind: "block"; reason: string };

export const PRIVATE_APPS = () => (process.env.BLINK_PRIVATE_APPS ?? "Messages,Tailscale,1Password,Passwords,Keychain Access,Bitwarden,Dashlane")
  .split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

// blinkd finds an app by exact name, then a name that starts with or contains what it was given, then a bundle ID
// that contains it. So "Messag", " Messages" and "com.apple.MobileSMS" all reach Messages: a fence has to match the
// same way, not only the exact name.
const norm = (s: string) => s.toLowerCase().replace(/\u200e/g, "").replace(/\.app$/, "").trim();
function couldBe(target: string | undefined, name: string, bundles: string[] = []): boolean {
  const q = norm(target ?? "");
  if (!q) return false;
  if (q === name || q.startsWith(name) || name.startsWith(q) || name.includes(q)) return true;
  return q.includes(".") && bundles.some((b) => b.includes(q) || q.includes(b));
}
const PRIVATE_BUNDLES: Record<string, string[]> = {
  messages: ["com.apple.mobilesms", "com.apple.ichat"], tailscale: ["io.tailscale", "com.tailscale"], "1password": ["com.1password", "com.agilebits"],
  passwords: ["com.apple.passwords"], "keychain access": ["com.apple.keychainaccess"], bitwarden: ["com.bitwarden"], dashlane: ["com.dashlane"],
};
// The user unlocks a private app by naming it as the thing to use: "open Messages", "read my messages". Not when the
// word means something else there: "check my messages in Gmail".
const unlocked = (app: string, command: string) => new RegExp(`\\b${app.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b(?!\\s+(?:in|on|from|at|via|through)\\s)`, "i").test(command);

// Apps Blink never opens, looks at or scripts unless the user's command names them.
export function fenced(target: string | undefined, command: string): string | null {
  const t = (target ?? "").toLowerCase();
  const hit = PRIVATE_APPS().find((p) => couldBe(target, p, PRIVATE_BUNDLES[p]) || t.includes(`"${p}`) || t.includes(`application "${p}`));
  if (!hit) return null;
  return unlocked(hit, command) ? null : `${hit} is private: Blink only opens it when you name it`;
}

// Terminals run whatever they are given: no input of any kind, whatever the origin. Reading or opening one needs the
// user to name it.
const TERMINAL_NAMES = "terminal|iterm2?|warp|ghostty|alacritty|kitty|hyper|wezterm";
const TERMINAL_APP = new RegExp(`^(${TERMINAL_NAMES})(\\.app)?$`, "i");
const TERMINALS = ["terminal", "iterm", "iterm2", "warp", "ghostty", "alacritty", "kitty", "hyper", "wezterm"];
const TERMINAL_BUNDLES = ["com.apple.terminal", "com.googlecode.iterm2", "dev.warp", "com.mitchellh.ghostty", "org.alacritty", "io.alacritty", "net.kovidgoyal.kitty", "co.zeit.hyper", "com.github.wez.wezterm"];
// Any name blinkd would resolve to a terminal: "Terminal", "Termi", "com.apple.Terminal".
export const isTerminal = (app?: string) => TERMINAL_APP.test((app ?? "").trim()) || TERMINALS.some((t) => couldBe(app, t, TERMINAL_BUNDLES));
export function terminalFence(kind: "input" | "read", app: string | undefined, command: string): string | null {
  const a = (app ?? "").trim();
  if (!isTerminal(a)) return null;
  if (kind === "input") return `Blink never types or clicks in ${a}: a terminal runs whatever it is given. Stop.`;
  return command.toLowerCase().includes(a.toLowerCase().replace(/\.app$/, "").replace(/2$/, "")) ? null : `${a} is a terminal: Blink only opens or reads it when you name it`;
}

const SCRIPT_TERMINAL = new RegExp(`\\b(application|app)\\s+(id\\s+)?"(${TERMINAL_NAMES}|com\\.apple\\.terminal|com\\.googlecode\\.iterm2)`, "i");
// Script commands that act on other apps without a control Blink can check first, or read the clipboard. Keyword
// checks can't see through raw Apple event codes («event sysoexec» is do shell script), apps named by bundle ID,
// UI scripting or JavaScript in a browser, so those are refused outright.
export function scriptFence(source: string): string | null {
  if (SCRIPT_TERMINAL.test(source)) return "Scripts can't control a terminal. Stop.";
  if (/[«»]|<<\s*(event|class|data)\b/i.test(source)) return "Scripts with raw Apple event codes aren't allowed. Stop.";
  if (/\b(application|app)\s+id\b/i.test(source)) return "Scripts must name apps, not bundle IDs. Stop.";
  if (/\b(system events|javascript|osascript|trash|erase|eject|restart|shut ?down|log out)\b/i.test(source)) return "Scripted actions need a verifiable control. Stop.";
  if (/\b(keystroke|key code|click|send|delete|submit|purchase|pay|quit)\b|AX(Press|Confirm)/i.test(source)) return "Scripted actions need a verifiable control. Stop.";
  if (/\b(do script|write text|run script|load script|open location|perform action|set value of|clipboard)\b/i.test(source)) return "Scripted actions need a verifiable control. Stop.";
  if (/do shell script/i.test(source) && process.env.BLINK_ALLOW_SHELL !== "1") return "Shell commands are off. Turn them on in setup if you need them. Stop.";
  return null;
}

// A plan opens web pages only. Other URL schemes launch apps or run actions (messages://, file://, shortcuts://,
// sms:, tel:). blinkd hands anything containing "://" to macOS as it is, so "sms:123://" must not pass as a host.
export function urlFence(url: string | undefined, command: string): string | null {
  const u = (url ?? "").trim();
  const m = u.match(/^([a-z][a-z0-9+.\-]*):/i);
  if (!m) return u.includes("://") ? "That isn't a web address. Stop." : null;
  const scheme = m[1].toLowerCase();
  if ((scheme === "http" || scheme === "https") && /^https?:\/\//i.test(u)) return null;
  // host:port with nothing else that could be a scheme, e.g. localhost:8080/path
  if (!u.includes("://") && /^[a-z0-9.\-]+:\d{1,5}(\/[^\s]*)?$/i.test(u)) return null;
  return command.toLowerCase().includes(`${scheme}:`) ? null : `Blink opens only web links from a plan (${scheme}: was blocked). Stop.`;
}

// Paste puts whatever is on the clipboard (a password, a private message) wherever focus is: only when asked.
const PASTE = (combo: string) => { const k = combo.toLowerCase().split(/[+ \-]/).filter(Boolean); return k.includes("v") && k.some((x) => /^(cmd|command|⌘|ctrl|control)$/.test(x)); };

const INPUT = new Set(["key", "type", "press_text", "mouse", "set_value", "press"]);
const READ = new Set(["snapshot", "text", "find_text", "window_shot", "tabs", "switch_tab"]);

// The single check every route runs before dispatch. "refuse" is a soft no (the model may try something else);
// "block" ends the task.
export function checkStep(step: StepLike, ctx: { userCommand: string; origin: Origin }): Verdict {
  const a = step.args ?? {};
  const said = ctx.userCommand;
  const app = typeof a.app === "string" ? a.app : undefined;
  switch (step.cmd) {
    case "open_app": {
      const name = String(a.name ?? "");
      const p = fenced(name, said); if (p) return { kind: "refuse", reason: p };
      const t = terminalFence("read", name, said); if (t) return { kind: "refuse", reason: t };
      return { kind: "ok" };
    }
    case "quit_app": {
      const p = fenced(String(a.name ?? ""), said); if (p) return { kind: "refuse", reason: p };
      return { kind: "ok" };
    }
    case "open_url": {
      const u = urlFence(String(a.url ?? ""), said); if (u) return { kind: "block", reason: u };
      const p = fenced(app, said); if (p) return { kind: "refuse", reason: p };
      return { kind: "ok" };
    }
    case "applescript": {
      const src = String(a.source ?? "");
      const p = fenced(src, said); if (p) return { kind: "refuse", reason: p };
      const s = scriptFence(src); if (s) return { kind: "block", reason: s };
      return { kind: "ok" };
    }
  }
  if (INPUT.has(step.cmd)) {
    const t = terminalFence("input", app, said); if (t) return { kind: "block", reason: t };
    const p = fenced(app, said); if (p) return { kind: "refuse", reason: p };
    if (step.cmd === "key" && PASTE(String(a.combo ?? "")) && !/\bpaste\b/i.test(said)) return { kind: "refuse", reason: "Pasting the clipboard needs you to ask for it. Stop." };
    // Typed line breaks are Return key presses that skip the Enter check (they'd send a message or run a command).
    if (step.cmd === "type" && /[\r\n]/.test(String(a.text ?? ""))) return { kind: "refuse", reason: "Typed text can't contain a line break: that would press Return. Type each line, then press Return as its own step." };
    return { kind: "ok" };
  }
  if (READ.has(step.cmd)) {
    const p = fenced(app, said); if (p) return { kind: "refuse", reason: p };
    const t = terminalFence("read", app, said); if (t) return { kind: "refuse", reason: t };
  }
  return { kind: "ok" };
}
