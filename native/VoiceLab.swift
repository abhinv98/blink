// Blink voice lab: hands-free speech capture and transcription only. It never acts on the Mac and never talks to
// blinkd. It listens to the microphone (or replays a file through the same path), finds each utterance from the
// audio itself (energy-based voice activity detection with an adaptive noise floor), keeps 300 ms before speech,
// waits 500 ms of silence after a sentence that looks complete and 1,500 ms after one that ends mid-phrase, then
// transcribes the same audio with Apple's on-device recogniser in each locale asked for. One JSON line per event.
//
//   voicelab [--file in.wav] [--out dir] [--locales en-US,en-IN] [--hints file] [--preroll 300] [--complete 500]
//            [--incomplete 1500] [--max 30000] [--margin 10]
import Foundation
import AVFoundation
import Speech

setvbuf(stdout, nil, _IOLBF, 0)
// macOS checks microphone and speech permission against the app that started a program. Started from an editor that
// doesn't declare speech recognition, that check fails, so the lab starts itself again as its own process (its own
// Info.plist then counts). Same arguments, same output.
if ProcessInfo.processInfo.environment["VOICELAB_CHILD"] == nil,
   let sym = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_spawnattrs_setdisclaim") {
    typealias Disclaim = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32
    var attr: posix_spawnattr_t?
    posix_spawnattr_init(&attr)
    _ = unsafeBitCast(sym, to: Disclaim.self)(&attr, 1)
    setenv("VOICELAB_CHILD", "1", 1)
    let args = CommandLine.arguments
    var argv: [UnsafeMutablePointer<CChar>?] = args.map { strdup($0) } + [nil]
    var pid: pid_t = 0
    if posix_spawn(&pid, CommandLine.arguments[0].hasPrefix("/") ? args[0] : FileManager.default.currentDirectoryPath + "/" + args[0], nil, &attr, &argv, environ) == 0 {
        signal(SIGINT, SIG_IGN)
        var status: Int32 = 0
        waitpid(pid, &status, 0)
        exit((status >> 8) & 0xff)
    }
}
func emit(_ d: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: d), let s = String(data: data, encoding: .utf8) { print(s); fflush(stdout) }
}
func now() -> Double { Date().timeIntervalSince1970 * 1000 }

// ---------- options ----------
var file: String?, outDir = NSTemporaryDirectory(), locales = ["en-US", "en-IN"], hints: [String] = []
var prerollMs = 300, completeMs = 500, incompleteMs = 1500, maxMs = 30000
var marginDb: Float = 10
var minPeakDb: Float = -35, minSpeechMs = 300, fastMs = 350
var asr = true
do {
    var a = Array(CommandLine.arguments.dropFirst())
    while !a.isEmpty {
        let k = a.removeFirst(), v = a.isEmpty ? "" : a.removeFirst()
        switch k {
        case "--file": file = v
        case "--out": outDir = v
        case "--locales": locales = v.split(separator: ",").map(String.init)
        case "--hints": hints = ((try? String(contentsOfFile: v, encoding: .utf8)) ?? "").split(separator: "\n").map(String.init).filter { !$0.isEmpty }
        case "--preroll": prerollMs = Int(v) ?? prerollMs
        case "--complete": completeMs = Int(v) ?? completeMs
        case "--incomplete": incompleteMs = Int(v) ?? incompleteMs
        case "--max": maxMs = Int(v) ?? maxMs
        case "--margin": marginDb = Float(v) ?? marginDb
        case "--min-peak": minPeakDb = Float(v) ?? minPeakDb
        case "--no-asr": asr = false; if !v.isEmpty { a.insert(v, at: 0) } // voice detection only, no recognition
        default: emit(["event": "error", "error": "unknown option \(k)"]); exit(2)
        }
    }
}
try? FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)

let rate: Double = 16000
let frame = 320 // 20 ms
let target = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: 1, interleaved: false)!
// A sentence that stops on one of these words is almost never finished ("open the…", "search for…").
let dangling: Set<String> = ["open", "close", "quit", "search", "find", "go", "play", "type", "show", "the", "a", "an", "to", "and",
    "for", "in", "on", "of", "my", "then", "with", "about", "called", "named", "into", "from", "at", "is", "what", "which", "how",
    "can", "could", "please", "also", "add", "make", "write", "send", "tell", "but", "or", "so", "if", "switch", "that", "this", "all"]

