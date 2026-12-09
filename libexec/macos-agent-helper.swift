// computer-use-mcp macOS agent helper (v7.5; display capture and regions 7.7.0).
//
// Compiled on first use by src/session/macos-helper.ts with `swiftc -O` into
// ~/Library/Caches/computer-use-mcp/macos-agent-helper-<sha8> and signed ad hoc.
// Every subcommand prints one JSON object on stdout; failures print {"error": ...}
// and exit 1. Nothing here activates an app, moves the pointer or touches the network.
//
//   capture --window <id> --out <file> [--width <px>] [--scale <s>] [--min-scale <s>] [--format png|jpeg] [--quality <1-100>]
//           [--region x,y,w,h]
//       ScreenCaptureKit (SCScreenshotManager, macOS 14+): the window alone, even when
//       covered, without its shadow, never activated. -> {path, width, height, hash, scale, frame, region?}
//   capture --display <id|main> --out <file> [--width <px>] [--format png|jpeg] [--quality <1-100>] [--region x,y,w,h]
//           [--overlay-pids <pid,...>]
//       7.7.0: a whole display through ScreenCaptureKit, replacing `screencapture` + `sips`. The status card and
//       the shielding-level windows of --overlay-pids (the server's agent pointer) are left out of the image.
//       frame is the display in global points.
//   --region (7.7.0) crops to x,y,w,h in points from the window's or display's top-left, at full resolution
//       (--width is ignored); the reply echoes it.
//   --diff [--diff-key <k>] [--skip-unchanged] (7.8): compare with the previous capture of the same source kept in
//       this process; the reply gains diff {changed, area, dirty?, first?}, and an unchanged capture with
//       --skip-unchanged is not encoded ({unchanged: true}, no path).
//   ocr (--window <id> | --image <file>) [--region x,y,w,h] [--languages en-US,...] [--fast]
//       Vision text recognition, on device. Boxes are image pixels, top-left origin.
//       --region is in window points with --window, in image pixels with --image.
//       -> {width, height, scale, frame?, lines: [{text, confidence, box: {x, y, w, h}}]}
//   serve [--idle-ms <ms>] (7.7.0): stays running; one JSON request per stdin line, one reply per stdout line.
//   version -> {version, macos, sck}

import CoreGraphics
import CryptoKit
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers
import Vision

let helperVersion = "8.0.0"

struct HelperError: Error {
    let code: String
    let message: String
}

func emit(_ object: [String: Any]) {
    let data = (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data("{}".utf8)
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data("\n".utf8))
}

func option(_ name: String, in args: [String]) -> String? {
    guard let index = args.firstIndex(of: name), index + 1 < args.count else { return nil }
    return args[index + 1]
}

func flag(_ name: String, in args: [String]) -> Bool { args.contains(name) }

/// 8.0: `capture --cursor` draws the pointer into this capture (ScreenCaptureKit's own cursor, as the person sees it).
var captureShowsCursor = false

func frameDict(_ rect: CGRect) -> [String: Double] {
    ["x": Double(rect.origin.x), "y": Double(rect.origin.y), "width": Double(rect.width), "height": Double(rect.height)]
}

// MARK: - ScreenCaptureKit capture

struct WindowImage {
    let image: CGImage
    let scale: Double
    let frame: CGRect
}

final class Once: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false
    func claim() -> Bool {
        lock.lock(); defer { lock.unlock() }
        if done { return false }
        done = true
        return true
    }
}

/// ScreenCaptureKit can stall indefinitely when another process is capturing at the same time (measured
/// 2026-10-09: two helpers side by side both hung). A stall becomes a JSON error the caller can act on.
/// 7.7.0: a task group waits for every child before it returns, and a stalled ScreenCaptureKit call ignores
/// cancellation, so the timeout resumes the caller itself and leaves the stalled call behind (`serve` then exits).
func withSckTimeout<T: Sendable>(_ seconds: Double, _ what: String, _ operation: @escaping @Sendable () async throws -> T) async throws -> T {
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<T, Error>) in
        let once = Once()
        let timer = Task {
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            if !Task.isCancelled && once.claim() {
                continuation.resume(throwing: HelperError(code: "sck_timeout", message: "ScreenCaptureKit did not \(what) within \(Int(seconds)) s (another capture may be running)"))
            }
        }
        Task {
            do {
                let value = try await operation()
                if once.claim() { timer.cancel(); continuation.resume(returning: value) }
            } catch {
                if once.claim() { timer.cancel(); continuation.resume(throwing: error) }
            }
        }
    }
}

