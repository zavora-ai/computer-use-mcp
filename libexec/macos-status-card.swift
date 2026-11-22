// The macOS desktop status card for computer-use-mcp (7.6.1).
//
// A small non-activating panel that says an agent is driving this Mac, what it is doing (the tool, the app and the
// window the server resolved), and lets the person Pause, Resume or Stop it. It is excluded from screen capture
// (`sharingType = .none`), so the agent never sees its own controls; it never takes keyboard focus; it watches the
// server's pid and quits when the server is gone, so nothing is left on screen after a crash.
//
// Protocol: argv[1] is a directory holding `state.json` (written by the server) and `control.txt` (written here:
// running | paused | stopped). Compiled on first use by the server into ~/Library/Caches/computer-use-mcp/.

import AppKit
import Foundation

struct CardAction: Decodable {
    let tool: String
    let label: String
    let app: String?
    let window: String?
    let outcome: String
}

struct CardFrame: Decodable {
    let pid: Int32
    let state: String
    let startedAt: Double
    let action: CardAction?
    let recent: [CardAction]
    let waiting: String?
    let chord: String?
    /// 7.7.0: "takeover" when the person used the mouse or keyboard during an action.
    let reason: String?
    /// 7.8: the live watcher is looking at this target.
    let watching: CardWatching?
    /// 8.0: the agent handed the desktop to the person (a sign-in, a 2FA code).
    let handoff: CardHandoff?
    /// 8.0: a question for the person (genui-shaped: title, rows, fields, buttons); the answer goes to answer.json.
    let question: CardQuestion?
}

