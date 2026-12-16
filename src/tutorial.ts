// The first-run tour, sketched on the screen: where Blink listens (the island), how to talk to it, what to try.
// "pause" freezes it on the current step, "resume" carries on, "stop" (or anything else you say) ends it at once.
import type { Native } from "./native.ts";

type Step = { say: string; ms: number; marks: (w: number, h: number) => Record<string, unknown>[] };

export class Tutorial {
  active = false;
  private paused = false;
  private step = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private left = 0; // ms left on the current step when paused
  private shownAt = 0;
  private steps: Step[];
  private native: Native; private keyName: string; private w: number; private h: number; private onEnd: () => void;
  constructor(native: Native, keyName: string, w: number, h: number, onEnd: () => void) {
    this.native = native; this.keyName = keyName; this.w = w; this.h = h; this.onEnd = onEnd;
    const island = (w: number): [number, number] => [w / 2, 58]; // just under the island at the top of the screen
    const key = keyName;
    this.steps = [
      { say: "Hi, I'm Blink", ms: 8500, marks: (w, h) => [
        { type: "note", x: w / 2 - 220, y: h * 0.28, w: 440, title: "Hi, I'm Blink", text: "I'm your Mac's hands. You talk, I do it.\nSay \"pause\" or \"stop\" at any time." },
        { type: "sticker", name: "happy", x: w / 2 + 250, y: h * 0.28, size: 150 },
      ] },
      { say: "This is me", ms: 9500, marks: (w, h) => [
        { type: "ring", x: w / 2 - 232, y: 4, w: 464, h: 60 }, // the island is 460 wide while it shows words
        { type: "bubble", x: w / 2 + 210, y: 120, text: "Speak into this", tail: [w / 2 + 150, 52] },
        { type: "note", x: w / 2 - 360, y: h * 0.3, w: 380, text: "This bar at the top is me. Your words show up here as you talk, then what I'm doing, then my answer." },
        { type: "arrow", from: [w / 2 - 170, h * 0.3], to: [w / 2 - 60, 66] },
      ] },
      { say: `Hold ${key} and talk`, ms: 9000, marks: (w, h) => [
        { type: "path", x: w / 2 - 150, y: h * 0.42, scale: 1, d: "M12,8 L288,8 Q300,8 300,20 L300,92 Q300,104 288,104 L12,104 Q0,104 0,92 L0,20 Q0,8 12,8", fill: "#ffffff" },
        { type: "write", x: w / 2 - 125, y: h * 0.42 + 42, w: 260, size: 26, text: key },
        { type: "note", x: w / 2 - 230, y: h * 0.42 + 160, w: 460, text: `Hold ${key} while you talk. Let go, and I start straight away.` },
        { type: "arrow", from: [w / 2, h * 0.42 - 10], to: island(w) },
      ] },
      { say: "Things to try", ms: 11000, marks: (w, h) => [
        { type: "note", x: w / 2 - 250, y: h * 0.25, w: 500, title: "Try saying", text: "\"Open Safari and search for flights to Goa\"\n\"Find pricing on this page\"\n\"Open Chrome and Notes side by side\"\n\"Draw my week on a canvas\"\nAny language works." },
        { type: "arrow", from: [w / 2 + 250, h * 0.25 + 20], to: [w / 2 + 120, 62] },
      ] },
      { say: "Your turn", ms: 7000, marks: (w, h) => [
        { type: "sticker", name: "happy", x: w / 2 - 75, y: h * 0.32, size: 150, say: "Your turn!" },
        { type: "arrow", from: [w / 2, h * 0.32 - 10], to: island(w) },
      ] },
    ];
  }

  start() { this.active = true; this.paused = false; this.step = 0; this.show(); }

  private show() {
    const s = this.steps[this.step];
    if (!s) return this.end("done");
    this.native.hud(s.say, "listening");
    void this.native.call("draw", { clear: true, ttl: 600000, items: s.marks(this.w, this.h) });
    this.shownAt = Date.now();
    this.left = s.ms;
    this.timer = setTimeout(() => this.next(), s.ms);
  }

  next() { if (!this.active) return; this.clearTimer(); this.step++; this.paused = false; this.show(); }

  pause() {
    if (!this.active || this.paused) return;
    this.paused = true; this.clearTimer();
    this.left = Math.max(1500, this.left - (Date.now() - this.shownAt));
    this.native.hud("Paused. Say \"resume\" or \"stop\"", "listening");
  }

  resume() {
    if (!this.active || !this.paused) return;
    this.paused = false; this.shownAt = Date.now();
    this.native.hud(this.steps[this.step].say, "listening");
    this.timer = setTimeout(() => this.next(), this.left);
  }

  // Ends at once: the drawings go and the island says so.
  end(why: "done" | "stopped") {
    if (!this.active) return;
    this.active = false; this.clearTimer();
    void this.native.call("draw", { clear: true });
    this.native.hud(why === "done" ? `Ready. Hold ${this.keyName} and talk.` : "Tutorial stopped. Say \"show me the tutorial\" any time.", "done");
    this.onEnd();
  }

  // What you said, while the tour is on: true if it was for the tour.
  handle(text: string): boolean {
    const t = text.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, "").trim();
    if (/^(pause|wait|hold on|one sec(ond)?|ruko|ek minute)$/.test(t)) { this.pause(); return true; }
    if (/^(resume|continue|go on|carry on|play|chalo|aage)$/.test(t)) { this.resume(); return true; }
    if (/^(next|skip( this)?)$/.test(t)) { this.next(); return true; }
    if (/^(stop|cancel|end|close|enough|exit|bas|band karo|stop the tutorial|skip (the )?tutorial)$/.test(t)) { this.end("stopped"); return true; }
    this.end("stopped"); // anything else: they're ready to use it, so the tour gets out of the way
    return false;
  }

  private clearTimer() { if (this.timer) clearTimeout(this.timer); this.timer = null; }
}
