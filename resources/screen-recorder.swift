// ScreenCaptureKit screen recorder. stdout is a line-delimited JSON protocol.
//   --check                 {"available": bool}
//   --list                  {"displays": [...], "windows": [...]}
//   <file.mov> [--display <id> | --window <id>] [--system-audio] [--microphone]
//              [--fps <n>] [--max-long-side <px, 0 = native>]
//              [--bitrate <bps> | --bits-per-pixel <x> --min-bitrate <bps> --max-bitrate <bps>]
//              [--clean-output <file.mov> --exclude-window <id>]
//   --self-test <file.mov> <seconds> [--crash] [--fps <n>] [--width <px> --height <px>] [--bitrate <bps>]
//                            synthetic screen + audio, no capture
// While recording, "stop" on stdin (or SIGTERM/SIGINT, or stdin closing) finalizes the file.
//
// Built for multi-hour sessions: frames stream straight into a fragmented
// QuickTime movie (a fragment every few seconds), so memory stays flat and a
// crash or power loss leaves a playable file up to the last fragment. Video is
// HEVC at a capped bitrate and frame rate; system audio and microphone are
// separate AAC tracks that the app mixes down when the recording ends.
//
// With --clean-output, a second stream of the same display records into a
// second, video-only movie with one window (the camera bubble) left out, so the
// screen and the face can be reframed separately later. A failure of that copy
// is reported as a warning and never stops the main recording.
import Foundation
import ScreenCaptureKit
import AVFoundation
import CoreMedia
import CoreText
import VideoToolbox

let FRAGMENT_SECONDS: Int64 = 5
// HEVC's level limit for either side.
let HEVC_MAX_SIDE: CGFloat = 8192

let args = Array(CommandLine.arguments.dropFirst())
func argValue(_ flag: String) -> String? {
    guard let index = args.firstIndex(of: flag), index + 1 < args.count else { return nil }
    return args[index + 1]
}

// Defaults are the "Long session" preset (15 fps, long side ≤1920 px, 1.2 Mbps).
// The app passes every value explicitly; see src/helpers/screenQuality.js.
struct VideoSettings {
    var fps: Int32 = 15
    var maxLongSide: CGFloat = 1920
    var fixedBitrate: Int? = 1_200_000
    var bitsPerPixel: Double = 0.05
    var minBitrate = 6_000_000
    var maxBitrate = 40_000_000
    static func fromArgs() -> VideoSettings {
        var settings = VideoSettings()
        if let fps = argValue("--fps").flatMap(Int32.init), (1...120).contains(fps) { settings.fps = fps }
        if let side = argValue("--max-long-side").flatMap(Double.init), side >= 0 { settings.maxLongSide = CGFloat(side) }
        if let bpp = argValue("--bits-per-pixel").flatMap(Double.init), bpp > 0 {
            settings.fixedBitrate = nil; settings.bitsPerPixel = bpp
        }
        if let low = argValue("--min-bitrate").flatMap(Int.init), low > 0 { settings.minBitrate = low }
        if let high = argValue("--max-bitrate").flatMap(Int.init), high > 0 { settings.maxBitrate = high }
        if let fixed = argValue("--bitrate").flatMap(Int.init), fixed > 0 { settings.fixedBitrate = fixed }
        return settings
    }
    // Native pixels, shrunk so the long side fits the cap (0 means native, up to HEVC's limit).
    func outputSize(width: CGFloat, height: CGFloat) -> (Int, Int) {
        let cap = maxLongSide > 0 ? min(maxLongSide, HEVC_MAX_SIDE) : HEVC_MAX_SIDE
        var w = width, h = height
        let shrink = max(w, h) / cap
        if shrink > 1 { w /= shrink; h /= shrink }
        return (max(2, Int(w) & ~1), max(2, Int(h) & ~1))
    }
    func bitrate(width: Int, height: Int) -> Int {
        if let fixedBitrate { return fixedBitrate }
        let bits = Double(width * height) * Double(fps) * bitsPerPixel
        return Int(min(Double(maxBitrate), max(Double(minBitrate), bits)))
    }
    // Long sessions favour size; demo recordings get a keyframe every 2 s so editors can cut anywhere.
    var keyFrameSeconds: Int { fixedBitrate != nil && fps <= 15 ? 10 : 2 }
}

