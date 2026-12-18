// Run with native/StopKey.swift prepended: cat native/StopKey.swift test/stop-key.swift | swift -
func check(_ ok: Bool, _ what: String) { if !ok { print("FAIL: \(what)"); exit(1) } }

let def = StopKey.parse("ctrl+opt+escape")
check(def?.keyCode == 53, "escape key code")
check(def?.modifiers == [.control, .option], "ctrl+opt modifiers")
check(def!.matches(keyCode: 53, flags: [.control, .option]), "matches exact combo")
check(def!.matches(keyCode: 53, flags: [.control, .option, .capsLock, .numericPad]), "ignores caps lock and keypad flags")
check(!def!.matches(keyCode: 53, flags: [.control]), "needs every modifier")
check(!def!.matches(keyCode: 53, flags: [.control, .option, .shift]), "extra modifier is a different shortcut")
check(!def!.matches(keyCode: 47, flags: [.control, .option]), "other key")
check(StopKey.parse("cmd+shift+period")?.keyCode == 47, "named period")
check(StopKey.parse("escape") == nil, "a plain key is refused")
check(StopKey.parse("shift+a") == nil, "shift alone is not enough")
check(StopKey.parse("ctrl+opt+nonsense") == nil, "unknown key")
check(StopKey.parse("ctrl+a+b") == nil, "two keys")
check(StopKey.parse("off") == nil, "off disables it")

let clock = StopClock()
check(!clock.stopped(since: 10), "nothing stopped yet")
clock.stop(at: 20)
check(clock.stopped(since: 10), "input received before the stop is refused")
check(!clock.stopped(since: 21), "input after the stop goes ahead")
print("stop key checks passed")
