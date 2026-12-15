// Does the animated overlay slow Blink's actions down? Times the same native actions with the halo animating
// (island thinking, highlight boxes, a sketch) and with the overlay idle, and samples the overlay's CPU.
import { execSync } from "node:child_process";
import { Native } from "../src/native.ts";

const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const webCpu = () => execSync("ps -axo %cpu,comm | grep -i 'WebKit.WebContent' | grep -v grep || true").toString()
  .split("\n").filter(Boolean).reduce((s, l) => s + parseFloat(l), 0);

async function run(animate: boolean) {
  const native = new Native();
  await native.ready;
  await new Promise((r) => setTimeout(r, 1500)); // page load
  if (animate) {
    native.hud("benchmark: keep the halo spinning", "command");
    await native.call("highlight", { items: [{ x: 200, y: 300, w: 300, h: 40, label: "box" }] });
    await native.call("draw", { items: [{ type: "ring", x: 600, y: 300, w: 200, h: 80 }, { type: "note", x: 900, y: 300, text: "busy" }], ttl: 60000 });
  }
  await new Promise((r) => setTimeout(r, 800));
  const times: Record<string, number[]> = { find_text: [], apps: [], frontmost: [] };
  const cpu: number[] = [];
  for (let i = 0; i < 20; i++) {
    for (const cmd of Object.keys(times)) {
      const t = performance.now();
      await native.call(cmd, cmd === "find_text" ? { app: "Google Chrome", query: "the", highlight: false, max: 5 } : {});
      times[cmd].push(performance.now() - t);
    }
    if (i % 4 === 0) cpu.push(webCpu());
    if (animate && i % 5 === 0) native.hud(`still thinking ${i}`, "agent");
  }
  native.close(); await new Promise((r) => setTimeout(r, 500));
  return { ...Object.fromEntries(Object.entries(times).map(([k, v]) => [k, Math.round(median(v) * 10) / 10])), webContentCpu: Math.round(median(cpu)) };
}

const idle = await run(false);
const busy = await run(true);
console.log("median ms per action, and WebContent CPU %");
console.table({ "overlay idle": idle, "halo animating": busy });
process.exit(0);