@available(macOS 14.0, *)
func captureWindow(id: UInt32, width: Int?, scale userScale: Double?, minPixelScale: Double = 1) async throws -> WindowImage {
    let content: SCShareableContent
    do {
        content = try await withSckTimeout(10, "list the windows") { try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false) }
    } catch let error as HelperError {
        throw error
    } catch {
        throw HelperError(code: "screen_recording_denied",
                          message: "ScreenCaptureKit refused to list windows (Screen Recording permission?): \(error.localizedDescription)")
    }
    guard let window = content.windows.first(where: { $0.windowID == id }) else {
        throw HelperError(code: "window_not_found", message: "No window with id \(id)")
    }
    let filter = SCContentFilter(desktopIndependentWindow: window)
    // Vision reads small UI text better at 2x; on a 1x display, OCR asks for an
    // upscaled capture (minPixelScale 2) rather than the backing resolution.
    let pointScale = max(Double(filter.pointPixelScale), minPixelScale)
    let rect = filter.contentRect
    var pixelWidth = Double(rect.width) * pointScale
    var pixelHeight = Double(rect.height) * pointScale
    if let userScale, userScale > 0, userScale < 1 {
        pixelWidth *= userScale
        pixelHeight *= userScale
    }
    if let width, width > 0, Double(width) < pixelWidth {
        pixelHeight = pixelHeight * Double(width) / pixelWidth
        pixelWidth = Double(width)
    }
    let config = SCStreamConfiguration()
    config.width = max(1, Int(pixelWidth.rounded()))
    config.height = max(1, Int(pixelHeight.rounded()))
    // Without scalesToFit, SCK draws the window at its backing size into the
    // top-left of the buffer: a smaller buffer crops it, a larger one pads it.
    config.scalesToFit = true
    config.showsCursor = captureShowsCursor
    config.ignoreShadowsSingleWindow = true
    config.captureResolution = .best
    let image = try await withSckTimeout(10, "capture the window") { try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) }
    // 8.0: for some secondary windows ScreenCaptureKit draws another surface into the buffer. Blender's file browser
    // (a 1060x632 window) came back as its 1280x922 main window shrunk to fit, so every box and click mapped from it
    // landed somewhere else. A window fills its buffer up to its rounded corners; a letterboxed one leaves an edge
    // transparent. Then capture the screen area of that window alone, which maps exactly by construction.
    if isLetterboxed(image), let display = content.displays.first(where: { $0.frame.contains(CGPoint(x: window.frame.midX, y: window.frame.midY)) }) {
        let onDisplay = SCContentFilter(display: display, including: [window])
        let source = SCStreamConfiguration()
        source.sourceRect = CGRect(x: window.frame.minX - display.frame.minX, y: window.frame.minY - display.frame.minY,
                                   width: window.frame.width, height: window.frame.height)
        source.width = config.width
        source.height = config.height
        source.scalesToFit = true
        source.showsCursor = captureShowsCursor
        source.captureResolution = .best
        if let fixed = try? await withSckTimeout(10, "capture the window's screen area") { try await SCScreenshotManager.captureImage(contentFilter: onDisplay, configuration: source) } {
            return WindowImage(image: fixed, scale: Double(fixed.width) / max(1, Double(window.frame.width)), frame: window.frame)
        }
    }
    return WindowImage(image: image, scale: Double(image.width) / max(1, Double(rect.width)), frame: window.frame)
}

/// 8.0: is an edge's midpoint fully transparent? A captured window is opaque there (only its corners are rounded off);
/// ScreenCaptureKit's scale-to-fit leaves a transparent margin when the surface it drew is not the window's shape.
func isLetterboxed(_ image: CGImage) -> Bool {
    let width = image.width, height = image.height
    guard width > 8, height > 8 else { return false }
    for (x, y) in [(0, height / 2), (width - 1, height / 2), (width / 2, 0), (width / 2, height - 1)] {
        var pixel = [UInt8](repeating: 0, count: 4)
        let drawn: Bool = pixel.withUnsafeMutableBytes { buffer in
            guard let context = CGContext(data: buffer.baseAddress, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
            else { return false }
            // CoreGraphics draws from the bottom-left: shift the image so pixel (x, y from the top) lands on (0, 0).
            context.draw(image, in: CGRect(x: -x, y: -(height - 1 - y), width: width, height: height))
            return true
        }
        if drawn && pixel[3] == 0 { return true }
    }
    return false
}

/// The status card is compiled into the helper cache as `macos-status-card-<sha8>`. It sets `sharingType = .none`, which
/// ScreenCaptureKit does not honour on every release, so a display capture leaves it out by name as well.
let statusCardPrefix = "macos-status-card"

/// The agent pointer is an NSPanel at the shielding level inside the server process. Only that process's windows at
/// this level are left out: a host that embeds the server keeps its own windows in the capture.
let overlayLayer = Int(CGShieldingWindowLevel())

@available(macOS 14.0, *)
func captureDisplay(id: CGDirectDisplayID?, width: Int?, overlayPids: Set<pid_t>) async throws -> WindowImage {
    let content: SCShareableContent
    do {
        content = try await withSckTimeout(10, "list the displays") { try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true) }
    } catch let error as HelperError {
        throw error
    } catch {
        throw HelperError(code: "screen_recording_denied",
                          message: "ScreenCaptureKit refused to list displays (Screen Recording permission?): \(error.localizedDescription)")
    }
    let wanted = id ?? CGMainDisplayID()
    guard let display = content.displays.first(where: { $0.displayID == wanted }) else {
        throw HelperError(code: "display_not_found", message: "No display with id \(wanted)")
    }
    let excluded = content.windows.filter { window in
        guard let app = window.owningApplication else { return false }
        if app.applicationName.hasPrefix(statusCardPrefix) || app.bundleIdentifier.hasPrefix(statusCardPrefix) { return true }
        return overlayPids.contains(app.processID) && window.windowLayer >= overlayLayer
    }
    let filter = SCContentFilter(display: display, excludingWindows: excluded)
    let pointScale = Double(filter.pointPixelScale)
    var pixelWidth = Double(display.width) * pointScale
    var pixelHeight = Double(display.height) * pointScale
    if let width, width > 0, Double(width) < pixelWidth {
        pixelHeight = pixelHeight * Double(width) / pixelWidth
        pixelWidth = Double(width)
    }
    let config = SCStreamConfiguration()
    config.width = max(1, Int(pixelWidth.rounded()))
    config.height = max(1, Int(pixelHeight.rounded()))
    config.scalesToFit = true
    config.showsCursor = captureShowsCursor
    config.captureResolution = .best
    let image = try await withSckTimeout(10, "capture the display") { try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) }
    return WindowImage(image: image, scale: Double(image.width) / max(1, Double(display.width)), frame: CGDisplayBounds(wanted))
}

func captureDisplayChecked(id: CGDirectDisplayID?, width: Int?, overlayPids: Set<pid_t>) async throws -> WindowImage {
    if #available(macOS 14.0, *) {
        return try await captureDisplay(id: id, width: width, overlayPids: overlayPids)
    }
    throw HelperError(code: "sck_unavailable", message: "SCScreenshotManager needs macOS 14 or later")
}

