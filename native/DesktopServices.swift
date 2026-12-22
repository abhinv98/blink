#if BLINK_APP_SHELL
import Foundation
import Security
import CryptoKit

enum KeychainStore {
    private static let service = "blink"
    private static let account = "anthropic-api-key"
    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }

    static func apiKey() -> String? {
        var request = query
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        guard SecItemCopyMatching(request as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func saveAPIKey(_ value: String) throws {
        if value.isEmpty {
            let status = SecItemDelete(query as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else { throw error(status) }
            return
        }
        var attributes = query
        attributes[kSecValueData as String] = Data(value.utf8)
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        var status = SecItemAdd(attributes as CFDictionary, nil)
        if status == errSecDuplicateItem {
            status = SecItemUpdate(query as CFDictionary, [
                kSecValueData as String: Data(value.utf8),
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            ] as CFDictionary)
        }
        guard status == errSecSuccess else { throw error(status) }
    }

    private static func error(_ status: OSStatus) -> NSError {
        let message = (SecCopyErrorMessageString(status, nil) as String?) ?? "Keychain error \(status)"
        return NSError(domain: "BlinkKeychain", code: Int(status), userInfo: [NSLocalizedDescriptionKey: message])
    }
}

enum SettingsStore {
    static func current() -> [String: Any] {
        let current = BlinkPaths.support.appendingPathComponent("config.json")
        let legacy = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true).appendingPathComponent(".blink/config.json")
        for url in [current, legacy] {
            if let data = try? Data(contentsOf: url),
               let settings = try? JSONSerialization.jsonObject(with: data) as? [String: Any] { return settings }
        }
        return [:]
    }

    static func save(_ settings: [String: Any]) throws {
        var clean = settings
        var suppliedKey: String?
        var hasSuppliedKey = false
        for key in settings.keys {
            let normalized = key.lowercased().filter { $0.isLetter || $0.isNumber }
            if normalized == "anthropicapikey" || normalized == "apikey" {
                suppliedKey = settings[key] as? String ?? ""
                hasSuppliedKey = true
                clean.removeValue(forKey: key)
            }
        }
        guard JSONSerialization.isValidJSONObject(clean) else {
            throw NSError(domain: "BlinkSettings", code: 1, userInfo: [NSLocalizedDescriptionKey: "Settings are not valid JSON"])
        }
        let manager = FileManager.default
        try manager.createDirectory(at: BlinkPaths.support, withIntermediateDirectories: true)
        try manager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: BlinkPaths.support.path)
        let destination = BlinkPaths.support.appendingPathComponent("config.json")
        // Desktop settings are a partial edit: preserve model choices and legacy terminal settings.
        var merged = current()
        for (key, value) in clean { merged[key] = value }
        guard JSONSerialization.isValidJSONObject(merged) else {
            throw NSError(domain: "BlinkSettings", code: 2, userInfo: [NSLocalizedDescriptionKey: "Settings could not be merged safely"])
        }
        let data = try JSONSerialization.data(withJSONObject: merged, options: [.prettyPrinted, .sortedKeys])
        let staging = BlinkPaths.support.appendingPathComponent(".config-\(UUID().uuidString).tmp")
        do {
            try data.write(to: staging, options: .atomic)
            try manager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: staging.path)
            if manager.fileExists(atPath: destination.path) {
                _ = try manager.replaceItemAt(destination, withItemAt: staging)
            } else {
                try manager.moveItem(at: staging, to: destination)
            }
            try manager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: destination.path)
        } catch {
            try? manager.removeItem(at: staging)
            throw error
        }
        if hasSuppliedKey { try KeychainStore.saveAPIKey(suppliedKey ?? "") }
    }
}

