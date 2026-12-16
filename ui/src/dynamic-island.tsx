// Dynamic Island, adapted from cult-ui (https://cult-ui.com, MIT, by Nolly Studio): same spring and content
// transitions, desktop sizes in points, wrapped in cult-ui's halo treatment (travelling rim light, bloom, glow blobs).
import type { CSSProperties, ReactNode } from "react"
import { AnimatePresence, motion } from "motion/react"

export const stiffness = 400
export const damping = 30

export type IslandSize = { w: number; h: number; r: number }
export type Halo = { colors: [string, string, string]; speed: number; strength: number } // strength 0..1

const spring = { type: "spring" as const, stiffness, damping }

export function DynamicIsland({ size, halo, children }: { size: IslandSize; halo: Halo; children: ReactNode }) {
  const box = { width: size.w, height: size.h, borderRadius: size.r }
  const vars = { "--h1": halo.colors[0], "--h2": halo.colors[1], "--h3": halo.colors[2], "--halo-speed": `${halo.speed}s` } as CSSProperties
  const on = size.w > 0
  return (
    <div className="relative" style={vars}>
      {/* the glow: a rounded shadow on a layer behind the island (the island's mask would clip it) */}
      <motion.div className="pointer-events-none absolute left-0 top-0" initial={false}
        style={{ boxShadow: `0 10px 34px rgba(0,0,0,0.42), 0 0 ${14 + 14 * halo.strength}px ${halo.colors[1]}${Math.round(0x40 + 0x50 * halo.strength).toString(16)}, 0 0 ${30 + 20 * halo.strength}px ${halo.colors[2]}33` }}
        animate={{ ...box, opacity: on ? 1 : 0, transition: spring }} />
      <motion.div
        className="relative overflow-hidden text-white"
        // The glow is the island's own shadow (shadows follow rounded corners in WebKit; a separate blurred layer
        // showed square edges). The mask makes WebKit clip the moving blobs to the rounded shape too.
        style={{ background: "linear-gradient(180deg, rgba(22,20,34,0.94), rgba(6,6,12,0.95))", isolation: "isolate",
          WebkitMaskImage: "-webkit-radial-gradient(white, black)" }}
        initial={{ width: 0, height: 0, borderRadius: 22, opacity: 0 }}
        animate={{ ...box, opacity: on ? 1 : 0, transition: spring }}
      >
        <GlowBlobs halo={halo} />
        <div className="halo-ring" style={{ opacity: 0.35 + 0.65 * halo.strength }} />
        <div className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-white/[0.07]" />
        <AnimatePresence mode="popLayout" initial={false}>{children}</AnimatePresence>
      </motion.div>
    </div>
  )
}

// cult-ui GradientRimPillBlobs: three blurred gradient blobs drifting along the bottom edge.
function GlowBlobs({ halo }: { halo: Halo }) {
  const [a, b, c] = halo.colors
  const blobs = [
    { bg: `linear-gradient(90deg, ${a}, ${b}, ${c})`, cls: "-bottom-6 h-16 w-48 blur-2xl", x: ["-20%", "160%", "-20%"], d: halo.speed * 1.7 },
    { bg: `linear-gradient(90deg, ${c}, ${a})`, cls: "-bottom-5 h-12 w-36 blur-xl", x: ["180%", "10%", "180%"], d: halo.speed * 1.4 },
    { bg: `linear-gradient(90deg, ${b}, ${c})`, cls: "-bottom-4 h-10 w-28 blur-lg", x: ["60%", "220%", "60%"], d: halo.speed * 1.1 },
  ]
  return (
    <motion.div className="pointer-events-none absolute inset-x-0 bottom-0 h-full" animate={{ opacity: 0.22 + 0.4 * halo.strength }} transition={{ duration: 0.4 }}>
      {blobs.map((bl, i) => (
        <motion.div key={i} className={`absolute left-0 ${bl.cls}`} style={{ background: bl.bg }}
          animate={{ x: bl.x }} transition={{ duration: bl.d, repeat: Infinity, ease: "easeInOut" }} />
      ))}
    </motion.div>
  )
}

// Content for one state of the island: fades and settles in, blurs out (cult-ui's DynamicContainer).
// Give it a key per state so AnimatePresence swaps it.
export function DynamicContainer({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.9, y: 5 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, filter: "blur(10px)", scale: 0.95, y: 20, transition: { duration: 0.15 } }}
      transition={spring}
      className={`relative ${className ?? ""}`}
    >
      {children}
    </motion.div>
  )
}
