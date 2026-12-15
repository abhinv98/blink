// Talks to bin/blinkd over JSON lines. call() resolves with the helper's reply; events (speech, ready) are emitted.
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import path from "node:path";

export type Reply = { id: number; ok: boolean; ms: number; error?: string; [key: string]: unknown };

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "blinkd");

export class Native extends EventEmitter {
  proc: ChildProcess;
  seq = 0;
  pending = new Map<number, (r: Reply) => void>();
  ready: Promise<Record<string, unknown>>;

  constructor() {
    super();
    this.proc = spawn(BIN, [], { stdio: ["pipe", "pipe", "inherit"] });
    this.ready = new Promise((resolve) => this.once("ready", resolve));
    this.proc.on("exit", (code) => this.emit("exit", code));
    const lines = createInterface({ input: this.proc.stdout! });
    lines.on("line", (line) => {
      let msg: Record<string, unknown>;
      try { msg = JSON.parse(line); } catch { return; }
      if (typeof msg.id === "number") {
        const done = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        done?.(msg as Reply);
      } else if (typeof msg.event === "string") {
        this.emit(msg.event, msg);
      }
    });
  }

  call(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 15000): Promise<Reply> {
    const id = ++this.seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ id, ok: false, ms: timeoutMs, error: `${cmd} timed out` });
      }, timeoutMs);
      this.pending.set(id, (r) => { clearTimeout(timer); resolve(r); });
      this.proc.stdin!.write(JSON.stringify({ id, cmd, ...args }) + "\n");
    });
  }

  hud(text: string, state = "") { void this.call("hud", { text, state }); }

  close() { this.proc.stdin!.end(); }
}
