#if BLINK_APP_SHELL
import Cocoa
import Darwin

// All bundle and per-user paths live here so development and packaged lookup cannot drift apart.
enum BlinkPaths {
    static var isPackaged: Bool {
        if ProcessInfo.processInfo.environment["BLINK_APP"] == "1" { return true }
        // Finder does not inherit our child-process environment. Detect the staged bundle directly.
        guard let root = Bundle.main.resourceURL else { return false }
        return FileManager.default.fileExists(atPath: root.appendingPathComponent("orchestrator/src/main.ts").path)
    }

    static var resources: URL? {
        if let root = ProcessInfo.processInfo.environment["BLINK_RESOURCES"], !root.isEmpty {
            return URL(fileURLWithPath: root, isDirectory: true)
        }
        return Bundle.main.resourceURL
    }

    static var support: URL {
        URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
            .appendingPathComponent("Library/Application Support/Blink", isDirectory: true)
    }

    static var logs: URL {
        URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
            .appendingPathComponent("Library/Logs/Blink", isDirectory: true)
    }

    static func developmentAsset(_ name: String) -> URL {
        let executable = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
        return executable.deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("native/\(name)")
    }

    static func overlay() -> URL? {
        isPackaged ? resources?.appendingPathComponent("assets/overlay.html") : developmentAsset("overlay.html")
    }

    static func desktop() -> URL? {
        isPackaged ? resources?.appendingPathComponent("assets/desktop.html") : developmentAsset("desktop.html")
    }
}

// Node output is useful for diagnostics, but a secret must never survive even if a dependency prints its environment.
private final class RedactingLog {
    private let lock = NSLock()
    private let handle: FileHandle
    private let secret: Data
    private var pending = Data()

    init?(url: URL, secret: String?) {
        let manager = FileManager.default
        try? manager.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        if !manager.fileExists(atPath: url.path) { manager.createFile(atPath: url.path, contents: nil) }
        guard let handle = try? FileHandle(forWritingTo: url) else { return nil }
        self.handle = handle
        self.secret = secret.flatMap { $0.isEmpty ? nil : $0.data(using: .utf8) } ?? Data()
        try? handle.seekToEnd()
        try? manager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    }

    func append(_ data: Data) {
        lock.lock(); defer { lock.unlock() }
        pending.append(data)
        redact()
        writeReady(flushing: false)
    }

    func finish() {
        lock.lock(); defer { lock.unlock() }
        redact()
        writeReady(flushing: true)
        try? handle.synchronize()
    }

    private func redact() {
        guard !secret.isEmpty else { return }
        let replacement = Data("[redacted]".utf8)
        while let range = pending.range(of: secret) { pending.replaceSubrange(range, with: replacement) }
    }

    private func writeReady(flushing: Bool) {
        // Keep enough trailing bytes to recognize a secret split across two pipe reads.
        let held = flushing ? 0 : max(0, secret.count - 1)
        let count = max(0, pending.count - held)
        guard count > 0 else { return }
        handle.write(pending.prefix(count))
        pending.removeFirst(count)
    }
}

final class AppShell: NSObject, NSApplicationDelegate {
    let application: NSApplication
    let socketURL: URL
    var transport: UnixSocketTransport!
    weak var desktop: DesktopWindow?

    private var node: Process?
    private var nodeOwnsProcessGroup = false
    private var nodeLog: RedactingLog?
    private var lockFD: Int32 = -1
    private var stopping = false
    private var cleaned = false
    private var shutdownStarted = false

    init(application: NSApplication) {
        self.application = application
        if let custom = ProcessInfo.processInfo.environment["BLINK_NATIVE_SOCKET"], !custom.isEmpty {
            socketURL = URL(fileURLWithPath: custom)
        } else {
            socketURL = BlinkPaths.support.appendingPathComponent("run/native.sock")
        }
        super.init()
    }

