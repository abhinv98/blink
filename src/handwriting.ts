// Turns text into pen strokes that look and move like a person writing: a single-stroke font (Hershey Roman
// Simplex), a little slant, wobble and size variation per letter, speed that eases in and out of every stroke,
// and short pauses between pen lifts. Output points are [x, y, msBeforeThisPoint] in screen points.
import { readFileSync } from "node:fs";

type Glyph = { left: number; right: number; strokes: [number, number][][] };
let font: Glyph[] | null = null;

function loadFont(): Glyph[] {
  if (font) return font;
  const raw = readFileSync(new URL("./rowmans.jhf", import.meta.url), "utf8").split("\n").filter((l) => l.trim());
  font = raw.map((line) => {
    const n = Number(line.slice(5, 8));
    const data = line.slice(8, 8 + n * 2);
    const at = (i: number) => data.charCodeAt(i) - 82; // "R" is zero
    const strokes: [number, number][][] = [[]];
    for (let i = 2; i < data.length; i += 2) {
      if (data[i] === " " && data[i + 1] === "R") { strokes.push([]); continue; }
      strokes.at(-1)!.push([at(i), at(i + 1)]);
    }
    return { left: at(0), right: at(1), strokes: strokes.filter((s) => s.length > 1) };
  });
  return font;
}

// A seeded random so the same text in the same box writes the same way (and tests are stable).
function rng(seed: number) { return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296); }

export function handwrite(text: string, box: { x: number; y: number; w: number; h: number }, seed = 7): [number, number, number][][] {
  const glyphs = loadFont();
  const rand = rng(seed);
  const chars = [...text].map((c) => glyphs[(c.charCodeAt(0) - 32)] ?? glyphs[0]);
  const width = chars.reduce((a, g) => a + (g.right - g.left), 0);
  // Hershey letters are about 32 units tall from cap to descender; fit the line in the box
  const s = Math.min(box.w * 0.92 / width, box.h * 0.7 / 32);
  let penX = box.x + (box.w - width * s) / 2;
  const baseY = box.y + box.h / 2;
  const slant = 0.12 + rand() * 0.06;
  const out: [number, number, number][][] = [];
  chars.forEach((g, ci) => {
    const k = s * (0.94 + rand() * 0.12); // letters aren't all the same size
    const drift = Math.sin(ci * 0.7) * s * 1.2; // nor on a perfect baseline
    for (const stroke of g.strokes) {
      // densify so the speed profile has points to work with
      const pts: [number, number][] = [];
      stroke.forEach(([gx, gy], i) => {
        const x = penX + (gx - g.left) * k - gy * k * slant, y = baseY + gy * k + drift;
        if (i > 0) {
          const [px, py] = pts.at(-1)!, d = Math.hypot(x - px, y - py), n = Math.max(1, Math.round(d / 3));
          for (let j = 1; j < n; j++) pts.push([px + ((x - px) * j) / n, py + ((y - py) * j) / n]);
        }
        pts.push([x, y]);
      });
      const len = pts.length;
      out.push(pts.map(([x, y], i) => {
        const t = i / Math.max(1, len - 1);
        const ms = i === 0 ? 70 + rand() * 90 : 6 + 14 * (1 - Math.sin(Math.PI * t)) + rand() * 4; // slow at the ends, quick in the middle
        return [x + (rand() - 0.5) * 1.1, y + (rand() - 0.5) * 1.1, Math.round(ms)];
      }));
    }
    penX += (g.right - g.left) * k;
  });
  return out;
}

if (import.meta.main) {
  const strokes = handwrite("I'm not a robot", { x: 100, y: 200, w: 600, h: 120 });
  const all = strokes.flat();
  const xs = all.map((p) => p[0]), ys = all.map((p) => p[1]);
  console.assert(strokes.length >= 15, "enough strokes for the letters");
  console.assert(Math.min(...xs) >= 95 && Math.max(...xs) <= 705, "stays inside the box horizontally");
  console.assert(Math.min(...ys) >= 190 && Math.max(...ys) <= 330, "stays inside the box vertically");
  const ms = all.reduce((a, p) => a + p[2], 0);
  console.log(`${strokes.length} strokes, ${all.length} points, ${(ms / 1000).toFixed(1)} s of writing`);
}