func emit(_ event: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: event), let line = String(data: data, encoding: .utf8) {
        print(line); fflush(stdout)
    }
}

// TCC refusals surface as SCStreamError.userDeclined; the app shows settings guidance for these.
func describe(_ error: Error) -> [String: Any] {
    let ns = error as NSError
    let declined = ns.domain == SCStreamErrorDomain && ns.code == SCStreamError.Code.userDeclined.rawValue
    return ["event": "error", "code": declined ? "permission" : "capture", "message": error.localizedDescription]
}

@available(macOS 15.0, *)
func listSources() async throws {
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    let displays = content.displays.enumerated().map { index, display -> [String: Any] in
        // width/height are points; pixel sizes let the app estimate Retina recordings.
        let mode = CGDisplayCopyDisplayMode(display.displayID)
        return [
            "id": Int(display.displayID), "index": index + 1, "width": display.width, "height": display.height,
            "pixelWidth": mode?.pixelWidth ?? display.width, "pixelHeight": mode?.pixelHeight ?? display.height,
        ]
    }
    let own = ProcessInfo.processInfo.processIdentifier
    let windows = content.windows.compactMap { window -> [String: Any]? in
        // Normal app windows only: menu bar, dock and overlays sit above layer 0.
        guard window.windowLayer == 0, window.frame.width >= 80, window.frame.height >= 60,
              let app = window.owningApplication, app.processID != own else { return nil }
        return ["id": Int(window.windowID), "title": window.title ?? "", "app": app.applicationName]
    }
    emit(["displays": displays, "windows": windows])
}

// Compressed, fragmented movie output. Not thread-safe: callers serialize access.
final class MovieWriter {
    let writer: AVAssetWriter
    let video: AVAssetWriterInput
    var system: AVAssetWriterInput?
    var mic: AVAssetWriterInput?
    var sessionStart: CMTime?
    var lastVideo: CMTime = .zero
    var frames = 0
    var dropped = 0
    init(url: URL, width: Int, height: Int, settings: VideoSettings, systemAudio: Bool, microphone: Bool) throws {
        writer = try AVAssetWriter(outputURL: url, fileType: .mov)
        writer.movieFragmentInterval = CMTime(value: FRAGMENT_SECONDS, timescale: 1)
        video = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.hevc,
            AVVideoWidthKey: width, AVVideoHeightKey: height,
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: settings.bitrate(width: width, height: height),
                AVVideoExpectedSourceFrameRateKey: settings.fps,
                AVVideoMaxKeyFrameIntervalDurationKey: settings.keyFrameSeconds,
                AVVideoAllowFrameReorderingKey: false,
            ],
        ])
        video.expectsMediaDataInRealTime = true
        writer.add(video)
        if systemAudio { system = MovieWriter.audioInput(channels: 2, bitrate: 96_000); writer.add(system!) }
        if microphone { mic = MovieWriter.audioInput(channels: 1, bitrate: 64_000); writer.add(mic!) }
        guard writer.startWriting() else { throw writer.error ?? NSError(domain: "ScreenRecorder", code: 3) }
    }
    static func audioInput(channels: Int, bitrate: Int) -> AVAssetWriterInput {
        let input = AVAssetWriterInput(mediaType: .audio, outputSettings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48000,
            AVNumberOfChannelsKey: channels, AVEncoderBitRateKey: bitrate,
        ])
        input.expectsMediaDataInRealTime = true
        return input
    }
    var writing: Bool { writer.status == .writing }
    // Returns false only on a writer failure; a busy encoder drops the frame instead.
    func appendVideo(_ sample: CMSampleBuffer) -> Bool {
        let time = CMSampleBufferGetPresentationTimeStamp(sample)
        if sessionStart == nil { writer.startSession(atSourceTime: time); sessionStart = time }
        guard video.isReadyForMoreMediaData else { dropped += 1; return true }
        guard video.append(sample) else { return false }
        frames += 1; lastVideo = time
        return true
    }
    func appendAudio(_ sample: CMSampleBuffer, microphone: Bool) -> Bool {
        // Audio before the first frame would precede the session; drop it.
        guard let start = sessionStart, CMTimeCompare(CMSampleBufferGetPresentationTimeStamp(sample), start) >= 0,
              let input = microphone ? mic : system, input.isReadyForMoreMediaData else { return true }
        return input.append(sample)
    }
    func finish(_ done: @escaping (Double) -> Void) {
        guard writing, let start = sessionStart else { writer.cancelWriting(); done(0); return }
        video.markAsFinished(); system?.markAsFinished(); mic?.markAsFinished()
        let seconds = CMTimeGetSeconds(CMTimeSubtract(lastVideo, start))
        writer.finishWriting { done(max(0, seconds)) }
    }
}

