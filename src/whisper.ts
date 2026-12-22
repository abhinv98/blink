// "Any language" speech: whisper.cpp's server, kept running with a multilingual model loaded, detects the language of
// each push-to-talk recording and transcribes it on the Mac. Nothing leaves the machine.
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { existsSync, readFileSync } from "node:fs";
import { writablePath } from "./paths.ts";

export const WHISPER_MODEL = writablePath("models", "ggml-small-q5_1.bin");
export const WHISPER_MODEL_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin";
const DYNAMIC_PORT = Number(process.env.BLINK_WHISPER_PORT ?? 8178) === 0;
let port = Number(process.env.BLINK_WHISPER_PORT ?? 8178);
let server: ChildProcess | null = null;
const killOnExit = () => { server?.kill(); };

export function whisperBinary(): string | null {
  if (process.env.BLINK_WHISPER_BINARY) return process.env.BLINK_WHISPER_BINARY;
  try { return execFileSync("/usr/bin/which", ["whisper-server"]).toString().trim() || null; } catch { return null; }
}

async function availablePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const address = probe.address();
  const selected = address && typeof address === "object" ? address.port : 0;
  await new Promise<void>((resolve, reject) => probe.close((err) => err ? reject(err) : resolve()));
  if (!selected) throw new Error("no loopback port available");
  return selected;
}

// Starts the server and waits until it answers (loading the model takes a few seconds once).
export async function startWhisper(): Promise<string | null> {
  const bin = whisperBinary();
  if (!bin) return "whisper-server isn't installed (brew install whisper-cpp)";
  if (!existsSync(WHISPER_MODEL)) return `the speech model is missing (${WHISPER_MODEL}); run npm run setup`;
  stopWhisper();
  if (DYNAMIC_PORT) {
    try { port = await availablePort(); }
    catch { return "couldn't find a free loopback port for whisper-server"; }
  }
  server = spawn(bin, ["-m", WHISPER_MODEL, "-l", "auto", "--port", String(port), "-t", "4", "-nt"], { stdio: "ignore" });
  server.on("error", () => {}); // the readiness check below reports startup failure
  process.once("exit", killOnExit);
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return null; } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  stopWhisper();
  return "whisper-server didn't start";
}

export function stopWhisper() {
  process.off("exit", killOnExit);
  server?.kill();
  server = null;
}

// One recording in, the words and their language out. Whisper's markers for silence ("[BLANK_AUDIO]") are dropped.
export async function transcribe(wav: string): Promise<{ text: string; language?: string }> {
  const form = new FormData();
  form.append("file", new Blob([readFileSync(wav)], { type: "audio/wav" }), "speech.wav");
  form.append("response_format", "verbose_json");
  form.append("temperature", "0");
  const r = await fetch(`http://127.0.0.1:${port}/inference`, { method: "POST", body: form });
  const j = (await r.json()) as { text?: string; language?: string };
  const text = (j.text ?? "").replace(/\[[A-Z_ ]+\]|\([^)]*\)/g, "").replace(/\s+/g, " ").trim();
  return { text, language: j.language };
}
