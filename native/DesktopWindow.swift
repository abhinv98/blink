#if BLINK_APP_SHELL
import Cocoa
import WebKit
import ApplicationServices
import AVFoundation
import Speech

private final class WeakScriptHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(controller, didReceive: message)
    }
}

final class DesktopWindow: NSObject, WKScriptMessageHandler, WKNavigationDelegate, NSWindowDelegate {
    static let forwardedEvents: Set<String> = [
        "speech_start", "partial", "final", "hold", "listening", "ptt_down", "ptt_up", "ptt_empty", "ptt_audio",
        "no_mic", "audio_error", "audio_restart", "mic_connected", "mic_lost", "desktop_input",
    ]

    private var window: NSWindow!
    private var web: WKWebView!
    private var loaded = false
    private var pending: [String] = []
    private let downloader = WhisperDownloader()
    var onRestart: (() -> Void)?

    override init() {
        super.init()
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.add(WeakScriptHandler(self), name: "blink")
        let bootstrap = WKUserScript(source: """
        window.blinkDesktop = window.blinkDesktop || {};
        window.blinkDesktop.send = (action, payload) =>
          window.webkit.messageHandlers.blink.postMessage(JSON.stringify({ action, payload }));
        window.__blinkDesktopQueue = window.__blinkDesktopQueue || [];
        window.__blinkDesktopDrain = window.setInterval(() => {
          const receive = window.blinkDesktop && window.blinkDesktop.receive;
          const queue = window.__blinkDesktopQueue;
          if (typeof receive !== "function" || !queue.length) return;
          window.__blinkDesktopQueue = [];
          for (const [name, data] of queue) receive(name, data);
        }, 100);
        """, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        configuration.userContentController.addUserScript(bootstrap)
        web = WKWebView(frame: .zero, configuration: configuration)
        web.navigationDelegate = self
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 860),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "Blink"
        window.minSize = NSSize(width: 960, height: 700)
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.contentView = web
        window.center()
    }

    func load(_ url: URL) {
        guard FileManager.default.fileExists(atPath: url.path) else {
            log("desktop: \(url.path) is missing, run the UI build")
            return
        }
        web.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
    }

    func show(section: String) {
        window.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
        receive("navigate", data: ["section": section])
    }

    func shutdown() {
        downloader.cancel()
        pending.removeAll()
        web.evaluateJavaScript("window.clearInterval(window.__blinkDesktopDrain)")
        web.configuration.userContentController.removeScriptMessageHandler(forName: "blink")
    }

    deinit {
        web?.configuration.userContentController.removeScriptMessageHandler(forName: "blink")
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        sender.orderOut(nil) // Blink's overlay and speech remain active; the Dock icon reopens this window.
        return false
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded = true
        for javascript in pending { web.evaluateJavaScript(javascript) }
        pending.removeAll()
        sendInitialState()
    }

    private func sendInitialState() {
        var settings = SettingsStore.current()
        settings["hasApiKey"] = KeychainStore.apiKey() != nil
        receive("settings", data: settings)
        let whisperInstalled = FileManager.default.fileExists(atPath: BlinkPaths.support.appendingPathComponent("models/ggml-small-q5_1.bin").path)
        let accessibility = AXIsProcessTrusted()
        receive("status", data: [
            "speech": ["tone": "neutral", "label": "Starting", "detail": "Starting Apple speech recognition"],
            "whisper": [
                "tone": whisperInstalled ? "ready" : "neutral",
                "label": whisperInstalled ? "Installed" : "Not installed",
                "detail": whisperInstalled ? "Whisper Small · ready on this Mac" : "Small · approximately 180 MB",
            ],
            "claude": [
                "tone": KeychainStore.apiKey() != nil ? "ready" : "neutral",
                "label": KeychainStore.apiKey() != nil ? "Key saved" : "Optional",
                "detail": KeychainStore.apiKey() != nil ? "Claude full engine · key in macOS Keychain" : "Built-in commands need no API key",
            ],
            "permissions": [
                "tone": accessibility ? "ready" : "neutral",
                "label": accessibility ? "Enabled" : "Review needed",
                "detail": accessibility ? "Accessibility enabled" : "Accessibility not enabled",
            ],
        ])
        receive("openPermissions", data: [
            "accessibility": accessibility,
            "microphone": AVCaptureDevice.authorizationStatus(for: .audio).rawValue,
            "speech": SFSpeechRecognizer.authorizationStatus().rawValue,
        ])
    }

