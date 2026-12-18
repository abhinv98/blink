// macOS 26's speech recognition (SpeechAnalyzer), for the voice test: reads WAV paths from stdin, one per line, and
// prints one JSON line per file with what each engine heard and how long it took. Engines: "dictation"
// (DictationTranscriber, short-dictation preset, made for short commands, with the expected names as contextual
// strings) and "speech" (SpeechTranscriber, Apple's general model, which takes no contextual strings). On-device only;
// it downloads Apple's models only with --install; otherwise a missing one is reported.
//
//   transcribe26 [--locales en-US,en-IN] [--engines dictation,speech] [--hints file] [--status] [--install]
import Foundation
import AVFoundation
import Speech

setvbuf(stdout, nil, _IOLBF, 0)
func emit(_ d: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: d), let s = String(data: data, encoding: .utf8) { print(s); fflush(stdout) }
}
func now() -> Double { Date().timeIntervalSince1970 * 1000 }

var locales = ["en-US", "en-IN"], engines = ["dictation", "speech"], hints: [String] = [], statusOnly = false, install = false
do {
    var a = Array(CommandLine.arguments.dropFirst())
    while !a.isEmpty {
        let k = a.removeFirst()
        switch k {
        case "--locales": locales = a.removeFirst().split(separator: ",").map(String.init)
        case "--engines": engines = a.removeFirst().split(separator: ",").map(String.init)
        case "--hints": hints = ((try? String(contentsOfFile: a.removeFirst(), encoding: .utf8)) ?? "").split(separator: "\n").map(String.init).filter { !$0.isEmpty }
        case "--status": statusOnly = true
        case "--install": install = true // downloads Apple's speech models for these locales: only when asked
        default: emit(["event": "error", "error": "unknown option \(k)"]); exit(2)
        }
    }
}

func module(_ engine: String, _ locale: String) -> any SpeechModule {
    let l = Locale(identifier: locale)
    return engine == "speech" ? SpeechTranscriber(locale: l, preset: .transcription) : DictationTranscriber(locale: l, preset: .shortDictation)
}
func statusName(_ s: AssetInventory.Status) -> String {
    switch s { case .unsupported: return "unsupported"; case .supported: return "supported, not installed"; case .downloading: return "downloading"; case .installed: return "installed"; @unknown default: return "unknown" }
}

func transcribe(_ path: String, engine: String, locale: String) async -> [String: Any] {
    let t0 = now()
    do {
        let file = try AVAudioFile(forReading: URL(fileURLWithPath: path))
        let m = module(engine, locale)
        let context = AnalysisContext()
        if engine == "dictation" && !hints.isEmpty { context.contextualStrings[.general] = Array(hints.prefix(100)) }
        // Results are collected while the file is analysed.
        let collect = Task { () -> String in
            var text = ""
            if let d = m as? DictationTranscriber { for try await r in d.results { text = String(r.text.characters) } }
            else if let s = m as? SpeechTranscriber { var parts: [String] = []; for try await r in s.results { parts.append(String(r.text.characters)) }; text = parts.joined(separator: " ") }
            return text
        }
        let analyzer = try await SpeechAnalyzer(inputAudioFile: file, modules: [m], options: .init(priority: .userInitiated, modelRetention: .processLifetime),
                                                analysisContext: context, finishAfterFile: true)
        _ = analyzer
        let text = try await collect.value.trimmingCharacters(in: .whitespaces)
        return ["text": text, "ms": Int(now() - t0)]
    } catch {
        return ["text": "", "ms": Int(now() - t0), "error": "\(error.localizedDescription)"]
    }
}

let done = DispatchSemaphore(value: 0)
Task {
    var ready: [String] = []
    for e in engines { for l in locales {
        let s = await AssetInventory.status(forModules: [module(e, l)])
        emit(["event": "status", "engine": e, "locale": l, "status": statusName(s)])
        if install && s == .supported, let req = try? await AssetInventory.assetInstallationRequest(supporting: [module(e, l)]) {
            emit(["event": "installing", "engine": e, "locale": l])
            do { try await req.downloadAndInstall(); emit(["event": "installed", "engine": e, "locale": l]); ready.append("\(e)|\(l)"); continue }
            catch { emit(["event": "error", "engine": e, "locale": l, "error": error.localizedDescription]) }
        }
        if s == .installed { ready.append("\(e)|\(l)") }
    } }
    if statusOnly { done.signal(); return }
    while let line = readLine() {
        let path = line.trimmingCharacters(in: .whitespaces)
        if path.isEmpty { continue }
        var results: [String: Any] = [:]
        for key in ready {
            let p = key.split(separator: "|").map(String.init)
            results["\(p[0]) \(p[1])"] = await transcribe(path, engine: p[0], locale: p[1])
        }
        emit(["event": "result", "file": path, "results": results])
    }
    done.signal()
}
done.wait()
