import type { Audit, DesktopSettings, DesktopStatuses } from "./types"

export const DEFAULT_SETTINGS: DesktopSettings = {
  BLINK_MODE: "ptt",
  BLINK_PTT_KEYCODE: "61",
  BLINK_STT: "apple",
  BLINK_LOCALE: "en-US",
  BLINK_PRIVATE_APPS: "Messages, Tailscale, 1Password, Passwords, Keychain Access, Bitwarden, Dashlane",
  BLINK_ALLOW_SHELL: "0",
}

export const UNKNOWN_STATUSES: DesktopStatuses = {
  speech: { tone: "unknown", label: "Not reported", detail: "Waiting for Apple speech status from this Mac" },
  whisper: { tone: "unknown", label: "Not reported", detail: "Whisper Small · approximately 180 MB" },
  claude: { tone: "unknown", label: "Not reported", detail: "Full-engine availability has not been reported" },
  permissions: { tone: "unknown", label: "Check needed", detail: "Accessibility, Microphone and Speech Recognition" },
}

export const DEMO_STATUSES: DesktopStatuses = {
  speech: { tone: "ready", label: "Ready", detail: "Sample · on-device English (US)" },
  whisper: { tone: "neutral", label: "Not installed", detail: "Sample · Whisper Small, approximately 180 MB" },
  claude: { tone: "ready", label: "Available", detail: "Sample · Claude Haiku for quick jobs" },
  permissions: { tone: "ready", label: "Enabled", detail: "Sample · Accessibility permission enabled" },
}

export const QUICK_COMMANDS = ["Open Safari", "Go back to the GitHub tab", "Search YouTube for lofi music"]

export const SKILL_GROUPS = [
  {
    name: "Apps & tabs",
    description: "Open or switch apps, return to an existing browser tab, and quit a named app.",
    examples: ["Open Safari", "Go back to the GitHub tab", "Quit Notes"],
  },
  {
    name: "Websites & search",
    description: "Open known sites or URLs and search Google or YouTube without a model call.",
    examples: ["Open Wikipedia", "Search YouTube for lofi music", "Look up accessible design"],
  },
  {
    name: "Page actions",
    description: "Find text, follow a named link, or press a named button using Accessibility metadata.",
    examples: ["Find pricing on this page", "Click the sign in button", "Open the documentation link"],
  },
  {
    name: "Keyboard & editing",
    description: "Use familiar shortcuts, scroll, zoom, type text, and control browser tabs.",
    examples: ["New tab", "Scroll down", "Type Hello from Blink"],
  },
  {
    name: "Window layout",
    description: "Place two apps side by side or bring windows back after using the desktop view.",
    examples: ["Open Chrome and Safari side by side", "Bring my windows back"],
  },
  {
    name: "Canvas",
    description: "Open a live canvas for diagrams and close it when you are finished.",
    examples: ["Open a canvas", "Close the canvas"],
  },
]

export const COMMAND_REFERENCE = [
  { group: "Get around", commands: ["Open Safari", "Switch to the GitHub tab", "Go back", "Mission control"] },
  { group: "Read & press", commands: ["Find pricing on this page", "Click the save button", "What does this page say?"] },
  { group: "Search & browse", commands: ["Search YouTube for ambient music", "Look up macOS accessibility", "Open google.com"] },
  { group: "Edit & control", commands: ["Type Hello from Blink", "Press command shift 3", "Zoom in", "Scroll down"] },
  { group: "Arrange", commands: ["Open Chrome and Safari side by side", "Show my desktop", "Bring my windows back"] },
  { group: "Stay in control", commands: ["Stop", "Pause listening", "Resume listening", "Yes"] },
]

const sampleSteps = (action: string, target: string, ms: number) => [
  { action, target, at: 0, ms, ok: true, route: "deterministic" },
]

export const DEMO_AUDITS: Audit[] = [
  {
    session: "screenshot-demo", ts: new Date(Date.now() - 42_000).toISOString(), input: "voice",
    text: "Go back to the GitHub tab", path: "fast", ok: true, result: "Switched to GitHub tab",
    frontApp: "Google Chrome", costUsd: 0, t: { routeMs: 0, actionsDoneMs: 72, afterStoppedMs: 72 },
    steps: sampleSteps("switch_tab", "GitHub", 72), sample: true,
  },
  {
    session: "screenshot-demo", ts: new Date(Date.now() - 150_000).toISOString(), input: "voice",
    text: "Search YouTube for lofi music", path: "fast", ok: true, result: "Opened YouTube search",
    frontApp: "Safari", costUsd: 0, t: { routeMs: 0, actionsDoneMs: 96, afterStoppedMs: 96 },
    steps: sampleSteps("open_url", "YouTube search", 96), sample: true,
  },
  {
    session: "screenshot-demo", ts: new Date(Date.now() - 510_000).toISOString(), input: "typed",
    text: "Open Safari", path: "fast", ok: true, result: "Opened Safari",
    costUsd: 0, t: { routeMs: 0, actionsDoneMs: 84, afterStoppedMs: 84 },
    steps: sampleSteps("open_app", "Safari", 84), sample: true,
  },
]
