// computer-use-mcp macOS screen recorder (8.0).
//
// Records a window or a display to an H.264 MP4 through ScreenCaptureKit (macOS 14+) and AVAssetWriter. Compiled on
// first use by the server with `swiftc -O`, like macos-agent-helper.swift. Nothing here activates an app, moves the
// pointer or touches the network.
//
// 8.0: AVAssetWriter on every release, not SCRecordingOutput (macOS 15+): a recording output cannot pause, and a pause
// has to take its span out of the timeline, which needs the frames' timestamps in hand.
//
//   macos-recorder --out <file.mp4> (--window <CGWindowID> | --display <id|main>) [--fps <1-60>] [--cursor]
//                  [--max-seconds <n>] [--exclude-bundle <bundle id>]...
//
//   --window    that window alone (covered or not), without its shadow.
//   --display   the whole display, without the windows of every --exclude-bundle app (credential managers). An
//               excluded app launched while recording is caught too: see the exclusion guard in Recorder.
//   --fps       the most frames a second (default 30). Frames come only when the screen changes, so a still screen
//               costs nothing and the file has a variable frame rate.
//   --cursor    draw the pointer (default hidden).
//   --max-seconds  stop after this long, paused time included (default 3600).
//
// It records until SIGTERM or SIGINT, a `stop` line on stdin, stdin closing, or --max-seconds, then finishes the file
// (playable, mode 0600) and exits 0. stdin lines `pause` and `resume`: while paused no frame is written and the paused
// span leaves the timeline, so the video goes straight from the moment of pause to the moment of resume.
//
// stdout, one JSON object per line:
//   {"event":"started","width":..,"height":..,"fps":..}
//   {"event":"paused"} / {"event":"resumed"}
//   {"event":"stopped","path":..,"seconds":..,"frames":..,"bytes":..,"reason":"signal|stop|stdin_closed|max_seconds|stream_error"}
//   {"event":"error","code":"bad_arguments|screen_recording_denied|window_not_found|display_not_found|writer_failed|
//            capture_failed|sck_timeout","message":..}, then exit 2.

import AVFoundation
import AppKit
import CoreGraphics
import CoreMedia
import Foundation
import ScreenCaptureKit

let recorderVersion = "8.0.0"

struct RecorderError: Error {
    let code: String
    let message: String
}

let outputLock = NSLock()

