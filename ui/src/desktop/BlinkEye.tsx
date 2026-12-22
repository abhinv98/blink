import { useEffect, useId, useRef } from "react"

const L = { x: 300, y: 205 }
const R = { x: 700, y: 205 }
const LOW = 355
const HIGH = 30

/** Adapted from Blink's own MIT-licensed website eye. Pointer leave has no close timer. */
export function BlinkEye({ className = "", label = "Blink eye. Focus or hover to wake it." }: { className?: string; label?: string }) {
  const svg = useRef<SVGSVGElement>(null)
  const shape = useRef<SVGPathElement>(null)
  const top = useRef<SVGPathElement>(null)
  const lashes = useRef<SVGPathElement>(null)
  const iris = useRef<SVGCircleElement>(null)
  const glint = useRef<SVGCircleElement>(null)
  const clip = useRef<SVGPathElement>(null)
  const id = useId().replace(/:/g, "")

  useEffect(() => {
    const element = svg.current
    if (!element) return
    const reduced = matchMedia("(prefers-reduced-motion: reduce)")
    let open = 0
    let want = 0
    let look = { x: 500, y: 205 }
    let at = { ...look }
    let frame = 0
    let running = false

    const pointOnLid = (t: number, cy: number) => ({
      x: (1 - t) ** 2 * L.x + 2 * (1 - t) * t * 500 + t * t * R.x,
      y: (1 - t) ** 2 * L.y + 2 * (1 - t) * t * cy + t * t * R.y,
    })

    const paint = () => {
      const cy = LOW + (HIGH - LOW) * open
      const contour = `M${L.x} ${L.y} Q500 ${cy} ${R.x} ${R.y} Q500 ${LOW} ${L.x} ${L.y}Z`
      top.current?.setAttribute("d", `M${L.x} ${L.y} Q500 ${cy} ${R.x} ${R.y}`)
      shape.current?.setAttribute("d", contour)
      clip.current?.setAttribute("d", contour)
      const direction = open < 0.5 ? 1 : -1
      const length = 52 * Math.abs(2 * open - 1)
      const lashPath = [0.25, 0.5, 0.75].map((t) => {
        const p = pointOnLid(t, cy)
        const dx = 2 * (1 - t) * (500 - L.x) + 2 * t * (R.x - 500)
        const dy = 2 * (1 - t) * (cy - L.y) + 2 * t * (R.y - cy)
        const magnitude = Math.hypot(dx, dy) || 1
        const nx = (-dy / magnitude) * direction
        const ny = (dx / magnitude) * direction
        return `M${p.x.toFixed(1)} ${p.y.toFixed(1)}L${(p.x + nx * length).toFixed(1)} ${(p.y + ny * length).toFixed(1)}`
      }).join(" ")
      lashes.current?.setAttribute("d", lashPath)
      const midTop = pointOnLid(0.5, cy).y
      const eyeCenter = (midTop + LOW) / 2
      const follow = reduced.matches ? 1 : 0.18
      at = { x: at.x + (look.x - at.x) * follow, y: at.y + (look.y - at.y) * follow }
      const ix = Math.max(400, Math.min(600, at.x))
      const iy = Math.max(eyeCenter - 30, Math.min(eyeCenter + 30, at.y))
      iris.current?.setAttribute("cx", String(ix))
      iris.current?.setAttribute("cy", String(iy))
      iris.current?.setAttribute("opacity", String(Math.min(1, open * 2)))
      glint.current?.setAttribute("cx", String(ix + 24))
      glint.current?.setAttribute("cy", String(iy - 24))
      glint.current?.setAttribute("opacity", String(Math.min(1, open * 2)))
    }

    const tick = () => {
      open += (want - open) * (reduced.matches ? 1 : 0.24)
      if (Math.abs(want - open) < 0.002) open = want
      paint()
      if (open !== want || open > 0) frame = requestAnimationFrame(tick)
      else running = false
    }
    const kick = () => {
      if (running) return
      running = true
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(tick)
    }
    const wake = () => { want = 1; kick() }
    // Deliberately synchronous: no delayed close, including pointer cancellation.
    const sleep = () => { want = 0; look = { x: 500, y: 205 }; kick() }
    const aim = (event: PointerEvent) => {
      if (!want && !open) return
      const matrix = element.getScreenCTM()
      if (!matrix) return
      const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
      const dx = point.x - 500
      const dy = point.y - 205
      const distance = Math.hypot(dx, dy) || 1
      const pull = Math.min(1, distance / 400)
      look = { x: 500 + (dx / distance) * 100 * pull, y: 205 + (dy / distance) * 40 * pull }
      if (reduced.matches) paint()
    }
    const touchEnd = (event: PointerEvent) => { if (event.pointerType !== "mouse") sleep() }
    const motionChange = () => { if (reduced.matches) { at = { ...look }; paint() } }

    element.addEventListener("pointerenter", wake)
    element.addEventListener("pointerleave", sleep)
    element.addEventListener("pointercancel", sleep)
    element.addEventListener("pointerdown", wake)
    element.addEventListener("pointerup", touchEnd)
    element.addEventListener("focus", wake)
    element.addEventListener("blur", sleep)
    window.addEventListener("pointermove", aim, { passive: true })
    reduced.addEventListener("change", motionChange)
    paint()
    return () => {
      cancelAnimationFrame(frame)
      element.removeEventListener("pointerenter", wake)
      element.removeEventListener("pointerleave", sleep)
      element.removeEventListener("pointercancel", sleep)
      element.removeEventListener("pointerdown", wake)
      element.removeEventListener("pointerup", touchEnd)
      element.removeEventListener("focus", wake)
      element.removeEventListener("blur", sleep)
      window.removeEventListener("pointermove", aim)
      reduced.removeEventListener("change", motionChange)
    }
  }, [])

  return <svg ref={svg} className={`blink-eye ${className}`} viewBox="250 0 500 410" role="img" aria-label={label} tabIndex={0}>
    <defs><clipPath id={id}><path ref={clip} /></clipPath></defs>
    <path ref={shape} fill="#f6e016" />
    <g clipPath={`url(#${id})`}>
      <circle ref={iris} cx="500" cy="205" r="112" fill="#0d2a1c" opacity="0" />
      <circle ref={glint} cx="524" cy="181" r="18" fill="#f6e016" opacity="0" />
    </g>
    <path ref={top} fill="none" stroke="#0d2a1c" strokeWidth="23" strokeLinecap="round" strokeLinejoin="round" />
    <path ref={lashes} fill="none" stroke="#0d2a1c" strokeWidth="21" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}
