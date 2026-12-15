// Records the Blink demo: a clean screen, spoken commands (macOS voice, mixed into the video), Blink in its own
// terminal, Chrome and Opera GX side by side. Everything hidden for the recording is put back at the end.
//   node bench/demo-video.ts [script.txt]   (one spoken line per line; "?" after a line = Blink will ask something)
import { execSync, execFileSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, createWriteStream } from "node:fs";

const OUT = "/tmp/blink-demo";
const VOICE = process.env.DEMO_VOICE ?? "Aman (English (India))";
const LOG = "logs/demo-video.jsonl";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const osa = (src: string, js = false) => execFileSync("osascript", [...(js ? ["-l", "JavaScript"] : []), "-e", src]).toString().trim();
const lines = readFileSync(process.argv[2] ?? "bench/demo-video.txt", "utf8").split("\n").map((l) => l.trim()).filter(Boolean);

rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
rmSync(LOG, { force: true });

// 1. the voice lines
const voices = lines.map((raw, i) => {
  const text = raw.replace(/\s*\?$/, ""), asks = raw.endsWith("?");
  const file = `${OUT}/line-${i}.aiff`;
  execSync(`say -v ${JSON.stringify(VOICE)} -r 185 -o ${file} ${JSON.stringify(text)}`);
  const ms = Math.round(Number(execSync(`ffprobe -v error -show_entries format=duration -of csv=p=0 ${file}`).toString()) * 1000);
  return { text, asks, file, ms, at: 0 };
});

// 2. a clean screen: hide every app but Terminal, minimise every Terminal window but Blink's (ttys003)
const hidden = osa(`tell application "System Events" to get name of every process whose visible is true and name is not "Terminal"`).split(", ").filter(Boolean);
writeFileSync("/tmp/blink-demo-hidden.json", JSON.stringify(hidden)); // to undo by hand if this run dies
osa(`tell application "System Events" to set visible of (every process whose visible is true and name is not "Terminal") to false`);
try { execSync(`pkill -INT -f "node src/main.ts"`); } catch {}
await sleep(1500);
osa(`const T = Application("Terminal");
T.windows().forEach((w) => { const mine = w.tabs().some((t) => t.tty() === "/dev/ttys003"); if (mine) { w.bounds = { x: 0, y: 818, width: 1920, height: 262 }; w.index = 1 } else w.miniaturized = true; });
T.activate(); "ok"`, true);

// 3. Blink in its terminal, reading commands from a pipe
execSync(`mkfifo ${OUT}/cmd`);
osa(`const T = Application("Terminal"); T.windows().forEach((w) => w.tabs().forEach((t) => { if (t.tty() === "/dev/ttys003")
  T.doScript("clear; cd ~/blink && BLINK_TILE_BOTTOM=268 BLINK_TILE_SOLO=1 BLINK_INPUT=${OUT}/cmd BLINK_LOG=${LOG} node src/main.ts --text 2>&1 | tee ${OUT}/blink.out", { in: t }); })); "ok"`, true);
const cmd = createWriteStream(`${OUT}/cmd`);
for (let i = 0; i < 120 && !(existsSync(`${OUT}/blink.out`) && readFileSync(`${OUT}/blink.out`, "utf8").includes("Blink ready")); i++) await sleep(500);
await sleep(1500);

// 4. record the screen
const rec = spawn("ffmpeg", ["-loglevel", "error", "-y", "-f", "avfoundation", "-capture_cursor", "1", "-capture_mouse_clicks", "1", "-framerate", "30",
  "-i", "Capture screen 0:none", "-vf", "scale=1600:-2", "-c:v", "h264_videotoolbox", "-b:v", "4500k", `${OUT}/screen.mp4`], { stdio: ["pipe", "inherit", "inherit"] });
await sleep(1200);
const t0 = Date.now();
await sleep(2500);

const audits = () => existsSync(LOG) ? readFileSync(LOG, "utf8").split("\n").filter(Boolean).length : 0;
const questions = () => (readFileSync(`${OUT}/blink.out`, "utf8").match(/^\? /gm) ?? []).length;
let skipNext = false;
for (const v of voices) {
  if (skipNext) { skipNext = false; console.log(`skipped "${v.text}" (nothing was asked)`); continue; }
  const a0 = audits(), q0 = questions();
  v.at = Date.now() - t0;
  spawn("afplay", [v.file]);
  cmd.write(`voice:${v.ms}:${v.text}\n`);
  console.log(`${(v.at / 1000).toFixed(1)}s  "${v.text}"`);
  const deadline = Date.now() + 6 * 60_000;
  while (Date.now() < deadline) {
    await sleep(500);
    if (v.asks && audits() > a0) { skipNext = true; break; } // it finished without asking: drop the answer line
    if (v.asks ? questions() > q0 : audits() > a0) break;
  }
  await sleep(v.asks ? 1500 : /desktop/i.test(v.text) ? 22000 : 3500); // let the answer, or the drawing, be seen
}
await sleep(1500);

// 5. stop, mix the voice in, put everything back
rec.stdin.write("q"); await new Promise((r) => rec.on("exit", r));
const inputs = voices.flatMap((v) => ["-i", v.file]);
const delays = voices.map((v, i) => `[${i + 1}:a]adelay=${v.at}|${v.at}[a${i}]`).join(";");
execSync(`ffmpeg -loglevel error -y -i ${OUT}/screen.mp4 ${inputs.join(" ")} -filter_complex "${delays};${voices.map((_, i) => `[a${i}]`).join("")}amix=inputs=${voices.length}:normalize=0[a]" -map 0:v -map "[a]" -c:v copy -c:a aac -b:a 128k ${OUT}/blink-demo.mp4`);
cmd.end();
try { execSync(`pkill -INT -f "BLINK_INPUT=${OUT}" ; pkill -INT -f "node src/main.ts --text"`); } catch {}
osa(`tell application "System Events"\nrepeat with n in {${hidden.map((h) => JSON.stringify(h)).join(", ")}}\ntry\nset visible of process (n as string) to true\nend try\nend repeat\nend tell`);
osa(`const T = Application("Terminal"); T.windows().forEach((w) => { w.miniaturized = false }); "ok"`, true);
for (const proc of ["Google Chrome", "Opera"]) { // the browsers' other windows were minimised for the recording
  try { osa(`tell application "System Events" to tell process "${proc}" to set value of attribute "AXMinimized" of every window to false`); } catch {}
}
writeFileSync(`${OUT}/timeline.json`, JSON.stringify(voices.map(({ text, at, ms }) => ({ text, at, ms })), null, 1));
console.log(`done -> ${OUT}/blink-demo.mp4`);
process.exit(0);