@available(macOS 15.0, *)
final class Recorder: NSObject, SCStreamDelegate, SCStreamOutput, @unchecked Sendable {
    // All writer access is confined to queue; the stop gate is protected across Tasks.
    let stopLock = NSLock()
    let queue = DispatchQueue(label: "ScottySpeaks.screen.writer")
    let output: URL
    let displayID: CGDirectDisplayID?
    let windowID: CGWindowID?
    let systemAudio: Bool
    let microphone: Bool
    let settings: VideoSettings
    let cleanOutput: URL?
    let excludeWindowID: CGWindowID?
    var stream: SCStream?
    var movie: MovieWriter?
    var cleanStream: SCStream?
    var cleanMovie: MovieWriter?
    var cleanFailed = false
    var stopping = false
    var failed = false
    init(output: URL, displayID: CGDirectDisplayID?, windowID: CGWindowID?, systemAudio: Bool, microphone: Bool,
         settings: VideoSettings, cleanOutput: URL?, excludeWindowID: CGWindowID?) {
        self.output = output; self.displayID = displayID; self.windowID = windowID
        self.systemAudio = systemAudio; self.microphone = microphone; self.settings = settings
        self.cleanOutput = cleanOutput; self.excludeWindowID = excludeWindowID
    }
    func start() async throws {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        let filter: SCContentFilter
        var cleanFilter: SCContentFilter?
        if let windowID {
            // SCContentFilter(desktopIndependentWindow:) aborts inside SkyLight when the
            // window's frame meets no display (minimized, on another Space, closed or
            // replaced since it was listed; Teams does this when sharing starts). That
            // abort can't be caught, so the window must be checked first. On failure the
            // app falls back to recording the display the window was on.
            let window = content.windows.first(where: { $0.windowID == windowID })
            let frame = window?.frame ?? .zero
            func overlap(_ display: SCDisplay) -> CGFloat {
                let shared = display.frame.intersection(frame)
                return shared.isNull ? 0 : shared.width * shared.height
            }
            let onDisplay = content.displays.max(by: { overlap($0) < overlap($1) })
            let visible = window?.isOnScreen == true && frame.width >= 1 && frame.height >= 1 &&
                (onDisplay.map(overlap) ?? 0) > 0
            guard let window, visible else {
                var event: [String: Any] = ["event": "error", "code": "window-unavailable", "message": "That window isn't on screen"]
                if let onDisplay, overlap(onDisplay) > 0 { event["displayID"] = Int(onDisplay.displayID) }
                emit(event)
                exit(3)
            }
            filter = SCContentFilter(desktopIndependentWindow: window)
        } else {
            guard let display = content.displays.first(where: { displayID == nil || $0.displayID == displayID }) else {
                throw NSError(domain: "ScreenRecorder", code: 2, userInfo: [NSLocalizedDescriptionKey: "That display is no longer available"])
            }
            filter = SCContentFilter(display: display, excludingApplications: [], exceptingWindows: [])
            if cleanOutput != nil {
                if let excludeWindowID, let bubble = content.windows.first(where: { $0.windowID == excludeWindowID }) {
                    cleanFilter = SCContentFilter(display: display, excludingWindows: [bubble])
                } else {
                    emit(["event": "warning", "code": "clean-unavailable", "message": "The camera bubble window wasn't found"])
                }
            }
        }
        // Capture at native pixels, then cap the long side per the chosen preset.
        let scale = CGFloat(filter.pointPixelScale)
        let (pixelWidth, pixelHeight) = settings.outputSize(width: filter.contentRect.width * scale, height: filter.contentRect.height * scale)

        func configuration(audio: Bool) -> SCStreamConfiguration {
            let config = SCStreamConfiguration()
            config.width = pixelWidth; config.height = pixelHeight
            config.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
            config.minimumFrameInterval = CMTime(value: 1, timescale: settings.fps)
            config.queueDepth = settings.fps > 30 ? 8 : 6
            config.showsCursor = true
            config.capturesAudio = audio && systemAudio; config.excludesCurrentProcessAudio = true
            config.sampleRate = 48000; config.channelCount = 2
            config.captureMicrophone = audio && microphone
            return config
        }

        movie = try MovieWriter(url: output, width: pixelWidth, height: pixelHeight, settings: settings, systemAudio: systemAudio, microphone: microphone)
        let capture = SCStream(filter: filter, configuration: configuration(audio: true), delegate: self)
        try capture.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
        if systemAudio { try capture.addStreamOutput(self, type: .audio, sampleHandlerQueue: queue) }
        if microphone { try capture.addStreamOutput(self, type: .microphone, sampleHandlerQueue: queue) }
        stream = capture
        try await capture.startCapture()

        if let cleanFilter, let cleanOutput {
            do {
                cleanMovie = try MovieWriter(url: cleanOutput, width: pixelWidth, height: pixelHeight, settings: settings, systemAudio: false, microphone: false)
                let clean = SCStream(filter: cleanFilter, configuration: configuration(audio: false), delegate: self)
                try clean.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
                cleanStream = clean
                try await clean.startCapture()
            } catch {
                dropClean("The copy without the camera couldn't start: \(error.localizedDescription)")
            }
        }
        emit([
            "event": "started", "width": pixelWidth, "height": pixelHeight, "fps": Int(settings.fps),
            "bitrate": settings.bitrate(width: pixelWidth, height: pixelHeight), "clean": cleanStream != nil && !cleanFailed,
        ])
    }
    // Abandons only the clean copy; the main recording carries on.
    func dropClean(_ message: String) {
        guard !cleanFailed else { return }
        cleanFailed = true
        emit(["event": "warning", "code": "clean-failed", "message": message])
        let clean = cleanStream
        cleanStream = nil
        Task { try? await clean?.stopCapture() }
        queue.async { self.cleanMovie?.writer.cancelWriting(); self.cleanMovie = nil }
    }
    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard !failed, !stopping, CMSampleBufferDataIsReady(sample) else { return }
        // Identify the main stream positively: a dropped clean stream may still deliver a few frames.
        let isClean = stream !== self.stream
        guard let target = isClean ? cleanMovie : movie, target.writing else { return }
        switch type {
        case .screen:
            // Static screens deliver idle frames with no image; skipping them keeps files small.
            guard let info = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
                  let raw = info.first?[.status] as? Int, SCFrameStatus(rawValue: raw) == .complete else { return }
            if !target.appendVideo(sample) {
                if isClean { dropClean("Could not save the copy without the camera: \(target.writer.error?.localizedDescription ?? "writer failed")") }
                else { fail(target.writer.error) }
            }
        case .audio, .microphone:
            if !isClean, !target.appendAudio(sample, microphone: type == .microphone) { fail(target.writer.error) }
        @unknown default: return
        }
    }
    func fail(_ error: Error?) {
        guard !failed else { return }
        failed = true
        emit(["event": "error", "code": "capture", "message": "Could not save the recording: \(error?.localizedDescription ?? "writer failed")"])
        Task { await stop() }
    }
    func stream(_ stream: SCStream, didStopWithError error: Error) {
        if stream !== self.stream { dropClean("The copy without the camera stopped: \(error.localizedDescription)"); return }
        emit(describe(error)); Task { await stop() }
    }
    func stop() async {
        guard stopLock.withLock({ if stopping { return false }; stopping = true; return true }) else { return }
        try? await stream?.stopCapture()
        try? await cleanStream?.stopCapture()
        func finish(_ target: MovieWriter?) async -> Double {
            await withCheckedContinuation { continuation in
                queue.async {
                    guard let target else { continuation.resume(returning: 0); return }
                    target.finish { continuation.resume(returning: $0) }
                }
            }
        }
        let duration = await finish(movie)
        let cleanDuration = await finish(cleanMovie)
        if movie?.writer.status == .failed { failed = true }
        let cleanOK = cleanMovie != nil && cleanMovie?.writer.status == .completed && cleanMovie?.sessionStart != nil
        emit([
            "event": "stopped", "duration": duration, "frames": movie?.frames ?? 0,
            "dropped": movie?.dropped ?? 0, "hasVideo": movie?.sessionStart != nil,
            "clean": cleanOK, "cleanDuration": cleanDuration, "cleanFrames": cleanMovie?.frames ?? 0,
        ])
        exit(failed ? 1 : 0)
    }
}

