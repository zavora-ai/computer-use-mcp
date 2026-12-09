// The macOS drag source for computer-use-mcp's `drop_files` (8.0).
//
// macOS starts a file drag only from a window that receives a real mouseDown, so a file that is not on screen cannot
// be dragged by posting mouse events alone. This helper opens a tiny, nearly invisible panel centred on a screen point
// and waits. The server posts a HID mouse down on that point, drags to the target and releases; on the mouseDown the
// helper begins an NSDraggingSession carrying the files, and the drop lands wherever the release does (a Mail compose
// window, a chat box, a Finder folder). The panel is excluded from screen capture and never activates the app.
//
// Usage: macos-drag-source --files <path> [<path>...] --at <x>,<y> [--size <n>] [--timeout-ms <n>]
// `--at` is in screen points with the origin at the top-left of the main display, like the server's coordinates.
//
// Output, one JSON object per line on stdout:
//   {"event":"ready","frame":{"x":..,"y":..,"width":..,"height":..}}   the panel can take a mouseDown (top-left points)
//   {"event":"dragging","files":N}                                       the drag session began
//   {"event":"ended","operation":"copy|move|link|generic|none","at":{"x":..,"y":..}}   then exit 0
//   {"event":"timeout","dragging":false}                                 no drag ended in time: exit 3
//   {"event":"error","code":..}                                          bad arguments or a missing file: exit 2
//
// Compiled with `swiftc -O`. Public AppKit API only.

import AppKit
import Foundation

func emit(_ object: [String: Any]) {
    let options: JSONSerialization.WritingOptions = [.sortedKeys, .withoutEscapingSlashes]
    guard var data = try? JSONSerialization.data(withJSONObject: object, options: options) else { return }
    data.append(0x0A)
    FileHandle.standardOutput.write(data)       // one write per line, so a reader never sees half an event
}

func fail(_ code: String, _ extra: [String: Any] = [:]) -> Never {
    var object: [String: Any] = ["event": "error", "code": code]
    for (key, value) in extra { object[key] = value }
    emit(object)
    exit(2)
}

// 8.0: arguments. Every path must be absolute and exist before anything appears on screen.
var paths: [String] = []
var point: CGPoint?
var size: CGFloat = 28
var timeoutMs = 30_000
var argumentIndex = 1
let argv = CommandLine.arguments
while argumentIndex < argv.count {
    let flag = argv[argumentIndex]
    argumentIndex += 1
    switch flag {
    case "--files":
        while argumentIndex < argv.count, !argv[argumentIndex].hasPrefix("--") {
            paths.append(argv[argumentIndex])
            argumentIndex += 1
        }
    case "--at":
        guard argumentIndex < argv.count else { fail("invalid_arguments", ["message": "--at needs <x>,<y>"]) }
        let parts = argv[argumentIndex].split(separator: ",").map { Double($0.trimmingCharacters(in: .whitespaces)) }
        argumentIndex += 1
        guard parts.count == 2, let x = parts[0], let y = parts[1], x.isFinite, y.isFinite else {
            fail("invalid_arguments", ["message": "--at needs <x>,<y> in screen points"])
        }
        point = CGPoint(x: x, y: y)
    case "--size":
        guard argumentIndex < argv.count, let value = Double(argv[argumentIndex]), value >= 4, value <= 512 else {
            fail("invalid_arguments", ["message": "--size needs a number from 4 to 512"])
        }
        size = CGFloat(value)
        argumentIndex += 1
    case "--timeout-ms":
        guard argumentIndex < argv.count, let value = Int(argv[argumentIndex]), value > 0 else {
            fail("invalid_arguments", ["message": "--timeout-ms needs a positive whole number"])
        }
        timeoutMs = value
        argumentIndex += 1
    default:
        fail("invalid_arguments", ["message": "unknown argument \(flag)"])
    }
}
guard !paths.isEmpty else { fail("invalid_arguments", ["message": "--files needs at least one path"]) }
guard let at = point else { fail("invalid_arguments", ["message": "--at <x>,<y> is required"]) }
for path in paths {
    guard path.hasPrefix("/") else { fail("path_not_absolute", ["path": path]) }
    guard FileManager.default.fileExists(atPath: path) else { fail("file_not_found", ["path": path]) }
}
let urls = paths.map { URL(fileURLWithPath: $0) }

