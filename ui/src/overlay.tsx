// Everything Blink draws on screen: the island (what it heard, what it's doing, the result),
// ghost cursors on the elements it touches, and boxes around what it found.
// blinkd drives it through window.blink.* ; coordinates are screen points, top-left origin.
import { useEffect, useRef, useState } from "react"
import { AnimatePresence, motion } from "motion/react"
import { DynamicContainer, DynamicIsland, damping, stiffness, type Halo, type IslandSize } from "./dynamic-island"
import { Sketches, type Drawing, type Mark } from "./sketch"
import { CursorSvg } from "./cursor"

type Phase = "idle" | "listening" | "thinking" | "acting" | "done" | "error" | "confirm"
type Island = { phase: Phase; title: string; text: string; steps: string[]; hint: string; seq: number }
type Ghost = { name: string; x: number; y: number; label: string; color: string; seq: number }
type Box = { id: number; x: number; y: number; w: number; h: number; label: string }

const HALO: Record<Phase, Halo> = {
  idle: { colors: ["#ff0080", "#7928ca", "#00d4ff"], speed: 4, strength: 0 },
  listening: { colors: ["#22d3ee", "#38bdf8", "#818cf8"], speed: 2.8, strength: 0.75 },
  thinking: { colors: ["#ff0080", "#7928ca", "#00d4ff"], speed: 2.2, strength: 1 },
  acting: { colors: ["#ff0080", "#7928ca", "#00d4ff"], speed: 3, strength: 0.9 },
  done: { colors: ["#34d399", "#22d3ee", "#a78bfa"], speed: 5, strength: 0.6 },
  error: { colors: ["#fb7185", "#f97316", "#e11d48"], speed: 4, strength: 0.75 },
  confirm: { colors: ["#fbbf24", "#ff0080", "#a855f7"], speed: 3, strength: 0.95 },
}
const LONG = 60 // characters: past this a result is shown in full on several lines

declare global { interface Window { blink: Record<string, (a: any) => void> } }

