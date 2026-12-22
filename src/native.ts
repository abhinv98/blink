// Talks to blinkd over JSON lines, either through its stdio or the packaged app's private socket.
// call() resolves with the helper's reply; events (speech, ready, desktop input) are emitted.
import { spawn, type ChildProcess } from "node:child_process";
import { createConnection, type Socket } from "node:net";
import { createInterface } from "node:readline";
import { EventEmitter } from "node:events";
import { checkedCall } from "./safety.ts";
import { APP_MODE, NATIVE_SOCKET, resourcePath } from "./paths.ts";

export type Reply = { id: number; ok: boolean; ms: number; error?: string; safety?: "approved" | "blocked"; waitMs?: number; [key: string]: unknown };

export type NativeReply = Reply | { id: number; ok: false; ms: number; safety: "confirm"; challenge: string; question: string };

const BIN = resourcePath("bin", "blinkd");
const message = (err: unknown) => err instanceof Error ? err.message : String(err);

export class Native extends EventEmitter {
  proc: ChildProcess | null = null;
  private socket: Socket | null = null;
  private lines: ReturnType<typeof createInterface> | null = null;
  private closed = false;
  private exitEmitted = false;
  private readySettled = false;
  private settleReady!: (value: Record<string, unknown>) => void;
  private failReady!: (err: Error) => void;
  seq = 0;
  pending = new Map<number, (r: NativeReply) => void>();
  ready: Promise<Record<string, unknown>>;

  constructor() {
    super();
    const socketPath = process.env.BLINK_NATIVE_SOCKET ?? NATIVE_SOCKET;
    if (APP_MODE && !socketPath) throw new Error("BLINK_NATIVE_SOCKET is required when BLINK_APP=1");
    this.ready = new Promise((resolve, reject) => { this.settleReady = resolve; this.failReady = reject; });

    if (socketPath) {
      this.socket = createConnection(socketPath);
      this.socket.on("error", (err) => this.transportError(err));
      this.socket.on("close", () => this.transportClose(null));
      this.lines = createInterface({ input: this.socket });
    } else {
      this.proc = spawn(BIN, [], { stdio: ["pipe", "pipe", "inherit"] });
      this.proc.on("error", (err) => this.transportError(err));
      this.proc.on("exit", (code) => this.transportClose(code));
      this.lines = createInterface({ input: this.proc.stdout! });
    }
    this.lines.on("line", (line) => this.onLine(line));
  }

  private onLine(line: string) {
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(line); } catch { return; }
    if (typeof msg.id === "number") {
      const done = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      done?.(msg as NativeReply);
    } else if (typeof msg.event === "string") {
      if (msg.event === "ready" && !this.readySettled) {
        this.readySettled = true;
        this.settleReady(msg);
      }
      this.emit(msg.event, msg);
    }
  }

  private transportError(err: unknown) {
    const error = new Error(`Native connection error: ${message(err)}`);
    if (!this.readySettled) {
      this.readySettled = true;
      this.failReady(error);
    } else this.emit("native_error", error);
    this.failPending(error.message);
  }

  private transportClose(code: number | null) {
    this.closed = true;
    const error = new Error("Native connection closed");
    if (!this.readySettled) {
      this.readySettled = true;
      this.failReady(error);
    }
    this.failPending(error.message);
    if (!this.exitEmitted) {
      this.exitEmitted = true;
      this.emit("exit", code);
    }
  }

  private failPending(error: string) {
    const pending = [...this.pending.entries()];
    this.pending.clear();
    for (const [id, done] of pending) done({ id, ok: false, ms: 0, error });
  }

  private failRequest(id: number, cmd: string, err: unknown) {
    const done = this.pending.get(id);
    if (!done) return;
    this.pending.delete(id);
    done({ id, ok: false, ms: 0, error: `${cmd} failed: ${message(err)}` });
  }

  ask?: (question: string) => Promise<string>;

  call(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 15000): Promise<Reply> {
    return checkedCall((name, params) => this.request(name, params, timeoutMs), cmd, args, this.ask);
  }

  private request(cmd: string, args: Record<string, unknown>, timeoutMs: number): Promise<NativeReply> {
    const id = ++this.seq;
    if (this.closed) return Promise.resolve({ id, ok: false, ms: 0, error: "Native connection closed" });
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ id, ok: false, ms: timeoutMs, error: `${cmd} timed out` });
      }, timeoutMs);
      this.pending.set(id, (r) => { clearTimeout(timer); resolve(r); });
      try {
        const output = this.socket ?? this.proc?.stdin;
        if (!output?.writable) throw new Error("native input is not writable");
        output.write(JSON.stringify({ id, cmd, ...args }) + "\n", (err) => {
          if (err) this.failRequest(id, cmd, err);
        });
      } catch (err) { this.failRequest(id, cmd, err); }
    });
  }

  hud(text: string, state = "") { void this.call("hud", { text, state }); }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.lines?.close();
    this.failPending("Native connection closed");
    if (!this.readySettled) {
      this.readySettled = true;
      this.failReady(new Error("Native connection closed"));
    }
    if (this.socket) this.socket.end();
    else this.proc?.stdin?.end();
  }
}