/// Crop a capture to `region` (points from its top-left). `scale` is image pixels per point.
func crop(_ captured: WindowImage, to region: CGRect) throws -> WindowImage {
    let s = captured.scale
    let pixels = CGRect(x: region.minX * s, y: region.minY * s, width: region.width * s, height: region.height * s)
        .integral.intersection(CGRect(x: 0, y: 0, width: captured.image.width, height: captured.image.height))
    guard !pixels.isNull, pixels.width >= 1, pixels.height >= 1, let cropped = captured.image.cropping(to: pixels) else {
        throw HelperError(code: "invalid_region", message: "The region lies outside the capture")
    }
    return WindowImage(image: cropped, scale: s, frame: captured.frame)
}

func captureWindowChecked(id: UInt32, width: Int?, scale: Double?, minPixelScale: Double = 1) async throws -> WindowImage {
    if #available(macOS 14.0, *) {
        return try await captureWindow(id: id, width: width, scale: scale, minPixelScale: minPixelScale)
    }
    throw HelperError(code: "sck_unavailable", message: "SCScreenshotManager needs macOS 14 or later")
}

/// 8.0 (roadmap 21a): `--mask x,y,w,h;...` in screen points: rectangles painted black before anything is encoded or
/// read, so a password field's dots (or a field that shows its secret) never leave the helper.
func parseMask(_ text: String?) -> [CGRect] {
    guard let text, !text.isEmpty else { return [] }
    return text.split(separator: ";").compactMap { part in
        let n = part.split(separator: ",").compactMap { Double($0) }
        return n.count == 4 && n[2] > 0 && n[3] > 0 ? CGRect(x: n[0], y: n[1], width: n[2], height: n[3]) : nil
    }
}

func masked(_ captured: WindowImage, _ rects: [CGRect]) -> WindowImage {
    guard !rects.isEmpty else { return captured }
    let image = captured.image
    let width = image.width, height = image.height
    guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return captured }
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    context.setFillColor(CGColor(red: 0, green: 0, blue: 0, alpha: 1))
    let s = captured.scale
    for rect in rects {
        // Screen points to image pixels; CoreGraphics draws from the bottom-left.
        let x = (rect.minX - captured.frame.minX) * s, y = (rect.minY - captured.frame.minY) * s
        let pixels = CGRect(x: x - 2, y: Double(height) - (y + rect.height * s) - 2, width: rect.width * s + 4, height: rect.height * s + 4)
        context.fill(pixels)
    }
    guard let out = context.makeImage() else { return captured }
    return WindowImage(image: out, scale: captured.scale, frame: captured.frame)
}

func encode(_ image: CGImage, to path: String, format: String, quality: Double) throws -> Data {
    let type = (format == "png" ? UTType.png : UTType.jpeg).identifier as CFString
    let data = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(data, type, 1, nil) else {
        throw HelperError(code: "encode_failed", message: "Could not create an image destination")
    }
    let properties: [CFString: Any] = format == "png" ? [:] : [kCGImageDestinationLossyCompressionQuality: quality]
    CGImageDestinationAddImage(destination, image, properties as CFDictionary)
    guard CGImageDestinationFinalize(destination) else {
        throw HelperError(code: "encode_failed", message: "Could not encode the image")
    }
    try (data as Data).write(to: URL(fileURLWithPath: path), options: .atomic)
    return data as Data
}

func shortHash(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined().prefix(16).description
}

// MARK: - Vision OCR

func recognise(_ image: CGImage, region: CGRect?, languages: [String]?, fast: Bool) throws -> [[String: Any]] {
    var source = image
    var origin = CGPoint.zero
    if let region {
        let bounded = region.intersection(CGRect(x: 0, y: 0, width: image.width, height: image.height)).integral
        guard !bounded.isNull, bounded.width >= 1, bounded.height >= 1, let cropped = image.cropping(to: bounded) else {
            throw HelperError(code: "invalid_region", message: "The region lies outside the image")
        }
        source = cropped
        origin = bounded.origin
    }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = fast ? .fast : .accurate
    request.usesLanguageCorrection = !fast
    if let languages, !languages.isEmpty { request.recognitionLanguages = languages }
    let handler = VNImageRequestHandler(cgImage: source, options: [:])
    try handler.perform([request])
    let width = Double(source.width)
    let height = Double(source.height)
    var lines: [[String: Any]] = []
    for observation in request.results ?? [] {
        guard let candidate = observation.topCandidates(1).first else { continue }
        let box = observation.boundingBox  // normalised, bottom-left origin
        lines.append([
            "text": candidate.string,
            "confidence": Double(candidate.confidence),
            "box": [
                "x": Double(origin.x) + Double(box.minX) * width,
                "y": Double(origin.y) + (1 - Double(box.maxY)) * height,
                "w": Double(box.width) * width,
                "h": Double(box.height) * height,
            ],
        ])
    }
    return lines
}

func loadImage(_ path: String) throws -> CGImage {
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
        throw HelperError(code: "image_unreadable", message: "Could not read \(path)")
    }
    return image
}

func parseRegion(_ text: String?) throws -> CGRect? {
    guard let text else { return nil }
    let parts = text.split(separator: ",").compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
    guard parts.count == 4, parts[2] > 0, parts[3] > 0 else {
        throw HelperError(code: "invalid_region", message: "--region expects x,y,w,h (points for capture and window OCR, image pixels for --image)")
    }
    return CGRect(x: parts[0], y: parts[1], width: parts[2], height: parts[3])
}

// MARK: - Change detection for the live watcher (7.8)

/// A persistent SCStream was tried for the watcher first (2026-10-25): while one ran, a capture from any other process
/// hung, the stream stopped delivering frames, and captures stayed broken until the streaming process exited. So the
/// watcher samples with ordinary captures under the cross-server lock, and this keeps the last sample of each source in
/// the warm process to say what changed, without the server decoding an image.
final class Thumbnails: @unchecked Sendable {
    private let lock = NSLock()
    private var last: [String: (width: Int, height: Int, pixels: [UInt8])] = [:]
    func swap(_ key: String, _ value: (width: Int, height: Int, pixels: [UInt8])) -> (width: Int, height: Int, pixels: [UInt8])? {
        lock.lock(); defer { lock.unlock() }
        let previous = last[key]
        last[key] = value
        return previous
    }
    func peek(_ key: String) -> (width: Int, height: Int, pixels: [UInt8])? {
        lock.lock(); defer { lock.unlock() }
        return last[key]
    }
}
let thumbnails = Thumbnails()

