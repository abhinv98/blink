import Cocoa

// The emergency stop shortcut: a key combination watched system-wide (BLINK_STOP_KEY, default ctrl+opt+escape).
// It must include Control, Option or Command, so it can't be pressed by accident while typing.
struct StopKey: Equatable {
    let keyCode: UInt16
    let modifiers: NSEvent.ModifierFlags
    let combo: String

    static let codes: [String: UInt16] = [
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15,
        "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29,
        "o": 31, "u": 32, "i": 34, "p": 35, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46, ".": 47, "period": 47, ",": 43, "comma": 43,
        "/": 44, "slash": 44, "space": 49, "escape": 53, "esc": 53, "delete": 51, "backspace": 51, "return": 36, "tab": 48,
        "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
    ]
    static let relevant: NSEvent.ModifierFlags = [.command, .option, .control, .shift]

    static func parse(_ raw: String) -> StopKey? {
        let parts = raw.lowercased().split(whereSeparator: { $0 == "+" || $0 == " " }).map(String.init)
        if parts.isEmpty || parts == ["off"] || parts == ["none"] { return nil }
        var mods: NSEvent.ModifierFlags = []
        var key: UInt16?
        for p in parts {
            switch p {
            case "cmd", "command": mods.insert(.command)
            case "opt", "option", "alt": mods.insert(.option)
            case "ctrl", "control": mods.insert(.control)
            case "shift": mods.insert(.shift)
            default:
                guard key == nil, let code = codes[p] else { return nil }
                key = code
            }
        }
        guard let k = key, !mods.intersection([.command, .option, .control]).isEmpty else { return nil }
        return StopKey(keyCode: k, modifiers: mods, combo: parts.joined(separator: "+"))
    }

    func matches(keyCode: UInt16, flags: NSEvent.ModifierFlags) -> Bool {
        keyCode == self.keyCode && flags.intersection(StopKey.relevant) == modifiers
    }
}

// Input that arrived before a stop is refused, even if it was already queued behind the mouse.
final class StopClock {
    private let lock = NSLock()
    private var last: Double = 0
    func stop(at t: Double) { lock.lock(); last = max(last, t); lock.unlock() }
    func stopped(since received: Double) -> Bool { lock.lock(); defer { lock.unlock() }; return received <= last }
}
