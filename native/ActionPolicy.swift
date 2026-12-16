import Foundation

// Classify the control at execution time. Never use a field's typed value as its label.
enum ActionRisk: Equatable {
    case allow, confirm(String), block(String)
}

struct ActionPolicy {
    static func keys(_ combo: String) -> [String] {
        combo.lowercased().split { $0 == "+" || $0 == " " }.map(String.init)
    }

    // No accessibility lookups for navigation, zoom, copy, etc.
    static func needsTarget(_ keys: [String]) -> Bool {
        if keys.contains("enter") || keys.contains("return") || keys == ["space"] { return true }
        if keys.contains("shift") && keys.contains("d") && (keys.contains("cmd") || keys.contains("command")) { return true }
        if keys.contains("delete") || keys.contains("forwarddelete") || keys.contains("backspace") { return true }
        return (keys.contains("cmd") || keys.contains("command")) && (keys.contains("q") || keys.contains("w"))
    }

    static func isField(_ role: String) -> Bool {
        ["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox", "AXSecureTextField"].contains(role)
    }

    static func classify(keys: [String] = [], role: String, label: String, window: String = "") -> ActionRisk {
        func matches(_ pattern: String, _ text: String) -> Bool {
            text.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil
        }
        let enter = keys.contains("enter") || keys.contains("return")
        let editing = isField(role)
        if keys.contains("d") && keys.contains("shift") { return .confirm("Send mail or use shortcut") }
        if keys.contains("q") || keys.contains("w") { return .confirm(keys.contains("q") ? "Quit" : "Close tab or window") }
        if keys.contains("delete") || keys.contains("backspace") || keys.contains("forwarddelete") {
            return editing && keys.count == 1 ? .allow : .confirm("Delete")
        }
        if keys.contains("space") && (editing || keys.count > 1) { return .allow }
        let payment = #"\b(pay(?:ment|pal)?|checkout|check out|buy|purchase|place order|order now|confirm order|credit card|debit card|card number|cvv|cvc|upi|transfer funds|send money|subscribe and pay)\b"#
        let activates = enter || !editing
        if activates && (matches(payment, label) || matches(payment, window)) {
            return .block("Payment or checkout. Complete this step yourself.")
        }
        if !activates { return .allow }
        if role == "AXButton" && label.isEmpty { return .confirm("Activate unlabeled button") }
        if matches(#"\b(delete|trash|erase|remove|discard|empty trash|move to bin)\b"#, label) { return .confirm("Delete or remove") }
        if matches(#"\b(send|reply|post|publish|share|tweet|message|comment|invite)\b"#, label) && !(editing && matches(#"^search\b"#, label)) {
            return .confirm("Send or publish")
        }
        if matches(#"\b(submit|confirm|sign up|subscribe|apply|quit|log out|sign out)\b"#, label) { return .confirm("Submit or confirm") }
        if enter {
            let search = role == "AXSearchField" || (editing && matches(#"^(search\b|find\b|address and search bar|smart search field)"#, label))
            if keys.count == 1 && search { return .allow }
            return .confirm("Press Enter (may send or submit)")
        }
        return .allow
    }
}

// A prompt is valid for just one retry, on the same target, for at most a minute.
// Simultaneous requests cannot replace the question the user is answering.
final class ApprovalGate<T: Equatable> {
    private let lock = NSLock()
    private var pending: (token: String, target: T, until: TimeInterval)?
    func issue(_ target: T, now: TimeInterval = ProcessInfo.processInfo.systemUptime) -> String? {
        lock.lock(); defer { lock.unlock() }
        if let current = pending, current.until > now { return nil }
        let token = UUID().uuidString
        pending = (token, target, now + 60)
        return token
    }
    func consume(_ token: String, for target: T?, now: TimeInterval = ProcessInfo.processInfo.systemUptime) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard let current = pending, token == current.token else { return false }
        pending = nil
        return current.until > now && current.target == target
    }
}