/// A small grey copy of the image (160 wide), enough to see a dialog, a line of text or a progress bar change.
func thumbnail(_ image: CGImage) -> (width: Int, height: Int, pixels: [UInt8])? {
    let width = 160
    let height = max(1, Int((Double(width) * Double(image.height) / max(1, Double(image.width))).rounded()))
    var pixels = [UInt8](repeating: 0, count: width * height)
    let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
        guard let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8,
                                      bytesPerRow: width, space: CGColorSpaceCreateDeviceGray(),
                                      bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
        context.interpolationQuality = .medium
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return true
    }
    return drawn ? (width, height, pixels) : nil
}

/// The share of the thumbnail that changed by more than a few grey levels, and the box around it (fractions of the
/// image, top-left origin).
func difference(_ before: (width: Int, height: Int, pixels: [UInt8]), _ after: (width: Int, height: Int, pixels: [UInt8])) -> [String: Any] {
    guard before.width == after.width, before.height == after.height else { return ["changed": true, "area": 1.0, "resized": true] }
    var count = 0, minX = after.width, minY = after.height, maxX = -1, maxY = -1
    for y in 0..<after.height {
        for x in 0..<after.width {
            let index = y * after.width + x
            if abs(Int(before.pixels[index]) - Int(after.pixels[index])) > 12 {
                count += 1
                minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y)
            }
        }
    }
    guard count > 0 else { return ["changed": false, "area": 0.0] }
    let w = Double(after.width), h = Double(after.height)
    // 8.0: where it changed, as separate boxes (cells of 8 thumbnail pixels joined when they touch), and how strongly
    // (mean grey change over the changed pixels, 0-1). A stroke on the nose and a tooltip in a corner are two boxes.
    let cell = 8
    let cols = (after.width + cell - 1) / cell, rows = (after.height + cell - 1) / cell
    var cells = [Int](repeating: 0, count: cols * rows)
    var total = 0
    for y in 0..<after.height {
        for x in 0..<after.width {
            let index = y * after.width + x
            let delta = abs(Int(before.pixels[index]) - Int(after.pixels[index]))
            if delta > 12 { cells[(y / cell) * cols + x / cell] += 1; total += delta }
        }
    }
    var seen = [Bool](repeating: false, count: cols * rows)
    var boxes: [(count: Int, x0: Int, y0: Int, x1: Int, y1: Int)] = []
    for start in 0..<(cols * rows) where cells[start] > 0 && !seen[start] {
        var stack = [start]; seen[start] = true
        var box = (count: 0, x0: cols, y0: rows, x1: -1, y1: -1)
        while let current = stack.popLast() {
            let cx = current % cols, cy = current / cols
            box.count += cells[current]
            box.x0 = min(box.x0, cx); box.x1 = max(box.x1, cx); box.y0 = min(box.y0, cy); box.y1 = max(box.y1, cy)
            for (dx, dy) in [(-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (1, 1), (-1, 1), (1, -1)] {
                let nx = cx + dx, ny = cy + dy
                guard nx >= 0, ny >= 0, nx < cols, ny < rows else { continue }
                let next = ny * cols + nx
                if cells[next] > 0 && !seen[next] { seen[next] = true; stack.append(next) }
            }
        }
        boxes.append(box)
    }
    boxes.sort { $0.count > $1.count }
    let listed: [[String: Double]] = boxes.prefix(6).map { box in
        let x = Double(box.x0 * cell) / w, y = Double(box.y0 * cell) / h
        return ["x": x, "y": y, "width": min(1 - x, Double((box.x1 - box.x0 + 1) * cell) / w), "height": min(1 - y, Double((box.y1 - box.y0 + 1) * cell) / h),
                "area": (Double(box.count) / (w * h) * 10_000).rounded() / 10_000]
    }
    return [
        "changed": true,
        "area": (Double(count) / (w * h) * 10_000).rounded() / 10_000,
        "dirty": ["x": Double(minX) / w, "y": Double(minY) / h, "width": Double(maxX - minX + 1) / w, "height": Double(maxY - minY + 1) / h],
        "boxes": listed,
        "strength": (Double(total) / Double(count) / 255 * 1000).rounded() / 1000,
    ]
}

// MARK: - measure (8.0)

/// The whole image as 8-bit grey.
func greyPixels(_ image: CGImage) -> (width: Int, height: Int, pixels: [UInt8])? {
    let width = image.width, height = image.height
    var pixels = [UInt8](repeating: 0, count: width * height)
    let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
        guard let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8,
                                      bytesPerRow: width, space: CGColorSpaceCreateDeviceGray(),
                                      bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
        context.interpolationQuality = .none
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return true
    }
    return drawn ? (width, height, pixels) : nil
}

/// The whole image as 8-bit RGBA (sRGB), for views that carry data in colour (a normal view).
func rgbaPixels(_ image: CGImage) -> (width: Int, height: Int, pixels: [UInt8])? {
    let width = image.width, height = image.height
    var pixels = [UInt8](repeating: 0, count: width * height * 4)
    let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8,
                                      bytesPerRow: width * 4, space: space,
                                      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return false }
        context.interpolationQuality = .none
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return true
    }
    return drawn ? (width, height, pixels) : nil
}