func emit(_ object: [String: Any]) {
    var data = (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data("{}".utf8)
    data.append(Data("\n".utf8))
    outputLock.lock(); defer { outputLock.unlock() }
    // 8.0: the throwing write, so a server that has gone away (EPIPE) cannot end the recorder before the file is finished.
    try? FileHandle.standardOutput.write(contentsOf: data)
}

func fail(_ code: String, _ message: String) -> Never {
    emit(["event": "error", "code": code, "message": message])
    exit(2)
}

func hostNow() -> CMTime { CMClockGetTime(CMClockGetHostTimeClock()) }

// MARK: - arguments

struct Options {
    var out: URL?
    var window: UInt32?
    var display: CGDirectDisplayID?
    var displayGiven = false
    var fps = 30
    var cursor = false
    var maxSeconds = 3600.0
    var excludeBundles = Set<String>()
}

func parseOptions(_ args: [String]) throws -> Options {
    func usage(_ message: String) -> RecorderError { RecorderError(code: "bad_arguments", message: message) }
    var options = Options()
    var index = 0
    func value(_ name: String) throws -> String {
        index += 1
        guard index < args.count, !args[index].hasPrefix("--") else { throw usage("\(name) expects a value") }
        return args[index]
    }
    while index < args.count {
        let arg = args[index]
        switch arg {
        case "--out":
            options.out = URL(fileURLWithPath: try value(arg))
        case "--window":
            guard let id = UInt32(try value(arg)) else { throw usage("--window expects a CGWindowID") }
            options.window = id
        case "--display":
            let text = try value(arg)
            options.displayGiven = true
            if text != "main" {
                guard let id = CGDirectDisplayID(text) else { throw usage("--display expects a display id or main") }
                options.display = id
            }
        case "--fps":
            guard let fps = Int(try value(arg)), (1...60).contains(fps) else { throw usage("--fps expects a whole number from 1 to 60") }
            options.fps = fps
        case "--cursor":
            options.cursor = true
        case "--max-seconds":
            guard let seconds = Double(try value(arg)), seconds > 0, seconds.isFinite else { throw usage("--max-seconds expects a positive number") }
            options.maxSeconds = seconds
        case "--exclude-bundle":
            options.excludeBundles.insert(try value(arg).lowercased())
        case "--version":
            emit(["version": recorderVersion])
            exit(0)
        default:
            throw usage("unknown argument \(arg)")
        }
        index += 1
    }
    guard let out = options.out else { throw usage("--out <file.mp4> is required") }
    if (options.window == nil) == !options.displayGiven { throw usage("give one of --window <id> or --display <id|main>") }
    var isDirectory: ObjCBool = false
    let parent = out.deletingLastPathComponent().path
    guard FileManager.default.fileExists(atPath: parent, isDirectory: &isDirectory), isDirectory.boolValue else {
        throw usage("the folder \(parent) does not exist")
    }
    // AVAssetWriter cannot write over a file, and this never deletes one it did not make.
    if FileManager.default.fileExists(atPath: out.path) { throw usage("\(out.path) already exists") }
    return options
}

// MARK: - ScreenCaptureKit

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

/// ScreenCaptureKit can stall while another process captures (see macos-agent-helper.swift); a stall becomes an error.
func withSckTimeout<T: Sendable>(_ seconds: Double, _ what: String, _ operation: @escaping @Sendable () async throws -> T) async throws -> T {
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<T, Error>) in
        let once = Once()
        let timer = Task {
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            if !Task.isCancelled && once.claim() {
                continuation.resume(throwing: RecorderError(code: "sck_timeout", message: "ScreenCaptureKit did not \(what) within \(Int(seconds)) s (another capture may be running)"))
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

func shareableContent() async throws -> SCShareableContent {
    do {
        return try await withSckTimeout(10, "list the windows") { try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false) }
    } catch let error as RecorderError {
        throw error
    } catch {
        throw RecorderError(code: "screen_recording_denied",
                            message: "ScreenCaptureKit refused to list windows (Screen Recording permission?): \(error.localizedDescription)")
    }
}

/// The status card is compiled into the helper cache as `macos-status-card-<sha8>`. Its panel is `sharingType = .none`,
/// which ScreenCaptureKit leaves out; it is excluded by name as well, as macos-agent-helper.swift does.
let statusCardPrefix = "macos-status-card"

func isExcludedApp(bundle: String, name: String, excluded: Set<String>) -> Bool {
    name.hasPrefix(statusCardPrefix) || bundle.hasPrefix(statusCardPrefix) || excluded.contains(bundle.lowercased())
}

func excludedApplications(in content: SCShareableContent, excluded: Set<String>) -> [SCRunningApplication] {
    content.applications.filter { isExcludedApp(bundle: $0.bundleIdentifier, name: $0.applicationName, excluded: excluded) }
}

/// H.264 wants even sides, and Apple's encoders stop at 4096 on a side and 4096x2304 in area.
func encodableSize(width: Double, height: Double) -> (Int, Int) {
    var scale = 1.0
    if width > 4096 { scale = min(scale, 4096 / width) }
    if height > 4096 { scale = min(scale, 4096 / height) }
    if width * height * scale * scale > 4096 * 2304 { scale = min(scale, (4096 * 2304 / (width * height)).squareRoot()) }
    func even(_ value: Double) -> Int { max(2, Int((value * scale).rounded(.down)) / 2 * 2) }
    return (even(width), even(height))
}

func discardOutput(_ path: String) {
    try? FileManager.default.removeItem(atPath: path)
}

// MARK: - the recorder

struct PendingFrame {
    let buffer: CVPixelBuffer
    let at: CMTime
    let captured: CMTime
}

final class StopSignal: @unchecked Sendable {
    private let lock = NSLock()
    private var reason: String?
    private var waiter: CheckedContinuation<String, Never>?
    func fire(_ why: String) {
        lock.lock()
        if reason != nil { lock.unlock(); return }
        reason = why
        let pending = waiter
        waiter = nil
        lock.unlock()
        pending?.resume(returning: why)
    }
    func wait() async -> String {
        await withCheckedContinuation { continuation in
            lock.lock()
            if let reason { lock.unlock(); continuation.resume(returning: reason); return }
            waiter = continuation
            lock.unlock()
        }
    }
}

final class Recorder: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    let queue = DispatchQueue(label: "ai.zavora.computer-use.recorder")
    let writer: AVAssetWriter
    let input: AVAssetWriterInput
    let adaptor: AVAssetWriterInputPixelBufferAdaptor
    let frameInterval: CMTime
    let stop: StopSignal
    var stream: SCStream?

    // Everything below is touched only on `queue`.
    var sessionStart: CMTime?
    var lastWritten = CMTime.invalid
    var frames = 0
    /// Paused time so far, taken off every frame's timestamp.
    var offset = CMTime.zero
    var paused = false
    var pausedAt = CMTime.zero
    /// Frames captured before this (during a pause, delivered late) are dropped.
    var resumedAt = CMTime.zero
    /// The newest frame captured while paused: the screen as it is at resume, written at the resume point.
    var heldDuringPause: PendingFrame?
    var stopping = false
    var writerError: String?
    var streamError: String?

    // 8.0: the exclusion guard (display recordings). SCContentFilter(display:excludingApplications:) leaves out every
    // window of an app it was given, new windows included, but only apps running when the filter was made. A credential
    // manager launched mid-recording would show until the filter is rebuilt. So a frame is held until a check of the
    // window list made after it was captured finds no on-screen window of an excluded app outside the filter; when one
    // is found, the held frames are dropped, the filter is rebuilt, and frames resume only once the new filter is in
    // place. Frames are late by at most one check (100 ms). Filtering by included apps instead would need no guard,
    // but that filter loses the menu bar's text (measured on macOS 26.2), so the recording would not look like the screen.
    let guarded: Bool
    let display: SCDisplay?
    let excludeBundles: Set<String>
    var filteredPids = Set<pid_t>()
    var pending: [PendingFrame] = []
    var blocked = false
    var refreshing = false
    var acceptAfter = CMTime.zero
    var bundleCache: [pid_t: String] = [:]
    var pollTimer: DispatchSourceTimer?

    init(out: URL, width: Int, height: Int, fps: Int, guardedDisplay: SCDisplay?, excludeBundles: Set<String>, stop: StopSignal) throws {
        do {
            writer = try AVAssetWriter(outputURL: out, fileType: .mp4)
        } catch {
            throw RecorderError(code: "writer_failed", message: "AVAssetWriter could not open \(out.path): \(error.localizedDescription)")
        }
        // Screen content: sharp text on flat colour. About 0.1 bit a pixel a frame, within 1 to 50 Mbit/s; a still
        // screen sends no frames, so a mostly still recording stays small.
        let bitrate = min(50_000_000, max(1_000_000, Int(Double(width * height * fps) * 0.1)))
        let settings: [String: Any] = [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: width,
            AVVideoHeightKey: height,
            AVVideoColorPropertiesKey: [
                AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
                AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
                AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2,
            ],
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: bitrate,
                AVVideoExpectedSourceFrameRateKey: fps,
                AVVideoMaxKeyFrameIntervalKey: fps * 2,
                AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
                AVVideoAllowFrameReorderingKey: false,
            ],
        ]
        guard writer.canApply(outputSettings: settings, forMediaType: .video) else {
            throw RecorderError(code: "writer_failed", message: "H.264 cannot encode \(width)x\(height)")
        }
        input = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
        input.expectsMediaDataInRealTime = true
        guard writer.canAdd(input) else { throw RecorderError(code: "writer_failed", message: "AVAssetWriter refused the video track") }
        writer.add(input)
        // 8.0: shouldOptimizeForNetworkUse stays off: on macOS 26.2 it left its unoptimised copy beside the finished
        // file (`<name>.sb-<hex>-<random>`, as large as the recording), and a browser plays the file without it.
        adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: nil)
        frameInterval = CMTime(value: 1, timescale: CMTimeScale(fps))
        guarded = guardedDisplay != nil
        display = guardedDisplay
        self.excludeBundles = excludeBundles
        self.stop = stop
        super.init()
        guard writer.startWriting() else {
            throw RecorderError(code: "writer_failed", message: "AVAssetWriter could not start: \(writer.error?.localizedDescription ?? "unknown error")")
        }
        chmod(out.path, 0o600)
    }

    // MARK: frames

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sampleBuffer.isValid,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let statusRaw = attachments.first?[.status] as? Int,
              SCFrameStatus(rawValue: statusRaw) == .complete,
              let buffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        // Called on `queue` (the sample handler queue).
        let captured = sampleBuffer.presentationTimeStamp
        if stopping { return }
        if paused {
            heldDuringPause = PendingFrame(buffer: buffer, at: .zero, captured: captured)
            return
        }
        if captured < resumedAt { return }
        accept(PendingFrame(buffer: buffer, at: captured - offset, captured: captured))
    }

    func accept(_ frame: PendingFrame) {
        if guarded {
            if blocked || frame.captured <= acceptAfter { return }
            pending.append(frame)
        } else {
            write(frame)
        }
    }

    func write(_ frame: PendingFrame) {
        guard writer.status == .writing else {
            if writer.status == .failed { failWriter() }
            return
        }
        if sessionStart == nil {
            writer.startSession(atSourceTime: frame.at)
            sessionStart = frame.at
        }
        if lastWritten.isValid && frame.at <= lastWritten { return }
        // Real time: a frame the encoder cannot take now is dropped, never waited for.
        guard input.isReadyForMoreMediaData else { return }
        if adaptor.append(frame.buffer, withPresentationTime: frame.at) {
            frames += 1
            lastWritten = frame.at
        } else {
            failWriter()
        }
    }

    func failWriter() {
        if writerError == nil { writerError = writer.error?.localizedDescription ?? "AVAssetWriter stopped accepting frames" }
        stop.fire("writer_failed")
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        queue.async {
            if self.streamError == nil { self.streamError = error.localizedDescription }
            self.stop.fire("stream_error")
        }
    }

    // MARK: pause and resume (from the stdin thread)

    /// A repeated pause (or resume) is acknowledged again and changes nothing; neither is acknowledged once stopping.
    func pause() {
        let acknowledged: Bool = queue.sync {
            if stopping { return false }
            if paused { return true }
            paused = true
            pausedAt = hostNow()
            heldDuringPause = nil
            return true
        }
        if acknowledged { emit(["event": "paused"]) }
    }

    func resume() {
        let acknowledged: Bool = queue.sync {
            if stopping { return false }
            if !paused { return true }
            let now = hostNow()
            offset = offset + (now - pausedAt)
            resumedAt = now
            paused = false
            if let held = heldDuringPause {
                heldDuringPause = nil
                accept(PendingFrame(buffer: held.buffer, at: now - offset, captured: held.captured))
            }
            return true
        }
        if acknowledged { emit(["event": "resumed"]) }
    }

    // MARK: the exclusion guard

    func startGuard() {
        guard guarded else { return }
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + .milliseconds(100), repeating: .milliseconds(100), leeway: .milliseconds(10))
        timer.setEventHandler { [weak self] in self?.poll() }
        timer.resume()
        pollTimer = timer
    }

    func poll() {
        if blocked {
            if !refreshing { refreshFilter() }
            return
        }
        let checkedAt = hostNow()
        if exclusionLeak() {
            pending.removeAll()
            blocked = true
            refreshFilter()
            return
        }
        flush(upTo: checkedAt)
    }

    func flush(upTo checkedAt: CMTime) {
        var index = 0
        while index < pending.count, pending[index].captured <= checkedAt {
            write(pending[index])
            index += 1
        }
        pending.removeFirst(index)
    }

    /// An on-screen window of an excluded app that the current filter does not leave out. Windows the system already
    /// keeps out of every capture (sharing state none) do not count.
    func exclusionLeak() -> Bool {
        guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] else { return true }
        for window in windows {
            if let sharing = window[kCGWindowSharingState as String] as? Int, sharing == CGWindowSharingType.none.rawValue { continue }
            guard let pid = window[kCGWindowOwnerPID as String] as? pid_t, !filteredPids.contains(pid) else { continue }
            let name = window[kCGWindowOwnerName as String] as? String ?? ""
            if isExcludedApp(bundle: bundleIdentifier(pid), name: name, excluded: excludeBundles) { return true }
        }
        return false
    }

    func bundleIdentifier(_ pid: pid_t) -> String {
        if let known = bundleCache[pid] { return known }
        guard let bundle = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier else { return "" }
        bundleCache[pid] = bundle
        return bundle
    }

    func refreshFilter() {
        guard let display, let stream else { return }
        refreshing = true
        let excluded = excludeBundles
        Task {
            do {
                let content = try await shareableContent()
                let apps = excludedApplications(in: content, excluded: excluded)
                try await stream.updateContentFilter(SCContentFilter(display: display, excludingApplications: apps, exceptingWindows: []))
                let pids = Set(apps.map { $0.processID })
                queue.async {
                    self.filteredPids = pids
                    self.bundleCache.removeAll()
                    self.acceptAfter = hostNow()
                    self.blocked = false
                    self.refreshing = false
                }
            } catch {
                // Still blocked: the next check tries again, and nothing is written meanwhile.
                queue.async { self.refreshing = false }
            }
        }
    }

    // MARK: finishing

    func finish(reason: String, path: String) async {
        // 8.0: a stop that comes before the first frame (a start and stop a moment apart) waits up to 1 s for it,
        // so a short recording is a one-frame file rather than an error.
        for _ in 0..<20 {
            let waiting: Bool = queue.sync { frames == 0 && pending.isEmpty && !paused && streamError == nil && writerError == nil }
            if !waiting { break }
            try? await Task.sleep(nanoseconds: 50_000_000)
        }
        if guarded {
            // Let the guard pass on a frame that is waiting for its check.
            for _ in 0..<4 where queue.sync(execute: { frames == 0 && !pending.isEmpty }) {
                try? await Task.sleep(nanoseconds: 50_000_000)
            }
        }
        // Stopped while paused: the recording ends where the pause began.
        let endedAtHost: CMTime = queue.sync {
            stopping = true
            return paused ? pausedAt : hostNow()
        }
        pollTimer?.cancel()
        if let stream { try? await stream.stopCapture() }
        let summary: (frames: Int, start: CMTime?, last: CMTime, end: CMTime, error: String?, streamError: String?) = queue.sync {
            if guarded && !blocked && !exclusionLeak() {
                flush(upTo: endedAtHost)
            }
            pending.removeAll()
            heldDuringPause = nil
            return (frames, sessionStart, lastWritten, endedAtHost - offset, writerError, streamError)
        }
        if let error = summary.error ?? (writer.status == .failed ? writer.error?.localizedDescription ?? "unknown error" : nil) {
            writer.cancelWriting()
            discardOutput(path)
            fail("writer_failed", "AVAssetWriter failed: \(error)")
        }
        guard summary.frames > 0, let start = summary.start else {
            writer.cancelWriting()
            discardOutput(path)
            let why = summary.streamError.map { "the capture stopped: \($0)" }
                ?? "no frame was captured (stopped before the first frame, or the window is minimised or off screen)"
            fail("capture_failed", why)
        }
        // The last frame lasts until the stop (or the pause it was stopped in): a still screen is still recorded.
        let end = max(summary.end, summary.last + frameInterval)
        writer.endSession(atSourceTime: end)
        input.markAsFinished()
        await writer.finishWriting()
        guard writer.status == .completed else {
            discardOutput(path)
            fail("writer_failed", "AVAssetWriter could not finish the file: \(writer.error?.localizedDescription ?? "unknown error")")
        }
        chmod(path, 0o600)
        let bytes = ((try? FileManager.default.attributesOfItem(atPath: path))?[.size] as? NSNumber)?.intValue ?? 0
        // A decimal, so the JSON says 3.067 and not 3.0670000000000002.
        let seconds = NSDecimalNumber(string: String(format: "%.3f", (end - start).seconds))
        var event: [String: Any] = ["event": "stopped", "path": path, "seconds": seconds, "frames": summary.frames, "bytes": bytes, "reason": reason]
        if let streamError = summary.streamError { event["message"] = streamError }
        emit(event)
    }
}

