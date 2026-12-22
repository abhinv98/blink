// blinkd — the native half of Blink.
// One process: on-device speech-to-text, a click-through overlay (live transcript + ghost cursors),
// and Mac control through Accessibility and per-app keyboard events, so actions don't need the real cursor.
// Protocol: JSON lines. Development uses stdin/stdout; Blink.app uses its private Unix socket with the same messages.
import Cocoa
import ApplicationServices
import Speech
import AVFoundation
import WebKit

// The existing two-file development build needs no flags. App builds also compile the *Shell/Desktop/Transport
// files with -D BLINK_APP_SHELL; keeping that boundary preserves the original stdio-only development executable.

// MARK: - IO

let outLock = NSLock()
func emit(_ obj: [String: Any]) {
    #if BLINK_APP_SHELL
    nativeTransport?.send(obj)
    if let event = obj["event"] as? String {
        if event == "desktop_event", let name = obj["name"] as? String {
            desktop?.receive(name, data: obj["data"] ?? [:])
        } else if DesktopWindow.forwardedEvents.contains(event) {
            var data = obj; data.removeValue(forKey: "event")
            desktop?.receive(event, data: data)
        }
    }
    #else
    guard let data = try? JSONSerialization.data(withJSONObject: obj) else { return }
    outLock.lock(); defer { outLock.unlock() }
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([0x0A]))
    #endif
}
func nowMs() -> Double { Date().timeIntervalSince1970 * 1000 }
func log(_ s: String) { FileHandle.standardError.write((s + "\n").data(using: .utf8)!) }

// MARK: - Overlay
// A click-through window over the whole screen showing native/overlay.html (built from ui/): the island with what
// Blink heard and is doing, ghost cursors, highlight boxes. Calls made before the page has loaded are queued.

final class Overlay: NSObject, WKNavigationDelegate {
    var window: NSWindow!
    let web: WKWebView
    var loaded = false
    var queue: [String] = []
    let screenFrame: NSRect

    override init() {
        screenFrame = NSScreen.main?.frame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        web = WKWebView(frame: NSRect(origin: .zero, size: screenFrame.size))
        super.init()
        window = NSWindow(contentRect: screenFrame, styleMask: .borderless, backing: .buffered, defer: false)
        window.isOpaque = false
        window.backgroundColor = .clear
        window.level = .screenSaver
        window.ignoresMouseEvents = true
        window.hasShadow = false
        window.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
        web.setValue(false, forKey: "drawsBackground")
        web.navigationDelegate = self
        window.contentView = web
        #if BLINK_APP_SHELL
        let page = BlinkPaths.overlay()
        #else
        let exe = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
        let page: URL? = exe.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("native/overlay.html")
        #endif
        if let page, FileManager.default.fileExists(atPath: page.path) { web.loadFileURL(page, allowingReadAccessTo: page.deletingLastPathComponent()) }
        else { log("overlay: \(page?.path ?? "unknown") is missing, run npm run build:ui") }
        window.orderFrontRegardless()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded = true
        for js in queue { web.evaluateJavaScript(js) }
        queue.removeAll()
    }

    private func call(_ fn: String, _ arg: Any) {
        guard let data = try? JSONSerialization.data(withJSONObject: [arg], options: [.fragmentsAllowed]),
              let json = String(data: data, encoding: .utf8) else { return }
        // the page may still be starting up: calls wait in window.__blinkQueue until it is ready
        let js = "window.blink ? window.blink.\(fn)(...\(json)) : (window.__blinkQueue = window.__blinkQueue || []).push([\"\(fn)\", \(json)])"
        if loaded { web.evaluateJavaScript(js) } else { queue.append(js) }
    }

    func setHud(_ text: String, state: String) { call("hud", ["text": text, "state": state]) }
    func draw(_ msg: [String: Any]) { call("draw", msg.filter { $0.key != "id" && $0.key != "cmd" }) }
    func level(_ v: Float) { if loaded { call("level", Double(v)) } }

    // r in Accessibility coordinates (top-left origin, points), as the page uses.
    func highlight(_ r: CGRect, label: String, color: NSColor) {
        call("highlight", ["x": r.minX, "y": r.minY, "w": r.width, "h": r.height, "label": label])
    }

    func ghost(_ name: String, x: CGFloat, y: CGFloat, color: NSColor, label: String) {
        call("ghost", ["name": name, "x": x, "y": y, "label": label, "color": hex(color)])
    }

    private func hex(_ c: NSColor) -> String {
        let s = c.usingColorSpace(.sRGB) ?? c
        return String(format: "#%02x%02x%02x", Int(s.redComponent * 255), Int(s.greenComponent * 255), Int(s.blueComponent * 255))
    }
}

// MARK: - Speech (on-device, streaming)
// Modes: "ptt" listens only while the push-to-talk key is held and finishes on release (exact, no silence wait);
// "always" and "wake" listen all the time and finish after real silence. Apple's recogniser marks a result final at
// every short pause, so finished segments are joined into one utterance instead of each becoming a command.

final class Listener {
    let recognizer: SFSpeechRecognizer?
    // Microphone through a capture session, not AVAudioEngine: the engine ties input to the speaker output, and a Bluetooth
    // headset switching to its call microphone changes both and stops the engine over and over.
    let session = AVCaptureSession()
    let audioOut = AVCaptureAudioDataOutput()
    let audioQueue = DispatchQueue(label: "blink.audio", qos: .userInteractive)
    var sink: AudioSink?
    var micName = "unknown"
    var runtimeObserver: NSObjectProtocol?
    var request: SFSpeechAudioBufferRecognitionRequest?
    var task: SFSpeechRecognitionTask?
    var requestStarted: Double = 0
    let lock = NSLock()
    var committed = ""      // finished segments of the current utterance
    var lastText = ""       // the segment being heard now
    var lastChange: Double = 0 // when the words last changed
    var utteranceStart: Double = 0
    var endTimer: DispatchWorkItem?
    var running = false
    var finished = true
    var extended = false
    var pttActive = false
    // Names the recogniser should favour (installed apps, Chrome profiles): it doesn't know "ecultify" or "Kiro".
    var hints: [String] = []
    let mode: String
    let silenceMs: Int
    var watchdog: Timer?
    var configObserver: NSObjectProtocol?
    var lastStart: Double = 0
    var restarting = false
    var pttBuffers = 0      // audio chunks received while the key was held
    var pttPeak: Float = 0  // loudest sample while the key was held (0…1)
    // A sentence that stops on one of these words is almost never finished ("open the…", "search for…").
    static let dangling: Set<String> = ["open", "close", "search", "find", "go", "play", "type", "show", "the", "a", "an", "to", "and",
        "for", "in", "on", "of", "my", "then", "with", "about", "called", "named", "into", "from", "at", "is", "what", "which", "how",
        "can", "could", "please", "also", "draw", "add", "make", "write", "reply", "send", "tell", "but", "or", "so", "if"]

    init(locale: String, silenceMs: Int, mode: String) {
        recognizer = SFSpeechRecognizer(locale: Locale(identifier: locale))
        self.silenceMs = silenceMs
        self.mode = mode
    }

    var full: String { [committed, lastText].filter { !$0.isEmpty }.joined(separator: " ") }

    var onDeviceOnly = false // Local Only: never Apple's server recognition
    func start(completion: @escaping (String?) -> Void) {
        SFSpeechRecognizer.requestAuthorization { status in
            guard status == .authorized else { completion("speech recognition not authorized (\(status.rawValue))"); return }
            if self.onDeviceOnly && self.recognizer?.supportsOnDeviceRecognition != true {
                completion("on-device speech recognition isn't available for \(self.recognizer?.locale.identifier ?? "this language"), and Local Only won't send audio to Apple. Use \"any language\" speech (whisper.cpp) in setup, or type")
                return
            }
            AVCaptureDevice.requestAccess(for: .audio) { granted in
                guard granted else { completion("microphone not authorized"); return }
                DispatchQueue.main.async {
                    self.watchDevices()
                    do { try self.startEngine(); completion(nil) }
                    catch {
                        // No microphone yet (headset off or disconnected): start as soon as one connects.
                        self.running = true
                        emit(["event": "no_mic", "error": "\(error.localizedDescription)"])
                        completion(nil)
                    }
                }
            }
        }
    }