/// The largest connected shape brighter (or, with `dark`, darker) than the threshold, as a mask.
func largestShape(_ grey: (width: Int, height: Int, pixels: [UInt8]), threshold: Int, dark: Bool) -> (mask: [Bool], area: Int) {
    let w = grey.width, h = grey.height
    var label = [Int32](repeating: 0, count: w * h)
    var best: Int32 = 0, bestArea = 0, next: Int32 = 0
    var stack: [Int] = []
    let inside: (Int) -> Bool = { dark ? Int(grey.pixels[$0]) < threshold : Int(grey.pixels[$0]) > threshold }
    for start in 0..<(w * h) where label[start] == 0 && inside(start) {
        next += 1
        var area = 0
        stack.removeAll(keepingCapacity: true); stack.append(start); label[start] = next
        while let current = stack.popLast() {
            area += 1
            let x = current % w, y = current / w
            if x > 0 { let n = current - 1; if label[n] == 0 && inside(n) { label[n] = next; stack.append(n) } }
            if x < w - 1 { let n = current + 1; if label[n] == 0 && inside(n) { label[n] = next; stack.append(n) } }
            if y > 0 { let n = current - w; if label[n] == 0 && inside(n) { label[n] = next; stack.append(n) } }
            if y < h - 1 { let n = current + w; if label[n] == 0 && inside(n) { label[n] = next; stack.append(n) } }
        }
        if area > bestArea { bestArea = area; best = next }
    }
    var mask = [Bool](repeating: false, count: w * h)
    if best != 0 { for index in 0..<(w * h) where label[index] == best { mask[index] = true } }
    return (mask, bestArea)
}

/// Per row of a mask: the first and last column inside it, or nil.
func rowEdges(_ mask: [Bool], width: Int, height: Int) -> [(left: Int, right: Int)?] {
    var rows = [(left: Int, right: Int)?](repeating: nil, count: height)
    for y in 0..<height {
        var left = -1, right = -1
        let base = y * width
        for x in 0..<width where mask[base + x] { if left < 0 { left = x }; right = x }
        if left >= 0 { rows[y] = (left, right) }
    }
    return rows
}

/// How far a mask reaches along a ray from a point (pixels), tolerating a 12 pixel gap.
func reach(_ mask: [Bool], width: Int, height: Int, from origin: (x: Double, y: Double), angle: Double) -> Double {
    let dx = cos(angle), dy = -sin(angle)
    var r = 0.0, last = 0.0
    while true {
        let x = Int((origin.x + dx * r).rounded()), y = Int((origin.y + dy * r).rounded())
        if x < 0 || y < 0 || x >= width || y >= height { break }
        if mask[y * width + x] { last = r } else if r - last > 12 { break }
        r += 0.5
    }
    return (last * 10).rounded() / 10
}

/// A least-squares circle through points, refitted on the nearest 60% so a bump on a round shape does not pull it.
func fitCircle(_ points: [(x: Double, y: Double)]) -> (cx: Double, cy: Double, r: Double, residual: Double)? {
    func fit(_ p: [(x: Double, y: Double)]) -> (Double, Double, Double)? {
        guard p.count >= 8 else { return nil }
        // Solve [2x 2y 1] [cx cy c]' = x^2 + y^2 by the normal equations.
        var a = [[Double]](repeating: [Double](repeating: 0, count: 3), count: 3), b = [Double](repeating: 0, count: 3)
        for q in p {
            let row = [2 * q.x, 2 * q.y, 1.0], rhs = q.x * q.x + q.y * q.y
            for i in 0..<3 { b[i] += row[i] * rhs; for j in 0..<3 { a[i][j] += row[i] * row[j] } }
        }
        for i in 0..<3 {
            var pivot = i
            for k in (i + 1)..<3 where abs(a[k][i]) > abs(a[pivot][i]) { pivot = k }
            if abs(a[pivot][i]) < 1e-9 { return nil }
            a.swapAt(i, pivot); b.swapAt(i, pivot)
            for k in (i + 1)..<3 {
                let f = a[k][i] / a[i][i]
                b[k] -= f * b[i]
                for j in i..<3 { a[k][j] -= f * a[i][j] }
            }
        }
        var x = [Double](repeating: 0, count: 3)
        for i in stride(from: 2, through: 0, by: -1) {
            var sum = b[i]
            for j in (i + 1)..<3 { sum -= a[i][j] * x[j] }
            x[i] = sum / a[i][i]
        }
        let radius = (x[2] + x[0] * x[0] + x[1] * x[1]).squareRoot()
        return radius.isFinite ? (x[0], x[1], radius) : nil
    }
    guard var current = fit(points) else { return nil }
    var residual = 0.0
    for _ in 0..<3 {
        let cx = current.0, cy = current.1, radius = current.2
        let distances: [Double] = points.map { point in
            let dx: Double = point.x - cx, dy: Double = point.y - cy
            let distance: Double = (dx * dx + dy * dy).squareRoot()
            return abs(distance - radius)
        }
        let sorted = distances.sorted()
        let cut = max(1.0, sorted[Int(Double(sorted.count - 1) * 0.6)])
        let kept = zip(points, distances).filter { $0.1 <= cut }.map { $0.0 }
        residual = sorted[Int(Double(sorted.count - 1) * 0.6)]
        guard let refit = fit(kept) else { break }
        current = refit
    }
    return (current.0, current.1, current.2, residual)
}

func round2(_ value: Double) -> Double { (value * 100).rounded() / 100 }

