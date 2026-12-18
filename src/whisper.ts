// "Any language" speech: whisper.cpp's server, kept running with a multilingual model loaded, detects the language of
// each push-to-talk recording and transcribes it on the Mac. Nothing leaves the machine.
import { envWithout } from "./providers/keys.ts";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { BLINK_HOME } from "./config.ts";

export const WHISPER_MODEL = path.join(BLINK_HOME, "models", "ggml-small-q5_1.bin");
export const WHISPER_MODEL_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin";
const PORT = Number(process.env.BLINK_WHISPER_PORT ?? 8178);
let server: ChildProcess | null = null;

export function whisperBinary(): string | null {
  try { return execFileSync("/usr/bin/which", ["whisper-server"]).toString().trim() || null; } catch { return null; }
}

// Starts the server and waits until it answers (loading the model takes a few seconds once).
export async function startWhisper(o: { port?: number; language?: string } = {}): Promise<string | null> {
  const port = o.port ?? PORT;
  const bin = whisperBinary();
  if (!bin) return "whisper-server isn't installed (brew install whisper-cpp)";
  if (!existsSync(WHISPER_MODEL)) return `the speech model is missing (${WHISPER_MODEL}); run npm run setup`;
  server = spawn(bin, ["-m", WHISPER_MODEL, "-l", o.language ?? "auto", "--port", String(port), "-t", "4", "-nt"], { stdio: "ignore", env: envWithout() });
  process.on("exit", () => server?.kill());
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return null; } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  return "whisper-server didn't start";
}

// One recording in, the words and their language out. Whisper's markers for silence ("[BLANK_AUDIO]") are dropped.
// prompt: words to expect (names), which whisper favours when it isn't sure.
export async function transcribe(wav: string, o: { port?: number; prompt?: string } = {}): Promise<{ text: string; language?: string }> {
  const form = new FormData();
  form.append("file", new Blob([readFileSync(wav)], { type: "audio/wav" }), "speech.wav");
  form.append("response_format", "verbose_json");
  form.append("temperature", "0");
  if (o.prompt) form.append("prompt", o.prompt);
  const r = await fetch(`http://127.0.0.1:${o.port ?? PORT}/inference`, { method: "POST", body: form });
  const j = (await r.json()) as { text?: string; language?: string };
  const text = (j.text ?? "").replace(/\[[A-Z_ ]+\]|\([^)]*\)/g, "").replace(/\s+/g, " ").trim();
  return { text, language: j.language };
}