final class WhisperDownloader: NSObject, URLSessionDownloadDelegate {
    private static let modelURL = URL(string: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin")!
    private static let metadataURL = URL(string: "https://huggingface.co/api/models/ggerganov/whisper.cpp/tree/main")!

    private var session: URLSession?
    private var task: URLSessionDownloadTask?
    private var staging: URL?
    private var expectedSHA256: String?
    private var expectedBytes: Int64 = 0
    private var progress: (([String: Any]) -> Void)?
    private var completion: ((URL?, String?) -> Void)?
    private var completed = false

    private var destination: URL { BlinkPaths.support.appendingPathComponent("models/ggml-small-q5_1.bin") }

    func start(progress: @escaping ([String: Any]) -> Void, completion: @escaping (URL?, String?) -> Void) {
        if FileManager.default.fileExists(atPath: destination.path) {
            completion(destination, nil)
            return
        }
        guard self.completion == nil else { completion(nil, "A model download is already in progress"); return }
        completed = false
        self.progress = progress
        self.completion = completion
        emit(["stage": "metadata"])
        URLSession.shared.dataTask(with: Self.metadataURL) { [weak self] data, response, _ in
            guard let self else { return }
            // Checksums are optional: older Hugging Face metadata endpoints did not expose LFS OIDs.
            if let http = response as? HTTPURLResponse, http.statusCode == 200, let data {
                do { try self.readMetadata(data) } catch { self.fail(error.localizedDescription); return }
            }
            self.beginDownload()
        }.resume()
    }

    private func readMetadata(_ data: Data) throws {
        let json = try JSONSerialization.jsonObject(with: data)
        let file = (json as? [[String: Any]])?.first { ($0["path"] as? String) == "ggml-small-q5_1.bin" }
        guard let file else {
            throw NSError(domain: "BlinkWhisper", code: 1, userInfo: [NSLocalizedDescriptionKey: "Official model metadata is missing ggml-small-q5_1.bin"])
        }
        if let size = file["size"] as? NSNumber { expectedBytes = size.int64Value }
        let lfs = file["lfs"] as? [String: Any]
        let raw = (lfs?["oid"] as? String) ?? (file["sha256"] as? String)
        guard let raw else { return }
        let checksum = raw.hasPrefix("sha256:") ? String(raw.dropFirst(7)) : raw
        guard checksum.count == 64, checksum.allSatisfy({ $0.isHexDigit }) else {
            throw NSError(domain: "BlinkWhisper", code: 2, userInfo: [NSLocalizedDescriptionKey: "Official model checksum metadata is invalid"])
        }
        expectedSHA256 = checksum.lowercased()
    }

    private func beginDownload() {
        let configuration = URLSessionConfiguration.default
        configuration.timeoutIntervalForRequest = 60
        configuration.timeoutIntervalForResource = 60 * 60
        let session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
        self.session = session
        task = session.downloadTask(with: Self.modelURL)
        task?.resume()
        emit(["stage": "downloading", "bytes": 0, "totalBytes": expectedBytes])
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                    totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        let total = totalBytesExpectedToWrite > 0 ? totalBytesExpectedToWrite : expectedBytes
        var event: [String: Any] = ["stage": "downloading", "bytes": totalBytesWritten, "totalBytes": total]
        if total > 0 { event["fraction"] = min(1, Double(totalBytesWritten) / Double(total)) }
        emit(event)
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        do {
            let manager = FileManager.default
            let models = destination.deletingLastPathComponent()
            try manager.createDirectory(at: models, withIntermediateDirectories: true)
            try manager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: models.path)
            let staging = models.appendingPathComponent(".ggml-small-q5_1-\(UUID().uuidString).download")
            try manager.moveItem(at: location, to: staging)
            self.staging = staging
        } catch {
            fail(error.localizedDescription)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if completed { return }
        if let error { fail(error.localizedDescription); return }
        guard staging != nil else { if !completed { fail("Model download did not produce a file") }; return }
        emit(["stage": "verifying"])
        DispatchQueue.global(qos: .utility).async { [weak self] in self?.verifyAndInstall() }
    }

    private func verifyAndInstall() {
        guard let staging else { return }
        do {
            let manager = FileManager.default
            if expectedBytes > 0 {
                let size = (try manager.attributesOfItem(atPath: staging.path)[.size] as? NSNumber)?.int64Value ?? 0
                guard size == expectedBytes else { throw downloadError("Downloaded model size does not match official metadata") }
            }
            if let expectedSHA256 {
                // Memory mapping avoids loading the roughly half-gigabyte model into a second Swift buffer.
                let data = try Data(contentsOf: staging, options: .mappedIfSafe)
                let actual = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
                guard actual == expectedSHA256 else { throw downloadError("Downloaded model checksum does not match official metadata") }
            }
            if manager.fileExists(atPath: destination.path) {
                _ = try manager.replaceItemAt(destination, withItemAt: staging)
            } else {
                try manager.moveItem(at: staging, to: destination)
            }
            try manager.setAttributes([.posixPermissions: 0o644], ofItemAtPath: destination.path)
            self.staging = nil
            emit(["stage": "complete", "path": destination.path])
            succeed()
        } catch {
            fail(error.localizedDescription)
        }
    }

    func cancel() {
        completed = true
        task?.cancel()
        session?.invalidateAndCancel()
        session = nil
        task = nil
        if let staging { try? FileManager.default.removeItem(at: staging) }
        staging = nil
        progress = nil
        completion = nil
    }

    private func emit(_ event: [String: Any]) {
        DispatchQueue.main.async { self.progress?(event) }
    }

    private func succeed() {
        guard !completed else { return }
        completed = true
        session?.finishTasksAndInvalidate()
        session = nil
        task = nil
        DispatchQueue.main.async {
            self.completion?(self.destination, nil)
            self.completion = nil
            self.progress = nil
        }
    }

    private func fail(_ message: String) {
        guard !completed else { return }
        completed = true
        task?.cancel()
        session?.invalidateAndCancel()
        session = nil
        task = nil
        if let staging { try? FileManager.default.removeItem(at: staging) }
        staging = nil
        DispatchQueue.main.async {
            self.completion?(nil, message)
            self.completion = nil
            self.progress = nil
        }
    }

    private func downloadError(_ message: String) -> NSError {
        NSError(domain: "BlinkWhisper", code: 3, userInfo: [NSLocalizedDescriptionKey: message])
    }
}
#endif
