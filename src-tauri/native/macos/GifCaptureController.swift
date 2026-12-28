import AppKit
import Carbon.HIToolbox
import ScreenCaptureKit

// One process per selection. The parent owns the temporary file and commits
// only a complete response. Cancellation never publishes a partial animation.
@MainActor
final class GifCaptureController: NSObject {
  private enum Phase { case ready, countdown, starting, recording, paused, closing }
  private var phase = Phase.ready
  private var request: GifRequest
  private let screen: NSScreen
  private let size: (Int, Int)
  private var stream: SCStream?
  private var rateUpdate = false
  private var activeRate = 0
  private var sink: GifSink?
  private var timer: Timer?
  private var generation = 0
  private var hotKey: EventHotKeyRef?
  private var handler: EventHandlerRef?
  private var parentWatch: DispatchSourceProcess?
  private var observers = [(NotificationCenter, NSObjectProtocol)]()
  private let hud = NSPanel(
    contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered,
    defer: false)
  private let outline: CaptureOutlineController
  private let status = NSTextField(labelWithString: "")
  private let rate = NSPopUpButton()
  private let cursor = NSButton(
    checkboxWithTitle: gifText("鼠标", "Cursor"), target: nil, action: nil)
  private let primary = NSButton()
  private let restart = NSButton()
  private let finish = NSButton()
  private let cancel = NSButton()
  private let mini = NSButton()
  private let stack = NSStackView()
  private let countdownLabel = NSTextField(labelWithString: "")
  private var countdownPanel: NSPanel?
  private let region: NSRect
  private let displayFrame: NSRect
  private let scale: CGFloat
  private var lastPanel: NSRect?
  private var compact = false
  private var pauseHotKey: EventHotKeyRef?
  private var warning = ""
  private var pendingDiscard: Bool?
  private var expectedPaused = false
  private var lastBytes: UInt64 = 0
  private var forceReason: String?
  private var transition = false
  private var countdownEnd = 0.0
  private var lastSecond = -1