    private func startEngine() throws {
        guard let rec = recognizer, rec.isAvailable else { throw NSError(domain: "blink", code: 1, userInfo: [NSLocalizedDescriptionKey: "recognizer unavailable for locale"]) }
        guard let device = AVCaptureDevice.default(for: .audio) else { throw NSError(domain: "blink", code: 2, userInfo: [NSLocalizedDescriptionKey: "no microphone"]) }
        micName = device.localizedName
        session.beginConfiguration()
        for i in session.inputs { session.removeInput(i) }
        let input = try AVCaptureDeviceInput(device: device)
        guard session.canAddInput(input) else { session.commitConfiguration(); throw NSError(domain: "blink", code: 3, userInfo: [NSLocalizedDescriptionKey: "can't use \(micName)"]) }
        session.addInput(input)
        if sink == nil {
            let s = AudioSink(); s.listener = self; sink = s
            audioOut.setSampleBufferDelegate(s, queue: audioQueue)
            if session.canAddOutput(audioOut) { session.addOutput(audioOut) }
        }
        session.commitConfiguration()
        audioQueue.async { self.session.startRunning() }
        running = true
        if mode != "ptt" { beginUtterance() }
        if runtimeObserver == nil { runtimeObserver = NotificationCenter.default.addObserver(forName: AVCaptureSession.runtimeErrorNotification, object: session, queue: .main) { [weak self] n in
            emit(["event": "audio_error", "error": "\((n.userInfo?[AVCaptureSessionErrorKey] as? NSError)?.localizedDescription ?? "capture error")"])
            self?.reconnect("capture error")
        } }
        watchdog?.invalidate()
        watchdog = Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] _ in
            guard let self, self.running else { return }
            if !self.session.isRunning && !self.session.inputs.isEmpty { self.reconnect("microphone stopped") }
            else if self.mode != "ptt" && self.full.isEmpty && nowMs() - self.requestStarted > 50_000 { self.newSegment() } // recogniser tasks go stale
        }
        emit(["event": "listening", "onDevice": rec.supportsOnDeviceRecognition, "locale": rec.locale.identifier, "mode": mode, "mic": micName])
    }

    var deviceObservers: [NSObjectProtocol] = []
    func watchDevices() {
        guard deviceObservers.isEmpty else { return }
        let nc = NotificationCenter.default
        deviceObservers.append(nc.addObserver(forName: AVCaptureDevice.wasConnectedNotification, object: nil, queue: .main) { [weak self] n in
            guard let self, let d = n.object as? AVCaptureDevice, d.hasMediaType(.audio) else { return }
            if !self.session.isRunning || self.session.inputs.isEmpty {
                do { try self.startEngine(); emit(["event": "mic_connected", "mic": d.localizedName]) } catch {}
            }
        })
        deviceObservers.append(nc.addObserver(forName: AVCaptureDevice.wasDisconnectedNotification, object: nil, queue: .main) { [weak self] n in
            guard let self, let d = n.object as? AVCaptureDevice, d.hasMediaType(.audio), d.localizedName == self.micName else { return }
            emit(["event": "mic_lost", "mic": d.localizedName])
            // fall back to whatever microphone is left, if any
            if AVCaptureDevice.default(for: .audio) != nil { do { try self.startEngine() } catch {} }
        })
    }

    func reconnect(_ why: String) {
        guard running, !restarting else { return }
        restarting = true
        audioQueue.async {
            self.session.stopRunning()
            self.session.startRunning()
            DispatchQueue.main.async {
                self.restarting = false
                emit(["event": "audio_restart", "reason": why, "mic": self.micName])
                if self.pttActive { self.newSegment() }
            }
        }
    }

    // Called on the audio queue for every chunk the microphone delivers.
    var lastLevelSent: Double = 0
    func onAudio(_ sb: CMSampleBuffer, level: Float?) {
        lock.lock(); let r = request; let talking = pttActive; lock.unlock()
        r?.appendAudioSampleBuffer(sb)
        if talking {
            pttBuffers += 1
            if let level {
                pttPeak = max(pttPeak, level)
                let now = nowMs()
                if now - lastLevelSent > 60 { lastLevelSent = now; DispatchQueue.main.async { overlay.level(level) } } // the island's level bars
            }
        }
    }

    func stop() {
        running = false
        watchdog?.invalidate()
        audioQueue.async { self.session.stopRunning() }
        lock.lock(); request?.endAudio(); task?.cancel(); request = nil; task = nil; lock.unlock()
    }

    // MARK: push-to-talk
    // "Any language" mode (BLINK_STT=whisper): the key records clean 16 kHz audio for Whisper, which detects the
    // language itself. Apple's recogniser only follows the one language it was set to.
    var whisper = ProcessInfo.processInfo.environment["BLINK_STT"] == "whisper"
    var recorder: AVAudioRecorder?
    var recordStart: Double = 0

    func pttDown() {
        guard running, !pttActive else { return }
        pttBuffers = 0; pttPeak = 0
        pttActive = true
        if whisper {
            let url = URL(fileURLWithPath: NSTemporaryDirectory() + "blink-ptt.wav")
            let settings: [String: Any] = [AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16000, AVNumberOfChannelsKey: 1,
                                           AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false]
            recorder = try? AVAudioRecorder(url: url, settings: settings)
            recorder?.record()
            recordStart = nowMs()
            emit(["event": "ptt_down", "t": nowMs()])
            return
        }
        beginUtterance()
        emit(["event": "ptt_down", "t": nowMs()])
    }

    func pttUp() {
        guard pttActive else { return }
        pttActive = false
        let mic = AVCaptureDevice.default(for: .audio)?.localizedName ?? "unknown"
        emit(["event": "ptt_up", "t": nowMs(), "buffers": pttBuffers, "peak": Double(pttPeak), "mic": mic, "engineRunning": session.isRunning])
        if whisper, let rec = recorder {
            rec.stop(); recorder = nil
            let ms = nowMs() - recordStart
            if ms < 250 || pttPeak < 0.01 { emit(["event": "ptt_empty", "t": nowMs()]); return } // a tap, or silence
            emit(["event": "ptt_audio", "path": rec.url.path, "ms": Int(ms), "t": nowMs()])
            return
        }
        lock.lock(); let r = request; lock.unlock()
        r?.endAudio() // the recogniser now sends its final result for the last segment
        // Words that haven't changed for 150 ms are what you said: act now instead of waiting for the recogniser's final pass.
        if !full.isEmpty && nowMs() - lastChange > 150 { finishUtterance(); return }
        let item = DispatchWorkItem { [weak self] in self?.finishUtterance() }
        endTimer?.cancel(); endTimer = item
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(450), execute: item)
    }

    // MARK: utterances and segments
    private func beginUtterance() {
        committed = ""; lastText = ""; utteranceStart = 0; finished = false; extended = false
        endTimer?.cancel()
        newSegment()
    }

    private func newSegment() {
        guard running, let rec = recognizer else { return }
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        if rec.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
        req.taskHint = .dictation
        req.addsPunctuation = false
        req.contextualStrings = hints
        lock.lock()
        request?.endAudio(); task?.cancel()
        request = req
        lock.unlock()
        lastText = ""
        requestStarted = nowMs()
        task = rec.recognitionTask(with: req) { [weak self] result, error in
            guard let self else { return }
            if let result {
                let text = result.bestTranscription.formattedString
                DispatchQueue.main.async { self.onResult(text, isFinal: result.isFinal, req: req) }
            } else if error != nil {
                DispatchQueue.main.async { if self.request === req { self.onResult(self.lastText, isFinal: true, req: req) } }
            }
        }
    }

    private func onResult(_ text: String, isFinal: Bool, req: SFSpeechAudioBufferRecognitionRequest) {
        guard request === req, !finished else { return }
        if !text.isEmpty {
            if utteranceStart == 0 { utteranceStart = nowMs(); emit(["event": "speech_start", "t": utteranceStart]) }
            if text != lastText { lastText = text; lastChange = nowMs(); emit(["event": "partial", "text": full, "t": nowMs()]) }
        }
        if isFinal {
            committed = full; lastText = ""
            if mode == "ptt" {
                if pttActive { newSegment() } else { finishUtterance() }
            } else {
                newSegment()
                if !committed.isEmpty { scheduleSilence() }
            }
            return
        }
        if mode != "ptt" && !text.isEmpty { scheduleSilence() }
    }

    private func scheduleSilence() {
        endTimer?.cancel()
        extended = false
        let item = DispatchWorkItem { [weak self] in self?.endOfSilence() }
        endTimer = item
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(silenceMs), execute: item)
    }

    private func endOfSilence() {
        let last = full.lowercased().split(separator: " ").last.map(String.init) ?? ""
        if !extended && Listener.dangling.contains(last) {
            // Probably mid-sentence: give the speaker more time once before finishing.
            extended = true
            emit(["event": "hold", "word": last, "t": nowMs()])
            let item = DispatchWorkItem { [weak self] in self?.finishUtterance() }
            endTimer = item
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(silenceMs + 1100), execute: item)
            return
        }
        finishUtterance()
    }

    private func finishUtterance() {
        guard !finished else { return }
        endTimer?.cancel()
        let text = full.trimmingCharacters(in: .whitespaces)
        finished = true
        if !text.isEmpty {
            emit(["event": "final", "text": text, "speechStart": utteranceStart, "t": nowMs(), "silenceMs": mode == "ptt" ? 0 : silenceMs, "ptt": mode == "ptt"])
        } else if mode == "ptt" {
            emit(["event": "ptt_empty", "t": nowMs()])
        }
        if mode == "ptt" {
            lock.lock(); request?.endAudio(); task?.cancel(); request = nil; task = nil; lock.unlock()
        } else {
            beginUtterance()
        }
    }
}

final class AudioSink: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate {
    weak var listener: Listener?
    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        // Peak level from the capture connection, in dB → 0…1
        let db = connection.audioChannels.first?.peakHoldLevel
        listener?.onAudio(sampleBuffer, level: db.map { powf(10, $0 / 20) })
    }
}

// Push-to-talk key: a modifier held down (default Right Option, keycode 61). Device masks tell left and right apart.
var pttKeyCode = UInt16(ProcessInfo.processInfo.environment["BLINK_PTT_KEYCODE"] ?? "61") ?? 61
let pttMasks: [UInt16: UInt] = [63: 0x800000, 61: 0x40, 58: 0x20, 54: 0x10, 55: 0x08, 62: 0x2000, 59: 0x01, 60: 0x04, 56: 0x02]
let stopKey = StopKey.parse(ProcessInfo.processInfo.environment["BLINK_STOP_KEY"] ?? "ctrl+opt+escape")
let stopClock = StopClock()
let actingCommands: Set<String> = ["mouse", "type", "key", "press_text", "press", "set_value", "quit_app", "open_app", "open_url", "applescript", "tile", "show_desktop", "switch_tab"]
func stopped(_ msg: [String: Any]) -> Bool {
    guard let cmd = msg["cmd"] as? String, actingCommands.contains(cmd), let t = msg["_received"] as? Double else { return false }
    return stopClock.stopped(since: t)
}
func handleStopKey(_ e: NSEvent) {
    guard let k = stopKey, !e.isARepeat, k.matches(keyCode: e.keyCode, flags: e.modifierFlags) else { return }
    stopClock.stop(at: nowMs())
    emit(["event": "emergency_stop", "combo": k.combo])
}

func handleFlags(_ e: NSEvent) {
    guard e.keyCode == pttKeyCode, let l = listener, l.mode == "ptt" else { return }
    let down: Bool
    if e.keyCode == 63 { down = e.modifierFlags.contains(.function) }
    else if let mask = pttMasks[e.keyCode] { down = (e.modifierFlags.rawValue & mask) != 0 }
    else { down = !l.pttActive }
    if down { l.pttDown() } else { l.pttUp() }
}

// MARK: - Canvas (a full-screen live diagram the agent draws as you talk)

final class Canvas: NSObject, WKNavigationDelegate {
    var window: NSWindow?
    var web: WKWebView?
    var loaded = false

    // Builds the window and loads the page without showing it, so the first "open a canvas" is instant.
    func prepare(html: String) {
        if window == nil { build(html: html) }
    }

    func show(html: String) {
        prepare(html: html)
        window?.alphaValue = 0
        window?.orderFrontRegardless()
        NSAnimationContext.runAnimationGroup { ctx in ctx.duration = 0.2; window?.animator().alphaValue = 1 }
    }

