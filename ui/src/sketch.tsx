// Drawing straight on the screen, no canvas window: ink sketches, arrows, rings, stickers, speech bubbles and
// paper notes whose text is written by hand, stroke by stroke. Coordinates are screen points (top-left origin).
import { useMemo } from "react"
import { AnimatePresence, motion } from "motion/react"
import fontData from "../../src/rowmans.jhf?raw"
import { parseFont, writeLines } from "../../src/handwriting-core"

const FONT = parseFont(fontData)
const INK = "#1d1b26", PEN = "#1f2f6b", PAPER = "#fff6cf", MARKER = "#e5383b"

export type Mark =
  | { type: "path"; d: string; x?: number; y?: number; scale?: number; color?: string; width?: number; fill?: string }
  | { type: "arrow"; from: [number, number]; to: [number, number]; color?: string; bend?: number }
  | { type: "ring"; x: number; y: number; w: number; h: number; color?: string }
  | { type: "note"; x: number; y: number; w?: number; title?: string; text: string }
  | { type: "bubble"; x: number; y: number; text: string; tail?: [number, number] }
  | { type: "write" | "text"; x: number; y: number; text: string; size?: number; w?: number; color?: string }
  | { type: "sticker"; name: string; x: number; y: number; size?: number; say?: string }

export type Drawing = { id: number; marks: Mark[] }

// Every mark gets a start time and a duration, so a drawing unfolds in order like someone sketching it.
type Timed = { at: number; dur: number }

// One ink line: a white edge under a dark stroke, revealed along its length.
function Ink({ d, at, dur, color = INK, width = 3.2, fill, transform, edge = true, ease = "easeInOut" }:
  { d: string; at: number; dur: number; color?: string; width?: number; fill?: string; transform?: string; edge?: boolean; ease?: "easeInOut" | "linear" }) {
  const t = { pathLength: { duration: dur, ease, delay: at }, opacity: { duration: 0.05, delay: at } }
  return (
    <g transform={transform}>
      {fill && <motion.path d={d} fill={fill} stroke="none" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.3, delay: at + dur * 0.8 }} />}
      {edge && <motion.path d={d} fill="none" stroke="#ffffff" strokeOpacity={0.92} strokeWidth={width + 4.5} strokeLinecap="round" strokeLinejoin="round"
        vectorEffect="non-scaling-stroke" initial={{ pathLength: 0, opacity: 0 }} animate={{ pathLength: 1, opacity: 1 }} transition={t} />}
      <motion.path d={d} fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round"
        vectorEffect="non-scaling-stroke" initial={{ pathLength: 0, opacity: 0 }} animate={{ pathLength: 1, opacity: 1 }} transition={t} />
    </g>
  )
}

const wob = (i: number, a = 1) => Math.sin(i * 2.3 + 0.7) * a
// A box drawn by hand: corners slightly off, sides slightly bowed, the pen overshooting where it starts.
function sketchRect(x: number, y: number, w: number, h: number, r = 14) {
  return `M${x + r + wob(1)},${y + wob(2)} Q${x + w / 2},${y - 2.5} ${x + w - r},${y + wob(3)} Q${x + w + wob(4)},${y + wob(5)} ${x + w + wob(6)},${y + r}
    Q${x + w + 2.5},${y + h / 2} ${x + w + wob(7)},${y + h - r} Q${x + w},${y + h + wob(8)} ${x + w - r},${y + h + wob(9)}
    Q${x + w / 2},${y + h + 2.5} ${x + r},${y + h + wob(10)} Q${x + wob(11)},${y + h} ${x + wob(12)},${y + h - r}
    Q${x - 2.5},${y + h / 2} ${x + wob(13)},${y + r} Q${x},${y + wob(14)} ${x + r + 8},${y - 1.5}`
}
function ringPath(x: number, y: number, w: number, h: number) {
  const cx = x + w / 2, cy = y + h / 2, rx = w / 2 + 10, ry = h / 2 + 8
  const pts: string[] = []
  for (let k = 0; k <= 30; k++) {
    const t = -0.4 + (k / 30) * (Math.PI * 2 + 0.5)
    const s = 1 + Math.sin(k * 1.7) * 0.025
    pts.push(`${(cx + Math.cos(t) * rx * s).toFixed(1)},${(cy + Math.sin(t) * ry * s).toFixed(1)}`)
  }
  return "M" + pts.join(" L")
}
function arrowPaths(from: [number, number], to: [number, number], bend = 0.18) {
  const [x1, y1] = from, [x2, y2] = to, dx = x2 - x1, dy = y2 - y1
  const cx = (x1 + x2) / 2 - dy * bend, cy = (y1 + y2) / 2 + dx * bend
  const a = Math.atan2(y2 - cy, x2 - cx), L = 15
  return [`M${x1},${y1} Q${cx},${cy} ${x2},${y2}`,
    `M${x2 - L * Math.cos(a - 0.5)},${y2 - L * Math.sin(a - 0.5)} L${x2},${y2} L${x2 - L * Math.cos(a + 0.45)},${y2 - L * Math.sin(a + 0.45)}`]
}