// The server's coordinates put the origin at the top-left of the main display; AppKit's at its bottom-left.
let mainHeight = CGDisplayBounds(CGMainDisplayID()).height
func toAppKit(_ p: CGPoint) -> CGPoint { CGPoint(x: p.x, y: mainHeight - p.y) }
func toTopLeft(_ p: CGPoint) -> CGPoint { CGPoint(x: p.x, y: mainHeight - p.y) }

func operationName(_ operation: NSDragOperation) -> String {
    if operation.contains(.copy) { return "copy" }
    if operation.contains(.move) { return "move" }
    if operation.contains(.link) { return "link" }
    if operation.contains(.generic) { return "generic" }
    return "none"
}

final class DragSourcePanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

/// The panel's only view: takes the first click without activating anything and starts the drag on it.
final class DragSourceView: NSView, NSDraggingSource {
    var began = false
    var ended = false

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { frame.contains(point) ? self : nil }

    override func draw(_ dirtyRect: NSRect) {
        NSColor(white: 0.5, alpha: 0.02).setFill()
        dirtyRect.fill()
    }

    override func mouseDown(with event: NSEvent) { begin(with: event) }
    // 8.0: if the mouseDown never reached the view, the first drag starts the session instead.
    override func mouseDragged(with event: NSEvent) { begin(with: event) }

    func begin(with event: NSEvent) {
        guard !began else { return }
        began = true
        let local = convert(event.locationInWindow, from: nil)
        let icon: CGFloat = 32
        let items = urls.enumerated().map { index, url -> NSDraggingItem in
            let item = NSDraggingItem(pasteboardWriter: url as NSURL)
            let image = NSWorkspace.shared.icon(forFile: url.path)
            image.size = NSSize(width: icon, height: icon)
            let offset = CGFloat(min(index, 4)) * 4
            item.setDraggingFrame(NSRect(x: local.x - icon / 2 + offset, y: local.y - icon / 2 - offset,
                                         width: icon, height: icon), contents: image)
            return item
        }
        let session = beginDraggingSession(with: items, event: event, source: self)
        session.animatesToStartingPositionsOnCancelOrFail = false
        session.draggingFormation = .pile
        emit(["event": "dragging", "files": urls.count])
    }

    func draggingSession(_ session: NSDraggingSession,
                         sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
        [.copy, .link, .generic]
    }

    func ignoreModifierKeys(for session: NSDraggingSession) -> Bool { true }

    func draggingSession(_ session: NSDraggingSession, endedAt screenPoint: NSPoint, operation: NSDragOperation) {
        guard !ended else { return }
        ended = true
        let p = toTopLeft(screenPoint)
        emit(["event": "ended", "operation": operationName(operation),
              "at": ["x": Double(p.x), "y": Double(p.y)]])
        exit(0)
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)

let centre = toAppKit(at)
let frame = NSRect(x: (centre.x - size / 2).rounded(), y: (centre.y - size / 2).rounded(), width: size, height: size)
let panel = DragSourcePanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel],
                            backing: .buffered, defer: false)
panel.isFloatingPanel = true
panel.hidesOnDeactivate = false
panel.isReleasedWhenClosed = false
panel.level = .popUpMenu                    // above normal windows and the status card
panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
panel.sharingType = .none                   // excluded from screen capture
panel.isOpaque = false
panel.backgroundColor = .clear
panel.hasShadow = false
panel.animationBehavior = .none
panel.ignoresMouseEvents = false            // the whole panel takes the click, though it is nearly transparent
let view = DragSourceView(frame: NSRect(origin: .zero, size: frame.size))
panel.contentView = view
panel.setFrame(frame, display: true)
panel.orderFrontRegardless()

// 8.0: say ready only once the window server lists the panel on screen, so a mouseDown posted then lands on it.
var readyChecks = 0
func announceWhenOnScreen() {
    readyChecks += 1
    let number = panel.windowNumber
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
    let listed = number > 0 && list.contains { ($0[kCGWindowNumber as String] as? Int) == number }
    if listed || readyChecks >= 50 {
        let topLeft = toTopLeft(CGPoint(x: panel.frame.minX, y: panel.frame.maxY))
        emit(["event": "ready",
              "frame": ["x": Double(topLeft.x), "y": Double(topLeft.y),
                        "width": Double(panel.frame.width), "height": Double(panel.frame.height)]])
        return
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(10)) { announceWhenOnScreen() }
}
DispatchQueue.main.async { announceWhenOnScreen() }

DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(timeoutMs)) {
    emit(["event": "timeout", "dragging": view.began])
    exit(3)
}
signal(SIGTERM) { _ in exit(0) }
app.run()