// Deterministic encoder check without ScreenCaptureKit (which needs the TCC grant):
// a scrolling document, a moving window and a busy "camera tile", plus tone audio,
// written through MovieWriter as fast as the encoder allows.
func selfTest(path: String, seconds: Int, crash: Bool) throws -> Never {
    let settings = VideoSettings.fromArgs()
    let fps = settings.fps
    let requestedWidth = argValue("--width").flatMap(Int.init) ?? 1920
    let requestedHeight = argValue("--height").flatMap(Int.init) ?? 1080
    let (width, height) = settings.outputSize(width: CGFloat(requestedWidth), height: CGFloat(requestedHeight))
    let movie = try MovieWriter(url: URL(fileURLWithPath: path), width: width, height: height, settings: settings, systemAudio: true, microphone: true)
    let space = CGColorSpaceCreateDeviceRGB()
    // A tall page of text rendered once; each frame shows a scrolled slice of it.
    let pageHeight = max(6000, height * 3)
    let page = CGContext(data: nil, width: width, height: pageHeight, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue)!
    page.setFillColor(CGColor(gray: 1, alpha: 1)); page.fill(CGRect(x: 0, y: 0, width: width, height: pageHeight))
    let font = CTFontCreateWithName("Helvetica" as CFString, 22, nil)
    let words = "the quarterly plan covers hiring budget roadmap customers pricing support release notes meeting follow up action items owner due date risk mitigation".split(separator: " ")
    var line = 0
    for y in stride(from: pageHeight - 40, to: 20, by: -32) {
        let text = (0..<14).map { words[($0 * 7 + line * 3) % words.count] }.joined(separator: " ")
        let attributed = CFAttributedStringCreate(nil, text as CFString, [kCTFontAttributeName: font] as CFDictionary)!
        page.textPosition = CGPoint(x: 80, y: CGFloat(y)); CTLineDraw(CTLineCreateWithAttributedString(attributed), page)
        line += 1
    }
    let pageImage = page.makeImage()!
    var formatDescription: CMVideoFormatDescription?
    var pool: CVPixelBufferPool?
    CVPixelBufferPoolCreate(nil, nil, [
        kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey: width,
        kCVPixelBufferHeightKey: height, kCVPixelBufferIOSurfacePropertiesKey: [:],
    ] as CFDictionary, &pool)
    // Tone audio in 1024-frame buffers, matching ScreenCaptureKit's float32 layout.
    func audioSample(channels: Int, index: Int, frequency: Double) -> CMSampleBuffer {
        let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 48000, channels: AVAudioChannelCount(channels), interleaved: false)!
        let pcm = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1024)!
        pcm.frameLength = 1024
        for channel in 0..<channels { for frame in 0..<1024 {
            pcm.floatChannelData![channel][frame] = Float(sin(Double(index * 1024 + frame) * 2 * .pi * frequency / 48000) * 0.1)
        } }
        var description: CMAudioFormatDescription?
        CMAudioFormatDescriptionCreate(allocator: nil, asbd: format.streamDescription, layoutSize: 0, layout: nil, magicCookieSize: 0, magicCookie: nil, extensions: nil, formatDescriptionOut: &description)
        var timing = CMSampleTimingInfo(duration: CMTime(value: 1, timescale: 48000), presentationTimeStamp: CMTime(value: Int64(index * 1024), timescale: 48000), decodeTimeStamp: .invalid)
        var sample: CMSampleBuffer?
        CMSampleBufferCreate(allocator: nil, dataBuffer: nil, dataReady: false, makeDataReadyCallback: nil, refcon: nil, formatDescription: description, sampleCount: 1024, sampleTimingEntryCount: 1, sampleTimingArray: &timing, sampleSizeEntryCount: 0, sampleSizeArray: nil, sampleBufferOut: &sample)
        CMSampleBufferSetDataBufferFromAudioBufferList(sample!, blockBufferAllocator: nil, blockBufferMemoryAllocator: nil, flags: 0, bufferList: pcm.audioBufferList)
        return sample!
    }
    let total = seconds * Int(fps)
    var audioIndex = 0
    for frame in 0..<total {
        var buffer: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, pool!, &buffer)
        CVPixelBufferLockBaseAddress(buffer!, [])
        let context = CGContext(data: CVPixelBufferGetBaseAddress(buffer!), width: width, height: height, bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buffer!), space: space, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
        let t = Double(frame) / Double(fps)
        // Scroll about 45 px a second, pause half of every 20 seconds like someone reading.
        let scroll = Int(t) % 20 < 10 ? Int(t * 45) : (Int(t) / 20) * 900
        context.draw(pageImage, in: CGRect(x: 0, y: -CGFloat(pageHeight - height - (scroll % (pageHeight - height))), width: CGFloat(width), height: CGFloat(pageHeight)))
        context.setFillColor(CGColor(red: 0.2, green: 0.4, blue: 0.8, alpha: 1))
        context.fill(CGRect(x: 200 + 300 * sin(t / 7), y: 300 + 100 * cos(t / 5), width: 500, height: 300))
        // A 480×270 "camera tile" with continuous motion, the costliest part of a call.
        let tileX = Double(width) - 520, tileY = 40.0
        for row in stride(from: 0, to: 270, by: 6) {
            let shade = 0.5 + 0.5 * sin(t * 2 + Double(row) / 20)
            context.setFillColor(CGColor(red: shade, green: 0.6 * shade, blue: 0.4, alpha: 1))
            context.fill(CGRect(x: tileX + 6 * sin(t * 3), y: tileY + Double(row), width: 480, height: 6))
        }
        CVPixelBufferUnlockBaseAddress(buffer!, [])
        if formatDescription == nil { CMVideoFormatDescriptionCreateForImageBuffer(allocator: nil, imageBuffer: buffer!, formatDescriptionOut: &formatDescription) }
        var timing = CMSampleTimingInfo(duration: CMTime(value: 1, timescale: fps), presentationTimeStamp: CMTime(value: Int64(frame), timescale: fps), decodeTimeStamp: .invalid)
        var sample: CMSampleBuffer?
        CMSampleBufferCreateReadyWithImageBuffer(allocator: nil, imageBuffer: buffer!, formatDescription: formatDescription!, sampleTiming: &timing, sampleBufferOut: &sample)
        while !movie.video.isReadyForMoreMediaData { usleep(1000) }
        guard movie.appendVideo(sample!) else { throw movie.writer.error ?? NSError(domain: "ScreenRecorder", code: 4) }
        while Double(audioIndex * 1024) / 48000 < t + 1.0 / Double(fps) {
            for (input, channels, frequency) in [(movie.system!, 2, 440.0), (movie.mic!, 1, 660.0)] {
                while !input.isReadyForMoreMediaData { usleep(1000) }
                _ = channels == 1 ? movie.appendAudio(audioSample(channels: 1, index: audioIndex, frequency: frequency), microphone: true)
                                  : movie.appendAudio(audioSample(channels: 2, index: audioIndex, frequency: frequency), microphone: false)
            }
            audioIndex += 1
        }
    }
    // Simulates a crash: no trailer is written, so only the fragments on disk remain.
    if crash { emit(["event": "crashing", "frames": movie.frames]); kill(getpid(), SIGKILL) }
    let done = DispatchSemaphore(value: 0)
    var duration = 0.0
    movie.finish { duration = $0; done.signal() }
    done.wait()
    emit([
        "event": "self-test", "frames": movie.frames, "duration": duration, "status": movie.writer.status.rawValue,
        "width": width, "height": height, "fps": Int(fps), "bitrate": settings.bitrate(width: width, height: height),
    ])
    exit(movie.writer.status == .completed ? 0 : 1)
}

