import AppKit
import Carbon.HIToolbox
import CoreImage
import ScreenCaptureKit

struct GifOptions: Codable {
  var fps, seconds, maxEdge, countdown: Int
  var cursor: Bool
  var pauseKey: String?
  var maxMiB: Int?
}
struct GifRequest: Decodable {
  let displayId: CGDirectDisplayID
  let x, y, width, height: CGFloat
  var options: GifOptions
  let path: String
  var autoStart: Bool?
  var coverPath: String?
  var rect: CGRect { CGRect(x: x, y: y, width: width, height: height) }
  func size(_ screen: NSScreen) throws -> (Int, Int) {
    guard [5, 8, 10].contains(options.fps), [640, 960, 1280].contains(options.maxEdge),
      [10, 15, 30].contains(options.seconds), [0, 3, 5].contains(options.countdown),
      width >= 2, height >= 2, CGRect(origin: .zero, size: screen.frame.size).contains(rect)
    else { throw CaptureFailure.screen(gifText("录制区域或参数无效", "Invalid area or settings")) }
    let scale = min(screen.backingScaleFactor, CGFloat(options.maxEdge) / max(width, height))
    return (max(1, Int((width * scale).rounded())), max(1, Int((height * scale).rounded())))
  }
}
func gifText(_ zh: String, _ en: String) -> String {
  ProcessInfo.processInfo.environment["CORGIBOX_UI_LANGUAGE"] == "en" ? en : zh
}

// The sample queue never waits for the encoder. Only the latest waiting sample
// is retained. The encoder consumes locked BGRA in place, without an IPC copy.
final class GifSink: NSObject, SCStreamOutput, SCStreamDelegate {
  let samples = DispatchQueue(label: "gif.samples", qos: .userInitiated)
  private let work = DispatchQueue(label: "gif.encode", qos: .userInitiated)
  private let lock = NSLock()
  private var waiting: (CVPixelBuffer, UInt64, CGRect?)?
  private var draining = false
  private var encoder: UnsafeMutableRawPointer?
  private let w: Int, h: Int
  private let coverPath: String?
  private let requestedRate: Int
  private var nextRate: Int
  private var costly = 0, cheap = 0, dropped = 0, changes = 0
  private var encodingTime = 0.0
  var suggestedRate: Int {
    lock.lock()
    defer { lock.unlock() }
    return nextRate
  }
  // Called only by the encoder. Require sustained pressure before reducing
  // capture work and a longer recovery period before stepping up.
  private func account(_ cost: Double) {
    encodingTime += cost
    lock.lock()
    defer { lock.unlock() }
    costly = cost * Double(nextRate) > 0.8 ? costly + 1 : 0
    cheap = cost * Double(requestedRate) < 0.5 ? cheap + 1 : 0
    let previous = nextRate
    if costly >= 3 {
      nextRate = nextRate == 10 ? 8 : 5
    } else if cheap >= 16 {
      nextRate = min(requestedRate, nextRate == 5 ? 8 : 10)
    }
    if previous != nextRate {
      changes += 1
      costly = 0
      cheap = 0
    }
  }
  private(set) var frames = 0
  private var stopped = false
  private var failed = false
  private var epoch = 0.0
  private var pausedAt: Double?
  private var resuming = false
  private var latestArrival = 0.0
  private var nextStamp: UInt64 = 0
  var resumed: Bool { samples.sync { pausedAt == nil } }
  var stale: Bool { samples.sync { now - latestArrival > 0.035 } }
  func prepareResume() { samples.sync { resuming = true } }