/// `measure`: read an image into numbers. Everything is in pixels of the measured image (after --region).
func measure(_ image: CGImage, args: [String]) throws -> [String: Any] {
    guard let grey = greyPixels(image) else { throw HelperError(code: "measure_failed", message: "the image could not be read") }
    let w = grey.width, h = grey.height
    let mode = option("--mode", in: args) ?? "outline"
    let threshold = min(254, max(1, Int(option("--threshold", in: args) ?? "127") ?? 127))
    let dark = flag("--dark", in: args)
    var reply: [String: Any] = ["mode": mode, "width": w, "height": h]
    func numbers(_ name: String, _ count: Int) throws -> [Double]? {
        guard let text = option(name, in: args) else { return nil }
        let parts = text.split(separator: ",").compactMap { Double($0) }
        guard parts.count == count else { throw usage("\(name) expects \(count) numbers") }
        return parts
    }
    if mode == "grid" {
        guard let g = try numbers("--grid", 5), g[4] >= 1 else { throw usage("grid needs --grid x0,y0,x1,y1,step") }
        let half = max(0, (Int(option("--mean", in: args) ?? "3") ?? 3) / 2)
        if flag("--rgb", in: args) {
            // 8.0 (R1): colour on the grid, for a view whose colour is data (normals as RGB).
            guard let colour = rgbaPixels(image) else { throw HelperError(code: "measure_failed", message: "the image could not be read") }
            var rows: [[[Double]]] = []
            var y = g[1]
            while y <= g[3] + 1e-9 {
                var row: [[Double]] = []
                var x = g[0]
                while x <= g[2] + 1e-9 {
                    var sum = [0, 0, 0], n = 0
                    for yy in (Int(y) - half)...(Int(y) + half) where yy >= 0 && yy < h {
                        for xx in (Int(x) - half)...(Int(x) + half) where xx >= 0 && xx < w {
                            let base = (yy * w + xx) * 4
                            sum[0] += Int(colour.pixels[base]); sum[1] += Int(colour.pixels[base + 1]); sum[2] += Int(colour.pixels[base + 2]); n += 1
                        }
                    }
                    row.append(n > 0 ? sum.map { (Double($0) / Double(n) * 10).rounded() / 10 } : [-1, -1, -1])
                    x += g[4]
                }
                rows.append(row)
                y += g[4]
                if rows.count * (rows.first?.count ?? 1) > 40_000 { throw usage("the grid has more than 40,000 points") }
            }
            reply["grid"] = ["x0": g[0], "y0": g[1], "step": g[4], "cols": rows.first?.count ?? 0, "rows": rows.count]
            reply["colours"] = rows
            return reply
        }
        var values: [[Double]] = []
        var y = g[1]
        while y <= g[3] + 1e-9 {
            var row: [Double] = []
            var x = g[0]
            while x <= g[2] + 1e-9 {
                var sum = 0, n = 0
                for yy in (Int(y) - half)...(Int(y) + half) where yy >= 0 && yy < h {
                    for xx in (Int(x) - half)...(Int(x) + half) where xx >= 0 && xx < w { sum += Int(grey.pixels[yy * w + xx]); n += 1 }
                }
                row.append(n > 0 ? (Double(sum) / Double(n) * 10).rounded() / 10 : -1)
                x += g[4]
            }
            values.append(row)
            y += g[4]
            if values.count * (values.first?.count ?? 1) > 40_000 { throw usage("the grid has more than 40,000 points") }
        }
        reply["grid"] = ["x0": g[0], "y0": g[1], "step": g[4], "cols": values.first?.count ?? 0, "rows": values.count]
        reply["values"] = values
        return reply
    }
    let shape = largestShape(grey, threshold: threshold, dark: dark)
    guard shape.area > 0 else { reply["shape"] = NSNull(); return reply }
    let edges = rowEdges(shape.mask, width: w, height: h)
    var minX = w, maxX = -1, minY = h, maxY = -1, sumX = 0.0, sumY = 0.0
    for y in 0..<h { if let e = edges[y] { minX = min(minX, e.left); maxX = max(maxX, e.right); minY = min(minY, y); maxY = y } }
    for index in 0..<(w * h) where shape.mask[index] { sumX += Double(index % w); sumY += Double(index / w) }
    let centroid = (x: sumX / Double(shape.area), y: sumY / Double(shape.area))
    // Sub-pixel edges: the anti-aliased pixel just outside says how far the edge reaches into it.
    func soft(_ y: Int, _ e: (left: Int, right: Int)) -> (Double, Double) {
        let base = y * w
        let outsideLeft = e.left > 0 ? Double(grey.pixels[base + e.left - 1]) / 255 : 0
        let outsideRight = e.right + 1 < w ? Double(grey.pixels[base + e.right + 1]) / 255 : 0
        return dark ? (Double(e.left) - (1 - outsideLeft), Double(e.right) + 1 + (1 - outsideRight))
                    : (Double(e.left) - outsideLeft, Double(e.right) + 1 + outsideRight)
    }
    var info: [String: Any] = [
        "area": shape.area, "bbox": [minX, minY, maxX - minX + 1, maxY - minY + 1],
        "centroid": [round2(centroid.x), round2(centroid.y)],
    ]
    var edgePoints: [(x: Double, y: Double)] = []
    for y in minY...maxY { if let e = edges[y] { let s = soft(y, e); edgePoints.append((s.0, Double(y))); edgePoints.append((s.1, Double(y))) } }
    if let circle = fitCircle(edgePoints) {
        info["circle"] = ["cx": round2(circle.cx), "cy": round2(circle.cy), "r": round2(circle.r), "residual": round2(circle.residual)]
    }
    reply["shape"] = info
    let origin = try numbers("--origin", 2).map { (x: $0[0], y: $0[1]) } ?? centroid
    let rayCount = min(720, max(0, Int(option("--rays", in: args) ?? "0") ?? 0))
    let rowStep = max(0, Int(option("--rows", in: args) ?? "0") ?? 0)
    if rayCount > 0 {
        reply["origin"] = [round2(origin.x), round2(origin.y)]
        reply["rays"] = (0..<rayCount).map { reach(shape.mask, width: w, height: h, from: origin, angle: 2 * Double.pi * Double($0) / Double(rayCount)) }
    }
    if mode == "compare" {
        guard let targetPath = option("--target", in: args), let place = try numbers("--place", 3), place[0] > 0 else {
            throw usage("compare needs --target <image> and --place scale,tx,ty")
        }
        guard let target = greyPixels(try loadImage(targetPath)) else { throw HelperError(code: "measure_failed", message: "the target image could not be read") }
        // Nearest-neighbour placement of the target into this image: target pixel (u, v) lands at (a*u + tx, a*v + ty).
        var placed = [Bool](repeating: false, count: w * h)
        var targetArea = 0, both = 0, either = 0
        for y in 0..<h {
            let v = Int(((Double(y) - place[2]) / place[0]).rounded())
            guard v >= 0, v < target.height else { continue }
            for x in 0..<w {
                let u = Int(((Double(x) - place[1]) / place[0]).rounded())
                if u >= 0, u < target.width, target.pixels[v * target.width + u] > 127 { placed[y * w + x] = true }
            }
        }
        for index in 0..<(w * h) {
            let a = shape.mask[index], b = placed[index]
            if b { targetArea += 1 }
            if a && b { both += 1 }
            if a || b { either += 1 }
        }
        reply["target"] = ["area": targetArea, "missing": targetArea - both, "extra": shape.area - both,
                           "overlap": either > 0 ? (Double(both) / Double(either) * 10_000).rounded() / 10_000 : 0]
        if rayCount > 0 {
            reply["target_rays"] = (0..<rayCount).map { reach(placed, width: w, height: h, from: origin, angle: 2 * Double.pi * Double($0) / Double(rayCount)) }
        }
        if rowStep > 0 {
            let targetEdges = rowEdges(placed, width: w, height: h)
            var rows: [[Double]] = []
            for y in stride(from: 0, to: h, by: rowStep) {
                if let e = edges[y], let t = targetEdges[y] { let s = soft(y, e); rows.append([Double(y), round2(s.0), round2(s.1), Double(t.left), Double(t.right + 1)]) }
            }
            reply["rows"] = rows
        }
    } else if rowStep > 0 {
        var rows: [[Double]] = []
        for y in stride(from: minY, through: maxY, by: rowStep) { if let e = edges[y] { let s = soft(y, e); rows.append([Double(y), round2(s.0), round2(s.1)]) } }
        reply["rows"] = rows
    }
    return reply
}

