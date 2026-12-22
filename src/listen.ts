// Hands-free listening (BLINK_MODE always or wake): bin/voicelab finds each sentence from the microphone's audio,
// Apple's on-device recogniser writes it down, src/hearing.ts corrects near misses against Blink's commands and asks
// whisper.cpp only when the words aren't a command. A sentence that is already a complete command ends after a short
// pause; one that stops mid-phrase ("can you open the…") gets longer. Push-to-talk keeps blinkd's own listener.
// Recordings are temporary files, deleted as soon as they're transcribed.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import path from "node:path";
import { ROOT } from "./config.ts";
import { choose, completeNow } from "./hearing.ts";
import { APP_MODE } from "./paths.ts";
import { envWithout } from "./providers/keys.ts";
import { startWhisper, transcribe, whisperBinary, WHISPER_MODEL } from "./whisper.ts";

// Blink.app keeps it next to its own executable (Contents/MacOS); the source install builds it into bin/.
export const VOICELAB = APP_MODE ? path.join(ROOT, "..", "MacOS", "voicelab") : path.join(ROOT, "bin", "voicelab");
// Started from a terminal or editor, voicelab restarts itself so its own Info.plist answers macOS's microphone and
// speech checks. Inside Blink.app, VOICELAB_CHILD skips that, so Blink's own permissions cover it.
const LAB_ENV = { ...envWithout(), ...(APP_MODE ? { VOICELAB_CHILD: "1" } : {}) };
export type Hearing = { used: "live" | "second"; corrected?: string; readyMs: number; speechMs: number; endpointMs: number; recognisedMs: number; whisperMs?: number };
export type HeardVoice = { text: string; speechStart: number; lastPartial: number; final: number; hearing: Hearing };

export async function startHandsFree(o: {
  locale: string; hints: string[]; whisper: boolean; file?: string;
  onSpeechStart(): void; onPartial(text: string): void; onHold(word: string): void; onHeard(h: HeardVoice): void; log(msg: string): void;
}): Promise<{ ok: boolean; error?: string; mic?: string; stop(): void }> {
  const dir = mkdtempSync(path.join(tmpdir(), "blink-voice-"));
  const hintsFile = path.join(dir, "hints.txt");
  writeFileSync(hintsFile, o.hints.join("\n"));
  // whisper loads in the background (a few seconds); until it's ready, Apple's words are used alone.
  let whisperReady = false;
  if (o.whisper && whisperBinary() && existsSync(WHISPER_MODEL)) void startWhisper({ language: o.locale.split("-")[0] }).then((err) => { whisperReady = !err; if (err) o.log(`whisper second opinion off: ${err}`); });
  const lab: ChildProcess = spawn(VOICELAB, [...(o.file ? ["--file", o.file] : []), "--out", dir, "--locales", o.locale, "--hints", hintsFile], { stdio: ["pipe", "pipe", "ignore"], env: LAB_ENV });
  const stop = () => { lab.stdin?.end(); lab.kill(); rmSync(dir, { recursive: true, force: true }); };
  process.on("exit", stop);
  let fast = false, heardVoice = false, quiet = 0;
  return new Promise((resolve) => {
    let started = false;
    const done = (r: { ok: boolean; error?: string; mic?: string }) => { if (!started) { started = true; resolve({ ...r, stop }); } };
    lab.on("exit", (code) => { done({ ok: false, error: `the voice listener stopped (${code})` }); if (started) o.log("hands-free listening stopped"); });
    createInterface({ input: lab.stdout! }).on("line", async (line) => {
      let e: Record<string, any>;
      try { e = JSON.parse(line); } catch { return; }
      switch (e.event) {
        case "ready": done({ ok: true, mic: e.mic ?? e.source }); return;
        case "error": if (!started) done({ ok: false, error: e.error }); else o.log(`voice: ${e.error}`); return;
        case "mic_restart": o.log(`microphone restarted (${e.reason})`); return;
        case "speech_start": fast = false; o.onSpeechStart(); return;
        case "partial": {
          o.onPartial(e.text);
          const f = completeNow(e.text);
          if (f !== fast) { fast = f; lab.stdin?.write(f ? "fast\n" : "slow\n"); }
          return;
        }
        case "hold": o.onHold(e.word ?? ""); return;
        case "level":
          if (e.peakDb > -45) heardVoice = true;
          quiet = e.peakDb < -50 ? quiet + 1 : 0;
          if (quiet === 8 && !heardVoice) o.log("the microphone isn't picking up a voice: check System Settings → Sound → Input");
          return;
        case "utterance": {
          const file = String(e.file);
          const live = (e.results?.[o.locale]?.text as string | undefined) ?? "";
          const recognisedMs = Number(e.results?.[o.locale]?.ms ?? 0);
          let whisperMs: number | undefined;
          const t0 = performance.now();
          const pick = await choose(live, whisperReady ? async () => { const r = await transcribe(file); whisperMs = Math.round(performance.now() - t0); return r.text; } : undefined);
          rmSync(file, { force: true });
          if (pick.intent === "nothing" || !pick.text) return; // a sound with no words
          const now = Date.now();
          const readyMs = Number(e.endpointMs) + recognisedMs + (whisperMs ?? 0);
          const lastPartial = now - readyMs;
          o.onHeard({ text: pick.text, speechStart: lastPartial - Number(e.speechMs), lastPartial, final: now,
            hearing: { used: pick.used, corrected: pick.corrected, readyMs, speechMs: Number(e.speechMs), endpointMs: Number(e.endpointMs), recognisedMs, whisperMs } });
          return;
        }
        case "done": stop(); return;
      }
    });
  });
}
