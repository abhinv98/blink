// Turns text into pen strokes that look and move like a person writing: a single-stroke font (Hershey Roman
// Simplex), a little slant, wobble and size variation per letter, speed that eases in and out of every stroke,
// and short pauses between pen lifts. Output points are [x, y, msBeforeThisPoint] in screen points.

type Glyph = { left: number; right: number; strokes: [number, number][][] };
export type Font = Glyph[];

// Parses Hershey .jhf font data (one glyph per line, ASCII 32 upwards).
export function parseFont(text: string): Font {
  return text.split("\n").filter((l) => l.trim()).map((line) => {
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
}

// A seeded random so the same text in the same box writes the same way (and tests are stable).
function rng(seed: number) { return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296); }

// Like a hand, not a plotter (the checks humans pass and machines don't):
// - the two-thirds power law: speed falls in tight curves, v = K * curvature^(-1/3)
// - speed drifts and varies a lot from stroke to stroke, and eases in and out of each stroke
// - positions are sampled the way a mouse reports them, every ~8 ms, so speed shows up as distance per event
// 1/3 is the two-thirds power law (Lacquaniti et al. 1983); 150 px/s is an easy handwriting pace.
const LAW = 1 / 3, SPEED = 150;
function humanStroke(verts: [number, number][], rand: () => number): [number, number, number][] {
  // smooth the glyph's corners into a continuous curve (Catmull-Rom through the vertices)
  const pts: [number, number][] = [];
  const v = verts.length > 1 ? verts : [verts[0], verts[0]];
  for (let i = 0; i < v.length - 1; i++) {
    const p0 = v[Math.max(0, i - 1)], p1 = v[i], p2 = v[i + 1], p3 = v[Math.min(v.length - 1, i + 2)];
    const steps = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 1.5));
    for (let j = 0; j < steps; j++) {
      const t = j / steps, t2 = t * t, t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      pts.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  pts.push(v.at(-1)!);
  // speed at each point from the local curvature (Menger curvature of three neighbours, a few points apart)
  const n = pts.length;
  const phase = rand() * 6.28, wobbleRate = 0.5 + rand() * 0.8;
  const speed = pts.map((_, i) => {
    const a = pts[Math.max(0, i - 3)], b = pts[i], c = pts[Math.min(n - 1, i + 3)];
    const ab = Math.hypot(b[0] - a[0], b[1] - a[1]), bc = Math.hypot(c[0] - b[0], c[1] - b[1]), ca = Math.hypot(a[0] - c[0], a[1] - c[1]);
    const area = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
    const curvature = ab && bc && ca ? (4 * area) / (ab * bc * ca) : 0;
    const law = Math.pow(Math.max(curvature, 0.004), -LAW); // speed rises with the curve radius
    const t = i / Math.max(1, n - 1);
    const ease = 0.35 + 0.65 * Math.sin(Math.PI * Math.min(1, Math.max(0, t * 1.15 - 0.075))); // start and end slowly
    const drift = 1 + 0.2 * Math.sin(phase + i * 0.045 * wobbleRate); // the hand speeds up and slows down
    return law * ease * drift; // relative speed; the stroke's length sets the pace below
  });
  // time along the stroke, then resample at the mouse's event rate
  const times = [0];
  for (let i = 1; i < n; i++) times.push(times[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]) / ((speed[i] + speed[i - 1]) / 2) * 1000);
  // pace: about SPEED px/s on average, different for every stroke
  let length = 0;
  for (let i = 1; i < n; i++) length += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  const stretch = (length / (SPEED * (0.7 + rand() * 0.6))) * 1000 / Math.max(1, times[n - 1]);
  for (let i = 0; i < n; i++) times[i] *= stretch;
  const out: [number, number, number][] = [[pts[0][0], pts[0][1], Math.round(60 + rand() * 170)]]; // pause before the pen goes down
  let j = 0;
  for (let t = 8; t < times[n - 1]; t += 8) {
    while (j < n - 2 && times[j + 1] < t) j++;
    const f = (t - times[j]) / Math.max(1e-6, times[j + 1] - times[j]);
    const x = pts[j][0] + (pts[j + 1][0] - pts[j][0]) * f, y = pts[j][1] + (pts[j + 1][1] - pts[j][1]) * f;
    out.push([x + (rand() - 0.5) * 0.9, y + (rand() - 0.5) * 0.9, 8]); // a little tremor
  }
  out.push([pts[n - 1][0], pts[n - 1][1], 8]);
  return out;
}

export function handwrite(glyphs: Font, text: string, box: { x: number; y: number; w: number; h: number }, seed = 7): [number, number, number][][] {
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
      const verts = stroke.map(([gx, gy]) => [penX + (gx - g.left) * k - gy * k * slant, baseY + gy * k + drift] as [number, number]);
      out.push(humanStroke(verts, rand));
    }
    penX += (g.right - g.left) * k;
  });
  return out;
}

// Text wrapped into lines of handwriting: size is the letter height in points. Returns strokes like handwrite.
export function writeLines(glyphs: Font, text: string, at: { x: number; y: number; w: number; size: number }, seed = 7): [number, number, number][][] {
  const s = at.size / 21; // Hershey capitals are about 21 units tall
  const width = (t: string) => [...t].reduce((a, c) => { const g = glyphs[c.charCodeAt(0) - 32] ?? glyphs[0]; return a + (g.right - g.left); }, 0) * s;
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (line && width(next) > at.w) { lines.push(line); line = word; } else line = next;
    }
    lines.push(line);
  }
  const lineH = at.size * 1.55;
  return lines.flatMap((l, i) => l ? handwrite(glyphs, l, { x: at.x, y: at.y + i * lineH, w: width(l) / 0.92, h: at.size / 0.7 * 32 / 21 }, seed + i) : []);
}