// MARK: - commands

func usage(_ message: String) -> HelperError { HelperError(code: "usage", message: message) }

/// One command, as a reply object. Errors are thrown; `main` and `serve` turn them into {"error": ...}.
func runCommand(_ args: [String]) async throws -> [String: Any] {
    guard let command = args.first else { throw usage("capture | ocr | measure | serve | version") }
    switch command {
    case "version":
        var sck = false
        if #available(macOS 14.0, *) { sck = true }
        return ["version": helperVersion, "macos": ProcessInfo.processInfo.operatingSystemVersionString, "sck": sck]
    case "capture":
        guard let out = option("--out", in: args) else { throw usage("capture needs --out <file>") }
        let format = option("--format", in: args) ?? (out.lowercased().hasSuffix(".png") ? "png" : "jpeg")
        let quality = min(1, max(0.01, (Double(option("--quality", in: args) ?? "80") ?? 80) / 100))
        let region = try parseRegion(option("--region", in: args))
        let width = option("--width", in: args).flatMap { Int($0) }
        captureShowsCursor = flag("--cursor", in: args)
        defer { captureShowsCursor = false }
        var captured: WindowImage
        var source: [String: Any]
        if let displayText = option("--display", in: args) {
            let id: CGDirectDisplayID? = displayText == "main" ? nil : CGDirectDisplayID(displayText)
            if displayText != "main" && id == nil { throw usage("--display expects a display id or main") }
            let pids = Set((option("--overlay-pids", in: args) ?? "").split(separator: ",").compactMap { pid_t($0) })
            // A region is cut from the full-resolution capture, so --width applies to the whole display only.
            captured = try await captureDisplayChecked(id: id, width: region == nil ? width : nil, overlayPids: pids)
            source = ["display": Int(id ?? CGMainDisplayID())]
        } else if let idText = option("--window", in: args), let id = UInt32(idText) {
            captured = try await captureWindowChecked(
                id: id, width: region == nil ? width : nil,
                scale: option("--scale", in: args).flatMap { Double($0) },
                minPixelScale: option("--min-scale", in: args).flatMap { Double($0) } ?? 1)
            source = ["window": Int(id)]
        } else {
            throw usage("capture needs --window <id> or --display <id|main>")
        }
        captured = masked(captured, parseMask(option("--mask", in: args)))
        if let region { captured = try crop(captured, to: region) }
        // 7.8: --diff compares this capture with the previous one of the same source (the live watcher); with
        // --skip-unchanged an unchanged capture is not encoded at all.
        var diff: [String: Any]?
        if flag("--diff", in: args), let small = thumbnail(captured.image) {
            let key = option("--diff-key", in: args) ?? (source.map { "\($0.key):\($0.value)" }.joined() + (region.map { ":\($0)" } ?? ""))
            // 8.0: --diff-hold compares with the stored capture and keeps it, so several looks after one "before" all
            // say what changed since then (a step's check polls until the change shows).
            if flag("--diff-hold", in: args), let held = thumbnails.peek(key) { diff = difference(held, small) }
            else { diff = thumbnails.swap(key, small).map { difference($0, small) } ?? ["changed": true, "area": 1.0, "first": true] }
        }
        if let diff, flag("--diff-only", in: args) {
            // 8.0: the comparison alone; nothing is encoded or written.
            var reply: [String: Any] = ["diff": diff, "width": captured.image.width, "height": captured.image.height,
                                        "scale": captured.scale, "frame": frameDict(captured.frame)]
            reply.merge(source) { first, _ in first }
            return reply
        }
        if let diff, diff["changed"] as? Bool == false, flag("--skip-unchanged", in: args) {
            var reply: [String: Any] = ["unchanged": true, "diff": diff, "width": captured.image.width, "height": captured.image.height,
                                        "scale": captured.scale, "frame": frameDict(captured.frame)]
            reply.merge(source) { first, _ in first }
            return reply
        }
        let data = try encode(captured.image, to: out, format: format, quality: quality)
        var reply: [String: Any] = [
            "path": out, "width": captured.image.width, "height": captured.image.height,
            "hash": shortHash(data), "scale": captured.scale, "frame": frameDict(captured.frame),
            "mimeType": format == "png" ? "image/png" : "image/jpeg", "bytes": data.count,
        ]
        reply.merge(source) { first, _ in first }
        if let region { reply["region"] = frameDict(region) }
        if let diff { reply["diff"] = diff }
        return reply
    case "ocr":
        var region = try parseRegion(option("--region", in: args))
        let languages = option("--languages", in: args)?.split(separator: ",").map { String($0) }
        let fast = flag("--fast", in: args)
        var result: [String: Any] = [:]
        let image: CGImage
        if let idText = option("--window", in: args), let id = UInt32(idText) {
            let captured = masked(try await captureWindowChecked(id: id, width: nil, scale: nil, minPixelScale: 2), parseMask(option("--mask", in: args)))
            image = captured.image
            if let points = region {
                let s = captured.scale
                region = CGRect(x: points.minX * s, y: points.minY * s, width: points.width * s, height: points.height * s)
            }
            result["scale"] = captured.scale
            result["frame"] = frameDict(captured.frame)
        } else if let path = option("--image", in: args) {
            image = try loadImage(path)
        } else {
            throw usage("ocr needs --window <id> or --image <file>")
        }
        let started = Date()
        result["lines"] = try recognise(image, region: region, languages: languages, fast: fast)
        result["width"] = image.width
        result["height"] = image.height
        result["ocrMs"] = Int(Date().timeIntervalSince(started) * 1000)
        return result
    case "measure":
        // 8.0: read a window, a display or an image file into numbers: the largest shape's outline, grey levels on a
        // grid, or the shape against a target image. No model looks at anything.
        var region = try parseRegion(option("--region", in: args))
        var result: [String: Any] = [:]
        var image: CGImage
        if let idText = option("--window", in: args), let id = UInt32(idText) {
            let captured = try await captureWindowChecked(id: id, width: nil, scale: nil, minPixelScale: 1)
            image = captured.image
            if let points = region {
                let s = captured.scale
                region = CGRect(x: points.minX * s, y: points.minY * s, width: points.width * s, height: points.height * s)
            }
            result["scale"] = captured.scale
            result["frame"] = frameDict(captured.frame)
        } else if let displayText = option("--display", in: args) {
            let id: CGDirectDisplayID? = displayText == "main" ? nil : CGDirectDisplayID(displayText)
            let captured = try await captureDisplayChecked(id: id, width: nil, overlayPids: [])
            image = captured.image
            if let points = region {
                let s = captured.scale
                region = CGRect(x: points.minX * s, y: points.minY * s, width: points.width * s, height: points.height * s)
            }
            result["scale"] = captured.scale
            result["frame"] = frameDict(captured.frame)
        } else if let path = option("--image", in: args) {
            image = try loadImage(path)
            result["scale"] = 1.0
        } else {
            throw usage("measure needs --window <id>, --display <id|main> or --image <file>")
        }
        if let region {
            let bounds = CGRect(x: 0, y: 0, width: image.width, height: image.height)
            let cut = region.integral.intersection(bounds)
            guard !cut.isEmpty, let cropped = image.cropping(to: cut) else { throw usage("the region is outside the image") }
            image = cropped
            result["offset"] = [Int(cut.minX), Int(cut.minY)]
        }
        let started = Date()
        result.merge(try measure(image, args: args)) { first, _ in first }
        result["measureMs"] = Int(Date().timeIntervalSince(started) * 1000)
        return result
    default:
        throw usage("unknown command \(command); expected capture | ocr | measure | serve | version")
    }
}