    // The lock is acquired before touching the socket: a second executable can never unlink the live server's path.
    func prepare() -> Bool {
        do {
            try FileManager.default.createDirectory(at: BlinkPaths.support.appendingPathComponent("run"), withIntermediateDirectories: true)
            try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: BlinkPaths.support.path)
            try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: BlinkPaths.support.appendingPathComponent("run").path)
        } catch {
            log("app support directory: \(error.localizedDescription)")
            return false
        }
        let lockURL = BlinkPaths.support.appendingPathComponent("run/app.lock")
        lockFD = open(lockURL.path, O_CREAT | O_RDWR, mode_t(0o600))
        guard lockFD >= 0, flock(lockFD, LOCK_EX | LOCK_NB) == 0 else {
            if lockFD >= 0 { Darwin.close(lockFD); lockFD = -1 }
            if let bundleID = Bundle.main.bundleIdentifier {
                NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
                    .first { $0.processIdentifier != getpid() }?.activate(options: [.activateAllWindows])
            }
            return false
        }
        application.delegate = self
        application.setActivationPolicy(.regular)
        transport = UnixSocketTransport(socketURL: socketURL)
        return true
    }

    func start() {
        installMenu()
        transport.start()
        launchNode()
    }

    private func controlledEnvironment() -> [String: String] {
        let old = ProcessInfo.processInfo.environment
        var environment: [String: String] = [
            "HOME": NSHomeDirectory(),
            "PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
            "LANG": old["LANG"] ?? "en_US.UTF-8",
            "BLINK_APP": "1",
            "BLINK_HOME": BlinkPaths.support.path,
            "BLINK_NATIVE_SOCKET": socketURL.path,
            "BLINK_WHISPER_PORT": "0",
            "BLINK_LOG": BlinkPaths.logs.appendingPathComponent("audit.jsonl").path,
            "NODE_ENV": "production",
        ]
        if let resources = BlinkPaths.resources { environment["BLINK_RESOURCES"] = resources.path }
        for key in ["LC_ALL", "LC_CTYPE", "TMPDIR"] where old[key]?.isEmpty == false { environment[key] = old[key] }
        if let whisper = Bundle.main.executableURL?.deletingLastPathComponent().appendingPathComponent("whisper-server"),
           FileManager.default.isExecutableFile(atPath: whisper.path) {
            environment["BLINK_WHISPER_BINARY"] = whisper.path
        }
        // The key is inherited only through the child environment, never argv or native log messages.
        let key = old["ANTHROPIC_API_KEY"].flatMap { $0.isEmpty ? nil : $0 } ?? KeychainStore.apiKey()
        if let key { environment["ANTHROPIC_API_KEY"] = key }
        return environment
    }

    private func launchNode() {
        guard let resources = BlinkPaths.resources else {
            nodeFailed("Application resources are unavailable")
            return
        }
        let executable = resources.appendingPathComponent("node/bin/node")
        let orchestrator = resources.appendingPathComponent("orchestrator", isDirectory: true)
        let entry = orchestrator.appendingPathComponent("src/main.ts")
        guard FileManager.default.isExecutableFile(atPath: executable.path), FileManager.default.fileExists(atPath: entry.path) else {
            nodeFailed("Bundled Node or orchestrator is missing")
            return
        }

        let process = Process()
        process.executableURL = executable
        process.arguments = [entry.path]
        process.currentDirectoryURL = orchestrator
        let environment = controlledEnvironment()
        process.environment = environment
        nodeLog = RedactingLog(url: BlinkPaths.logs.appendingPathComponent("orchestrator.log"), secret: environment["ANTHROPIC_API_KEY"])
        let output = Pipe(), errors = Pipe()
        process.standardOutput = output
        process.standardError = errors
        output.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil } else { self?.nodeLog?.append(data) }
        }
        errors.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil } else { self?.nodeLog?.append(data) }
        }
        process.terminationHandler = { [weak self] process in
            output.fileHandleForReading.readabilityHandler = nil
            errors.fileHandleForReading.readabilityHandler = nil
            self?.nodeLog?.finish()
            DispatchQueue.main.async {
                guard let self, !self.stopping else { return }
                self.node = nil
                self.nodeFailed("Orchestrator stopped (status \(process.terminationStatus)). Use Restart to try again.")
            }
        }
        do {
            try process.run()
            // A separate group lets quit include whisper-server and any other orchestrator children.
            nodeOwnsProcessGroup = setpgid(process.processIdentifier, process.processIdentifier) == 0
            node = process
        } catch {
            output.fileHandleForReading.readabilityHandler = nil
            errors.fileHandleForReading.readabilityHandler = nil
            nodeLog?.finish()
            nodeFailed("Could not start orchestrator: \(error.localizedDescription)")
        }
    }

    private func nodeFailed(_ message: String) {
        log(message)
        desktop?.receive("node", data: ["connected": false, "ok": false, "error": message])
    }

    private func childProcesses(of parent: pid_t) -> [pid_t] {
        // Fallback for platforms where setpgid races Process.exec: include whisper-server and nested helpers.
        let process = Process(), output = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/pgrep")
        process.arguments = ["-P", String(parent)]
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        do {
            try process.run()
            let data = output.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            return String(decoding: data, as: UTF8.self).split(whereSeparator: \.isNewline).compactMap { pid_t(String($0)) }
        } catch { return [] }
    }

    private func signalChildren(of parent: pid_t, _ signal: Int32) {
        for child in childProcesses(of: parent) {
            signalChildren(of: child, signal)
            Darwin.kill(child, signal)
        }
    }

    private func signalNodeTree(_ pid: pid_t, _ signal: Int32) {
        if nodeOwnsProcessGroup { Darwin.kill(-pid, signal) }
        else {
            signalChildren(of: pid, signal)
            Darwin.kill(pid, signal)
        }
    }

    private func stopNode(kill: Bool = false, completion: (() -> Void)? = nil) {
        guard let process = node else { completion?(); return }
        let pid = process.processIdentifier
        if process.isRunning { signalNodeTree(pid, kill ? SIGKILL : SIGTERM) }
        guard completion != nil else { return }
        DispatchQueue.global(qos: .utility).async {
            let deadline = Date().addingTimeInterval(2)
            while process.isRunning && Date() < deadline { usleep(50_000) }
            if process.isRunning { self.signalNodeTree(pid, SIGKILL) }
            DispatchQueue.main.async { completion?() }
        }
    }

    func nodeDisconnected() {
        guard !stopping else { return }
        stopNode()
    }

    private func finishShutdown() {
        guard !cleaned else { return }
        cleaned = true
        nodeLog?.finish()
        if lockFD >= 0 { flock(lockFD, LOCK_UN); Darwin.close(lockFD); lockFD = -1 }
    }

    private func shutdown(completion: @escaping () -> Void) {
        if shutdownStarted { return }
        shutdownStarted = true
        stopping = true
        listener?.stop()
        desktop?.shutdown()
        transport.close()
        stopNode { [weak self] in
            self?.finishShutdown()
            completion()
        }
    }

    func restart() {
        guard !stopping else { return }
        let relauncher = Process()
        relauncher.executableURL = URL(fileURLWithPath: "/bin/sh")
        relauncher.arguments = ["-c", "while /bin/kill -0 \"$BLINK_RESTART_PID\" 2>/dev/null; do /bin/sleep 0.2; done; /usr/bin/open \"$BLINK_RESTART_PATH\""]
        relauncher.environment = [
            "BLINK_RESTART_PID": String(getpid()),
            "BLINK_RESTART_PATH": Bundle.main.bundleURL.path,
            "HOME": NSHomeDirectory(),
            "PATH": "/usr/bin:/bin",
        ]
        relauncher.standardOutput = FileHandle.nullDevice
        relauncher.standardError = FileHandle.nullDevice
        do {
            try relauncher.run()
            application.terminate(self)
        } catch {
            desktop?.receive("restartApp", data: ["ok": false, "error": error.localizedDescription])
        }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if cleaned { return .terminateNow }
        shutdown { sender.reply(toApplicationShouldTerminate: true) }
        return .terminateLater
    }

    func applicationWillTerminate(_ notification: Notification) {
        stopping = true
        transport?.close()
        stopNode(kill: true)
        finishShutdown()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        desktop?.show(section: "Home")
        return true
    }

    private func installMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem()
        main.addItem(appItem)
        let menu = NSMenu(title: "Blink")
        func item(_ title: String, _ action: Selector, _ key: String) -> NSMenuItem {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
            item.target = self
            return item
        }
        menu.addItem(item("Home", #selector(home), "1"))
        menu.addItem(item("Activity", #selector(activity), "2"))
        menu.addItem(item("Settings", #selector(settings), ","))
        menu.addItem(.separator())
        menu.addItem(item("Check for Updates", #selector(updates), ""))
        menu.addItem(.separator())
        menu.addItem(item("Quit Blink", #selector(quit), "q"))
        appItem.submenu = menu
        application.mainMenu = main
    }

    @objc private func home() { desktop?.show(section: "Home") }
    @objc private func activity() { desktop?.show(section: "Activity") }
    @objc private func settings() { desktop?.show(section: "Settings") }
    @objc private func updates() { desktop?.checkUpdates() }
    @objc private func quit() { application.terminate(self) }
}
#endif
