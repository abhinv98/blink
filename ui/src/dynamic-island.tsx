// Dynamic Island, adapted from cult-ui (https://cult-ui.com, MIT, by Nolly Studio):
// same spring and content transitions, with desktop sizes measured in points instead of phone presets.
import type { ReactNode } from "react"
import { AnimatePresence, motion } from "motion/react"

export const stiffness = 400
export const damping = 30

export type IslandSize = { w: number; h: number; r: number }

export function DynamicIsland({ size, children }: { size: IslandSize; children: ReactNode }) {
  return (
      <motion.div
        className="overflow-hidden bg-black text-white shadow-[0_8px_30px_rgba(0,0,0,0.35)] ring-1 ring-white/10"
        initial={{ width: 0, height: 0, borderRadius: 22, opacity: 0 }}
        animate={{ width: size.w, height: size.h, borderRadius: size.r, opacity: size.w ? 1 : 0,
          transition: { type: "spring", stiffness, damping } }}
      >
        <AnimatePresence mode="popLayout" initial={false}>{children}</AnimatePresence>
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
      transition={{ type: "spring", stiffness, damping }}
      className={className}
    >
      {children}
    </motion.div>
  )
}
