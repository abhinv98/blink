import type { SVGProps } from "react"

export type IconName = "home" | "activity" | "skills" | "models" | "settings" | "help" | "mic" | "send" | "command" | "lock" | "check" | "arrow" | "download" | "folder" | "refresh" | "search" | "shield" | "external" | "chevron" | "spark" | "key" | "globe" | "app" | "keyboard" | "window" | "canvas" | "stop"

const paths: Record<IconName, React.ReactNode> = {
  home: <><path d="m3 11 9-8 9 8" /><path d="M5 10v10h14V10M9 20v-6h6v6" /></>,
  activity: <path d="M3 12h4l2-7 4 14 2-7h6" />,
  skills: <><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1" /><circle cx="12" cy="12" r="4" /></>,
  models: <><path d="m12 3 8 4-8 4-8-4 8-4Z" /><path d="m4 12 8 4 8-4M4 17l8 4 8-4" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4V21a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14H2.8v-4H3a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1a1.7 1.7 0 0 0 1.9.3A1.7 1.7 0 0 0 10 3v-.2h4V3a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1Z" /></>,
  help: <><circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.6 2.6 0 1 1 4.2 2c-1 .7-1.7 1.2-1.7 2.5M12 17h.01" /></>,
  mic: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6" /></>,
  send: <><path d="m5 12 14-8-4 16-3-6-7-2Z" /><path d="m12 14 7-10" /></>,
  command: <><path d="M4 5h16v14H4zM7 9h2M11 9h2M15 9h2M7 13h2M11 13h6" /></>,
  lock: <><rect x="4" y="10" width="16" height="11" rx="3" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>,
  check: <path d="m5 12 4 4L19 6" />,
  arrow: <><path d="M5 12h14M14 7l5 5-5 5" /></>,
  download: <><path d="M12 3v12m-5-5 5 5 5-5" /><path d="M5 20h14" /></>,
  folder: <path d="M3 6h7l2 3h9v11H3z" />,
  refresh: <><path d="M20 7v5h-5" /><path d="M19 12a7 7 0 1 0-2 5" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="m16 16 4 4" /></>,
  shield: <><path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z" /><path d="m8.5 12 2.2 2.2 4.8-5" /></>,
  external: <><path d="M14 4h6v6M20 4l-9 9" /><path d="M18 13v7H4V6h7" /></>,
  chevron: <path d="m8 10 4 4 4-4" />,
  spark: <path d="m12 3 1.8 6.2L20 11l-6.2 1.8L12 19l-1.8-6.2L4 11l6.2-1.8z" />,
  key: <><circle cx="8" cy="15" r="4" /><path d="m11 12 9-9M16 7l2 2M14 9l2 2" /></>,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18" /></>,
  app: <><rect x="4" y="4" width="16" height="16" rx="3" /><path d="M4 9h16M9 4v5" /></>,
  keyboard: <><rect x="3" y="6" width="18" height="13" rx="2" /><path d="M7 10h.01M11 10h.01M15 10h.01M18 10h.01M7 14h.01M11 14h6" /></>,
  window: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18M9 9v11" /></>,
  canvas: <><path d="M4 17V7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10M8 21h8M12 17v4" /><path d="m8 13 3-3 2 2 3-4" /></>,
  stop: <><rect x="6" y="6" width="12" height="12" rx="2" /></>,
}

export function Icon({ name, size = 20, ...props }: SVGProps<SVGSVGElement> & { name: IconName; size?: number }) {
  return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>{paths[name]}</svg>
}

export function BlinkMark({ className = "" }: { className?: string }) {
  return <svg className={className} viewBox="0 0 64 28" aria-hidden="true">
    <rect x="1" y="1" width="62" height="26" rx="13" fill="currentColor" />
    <path d="M19 12.5 Q32 21 45 12.5" fill="none" stroke="#f6e016" strokeWidth="2.8" strokeLinecap="round" />
    <path d="M23.5 16.4 21.6 20M32 18.2V22M40.5 16.4l1.9 3.6" fill="none" stroke="#f6e016" strokeWidth="2.4" strokeLinecap="round" />
  </svg>
}
