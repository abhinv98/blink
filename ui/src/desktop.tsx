import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { BlinkEye } from "./desktop/BlinkEye"
import { nativeBridge, useDesktopEvents } from "./desktop/bridge"
import { DEFAULT_SETTINGS, DEMO_AUDITS, DEMO_STATUSES, QUICK_COMMANDS, UNKNOWN_STATUSES } from "./desktop/data"
import { BlinkMark, Icon, type IconName } from "./desktop/icons"
import type { Audit, BrowserSpeechRecognition, DesktopSettings, DesktopStatuses, FeatureStatus, ViewName } from "./desktop/types"
import { ActivityRow, ActivityView, EmptyActivity, formatMs, HelpView, ModelsView, PageHeading, SettingsView, SkillsView, StatusPill } from "./desktop/views"

const DEMO = new URLSearchParams(window.location.search).get("demo") === "1"
const NAV: { name: ViewName; icon: IconName }[] = [
  { name: "Home", icon: "home" }, { name: "Activity", icon: "activity" }, { name: "Skills", icon: "skills" }, { name: "Models", icon: "models" },
]
const UTILITIES: { name: ViewName; icon: IconName }[] = [{ name: "Settings", icon: "settings" }, { name: "Help & commands", icon: "help" }]
const PTT_NAMES: Record<string, string> = { "61": "Right Option", "54": "Right Command", "62": "Right Control", "63": "Fn" }

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : {}
}

function initialSettings(): DesktopSettings {
  if (nativeBridge.available) return DEFAULT_SETTINGS
  try {
    const saved = JSON.parse(localStorage.getItem("blink.desktop.settings") ?? "null")
    return saved && typeof saved === "object" ? { ...DEFAULT_SETTINGS, ...saved, hasApiKey: undefined } : DEFAULT_SETTINGS
  } catch { return DEFAULT_SETTINGS }
}