export function Overlay() {
  const [island, setIsland] = useState<Island>({ phase: "idle", title: "", text: "", steps: [], hint: "", seq: 0 })
  const [level, setLevel] = useState<number[]>([0, 0, 0, 0, 0])
  const [ghosts, setGhosts] = useState<Record<string, Ghost>>({})
  const [boxes, setBoxes] = useState<Box[]>([])
  const hide = useRef<number>(0)
  const boxId = useRef(0)
  const [drawings, setDrawings] = useState<Drawing[]>([])

  useEffect(() => {
    const later = (ms: number) => { clearTimeout(hide.current); hide.current = window.setTimeout(() => setIsland((s) => ({ ...s, phase: "idle", seq: s.seq + 1 })), ms) }
    window.blink = {
      // text + state as sent by Blink: listening, command, fast, agent, confirm, done, error
      hud({ text = "", state = "" }: { text?: string; state?: string }) {
        clearTimeout(hide.current)
        setIsland((s) => {
          const open = s.phase === "thinking" || s.phase === "acting" || s.phase === "confirm"
          const seq = s.seq + 1
          switch (state) {
            case "listening": {
              later(8000)
              const waiting = /^(Listening|Answer: yes or no)/.test(text)
              return { phase: "listening", title: "", steps: [], text: waiting ? "" : text, hint: waiting ? text : "", seq: s.phase === "listening" ? s.seq : seq }
            }
            case "command": return { phase: "thinking", title: text, text: "", steps: [], hint: "", seq }
            case "fast": return { phase: "acting", title: text, text: "", steps: [text], hint: "", seq }
            case "agent": return { ...s, phase: "acting", title: s.title || text, steps: open ? [...s.steps, text].slice(-6) : [text], seq: s.phase === "acting" ? s.seq : seq }
            case "confirm": return { ...s, phase: "confirm", text, seq }
            case "error": later(4500); return { ...s, phase: "error", title: open ? s.title : "", text, seq }
            default: {
              // done: the result, or the answer to a question; longer text stays up longer
              later(Math.min(9000, 2200 + text.length * 45))
              const title = open && s.title !== text ? s.title : ""
              return { ...s, phase: "done", title, text, seq }
            }
          }
        })
      },
      level(v: number) { setLevel((l) => [...l.slice(1), Math.min(1, Math.sqrt(v) * 2.2)]) },
      ghost(g: Omit<Ghost, "seq">) {
        setGhosts((all) => ({ ...all, [g.name]: { ...g, seq: (all[g.name]?.seq ?? 0) + 1 } }))
        const name = g.name
        window.setTimeout(() => setGhosts((all) => (all[name] && Date.now() - lastMove[name] >= 2900 ? (({ [name]: _, ...rest }) => rest)(all) : all)), 3000)
        lastMove[name] = Date.now()
      },
      // { items: Mark[], ttl?: ms, clear?: true }: draws on top of everything, fades after ttl (default 15 s)
      draw({ items = [], ttl = 15000, clear = false }: { items?: Mark[]; ttl?: number; clear?: boolean }) {
        const id = ++boxId.current
        setDrawings((all) => [...(clear ? [] : all), ...(items.length ? [{ id, marks: items }] : [])])
        if (items.length) window.setTimeout(() => setDrawings((all) => all.filter((x) => x.id !== id)), Math.max(6000, Math.min(ttl, 120000)))
      },
      highlight(b: Omit<Box, "id">) {
        const id = ++boxId.current
        setBoxes((all) => [...all, { ...b, id }])
        window.setTimeout(() => setBoxes((all) => all.filter((x) => x.id !== id)), 4500)
      },
    }
    if (location.search.includes("demo")) demo()
  }, [])

  const size = sizeFor(island)
  return (
    <>
      <div className="pointer-events-none fixed inset-x-0 top-1.5 flex justify-center">
        <DynamicIsland size={size} halo={HALO[island.phase]}>
          {island.phase !== "idle" && (
            <DynamicContainer key={`${island.phase}-${island.seq}`} className="h-full w-full">
              <IslandBody island={island} level={level} />
            </DynamicContainer>
          )}
        </DynamicIsland>
      </div>

      <Sketches drawings={drawings} />

      <AnimatePresence>
        {boxes.map((b) => (
          <motion.div key={b.id} className="pointer-events-none fixed"
            style={{ left: b.x - 4, top: b.y - 4, width: b.w + 8, height: b.h + 8 }}
            initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, transition: { duration: 0.35 } }}
            transition={{ type: "spring", stiffness, damping }}>
            <div className="relative h-full w-full rounded-xl" style={{ "--h1": "#34d399", "--h2": "#22d3ee", "--h3": "#a78bfa", "--halo-speed": "3s" } as React.CSSProperties}>
              <div className="halo-bloom opacity-60" />
              <div className="absolute inset-0 rounded-[inherit] bg-emerald-300/[0.07] ring-1 ring-emerald-200/40" />
              <div className="halo-ring" style={{ padding: 2.5 }} />
            </div>
            {b.label && (
              <div className="absolute -top-8 left-0 max-w-[420px] truncate rounded-full px-3 py-1 text-[12.5px] font-semibold text-white"
                style={{ background: "linear-gradient(90deg, rgba(16,185,129,0.92), rgba(8,145,178,0.92))", boxShadow: "0 0 18px rgba(52,211,153,0.55)" }}>{b.label}</div>
            )}
          </motion.div>
        ))}
      </AnimatePresence>

      <AnimatePresence>
        {Object.values(ghosts).map((g) => (
          <motion.div key={g.name} className="pointer-events-none fixed left-0 top-0" style={{ color: g.color }}
            initial={{ x: g.x, y: g.y, opacity: 0, scale: 0.8 }} animate={{ x: g.x, y: g.y, opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.8, transition: { duration: 0.2 } }}
            transition={{ type: "spring", stiffness: 260, damping: 26 }}>
            <div className="-translate-x-[2px] -translate-y-[2px]"><CursorSvg flip /></div>
            <div className="ml-4 mt-0.5 flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-[12px] font-semibold text-white"
              style={{ background: `linear-gradient(90deg, ${g.color}, #7928caee)`, boxShadow: `0 0 16px ${g.color}aa, 0 0 2px #fff8 inset` }}>
              <span className="max-w-[260px] truncate">{g.label || g.name}</span>
            </div>
          </motion.div>
        ))}
      </AnimatePresence>
    </>
  )
}
const lastMove: Record<string, number> = {}

