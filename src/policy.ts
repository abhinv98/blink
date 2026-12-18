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

// Apps Blink never opens, looks at or scripts unless the user's command names them.
export function fenced(target: string | undefined, command: string): string | null {
  const t = (target ?? "").toLowerCase();
  const hit = PRIVATE_APPS().find((p) => t === p || t.includes(`"${p}"`) || t.includes(`application "${p}`) || t.startsWith(p));
  if (!hit) return null;
  return command.toLowerCase().includes(hit) ? null : `${hit} is private: Blink only opens it when you name it`;
}

// Terminals run whatever they are given: no input of any kind, whatever the origin. Reading or opening one needs the
// user to name it.
const TERMINAL_NAMES = "terminal|iterm2?|warp|ghostty|alacritty|kitty|hyper|wezterm";
const TERMINAL_APP = new RegExp(`^(${TERMINAL_NAMES})(\\.app)?$`, "i");
export const isTerminal = (app?: string) => TERMINAL_APP.test((app ?? "").trim());
export function terminalFence(kind: "input" | "read", app: string | undefined, command: string): string | null {
  const a = (app ?? "").trim();
  if (!TERMINAL_APP.test(a)) return null;
  if (kind === "input") return `Blink never types or clicks in ${a}: a terminal runs whatever it is given. Stop.`;
  return command.toLowerCase().includes(a.toLowerCase().replace(/\.app$/, "").replace(/2$/, "")) ? null : `${a} is a terminal: Blink only opens or reads it when you name it`;
}

const SCRIPT_TERMINAL = new RegExp(`\\bapplication\\s+(id\\s+)?"(${TERMINAL_NAMES}|com\\.apple\\.terminal|com\\.googlecode\\.iterm2)"`, "i");
// Script commands that act on other apps without a control Blink can check first, or read the clipboard.
export function scriptFence(source: string): string | null {
  if (SCRIPT_TERMINAL.test(source)) return "Scripts can't control a terminal. Stop.";
  if (/\b(keystroke|key code|click|send|delete|submit|purchase|pay|quit)\b|AX(Press|Confirm)/i.test(source)) return "Scripted actions need a verifiable control. Stop.";
  if (/\b(do script|write text|run script|load script|open location|perform action|set value of|clipboard)\b/i.test(source)) return "Scripted actions need a verifiable control. Stop.";
  if (/do shell script/i.test(source) && process.env.BLINK_ALLOW_SHELL !== "1") return "Shell commands are off. Turn them on in setup if you need them. Stop.";
  return null;
}

// A plan opens web pages only. Other URL schemes launch apps or run actions (messages://, file://, shortcuts://).
export function urlFence(url: string | undefined, command: string): string | null {
  const m = (url ?? "").trim().match(/^([a-z][a-z0-9+.\-]*):(\/\/)?/i);
  if (!m) return null;
  const scheme = m[1].toLowerCase();
  if (scheme === "http" || scheme === "https") return null;
  if (!m[2] && /^[a-z0-9.\-]+$/i.test(scheme) && /^\d/.test(url!.slice(m[0].length))) return null; // host:port, e.g. localhost:8080
  return command.toLowerCase().includes(`${scheme}:`) ? null : `Blink opens only web links from a plan (${scheme}: was blocked). Stop.`;
}

const INPUT = new Set(["key", "type", "press_text", "mouse", "set_value", "press"]);
const READ = new Set(["snapshot", "text", "find_text", "window_shot", "tabs"]);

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
    return { kind: "ok" };
  }
  if (READ.has(step.cmd)) {
    const p = fenced(app, said); if (p) return { kind: "refuse", reason: p };
    const t = terminalFence("read", app, said); if (t) return { kind: "refuse", reason: t };
  }
  return { kind: "ok" };
}