// MARK: - main

// Owner-only: the recording is created 0600 (and set so again once finished).
umask(0o077)
// Opens the WindowServer connection ScreenCaptureKit expects in a command-line tool.
_ = CGMainDisplayID()

let options: Options
do {
    options = try parseOptions(Array(CommandLine.arguments.dropFirst()))
} catch let error as RecorderError {
    fail(error.code, error.message)
}
let outPath = options.out!.path

let stopSignal = StopSignal()
signal(SIGTERM, SIG_IGN)
signal(SIGINT, SIG_IGN)
signal(SIGPIPE, SIG_IGN)
let signalQueue = DispatchQueue(label: "ai.zavora.computer-use.recorder.signals")
let signalSources = [SIGTERM, SIGINT].map { number -> DispatchSourceSignal in
    let source = DispatchSource.makeSignalSource(signal: number, queue: signalQueue)
    source.setEventHandler { stopSignal.fire("signal") }
    source.resume()
    return source
}

let recorder: Recorder
let streamConfig = SCStreamConfiguration()
let contentFilter: SCContentFilter
var outputWidth = 0
var outputHeight = 0
do {
    let content = try await shareableContent()
    if let id = options.window {
        guard let window = content.windows.first(where: { $0.windowID == id }) else {
            throw RecorderError(code: "window_not_found", message: "No window with id \(id)")
        }
        if let app = window.owningApplication,
           isExcludedApp(bundle: app.bundleIdentifier, name: app.applicationName, excluded: options.excludeBundles),
           !app.applicationName.hasPrefix(statusCardPrefix) {
            throw RecorderError(code: "bad_arguments", message: "Window \(id) belongs to \(app.bundleIdentifier), which is excluded")
        }
        contentFilter = SCContentFilter(desktopIndependentWindow: window)
        let scale = Double(contentFilter.pointPixelScale)
        (outputWidth, outputHeight) = encodableSize(width: Double(contentFilter.contentRect.width) * scale,
                                                    height: Double(contentFilter.contentRect.height) * scale)
        streamConfig.ignoreShadowsSingleWindow = true
        recorder = try Recorder(out: options.out!, width: outputWidth, height: outputHeight, fps: options.fps,
                                guardedDisplay: nil, excludeBundles: options.excludeBundles, stop: stopSignal)
    } else {
        let wanted = options.display ?? CGMainDisplayID()
        guard let display = content.displays.first(where: { $0.displayID == wanted }) else {
            throw RecorderError(code: "display_not_found", message: "No display with id \(wanted)")
        }
        let apps = excludedApplications(in: content, excluded: options.excludeBundles)
        contentFilter = SCContentFilter(display: display, excludingApplications: apps, exceptingWindows: [])
        let scale = Double(contentFilter.pointPixelScale)
        (outputWidth, outputHeight) = encodableSize(width: Double(display.width) * scale, height: Double(display.height) * scale)
        recorder = try Recorder(out: options.out!, width: outputWidth, height: outputHeight, fps: options.fps,
                                guardedDisplay: display, excludeBundles: options.excludeBundles, stop: stopSignal)
        recorder.filteredPids = Set(apps.map { $0.processID })
    }
} catch let error as RecorderError {
    discardOutput(outPath)
    fail(error.code, error.message)
} catch {
    discardOutput(outPath)
    fail("capture_failed", error.localizedDescription)
}