    private func build(html: String) {
        do {
            let frame = NSScreen.main?.frame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
            let w = NSWindow(contentRect: frame, styleMask: .borderless, backing: .buffered, defer: false)
            w.level = .floating
            w.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            w.backgroundColor = NSColor(red: 0.04, green: 0.05, blue: 0.06, alpha: 1)
            let v = WKWebView(frame: frame)
            v.navigationDelegate = self
            v.setValue(false, forKey: "drawsBackground")
            w.contentView = v
            let url = URL(fileURLWithPath: html)
            v.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
            window = w; web = v
        }
    }

    func hide() {
        guard let w = window else { return }
        NSAnimationContext.runAnimationGroup({ ctx in ctx.duration = 0.15; w.animator().alphaValue = 0 }, completionHandler: { w.orderOut(nil) })
    }

    var visible: Bool { window?.isVisible == true && (window?.alphaValue ?? 0) > 0 }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loaded = true }

    func render(_ data: [String: Any], attempt: Int = 0, done: @escaping (Any?, String?) -> Void) {
        guard let web else { done(nil, "canvas is not open"); return }
        if !loaded {
            if attempt > 60 { done(nil, "canvas page did not load"); return }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { self.render(data, attempt: attempt + 1, done: done) }
            return
        }
        web.callAsyncJavaScript("return await window.blinkRender(data)", arguments: ["data": data], in: nil, in: .page) { result in
            switch result {
            case .success(let v): done(v, nil)
            case .failure(let e): done(nil, e.localizedDescription)
            }
        }
    }
}
let canvas = Canvas()

// MARK: - Accessibility

let refLock = NSLock()
var refs: [String: AXUIElement] = [:]
var refCounter = 0

func axAttr(_ el: AXUIElement, _ name: String) -> AnyObject? {
    var v: AnyObject?
    return AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success ? v : nil
}
func axString(_ el: AXUIElement, _ name: String) -> String? {
    guard let v = axAttr(el, name) else { return nil }
    if let s = v as? String { return s }
    if let n = v as? NSNumber { return n.stringValue }
    return nil
}
func axElement(_ el: AXUIElement, _ name: String) -> AXUIElement? {
    guard let v = axAttr(el, name), CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
    return (v as! AXUIElement)
}
func axFrame(_ el: AXUIElement) -> CGRect? {
    guard let pv = axAttr(el, kAXPositionAttribute), let sv = axAttr(el, kAXSizeAttribute) else { return nil }
    var p = CGPoint.zero, s = CGSize.zero
    AXValueGetValue(pv as! AXValue, .cgPoint, &p)
    AXValueGetValue(sv as! AXValue, .cgSize, &s)
    return CGRect(origin: p, size: s)
}

let appAliases: [String: String] = ["chrome": "google chrome", "vs code": "visual studio code", "vscode": "visual studio code",
    "settings": "system settings", "teams": "microsoft teams", "word": "microsoft word", "excel": "microsoft excel",
    "powerpoint": "microsoft powerpoint", "outlook": "microsoft outlook", "opera": "opera gx", "whatsapp": "whatsapp"]
func canonical(_ name: String) -> String { let n = name.lowercased().trimmingCharacters(in: .whitespaces); return appAliases[n] ?? n }

// Finds an installed app by name: exact, then prefix, then contains; shortest name wins ties.
func findAppURL(_ query: String) -> URL? {
    let q = canonical(query).replacingOccurrences(of: ".app", with: "")
    let dirs = ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities", NSHomeDirectory() + "/Applications"]
    var best: (url: URL, score: Int, len: Int)?
    for d in dirs {
        guard let items = try? FileManager.default.contentsOfDirectory(atPath: d) else { continue }
        for item in items where item.hasSuffix(".app") {
            let name = String(item.dropLast(4)).lowercased().replacingOccurrences(of: "\u{200e}", with: "")
            let score: Int? = name == q ? 0 : name.hasPrefix(q) ? 1 : name.contains(q) ? 2 : nil
            guard let sc = score else { continue }
            if best == nil || sc < best!.score || (sc == best!.score && name.count < best!.len) {
                best = (URL(fileURLWithPath: d).appendingPathComponent(item), sc, name.count)
            }
        }
    }
    return best?.url
}

func runningApp(_ query: Any?) -> NSRunningApplication? {
    let apps = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }
    if let pid = query as? Int { return apps.first { Int($0.processIdentifier) == pid } }
    guard let raw = query as? String, !raw.isEmpty else { return NSWorkspace.shared.frontmostApplication }
    let q = canonical(raw)
    return apps.first { ($0.localizedName ?? "").lowercased() == q }
        ?? apps.first { ($0.localizedName ?? "").lowercased().hasPrefix(q) }
        ?? apps.first { ($0.localizedName ?? "").lowercased().contains(q) }
        ?? apps.first { ($0.bundleIdentifier ?? "").lowercased().contains(q) }
}

let actionableRoles: Set<String> = ["AXButton", "AXTextField", "AXTextArea", "AXSearchField", "AXCheckBox", "AXRadioButton",
    "AXPopUpButton", "AXMenuButton", "AXLink", "AXTab", "AXComboBox", "AXMenuItem", "AXSlider", "AXCell", "AXRow", "AXDisclosureTriangle",
    "AXSecureTextField", "AXIncrementor", "AXSegmentedControl", "AXTabGroup"]