// Handwritten text: the real pen strokes, drawn at a (sped-up) human pace. Returns the elements and when it ends.
// maxDur caps how long the writing takes, however much there is: long notes write faster, short ones at a human pace.
function writing(text: string, x: number, y: number, w: number, size: number, start: number, color: string, seed: number, speed = 2.4, maxDur = 4) {
  // The pen font only has Latin letters: other scripts (Hindi, Arabic, Chinese…) are written in the system font,
  // revealed left to right at the same pace, so every language still appears as if written.
  if (/[^\x20-\x7e\n]/.test(text)) {
    const perLine = Math.max(4, Math.floor(w / (size * 0.62)))
    const lines = text.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / perLine)), 0)
    const dur = Math.min(6, 0.25 + text.length * 0.06 / (speed / 2.4))
    const el = (
      <foreignObject key={`t${seed}`} x={x} y={y} width={w} height={lines * size * 1.6 + size}>
        <motion.div className="hand" style={{ fontSize: size * 1.05, lineHeight: 1.45, color, whiteSpace: "pre-line", fontFamily: `"Noteworthy", "Kohinoor Devanagari", system-ui, sans-serif` }}
          initial={{ clipPath: "inset(0 100% 0 0)" }} animate={{ clipPath: "inset(0 0% 0 0)" }} transition={{ duration: dur, delay: start, ease: "linear" }}>
          {text}
        </motion.div>
      </foreignObject>
    )
    return { els: [el], end: start + dur, bottom: y + lines * size * 1.55, right: x + Math.min(w, Math.max(...text.split("\n").map((l) => l.length)) * size * 0.5) }
  }
  const strokes = writeLines(FONT, text, { x, y, w, size }, seed)
  const bottom = strokes.reduce((b, st) => Math.max(b, ...st.map((p) => p[1])), y)
  const right = strokes.reduce((r, st) => Math.max(r, ...st.map((p) => p[0])), x)
  const raw = strokes.reduce((a, st) => a + st.reduce((b, p) => b + p[2], 0), 0) / 1000
  speed = Math.max(speed, raw / maxDur)
  let t = start
  const els = strokes.map((st, i) => {
    t += (st[0][2] / 1000) / speed // the pause before the pen goes down
    const dur = Math.max(0.04, (st.slice(1).reduce((a, p) => a + p[2], 0) / 1000) / speed)
    const d = "M" + st.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" L")
    const el = <Ink key={i} d={d} at={t} dur={dur} color={color} width={Math.max(1.6, size / 9)} edge={false} ease="linear" />
    t += dur
    return el
  })
  return { els, end: t, bottom, right }
}