final class Box { let lock = NSLock(); var partial = ""; var final: String?; var finalAt: Double = 0
    func set(_ t: String, final f: Bool) { lock.lock(); partial = t; if f { final = t; finalAt = now() }; lock.unlock() }
    func get() -> (String, String?, Double) { lock.lock(); defer { lock.unlock() }; return (partial, final, finalAt) } }

func buffer(_ s: ArraySlice<Float>) -> AVAudioPCMBuffer {
    let b = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: AVAudioFrameCount(max(1, s.count)))!
    b.frameLength = AVAudioFrameCount(s.count)
    s.withUnsafeBufferPointer { p in b.floatChannelData![0].update(from: p.baseAddress!, count: s.count) }
    return b
}
func writeWav(_ samples: [Float], _ path: String) {
    let settings: [String: Any] = [AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: rate, AVNumberOfChannelsKey: 1, AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false]
    if let f = try? AVAudioFile(forWriting: URL(fileURLWithPath: path), settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false) { try? f.write(from: buffer(samples[...])) }
}
func recogniser(_ id: String) -> SFSpeechRecognizer? {
    guard let r = SFSpeechRecognizer(locale: Locale(identifier: id)), r.isAvailable, r.supportsOnDeviceRecognition else { return nil }
    return r
}

// ---------- the utterance finder ----------
final class Lab {
    let proc = DispatchQueue(label: "vad"), fin = DispatchQueue(label: "finish")
    let pending = DispatchGroup()
    let primary = asr ? recogniser(locales.first ?? "en-US") : nil
    var ring: [Float] = [], cur: [Float] = []
    var speaking = false, streak = 0, silence = 0, held = false, n = 0, speechFrames = 0
    var quiet: [Float] = [], noise: Float = -60, peak: Float = -120, clipped = 0
    var audioMs: Double = 0, speechStart: Double = 0, lastSpeech: Double = 0
    var live: SFSpeechAudioBufferRecognitionRequest?, task: SFSpeechRecognitionTask?, box = Box()
    var carry: [Float] = []
    var winPeak: Float = -200, winZeros = 0, winFrames = 0
    var fast = false // the driver says the words so far are a complete command: end after fastMs of silence

    func feed(_ s: [Float]) { proc.async { self.carry += s; while self.carry.count >= frame { let f = Array(self.carry.prefix(frame)); self.carry.removeFirst(frame); self.step(f) } } }

