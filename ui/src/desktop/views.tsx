import { useEffect, useMemo, useState } from "react"
import { BlinkEye } from "./BlinkEye"
import { COMMAND_REFERENCE, SKILL_GROUPS } from "./data"
import { Icon, type IconName } from "./icons"
import type { Audit, DesktopSettings, DesktopStatuses, FeatureStatus, ViewName } from "./types"

export function PageHeading({ title, subtitle, action }: { title: string; subtitle: string; action?: React.ReactNode }) {
  return <div className="page-heading">
    <div><h1>{title}</h1><p className="page-subtitle">{subtitle}</p></div>
    {action}
  </div>
}

export function StatusPill({ status }: { status: FeatureStatus }) {
  return <span className={`status-pill ${status.tone}`}><span className="status-dot" />{status.label}</span>
}

export function routeLabel(audit: Audit) {
  if (audit.path === "fast") return "Deterministic"
  if (audit.path === "claude") return audit.model ? `Claude · ${audit.model.replace(/^claude-/, "")}` : "Claude"
  if (audit.path === "ignored") return "Ignored"
  return "No route"
}

export function formatMs(value?: number) {
  if (value === undefined || !Number.isFinite(value)) return "—"
  if (value < 1000) return `${Math.round(value)} ms`
  return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)} s`
}

export function formatCost(audit: Audit) {
  if (audit.costUsd !== undefined) return `$${audit.costUsd.toFixed(audit.costUsd > 0 && audit.costUsd < 0.01 ? 4 : 2)}`
  return audit.path === "fast" ? "$0.00" : "—"
}

export function ActivityRow({ audit, detailed = false }: { audit: Audit; detailed?: boolean }) {
  const icon: IconName = audit.ok ? audit.path === "fast" ? "spark" : "models" : "help"
  const body = <>
    <div className={`activity-icon ${audit.ok ? "" : "error"}`}><Icon name={icon} size={16} /></div>
    <div className="activity-main">
      <div className="activity-command">{audit.text}</div>
      <div className="activity-meta">{routeLabel(audit)} · {audit.input === "voice" ? "Voice" : "Typed"}{audit.sample ? " · Sample" : ""}</div>
    </div>
    <div className="activity-time num">{formatMs(audit.t?.actionsDoneMs)}<small className={audit.ok ? "positive" : "negative"}>{audit.ok ? "Completed" : "Needs attention"}</small></div>
  </>
  if (!detailed) return <div className="activity-row">{body}</div>
  return <details className="audit-details">
    <summary className="activity-row">{body}<span className="sr-only">Show command details</span></summary>
    <div className="audit-body">
      <dl className="audit-facts">
        <div><dt>Transcript</dt><dd>{audit.text}</dd></div>
        <div><dt>Outcome</dt><dd>{audit.result ?? (audit.ok ? "Completed without a textual result" : "No result reported")}</dd></div>
        <div><dt>Route</dt><dd>{routeLabel(audit)}</dd></div>
        <div><dt>Total action time</dt><dd className="num">{formatMs(audit.t?.actionsDoneMs)}</dd></div>
        <div><dt>After speech</dt><dd className="num">{formatMs(audit.t?.afterStoppedMs)}</dd></div>
        <div><dt>Model cost</dt><dd className="num">{formatCost(audit)}</dd></div>
        <div><dt>Time</dt><dd>{new Date(audit.ts).toLocaleString()}</dd></div>
        <div><dt>Front app</dt><dd>{audit.frontApp ?? "—"}</dd></div>
      </dl>
      {audit.error && <div className="error-box" role="alert"><strong>Error</strong><p>{audit.error}</p></div>}
      {audit.steps?.length > 0 && <div className="step-list">
        <h3>Action steps</h3>
        {audit.steps.map((step, index) => <div className="step-row" key={`${step.at}-${step.action}-${index}`}>
          <span className={`step-state ${step.ok ? "positive" : "negative"}`}><Icon name={step.ok ? "check" : "help"} size={13} /></span>
          <div><strong>{step.action}</strong><span>{step.target || "No target recorded"}{step.route ? ` · ${step.route}` : ""}</span>{step.error && <small>{step.error}</small>}</div>
          <span className="num">{formatMs(step.ms)}</span>
        </div>)}
      </div>}
      {audit.sample && <p className="sample-note">Screenshot sample — not a live execution record.</p>}
    </div>
  </details>
}

export function EmptyActivity({ full = false }: { full?: boolean }) {
  return <div className={`empty-state ${full ? "large" : ""}`}>
    <span className="empty-icon"><Icon name="activity" size={22} /></span>
    <h3>No activity yet</h3>
    <p>Run a command in the Mac app. Its native audit event will appear here with the real route, timing and outcome.</p>
  </div>
}

export function ActivityView({ activities, notify }: { activities: Audit[]; notify: (message: string) => void }) {
  const [filter, setFilter] = useState<"all" | "fast" | "claude" | "errors">("all")
  const [query, setQuery] = useState("")
  const filtered = useMemo(() => activities.filter((audit) => {
    if (filter === "fast" && audit.path !== "fast") return false
    if (filter === "claude" && audit.path !== "claude") return false
    if (filter === "errors" && audit.ok) return false
    const haystack = `${audit.text} ${audit.result ?? ""} ${audit.error ?? ""} ${audit.frontApp ?? ""}`.toLowerCase()
    return haystack.includes(query.trim().toLowerCase())
  }), [activities, filter, query])

  const exportActivity = () => {
    const blob = new Blob([JSON.stringify(activities.map(({ sample, ...audit }) => ({ ...audit, ...(sample ? { sample: true } : {}) })), null, 2)], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = `blink-session-${new Date().toISOString().slice(0, 10)}.json`
    link.click()
    URL.revokeObjectURL(url)
    notify("Session activity exported")
  }

  return <>
    <PageHeading title="Activity" subtitle="The audit trail for this desktop session. Nothing is persisted by this interface."
      action={<button className="button secondary" type="button" onClick={exportActivity} disabled={!activities.length}><Icon name="download" size={16} />Export JSON</button>} />
    <section className="panel activity-workspace" aria-label="Session audit">
      <div className="activity-tools">
        <label className="search-field"><Icon name="search" size={17} /><span className="sr-only">Search activity</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search transcript, app or outcome" /></label>
        <div className="segmented" aria-label="Filter activity">
          {([["all", "All"], ["fast", "Local"], ["claude", "Claude"], ["errors", "Errors"]] as const).map(([value, label]) =>
            <button type="button" key={value} className={filter === value ? "selected" : ""} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}
        </div>
      </div>
      <div className="list-summary"><span>{filtered.length} {filtered.length === 1 ? "entry" : "entries"}</span>{activities.length > 0 && <span>Newest first · select a row for details</span>}</div>
      <div className="audit-list">
        {filtered.map((audit, index) => <ActivityRow key={`${audit.ts}-${audit.text}-${index}`} audit={audit} detailed />)}
        {!filtered.length && (activities.length ? <div className="empty-state"><h3>No matching entries</h3><p>Try another search or filter.</p><button className="button secondary small" type="button" onClick={() => { setFilter("all"); setQuery("") }}>Reset filters</button></div> : <EmptyActivity full />)}
      </div>
    </section>
  </>
}

export function SkillsView({ onTry }: { onTry: (command: string) => void }) {
  return <>
    <PageHeading title="Skills" subtitle="Deterministic commands built into Blink today — direct actions, no model call required." />
    <div className="skill-grid">
      {SKILL_GROUPS.map((group, index) => <section className="panel skill-card" key={group.name}>
        <div className="skill-number num">{String(index + 1).padStart(2, "0")}</div>
        <h2>{group.name}</h2><p>{group.description}</p>
        <div className="skill-examples">{group.examples.map((command) => <button type="button" key={command} onClick={() => onTry(command)}><span>{command}</span><Icon name="arrow" size={15} /></button>)}</div>
      </section>)}
    </div>
    <section className="coming-panel">
      <span className="coming-icon"><Icon name="spark" size={24} /></span>
      <div><p className="eyebrow">On the roadmap</p><h2>Verified custom skills are coming next.</h2><p>Blink does not claim to learn skills from your activity. A future custom-skill system will need explicit creation and verification before anything appears here.</p></div>
      <span className="status-pill neutral">Not yet available</span>
    </section>
  </>
}

export function ModelsView({ statuses, native, onPermissions, onDownload, onSettings, onLogs, onUpdates }: {
  statuses: DesktopStatuses
  native: boolean
  onPermissions: () => void
  onDownload: () => void
  onSettings: () => void
  onLogs: () => void
  onUpdates: () => void
}) {
  return <>
    <PageHeading title="Models & privacy" subtitle="See what each engine does, what is available, and what can leave this Mac."
      action={<button className="button secondary" type="button" onClick={onUpdates}><Icon name="refresh" size={16} />Check updates</button>} />
    <div className="model-list">
      <section className="panel model-card">
        <div className="model-card-top"><span className="model-icon"><Icon name="mic" /></span><StatusPill status={statuses.speech} /></div>
        <p className="eyebrow">Included with macOS</p><h2>Apple speech</h2>
        <p>Streaming recognition for a selected language. Blink requests on-device recognition when the selected locale supports it.</p>
        <div className="model-detail">{statuses.speech.detail}</div>
        <button className="button secondary" type="button" onClick={onPermissions}><Icon name="shield" size={16} />Review permissions</button>
      </section>
      <section className="panel model-card">
        <div className="model-card-top"><span className="model-icon"><Icon name="globe" /></span><StatusPill status={statuses.whisper} /></div>
        <p className="eyebrow">Local multilingual speech</p><h2>Whisper Small</h2>
        <p>Automatic language detection through whisper.cpp. Audio and transcription stay on this Mac; the initial model download uses the network.</p>
        <div className="model-detail">{statuses.whisper.detail}</div>
        {statuses.whisper.progress !== undefined && <progress max="100" value={statuses.whisper.progress} aria-label={`Whisper download ${statuses.whisper.progress}%`} />}
        <button className="button primary" type="button" onClick={onDownload} disabled={statuses.whisper.tone === "busy"}><Icon name="download" size={16} />{statuses.whisper.tone === "busy" ? "Downloading…" : "Download Whisper"}</button>
      </section>
      <section className="panel model-card">
        <div className="model-card-top"><span className="model-icon"><Icon name="models" /></span><StatusPill status={statuses.claude} /></div>
        <p className="eyebrow">Optional full engine</p><h2>Claude</h2>
        <p>Handles requests that need reasoning. Quick jobs use the configured fast model; planning, writing and diagrams can use a stronger model.</p>
        <div className="model-detail">{statuses.claude.detail}</div>
        <button className="button secondary" type="button" onClick={onSettings}><Icon name="key" size={16} />Configure full engine</button>
      </section>
    </div>
    <section className="privacy-band">
      <div><p className="eyebrow">The important distinction</p><h2>Local routing does not mean every request stays local.</h2></div>
      <div className="privacy-copy"><p>Built-in commands need no model inference, but opening a website still contacts that site. With Claude enabled, Blink can send your command, app names, tab titles, page or window text, and window screenshots to Anthropic.</p><p>Native audit logs can contain sensitive text. This desktop session list is only in memory; opening logs reveals the separate native request history.</p><button className="text-link" type="button" onClick={onLogs}>Open native logs <Icon name="arrow" size={15} /></button></div>
    </section>
    {!native && <p className="footnote">Browser preview: model installation and native logs require the Mac app. No availability is inferred from this page.</p>}
  </>
}

export function SettingsView({ settings, native, onSave, onPermissions }: {
  settings: DesktopSettings
  native: boolean
  onSave: (settings: DesktopSettings, apiKey: string, restart: boolean) => void
  onPermissions: () => void
}) {
  const [draft, setDraft] = useState(settings)
  const [apiKey, setApiKey] = useState("")
  useEffect(() => setDraft(settings), [settings])
  const update = <K extends keyof DesktopSettings>(key: K, value: DesktopSettings[K]) => setDraft((current) => ({ ...current, [key]: value }))
  const submit = (restart: boolean) => { onSave(draft, apiKey, restart); setApiKey("") }

  return <>
    <PageHeading title="Settings" subtitle="Voice, privacy and full-engine controls for this Mac." action={<button className="button secondary" type="button" onClick={onPermissions}><Icon name="shield" size={16} />Permissions</button>} />
    <form className="settings-form" onSubmit={(event) => { event.preventDefault(); submit(false) }}>
      <section className="panel settings-section">
        <div className="settings-intro"><span className="model-icon"><Icon name="mic" /></span><div><h2>Listening</h2><p>Choose when Blink captures speech and which recognition engine it uses.</p></div></div>
        <div className="field-grid">
          <label className="field"><span>Listening mode</span><select value={draft.BLINK_MODE} onChange={(event) => update("BLINK_MODE", event.target.value as DesktopSettings["BLINK_MODE"])}><option value="ptt">Push to talk</option><option value="wake">Wake word (“Blink, …”)</option><option value="always">Always listening</option></select><small>Push to talk captures only while the key is held.</small></label>
          <label className="field"><span>Push-to-talk key</span><select value={draft.BLINK_PTT_KEYCODE} disabled={draft.BLINK_MODE !== "ptt"} onChange={(event) => update("BLINK_PTT_KEYCODE", event.target.value as DesktopSettings["BLINK_PTT_KEYCODE"])}><option value="61">Right Option</option><option value="54">Right Command</option><option value="62">Right Control</option><option value="63">Fn</option></select><small>Global capture remains owned by the native app.</small></label>
          <label className="field"><span>Speech engine</span><select value={draft.BLINK_STT} onChange={(event) => update("BLINK_STT", event.target.value as DesktopSettings["BLINK_STT"])}><option value="apple">Apple speech</option><option value="whisper">Whisper · any language</option></select><small>Whisper requires its local model and whisper.cpp.</small></label>
          <label className="field"><span>Apple speech locale</span><input value={draft.BLINK_LOCALE} disabled={draft.BLINK_STT !== "apple"} onChange={(event) => update("BLINK_LOCALE", event.target.value)} placeholder="en-US" autoComplete="off" /><small>Use a locale identifier such as en-US, hi-IN or es-ES.</small></label>
        </div>
      </section>
      <section className="panel settings-section">
        <div className="settings-intro"><span className="model-icon"><Icon name="lock" /></span><div><h2>Private apps & shell</h2><p>Restrict where Blink can act. Safety checks cannot guarantee every action is safe.</p></div></div>
        <label className="field"><span>Private apps</span><textarea rows={3} value={draft.BLINK_PRIVATE_APPS} onChange={(event) => update("BLINK_PRIVATE_APPS", event.target.value)} /><small>Comma-separated app names Blink must never open unless you explicitly name them.</small></label>
        <label className="toggle-row"><span><strong>Allow shell commands through AppleScript</strong><small>Off by default. Enable only if you understand the additional risk.</small></span><input type="checkbox" role="switch" checked={draft.BLINK_ALLOW_SHELL === "1"} onChange={(event) => update("BLINK_ALLOW_SHELL", event.target.checked ? "1" : "0")} /></label>
      </section>
      <section className="panel settings-section">
        <div className="settings-intro"><span className="model-icon"><Icon name="key" /></span><div><h2>Claude full engine</h2><p>An API key is optional. Built-in deterministic commands work without one.</p></div></div>
        <label className="field"><span>Anthropic API key</span><input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={settings.hasApiKey ? "Saved key unchanged — enter a replacement" : "Leave blank to keep the current key"} autoComplete="new-password" /><small>The existing secret is never read or displayed. In the Mac app, save the key to macOS Keychain; browser demo settings never persist this field.</small></label>
      </section>
      <div className="settings-actions"><p>{native ? "Save through the native bridge. Restart to apply speech and routing changes." : "Browser preview saves non-secret settings in this browser only."}</p><div><button className="button secondary" type="submit">Save settings</button><button className="button primary" type="button" onClick={() => submit(true)}><Icon name="refresh" size={16} />Save & restart</button></div></div>
    </form>
  </>
}

export function HelpView({ onTry, onPermissions, onUpdates, setView }: { onTry: (command: string) => void; onPermissions: () => void; onUpdates: () => void; setView: (view: ViewName) => void }) {
  return <>
    <PageHeading title="Help & commands" subtitle="A practical guide to talking to Blink, staying in control, and understanding your data." />
    <section className="help-hero">
      <div><p className="eyebrow">Meet Blink</p><h2>Say it naturally.<br />Watch what happens.</h2><p>Hold <kbd>Right Option</kbd>, speak, then release. The live island shows your transcript, the route and the result. Say “stop” to interrupt.</p><button className="button ink" type="button" onClick={() => onTry("Go back to the GitHub tab")}>Try a command <Icon name="arrow" size={16} /></button></div>
      <div className="help-eye-wrap"><BlinkEye /></div>
    </section>
    <section className="help-section"><div className="section-heading"><p className="eyebrow">Reference</p><h2>Commands that work today</h2><p>Select any example to place it in the typed command field.</p></div>
      <div className="command-reference">{COMMAND_REFERENCE.map((section) => <div className="reference-group" key={section.group}><h3>{section.group}</h3>{section.commands.map((command) => <button type="button" key={command} onClick={() => onTry(command)}>{command}<Icon name="arrow" size={14} /></button>)}</div>)}</div>
    </section>
    <section className="help-section data-flow"><div className="section-heading"><p className="eyebrow">Privacy & data flow</p><h2>Know the route your words take.</h2></div>
      <ol className="flow-list">
        <li><span>01</span><div><h3>Speech becomes text</h3><p>Apple speech uses on-device recognition when supported. Whisper runs locally after its one-time model download. Browser speech preview follows your browser’s own speech privacy policy.</p></div></li>
        <li><span>02</span><div><h3>Blink tries a deterministic route</h3><p>Built-in commands map directly to native actions with no model call. Websites you open still receive their normal network requests.</p></div></li>
        <li><span>03</span><div><h3>Claude is optional</h3><p>If enabled and needed, command text and relevant app, page, accessibility or screenshot context can go to Anthropic. An MCP client may send tool results to its own model.</p></div></li>
        <li><span>04</span><div><h3>You remain in control</h3><p>Recognized sends, deletions and quits ask for confirmation. Detected payments stay manual. Keep watching: accessibility labels and safety heuristics have limits.</p></div></li>
      </ol>
    </section>
    <section className="support-strip"><div><h2>Something not right?</h2><p>Check macOS access, install updates, or review model status.</p></div><div><button className="button secondary" type="button" onClick={onPermissions}>Open permissions</button><button className="button secondary" type="button" onClick={() => setView("Models")}>Model status</button><button className="button primary" type="button" onClick={onUpdates}>Check updates</button></div></section>
    <footer className="about-footer"><span>Blink 0.2 · Open-source computer use for macOS</span><a href="https://github.com/abhinv98/blink" target="_blank" rel="noreferrer">GitHub <Icon name="external" size={13} /></a><a href="https://use2blink.dev/macos-voice-commands/" target="_blank" rel="noreferrer">Full command guide <Icon name="external" size={13} /></a></footer>
  </>
}
