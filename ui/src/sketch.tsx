// Drawing straight on the screen, no canvas window: hand-drawn strokes, arrows, rings, notes and speech bubbles.
// Coordinates are screen points (top-left origin). Strokes draw themselves on, one after another.
import { AnimatePresence, motion } from "motion/react"

export type Mark =
  | { type: "path"; d: string; x?: number; y?: number; scale?: number; color?: string; width?: number }
  | { type: "arrow"; from: [number, number]; to: [number, number]; color?: string; bend?: number; label?: string }
  | { type: "ring"; x: number; y: number; w: number; h: number; color?: string }
  | { type: "note"; x: number; y: number; w?: number; title?: string; text: string; color?: string }
  | { type: "bubble"; x: number; y: number; text: string; tail?: [number, number]; w?: number }
  | { type: "text"; x: number; y: number; text: string; size?: number; color?: string }

export type Drawing = { id: number; marks: Mark[] }

const INK = "#f5f3ff"
const glow = (c: string) => `drop-shadow(0 0 6px ${c}99) drop-shadow(0 0 14px #a855f766)`

function Stroke({ d, color = INK, width = 3.5, i, transform }: { d: string; color?: string; width?: number; i: number; transform?: string }) {
  return (
    <motion.path d={d} transform={transform} fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round"
      style={{ filter: glow(color) }} vectorEffect="non-scaling-stroke"
      initial={{ pathLength: 0, opacity: 0 }} animate={{ pathLength: 1, opacity: 1 }}
      transition={{ pathLength: { duration: 0.7, ease: [0.65, 0, 0.35, 1], delay: i * 0.22 }, opacity: { duration: 0.1, delay: i * 0.22 } }} />
  )
}

// A slightly uneven ellipse, like one drawn by hand, overshooting where it closes.
function ringPath(x: number, y: number, w: number, h: number) {
  const cx = x + w / 2, cy = y + h / 2, rx = w / 2 + 10, ry = h / 2 + 8
  const pts: string[] = []
  for (let k = 0; k <= 30; k++) {
    const t = -0.4 + (k / 30) * (Math.PI * 2 + 0.5)
    const wob = 1 + Math.sin(k * 1.7) * 0.025
    pts.push(`${(cx + Math.cos(t) * rx * wob).toFixed(1)},${(cy + Math.sin(t) * ry * wob).toFixed(1)}`)
  }
  return "M" + pts.join(" L")
}

function arrowPaths(from: [number, number], to: [number, number], bend = 0.18) {
  const [x1, y1] = from, [x2, y2] = to
  const mx = (x1 + x2) / 2, my = (y1 + y2) / 2, dx = x2 - x1, dy = y2 - y1
  const cx = mx - dy * bend, cy = my + dx * bend
  const a = Math.atan2(y2 - cy, x2 - cx), L = 16
  const head = `M${x2 - L * Math.cos(a - 0.45)},${y2 - L * Math.sin(a - 0.45)} L${x2},${y2} L${x2 - L * Math.cos(a + 0.45)},${y2 - L * Math.sin(a + 0.45)}`
  return [`M${x1},${y1} Q${cx},${cy} ${x2},${y2}`, head]
}

export function Sketches({ drawings }: { drawings: Drawing[] }) {
  return (
    <AnimatePresence>
      {drawings.map((dr) => (
        <motion.div key={dr.id} className="pointer-events-none fixed inset-0" exit={{ opacity: 0, filter: "blur(6px)", transition: { duration: 0.5 } }}>
          <svg className="absolute inset-0 h-full w-full overflow-visible">
            {dr.marks.flatMap((m, i) => {
              if (m.type === "path") return [<Stroke key={i} i={i} d={m.d} color={m.color} width={m.width} transform={`translate(${m.x ?? 0} ${m.y ?? 0}) scale(${m.scale ?? 1})`} />]
              if (m.type === "ring") return [<Stroke key={i} i={i} d={ringPath(m.x, m.y, m.w, m.h)} color={m.color ?? "#fde047"} />]
              if (m.type === "arrow") return arrowPaths(m.from, m.to, m.bend).map((d, k) => <Stroke key={`${i}-${k}`} i={i + k * 0.6} d={d} color={m.color ?? "#67e8f9"} />)
              return []
            })}
          </svg>
          {dr.marks.map((m, i) => {
            const enter = { initial: { opacity: 0, scale: 0.92, rotate: -2 }, animate: { opacity: 1, scale: 1, rotate: m.type === "note" ? -1.5 : 0 },
              transition: { type: "spring" as const, stiffness: 300, damping: 22, delay: i * 0.22 } }
            if (m.type === "note") return (
              <motion.div key={i} {...enter} className="hand absolute rounded-2xl px-5 py-4 text-[17px] leading-snug text-violet-50"
                style={{ left: m.x, top: m.y, width: m.w ?? 340, background: "linear-gradient(160deg, rgba(76,29,149,0.82), rgba(15,23,42,0.86))",
                  boxShadow: "0 0 0 1.5px rgba(196,181,253,0.55), 0 0 30px rgba(168,85,247,0.45), 0 0 70px rgba(34,211,238,0.18)" }}>
                {m.title && <div className="mb-1.5 text-[20px] font-bold text-white">{m.title}</div>}
                <div className="whitespace-pre-line">{m.text}</div>
              </motion.div>
            )
            if (m.type === "bubble") return <Bubble key={i} m={m} enter={enter} />
            if (m.type === "text") return (
              <motion.div key={i} {...enter} className="hand absolute whitespace-pre font-bold"
                style={{ left: m.x, top: m.y, fontSize: m.size ?? 30, color: m.color ?? INK, textShadow: "0 0 12px rgba(168,85,247,0.8)" }}>{m.text}</motion.div>
            )
            return null
          })}
        </motion.div>
      ))}
    </AnimatePresence>
  )
}

function Bubble({ m, enter }: { m: Extract<Mark, { type: "bubble" }>; enter: object }) {
  const w = m.w ?? Math.min(360, 60 + m.text.length * 12)
  const tail = m.tail ? [m.tail[0] - m.x, m.tail[1] - m.y] : [-30, 70]
  return (
    <motion.div {...enter} className="absolute" style={{ left: m.x, top: m.y, width: w }}>
      <svg className="absolute left-0 top-0 overflow-visible" width="1" height="1">
        <path d={`M${w * 0.18},56 Q${(w * 0.18 + tail[0]) / 2},${60 + (tail[1] - 60) * 0.4} ${tail[0]},${tail[1]} Q${w * 0.3},62 ${w * 0.34},56`}
          fill="#faf5ff" stroke="#c4b5fd" strokeWidth="2" style={{ filter: glow("#c4b5fd") }} />
      </svg>
      <div className="hand relative rounded-[28px] bg-[#faf5ff] px-6 py-3.5 text-center text-[24px] font-bold text-violet-950"
        style={{ boxShadow: "0 0 0 2px #c4b5fd, 0 0 26px rgba(168,85,247,0.55)" }}>{m.text}</div>
    </motion.div>
  )
}