func errorReply(_ error: Error) -> [String: Any] {
    if let error = error as? HelperError { return ["error": error.code, "message": error.message] }
    return ["error": "failed", "message": error.localizedDescription]
}

// MARK: - serve (7.7.0)

/// `serve [--idle-ms <ms>]`: one request per stdin line, `{"id": n, "args": ["capture", ...]}`, one reply per stdout
/// line with the same `id`. Starting this process, loading the frameworks and opening the WindowServer connection cost
/// about 200 ms of every one-shot capture; a capture in a warm process takes about 60 ms. The process exits when stdin
/// closes (the server is gone) or after --idle-ms without a request (default 60 s).
final class Idle: @unchecked Sendable {
    private let lock = NSLock()
    private var last = Date()
    private var busy = false
    func begin() { lock.lock(); busy = true; lock.unlock() }
    func end() { lock.lock(); busy = false; last = Date(); lock.unlock() }
    func expired(after seconds: Double) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return !busy && Date().timeIntervalSince(last) > seconds
    }
}

func serve(idleSeconds: Double) async {
    let idle = Idle()
    Thread.detachNewThread {
        while true {
            Thread.sleep(forTimeInterval: 1)
            if idle.expired(after: idleSeconds) { exit(0) }
        }
    }
    while let line = readLine(strippingNewline: true) {
        if line.isEmpty { continue }
        idle.begin()
        var reply: [String: Any]
        var id: Any = NSNull()
        if let data = line.data(using: .utf8),
           let request = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let requestArgs = request["args"] as? [String] {
            id = request["id"] ?? NSNull()
            if requestArgs.first == "serve" {
                reply = ["error": "usage", "message": "serve cannot be nested"]
            } else {
                do { reply = try await runCommand(requestArgs) } catch { reply = errorReply(error) }
            }
        } else {
            reply = ["error": "usage", "message": "expected {\"id\": n, \"args\": [...]}"]
        }
        reply["id"] = id
        emit(reply)
        // A stalled ScreenCaptureKit call is still running in this process, and the next capture would hang on it.
        if reply["error"] as? String == "sck_timeout" { exit(0) }
        idle.end()
    }
    exit(0)
}

// MARK: - main

let args = Array(CommandLine.arguments.dropFirst())
// Opens the WindowServer connection ScreenCaptureKit expects in a command-line tool.
_ = CGMainDisplayID()

if args.first == "serve" {
    let idleMs = option("--idle-ms", in: args).flatMap { Double($0) } ?? 60_000
    await serve(idleSeconds: max(1, idleMs / 1000))
}

do {
    emit(try await runCommand(args))
} catch {
    let reply = errorReply(error)
    emit(reply)
    exit(1)
}