// Sketches drawn properly once, in a 200x200 box, in the order a person would draw them.
const STICKERS: Record<string, { d: string; fill?: string; width?: number; color?: string }[]> = {
  pout: [
    { d: "M100,22 C146,20 180,54 181,98 C182,146 148,181 101,182 C54,183 19,149 19,101 C19,56 52,24 100,22", fill: "#ffe7a3" },
    { d: "M50,74 C58,72 74,78 84,86", width: 3.6 },
    { d: "M150,74 C142,72 126,78 116,86", width: 3.6 },
    { d: "M64,99 C64,92 76,92 76,99 C76,107 64,107 64,99", fill: INK },
    { d: "M124,99 C124,92 136,92 136,99 C136,107 124,107 124,99", fill: INK },
    { d: "M44,126 C44,118 62,118 62,126 C62,133 44,133 44,126", fill: "#ff9b9b", color: "#e07a7a", width: 2 },
    { d: "M138,126 C138,118 156,118 156,126 C156,133 138,133 138,126", fill: "#ff9b9b", color: "#e07a7a", width: 2 },
    { d: "M82,150 C86,138 96,138 100,144 C104,138 114,138 118,150 C110,160 90,160 82,150", fill: "#f47c7c" },
    { d: "M152,108 C158,118 160,126 154,130 C148,126 148,118 152,108", fill: "#9fd8ff", color: "#3b82c4", width: 2 },
  ],
  happy: [
    { d: "M100,22 C146,20 180,54 181,98 C182,146 148,181 101,182 C54,183 19,149 19,101 C19,56 52,24 100,22", fill: "#ffe7a3" },
    { d: "M58,92 C64,82 76,82 82,92", width: 3.6 },
    { d: "M118,92 C124,82 136,82 142,92", width: 3.6 },
    { d: "M58,122 C70,158 130,158 142,122 C120,130 80,130 58,122", fill: "#ffffff" },
  ],
  shrug: [
    { d: "M100,22 C146,20 180,54 181,98 C182,146 148,181 101,182 C54,183 19,149 19,101 C19,56 52,24 100,22", fill: "#ffe7a3" },
    { d: "M56,80 C64,74 76,74 84,80", width: 3.4 },
    { d: "M116,72 C124,68 136,70 144,76", width: 3.4 },
    { d: "M66,98 L78,98 M122,98 L134,98", width: 4 },
    { d: "M76,140 C92,134 112,146 128,136", width: 3.4 },
  ],
}