streamConfig.width = outputWidth
streamConfig.height = outputHeight
streamConfig.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(options.fps))
streamConfig.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
streamConfig.colorMatrix = CGDisplayStream.yCbCrMatrix_ITU_R_709_2
streamConfig.showsCursor = options.cursor
// A window that is resized while recording is scaled into the frame it started with, aspect kept.
streamConfig.scalesToFit = true
streamConfig.captureResolution = .best
// The guard holds up to a check's worth of frames (100 ms, 6 at 60 fps) and one while paused; the pool has room.
streamConfig.queueDepth = 8

let stream = SCStream(filter: contentFilter, configuration: streamConfig, delegate: recorder)
recorder.stream = stream
do {
    try stream.addStreamOutput(recorder, type: .screen, sampleHandlerQueue: recorder.queue)
    try await withSckTimeout(10, "start recording") { try await stream.startCapture() }
} catch let error as RecorderError {
    recorder.writer.cancelWriting()
    discardOutput(outPath)
    fail(error.code, error.message)
} catch {
    recorder.writer.cancelWriting()
    discardOutput(outPath)
    let declined = (error as NSError).domain == SCStreamErrorDomain && (error as NSError).code == SCStreamError.Code.userDeclined.rawValue
    fail(declined ? "screen_recording_denied" : "capture_failed", "ScreenCaptureKit could not start recording: \(error.localizedDescription)")
}
recorder.startGuard()
emit(["event": "started", "width": outputWidth, "height": outputHeight, "fps": options.fps])

DispatchQueue.global().asyncAfter(deadline: .now() + options.maxSeconds) { stopSignal.fire("max_seconds") }

Thread.detachNewThread {
    while let line = readLine(strippingNewline: true) {
        switch line.trimmingCharacters(in: .whitespaces).lowercased() {
        case "pause": recorder.pause()
        case "resume": recorder.resume()
        case "stop": stopSignal.fire("stop")
        case "": continue
        default: FileHandle.standardError.write(Data("macos-recorder: ignored stdin line \(line)\n".utf8))
        }
    }
    stopSignal.fire("stdin_closed")
}

let reason = await stopSignal.wait()
await recorder.finish(reason: reason, path: outPath)
_ = signalSources
exit(0)