func prepared(_ app: NSRunningApplication) -> AXUIElement {
    let appEl = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(appEl, 0.4)
    // Chromium and Electron only build their tree when asked.
    AXUIElementSetAttributeValue(appEl, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    if isChromium(app) { AXUIElementSetAttributeValue(appEl, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue) }
    return appEl
}
func isChromium(_ app: NSRunningApplication) -> Bool {
    let b = (app.bundleIdentifier ?? "").lowercased()
    return ["chrome", "chromium", "opera", "brave", "edgemac", "vivaldi", "thebrowser", "comet"].contains { b.contains($0) }
}

// Readable text of the front window (page text in browsers), for "find" and "what does it say" requests.
var msg_retry_ok = true
func windowText(app: NSRunningApplication, maxChars: Int) -> [String: Any] {
    let t0 = nowMs()
    let appEl = prepared(app)
    guard let w = axElement(appEl, kAXFocusedWindowAttribute) ?? axElement(appEl, kAXMainWindowAttribute) else {
        return ["app": app.localizedName ?? "", "text": "", "ms": Int(nowMs() - t0), "note": "no window"]
    }
    var out: [String] = []
    var chars = 0, nodes = 0
    var url = ""
    func walk(_ el: AXUIElement, depth: Int) {
        if chars >= maxChars || nodes > 6000 || depth > 60 { return }
        nodes += 1
        let role = axString(el, kAXRoleAttribute) ?? ""
        if role == "AXWebArea" && url.isEmpty, let u = axAttr(el, "AXURL") { url = (u as? URL)?.absoluteString ?? "\(u)" }
        var piece = ""
        switch role {
        case "AXStaticText": piece = axString(el, kAXValueAttribute) ?? ""
        case "AXHeading": piece = "# " + (axString(el, kAXTitleAttribute) ?? axString(el, kAXDescriptionAttribute) ?? "")
        case "AXLink":
            let t = axString(el, kAXTitleAttribute) ?? axString(el, kAXDescriptionAttribute) ?? ""
            if !t.isEmpty { piece = "[link] " + t }
        case "AXTextField", "AXTextArea", "AXSearchField":
            if let v = axString(el, kAXValueAttribute), v.count < 400 { piece = "[field] " + v }
        default: break
        }
        piece = piece.trimmingCharacters(in: .whitespacesAndNewlines)
        if !piece.isEmpty && piece != "# " && out.last != piece { out.append(piece); chars += piece.count + 1 }
        if role == "AXStaticText" || role == "AXLink" && !piece.isEmpty { return }
        guard let kids = axAttr(el, kAXChildrenAttribute) as? [AXUIElement] else { return }
        for k in kids { walk(k, depth: depth + 1); if chars >= maxChars { return } }
    }
    walk(w, depth: 0)
    if chars < 200 && isChromium(app) && msg_retry_ok {
        // A browser builds its page tree on first request; give it a moment once.
        msg_retry_ok = false
        Thread.sleep(forTimeInterval: 0.25)
        let again = windowText(app: app, maxChars: maxChars)
        msg_retry_ok = true
        return again
    }
    var text = out.joined(separator: "\n")
    if text.count > maxChars { text = String(text.prefix(maxChars)) }
    return ["app": app.localizedName ?? "", "window": axString(w, kAXTitleAttribute) ?? "", "url": url, "text": text,
            "chars": text.count, "truncated": chars >= maxChars, "ms": Int(nowMs() - t0)]
}

// Browser tabs of the front window: Chromium shows them as radio buttons, Safari as tabs.
func tabs(app: NSRunningApplication) -> [(title: String, el: AXUIElement)] {
    let appEl = prepared(app)
    guard let w = axElement(appEl, kAXFocusedWindowAttribute) ?? axElement(appEl, kAXMainWindowAttribute) else { return [] }
    var out: [(String, AXUIElement)] = []
    var seen = 0
    func walk(_ el: AXUIElement, depth: Int) {
        if depth > 14 || seen > 3000 { return }
        seen += 1
        let role = axString(el, kAXRoleAttribute) ?? ""
        if role == "AXWebArea" { return } // tabs live in the browser chrome, not the page
        if role == "AXRadioButton" || role == "AXTab" {
            let t = axString(el, kAXTitleAttribute) ?? axString(el, kAXDescriptionAttribute) ?? ""
            if !t.isEmpty { out.append((t, el)) }
        }
        guard let kids = axAttr(el, kAXChildrenAttribute) as? [AXUIElement] else { return }
        for k in kids { walk(k, depth: depth + 1) }
    }
    walk(w, depth: 0)
    return out
}

// Every piece of text in the front window that contains the query, on screen or scrolled out of view.
func findTextElements(app: NSRunningApplication, query: String, max: Int) -> (window: CGRect, hits: [(el: AXUIElement, text: String, role: String)]) {
    let appEl = prepared(app)
    guard let w = axElement(appEl, kAXFocusedWindowAttribute) ?? axElement(appEl, kAXMainWindowAttribute) else { return (.zero, []) }
    let q = query.lowercased()
    var out: [(AXUIElement, String, String)] = []
    var nodes = 0
    func walk(_ el: AXUIElement, depth: Int) {
        if out.count >= max || nodes > 60000 || depth > 80 { return }
        nodes += 1
        let role = axString(el, kAXRoleAttribute) ?? ""
        if ["AXStaticText", "AXLink", "AXButton", "AXHeading", "AXCell", "AXMenuItem", "AXTextField", "AXTextArea"].contains(role) {
            let t = [axString(el, kAXValueAttribute), axString(el, kAXTitleAttribute), axString(el, kAXDescriptionAttribute)].compactMap { $0 }.first { !$0.isEmpty } ?? ""
            if t.lowercased().contains(q) {
                out.append((el, String(t.prefix(140)), role))
                if role == "AXStaticText" { return }
            }
        }
        guard let kids = axAttr(el, kAXChildrenAttribute) as? [AXUIElement] else { return }
        for k in kids { walk(k, depth: depth + 1) }
    }
    walk(w, depth: 0)
    return (axFrame(w) ?? (NSScreen.main?.frame ?? .zero), out)
}

// Scrolls the first element into view if none of them is visible, then boxes every one that is on screen.
// Returns (boxes drawn, whether it scrolled).
func showAndHighlight(_ els: [(el: AXUIElement, label: String)], window: CGRect) -> (Int, Bool) {
    let visible: (AXUIElement) -> CGRect? = { el in
        guard let f = axFrame(el), f.width > 1, f.height > 1, f.intersects(window) else { return nil }
        return f
    }
    var scrolled = false
    if let first = els.first, !els.contains(where: { visible($0.el) != nil }) {
        if AXUIElementPerformAction(first.el, "AXScrollToVisible" as CFString) == .success { scrolled = true; Thread.sleep(forTimeInterval: 0.3) }
    }
    let boxes = els.compactMap { e in visible(e.el).map { ($0, e.label) } }
    DispatchQueue.main.async { for (r, l) in boxes { overlay.highlight(r, label: l, color: .systemGreen) } }
    return (boxes.count, scrolled)
}

func snapshot(app: NSRunningApplication, maxNodes: Int) -> [String: Any] {
    let t0 = nowMs()
    let appEl = prepared(app)
    var lines: [String] = []
    var count = 0
    let prefix = String((app.localizedName ?? "app").prefix(2)).lowercased()
    var newRefs: [String: AXUIElement] = [:]
    let window = axElement(appEl, kAXFocusedWindowAttribute) ?? axElement(appEl, kAXMainWindowAttribute)
    let windowTitle = window.flatMap { axString($0, kAXTitleAttribute) } ?? ""
    func walk(_ el: AXUIElement, depth: Int) {
        if count >= maxNodes || depth > 30 { return }
        let role = axString(el, kAXRoleAttribute) ?? ""
        let title = axString(el, kAXTitleAttribute) ?? ""
        let desc = axString(el, kAXDescriptionAttribute) ?? ""
        let value = (axString(el, kAXValueAttribute) ?? "")
        let help = axString(el, kAXHelpAttribute) ?? ""
        let label = [title, desc, help].first { !$0.isEmpty } ?? ""
        let keep = actionableRoles.contains(role) || (role == "AXStaticText" && !value.isEmpty && value.count < 80 && depth < 14)
        if keep && (!label.isEmpty || !value.isEmpty || role.contains("Text") || role == "AXSearchField") {
            refLock.lock(); refCounter += 1; let ref = "\(prefix)\(refCounter)"; refLock.unlock()
            newRefs[ref] = el
            var line = "[\(ref)] \(role.replacingOccurrences(of: "AX", with: ""))"
            if !label.isEmpty { line += " \"\(label.prefix(60))\"" }
            if !value.isEmpty && value != label { line += " =\"\(value.prefix(60))\"" }
            lines.append(line)
            count += 1
        }
        guard let kids = axAttr(el, kAXChildrenAttribute) as? [AXUIElement] else { return }
        for k in kids { walk(k, depth: depth + 1); if count >= maxNodes { return } }
    }
    if let w = window { walk(w, depth: 0) }
    // Menu bar items are cheap and very useful ("File > New Window").
    if let bar = axElement(appEl, kAXMenuBarAttribute), let menus = axAttr(bar, kAXChildrenAttribute) as? [AXUIElement] {
        let names = menus.compactMap { axString($0, kAXTitleAttribute) }.filter { !$0.isEmpty }
        lines.append("menus: " + names.joined(separator: " | "))
    }
    refLock.lock(); for (k, v) in newRefs { refs[k] = v }; refLock.unlock()
    return ["app": app.localizedName ?? "", "pid": Int(app.processIdentifier), "window": windowTitle,
            "tree": lines.joined(separator: "\n"), "nodes": count, "ms": Int(nowMs() - t0)]
}

func element(_ ref: String) -> AXUIElement? { refLock.lock(); defer { refLock.unlock() }; return refs[ref] }

// No AX objects or field contents go back to the model in a confirmation.
struct ActionTarget: Equatable {
    let pid: pid_t
    let element: AXUIElement?
    let window: AXUIElement?
    let focus: AXUIElement?
    let title, label, role: String
    let operation: Int
    let draftHash: Int?
}
let approvals = ApprovalGate<ActionTarget>()
func blocked(_ reason: String) -> [String: Any] {
    ["ok": false, "safety": "blocked", "error": reason]
}

func checkAction(_ msg: [String: Any], app: NSRunningApplication, element el: AXUIElement?,
                 label known: String = "", keys: [String] = [], forced: ActionRisk? = nil,
                 multiple: Bool = false) -> [String: Any]? {
    let token = msg["approval"] as? String
    let owner = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(owner, 0.4)
    var win: AXUIElement?
    var role = "", labels: [String] = []
    if let el {
        // One cross-process read for all control metadata. Omit AXValue on editable fields.
        let attributes = [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute,
                          kAXDescriptionAttribute, kAXPlaceholderValueAttribute, kAXWindowAttribute]
        var result: CFArray?
        AXUIElementSetMessagingTimeout(el, 0.4)
        if AXUIElementCopyMultipleAttributeValues(el, attributes as CFArray, [], &result) == .success,
           let values = result as? [AnyObject], values.count == attributes.count {
            role = values[1] as? String == "AXSearchField" ? "AXSearchField" : (values[0] as? String ?? "")
            labels = values[2...4].compactMap { $0 as? String }.filter { !$0.isEmpty }
            if CFGetTypeID(values[5]) == AXUIElementGetTypeID() { win = (values[5] as! AXUIElement) }
        }
        if role.isEmpty { return blocked("Could not verify the target control.") }
        if labels.isEmpty && ["AXButton", "AXLink", "AXMenuItem"].contains(role),
           let value = axString(el, kAXValueAttribute), !value.isEmpty { labels.append(value) }
    }
    if !known.isEmpty && !labels.contains(known) { labels.append(known) }
    let label = labels.joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
    if win == nil { win = axElement(owner, kAXFocusedWindowAttribute) }
    let title = win.flatMap { axString($0, kAXTitleAttribute) } ?? ""
    let name = app.localizedName ?? "this app"
    let activatesField = msg["cmd"] as? String == "press" && ActionPolicy.isField(role)
    let risk = forced ?? ActionPolicy.classify(keys: activatesField ? ["return"] : keys, role: role,
                                              label: label, window: name + " " + title)
    if risk == .allow && token == nil { return nil }
    if case .block(let why) = risk { return blocked(why) }
    if multiple { return blocked("Risky button in a batch. Stop and review it separately.") }
    if el == nil && forced == nil { return blocked("Could not verify the focused control.") }
    var args = msg
    args.removeValue(forKey: "id")
    args.removeValue(forKey: "approval")
    args.removeValue(forKey: "_received") // a stamp, not part of the action: the approved retry carries a newer one
    guard let encoded = try? JSONSerialization.data(withJSONObject: args, options: .sortedKeys) else { return blocked("Invalid action") }
    let focus = axElement(owner, kAXFocusedUIElementAttribute)
    var draftHash: Int?
    if let focus, ActionPolicy.isField(axString(focus, kAXRoleAttribute) ?? ""),
       axString(focus, kAXSubroleAttribute) != "AXSecureTextField" {
        draftHash = axString(focus, kAXValueAttribute)?.hashValue
    }
    let target = ActionTarget(pid: app.processIdentifier, element: el, window: win, focus: focus,
                              title: title, label: label, role: role, operation: encoded.hashValue, draftHash: draftHash)
    if let token {
        guard approvals.consume(token, for: target), case .confirm = risk else { return blocked("Target changed or approval expired.") }
        return nil
    }
    guard case .confirm(let action) = risk, let code = approvals.issue(target) else { return blocked("Another confirmation is pending.") }
    return ["ok": false, "safety": "confirm", "challenge": code, "question": "\(action) in \(name)?", "error": "Confirmation required"]
}

func appOf(_ el: AXUIElement) -> NSRunningApplication? {
    var pid: pid_t = 0
    guard AXUIElementGetPid(el, &pid) == .success else { return nil }
    return NSRunningApplication(processIdentifier: pid)
}

func controlAt(_ point: CGPoint) -> AXUIElement? {
    var hit: AXUIElement?
    AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(point.x), Float(point.y), &hit)
    var candidate = hit
    for _ in 0..<4 {
        guard let el = candidate else { break }
        if actionableRoles.contains(axString(el, kAXRoleAttribute) ?? "") { return el }
        candidate = axElement(el, kAXParentAttribute)
    }
    return hit
}

// MARK: - Keyboard