if args.contains("--check") {
    if #available(macOS 15.0, *) { emit(["available": true]); exit(0) }
    emit(["available": false]); exit(1)
}
if args.first == "--self-test", args.count >= 3, let seconds = Int(args[2]) {
    do { try selfTest(path: args[1], seconds: seconds, crash: args.contains("--crash")) }
    catch { emit(["event": "error", "code": "capture", "message": error.localizedDescription]); exit(1) }
}
@available(macOS 15.0, *)
func run() -> Never {
    if args.first == "--list" {
        Task { do { try await listSources(); exit(0) } catch { emit(describe(error)); exit(1) } }
        dispatchMain()
    }
    func value(_ flag: String) -> UInt32? { argValue(flag).flatMap(UInt32.init) }
    guard let path = args.first, path.hasSuffix(".mov") else {
        emit(["event": "error", "code": "capture", "message": "Expected a .mov output path"]); exit(1)
    }
    let clean = argValue("--clean-output").flatMap { $0.hasSuffix(".mov") ? URL(fileURLWithPath: $0) : nil }
    let recorder = Recorder(
        output: URL(fileURLWithPath: path),
        displayID: value("--display"),
        windowID: value("--window"),
        systemAudio: args.contains("--system-audio"),
        microphone: args.contains("--microphone"),
        settings: VideoSettings.fromArgs(),
        cleanOutput: clean,
        excludeWindowID: value("--exclude-window")
    )
    signal(SIGTERM, SIG_IGN); signal(SIGINT, SIG_IGN)
    let term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
    let interrupt = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
    term.setEventHandler { Task { await recorder.stop() } }; term.resume()
    interrupt.setEventHandler { Task { await recorder.stop() } }; interrupt.resume()
    // stdin closing means SS2 went away; finalize rather than leave a fragment-only file.
    DispatchQueue.global().async { while let line = readLine() { if line == "stop" { Task { await recorder.stop() }; return } }; Task { await recorder.stop() } }
    Task { do { try await recorder.start() } catch { emit(describe(error)); exit(1) } }
    dispatchMain()
}
if #available(macOS 15.0, *) { run() }
emit(["event": "error", "code": "capture", "message": "Screen recording requires macOS 15 or later"]); exit(1)