function sizeFor(s: Island): IslandSize {
  const pill = { w: 300, h: 52, r: 26 }, bar = { w: 460, h: 64, r: 32 }
  switch (s.phase) {
    case "idle": return { w: 0, h: 0, r: 22 }
    case "listening": return s.text ? bar : pill
    case "thinking": return bar
    case "acting": return s.steps.length > 1 ? { w: 460, h: 62 + Math.min(4, s.steps.length) * 24, r: 28 } : bar
    case "confirm": return { w: 460, h: 84 + Math.min(3, Math.ceil(s.text.length / 50)) * 20, r: 28 }
    default: {
      if (s.text.length > LONG) {
        const lines = Math.min(5, Math.ceil(s.text.length / 64)) // about 64 characters a line at this width
        return { w: 520, h: 34 + lines * 19 + (s.title ? 18 : 0), r: 28 }
      }
      return s.title || s.text.length > 30 ? bar : pill
    }
  }
}

function IslandBody({ island: s, level }: { island: Island; level: number[] }) {
  if (s.phase === "listening") return (
    <Row icon={<Bars level={level} />}>
      {s.text
        ? <p className="truncate text-[15px] font-medium [direction:rtl] text-left"><bdi>{s.text}</bdi></p>
        : <><Title>{/^Answer/.test(s.hint) ? "Yes or no?" : "Listening"}</Title><Sub>{s.hint.replace(/^(Listening… |Answer: yes or no…)/, "") || "go ahead"}</Sub></>}
    </Row>
  )
  if (s.phase === "thinking") return (
    <Row icon={<Spinner />}><Title>{s.title}</Title><p className="shimmer text-[13px] font-medium">Thinking</p></Row>
  )
  if (s.phase === "acting") {
    if (s.steps.length <= 1) return <Row icon={<Spinner />}><Title>{s.steps[0] ?? s.title}</Title>{s.title && s.title !== s.steps[0] && <Sub>{s.title}</Sub>}</Row>
    return (
      <div className="flex h-full flex-col px-5 py-4">
        <Title>{s.title}</Title>
        <ul className="mt-2 flex flex-col gap-1.5">
          {s.steps.slice(-4).map((step, i, all) => {
            const current = i === all.length - 1
            return (
              <motion.li key={step + i} layout initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ type: "spring", stiffness, damping }}
                className={`flex items-center gap-2 text-[13px] ${current ? "text-white" : "text-white/45"}`}>
                <span className="grid h-4 w-4 shrink-0 place-items-center">{current ? <Spinner small /> : <Check small />}</span>
                <span className="truncate">{step}</span>
              </motion.li>
            )
          })}
        </ul>
      </div>
    )
  }
  if (s.phase === "confirm") return (
    <div className="flex h-full flex-col gap-3 px-5 py-4">
      <div className="flex gap-3">
        <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-amber-400 text-[13px] font-bold text-black">?</span>
        <p className="line-clamp-3 text-[14.5px] font-medium leading-snug">{s.text.replace(/\s*\(say yes or no\)\s*$/, "")}</p>
      </div>
      <div className="flex items-center gap-2 pl-9 text-[12.5px] font-semibold">
        <span className="rounded-full bg-emerald-400 px-3 py-1 text-emerald-950">Yes</span>
        <span className="rounded-full bg-white/15 px-3 py-1 text-white">No</span>
        <span className="ml-1 font-medium text-white/45">say it</span>
      </div>
    </div>
  )
  const ok = s.phase === "done"
  const icon = ok ? <Check /> : <Cross />
  if (s.text.length > LONG) return (
    <div className="flex h-full gap-3 px-5 py-4">
      <span className="mt-0.5">{icon}</span>
      <div className="min-w-0">{s.title && <Sub>{s.title}</Sub>}<p className="line-clamp-5 text-[14px] leading-[19px]">{s.text}</p></div>
    </div>
  )
  return <Row icon={icon}>{s.title ? <><Title>{s.text}</Title><Sub>{s.title}</Sub></> : <Title>{s.text}</Title>}</Row>
}