struct CardRow: Decodable { let label: String; let value: String }
struct CardChoice: Decodable { let id: String; let label: String }
enum CardValue: Decodable {
    case text(String), number(Double), flag(Bool)
    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let b = try? c.decode(Bool.self) { self = .flag(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else { self = .text((try? c.decode(String.self)) ?? "") }
    }
    var string: String {
        switch self {
        case .text(let s): return s
        case .number(let n): return n == n.rounded() ? String(Int(n)) : String(n)
        case .flag(let b): return b ? "true" : "false"
        }
    }
}
struct CardField: Decodable { let name: String; let label: String; let type: String; let options: [String]?; let value: CardValue? }
struct CardQuestion: Decodable {
    let id: String
    let title: String
    let detail: String?
    let rows: [CardRow]?
    let fields: [CardField]?
    let actions: [CardChoice]
    let finish: Bool?
}

struct CardHandoff: Decodable {
    let kind: String
    let message: String
}

struct CardWatching: Decodable {
    let target: String
    let since: Double
}

/// "ctrl+alt+escape" as the keys read on a Mac keyboard: ⌃⌥⎋.
func chordLabel(_ chord: String?) -> String? {
    guard let chord = chord, !chord.isEmpty else { return nil }
    let symbols: [String: String] = [
        "ctrl": "⌃", "control": "⌃", "alt": "⌥", "option": "⌥", "shift": "⇧", "cmd": "⌘", "command": "⌘", "meta": "⌘",
        "escape": "⎋", "esc": "⎋", "f12": "F12",
    ]
    return chord.split(separator: "+").map { symbols[$0.lowercased()] ?? $0.uppercased() }.joined()
}

let arguments = CommandLine.arguments
guard arguments.count >= 2 else {
    FileHandle.standardError.write("usage: macos-status-card <directory>\n".data(using: .utf8)!)
    exit(2)
}
let directory = URL(fileURLWithPath: arguments[1], isDirectory: true)
let stateURL = directory.appendingPathComponent("state.json")
let controlURL = directory.appendingPathComponent("control.txt")

func readControl() -> String {
    (try? String(contentsOf: controlURL, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()) ?? ""
}

func writeControl(_ value: String) {
    let temporary = directory.appendingPathComponent("control.txt.\(getpid()).tmp")
    do {
        try value.write(to: temporary, atomically: false, encoding: .utf8)
        _ = try FileManager.default.replaceItemAt(controlURL, withItemAt: temporary)
    } catch {
        try? value.write(to: controlURL, atomically: true, encoding: .utf8)
    }
}

func readFrame() -> CardFrame? {
    guard let data = try? Data(contentsOf: stateURL) else { return nil }
    return try? JSONDecoder().decode(CardFrame.self, from: data)
}

func processAlive(_ pid: Int32) -> Bool {
    if kill(pid, 0) == 0 { return true }
    return errno == EPERM
}

func shortApp(_ bundleId: String?) -> String? {
    guard let id = bundleId, !id.isEmpty else { return nil }
    if let app = NSRunningApplication.runningApplications(withBundleIdentifier: id).first, let name = app.localizedName, !name.isEmpty {
        return name
    }
    return id.split(separator: ".").last.map(String.init) ?? id
}

func elapsedText(since startedAt: Double) -> String {
    let seconds = max(0, Int(Date().timeIntervalSince1970 - startedAt / 1000))
    return seconds >= 3600 ? String(format: "%d:%02d:%02d", seconds / 3600, (seconds % 3600) / 60, seconds % 60)
        : String(format: "%d:%02d", seconds / 60, seconds % 60)
}

/// A button that reacts on the first click even though the panel never becomes key.
final class FirstClickButton: NSButton {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

final class CardPanel: NSPanel {
    /// 8.0: key only while a question has a field to type in; a non-activating panel takes keys without activating an app.
    var allowsKey = false
    override var canBecomeKey: Bool { allowsKey }
    override var canBecomeMain: Bool { false }
}

final class Card {
    let panel: CardPanel
    let dot = NSView()
    let title = NSTextField(labelWithString: "")
    let action = NSTextField(labelWithString: "")
    let recentLines: [NSTextField] = (0..<3).map { _ in NSTextField(labelWithString: "") }
    let pauseButton = FirstClickButton(title: "Pause", target: nil, action: nil)
    let stopButton = FirstClickButton(title: "Stop", target: nil, action: nil)
    var lastFrame: CardFrame?
    var control = "running"

    init() {
        let size = NSSize(width: 340, height: 150)
        panel = CardPanel(contentRect: NSRect(origin: .zero, size: size),
                          styleMask: [.borderless, .nonactivatingPanel, .utilityWindow],
                          backing: .buffered, defer: false)
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.sharingType = .none               // excluded from screen capture: the agent never sees this card
        panel.isMovableByWindowBackground = true
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.animationBehavior = .none

        let effect = NSVisualEffectView(frame: NSRect(origin: .zero, size: size))
        effect.material = .hudWindow
        effect.blendingMode = .behindWindow
        effect.state = .active
        effect.wantsLayer = true
        effect.layer?.cornerRadius = 14
        effect.layer?.masksToBounds = true
        effect.autoresizingMask = [.width, .height]
        panel.contentView = effect

        dot.wantsLayer = true
        dot.layer?.cornerRadius = 5
        dot.frame = NSRect(x: 18, y: size.height - 30, width: 10, height: 10)
        effect.addSubview(dot)

        title.font = .systemFont(ofSize: 13, weight: .semibold)
        title.frame = NSRect(x: 34, y: size.height - 36, width: size.width - 50, height: 20)
        title.lineBreakMode = .byTruncatingTail
        effect.addSubview(title)

        action.font = .systemFont(ofSize: 12)
        action.textColor = .secondaryLabelColor
        action.frame = NSRect(x: 18, y: size.height - 58, width: size.width - 36, height: 18)
        action.lineBreakMode = .byTruncatingTail
        effect.addSubview(action)

        for (index, line) in recentLines.enumerated() {
            line.font = .systemFont(ofSize: 11)
            line.textColor = .tertiaryLabelColor
            line.frame = NSRect(x: 18, y: size.height - 78 - CGFloat(index) * 16, width: size.width - 36, height: 16)
            line.lineBreakMode = .byTruncatingTail
            effect.addSubview(line)
        }

        for (button, x) in [(pauseButton, size.width - 156), (stopButton, size.width - 78)] {
            button.bezelStyle = .rounded
            button.controlSize = .small
            button.font = .systemFont(ofSize: 11)
            button.frame = NSRect(x: x, y: 10, width: button === stopButton ? 64 : 72, height: 24)
            effect.addSubview(button)
        }
        pauseButton.target = self
        pauseButton.action = #selector(togglePause)
        stopButton.target = self
        stopButton.action = #selector(stop)

        if let screen = NSScreen.main {
            let visible = screen.visibleFrame
            panel.setFrameOrigin(NSPoint(x: visible.maxX - size.width - 16, y: visible.maxY - size.height - 16))
        }
        render(frame: nil)
        panel.orderFrontRegardless()
        publishGeometry()
        NotificationCenter.default.addObserver(forName: NSWindow.didMoveNotification, object: panel, queue: .main) { [weak self] _ in
            self?.publishGeometry()
        }
    }

    /// Where the card and its buttons are, in CoreGraphics screen points (top-left origin), as `card.json`:
    /// a host or an integration test can find the controls without capturing the screen (which excludes the card).
    func publishGeometry() {
        guard let primary = NSScreen.screens.first else { return }
        let height = primary.frame.height
        func cg(_ rect: NSRect) -> [String: Double] {
            ["x": rect.minX, "y": height - rect.maxY, "width": rect.width, "height": rect.height]
        }
        let frame = panel.frame
        func button(_ view: NSView) -> [String: Double] {
            let local = view.frame
            return cg(NSRect(x: frame.minX + local.minX, y: frame.minY + local.minY, width: local.width, height: local.height))
        }
        let payload: [String: Any] = ["frame": cg(frame), "buttons": ["pause": button(pauseButton), "stop": button(stopButton)], "pid": Int(getpid())]
        guard let data = try? JSONSerialization.data(withJSONObject: payload) else { return }
        try? data.write(to: directory.appendingPathComponent("card.json"), options: .atomic)
    }

    /// 7.8.1: the server asks the card to move off points where the agent is about to click, drag or point. The card
    /// is not in screen captures, so the agent aims at the app it sees beneath; without this the card took that input.
    var dodgeSeq = -1
    func checkDodge() {
        let url = directory.appendingPathComponent("dodge.json")
        guard let data = try? Data(contentsOf: url),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let seq = object["seq"] as? Int, seq != dodgeSeq,
              let avoid = object["avoid"] as? [[Double]] else { return }
        dodgeSeq = seq
        moveClear(of: avoid.compactMap { $0.count >= 2 ? CGPoint(x: $0[0], y: $0[1]) : nil })
    }

    /// Keep the current place when it holds none of the points (CoreGraphics, top-left origin); otherwise move to the
    /// first screen corner that does: top right, bottom right, bottom left, top left.
    func moveClear(of points: [CGPoint]) {
        guard let primary = NSScreen.screens.first else { return }
        let height = primary.frame.height
        let size = panel.frame.size
        func clear(_ origin: NSPoint) -> Bool {
            let rect = NSRect(origin: origin, size: size).insetBy(dx: -8, dy: -8)
            return !points.contains { rect.contains(NSPoint(x: $0.x, y: height - $0.y)) }
        }
        if clear(panel.frame.origin) { publishGeometry(); return }
        let screen = NSScreen.screens.first(where: { $0.frame.contains(panel.frame.origin) }) ?? NSScreen.main ?? primary
        let visible = screen.visibleFrame
        let margin: CGFloat = 16
        let corners = [
            NSPoint(x: visible.maxX - size.width - margin, y: visible.maxY - size.height - margin),
            NSPoint(x: visible.maxX - size.width - margin, y: visible.minY + margin),
            NSPoint(x: visible.minX + margin, y: visible.minY + margin),
            NSPoint(x: visible.minX + margin, y: visible.maxY - size.height - margin),
        ]
        guard let target = corners.first(where: clear) else { return }
        panel.setFrameOrigin(target)
        publishGeometry()
    }

    @objc func togglePause() {
        let current = readControl()
        if current == "stopped" { return }
        control = current == "paused" ? "running" : "paused"
        writeControl(control)
        render(frame: lastFrame)
    }

    @objc func stop() {
        // 7.7.0: once the agent is stopped the button reads Close and dismisses the card. The server keeps the stopped
        // state (and does not open the card again), so closing it resumes nothing.
        if readControl() == "stopped" {
            NSApp.terminate(nil)
            return
        }
        control = "stopped"
        writeControl(control)
        render(frame: lastFrame)
    }

    func tick() {
        guard FileManager.default.fileExists(atPath: controlURL.path) else { NSApp.terminate(nil); return }
        if let frame = readFrame() {
            lastFrame = frame
            if !processAlive(frame.pid) { NSApp.terminate(nil); return }
        }
        control = readControl()
        render(frame: lastFrame)
    }

    // ── 8.0: a question for the person ─────────────────────────────────────────────────────────────

    let questionWidth: CGFloat = 304
    var questionId: String?
    var questionViews: [NSView] = []
    var fieldControls: [(CardField, NSView)] = []

    func wrapped(_ text: String, size: CGFloat, weight: NSFont.Weight = .regular, color: NSColor = .labelColor) -> (NSTextField, CGFloat) {
        let field = NSTextField(wrappingLabelWithString: text)
        field.font = .systemFont(ofSize: size, weight: weight)
        field.textColor = color
        field.preferredMaxLayoutWidth = questionWidth
        return (field, ceil(field.sizeThatFits(NSSize(width: questionWidth, height: 2000)).height))
    }

    /// Show the question (or take it down): the card grows downward from its top edge, the recent lines give way to it.
    func showQuestion(_ question: CardQuestion?) {
        guard question?.id != questionId else { return }
        questionViews.forEach { $0.removeFromSuperview() }
        questionViews = []
        fieldControls = []
        questionId = question?.id
        guard let question = question, let content = panel.contentView else {
            panel.allowsKey = false
            recentLines.forEach { $0.isHidden = false }
            resize(to: 150)
            return
        }
        recentLines.forEach { $0.isHidden = true }
        var items: [(NSView, CGFloat)] = []
        items.append(wrapped(question.finish == true ? "The agent is done" : "The agent asks", size: 11, color: .secondaryLabelColor))
        items.append(wrapped(question.title, size: 13, weight: .semibold))
        if let detail = question.detail { items.append(wrapped(detail, size: 12, color: .secondaryLabelColor)) }
        for row in question.rows ?? [] { items.append(wrapped("\(row.label): \(row.value)", size: 11)) }
        for field in question.fields ?? [] {
            switch field.type {
            case "checkbox":
                let box = NSButton(checkboxWithTitle: field.label, target: nil, action: nil)
                box.state = field.value?.string == "true" ? .on : .off
                items.append((box, 22)); fieldControls.append((field, box))
            case "choice":
                items.append(wrapped(field.label, size: 11, color: .secondaryLabelColor))
                let popup = NSPopUpButton(frame: .zero, pullsDown: false)
                popup.addItems(withTitles: field.options ?? [])
                if let value = field.value?.string { popup.selectItem(withTitle: value) }
                items.append((popup, 26)); fieldControls.append((field, popup))
            default:
                items.append(wrapped(field.label, size: 11, color: .secondaryLabelColor))
                let input = NSTextField(string: field.value?.string ?? "")
                input.isEditable = true
                input.isBezeled = true
                input.bezelStyle = .roundedBezel
                input.usesSingleLineMode = field.type != "longText"
                input.cell?.wraps = field.type == "longText"
                input.cell?.isScrollable = field.type != "longText"
                items.append((input, field.type == "longText" ? 48 : 24)); fieldControls.append((field, input))
            }
        }
        let gaps = CGFloat(items.count) * 4
        let total = 66 + items.reduce(0) { $0 + $1.1 } + gaps + 34 + 44
        resize(to: total)
        var y = total - 66
        for (view, height) in items {
            y -= height
            view.frame = NSRect(x: 18, y: y, width: questionWidth, height: height)
            content.addSubview(view)
            questionViews.append(view)
            y -= 4
        }
        // the buttons, right-aligned; the first is the default (Return)
        y -= 30
        var x = 18 + questionWidth
        for (index, choice) in question.actions.enumerated() {
            let button = FirstClickButton(title: choice.label, target: self, action: #selector(answer(_:)))
            button.bezelStyle = .rounded
            button.font = .systemFont(ofSize: 12)
            let width = max(72, ceil(button.intrinsicContentSize.width) + 12)
            x -= width
            button.frame = NSRect(x: x, y: y, width: width, height: 26)
            x -= 8
            button.identifier = NSUserInterfaceItemIdentifier(choice.id)
            if index == 0 { button.keyEquivalent = "\r" }
            content.addSubview(button)
            questionViews.append(button)
        }
        panel.allowsKey = fieldControls.contains { $0.1 is NSTextField }
        if panel.allowsKey, let first = fieldControls.first(where: { $0.1 is NSTextField })?.1 {
            panel.makeKey()
            panel.makeFirstResponder(first)
        }
    }

    /// The person answered: the button's id and every field's value, written whole so the server never reads half.
    @objc func answer(_ sender: NSButton) {
        guard let id = questionId, let choice = sender.identifier?.rawValue else { return }
        var values: [String: Any] = [:]
        for (field, view) in fieldControls {
            if let input = view as? NSTextField { values[field.name] = input.stringValue }
            else if let popup = view as? NSPopUpButton { values[field.name] = popup.titleOfSelectedItem ?? "" }
            else if let box = view as? NSButton { values[field.name] = box.state == .on }
        }
        let payload: [String: Any] = ["id": id, "action": choice, "values": values]
        guard let data = try? JSONSerialization.data(withJSONObject: payload) else { return }
        try? data.write(to: directory.appendingPathComponent("answer.json"), options: .atomic)
        questionViews.compactMap { $0 as? NSButton }.forEach { $0.isEnabled = false }
        panel.makeFirstResponder(nil)
        panel.allowsKey = false
    }

    /// Change the card's height keeping its top edge, and lay the header out again.
    func resize(to height: CGFloat) {
        var frame = panel.frame
        guard abs(frame.height - height) > 0.5 else { return }
        let top = frame.maxY
        frame.size.height = height
        frame.origin.y = top - height
        panel.setFrame(frame, display: true)
        dot.frame.origin.y = height - 30
        title.frame.origin.y = height - 36
        action.frame.origin.y = height - 58
        for (index, line) in recentLines.enumerated() { line.frame.origin.y = height - 78 - CGFloat(index) * 16 }
        publishGeometry()
    }

    func render(frame: CardFrame?) {
        showQuestion(frame?.question)
        let state = frame?.state ?? "running"
        let effective = control == "stopped" ? "stopped" : (control == "paused" ? "paused" : state)
        let elapsed = frame.map { elapsedText(since: $0.startedAt) } ?? "0:00"
        switch effective {
        case "stopped" where frame?.reason == "finished":
            // 8.0: the person ended the session from the end-of-work card.
            dot.layer?.backgroundColor = NSColor.systemGreen.cgColor
            title.stringValue = "Agent finished · \(elapsed)"
            action.stringValue = "The work is done and the session has ended. Close this card."
            pauseButton.isEnabled = false
            stopButton.title = "Close"
            stopButton.isEnabled = true
        case "stopped":
            dot.layer?.backgroundColor = NSColor.systemRed.cgColor
            title.stringValue = "Agent stopped · \(elapsed)"
            action.stringValue = "No further desktop input this session. Restart the server to resume."
            pauseButton.isEnabled = false
            stopButton.title = "Close"
            stopButton.isEnabled = true
        case "paused":
            dot.layer?.backgroundColor = NSColor.systemOrange.cgColor
            if let handoff = frame?.handoff {
                title.stringValue = "Your turn · \(elapsed)"
                action.stringValue = "\(handoff.message) Press Resume when you are done."
            } else if frame?.reason == "takeover" {
                title.stringValue = "You took over · \(elapsed)"
                action.stringValue = "The agent waits while you use the mouse or keyboard, and resumes when you stop."
            } else if frame?.watching != nil {
                title.stringValue = "Agent paused · \(elapsed)"
                action.stringValue = "The watch sees nothing and nothing is changed until you resume."
            } else {
                title.stringValue = "Agent paused · \(elapsed)"
                action.stringValue = "Mutations are refused; it can still look. Resume when you are ready."
            }
            pauseButton.title = "Resume"
            pauseButton.isEnabled = true
            stopButton.title = "Stop"
            stopButton.isEnabled = true
        default:
            pauseButton.title = "Pause"
            pauseButton.isEnabled = true
            stopButton.title = "Stop"
            stopButton.isEnabled = true
            if frame?.waiting == "user_active" {
                dot.layer?.backgroundColor = NSColor.systemOrange.cgColor
                title.stringValue = "Agent waiting for you · \(elapsed)"
                action.stringValue = "You are typing or moving the mouse; it resumes when you stop."
            } else if frame?.waiting == "approval" {
                dot.layer?.backgroundColor = NSColor.systemOrange.cgColor
                title.stringValue = "Agent needs approval · \(elapsed)"
                action.stringValue = current(frame) ?? "A gated action is waiting for the host's approval."
            } else if let watching = frame?.watching, current(frame) == nil {
                // Watching without acting: say what it can see, and that Pause stops it seeing.
                dot.layer?.backgroundColor = NSColor.systemPurple.cgColor
                title.stringValue = "Agent is watching this Mac · \(elapsedText(since: watching.since))"
                action.stringValue = "Sees \(watching.target). Pause and it sees nothing."
            } else {
                dot.layer?.backgroundColor = NSColor.systemBlue.cgColor
                title.stringValue = "Agent is using this Mac · \(elapsed)"
                let keys = chordLabel(frame?.chord)
                action.stringValue = current(frame) ?? (keys.map { "Idle · \($0) stops it from any app" } ?? "Idle")
            }
        }
        stopButton.toolTip = control == "stopped" ? "Close this card; the agent stays stopped"
            : chordLabel(frame?.chord).map { "Stop the agent for this session (or press \($0) anywhere)" }
            ?? "Stop the agent for this session"
        let recent = frame?.recent ?? []
        for (index, line) in recentLines.enumerated() {
            if index < recent.count {
                let item = recent[index]
                let mark = item.outcome == "failed" ? "✕" : "✓"
                line.stringValue = "\(mark) \(describe(item))"
                line.textColor = item.outcome == "failed" ? .systemRed : .tertiaryLabelColor
            } else {
                line.stringValue = ""
            }
        }
    }

    func current(_ frame: CardFrame?) -> String? {
        guard let item = frame?.action else { return nil }
        return describe(item)
    }

    func describe(_ item: CardAction) -> String {
        var text = item.label
        if let app = shortApp(item.app) {
            text += " in \(app)"
            if let window = item.window, !window.isEmpty { text += " · \(window)" }
        }
        return text
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let card = Card()
let timer = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { _ in card.tick() }
RunLoop.main.add(timer, forMode: .common)
// 7.8.1: a quick look for a move request, so a click under the card waits tens of milliseconds, not a whole tick.
let dodgeTimer = Timer.scheduledTimer(withTimeInterval: 0.03, repeats: true) { _ in card.checkDodge() }
RunLoop.main.add(dodgeTimer, forMode: .common)
signal(SIGTERM) { _ in exit(0) }
app.run()