    private func step(_ f: [Float]) {
        audioMs += 20
        var sum: Float = 0
        for x in f { sum += x * x; if abs(x) >= 0.99 { clipped += 1 } }
        let db = 20 * log10(sqrt(sum / Float(f.count)) + 1e-9)
        // Once a second: how loud the mic is, and whether it sends anything but exact zeros.
        winPeak = max(winPeak, db); winFrames += 1; if sum == 0 { winZeros += 1 }
        if winFrames == 50 { emit(["event": "level", "peakDb": Int(max(winPeak, -180)), "silentPct": winZeros * 2]); winPeak = -200; winZeros = 0; winFrames = 0 }
        let isSpeech = db > max(noise + marginDb, -45)
        if !speaking {
            ring += f; if ring.count > prerollMs * 16 { ring.removeFirst(ring.count - prerollMs * 16) }
            if isSpeech { streak += 1 } else {
                streak = 0
                if db > -100 { quiet.append(db); if quiet.count > 150 { quiet.removeFirst() } } // exact zeros (a Bluetooth mic between words) aren't room noise
                if quiet.isEmpty { return }
                let sorted = quiet.sorted(); noise = sorted[Int(Double(sorted.count) * 0.2)]
            }
            if streak >= 3 { begin() }
            return
        }
        cur += f
        live?.append(buffer(f[...]))
        if isSpeech { silence = 0; lastSpeech = audioMs; peak = max(peak, db); speechFrames += 1 } else { silence += 1 }
        let quietMs = silence * 20
        let words = box.get().0.lowercased().split(separator: " ")
        let incomplete = words.isEmpty || dangling.contains(String(words.last!))
        if quietMs >= completeMs && incomplete && !held { held = true; emit(["event": "hold", "word": words.last.map(String.init) ?? "", "t": audioMs]) }
        if quietMs >= (fast ? fastMs : incomplete ? incompleteMs : completeMs) || audioMs - speechStart >= Double(maxMs) { end(quietMs) }
    }
    private func begin() {
        speaking = true; streak = 0; silence = 0; held = false; peak = -120; clipped = 0; speechFrames = 3; fast = false
        speechStart = audioMs - Double(ring.count) / 16; lastSpeech = audioMs; cur = ring; ring = []
        box = Box()
        if let r = primary {
            let req = SFSpeechAudioBufferRecognitionRequest()
            req.requiresOnDeviceRecognition = true; req.shouldReportPartialResults = true; req.addsPunctuation = false
            req.taskHint = .dictation; req.contextualStrings = hints
            let b = box
            task = r.recognitionTask(with: req) { res, _ in
                guard let res else { return }
                let t = res.bestTranscription.formattedString
                if t != b.get().0 { emit(["event": "partial", "text": t]) }
                b.set(t, final: res.isFinal)
            }
            req.append(buffer(cur[...]))
            live = req
        }
        emit(["event": "speech_start", "t": speechStart, "noiseDb": noise])
    }
    private func end(_ quietMs: Int) {
        speaking = false
        // Too quiet or too short to be someone talking into the mic (a cough, a click, a voice across the room).
        if peak < minPeakDb || speechFrames * 20 < minSpeechMs {
            task?.cancel(); live = nil; task = nil; cur = []
            emit(["event": "ignored", "peakDb": Int(peak), "speechMs": speechFrames * 20]); return
        }
        n += 1
        let samples = cur, req = live, b = box, idx = n, waited = quietMs, wasHeld = held
        let speechMs = lastSpeech - speechStart, startT = speechStart, pk = peak, nz = noise, clip = clipped
        let endedAt = now(), liveTask = task
        cur = []; live = nil; task = nil
        let path = (outDir as NSString).appendingPathComponent(String(format: "utt-%03d.wav", idx))
        pending.enter()
        fin.async {
            writeWav(samples, path)
            req?.endAudio()
            let (livePartial, _, _) = b.get()
            liveTask?.cancel() // one on-device request at a time from here on
            var results: [String: Any] = [:]
            _ = endedAt
            for id in locales where asr {
                guard let r = recogniser(id) else { results[id] = ["text": "", "ms": -1, "error": "no on-device model"]; continue }
                let req = SFSpeechURLRecognitionRequest(url: URL(fileURLWithPath: path))
                req.requiresOnDeviceRecognition = true; req.addsPunctuation = false; req.taskHint = .dictation; req.contextualStrings = hints
                let done = DispatchSemaphore(value: 0), t0 = now(); var text = ""
                r.recognitionTask(with: req) { res, err in
                    if let res { text = res.bestTranscription.formattedString; if res.isFinal { done.signal() } } else if err != nil { done.signal() }
                }
                _ = done.wait(timeout: .now() + 10)
                results[id] = ["text": text, "ms": Int(now() - t0)]
            }
            emit(["event": "utterance", "n": idx, "live": livePartial, "file": path, "startMs": Int(startT), "speechMs": Int(speechMs), "endpointMs": waited,
                  "heldForIncomplete": wasHeld, "peakDb": Int(pk), "noiseDb": Int(nz), "clippedSamples": clip, "results": results])
            self.pending.leave()
        }
    }
    // End of a file: what's still being said finishes as if the speaker stopped.
    func flush() { proc.sync { if speaking { for _ in 0..<(incompleteMs / 20 + 2) { step([Float](repeating: 0, count: frame)) } } } }
}

// ---------- audio in ----------
let lab = Lab()
func converter(from: AVAudioFormat) -> (AVAudioPCMBuffer) -> [Float] {
    let conv = AVAudioConverter(from: from, to: target)!
    return { buf in
        let cap = AVAudioFrameCount(Double(buf.frameLength) * rate / buf.format.sampleRate) + 64
        guard let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: cap) else { return [] }
        var given = false, err: NSError?
        conv.convert(to: out, error: &err) { _, status in
            if given { status.pointee = .noDataNow; return nil }
            given = true; status.pointee = .haveData; return buf
        }
        return Array(UnsafeBufferPointer(start: out.floatChannelData![0], count: Int(out.frameLength)))
    }
}

