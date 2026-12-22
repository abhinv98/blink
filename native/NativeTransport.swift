#if BLINK_APP_SHELL
import Foundation
import Darwin

// JSON-lines transport shared by the terminal development build and Blink.app.
// Subclasses only move bytes; this class serializes each complete line on one lock.
class JSONLineTransport {
    var onMessage: (([String: Any]) -> Void)?
    var onConnect: (() -> Void)?
    var onDisconnect: (() -> Void)?
    let writeLock = NSLock()

    func start() {}
    func close() {}

    func send(_ object: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(object),
              var data = try? JSONSerialization.data(withJSONObject: object) else { return }
        data.append(0x0A)
        writeLock.lock()
        defer { writeLock.unlock() }
        write(data)
    }

    // Called with writeLock held.
    func write(_ data: Data) {}

    func decode(_ line: Data) -> [String: Any]? {
        guard !line.isEmpty, let object = try? JSONSerialization.jsonObject(with: line) else { return nil }
        return object as? [String: Any]
    }
}

final class StdioTransport: JSONLineTransport {
    private var closed = false

    override func start() {
        Thread.detachNewThread { [weak self] in
            guard let self else { return }
            DispatchQueue.main.async { self.onConnect?() }
            while !self.closed, let line = readLine(strippingNewline: true) {
                guard let message = self.decode(Data(line.utf8)) else { continue }
                self.onMessage?(message)
            }
            DispatchQueue.main.async { self.onDisconnect?() }
        }
    }

    override func write(_ data: Data) {
        guard !closed else { return }
        FileHandle.standardOutput.write(data)
    }

    override func close() {
        closed = true
        try? FileHandle.standardOutput.synchronize()
    }
}

final class UnixSocketTransport: JSONLineTransport {
    let socketURL: URL
    private let queue = DispatchQueue(label: "blink.native-socket", qos: .userInteractive)
    private let stateLock = NSLock()
    private var serverFD: Int32 = -1
    private var clientFD: Int32 = -1
    private var closing = false

    init(socketURL: URL) {
        self.socketURL = socketURL
    }

    override func start() {
        // Bind before Node is launched, so its first connect cannot race socket creation.
        queue.sync { self.listen() }
        queue.async { [weak self] in
            guard let self else { return }
            self.stateLock.lock(); let fd = self.serverFD; self.stateLock.unlock()
            if fd >= 0 { self.acceptNext(fd) }
        }
    }

    private func listen() {
        let path = socketURL.path
        guard path.utf8.count < 104 else {
            log("native socket path is too long")
            DispatchQueue.main.async { self.onDisconnect?() }
            return
        }
        do {
            try FileManager.default.createDirectory(at: socketURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: socketURL.deletingLastPathComponent().path)
        } catch {
            log("native socket directory: \(error.localizedDescription)")
            DispatchQueue.main.async { self.onDisconnect?() }
            return
        }

        unlink(path)
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else {
            log("native socket: socket failed (\(errno))")
            DispatchQueue.main.async { self.onDisconnect?() }
            return
        }
        var address = sockaddr_un()
        address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        address.sun_family = sa_family_t(AF_UNIX)
        _ = withUnsafeMutablePointer(to: &address.sun_path) { pointer in
            pointer.withMemoryRebound(to: CChar.self, capacity: 104) { destination in
                path.withCString { source in strncpy(destination, source, 103) }
            }
        }
        let bound = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard bound == 0, chmod(path, 0o600) == 0, Darwin.listen(fd, 1) == 0 else {
            log("native socket: bind/listen failed (\(errno))")
            Darwin.close(fd)
            unlink(path)
            DispatchQueue.main.async { self.onDisconnect?() }
            return
        }
        stateLock.lock(); serverFD = fd; stateLock.unlock()
    }

    private func acceptNext(_ listeningFD: Int32) {
        while !closing {
            let fd = accept(listeningFD, nil, nil)
            if fd < 0 {
                if errno == EINTR { continue }
                if !closing { log("native socket: accept failed (\(errno))") }
                break
            }
            var yes: Int32 = 1
            setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))
            stateLock.lock(); clientFD = fd; stateLock.unlock()
            DispatchQueue.main.async { self.onConnect?() }
            readClient(fd)
            disconnect(fd)
        }
    }

    private func readClient(_ fd: Int32) {
        var buffer = Data()
        var bytes = [UInt8](repeating: 0, count: 16 * 1024)
        while !closing {
            let count = bytes.withUnsafeMutableBytes { raw in
                Darwin.read(fd, raw.baseAddress, raw.count)
            }
            if count == 0 { break }
            if count < 0 {
                if errno == EINTR { continue }
                break
            }
            buffer.append(contentsOf: bytes[0..<count])
            while let newline = buffer.firstIndex(of: 0x0A) {
                let line = buffer.prefix(upTo: newline)
                buffer.removeSubrange(buffer.startIndex...newline)
                if let message = decode(Data(line)) { onMessage?(message) }
            }
            // A broken peer must not be able to grow an unterminated line forever.
            if buffer.count > 8 * 1024 * 1024 { break }
        }
    }

    override func write(_ data: Data) {
        stateLock.lock(); let fd = clientFD; stateLock.unlock()
        guard fd >= 0, !closing else { return } // Node is not connected; never replay stale events later.
        let ok = data.withUnsafeBytes { raw -> Bool in
            guard let base = raw.baseAddress else { return true }
            var offset = 0
            while offset < raw.count {
                let count = Darwin.write(fd, base.advanced(by: offset), raw.count - offset)
                if count > 0 { offset += count; continue }
                if count < 0 && errno == EINTR { continue }
                return false
            }
            return true
        }
        if !ok { shutdown(fd, SHUT_RDWR) } // readClient wakes and performs the single disconnect callback.
    }

    private func disconnect(_ fd: Int32) {
        writeLock.lock()
        stateLock.lock()
        let wasConnected = clientFD == fd
        if wasConnected { clientFD = -1 }
        stateLock.unlock()
        if wasConnected { Darwin.close(fd) }
        writeLock.unlock()
        if wasConnected && !closing {
            DispatchQueue.main.async { self.onDisconnect?() }
        }
    }

    override func close() {
        closing = true
        stateLock.lock()
        let client = clientFD, server = serverFD
        clientFD = -1; serverFD = -1
        stateLock.unlock()
        // Wake a writer blocked on a full socket before waiting for its lock.
        if client >= 0 { shutdown(client, SHUT_RDWR) }
        if server >= 0 { shutdown(server, SHUT_RDWR) }
        writeLock.lock()
        if client >= 0 { Darwin.close(client) }
        if server >= 0 { Darwin.close(server) }
        writeLock.unlock()
        unlink(socketURL.path)
    }
}
#endif