    // Every native-to-UI message goes through the same receive(name, data) contract.
    func receive(_ name: String, data: Any) {
        if !Thread.isMainThread {
            DispatchQueue.main.async { self.receive(name, data: data) }
            return
        }
        let envelope: [String: Any] = ["name": name, "data": data]
        guard JSONSerialization.isValidJSONObject(envelope),
              let encoded = try? JSONSerialization.data(withJSONObject: envelope),
              let json = String(data: encoded, encoding: .utf8) else { return }
        let javascript = """
        (() => {
          const message = \(json);
          if (window.blinkDesktop && typeof window.blinkDesktop.receive === "function") {
            window.blinkDesktop.receive(message.name, message.data);
          } else {
            (window.__blinkDesktopQueue = window.__blinkDesktopQueue || []).push([message.name, message.data]);
          }
        })();
        """
        if loaded { web.evaluateJavaScript(javascript) }
        else {
            pending.append(javascript)
            if pending.count > 200 { pending.removeFirst() }
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        var object: [String: Any]?
        if let dictionary = message.body as? [String: Any] { object = dictionary }
        else if let string = message.body as? String, let data = string.data(using: .utf8) {
            object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        }
        guard let object, let action = object["action"] as? String else {
            receive("error", data: ["ok": false, "error": "Expected a JSON object with an action"])
            return
        }
        let payload = object["payload"] as? [String: Any] ?? object
        switch action {
        case "runCommand": runCommand(payload)
        case "openPermissions": openPermissions(payload)
        case "saveSettings": saveSettings(object, payload: payload)
        case "downloadWhisper": downloadWhisper()
        case "openLogs": openLogs()
        case "checkUpdates": checkUpdates()
        case "restartApp": restartApp()
        case "startListening": startListening()
        case "stopListening": stopListening()
        default: fail(action, "Unknown desktop action")
        }
    }

    private func reply(_ action: String, _ extra: [String: Any] = [:]) {
        var data = extra
        data["ok"] = true
        receive(action, data: data)
    }

    private func fail(_ action: String, _ message: String) {
        receive(action, data: ["ok": false, "error": message])
        receive("error", data: ["action": action, "ok": false, "error": message])
    }

    private func runCommand(_ payload: [String: Any]) {
        guard orchestratorReady else {
            fail("runCommand", "Blink is still starting. Try again when the orchestrator is ready.")
            return
        }
        guard let text = (payload["text"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else {
            fail("runCommand", "Command text is required")
            return
        }
        emit(["event": "desktop_input", "text": text, "t": nowMs()])
        reply("runCommand")
    }

    private func openPermissions(_ payload: [String: Any]) {
        let kind = (payload["kind"] as? String ?? "accessibility").lowercased()
        let request = payload["request"] as? Bool ?? false
        if request && kind == "microphone" {
            AVCaptureDevice.requestAccess(for: .audio) { _ in
                DispatchQueue.main.async { self.openPermissionPane(kind) }
            }
        } else if request && (kind == "speech" || kind == "speechrecognition") {
            SFSpeechRecognizer.requestAuthorization { _ in
                DispatchQueue.main.async { self.openPermissionPane(kind) }
            }
        } else {
            if request && kind == "accessibility" {
                _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue(): true] as CFDictionary)
            }
            openPermissionPane(kind)
        }
    }

    private func openPermissionPane(_ kind: String) {
        let pane: String
        switch kind {
        case "microphone": pane = "Privacy_Microphone"
        case "speech", "speechrecognition": pane = "Privacy_SpeechRecognition"
        case "screen", "screenrecording": pane = "Privacy_ScreenCapture"
        default: pane = "Privacy_Accessibility"
        }
        let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(pane)")!
        let opened = NSWorkspace.shared.open(url)
        reply("openPermissions", [
            "opened": opened,
            "accessibility": AXIsProcessTrusted(),
            "microphone": AVCaptureDevice.authorizationStatus(for: .audio).rawValue,
            "speech": SFSpeechRecognizer.authorizationStatus().rawValue,
        ])
    }

    private func saveSettings(_ object: [String: Any], payload: [String: Any]) {
        var settings = (payload["settings"] as? [String: Any]) ?? (object["settings"] as? [String: Any])
        if settings == nil {
            settings = payload.filter { $0.key != "action" && $0.key != "payload" }
        }
        guard let settings else { fail("saveSettings", "Settings must be a JSON object"); return }
        DispatchQueue.global(qos: .utility).async {
            do {
                try SettingsStore.save(settings)
                DispatchQueue.main.async {
                    self.reply("saveSettings")
                    self.receive("settings_saved", data: ["ok": true])
                }
            } catch {
                // Never include the settings object or its values in an error/log.
                DispatchQueue.main.async { self.fail("saveSettings", error.localizedDescription) }
            }
        }
    }

    private func downloadWhisper() {
        downloader.start(progress: { [weak self] event in
            guard let self else { return }
            self.receive("downloadWhisperProgress", data: event)
            let stage = event["stage"] as? String ?? "downloading"
            let fraction = event["fraction"] as? Double ?? (["complete", "verifying"].contains(stage) ? 1 : 0)
            let detail = stage == "verifying" ? "Verifying the official checksum" : stage == "metadata" ? "Reading official model metadata" : "Downloading Whisper Small"
            self.receive("download_progress", data: ["progress": Int((fraction * 100).rounded()), "detail": detail, "stage": stage])
        }, completion: { [weak self] url, error in
            if let error { self?.fail("downloadWhisper", error) }
            else {
                self?.reply("downloadWhisper", ["path": url?.path ?? ""])
                self?.receive("download_complete", data: ["ok": true, "path": url?.path ?? ""])
            }
        })
    }

    private func openLogs() {
        do {
            try FileManager.default.createDirectory(at: BlinkPaths.logs, withIntermediateDirectories: true)
            let opened = NSWorkspace.shared.open(BlinkPaths.logs)
            reply("openLogs", ["opened": opened, "path": BlinkPaths.logs.path])
        } catch {
            fail("openLogs", error.localizedDescription)
        }
    }

    func checkUpdates() {
        let url = URL(string: "https://github.com/abhinv98/blink/releases")!
        let opened = NSWorkspace.shared.open(url)
        reply("checkUpdates", ["opened": opened, "url": url.absoluteString])
        receive("update_status", data: ["ok": opened, "message": opened ? "Opening Blink releases" : "Could not open Blink releases"])
    }

    private func restartApp() {
        guard BlinkPaths.isPackaged, let onRestart else {
            fail("restartApp", "Restart is available in Blink.app, not the development process")
            return
        }
        reply("restartApp")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15, execute: onRestart)
    }

    private func startListening() {
        guard let listener, listener.mode == "ptt", listener.running else {
            fail("startListening", "Push-to-talk is not running. Start the native listener in ptt mode first.")
            return
        }
        if !listener.pttActive { listener.pttDown() }
        reply("startListening", ["listening": listener.pttActive])
    }

    private func stopListening() {
        guard let listener, listener.mode == "ptt" else {
            fail("stopListening", "No push-to-talk listener is available to stop.")
            return
        }
        if listener.pttActive { listener.pttUp() }
        reply("stopListening", ["listening": listener.pttActive])
    }
}
#endif