if asr {
    let auth = DispatchSemaphore(value: 0); var st = SFSpeechRecognizerAuthorizationStatus.notDetermined
    SFSpeechRecognizer.requestAuthorization { s in st = s; auth.signal() }; auth.wait()
    if st != .authorized { emit(["event": "error", "error": "speech recognition permission: \(["not determined", "denied", "restricted", "authorized"][Int(st.rawValue)]). Allow Blink voice lab in System Settings → Privacy & Security → Speech Recognition"]); exit(1) }
}
if asr && lab.primary == nil { emit(["event": "error", "error": "no on-device recogniser for \(locales.first ?? "")"]) }

if let file {
    guard let f = try? AVAudioFile(forReading: URL(fileURLWithPath: file)) else { emit(["event": "error", "error": "can't read \(file)"]); exit(1) }
    let conv = converter(from: f.processingFormat)
    emit(["event": "ready", "source": file, "sampleRate": f.processingFormat.sampleRate, "channels": f.processingFormat.channelCount])
    // Off the main thread: the recogniser delivers its results on the main run loop.
    Thread {
        while true {
            guard let b = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: 4096), (try? f.read(into: b)) != nil, b.frameLength > 0 else { break }
            lab.feed(conv(b))
            Thread.sleep(forTimeInterval: Double(b.frameLength) / f.processingFormat.sampleRate) // real time, so live recognition keeps up
        }
        lab.flush()
        lab.pending.wait()
        emit(["event": "done"])
        exit(0)
    }.start()
    RunLoop.main.run()
}

let mic = DispatchSemaphore(value: 0); var micOk = false
AVCaptureDevice.requestAccess(for: .audio) { ok in micOk = ok; mic.signal() }
mic.wait()
guard micOk else { emit(["event": "error", "error": "microphone permission denied"]); exit(1) }
// A Bluetooth headset switches to its headset mode (16 kHz, with the mic) only once something listens, and macOS
// stops the audio engine when the format changes. So the mic is (re)started with a fresh engine on every change, and
// again if no sound arrives at all.
var engine = AVAudioEngine()
var lastAudio = now(), restarts = 0, taps = 0, inFrames = 0, outFrames = 0
func startMic(_ why: String?) {
    engine.inputNode.removeTap(onBus: 0); engine.stop()
    engine = AVAudioEngine()
    let input = engine.inputNode, fmt = input.outputFormat(forBus: 0)
    guard fmt.sampleRate > 0, fmt.channelCount > 0 else { emit(["event": "error", "error": "the microphone isn't available"]); return }
    // No format for the tap: macOS gives the bus's own, so a format that changes mid-restart can't make the tap throw.
    var conv: ((AVAudioPCMBuffer) -> [Float])?, convFmt: AVAudioFormat?
    input.installTap(onBus: 0, bufferSize: 2048, format: nil) { b, _ in
        if convFmt != b.format { conv = converter(from: b.format); convFmt = b.format }
        lastAudio = now(); let out = conv!(b); taps += 1; inFrames += Int(b.frameLength); outFrames += out.count
        lab.feed(out)
    }
    do { try engine.start() } catch { emit(["event": "error", "error": "can't start the microphone: \(error.localizedDescription)"]); return }
    lastAudio = now()
    emit(["event": why == nil ? "ready" : "mic_restart", "source": "microphone", "mic": AVCaptureDevice.default(for: .audio)?.localizedName ?? "?", "sampleRate": fmt.sampleRate, "channels": fmt.channelCount, "reason": why ?? ""])
}
NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: nil, queue: .main) { _ in restarts += 1; startMic("the microphone's format changed") }
startMic(nil)
Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in
    if ProcessInfo.processInfo.environment["VOICELAB_DEBUG"] != nil { emit(["event": "debug", "taps": taps, "inFrames": inFrames, "outFrames": outFrames]) }
    if now() - lastAudio > 2500 { restarts += 1; startMic(restarts > 6 ? "still no sound from the microphone: check System Settings → Sound → Input" : "no sound from the microphone") }
}
// Ends when stdin closes (the driver quits).
Thread {
    while let l = readLine() { if l == "fast" || l == "slow" { let f = l == "fast"; lab.proc.async { lab.fast = f } } }
    engine.stop(); lab.flush(); lab.pending.wait(); emit(["event": "done"]); exit(0)
}.start()
RunLoop.main.run()