// A comic speech bubble: one hand-drawn oval whose outline runs out to the tail tip and back, so bubble and
// tail are a single shape (no box, no seam), filled white, the words written inside by hand.
function bubbleOutline(cx: number, cy: number, rx: number, ry: number, tip: [number, number]) {
  const toward = Math.atan2(tip[1] - cy, tip[0] - cx), gap = 0.24 // half the tail's width where it leaves the oval
  const n = 64
  const pts: [number, number][] = []
  for (let k = 0; k <= n; k++) {
    const a = toward + gap + (k / n) * (Math.PI * 2 - 2 * gap)
    const wob = 1 + Math.sin(k * 0.55 + 0.4) * 0.012 // a slow waver, like a hand, not a zigzag
    pts.push([cx + Math.cos(a) * rx * wob, cy + Math.sin(a) * ry * wob])
  }
  // a smooth curve through the points (each point is a control, the midpoints are on the curve)
  const f = (p: number[]) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`
  let d = `M${f(pts[0])}`
  for (let k = 1; k < pts.length - 1; k++) d += ` Q${f(pts[k])} ${f([(pts[k][0] + pts[k + 1][0]) / 2, (pts[k][1] + pts[k + 1][1]) / 2])}`
  d += ` L${f(pts[pts.length - 1])}`
  const bend = (p: number[], q: number[], pull: number) => f([(p[0] + q[0]) / 2 + (q[1] - p[1]) * pull, (p[1] + q[1]) / 2 - (q[0] - p[0]) * pull])
  return `${d} Q${bend(pts[pts.length - 1], tip, 0.12)} ${f(tip)} Q${bend(tip, pts[0], 0.12)} ${f(pts[0])}`
}

function bubble(x: number, y: number, text: string, tail: [number, number] | undefined, at: number, seed: number) {
  const size = 24
  const words = writing(text, x, y, 320, size * 0.95, at + 0.5, INK, seed, 2.6, 1.6)
  const w = Math.max(60, words.right - x), h = Math.max(size, words.bottom - y)
  // an oval that holds a w x h block of writing: about 1.3x its half-sizes, plus a margin
  const cx = x + w / 2, cy = y + h / 2 + 2, rx = (w / 2) * 1.28 + 14, ry = (h / 2) * 1.4 + 14
  const tip: [number, number] = tail ?? [cx - rx * 0.6, cy + ry + 34]
  const d = bubbleOutline(cx, cy, rx, ry, tip)
  return {
    els: [
      <motion.path key="bf" d={d + " Z"} fill="#ffffff" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: at + 0.3, duration: 0.25 }} />,
      <Ink key="bo" d={d + " Z"} at={at} dur={0.55} edge={false} width={2.8} />,
      ...words.els,
    ],
    end: words.end,
  }
}

function render(marks: Mark[], seed: number) {
  const els: React.ReactNode[] = []
  const cards: React.ReactNode[] = []
  let t = 0
  marks.forEach((m, i) => {
    const k = `${i}`
    if (m.type === "path") {
      els.push(<Ink key={k} d={m.d} at={t} dur={0.6} color={m.color} width={m.width} fill={m.fill} transform={`translate(${m.x ?? 0} ${m.y ?? 0}) scale(${m.scale ?? 1})`} />); t += 0.35
    } else if (m.type === "ring") {
      els.push(<Ink key={k} d={ringPath(m.x, m.y, m.w, m.h)} at={t} dur={0.55} color={m.color ?? MARKER} width={3.6} />); t += 0.4
    } else if (m.type === "arrow") {
      const [shaft, head] = arrowPaths(m.from, m.to, m.bend)
      els.push(<Ink key={k} d={shaft} at={t} dur={0.45} color={m.color} />, <Ink key={k + "h"} d={head} at={t + 0.42} dur={0.18} color={m.color} />); t += 0.4
    } else if (m.type === "sticker") {
      const size = m.size ?? 200, s = size / 200
      STICKERS[m.name] ??= STICKERS.pout
      for (const [j, part] of (STICKERS[m.name] ?? STICKERS.pout).entries()) {
        els.push(<Ink key={`${k}-${j}`} d={part.d} at={t} dur={j === 0 ? 0.6 : 0.22} fill={part.fill} color={part.color} width={part.width ?? 3.2}
          transform={`translate(${m.x} ${m.y}) scale(${s})`} />)
        t += j === 0 ? 0.5 : 0.16
      }
      if (m.say) { const b = bubble(m.x + size * 0.92, m.y - size * 0.2, m.say, [m.x + size * 0.84, m.y + size * 0.26], t, seed + i); els.push(...b.els); t = b.end }
    } else if (m.type === "bubble") {
      const b = bubble(m.x, m.y, m.text, m.tail, t, seed + i); els.push(...b.els); t = b.end
    } else if (m.type === "write" || m.type === "text") {
      const size = m.size ?? 22, wr = writing(m.text, m.x, m.y, m.w ?? 600, size, t, m.color ?? INK, seed + i, 2.4, 2.5)
      els.push(...wr.els); t = wr.end
    } else if (m.type === "note") {
      const w = m.w ?? 360, pad = 22, titleSize = 24, size = 17.5
      const title = m.title ? writing(m.title, m.x + pad, m.y + pad + 4, w - pad * 2, titleSize, t + 0.6, PEN, seed + i, 4, 1.2) : null
      const body = writing(m.text, m.x + pad, m.y + pad + (m.title ? titleSize * 2.1 : 4), w - pad * 2, size, (title?.end ?? t + 0.6) + 0.15, PEN, seed + i + 50, 10, 2.8)
      const h = body.bottom - m.y + pad + 6 // the paper is as tall as its writing
      cards.push(
        <motion.div key={k} className="absolute rounded-[6px]" style={{ left: m.x, top: m.y, width: w, height: h, background: PAPER,
          boxShadow: "0 1px 0 rgba(0,0,0,0.05), 0 12px 30px rgba(0,0,0,0.28)", rotate: -0.8 }}
          initial={{ opacity: 0, scale: 0.94, y: 8 }} animate={{ opacity: 1, scale: 1, y: 0 }} transition={{ type: "spring", stiffness: 260, damping: 24, delay: t }}>
          <div className="absolute inset-x-0 top-0 h-3 rounded-t-[6px]" style={{ background: "rgba(0,0,0,0.05)" }} />
        </motion.div>,
      )
      els.push(<Ink key={k + "b"} d={sketchRect(m.x + 6, m.y + 6, w - 12, h - 12, 8)} at={t + 0.2} dur={0.6} width={1.8} color="#8a7a3a" edge={false} />)
      if (title) els.push(...title.els)
      els.push(...body.els)
      t = (title?.end ?? t + 0.6) + 0.5 // what comes next (arrows) draws while the note is still being written
    }
  })
  return { cards, els }
}

function Sketch({ d }: { d: Drawing }) {
  const { cards, els } = useMemo(() => render(d.marks, d.id * 13), [d])
  return (
    <motion.div className="pointer-events-none fixed inset-0" exit={{ opacity: 0, filter: "blur(4px)", transition: { duration: 0.45 } }}>
      {cards}
      <svg className="absolute inset-0 h-full w-full overflow-visible">{els}</svg>
    </motion.div>
  )
}

export function Sketches({ drawings }: { drawings: Drawing[] }) {
  return <AnimatePresence>{drawings.map((d) => <Sketch key={d.id} d={d} />)}</AnimatePresence>
}
