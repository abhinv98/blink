// Talks to bin/blinkd over JSON lines. call() resolves with the helper's reply; events (speech, ready) are emitted.
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import { checkedCall } from "./safety.ts";
import { envWithout } from "./providers/keys.ts";
import path from "node:path";

export type Reply = { id: number; ok: boolean; ms: number; error?: string; safety?: "approved" | "blocked"; waitMs?: number; uncertain?: boolean; [key: string]: unknown };

// Commands that change something. If one times out, it may still have happened, so nothing retries it automatically.
export const SIDE_EFFECTS = new Set(["open_app", "open_url", "quit_app", "key", "type", "press", "press_text", "set_value", "mouse", "applescript", "tile", "show_desktop", "switch_tab"]);

export type NativeReply = Reply | { id: number; ok: false; ms: number; safety: "confirm"; challenge: string; question: string };

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "blinkd");

export class Native extends EventEmitter {
  proc: ChildProcess;
  seq = 0;
  pending = new Map<number, (r: NativeReply) => void>();
  ready: Promise<Record<string, unknown>>;

  constructor() {
    super();
    this.proc = spawn(BIN, [], { stdio: ["pipe", "pipe", "inherit"], env: envWithout() }); // blinkd needs no API key
    this.ready = new Promise((resolve) => this.once("ready", resolve));
    this.proc.on("exit", (code) => this.emit("exit", code));
    const lines = createInterface({ input: this.proc.stdout! });
    lines.on("line", (line) => {
      let msg: Record<string, unknown>;
      try { msg = JSON.parse(line); } catch { return; }
      if (typeof msg.id === "number") {
        const done = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        done?.(msg as NativeReply);
      } else if (typeof msg.event === "string") {
        this.emit(msg.event, msg);
      }
    });
  }

  ask?: (question: string) => Promise<string>;

  call(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 15000): Promise<Reply> {
    return checkedCall((name, params) => this.request(name, params, timeoutMs), cmd, args, this.ask);
  }

  private request(cmd: string, args: Record<string, unknown>, timeoutMs: number): Promise<NativeReply> {
    const id = ++this.seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ id, ok: false, ms: timeoutMs, error: `${cmd} timed out`, ...(SIDE_EFFECTS.has(cmd) ? { uncertain: true } : {}) });
      }, timeoutMs);
      this.pending.set(id, (r) => { clearTimeout(timer); resolve(r); });
      this.proc.stdin!.write(JSON.stringify({ id, cmd, ...args }) + "\n");
    });
  }

  hud(text: string, state = "") { void this.call("hud", { text, state }); }

  close() { this.proc.stdin!.end(); }
}
