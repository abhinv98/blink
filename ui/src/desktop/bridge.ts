import { useEffect } from "react"
import type { DesktopEventListener, DesktopSettings } from "./types"

type NativeMessage = { action: string } & Record<string, unknown>

function post(message: NativeMessage): boolean {
  const handler = window.webkit?.messageHandlers?.blink
  if (!handler) return false
  handler.postMessage(message)
  return true
}

/** The only messages sent to Swift. Every method returns false in a normal browser. */
export const nativeBridge = {
  get available() { return Boolean(window.webkit?.messageHandlers?.blink) },
  runCommand(text: string) { return post({ action: "runCommand", text }) },
  startListening() { return post({ action: "startListening" }) },
  stopListening() { return post({ action: "stopListening" }) },
  openPermissions() { return post({ action: "openPermissions" }) },
  saveSettings(settings: Partial<DesktopSettings> & { ANTHROPIC_API_KEY?: string }) {
    return post({ action: "saveSettings", settings })
  },
  downloadWhisper() { return post({ action: "downloadWhisper" }) },
  openLogs() { return post({ action: "openLogs" }) },
  checkUpdates() { return post({ action: "checkUpdates" }) },
  restartApp() { return post({ action: "restartApp" }) },
}

/**
 * Swift can call either window.blinkDesktop.receive(name, data) or
 * window.blinkDesktop.onEvent(name, data). Other code can use subscribe().
 */
export function useDesktopEvents(listener: DesktopEventListener) {
  useEffect(() => {
    const listeners = new Set<DesktopEventListener>([listener])
    const receive: DesktopEventListener = (name, data) => {
      for (const callback of listeners) callback(name, data)
    }
    const previous = window.blinkDesktop
    window.blinkDesktop = {
      ...previous,
      receive,
      onEvent: receive,
      subscribe(callback) {
        listeners.add(callback)
        return () => listeners.delete(callback)
      },
    }
    return () => {
      listeners.clear()
      if (previous) window.blinkDesktop = previous
      else delete (window as unknown as { blinkDesktop?: unknown }).blinkDesktop
    }
  }, [listener])
}
