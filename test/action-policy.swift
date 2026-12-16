// Run with the exact policy compiled into blinkd. No live keyboard, mouse, or agent access.
func risk(_ key: String, _ role: String, _ label: String, _ title: String = "") -> String {
    let keys = ActionPolicy.keys(key)
    if !keys.isEmpty && !ActionPolicy.needsTarget(keys) { return "skip" }
    switch ActionPolicy.classify(keys: keys, role: role, label: label, window: title) {
    case .allow: return "allow"
    case .confirm: return "confirm"
    case .block: return "block"
    }
}

let cases = [
    ("return", "AXSearchField", "", "", "allow"),
    ("ENTER", "AXTextField", "Search messages", "Messages", "allow"),
    ("return", "AXTextField", "Address and search bar", "Chrome", "allow"),
    ("return", "AXTextArea", "Message", "Messages", "confirm"),
    ("return", "AXTextArea", "", "", "confirm"),
    ("cmd + return", "AXSearchField", "Search", "", "confirm"),
    ("ctrl+enter", "AXTextArea", "Reply", "", "confirm"),
    ("return", "AXTextField", "Card number", "", "block"),
    ("return", "AXTextField", "Name", "Checkout", "block"),
    ("return", "AXButton", "Send money", "", "block"),
    ("space", "AXButton", "Pay now", "", "block"),
    ("", "AXButton", "Place order", "", "block"),
    ("", "AXButton", "Send", "", "confirm"),
    ("", "AXButton", "Delete permanently", "", "confirm"),
    ("", "AXButton", "Submit", "", "confirm"),
    ("", "AXButton", "", "", "confirm"),
    ("", "AXButton", "Publish", "", "confirm"),
    ("", "AXLink", "Rudyard Kipling", "", "allow"),
    ("", "AXTextArea", "Message", "", "allow"),
    ("cmd+delete", "AXRow", "Document", "", "confirm"),
    ("delete", "AXTextArea", "Message", "", "allow"),
    ("cmd+shift+d", "AXTextArea", "", "Mail", "confirm"),
    ("cmd+w", "AXTextField", "", "", "confirm"),
    ("cmd+q", "AXWindow", "", "", "confirm"),
    ("cmd+space", "AXWindow", "", "", "skip"),
    ("ctrl+tab", "AXTextField", "", "", "skip"),
    ("cmd+-", "AXWindow", "", "", "skip"),
    ("pagedown", "AXWindow", "", "", "skip")
]
for (key, role, label, title, expected) in cases {
    let got = risk(key, role, label, title)
    precondition(got == expected, "\(key) \(label) in \(title): expected \(expected), got \(got)")
}
let gate = ApprovalGate<String>()
let a = gate.issue("send A", now: 1)!
precondition(gate.issue("send B", now: 2) == nil)
precondition(!gate.consume(a, for: "send B", now: 3))
precondition(!gate.consume(a, for: "send A", now: 4))
let b = gate.issue("send B", now: 5)!
precondition(gate.consume(b, for: "send B", now: 6))
precondition(!gate.consume(b, for: "send B", now: 7))
let c = gate.issue("send C", now: 8)!
precondition(!gate.consume(c, for: "send C", now: 68))
let d = gate.issue("send D", now: 70)!
precondition(!gate.consume(d, for: nil, now: 71))
precondition(!gate.consume(d, for: "send D", now: 72))
print("Passed \(cases.count) policy examples and approval lifecycle checks")
