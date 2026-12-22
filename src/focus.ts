// Keystrokes go to whichever app is in front. While you talk to Blink, that is often the terminal running Blink,
// so "close tab" would close the terminal. Every keyboard action goes through ensure(): if a terminal is in front,
// the app you were last using comes back first; with no such app, the action is refused instead of hitting the terminal.
import type { Native } from "./native.ts";

export const TERMINALS = /^(terminal|iterm2?|warp|ghostty|alacritty|kitty|hyper|code|wezterm|blink)$/i;

export class Focus {
  native: Native;
  lastApp?: string;

  constructor(native: Native) {
    this.native = native;
    void this.track();
    setInterval(() => void this.track(), 500).unref();
  }

  async frontmost(): Promise<string> { return String((await this.native.call("frontmost")).name ?? ""); }

  async track() { const f = await this.frontmost(); if (f && !TERMINALS.test(f)) this.lastApp = f; }

  // The app a command means when it doesn't name one.
  current(front: string): string | undefined { return front && !TERMINALS.test(front) ? front : this.lastApp; }

  async ensure(): Promise<{ ok: boolean; switchedTo?: string; error?: string }> {
    const front = await this.frontmost();
    if (!TERMINALS.test(front)) return { ok: true };
    if (!this.lastApp) return { ok: false, error: `${front} (running Blink) is in front and there is no other app to send keys to` };
    const target = this.lastApp;
    await this.native.call("open_app", { name: target });
    for (let i = 0; i < 20; i++) { // wait until it is really in front, up to ~400 ms
      if ((await this.frontmost()) === target) return { ok: true, switchedTo: target };
      await new Promise((r) => setTimeout(r, 20));
    }
    return { ok: false, error: `could not bring ${target} to the front` };
  }
}