  private let failure: (String) -> Void
  private let limit: Double
  private var now: Double { ProcessInfo.processInfo.systemUptime }
  init(
    _ path: String, _ size: (Int, Int), seconds: Int, fps: Int, coverPath: String?,
    failure: @escaping (String) -> Void
  ) throws {
    (w, h) = size
    limit = Double(seconds)
    requestedRate = fps
    nextRate = fps
    self.coverPath = coverPath
    if let coverPath { try? Data().write(to: URL(fileURLWithPath: coverPath)) }
    self.failure = failure
    let fd = open(path, O_WRONLY | O_TRUNC | O_NOFOLLOW | O_CLOEXEC)
    guard let ptr = cb_gif_start(fd, w, h) else {
      throw CaptureFailure.screen(gifText("无法创建 GIF 文件", "Could not create GIF"))
    }
    encoder = ptr
  }
  var hasFrame: Bool { samples.sync { epoch > 0 } }
  func pause() {
    samples.sync {
      pausedAt = now
      resuming = false
    }
  }
  var elapsed: Double { samples.sync { min(limit, max(0, (pausedAt ?? now) - epoch)) } }
  func stream(_ stream: SCStream, didStopWithError error: Error) {
    samples.async { if !self.stopped { self.failure(error.localizedDescription) } }
  }
  func stream(
    _ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType
  ) {
    guard !stopped, pausedAt == nil || resuming, type == .screen, sample.isValid,
      let info =
        (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
        as? [[SCStreamFrameInfo: Any]])?.first,
      info[.status] as? Int == SCFrameStatus.complete.rawValue,
      let image = sample.imageBuffer
    else { return }
    let stamp = sample.presentationTimeStamp.seconds
    // ScreenCaptureKit may return from startCapture before it supplies any
    // pixels. Do not count startup latency or drop the only frame of a static area.
    let received = now
    if epoch == 0 { epoch = received }
    if resuming, let t = pausedAt {
      epoch += received - t
      pausedAt = nil
      resuming = false
    }
    let time = max(0, (stamp.isFinite && abs(stamp - received) < 2 ? stamp : received) - epoch)
    // Reserve two centiseconds per displayed frame, including the last.
    // Avoid writing past the limit when ScreenCaptureKit delivers a burst.
    let cap = UInt64(limit * 1000)
    guard time <= limit, nextStamp + 20 <= cap else { return }
    let ms = min(cap - 20, max(nextStamp, UInt64(time * 1000)))
    nextStamp = ms + 20
    latestArrival = received
    var hint: CGRect?
    if let rects = info[.dirtyRects] as? [NSValue], !rects.isEmpty, rects.count <= 64 {
      let bounds = CGRect(x: 0, y: 0, width: w, height: h)
      let rect = rects.reduce(CGRect.null) { $0.union($1.rectValue) }.integral.intersection(bounds)
      if !rect.isEmpty && rect != bounds && bounds.contains(rect) { hint = rect }
    }
    lock.lock()
    if waiting != nil { dropped += 1 }
    waiting = (image, ms, hint)
    let schedule = !draining
    draining = true
    lock.unlock()
    if schedule { work.async { self.drain() } }
  }
  private func drain() {
    while true {
      lock.lock()
      guard let (image, ms, hint) = waiting else {
        draining = false
        lock.unlock()
        return
      }
      waiting = nil
      lock.unlock()
      if failed { continue }
      autoreleasepool {
        guard CVPixelBufferGetWidth(image) == w, CVPixelBufferGetHeight(image) == h,
          CVPixelBufferGetPixelFormatType(image) == kCVPixelFormatType_32BGRA,
          CVPixelBufferLockBaseAddress(image, .readOnly) == kCVReturnSuccess
        else {
          failed = true
          failure(gifText("录制画面尺寸或格式发生变化", "Capture format changed"))
          return
        }
        defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
        if let hint {
          cb_gif_hint(encoder, Int(hint.minX), Int(hint.minY), Int(hint.maxX), Int(hint.maxY))
        }
        let began = now
        guard
          cb_gif_frame(
            encoder, CVPixelBufferGetBaseAddress(image), CVPixelBufferGetBytesPerRow(image), ms)
        else {
          failed = true
          failure(gifText("GIF 写入失败，请检查磁盘空间", "GIF write failed. Check free space."))
          return
        }
        account(now - began)
        frames += 1
        if frames == 1, let coverPath {
          let factor = min(1, 320.0 / Double(w), 240.0 / Double(h))
          let src = CIImage(cvPixelBuffer: image).transformed(
            by: CGAffineTransform(scaleX: factor, y: factor))
          try? CIContext(options: [.cacheIntermediates: false]).writePNGRepresentation(
            of: src, to: URL(fileURLWithPath: coverPath), format: .RGBA8,
            colorSpace: CGColorSpaceCreateDeviceRGB())
        }
      }
    }
  }
  func close(save: Bool, done: @escaping (Bool, Int, [String: Int]) -> Void) {
    let duration = samples.sync {
      stopped = true
      return UInt64(min(limit, max(0, (pausedAt ?? now) - epoch)) * 1000)
    }
    work.async {
      let emitted = Int(cb_gif_emitted(self.encoder))
      let began = self.now
      let written = cb_gif_close(self.encoder, duration, save && !self.failed)
      self.encoder = nil
      done(
        written > 0, Int(written),
        [
          "captured": self.frames + self.dropped, "encoded": emitted,
          "merged": self.frames - emitted, "dropped": self.dropped, "rateChanges": self.changes,
          "averageUs": Int(self.encodingTime * 1_000_000 / Double(max(1, self.frames))),
          "finishUs": Int((self.now - began) * 1_000_000),
        ])
    }
  }
}

func gifStream(_ request: GifRequest, _ screen: NSScreen, _ sink: GifSink) async throws -> SCStream
{
  let content = try await SCShareableContent.excludingDesktopWindows(
    false, onScreenWindowsOnly: true)
  guard let display = content.displays.first(where: { $0.displayID == request.displayId }) else {
    throw CaptureFailure.screen(gifText("显示器已断开", "Display disconnected"))
  }
  let own = content.applications.filter { $0.processID == getpid() }
  guard !own.isEmpty else {
    throw CaptureFailure.screen(gifText("无法排除录制工具栏", "Cannot exclude recording controls"))
  }
  let filter = SCContentFilter(display: display, excludingApplications: own, exceptingWindows: [])
  let config = gifConfiguration(request, try request.size(screen), request.options.fps)
  let stream = SCStream(filter: filter, configuration: config, delegate: sink)
  try stream.addStreamOutput(sink, type: .screen, sampleHandlerQueue: sink.samples)
  return stream
}

func gifConfiguration(_ request: GifRequest, _ size: (Int, Int), _ fps: Int)
  -> SCStreamConfiguration
{
  let config = SCStreamConfiguration()
  config.sourceRect = request.rect
  (config.width, config.height) = size
  config.scalesToFit = true
  config.minimumFrameInterval = CMTime(value: 1, timescale: Int32(fps))
  config.pixelFormat = kCVPixelFormatType_32BGRA
  config.colorSpaceName = CGColorSpace.sRGB
  config.showsCursor = request.options.cursor
  config.capturesAudio = false
  config.queueDepth = 3
  return config
}