  static func run(_ data: Data, _ app: NSApplication) {
    do {
      let req = try JSONDecoder().decode(GifRequest.self, from: data)
      guard let screen = matchingScreen(for: req.displayId) else {
        throw CaptureFailure.screen(gifText("显示器已断开", "Display disconnected"))
      }
      let controller = try GifCaptureController(req, screen)
      controller.install()
      withExtendedLifetime(controller) { app.run() }
    } catch { reply(["error": error.localizedDescription]) }
  }
  private static func reply(_ fields: [String: Any]) -> Never {
    if let data = try? JSONSerialization.data(withJSONObject: fields) {
      FileHandle.standardOutput.write(data)
    }
    exit(0)
  }
  private init(_ req: GifRequest, _ screen: NSScreen) throws {
    request = req
    self.screen = screen
    size = try req.size(screen)
    displayFrame = screen.frame
    scale = screen.backingScaleFactor
    region = NSRect(
      x: screen.frame.minX + req.x, y: screen.frame.maxY - req.rect.maxY, width: req.width,
      height: req.height)
    outline = CaptureOutlineController(selectionScreenRect: region, color: .systemOrange)
    super.init()
    let bg = NSVisualEffectView()
    bg.material = .hudWindow
    bg.state = .active
    bg.wantsLayer = true
    bg.layer?.cornerRadius = 12
    bg.layer?.masksToBounds = true
    hud.contentView = bg
    hud.level = .screenSaver
    hud.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
    hud.isMovableByWindowBackground = true
    hud.animationBehavior = .none
    hud.isReleasedWhenClosed = false
    hud.hidesOnDeactivate = false
    hud.backgroundColor = .clear
    hud.isOpaque = false
    hud.sharingType = .none
    cancel.target = self
    cancel.action = #selector(cancelCapture)
    mini.target = self
    mini.action = #selector(fold)
    mini.bezelStyle = .inline
    mini.toolTip = gifText("折叠或展开工具栏", "Collapse or expand controls")
    restart.toolTip = gifText("保留选区重新录制", "Retake in the same area")
    finish.toolTip = gifText("完成并保存动图", "Finish recording")
    rate.toolTip = gifText("最大帧率", "Maximum frame rate")
    primary.target = self
    primary.action = #selector(toggle)
    restart.title = gifText("重录", "Retake")
    restart.target = self
    restart.action = #selector(retake)
    finish.title = gifText("完成", "Done")
    finish.target = self
    finish.action = #selector(done)
    for button in [cancel, primary, restart, finish] {
      button.bezelStyle = .rounded
      button.font = .systemFont(ofSize: 12, weight: .medium)
    }
    finish.bezelColor = .systemOrange
    rate.addItems(withTitles: ["5 FPS", "8 FPS", "10 FPS"])
    rate.selectItem(withTitle: "\(req.options.fps) FPS")
    cursor.state = req.options.cursor ? .on : .off
    cursor.font = .systemFont(ofSize: 12)
    status.font = .monospacedDigitSystemFont(ofSize: 12, weight: .medium)
    let grip = NSTextField(labelWithString: "⠿")
    grip.textColor = .secondaryLabelColor
    grip.toolTip = gifText("拖动工具栏", "Drag controls")
    for v in [grip, status, rate, cursor, primary, restart, cancel, finish, mini] as [NSView] {
      stack.addArrangedSubview(v)
    }
    stack.spacing = 7
    stack.orientation = .horizontal
    stack.detachesHiddenViews = true
    stack.translatesAutoresizingMaskIntoConstraints = false
    bg.addSubview(stack)
    NSLayoutConstraint.activate([
      stack.centerXAnchor.constraint(equalTo: bg.centerXAnchor),
      stack.centerYAnchor.constraint(equalTo: bg.centerYAnchor),
    ])
  }
  @objc private func fold() {
    compact.toggle()
    render()
  }
  private func place() {
    stack.layoutSubtreeIfNeeded()
    let safe = screen.visibleFrame.insetBy(dx: 8, dy: 8)
    let w = min(safe.width, ceil(stack.fittingSize.width) + 30)
    let h: CGFloat = compact ? 38 : 46
    let x = region.midX - w / 2
    let y = region.midY - h / 2
    let points = [
      NSPoint(x: x, y: region.minY - h - 10), NSPoint(x: x, y: region.maxY + 10),
      NSPoint(x: region.maxX + 10, y: y), NSPoint(x: region.minX - w - 10, y: y),
    ]
    func fit(_ a: NSPoint) -> NSRect {
      NSRect(
        x: min(max(a.x, safe.minX), safe.maxX - w), y: min(max(a.y, safe.minY), safe.maxY - h),
        width: w, height: h)
    }
    var box =
      points.map(fit).first(where: { !$0.intersects(region) }) ?? fit(.init(x: x, y: safe.maxY - h))
    if let prior = lastPanel, prior.origin != hud.frame.origin || moved {
      moved = true
      box = fit(.init(x: hud.frame.midX - w / 2, y: hud.frame.midY - h / 2))
    }
    if hud.frame != box { hud.setFrame(box, display: true) }
    lastPanel = hud.frame
  }
  private var moved = false
  private func showCount(_ seconds: Int) {
    if countdownPanel == nil {
      let box = NSRect(x: region.midX - 36, y: region.midY - 36, width: 72, height: 72)
      let panel = NSPanel(
        contentRect: box, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered,
        defer: false)
      panel.isOpaque = false
      panel.backgroundColor = .clear
      panel.sharingType = .none
      panel.hidesOnDeactivate = false
      panel.level = .screenSaver
      panel.ignoresMouseEvents = true
      panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
      let bg = NSView(frame: NSRect(origin: .zero, size: box.size))
      bg.wantsLayer = true
      bg.layer?.backgroundColor = NSColor.black.withAlphaComponent(0.76).cgColor
      bg.layer?.cornerRadius = 36
      countdownLabel.frame = NSRect(x: 0, y: 9, width: 72, height: 54)
      countdownLabel.font = .monospacedDigitSystemFont(ofSize: 42, weight: .medium)
      countdownLabel.alignment = .center
      countdownLabel.textColor = .white
      bg.addSubview(countdownLabel)
      panel.contentView = bg
      countdownPanel = panel
    }
    countdownLabel.stringValue = String(seconds)
    countdownPanel?.orderFrontRegardless()
  }
  private func install() {
    let pid =
      ProcessInfo.processInfo.environment["CORGIBOX_PARENT_PID"].flatMap(Int32.init) ?? getppid()
    guard pid > 1, getppid() == pid else { exit(1) }
    let watch = DispatchSource.makeProcessSource(
      identifier: pid, eventMask: .exit, queue: .global())
    watch.setEventHandler { _exit(1) }
    watch.resume()
    parentWatch = watch
    var type = EventTypeSpec(
      eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    if InstallEventHandler(
      GetApplicationEventTarget(),
      { _, event, ctx in
        var id = EventHotKeyID()
        guard let ctx,
          GetEventParameter(
            event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil,
            MemoryLayout<EventHotKeyID>.size, nil, &id) == noErr, id.signature == 0x4342_4746
        else { return OSStatus(eventNotHandledErr) }
        MainActor.assumeIsolated {
          let owner = Unmanaged<GifCaptureController>.fromOpaque(ctx).takeUnretainedValue()
          if id.id == 1 {
            owner.escape()
          } else if owner.phase == .recording || owner.phase == .paused {
            owner.toggle()
          }
        }
        return noErr
      }, 1, &type, Unmanaged.passUnretained(self).toOpaque(), &handler) == noErr
    {
      if RegisterEventHotKey(
        UInt32(kVK_Escape), 0, EventHotKeyID(signature: 0x4342_4746, id: 1),
        GetApplicationEventTarget(), 0, &hotKey) != noErr
      {
        warning = "Esc"
      }
      let key = request.options.pauseKey ?? "Control+Alt+P"
      if !key.isEmpty {
        let mods =
          key == "Command+Alt+P"
          ? cmdKey | optionKey
          : key == "Control+Shift+P" ? controlKey | shiftKey : controlKey | optionKey
        if RegisterEventHotKey(
          UInt32(kVK_ANSI_P), UInt32(mods), EventHotKeyID(signature: 0x4342_4746, id: 2),
          GetApplicationEventTarget(), 0, &pauseHotKey) != noErr
        {
          warning += " P"
        } else {
          primary.toolTip = key
        }
      }
    } else {
      warning = "Esc / P"
    }
    FileHandle.standardInput.readabilityHandler = { file in
      let data = file.availableData
      if data.isEmpty { file.readabilityHandler = nil }
      DispatchQueue.main.async {
        if data.isEmpty {
          Self.reply(["cancelled": true])
        } else if data.contains(10) {
          self.done()
        }
      }
    }
    for (center, name) in [
      (NSWorkspace.shared.notificationCenter, NSWorkspace.willSleepNotification),
      (NSWorkspace.shared.notificationCenter, NSWorkspace.screensDidSleepNotification),
      (NSWorkspace.shared.notificationCenter, NSWorkspace.sessionDidResignActiveNotification),
      (
        DistributedNotificationCenter.default() as NotificationCenter,
        Notification.Name("com.apple.screenIsLocked")
      ),
      (NotificationCenter.default, NSApplication.didChangeScreenParametersNotification),
    ] {
      let observer = center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
        Task { @MainActor in
          guard let self else { return }
          if name == NSApplication.didChangeScreenParametersNotification {
            if let s = matchingScreen(for: self.request.displayId), s.frame == self.displayFrame,
              s.backingScaleFactor == self.scale
            {
              return
            }
            self.interrupted(gifText("录制屏幕变化，已提前结束", "Display changed. Recording ended early."))
          } else {
            self.abort(gifText("屏幕已锁定或休眠，已取消录制", "Session inactive. Recording cancelled."))
          }
        }
      }
      observers.append((center, observer))
    }
    outline.show()
    render()
    hud.orderFrontRegardless()
    if request.autoStart == true { toggle() }
  }
  private func render() {
    let ready = phase == .ready
    rate.isHidden = !ready
    cursor.isHidden = !ready
    let active = phase == .paused || phase == .recording
    let asking = pendingDiscard != nil
    if asking || !active { compact = false }
    mini.isHidden = !active || asking
    mini.title = compact ? "＋" : "−"
    restart.isHidden = !active || compact || asking
    finish.isHidden = !active || asking
    primary.isHidden = !active && !ready
    primary.isEnabled = !transition
    finish.isEnabled = !transition
    restart.isEnabled = !transition
    cancel.isHidden = phase == .closing || compact
    cancel.isEnabled = !transition
    cancel.title =
      asking
      ? (pendingDiscard == true ? gifText("确认重录", "Retake") : gifText("丢弃", "Discard"))
      : gifText("取消", "Cancel")
    cancel.toolTip = asking ? nil : "Esc"
    primary.title =
      asking
      ? gifText("返回", "Back")
      : ready
        ? gifText("开始录制", "Record")
        : phase == .paused ? gifText("继续", "Resume") : gifText("暂停", "Pause")
    status.textColor = .labelColor
    outline.tint(
      phase == .recording ? .systemRed : phase == .paused ? .systemYellow : .systemOrange)
    if phase != .countdown { countdownPanel?.orderOut(nil) }
    switch phase {
    case .ready: status.stringValue = "GIF  \(size.0) × \(size.1)"
    case .starting: status.stringValue = gifText("正在准备…", "Preparing…")
    case .countdown:
      let sec = max(1, Int(ceil(countdownEnd - ProcessInfo.processInfo.systemUptime)))
      showCount(sec)
      status.stringValue = gifText("即将录制", "Starting in") + "  " + String(sec)
    case .closing: status.stringValue = gifText("正在结束…", "Finishing…")
    case .recording, .paused:
      let sec = Int(sink?.elapsed ?? 0)
      status.textColor = phase == .paused ? .systemYellow : .systemRed
      var label = (phase == .paused ? "Ⅱ " : "● ") + String(format: "00:%02d", sec)
      if !compact {
        label += String(format: " / 00:%02d", request.options.seconds)
        label +=
          lastBytes < 1_048_576
          ? "  ≈\(lastBytes/1024) KB" : String(format: "  ≈%.1f MB", Double(lastBytes) / 1_048_576)
      }
      if request.options.seconds - sec <= 5 { label += "  −\(max(0,request.options.seconds-sec))s" }
      if lastBytes >= 10 * 1_048_576 { status.textColor = .systemOrange }
      status.stringValue = asking ? gifText("丢弃本次录制？", "Discard recording?") : label
    }
    if !warning.isEmpty && !compact && !asking && phase != .closing {
      status.stringValue += " · " + warning + gifText(" 不可用", " unavailable")
    }
    place()
  }
  private func schedule() {
    timer?.invalidate()
    let t = Timer(timeInterval: 0.1, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.tick() }
    }
    t.tolerance = 0.02
    RunLoop.main.add(t, forMode: .common)
    timer = t
  }
  private var lowSpace: Bool {
    guard let info = try? FileManager.default.attributesOfFileSystem(forPath: request.path),
      let bytes = info[.systemFreeSize] as? NSNumber
    else { return false }
    return bytes.uint64Value < 32 * 1_048_576
  }
  @objc private func toggle() {
    guard !transition else { return }
    if pendingDiscard != nil {
      pendingDiscard = nil
      if expectedPaused {
        render()
        return
      }
    }
    switch phase {
    case .ready:
      if lowSpace {
        abort(gifText("磁盘可用空间不足 32 MB", "Less than 32 MB of free disk space"))
        return
      }
      request.options.fps = [5, 8, 10][max(0, rate.indexOfSelectedItem)]
      request.options.cursor = cursor.state == .on
      countdownEnd = ProcessInfo.processInfo.systemUptime + Double(request.options.countdown)
      phase = .countdown
      lastSecond = -1
      schedule()
      tick()
    case .recording, .paused:
      guard let sink, let stream else { return }
      let pausing = phase == .recording
      let token = generation
      transitionID += 1
      let tokenID = transitionID
      transition = true
      if pausing {
        sink.pause()
        phase = .paused
        timer?.invalidate()
        timer = nil
      }
      render()
      Task {
        do {
          if pausing {
            try await stream.stopCapture()
          } else {
            sink.prepareResume()
            try await stream.startCapture()
            while self.generation == token && !sink.resumed {
              try await Task.sleep(nanoseconds: 20_000_000)
            }
          }
          guard self.generation == token else { return }
          if !pausing {
            self.phase = .recording
            self.schedule()
          }
          self.transition = false
          self.render()
        } catch { if self.generation == token { self.interrupted(error.localizedDescription) } }
      }
      DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
        guard let self, self.generation == token, self.transition, self.transitionID == tokenID
        else { return }
        self.interrupted(gifText("暂停或继续超时", "Pause or resume timed out"))
      }
    default: break
    }
  }
  private var transitionID = 0
  private func tick() {
    if phase == .countdown && ProcessInfo.processInfo.systemUptime >= countdownEnd {
      phase = .starting
      render()
      Task { await self.begin() }
      return
    }
    guard phase == .countdown || phase == .recording else { return }
    let sec =
      phase == .recording
      ? Int(sink?.elapsed ?? 0) : Int(ceil(countdownEnd - ProcessInfo.processInfo.systemUptime))
    if phase == .recording && sec >= request.options.seconds {
      done()
      return
    }
    if sec != lastSecond {
      lastSecond = sec
      if phase == .recording {
        if let sink, let stream, !rateUpdate {
          let target = sink.suggestedRate
          if target != activeRate {
            rateUpdate = true
            let config = gifConfiguration(request, size, target)
            Task {
              let success: Void? = try? await stream.updateConfiguration(config)
              guard self.stream === stream else { return }
              if success != nil { activeRate = target }
              rateUpdate = false
            }
          }
        }
        lastBytes =
          ((try? FileManager.default.attributesOfItem(atPath: request.path)[.size]) as? NSNumber)?
          .uint64Value ?? 0
        if lowSpace {
          interrupted(gifText("磁盘空间不足，已提前结束", "Low disk space. Recording ended early."))
          return
        }
        if let mb = request.options.maxMiB, mb > 0, lastBytes >= UInt64(mb) * 1_048_576 {
          interrupted(gifText("达到文件大小上限", "File limit reached"))
          return
        }
      }
      render()
    }
  }
  private func begin() async {
    let token = generation
    do {
      DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in
        if self?.generation == token && self?.phase == .starting {
          self?.abort(gifText("录制启动超时", "Recording startup timed out"))
        }
      }
      let sink = try GifSink(
        request.path, size, seconds: request.options.seconds, fps: request.options.fps,
        coverPath: request.coverPath
      ) {
        [weak self] msg in
        DispatchQueue.main.async { if self?.generation == token { self?.interrupted(msg) } }
      }
      self.sink = sink
      let stream = try await gifStream(request, screen, sink)
      self.stream = stream
      activeRate = request.options.fps
      rateUpdate = false
      try await stream.startCapture()
      // Wait only during startup. The preparation watchdog also covers a
      // stream that starts successfully but never returns a complete frame.
      while !sink.hasFrame { try await Task.sleep(nanoseconds: 20_000_000) }
      phase = .recording
      render()
    } catch { abort(error.localizedDescription) }
  }
  private func interrupted(_ reason: String) {
    if phase == .closing { return }
    guard phase == .recording || phase == .paused else {
      abort(reason)
      return
    }
    forceReason = reason
    pendingDiscard = nil
    stop(retry: false)
  }
  @objc private func cancelCapture() {
    guard phase != .closing, !transition else { return }
    if phase == .countdown {
      timer?.invalidate()
      phase = .ready
      render()
      return
    }
    if let retry = pendingDiscard {
      if retry {
        pendingDiscard = nil
        stop(retry: true)
      } else {
        Self.reply(["cancelled": true])
      }
      return
    }
    if (phase == .recording || phase == .paused) && (sink?.elapsed ?? 0) >= 2 {
      ask(false)
      return
    }
    Self.reply(["cancelled": true])
  }
  private func ask(_ retry: Bool) {
    expectedPaused = phase == .paused
    if !expectedPaused { toggle() }
    pendingDiscard = retry
    render()
  }
  private func escape() {
    if pendingDiscard != nil { toggle() } else { cancelCapture() }
  }
  private func abort(_ msg: String) { Self.reply(["error": msg]) }
  @objc private func retake() { if !transition { ask(true) } }
  @objc private func done() {
    guard !transition, pendingDiscard == nil else { return }
    if phase == .ready {
      toggle()
      return
    }
    if phase == .starting || phase == .countdown {
      cancelCapture()
      return
    }
    stop(retry: false)
  }
  private func stop(retry: Bool) {
    guard phase == .recording || phase == .paused, let sink, let stream else { return }
    let wasPaused = phase == .paused
    let transitionPending = transition
    phase = .closing
    generation += 1
    timer?.invalidate()
    timer = nil
    render()
    let expected = generation
    DispatchQueue.main.asyncAfter(deadline: .now() + 6) { [weak self] in
      if self?.generation == expected && self?.phase == .closing {
        self?.abort(gifText("结束录制超时", "Recording timed out"))
      }
    }
    // Allow the last UI action to reach the capture stream, for at most one sample.
    let tail =
      !wasPaused && !retry && forceReason == nil && sink.stale
      && sink.elapsed < Double(request.options.seconds)
    let deadline = ProcessInfo.processInfo.systemUptime + 1 / Double(request.options.fps) + 0.02
    Task {
      while tail && sink.stale && ProcessInfo.processInfo.systemUptime < deadline {
        try? await Task.sleep(nanoseconds: 10_000_000)
      }
      sink.close(save: !retry) { [weak self] ok, ms, stats in
        Task { @MainActor in
          guard let self else { return }
          if !wasPaused || transitionPending { try? await stream.stopCapture() }
          if retry {
            self.stream = nil
            self.sink = nil
            self.phase = .ready
            self.primary.isEnabled = true
            self.lastBytes = 0
            self.lastSecond = -1
            self.render()
            return
          }
          guard ok else {
            self.abort(gifText("没有可用画面或磁盘写入失败", "No frames or disk write failed"))
            return
          }
          Self.reply([
            "width": self.size.0, "height": self.size.1, "fps": self.request.options.fps,
            "reason": self.forceReason ?? "", "duration": ms,
            "stats": stats,
          ])
        }
      }
    }
  }
}