let keyCodes: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15,
    "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29,
    "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "return": 36, "enter": 36, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41,
    "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "tab": 48, "space": 49, "`": 50, "delete": 51, "backspace": 51,
    "escape": 53, "esc": 53, "left": 123, "right": 124, "down": 125, "up": 126, "pageup": 116, "pagedown": 121, "home": 115, "end": 119,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111, "forwarddelete": 117]

func post(_ e: CGEvent, pid: pid_t?) { if let pid { e.postToPid(pid) } else { e.post(tap: .cghidEventTap) } }

func pressCombo(_ combo: String, pid: pid_t?) -> String? {
    var flags: CGEventFlags = []
    var key: CGKeyCode?
    for raw in combo.lowercased().split(whereSeparator: { $0 == "+" || $0 == " " }) {
        let p = String(raw)
        switch p {
        case "cmd", "command": flags.insert(.maskCommand)
        case "shift": flags.insert(.maskShift)
        case "opt", "option", "alt": flags.insert(.maskAlternate)
        case "ctrl", "control": flags.insert(.maskControl)
        case "fn": flags.insert(.maskSecondaryFn)
        default: key = keyCodes[p]
        }
    }
    guard let k = key else { return "unknown key in \(combo)" }
    let src = CGEventSource(stateID: .hidSystemState)
    guard let down = CGEvent(keyboardEventSource: src, virtualKey: k, keyDown: true),
          let up = CGEvent(keyboardEventSource: src, virtualKey: k, keyDown: false) else { return "event failed" }
    down.flags = flags; up.flags = flags
    post(down, pid: pid); post(up, pid: pid)
    return nil
}

func typeText(_ text: String, pid: pid_t?) {
    let src = CGEventSource(stateID: .hidSystemState)
    let units = Array(text.utf16)
    var i = 0
    while i < units.count {
        let chunk = Array(units[i..<min(i + 20, units.count)])
        if let down = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: true),
           let up = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: false) {
            down.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
            up.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
            post(down, pid: pid); post(up, pid: pid)
        }
        i += 20
    }
}

// MARK: - Commands

var overlay: Overlay!
var listener: Listener?
#if BLINK_APP_SHELL
var desktop: DesktopWindow?
var nativeTransport: JSONLineTransport?
var appShell: AppShell?
var orchestratorReady = false
#endif
let workQueue = DispatchQueue(label: "blink.work", qos: .userInteractive, attributes: .concurrent)

func colorFor(_ name: String) -> NSColor {
    let palette: [NSColor] = [.systemGreen, .systemBlue, .systemPink, .systemOrange, .systemTeal]
    return palette[abs(name.hashValue) % palette.count]
}

func showGhost(on el: AXUIElement, name: String, label: String) {
    guard let f = axFrame(el) else { return }
    DispatchQueue.main.async { overlay.ghost(name, x: f.midX, y: f.midY, color: colorFor(name), label: label) }
}


// Locked screen: keys and clicks would land in the login window's password field, so input is refused.
func screenLocked() -> Bool {
    (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool ?? false
}

// MARK: - Eyes and a real mouse (for things with no Accessibility tree: canvases, games, captchas)

// The app's frontmost normal window: CoreGraphics window number and frame in screen points (top-left origin).
func frontWindow(of app: NSRunningApplication) -> (id: Int, frame: CGRect)? {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
    for w in list where (w[kCGWindowOwnerPID as String] as? Int32) == app.processIdentifier && (w[kCGWindowLayer as String] as? Int) == 0 {
        guard let b = w[kCGWindowBounds as String] as? [String: Double], let n = w[kCGWindowNumber as String] as? Int else { continue }
        let f = CGRect(x: b["X"] ?? 0, y: b["Y"] ?? 0, width: b["Width"] ?? 0, height: b["Height"] ?? 0)
        if f.width > 200 && f.height > 150 { return (n, f) }
    }
    return nil
}

// A JPEG of one window, scaled so 1 image pixel = 1 screen point: the caller adds the window origin to aim.
// crop: a region in window points (top-left origin) to look at closely, enlarged up to `zoom` times.
func windowShot(_ app: NSRunningApplication, maxWidth: CGFloat = 1280, crop: CGRect? = nil, zoom: CGFloat = 1) -> [String: Any]? {
    guard let w = frontWindow(of: app) else { return nil }
    let raw = NSTemporaryDirectory() + "blink-shot-\(w.id).png"
    let p = Process(); p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    p.arguments = ["-x", "-o", "-l\(w.id)", raw]
    try? p.run(); p.waitUntilExit()
    guard let data = try? Data(contentsOf: URL(fileURLWithPath: raw)), let full = NSBitmapImageRep(data: data)?.cgImage else { return nil }
    let px = CGFloat(full.width) / w.frame.width // pixels per point (2 on Retina)
    let region = (crop ?? CGRect(origin: .zero, size: w.frame.size)).intersection(CGRect(origin: .zero, size: w.frame.size))
    guard !region.isEmpty, let cut = full.cropping(to: CGRect(x: region.minX * px, y: region.minY * px, width: region.width * px, height: region.height * px)) else { return nil }
    let scale = crop == nil ? min(1, maxWidth / region.width) : min(zoom, maxWidth / region.width)
    let size = NSSize(width: (region.width * scale).rounded(), height: (region.height * scale).rounded())
    let out = NSImage(size: size)
    out.lockFocus()
    NSGraphicsContext.current?.imageInterpolation = .high
    NSImage(cgImage: cut, size: region.size).draw(in: NSRect(origin: .zero, size: size))
    out.unlockFocus()
    guard let tiff = out.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
          let jpg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.72]) else { return nil }
    let path = NSTemporaryDirectory() + "blink-shot-\(w.id).jpg"
    try? jpg.write(to: URL(fileURLWithPath: path))
    return ["path": path, "x": w.frame.minX + region.minX, "y": w.frame.minY + region.minY, "w": region.width, "h": region.height, "scale": scale]
}

// One real cursor, several agents: every mouse gesture runs alone, start to finish.
var hiddenForDesktop: [NSRunningApplication] = []
var minimizedForDesktop: [AXUIElement] = []
let mouseLock = NSLock()
func mouseEvent(_ t: CGEventType, _ p: CGPoint, clicks: Int64 = 1) {
    let e = CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: p, mouseButton: .left)
    e?.setIntegerValueField(.mouseEventClickState, value: clicks)
    e?.post(tap: .cghidEventTap)
}
// points: screen points with the pause before each (ms). A stroke presses at the first point and lifts at the last.
func mouseGesture(_ action: String, points: [(CGPoint, Double)], typeAfter: String?, app: NSRunningApplication, msg: [String: Any]) -> [String: Any] {
    mouseLock.lock(); defer { mouseLock.unlock() }
    guard let first = points.first?.0 else { return blocked("Missing point") }
    // Two agents share one mouse: a click on a window that isn't in front only brings it forward (and is lost),
    // and keys go to whatever is in front. So the target app comes to the front first, inside the lock.
    if NSWorkspace.shared.frontmostApplication?.processIdentifier != app.processIdentifier {
        app.activate(options: [])
        for _ in 0..<40 where NSWorkspace.shared.frontmostApplication?.processIdentifier != app.processIdentifier { usleep(10_000) }
        usleep(60_000)
    }
    func checkPoint(_ point: CGPoint) -> [String: Any]? {
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier else { return blocked("Target app changed") }
        guard let hit = controlAt(point), let owner = appOf(hit), owner.processIdentifier == app.processIdentifier else {
            return blocked("Point belongs to another app")
        }
        let hint = msg["label"] as? String ?? ""
        return checkAction(msg, app: app, element: hit, label: hint, multiple: points.count > 1 || action == "double")
    }
    mouseEvent(.mouseMoved, first); usleep(25_000)
    switch action {
    case "move": break
    case "double":
        if let stop = checkPoint(first) { return stop }
        mouseEvent(.leftMouseDown, first); mouseEvent(.leftMouseUp, first); usleep(60_000)
        mouseEvent(.leftMouseDown, first, clicks: 2); mouseEvent(.leftMouseUp, first, clicks: 2)
    case "drag", "stroke":
        mouseEvent(.leftMouseDown, first)
        for (pt, wait) in points.dropFirst() { usleep(useconds_t(max(1, wait) * 1000)); mouseEvent(.leftMouseDragged, pt) }
        usleep(30_000); mouseEvent(.leftMouseUp, points.last!.0)
    default: // click every point given, in order (a grid of squares in one go)
        for (i, (pt, _)) in points.enumerated() {
            if i > 0 { mouseEvent(.mouseMoved, pt); usleep(70_000) }
            if let stop = checkPoint(pt) { return stop }
            mouseEvent(.leftMouseDown, pt); usleep(45_000); mouseEvent(.leftMouseUp, pt)
        }
    }
    if let t = typeAfter, !t.isEmpty { usleep(120_000); typeText(t, pid: app.processIdentifier) }
    return ["points": points.count, "pid": Int(app.processIdentifier)]
}

// Puts two apps' front windows side by side on the main screen (left half, right half).
func tile(_ apps: [NSRunningApplication]) -> String? {
    guard let screen = NSScreen.main else { return "no screen" }
    let full = screen.frame, vis = screen.visibleFrame
    let top = full.maxY - vis.maxY, width = (vis.width / CGFloat(apps.count)).rounded(.down)
    let leave = CGFloat(Double(ProcessInfo.processInfo.environment["BLINK_TILE_BOTTOM"] ?? "0") ?? 0) // room kept free at the bottom
    for (i, app) in apps.enumerated() {
        let el = prepared(app)
        guard let w = axElement(el, kAXFocusedWindowAttribute) ?? axElement(el, kAXMainWindowAttribute) else { return "\(app.localizedName ?? "app") has no window" }
        var pos = CGPoint(x: vis.minX + CGFloat(i) * width, y: top), size = CGSize(width: width, height: vis.height - leave)
        AXUIElementSetAttributeValue(w, kAXPositionAttribute as CFString, AXValueCreate(.cgPoint, &pos)!)
        AXUIElementSetAttributeValue(w, kAXSizeAttribute as CFString, AXValueCreate(.cgSize, &size)!)
        AXUIElementSetAttributeValue(w, kAXPositionAttribute as CFString, AXValueCreate(.cgPoint, &pos)!)
        if ProcessInfo.processInfo.environment["BLINK_TILE_SOLO"] == "1" { // keep only the tiled window of each app
            for other in (axAttr(el, kAXWindowsAttribute) as? [AXUIElement]) ?? [] where !CFEqual(other, w) {
                AXUIElementSetAttributeValue(other, kAXMinimizedAttribute as CFString, kCFBooleanTrue)
            }
        }
    }
    return nil
}


// Finds a tab already on this page (same host and path) in a browser that takes AppleScript, and shows it.
// Runs osascript with a short deadline: a busy browser must never stall Blink.
func reuseTab(app: String, url: URL) -> String? {
    let name: String
    switch app.lowercased() {
    case let n where n.contains("chrome"): name = "Google Chrome"
    case let n where n.contains("brave"): name = "Brave Browser"
    case let n where n.contains("edge"): name = "Microsoft Edge"
    default: return nil
    }
    guard NSRunningApplication.runningApplications(withBundleIdentifier: "com.google.Chrome").first != nil || name != "Google Chrome",
          let host = url.host?.replacingOccurrences(of: "www.", with: "") else { return nil }
    let path = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    let script = """
    tell application "\(name)"
      repeat with w in windows
        set i to 0
        repeat with t in tabs of w
          set i to i + 1
          set u to URL of t
          if u contains "\(host)" and (\(path.isEmpty ? "true" : "u contains \"\(path)\"")) then
            set active tab index of w to i
            set index of w to 1
            activate
            return u
          end if
        end repeat
      end repeat
    end tell
    return ""
    """
    let p = Process(); p.executableURL = URL(fileURLWithPath: "/usr/bin/osascript"); p.arguments = ["-e", script]
    let out = Pipe(); p.standardOutput = out; p.standardError = Pipe()
    guard (try? p.run()) != nil else { return nil }
    let deadline = Date().addingTimeInterval(1.5)
    while p.isRunning && Date() < deadline { usleep(20_000) }
    if p.isRunning { p.terminate(); return nil }
    let found = String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return found.isEmpty ? nil : found
}

func handle(_ msg: [String: Any]) {
    let id = msg["id"] ?? NSNull()
    let cmd = msg["cmd"] as? String ?? ""
    let agent = msg["agent"] as? String ?? "blink"
    if ["mouse", "type", "key", "press_text", "press", "set_value", "quit_app"].contains(cmd) && screenLocked() {
        emit(["id": id, "ok": false, "safety": "blocked", "ms": 0, "error": "the screen is locked; unlock it first"]); return
    }
    // Anything that acts and arrived before a stop is dropped, even if it was queued behind other work.
    if stopped(msg) { emit(["id": id, "ok": false, "safety": "blocked", "ms": 0, "error": "Stopped"]); return }
    let t0 = nowMs()
    func reply(error: String, extra: [String: Any]) { var e = extra; e["error"] = error; e["ok"] = false; e["id"] = id; e["ms"] = Int(nowMs() - t0); emit(e) }
    func reply(_ extra: [String: Any] = [:], error: String? = nil) {
        var r: [String: Any] = ["id": id, "ok": error == nil, "ms": Int(nowMs() - t0)]
        if let error { r["error"] = error }
        for (k, v) in extra { r[k] = v }
        emit(r)
    }
    switch cmd {
    case "halt": // a stop from Blink itself (voice, typed, or the shortcut seen by Node)
        stopClock.stop(at: nowMs())
        reply()
    case "cancel_approval":
        _ = approvals.consume(msg["token"] as? String ?? "", for: nil)
        reply()
    case "perm":
        reply(["accessibility": AXIsProcessTrusted(), "speech": SFSpeechRecognizer.authorizationStatus().rawValue,
               "microphone": AVCaptureDevice.authorizationStatus(for: .audio).rawValue])
    case "apps":
        let apps = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }.map {
            ["name": $0.localizedName ?? "", "pid": Int($0.processIdentifier), "active": $0.isActive] as [String: Any] }
        reply(["apps": apps])
    case "frontmost":
        let a = NSWorkspace.shared.frontmostApplication
        reply(["name": a?.localizedName ?? "", "pid": Int(a?.processIdentifier ?? 0)])
    case "open_app":
        var name = msg["name"] as? String ?? ""
        if ["browser", "the browser", "my browser", "default browser", "web browser", "internet"].contains(name.lowercased()),
           let def = NSWorkspace.shared.urlForApplication(toOpen: URL(string: "https://example.com")!) {
            name = def.deletingPathExtension().lastPathComponent
        }
        if let profile = msg["profile"] as? String, !profile.isEmpty {
            // A window of that profile already open is brought forward (Chrome titles its windows "… - <profile name>"),
            // instead of opening yet another window.
            if let pname = msg["profileName"] as? String, !pname.isEmpty, let app = runningApp(name) {
                let wins = (axAttr(prepared(app), kAXWindowsAttribute) as? [AXUIElement]) ?? []
                if let win = wins.first(where: { (axString($0, kAXTitleAttribute) ?? "").lowercased().hasSuffix(" - \(pname.lowercased())") }) {
                    AXUIElementSetAttributeValue(win, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
                    AXUIElementPerformAction(win, kAXRaiseAction as CFString)
                    app.activate(options: [])
                    reply(["name": app.localizedName ?? name, "profile": profile, "reused": true]); return
                }
            }
            // otherwise a Chromium profile opens as its own window: open -na "<app>" --args --profile-directory=<dir>
            let appName = findAppURL(name)?.deletingPathExtension().lastPathComponent ?? name
            let p = Process(); p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
            p.arguments = ["-na", appName, "--args", "--profile-directory=\(profile)"]
            do { try p.run(); p.waitUntilExit() } catch { reply(error: "\(error)"); return }
            if p.terminationStatus == 0 { reply(["name": appName, "profile": profile]) } else { reply(error: "could not open \(appName) with profile \(profile)") }
        } else if let app = runningApp(name), app.activationPolicy == .regular, !name.isEmpty {
            app.activate(options: [.activateAllWindows])
            reply(["name": app.localizedName ?? name, "launched": false])
        } else if let url = findAppURL(name) {
            NSWorkspace.shared.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration()) { app, err in
                if let err { reply(error: "\(err.localizedDescription)") } else { reply(["name": app?.localizedName ?? url.lastPathComponent, "launched": true]) }
            }
        } else { reply(error: "no app named \(name)") }
    case "quit_app":
        // Quitting is destructive, so only an exact name (or a known alias) counts, never a partial match.
        let want = canonical(msg["name"] as? String ?? "")
        // Exact only: the name in the menu bar, or the app's file name ("Visual Studio Code" runs as "Code").
        guard !want.isEmpty, let app = NSWorkspace.shared.runningApplications.first(where: {
            $0.activationPolicy == .regular && (($0.localizedName ?? "").lowercased().replacingOccurrences(of: "\u{200e}", with: "") == want
                || ($0.bundleURL?.deletingPathExtension().lastPathComponent.lowercased() ?? "") == want)
        }) else { reply(error: "app not running"); return }
        if let stop = checkAction(msg, app: app, element: nil, forced: .confirm("Quit")) { reply(stop); return }
        reply(["name": app.localizedName ?? "", "quit": app.terminate()])
    case "open_url":
        guard let s = msg["url"] as? String, let url = URL(string: s.contains("://") ? s : "https://" + s) else { reply(error: "bad url"); return }
        // A tab already showing this page is brought forward instead of opening a duplicate (scriptable Chromium browsers).
        if let a = msg["app"] as? String, let tab = reuseTab(app: a, url: url) { reply(["url": url.absoluteString, "app": a, "reused": tab]); return }
        if let a = msg["app"] as? String, !a.isEmpty, let appURL = runningApp(a)?.bundleURL ?? findAppURL(a) {
            NSWorkspace.shared.open([url], withApplicationAt: appURL, configuration: NSWorkspace.OpenConfiguration()) { _, err in
                if let err { reply(error: "\(err.localizedDescription)") } else { reply(["url": url.absoluteString, "app": appURL.lastPathComponent]) }
            }
        } else {
            NSWorkspace.shared.open(url)
            reply(["url": url.absoluteString])
        }
    case "snapshot":
        guard AXIsProcessTrusted() else { reply(error: "Accessibility permission missing for this terminal"); return }
        guard let app = runningApp(msg["app"]) else { reply(error: "app not running"); return }
        reply(snapshot(app: app, maxNodes: msg["max"] as? Int ?? 220))
    case "prime":
        var n = 0
        for a in NSWorkspace.shared.runningApplications where a.activationPolicy == .regular { _ = prepared(a); n += 1 }
        reply(["apps": n])
    case "tabs", "switch_tab":
        guard let app = runningApp(msg["app"]) else { reply(error: "app not running"); return }
        let all = tabs(app: app)
        if cmd == "tabs" { reply(["app": app.localizedName ?? "", "tabs": all.map { $0.title }]); return }
        let words = (msg["query"] as? String ?? "").lowercased().split(separator: " ").map(String.init).filter { $0.count > 1 }
        let scored = all.map { t -> (Int, (title: String, el: AXUIElement)) in
            let title = t.title.lowercased()
            return (words.filter { title.contains($0) }.count, t)
        }.filter { $0.0 > 0 }.sorted { $0.0 > $1.0 }
        guard let best = scored.first?.1 else { reply(error: "no open tab matches", extra: ["tabs": all.map { $0.title }.prefix(30).map { $0 }]); return }
        showGhost(on: best.el, name: agent, label: String(best.title.prefix(40)))
        _ = AXUIElementPerformAction(best.el, kAXPressAction as CFString)
        app.activate()
        reply(["tab": best.title, "app": app.localizedName ?? ""])
    case "press_text":
        // Presses the link or button whose text best matches, without a model: "open the Kipling link".
        guard let app = runningApp(msg["app"]) else { reply(error: "app not running"); return }
        let q = (msg["query"] as? String ?? "").lowercased()
        let appEl = prepared(app)
        guard let w = axElement(appEl, kAXFocusedWindowAttribute) ?? axElement(appEl, kAXMainWindowAttribute) else { reply(error: "no window"); return }
        let screen = NSScreen.main?.frame ?? .zero
        var best: (el: AXUIElement, text: String, score: Int)?
        var nodes = 0
        func walk(_ el: AXUIElement, depth: Int) {
            if nodes > 9000 || depth > 70 { return }
            nodes += 1
            let role = axString(el, kAXRoleAttribute) ?? ""
            if ["AXLink", "AXButton", "AXMenuItem", "AXTab", "AXRadioButton", "AXCheckBox", "AXPopUpButton"].contains(role) {
                var t = [axString(el, kAXTitleAttribute), axString(el, kAXDescriptionAttribute), axString(el, kAXValueAttribute)].compactMap { $0 }.first { !$0.isEmpty } ?? ""
                if t.isEmpty, let kids = axAttr(el, kAXChildrenAttribute) as? [AXUIElement] {
                    t = kids.compactMap { axString($0, kAXValueAttribute) ?? axString($0, kAXTitleAttribute) }.joined(separator: " ")
                }
                let lt = t.lowercased()
                if !lt.isEmpty && lt.contains(q), let f = axFrame(el), f.intersects(screen) {
                    let score = (lt == q ? 1000 : 0) - abs(lt.count - q.count) // exact text first, then the closest length
                    if best == nil || score > best!.score { best = (el, t, score) }
                }
            }
            guard let kids = axAttr(el, kAXChildrenAttribute) as? [AXUIElement] else { return }
            for k in kids { walk(k, depth: depth + 1) }
        }
        walk(w, depth: 0)
        guard let hit = best else { reply(error: "nothing called “\(q)” to press"); return }
        if let stop = checkAction(msg, app: app, element: hit.el, label: hit.text) { reply(stop); return }
        showGhost(on: hit.el, name: agent, label: String(hit.text.prefix(40)))
        let r = AXUIElementPerformAction(hit.el, kAXPressAction as CFString)
        if r == .success { reply(["pressed": hit.text]) } else { reply(error: "could not press “\(hit.text)”") }
    case "find_text":
        guard let app = runningApp(msg["app"]) else { reply(error: "app not running"); return }
        let found = findTextElements(app: app, query: msg["query"] as? String ?? "", max: msg["max"] as? Int ?? 25)
        var shown = 0, scrolled = false
        if msg["highlight"] as? Bool != false, !found.hits.isEmpty {
            let label = msg["label"] as? String ?? ""
            (shown, scrolled) = showAndHighlight(found.hits.map { ($0.el, label) }, window: found.window)
        }
        reply(["app": app.localizedName ?? "", "count": found.hits.count, "onScreen": shown, "scrolled": scrolled,
               "hits": found.hits.map { ["text": $0.text, "role": $0.role] }])
    case "canvas":
        let action = msg["action"] as? String ?? "render"
        DispatchQueue.main.async {
            if action == "hide" { canvas.hide(); reply(); return }
            if action == "preload", let html = msg["html"] as? String { canvas.prepare(html: html); reply(); return }
            if let html = msg["html"] as? String, !canvas.visible { canvas.show(html: html) }
            if action == "show" { reply(); return }
            canvas.render(msg["data"] as? [String: Any] ?? [:]) { v, err in
                if let err { reply(error: err) } else if let d = v as? [String: Any], d["ok"] as? Bool == false { reply(error: d["error"] as? String ?? "render failed") } else { reply() }
            }
        }
    case "highlight":
        var rects: [(CGRect, String)] = []
        var byRef: [(el: AXUIElement, label: String)] = []
        for item in msg["items"] as? [[String: Any]] ?? [] {
            if let ref = item["ref"] as? String, let el = element(ref.filter { $0.isLetter || $0.isNumber }) { byRef.append((el, item["label"] as? String ?? "")) }
            else if let x = item["x"] as? Double, let y = item["y"] as? Double, let w = item["w"] as? Double, let h = item["h"] as? Double {
                rects.append((CGRect(x: x, y: y, width: w, height: h), item["label"] as? String ?? ""))
            }
        }
        var shown = 0, scrolled = false
        if !byRef.isEmpty {
            // refs from a snapshot may point below the fold: scroll the first into view before boxing
            let win = (NSWorkspace.shared.frontmostApplication.map { prepared($0) }).flatMap { axElement($0, kAXFocusedWindowAttribute) }.flatMap { axFrame($0) } ?? (NSScreen.main?.frame ?? .zero)
            (shown, scrolled) = showAndHighlight(byRef, window: win)
        }
        DispatchQueue.main.async { for (r, l) in rects { overlay.highlight(r, label: l, color: .systemGreen) } }
        reply(["boxes": rects.count + shown, "scrolled": scrolled])
    case "text":
        guard AXIsProcessTrusted() else { reply(error: "Accessibility permission missing for this terminal"); return }
        guard let app = runningApp(msg["app"]) else { reply(error: "app not running"); return }
        let maxChars = msg["max"] as? Int ?? 6000
        var r = windowText(app: app, maxChars: maxChars)
        if msg["settle"] as? Bool == true {
            // Wait for the page to load: enough text, and the same amount twice in a row (up to 3 s).
            let start = nowMs()
            var prev = -1
            while nowMs() - start < 3000 {
                let n = r["chars"] as? Int ?? 0
                if n >= 300 && n == prev { break }
                prev = n
                Thread.sleep(forTimeInterval: 0.15)
                r = windowText(app: app, maxChars: maxChars)
            }
            r["settledMs"] = Int(nowMs() - start)
        }
        reply(r)
    case "press":
        guard let ref = msg["ref"] as? String, let el = element(ref) else { reply(error: "unknown ref, take a new snapshot"); return }
        guard let app = appOf(el) else { reply(blocked("Control no longer available")); return }
        if let stop = checkAction(msg, app: app, element: el) { reply(stop); return }
        showGhost(on: el, name: agent, label: axString(el, kAXTitleAttribute) ?? axString(el, kAXDescriptionAttribute) ?? ref)
        let r = AXUIElementPerformAction(el, kAXPressAction as CFString)
        if r == .success { reply(["via": "AXPress"]) }
        else if AXUIElementPerformAction(el, "AXConfirm" as CFString) == .success { reply(["via": "AXConfirm"]) }
        else if msg["mouse"] as? Bool == true, let f = axFrame(el) {
            let p = CGPoint(x: f.midX, y: f.midY)
            guard let hit = controlAt(p), CFEqual(hit, el) else { reply(blocked("Point no longer matches control")); return }
            for type in [CGEventType.leftMouseDown, .leftMouseUp] {
                CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
            }
            reply(["via": "mouse"])
        } else { reply(error: "press failed (AX error \(r.rawValue)); retry with mouse:true") }
    case "set_value":
        guard let ref = msg["ref"] as? String, let el = element(ref) else { reply(error: "unknown ref, take a new snapshot"); return }
        let text = msg["text"] as? String ?? ""
        showGhost(on: el, name: agent, label: "“\(text.prefix(24))”")
        AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        let r = AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, text as CFString)
        if r == .success { reply(["via": "AXValue"]) } else { reply(error: "set value failed (AX error \(r.rawValue)); focus it and use type") }
    case "type":
        let text = msg["text"] as? String ?? ""
        guard let app = runningApp(msg["app"]) else { reply(blocked("Target app not running")); return }
        typeText(text, pid: msg["app"] == nil ? nil : app.processIdentifier)
        reply(["chars": text.count])
    case "key":
        let combo = msg["combo"] as? String ?? ""
        let keys = ActionPolicy.keys(combo)
        var pid: pid_t?
        if ActionPolicy.needsTarget(keys) || msg["approval"] != nil {
            guard let app = runningApp(msg["app"]) else { reply(blocked("Target app not running")); return }
            let field = axElement(prepared(app), kAXFocusedUIElementAttribute)
            if let stop = checkAction(msg, app: app, element: field, keys: keys) { reply(stop); return }
            pid = app.processIdentifier
        } else if msg["app"] != nil {
            guard let app = runningApp(msg["app"]) else { reply(blocked("Target app not running")); return }
            pid = app.processIdentifier
        }
        if let e = pressCombo(combo, pid: pid) { reply(error: e) } else { reply() }
    case "applescript":
        let src = msg["source"] as? String ?? ""
        DispatchQueue.main.async {
            var err: NSDictionary?
            let out = NSAppleScript(source: src)?.executeAndReturnError(&err)
            if let err { reply(error: (err[NSAppleScript.errorMessage] as? String) ?? "applescript error") }
            else { reply(["result": out?.stringValue ?? ""]) }
        }
    case "show_desktop":
        // on: hide every app with windows so the desktop shows (remembering which); off: bring exactly those back.
        DispatchQueue.main.async {
            if msg["on"] as? Bool ?? true {
                let apps = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular && !$0.isHidden && $0.processIdentifier != getpid() }
                hiddenForDesktop = apps
                // The active app won't hide, so Finder (which owns the desktop) becomes active first;
                // its own windows are minimised (a hidden app's windows can't be), then everything else is hidden.
                let finder = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.finder").first
                finder?.unhide(); finder?.activate(options: [])
                for _ in 0..<50 where NSWorkspace.shared.frontmostApplication?.bundleIdentifier != "com.apple.finder" { usleep(10_000) }
                usleep(150_000) // its windows come back with it; wait for them before minimising
                if let finder {
                    minimizedForDesktop = ((axAttr(AXUIElementCreateApplication(finder.processIdentifier), kAXWindowsAttribute) as? [AXUIElement]) ?? [])
                        .filter { axString($0, kAXSubroleAttribute) == "AXStandardWindow" && axAttr($0, kAXMinimizedAttribute) as? Bool != true }
                    for win in minimizedForDesktop { AXUIElementSetAttributeValue(win, kAXMinimizedAttribute as CFString, kCFBooleanTrue) }
                }
                for a in apps where a.bundleIdentifier != "com.apple.finder" { a.hide() }
                for _ in 0..<3 { // anything that didn't hide the first time gets another go
                    let left = apps.filter { !$0.isHidden && $0.bundleIdentifier != "com.apple.finder" }
                    if left.isEmpty { break }
                    usleep(120_000); for a in left { a.hide() }
                }
                reply(["hid": apps.compactMap { $0.localizedName }])
            } else {
                for a in hiddenForDesktop { a.unhide() }
                for win in minimizedForDesktop { AXUIElementSetAttributeValue(win, kAXMinimizedAttribute as CFString, kCFBooleanFalse) }
                minimizedForDesktop = []
                reply(["restored": hiddenForDesktop.compactMap { $0.localizedName }])
                hiddenForDesktop = []
            }
        }
    case "desktop_icons":
        // The icons on the desktop and where they are on screen, from Finder's accessibility tree.
        guard let finder = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.finder").first else { reply(error: "Finder isn't running"); return }
        let root = AXUIElementCreateApplication(finder.processIdentifier)
        var icons: [[String: Any]] = []
        for el in (axAttr(root, kAXChildrenAttribute) as? [AXUIElement]) ?? [] where (axString(el, kAXDescriptionAttribute) ?? axString(el, kAXTitleAttribute)) == "desktop" {
            for g in (axAttr(el, kAXChildrenAttribute) as? [AXUIElement]) ?? [] {
                for icon in (axAttr(g, kAXChildrenAttribute) as? [AXUIElement]) ?? [] {
                    guard let name = axString(icon, kAXTitleAttribute), let f = axFrame(icon) else { continue }
                    icons.append(["name": name, "x": f.minX, "y": f.minY, "w": f.width, "h": f.height])
                }
            }
        }
        reply(["icons": icons])
    case "screen":
        let f = NSScreen.main?.frame ?? .zero
        reply(["w": f.width, "h": f.height])
    case "window_shot":
        guard let app = runningApp(msg["app"]) else { reply(error: "app not running"); return }
        let c = (msg["crop"] as? [Double]).flatMap { $0.count == 4 ? CGRect(x: $0[0], y: $0[1], width: $0[2], height: $0[3]) : nil }
        if let shot = windowShot(app, maxWidth: CGFloat(msg["maxWidth"] as? Double ?? 1280), crop: c, zoom: CGFloat(msg["zoom"] as? Double ?? 2.5)) { reply(shot) } else { reply(error: "no visible window (or Screen Recording permission missing)") }
    case "mouse":
        // x, y and points are screen points (top-left origin)
        let action = msg["action"] as? String ?? "click"
        var pts: [(CGPoint, Double)] = []
        if let raw = msg["points"] as? [[Double]] { pts = raw.map { (CGPoint(x: $0[0], y: $0[1]), $0.count > 2 ? $0[2] : 8) } }
        else { pts = [(CGPoint(x: msg["x"] as? Double ?? 0, y: msg["y"] as? Double ?? 0), 0)] }
        if let to = msg["to"] as? [Double], to.count == 2 { // a drag: a smooth, slightly uneven path to the target
            let a = pts[0].0, b = CGPoint(x: to[0], y: to[1]), n = 24
            for i in 1...n { let t = Double(i) / Double(n), e = t * t * (3 - 2 * t)
                pts.append((CGPoint(x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e + sin(t * .pi) * 6), 12)) }
        }
        if let f = pts.first?.0 { DispatchQueue.main.async { overlay.ghost(agent, x: f.x, y: f.y, color: colorFor(agent), label: msg["label"] as? String ?? action) } }
        workQueue.async {
            if stopped(msg) { reply(blocked("Stopped")); return }
            guard let target = runningApp(msg["app"]) else { reply(blocked("Target app not running")); return }
            reply(mouseGesture(action, points: pts, typeAfter: msg["type"] as? String, app: target, msg: msg))
        }
        return
    case "draw":
        DispatchQueue.main.async { overlay.draw(msg) }
        reply()
    case "tile":
        let apps = (msg["apps"] as? [String] ?? []).compactMap { runningApp($0) }
        guard apps.count >= 2 else { reply(error: "both apps must be running") ; return }
        if let e = tile(apps) { reply(error: e); return }
        // Read the frames back, so Blink can check the windows really moved (some windows refuse a size).
        usleep(150_000)
        let screen = NSScreen.main?.visibleFrame ?? .zero, full = NSScreen.main?.frame ?? .zero
        let width = (screen.width / CGFloat(apps.count)).rounded(.down), top = full.maxY - screen.maxY
        let frames: [[String: Any]] = apps.enumerated().map { i, app in
            let el = prepared(app)
            let w = axElement(el, kAXFocusedWindowAttribute) ?? axElement(el, kAXMainWindowAttribute)
            let f = w.flatMap { axFrame($0) } ?? .zero
            return ["app": app.localizedName ?? "", "x": f.minX, "y": f.minY, "w": f.width, "h": f.height,
                    "wantX": screen.minX + CGFloat(i) * width, "wantY": top, "wantW": width]
        }
        reply(["frames": frames])
    case "front_window":
        // A cheap look at what's in front, for checking an action's outcome: app, window title and, for a browser,
        // the page address. No page text.
        guard let a = NSWorkspace.shared.frontmostApplication else { reply(error: "no app in front"); return }
        let el = prepared(a)
        let w = axElement(el, kAXFocusedWindowAttribute) ?? axElement(el, kAXMainWindowAttribute)
        var url = ""
        if let w {
            if let d = axString(w, "AXDocument"), !d.isEmpty { url = d }
            var queue: [(AXUIElement, Int)] = [(w, 0)], seen = 0
            while url.isEmpty, !queue.isEmpty, seen < 400 {
                let (node, depth) = queue.removeFirst(); seen += 1
                if axString(node, kAXRoleAttribute) == "AXWebArea" {
                    if let u = axAttr(node, "AXURL") { url = (u as? URL)?.absoluteString ?? "\(u)" }
                    break
                }
                if depth < 8, let kids = axAttr(node, kAXChildrenAttribute) as? [AXUIElement] { queue.append(contentsOf: kids.map { ($0, depth + 1) }) }
            }
        }
        reply(["app": a.localizedName ?? "", "title": w.flatMap { axString($0, kAXTitleAttribute) } ?? "", "url": url, "trusted": AXIsProcessTrusted()])
    case "volume":
        // System output volume, 0-100. set: a level; change: a step up or down; mute: true or false.
        DispatchQueue.main.async {
            func run(_ src: String) -> String? {
                var err: NSDictionary?
                let out = NSAppleScript(source: src)?.executeAndReturnError(&err)
                return err == nil ? (out?.stringValue ?? "") : nil
            }
            guard let now = run("output volume of (get volume settings)").flatMap({ Int($0) }) else { reply(error: "can't read the volume"); return }
            if let mute = msg["mute"] as? Bool { _ = run("set volume output muted \(mute)") }
            var level = now
            if let set = msg["set"] as? Int { level = set } else if let change = msg["change"] as? Int { level = now + change }
            level = max(0, min(100, level))
            if level != now { _ = run("set volume output volume \(level)") }
            let after = run("output volume of (get volume settings)").flatMap { Int($0) } ?? -1
            let muted = run("output muted of (get volume settings)") == "true"
            reply(["before": now, "volume": after, "muted": muted])
        }
    #if BLINK_APP_SHELL
    case "desktop_event":
        guard let name = msg["name"] as? String, !name.isEmpty else { reply(error: "desktop_event requires a name"); return }
        if name == "orchestrator_ready" { orchestratorReady = true }
        desktop?.receive(name, data: msg["data"] ?? [:])
        reply()
    #endif
    case "hud":
        let text = msg["text"] as? String ?? "", state = msg["state"] as? String ?? ""
        DispatchQueue.main.async {
            overlay.setHud(text, state: state)
            #if BLINK_APP_SHELL
            desktop?.receive("hud", data: ["text": text, "state": state])
            #endif
        }
        reply()
    case "ghost":
        let x = CGFloat(msg["x"] as? Double ?? 0), y = CGFloat(msg["y"] as? Double ?? 0)
        DispatchQueue.main.async { overlay.ghost(agent, x: x, y: y, color: colorFor(agent), label: msg["label"] as? String ?? "") }
        reply()
    case "listen":
        if msg["on"] as? Bool == false { DispatchQueue.main.async { listener?.stop() }; reply(); return }
        let l = Listener(locale: msg["locale"] as? String ?? "en-US", silenceMs: msg["silenceMs"] as? Int ?? 550, mode: msg["mode"] as? String ?? "ptt")
        if let keycode = msg["pttKeyCode"] as? NSNumber { pttKeyCode = keycode.uint16Value }
        if let stt = msg["stt"] as? String { l.whisper = stt == "whisper" }
        l.onDeviceOnly = msg["onDeviceOnly"] as? Bool ?? false
        l.hints = (msg["hints"] as? [String] ?? []).prefix(100).map { $0 }
        listener = l
        l.start { err in if let err { reply(error: err) } else { reply() } }
    case "speech_hints":
        // New names (an app installed, a profile added): used from the next phrase on.
        let h = (msg["hints"] as? [String] ?? []).prefix(100).map { $0 }
        DispatchQueue.main.async { listener?.hints = h }
        reply()
    case "quit":
        reply()
        #if BLINK_APP_SHELL
        DispatchQueue.main.async {
            if let appShell { appShell.application.terminate(appShell.application) }
            else { listener?.stop(); nativeTransport?.close(); exit(0) }
        }
        #else
        exit(0)
        #endif
    default:
        reply(error: "unknown cmd \(cmd)")
    }
}

// MARK: - Main

func route(_ incoming: [String: Any]) {
    var msg = incoming
    msg["_received"] = nowMs() // when it arrived: a stop drops acting commands received before it
    let cmd = msg["cmd"] as? String ?? ""
    // UI and speech work on the main thread; everything else runs concurrently so agents don't queue behind each other.
    if ["hud", "ghost", "listen", "applescript", "desktop_event"].contains(cmd) { DispatchQueue.main.async { handle(msg) } }
    else { workQueue.async { handle(msg) } }
}

func emitReady() {
    emit(["event": "ready", "actionPolicy": 1, "accessibility": AXIsProcessTrusted(), "pid": Int(ProcessInfo.processInfo.processIdentifier),
          "emergencyStop": stopKey?.combo ?? "off"])
}
// The emergency stop shortcut works whichever app is in front (it needs the Accessibility permission Blink already has).
func installStopKeyMonitors() {
    NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { handleStopKey($0) }
    NSEvent.addLocalMonitorForEvents(matching: .keyDown) { handleStopKey($0); return $0 }
}

let app = NSApplication.shared
#if BLINK_APP_SHELL
if BlinkPaths.isPackaged {
    let shell = AppShell(application: app)
    guard shell.prepare() else { exit(0) } // another Blink.app already owns the private socket
    appShell = shell
    nativeTransport = shell.transport
} else {
    app.setActivationPolicy(.accessory)
    nativeTransport = StdioTransport()
}
overlay = Overlay()
desktop = DesktopWindow()
appShell?.desktop = desktop
desktop?.onRestart = { appShell?.restart() }
if let page = BlinkPaths.desktop() { desktop?.load(page) }
if appShell != nil { desktop?.show(section: "Home") }
nativeTransport?.onMessage = { msg in route(msg) }
nativeTransport?.onConnect = {
    desktop?.receive("node", data: ["connected": true, "ok": true])
    emitReady()
}
nativeTransport?.onDisconnect = {
    orchestratorReady = false
    listener?.stop()
    if appShell != nil {
        appShell?.nodeDisconnected()
        desktop?.receive("node", data: ["connected": false, "ok": false, "error": "Orchestrator disconnected. Use Restart to reconnect."])
    } else {
        nativeTransport?.close()
        exit(0)
    }
}
installStopKeyMonitors()
if let appShell { appShell.start() } else { nativeTransport?.start() }
NSEvent.addGlobalMonitorForEvents(matching: .flagsChanged) { handleFlags($0) }
NSEvent.addLocalMonitorForEvents(matching: .flagsChanged) { handleFlags($0); return $0 }
app.run()
#else
app.setActivationPolicy(.accessory)
overlay = Overlay()
Thread.detachNewThread {
    while let line = readLine(strippingNewline: true) {
        guard let data = line.data(using: .utf8),
              let msg = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
        route(msg)
    }
    exit(0)
}
NSEvent.addGlobalMonitorForEvents(matching: .flagsChanged) { handleFlags($0) }
NSEvent.addLocalMonitorForEvents(matching: .flagsChanged) { handleFlags($0); return $0 }
installStopKeyMonitors()
emitReady()
app.run()
#endif