const Row = ({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) => (
  <div className="flex h-full items-center gap-3 px-4"><span className="shrink-0">{icon}</span><div className="min-w-0 flex-1 text-left">{children}</div></div>
)
const Title = ({ children }: { children: React.ReactNode }) => <p className="truncate text-[14.5px] font-semibold leading-tight">{children}</p>
const Sub = ({ children }: { children: React.ReactNode }) => <p className="truncate text-[12.5px] leading-tight text-white/50">{children}</p>

function Bars({ level }: { level: number[] }) {
  return (
    <span className="flex h-6 w-7 items-center justify-center gap-[3px]">
      {level.map((v, i) => (
        <motion.span key={i} className="w-[3px] rounded-full bg-gradient-to-t from-sky-400 to-fuchsia-300 shadow-[0_0_8px_rgba(56,189,248,0.8)]" animate={{ height: 5 + v * 17 }} transition={{ type: "spring", stiffness: 500, damping: 28 }} />
      ))}
    </span>
  )
}
const Spinner = ({ small }: { small?: boolean }) => (
  <motion.span className={`block rounded-full border-2 border-white/20 border-t-white ${small ? "h-3 w-3" : "h-5 w-5"}`}
    animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 0.8, ease: "linear" }} />
)
const Check = ({ small }: { small?: boolean }) => (
  <span className={`grid place-items-center rounded-full bg-emerald-400 text-emerald-950 ${small ? "h-3.5 w-3.5" : "h-6 w-6"}`}>
    <svg viewBox="0 0 16 16" className={small ? "h-2.5 w-2.5" : "h-3.5 w-3.5"} fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M3.5 8.5l3 3 6-7" /></svg>
  </span>
)
const Cross = () => (
  <span className="grid h-6 w-6 place-items-center rounded-full bg-rose-500 text-white">
    <svg viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M4 4l8 8M12 4l-8 8" /></svg>
  </span>
)

// ?demo plays every state so the overlay can be checked in a normal browser.
function demo() {
  document.body.classList.add("demo")
  const b = window.blink
  const steps: [number, () => void][] = [
    [300, () => b.hud({ text: "Listening… release Right Option to send", state: "listening" })],
    [900, () => b.hud({ text: "go to the github tab and tell me", state: "listening" })],
    [1500, () => b.hud({ text: "go to the github tab and tell me what the newest issue is about", state: "listening" })],
    [2300, () => b.hud({ text: "go to the github tab and tell me what the newest issue is about", state: "command" })],
    [3200, () => { b.hud({ text: "Switch to GitHub tab", state: "agent" }); b.ghost({ name: "blink", x: 520, y: 300, label: "Issues", color: "#0ea5e9" }) }],
    [3900, () => { b.hud({ text: "Reading Google Chrome", state: "agent" }); b.highlight({ x: 300, y: 380, w: 380, h: 28, label: "#117584 newest issue" }) }],
    [4800, () => b.hud({ text: "The newest issue, #117584, asks for GitHub integration to support private repos.", state: "done" })],
  ]
  for (const [t, f] of steps) setTimeout(f, t)
}
