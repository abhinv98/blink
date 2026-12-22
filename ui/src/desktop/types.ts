export type ViewName = "Home" | "Activity" | "Skills" | "Models" | "Settings" | "Help & commands"

export type AuditStep = {
  action: string
  target: string
  at: number
  ms: number
  ok: boolean
  error?: string
  route?: string
  safety?: "approved" | "blocked"
  waitMs?: number
}

export type Audit = {
  session: string
  ts: string
  input: "voice" | "typed"
  text: string
  path: "fast" | "claude" | "none" | "ignored"
  ok: boolean
  result?: string
  error?: string
  frontApp?: string
  namedApp?: string
  model?: string
  smart?: boolean
  costUsd?: number
  waitedForYouMs?: number
  modelCalls?: number
  speech?: { spokeMs: number; endpointMs: number }
  t: {
    routeMs: number
    snapshotWaitMs?: number
    snapshot?: string
    ttftMs?: number
    firstActionMs?: number
    actionsDoneMs: number
    replyMs?: number
    afterStoppedMs: number
  }
  steps: AuditStep[]
  sample?: boolean
}

export type StatusTone = "ready" | "neutral" | "busy" | "error" | "unknown"
export type FeatureStatus = {
  tone: StatusTone
  label: string
  detail: string
  progress?: number
}

export type DesktopSettings = {
  BLINK_MODE: "ptt" | "wake" | "always"
  BLINK_PTT_KEYCODE: "61" | "54" | "62" | "63"
  BLINK_STT: "apple" | "whisper"
  BLINK_LOCALE: string
  BLINK_PRIVATE_APPS: string
  BLINK_ALLOW_SHELL: "0" | "1"
  hasApiKey?: boolean
}

export type DesktopStatuses = {
  speech: FeatureStatus
  whisper: FeatureStatus
  claude: FeatureStatus
  permissions: FeatureStatus
}

export type DesktopEvent = { name: string; data: unknown }
export type DesktopEventListener = (name: string, data: unknown) => void

export type BlinkDesktopApi = {
  receive: DesktopEventListener
  onEvent: DesktopEventListener
  subscribe: (listener: DesktopEventListener) => () => void
}

declare global {
  interface Window {
    webkit?: {
      messageHandlers?: {
        blink?: { postMessage: (message: unknown) => void }
      }
    }
    blinkDesktop: BlinkDesktopApi
    SpeechRecognition?: BrowserSpeechRecognitionConstructor
    webkitSpeechRecognition?: BrowserSpeechRecognitionConstructor
  }
}

export type BrowserSpeechResult = {
  isFinal: boolean
  0: { transcript: string }
}

export type BrowserSpeechRecognition = {
  continuous: boolean
  interimResults: boolean
  lang: string
  onresult: ((event: { resultIndex: number; results: ArrayLike<BrowserSpeechResult> }) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}

export type BrowserSpeechRecognitionConstructor = new () => BrowserSpeechRecognition