export function Desktop() {
  const [view, setView] = useState<ViewName>("Home")
  const [activities, setActivities] = useState<Audit[]>(DEMO ? DEMO_AUDITS : [])
  const [statuses, setStatuses] = useState<DesktopStatuses>(DEMO ? DEMO_STATUSES : UNKNOWN_STATUSES)
  const [settings, setSettings] = useState<DesktopSettings>(initialSettings)
  const [command, setCommand] = useState("")
  const [transcript, setTranscript] = useState("")
  const [pendingCommand, setPendingCommand] = useState("")
  const [listening, setListening] = useState(false)
  const [toast, setToast] = useState("")
  const input = useRef<HTMLInputElement>(null)
  const recognition = useRef<BrowserSpeechRecognition | null>(null)
  const restartAfterSave = useRef(false)
  const toastTimer = useRef<number>(0)
  const native = nativeBridge.available

  const notify = useCallback((message: string) => {
    window.clearTimeout(toastTimer.current)
    setToast(message)
    toastTimer.current = window.setTimeout(() => setToast(""), 3600)
  }, [])

  const mergeStatus = useCallback((key: keyof DesktopStatuses, value: unknown) => {
    const data = object(value)
    setStatuses((current) => ({
      ...current,
      [key]: {
        ...current[key],
        ...(typeof data.tone === "string" ? { tone: data.tone as FeatureStatus["tone"] } : {}),
        ...(typeof data.label === "string" ? { label: data.label } : {}),
        ...(typeof data.detail === "string" ? { detail: data.detail } : {}),
        ...("progress" in data ? { progress: typeof data.progress === "number" ? Math.max(0, Math.min(100, data.progress)) : undefined } : {}),
      },
    }))
  }, [])

  const handleNativeEvent = useCallback((name: string, payload: unknown) => {
    const data = object(payload)
    switch (name) {
      case "audit": {
        const audit = payload as Audit
        if (!audit || typeof audit.text !== "string") return
        setActivities((current) => [{ ...audit, sample: false }, ...current].slice(0, 100))
        setPendingCommand("")
        break
      }
      case "partial":
        setTranscript(typeof data.text === "string" ? data.text : "")
        setListening(true)
        break
      case "final":
        setTranscript(typeof data.text === "string" ? data.text : "")
        setListening(false)
        break
      case "desktop_input":
        if (typeof data.text === "string") setTranscript(data.text)
        break
      case "navigate": {
        const section = data.section
        if (typeof section === "string" && [...NAV, ...UTILITIES].some((item) => item.name === section)) setView(section as ViewName)
        break
      }
      case "node":
        if (data.connected === false) notify(String(data.error ?? "The Blink orchestrator disconnected"))
        break
      case "startListening": case "stopListening":
        if (typeof data.listening === "boolean") setListening(data.listening)
        break
      case "openPermissions": {
        const accessibility = data.accessibility === true
        const microphone = data.microphone === 3 ? "Microphone allowed" : data.microphone === 2 ? "Microphone denied" : "Microphone not determined"
        const speech = data.speech === 3 ? "Speech allowed" : data.speech === 2 ? "Speech denied" : "Speech not determined"
        mergeStatus("permissions", { tone: accessibility ? "ready" : "neutral", label: accessibility ? "Enabled" : "Review needed", detail: `${accessibility ? "Accessibility enabled" : "Accessibility not enabled"} · ${microphone} · ${speech}` })
        break
      }
      case "listening":
        mergeStatus("speech", {
          tone: "ready", label: "Ready",
          detail: `${data.onDevice === false ? "Server" : data.onDevice === true ? "On-device" : "Apple"} recognition${typeof data.locale === "string" ? ` · ${data.locale}` : ""}${typeof data.mic === "string" ? ` · ${data.mic}` : ""}`,
        })
        break
      case "ptt_down": setListening(true); setTranscript(""); break
      case "ptt_up": setListening(false); break
      case "ptt_empty": setListening(false); notify("No speech detected"); break
      case "speech_start": setListening(true); break
      case "settings": {
        const incoming = object(data.settings ?? payload)
        setSettings((current) => ({
          ...current,
          ...Object.fromEntries(Object.entries(incoming).filter(([key]) => key in DEFAULT_SETTINGS)),
          ...(typeof data.hasApiKey === "boolean" ? { hasApiKey: data.hasApiKey } : typeof incoming.hasApiKey === "boolean" ? { hasApiKey: incoming.hasApiKey } : {}),
        }))
        break
      }
      case "status":
        for (const key of ["speech", "whisper", "claude", "permissions"] as const) if (data[key]) mergeStatus(key, data[key])
        break
      case "speech_status": mergeStatus("speech", payload); break
      case "whisper_status": case "whisper": mergeStatus("whisper", payload); break
      case "claude_status": mergeStatus("claude", payload); break
      case "permissions": mergeStatus("permissions", payload); break
      case "download_progress":
        mergeStatus("whisper", { tone: "busy", label: "Downloading", progress: data.progress, detail: typeof data.detail === "string" ? data.detail : "Downloading Whisper Small" })
        break
      case "download_complete": mergeStatus("whisper", { tone: "ready", label: "Installed", detail: "Whisper Small · ready on this Mac", progress: undefined }); notify("Whisper is ready"); break
      case "downloadWhisper":
        if (data.ok === false) mergeStatus("whisper", { tone: "error", label: "Download failed", progress: undefined, detail: String(data.error ?? "Whisper could not be downloaded. Retry when you are online.") })
        break
      case "settings_saved":
        notify("Settings saved by Blink")
        if (restartAfterSave.current) {
          restartAfterSave.current = false
          nativeBridge.restartApp()
        }
        break
      case "update_status": notify(typeof data.message === "string" ? data.message : "Update check complete"); break
      case "no_mic": case "audio_error": case "error":
        restartAfterSave.current = false
        setListening(false)
        notify(String(data.error ?? data.message ?? "Blink reported an error"))
        break
    }
  }, [mergeStatus, notify])
  useDesktopEvents(handleNativeEvent)

  useEffect(() => () => {
    window.clearTimeout(toastTimer.current)
    recognition.current?.stop()
  }, [])

  const runCommand = (text: string) => {
    const clean = text.trim()
    if (!clean) { notify("Type a command first"); input.current?.focus(); return }
    setCommand("")
    setTranscript(clean)
    if (nativeBridge.runCommand(clean)) {
      setPendingCommand(clean)
      notify("Command sent to Blink. Waiting for the native audit.")
    } else {
      setPendingCommand("")
      notify("Browser preview: command captured locally; nothing was executed on this Mac.")
    }
  }

  const stopBrowserSpeech = useCallback(() => {
    recognition.current?.stop()
    recognition.current = null
    setListening(false)
  }, [])

  const toggleListening = () => {
    if (listening) {
      if (!nativeBridge.stopListening()) stopBrowserSpeech()
      else setListening(false)
      return
    }
    setTranscript("")
    if (nativeBridge.startListening()) {
      setListening(true)
      notify("Listening requested. Global push to talk remains controlled by the Mac app.")
      return
    }
    const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition
    if (!Recognition) {
      notify("Voice capture needs the Mac app or a browser with Web Speech. Type a command instead.")
      input.current?.focus()
      return
    }
    try {
      const engine = new Recognition()
      recognition.current = engine
      engine.continuous = true
      engine.interimResults = true
      engine.lang = settings.BLINK_LOCALE || "en-US"
      engine.onresult = (event) => {
        let interim = ""
        let final = ""
        for (let index = event.resultIndex; index < event.results.length; index++) {
          const result = event.results[index]
          if (result.isFinal) final += result[0].transcript
          else interim += result[0].transcript
        }
        setTranscript(final || interim)
        if (final.trim()) {
          setCommand((current) => `${current} ${final.trim()}`.trim())
          notify("Browser transcript ready. Review it, then run the command.")
        }
      }
      engine.onerror = (event) => { setListening(false); notify(`Browser speech stopped: ${event.error}`) }
      engine.onend = () => { recognition.current = null; setListening(false) }
      engine.start()
      setListening(true)
      notify("Browser speech preview started. Review the transcript before running it.")
    } catch {
      recognition.current = null
      setListening(false)
      notify("The browser could not start speech recognition. Type a command instead.")
    }
  }

  const tryCommand = (text: string) => {
    setView("Home")
    setCommand(text)
    requestAnimationFrame(() => input.current?.focus())
  }

  const openPermissions = () => {
    if (nativeBridge.openPermissions()) notify("Opening macOS privacy settings")
    else notify("In the Mac app, this opens System Settings › Privacy & Security.")
  }
  const downloadWhisper = () => {
    if (nativeBridge.downloadWhisper()) {
      mergeStatus("whisper", { tone: "busy", label: "Requested", detail: "Download requested; waiting for native progress" })
      notify("Whisper download requested")
    } else notify("Model downloads are available in the Mac app. Browser preview does not simulate a download.")
  }
  const checkUpdates = () => {
    if (nativeBridge.checkUpdates()) notify("Update check requested")
    else {
      window.open("https://github.com/abhinv98/blink/releases", "_blank", "noopener,noreferrer")
      notify("Opened Blink releases in a new tab")
    }
  }
  const openLogs = () => {
    if (nativeBridge.openLogs()) notify("Opening native request logs")
    else { setView("Activity"); notify("Native logs need the Mac app. Showing this browser’s in-memory session instead.") }
  }
  const saveSettings = (next: DesktopSettings, apiKey: string, restart: boolean) => {
    const { hasApiKey: _hasApiKey, ...configuration } = next
    const payload = { ...configuration, ...(apiKey.trim() ? { ANTHROPIC_API_KEY: apiKey.trim() } : {}) }
    if (nativeBridge.saveSettings(payload)) {
      restartAfterSave.current = restart
      setSettings(next)
      notify(restart ? "Saving settings. Restart will follow once they are stored." : "Settings sent to Blink.")
    } else {
      try { localStorage.setItem("blink.desktop.settings", JSON.stringify(configuration)) } catch { /* storage can be unavailable for file URLs */ }
      setSettings({ ...next, hasApiKey: undefined })
      notify(restart ? "Non-secret settings saved in this browser. Restart is only available in the Mac app." : "Non-secret settings saved in this browser. API keys are never persisted here.")
    }
  }

  const metrics = useMemo(() => {
    const commands = activities.filter((audit) => audit.path !== "ignored")
    const successful = commands.filter((audit) => audit.ok && audit.steps?.length && audit.t?.actionsDoneMs !== undefined)
    const fastest = successful.length ? Math.min(...successful.map((audit) => audit.t.actionsDoneMs)) : undefined
    const local = commands.filter((audit) => audit.path === "fast").length
    const cost = commands.reduce((sum, audit) => sum + (audit.costUsd ?? 0), 0)
    const costKnown = commands.every((audit) => audit.path === "fast" || audit.costUsd !== undefined)
    const completed = commands.filter((audit) => audit.ok).length
    return { count: commands.length, fastest, local, cost, costKnown, completed }
  }, [activities])

  const readyStatus: FeatureStatus = DEMO
    ? { tone: "ready", label: "Screenshot demo", detail: "Sample data" }
    : native ? statuses.speech : { tone: "neutral", label: "Browser preview", detail: "No Mac control" }
  const pttName = PTT_NAMES[settings.BLINK_PTT_KEYCODE] ?? "Right Option"

  return <div className="app-window">
    <a className="skip-link" href="#desktop-main">Skip to content</a>
    <header className="titlebar" aria-label="Blink window">
      <div className="traffic" aria-hidden="true"><span /><span /><span /></div>
      <div className="window-title">Blink</div>
      <div className="titlebar-status"><span className={`status-dot ${readyStatus.tone}`} /><span>{DEMO ? "Screenshot demo · sample data" : native ? "Connected to this Mac" : "Browser preview · no Mac control"}</span></div>
    </header>
    <div className="app-shell">
      <aside className="sidebar" aria-label="Main navigation">
        <button className="brand" type="button" onClick={() => setView("Home")} aria-label="Blink home"><BlinkMark /><span className="brand-name">blink</span></button>
        <div className="workspace"><span><strong>This Mac</strong><small>{native ? "Native bridge connected" : "Local browser workspace"}</small></span><span className={`workspace-dot ${native ? "online" : ""}`} /></div>
        <nav className="nav" aria-label="Workspace">{NAV.map((item) => <NavButton key={item.name} item={item} view={view} setView={setView} count={item.name === "Activity" ? activities.length : undefined} />)}</nav>
        <div className="sidebar-bottom">
          <div className="local-note"><div className="local-note-top"><Icon name="lock" size={16} />Private by design</div><p>Common commands run locally. No API key is required.</p></div>
          <nav className="nav" aria-label="Utilities">{UTILITIES.map((item) => <NavButton key={item.name} item={item} view={view} setView={setView} />)}</nav>
          <div className="sidebar-version">Blink 0.2 · macOS</div>
        </div>
      </aside>
      <main className="main" id="desktop-main">
        <label className="mobile-nav"><span className="sr-only">Current view</span><select value={view} onChange={(event) => setView(event.target.value as ViewName)}>{[...NAV, ...UTILITIES].map((item) => <option key={item.name}>{item.name}</option>)}</select></label>
        <div className="content">
          {DEMO && <div className="demo-banner" role="note"><Icon name="spark" size={15} /><span><strong>Screenshot demo</strong> · Activity and status entries marked “Sample” are illustrative, not live Mac data.</span><button type="button" onClick={() => { setActivities([]); setStatuses(UNKNOWN_STATUSES); notify("Sample data cleared. Native events will still appear.") }}>Clear samples</button></div>}
          {view === "Home" && <>
            <PageHeading title="What should Blink do?" subtitle="Speak naturally. Blink turns your words into actions on this Mac." action={<div className="ready-label"><span className={`status-dot ${readyStatus.tone}`} /><span>{listening ? "Listening now" : readyStatus.label}</span></div>} />
            <section className={`command-stage ${listening ? "listening" : ""}`} aria-label="Give Blink a command">
              <div className="voice-copy"><div className="eye-island"><BlinkEye /></div><div>
                <p className="voice-title">{listening ? "Listening…" : <>Hold <kbd className="key">{pttName}</kbd> to talk</>}</p>
                <p className="voice-subtitle" aria-live="polite">{listening ? transcript || "Speak naturally. Select Stop when your command is complete." : pendingCommand ? `Sent “${pendingCommand}”. Waiting for its audit…` : transcript || "Release when you’re done. You can say “stop” at any time."}</p>
              </div></div>
              <button className="listen-button" type="button" aria-pressed={listening} onClick={toggleListening}><Icon name={listening ? "stop" : "mic"} size={25} /><span>{listening ? "Stop" : "Start talking"}</span></button>
              <form className="typed-command" onSubmit={(event) => { event.preventDefault(); runCommand(command) }}>
                <Icon name="command" size={18} /><input ref={input} value={command} onChange={(event) => setCommand(event.target.value)} type="text" autoComplete="off" placeholder="Or type a command, like “Go back to the GitHub tab”" aria-label="Type a Blink command" />
                <button className="send-command" type="submit" aria-label="Run typed command"><Icon name="send" size={16} /></button>
              </form>
            </section>
            <div className="quick-row" aria-label="Example commands"><span className="quick-label">Try saying</span>{QUICK_COMMANDS.map((item) => <button className="quick-command" type="button" key={item} onClick={() => { setCommand(item); input.current?.focus() }}>{item}</button>)}</div>
            <section className="metrics" aria-label="This session at a glance">
              <Metric label="Commands this session" value={metrics.count ? String(metrics.count) : "—"} caption={metrics.count ? `${metrics.completed} completed` : "Waiting for native audit"} />
              <Metric label="Fastest action" value={metrics.fastest !== undefined ? formatMs(metrics.fastest) : "—"} caption={metrics.fastest !== undefined ? "Measured action time" : "No completed actions"} />
              <Metric label="Handled locally" value={metrics.count ? `${metrics.local} / ${metrics.count}` : "—"} caption="Deterministic route · no model" />
              <Metric label="Model cost this session" value={metrics.count && metrics.costKnown ? `$${metrics.cost.toFixed(2)}` : "—"} caption={!metrics.costKnown ? "Some model costs not reported" : metrics.cost ? "Reported by native audit" : "No reported model charges"} />
            </section>
            <div className="dashboard-grid">
              <section className="panel activity-panel" aria-labelledby="recent-title"><div className="panel-header"><h2 id="recent-title">Recent activity</h2><button className="text-button" type="button" onClick={() => setView("Activity")}>View all <Icon name="arrow" size={14} /></button></div><div className="activity-list">{activities.slice(0, 4).map((audit, index) => <ActivityRow key={`${audit.ts}-${index}`} audit={audit} />)}{!activities.length && <EmptyActivity />}</div><div className="activity-footer">{metrics.count ? `${metrics.completed} of ${metrics.count} commands completed this session` : "Native outcomes will appear here as commands finish"}</div></section>
              <section className="panel setup-panel" aria-labelledby="setup-title"><div className="panel-header"><h2 id="setup-title">This Mac</h2><button className="text-button" type="button" onClick={() => setView("Models")}>Manage <Icon name="arrow" size={14} /></button></div><div className="setup-list">
                <SetupRow name="Apple speech" detail={statuses.speech.detail} status={statuses.speech} />
                <SetupRow name="Computer control" detail={statuses.permissions.detail} status={statuses.permissions} />
                <SetupRow name="Multilingual Whisper" detail={statuses.whisper.detail} status={statuses.whisper} />
              </div><button className="setup-button" type="button" onClick={downloadWhisper}><Icon name="download" size={15} />{statuses.whisper.tone === "busy" ? "Whisper download requested" : "Add multilingual speech"}</button></section>
            </div>
          </>}
          {view === "Activity" && <ActivityView activities={activities} notify={notify} />}
          {view === "Skills" && <SkillsView onTry={tryCommand} />}
          {view === "Models" && <ModelsView statuses={statuses} native={native} onPermissions={openPermissions} onDownload={downloadWhisper} onSettings={() => setView("Settings")} onLogs={openLogs} onUpdates={checkUpdates} />}
          {view === "Settings" && <SettingsView settings={settings} native={native} onSave={saveSettings} onPermissions={openPermissions} />}
          {view === "Help & commands" && <HelpView onTry={tryCommand} onPermissions={openPermissions} onUpdates={checkUpdates} setView={setView} />}
        </div>
      </main>
    </div>
    <div className={`toast ${toast ? "show" : ""}`} role="status" aria-live="polite">{toast}</div>
  </div>
}

function NavButton({ item, view, setView, count }: { item: { name: ViewName; icon: IconName }; view: ViewName; setView: (view: ViewName) => void; count?: number }) {
  return <button className={`nav-item ${view === item.name ? "active" : ""}`} type="button" aria-current={view === item.name ? "page" : undefined} onClick={() => setView(item.name)}><Icon name={item.icon} size={17} />{item.name}{count !== undefined && <span className="nav-count num">{count}</span>}</button>
}

function Metric({ label, value, caption }: { label: string; value: string; caption: string }) {
  return <div className="metric"><div className="metric-label">{label}</div><div className="metric-value num">{value}</div><div className="metric-caption">{caption}</div></div>
}

function SetupRow({ name, detail, status }: { name: string; detail: string; status: FeatureStatus }) {
  return <div className="setup-row"><div><div className="setup-name">{name}</div><div className="setup-detail">{detail}</div></div><StatusPill status={status} /></div>
}
