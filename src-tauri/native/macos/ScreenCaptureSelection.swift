import AppKit
import CoreGraphics
import Darwin
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

struct CaptureRequest: Decodable {
    let id: String
    let outputPath: String
    let mode: String?
}

struct CaptureResponse: Encodable {
    let id: String
    let selectionPath: String?
    let width: Int?
    let height: Int?
    let error: String?
}

struct DisplayCapture {
    let displayId: CGDirectDisplayID
    let image: CGImage
    let logicalSize: CGSize
}

struct DisplayCapturePlan {
    let displayId: CGDirectDisplayID
    let filter: SCContentFilter
    let configuration: SCStreamConfiguration
    let logicalSize: CGSize
}

struct DisplayScreenInfo {
    let displayId: CGDirectDisplayID
    let logicalSize: CGSize
    let scale: CGFloat
}

enum CaptureFailure: LocalizedError {
    case screen(String)
    case image(String)

    var errorDescription: String? {
        switch self {
        case .screen(let message):
            return "屏幕捕获失败：\(message)"
        case .image(let message):
            return "截图处理失败：\(message)"
        }
    }
}

func trace(_ message: String) {
    let timestamp = ISO8601DateFormatter().string(from: Date())
    FileHandle.standardError.write(Data("[\(timestamp)] \(message)\n".utf8))
}

func traceTiming(_ event: String, since start: TimeInterval) {
    let elapsedMs = (ProcessInfo.processInfo.systemUptime - start) * 1000
    trace(String(format: "%@ elapsed_ms=%.1f", event, elapsedMs))
}

func performOnMain(_ block: @escaping () -> Void) {
    CFRunLoopPerformBlock(
        CFRunLoopGetMain(),
        CFRunLoopMode.commonModes.rawValue,
        block
    )
    CFRunLoopWakeUp(CFRunLoopGetMain())
}

func screenNumber(_ screen: NSScreen) -> CGDirectDisplayID? {
    (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?
        .uint32Value
}

func matchingScreen(for displayId: CGDirectDisplayID) -> NSScreen? {
    for screen in NSScreen.screens {
        if screenNumber(screen) == displayId {
            return screen
        }
    }
    return nil
}

func writePNG(_ image: CGImage, to url: URL) throws {
    guard let destination = CGImageDestinationCreateWithURL(
        url as CFURL,
        UTType.png.identifier as CFString,
        1,
        nil
    ) else {
        throw CaptureFailure.image("无法创建 PNG 文件")
    }
    CGImageDestinationAddImage(destination, image, nil)
    guard CGImageDestinationFinalize(destination) else {
        throw CaptureFailure.image("无法写入 PNG 文件")
    }
}

final class ScreenCaptureSession {
    private let plans: [CGDirectDisplayID: DisplayCapturePlan]
    private let displayOrder: [CGDirectDisplayID: Int]

    init(screens: [DisplayScreenInfo], excludingCurrentApplication: Bool = false) async throws {
        let contentStarted = ProcessInfo.processInfo.systemUptime
        let content: SCShareableContent
        do {
            content = try await SCShareableContent.excludingDesktopWindows(
                false,
                onScreenWindowsOnly: true
            )
        } catch {
            throw CaptureFailure.screen(error.localizedDescription)
        }
        traceTiming("shareable-content-ready", since: contentStarted)

        displayOrder = Dictionary(
            uniqueKeysWithValues: content.displays.enumerated().map {
                ($0.element.displayID, $0.offset)
            }
        )
        var nextPlans: [CGDirectDisplayID: DisplayCapturePlan] = [:]
        let excludedApplications = excludingCurrentApplication
            ? content.applications.filter {
                $0.processID == ProcessInfo.processInfo.processIdentifier
            }
            : []
        for display in content.displays {
            guard let screen = screens.first(where: { $0.displayId == display.displayID }) else {
                continue
            }
            let filter = SCContentFilter(
                display: display,
                excludingApplications: excludedApplications,
                exceptingWindows: []
            )
            let configuration = SCStreamConfiguration()
            configuration.width = Int((screen.logicalSize.width * screen.scale).rounded())
            configuration.height = Int((screen.logicalSize.height * screen.scale).rounded())
            configuration.showsCursor = false
            configuration.capturesAudio = false
            configuration.scalesToFit = false
            configuration.captureResolution = .best
            nextPlans[display.displayID] = DisplayCapturePlan(
                displayId: display.displayID,
                filter: filter,
                configuration: configuration,
                logicalSize: screen.logicalSize
            )
        }
        guard !nextPlans.isEmpty else {
            throw CaptureFailure.screen("没有找到可截图的显示器")
        }
        plans = nextPlans
    }

    func orderedDisplayIds(preferring preferredId: CGDirectDisplayID?) -> [CGDirectDisplayID] {
        plans.keys.sorted { lhs, rhs in
            if lhs == preferredId { return true }
            if rhs == preferredId { return false }
            return (displayOrder[lhs] ?? Int.max) < (displayOrder[rhs] ?? Int.max)
        }
    }

    func capture(displayId: CGDirectDisplayID) async throws -> DisplayCapture {
        guard let plan = plans[displayId] else {
            throw CaptureFailure.screen("显示器已断开")
        }
        let captureStarted = ProcessInfo.processInfo.systemUptime
        do {
            let image = try await SCScreenshotManager.captureImage(
                contentFilter: plan.filter,
                configuration: plan.configuration
            )
            traceTiming("display-capture-ready display=\(displayId)", since: captureStarted)
            return DisplayCapture(
                displayId: plan.displayId,
                image: image,
                logicalSize: plan.logicalSize
            )
        } catch {
            throw CaptureFailure.screen(error.localizedDescription)
        }
    }
}

final class SelectionWindow: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

final class SelectionView: NSView {
    private enum Handle: CaseIterable {
        case topLeft, top, topRight, right, bottomRight, bottom, bottomLeft, left
    }

    private enum Interaction {
        case drawing(anchor: NSPoint)
        case moving(original: NSRect, start: NSPoint)
        case resizing(handle: Handle, original: NSRect)
    }

    private var capture: DisplayCapture?
    private var image: NSImage?
    private let onComplete: (DisplayCapture, NSRect) -> Void
    private let onCancel: () -> Void
    private var interaction: Interaction?
    private(set) var selection: NSRect?
    private var pendingCompletion = false
    private let minimumSelectionSize: CGFloat = 4
    private let handleRadius: CGFloat = 4

    init(
        onComplete: @escaping (DisplayCapture, NSRect) -> Void,
        onCancel: @escaping () -> Void
    ) {
        self.onComplete = onComplete
        self.onCancel = onCancel
        super.init(frame: .zero)
        wantsLayer = true
    }

    required init?(coder: NSCoder) {
        nil
    }

    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func resetCursorRects() {
        addCursorRect(bounds, cursor: .crosshair)
    }

    func install(_ capture: DisplayCapture) {
        self.capture = capture
        image = NSImage(cgImage: capture.image, size: bounds.size)
        needsDisplay = true
        if pendingCompletion {
            pendingCompletion = false
            DispatchQueue.main.async { [weak self] in
                self?.completeSelection()
            }
        }
    }

    override func draw(_ dirtyRect: NSRect) {
        super.draw(dirtyRect)
        if let image {
            image.draw(
                in: bounds,
                from: .zero,
                operation: .copy,
                fraction: 1,
                respectFlipped: true,
                hints: nil
            )
        }

        NSColor(calibratedWhite: 0, alpha: 0.5).setFill()
        NSBezierPath(rect: bounds).fill()

        if let selection, selection.width > 0, selection.height > 0 {
            if image != nil {
                NSGraphicsContext.saveGraphicsState()
                NSBezierPath(rect: selection).addClip()
                image?.draw(
                    in: bounds,
                    from: .zero,
                    operation: .copy,
                    fraction: 1,
                    respectFlipped: true,
                    hints: nil
                )
                NSGraphicsContext.restoreGraphicsState()
            }

            NSColor(calibratedRed: 0.94, green: 0.64, blue: 0.36, alpha: 1).setStroke()
            let border = NSBezierPath(rect: selection)
            border.lineWidth = 2
            border.stroke()

            NSColor.white.setFill()
            NSColor.black.withAlphaComponent(0.35).setStroke()
            for (_, point) in handlePoints(for: selection) {
                let handleRect = NSRect(
                    x: point.x - handleRadius,
                    y: point.y - handleRadius,
                    width: handleRadius * 2,
                    height: handleRadius * 2
                )
                let path = NSBezierPath(ovalIn: handleRect)
                path.lineWidth = 1
                path.fill()
                path.stroke()
            }

            if capture != nil {
                drawSizeLabel(for: selection)
            }
        }
    }

    override func mouseDown(with event: NSEvent) {
        window?.makeKey()
        window?.makeFirstResponder(self)
        let point = clamped(convert(event.locationInWindow, from: nil))

        if let selection {
            if event.clickCount >= 2, selection.contains(point) {
                completeSelection()
                return
            }
            if let handle = handle(at: point, in: selection) {
                interaction = .resizing(handle: handle, original: selection)
                return
            }
            if selection.contains(point) {
                interaction = .moving(original: selection, start: point)
                return
            }
        }

        interaction = .drawing(anchor: point)
        pendingCompletion = false
        selection = NSRect(origin: point, size: .zero)
        needsDisplay = true
    }

    override func mouseDragged(with event: NSEvent) {
        guard let interaction else { return }
        let point = clamped(convert(event.locationInWindow, from: nil))
        switch interaction {
        case .drawing(let anchor):
            selection = rect(from: anchor, to: point)
        case .moving(let original, let start):
            let maxX = max(0, bounds.width - original.width)
            let maxY = max(0, bounds.height - original.height)
            let x = min(max(0, original.minX + point.x - start.x), maxX)
            let y = min(max(0, original.minY + point.y - start.y), maxY)
            selection = NSRect(origin: NSPoint(x: x, y: y), size: original.size)
        case .resizing(let handle, let original):
            selection = resize(original, handle: handle, to: point)
        }
        needsDisplay = true
    }

    override func mouseUp(with event: NSEvent) {
        interaction = nil
        if let selection,
           selection.width < minimumSelectionSize || selection.height < minimumSelectionSize {
            self.selection = nil
        }
        needsDisplay = true
    }

    override func rightMouseDown(with event: NSEvent) {
        onCancel()
    }

    override func keyDown(with event: NSEvent) {
        switch event.keyCode {
        case 53:
            onCancel()
        case 36, 76:
            completeSelection()
        case 123, 124, 125, 126:
            moveSelection(with: event)
        default:
            super.keyDown(with: event)
        }
    }

    private func completeSelection() {
        guard let selection,
              selection.width >= minimumSelectionSize,
              selection.height >= minimumSelectionSize else {
            return
        }
        guard let capture else {
            pendingCompletion = true
            return
        }
        onComplete(capture, selection)
    }

    private func moveSelection(with event: NSEvent) {
        guard let selection else { return }
        let step: CGFloat = event.modifierFlags.contains(.shift) ? 10 : 1
        var dx: CGFloat = 0
        var dy: CGFloat = 0
        switch event.keyCode {
        case 123: dx = -step
        case 124: dx = step
        case 125: dy = step
        case 126: dy = -step
        default: return
        }
        let maxX = max(0, bounds.width - selection.width)
        let maxY = max(0, bounds.height - selection.height)
        let x = min(max(0, selection.minX + dx), maxX)
        let y = min(max(0, selection.minY + dy), maxY)
        self.selection = NSRect(origin: NSPoint(x: x, y: y), size: selection.size)
        needsDisplay = true
    }

    private func clamped(_ point: NSPoint) -> NSPoint {
        NSPoint(
            x: min(max(0, point.x), bounds.width),
            y: min(max(0, point.y), bounds.height)
        )
    }

    private func rect(from start: NSPoint, to end: NSPoint) -> NSRect {
        NSRect(
            x: min(start.x, end.x),
            y: min(start.y, end.y),
            width: abs(end.x - start.x),
            height: abs(end.y - start.y)
        )
    }

    private func resize(_ original: NSRect, handle: Handle, to point: NSPoint) -> NSRect {
        var minX = original.minX
        var maxX = original.maxX
        var minY = original.minY
        var maxY = original.maxY

        if [.topLeft, .left, .bottomLeft].contains(handle) {
            minX = min(point.x, maxX - minimumSelectionSize)
        }
        if [.topRight, .right, .bottomRight].contains(handle) {
            maxX = max(point.x, minX + minimumSelectionSize)
        }
        if [.topLeft, .top, .topRight].contains(handle) {
            minY = min(point.y, maxY - minimumSelectionSize)
        }
        if [.bottomLeft, .bottom, .bottomRight].contains(handle) {
            maxY = max(point.y, minY + minimumSelectionSize)
        }
        return NSRect(x: minX, y: minY, width: maxX - minX, height: maxY - minY)
    }

    private func handlePoints(for rect: NSRect) -> [(Handle, NSPoint)] {
        let midX = rect.midX
        let midY = rect.midY
        return [
            (.topLeft, NSPoint(x: rect.minX, y: rect.minY)),
            (.top, NSPoint(x: midX, y: rect.minY)),
            (.topRight, NSPoint(x: rect.maxX, y: rect.minY)),
            (.right, NSPoint(x: rect.maxX, y: midY)),
            (.bottomRight, NSPoint(x: rect.maxX, y: rect.maxY)),
            (.bottom, NSPoint(x: midX, y: rect.maxY)),
            (.bottomLeft, NSPoint(x: rect.minX, y: rect.maxY)),
            (.left, NSPoint(x: rect.minX, y: midY))
        ]
    }

    private func handle(at point: NSPoint, in rect: NSRect) -> Handle? {
        let hitRadius = handleRadius + 4
        return handlePoints(for: rect).first { _, center in
            abs(point.x - center.x) <= hitRadius &&
                abs(point.y - center.y) <= hitRadius
        }?.0
    }

    private func drawSizeLabel(for selection: NSRect) {
        guard let capture else { return }
        let image = capture.image
        let pixelWidth = Int((selection.width * CGFloat(image.width) / max(bounds.width, 1)).rounded())
        let pixelHeight = Int((selection.height * CGFloat(image.height) / max(bounds.height, 1)).rounded())
        let text = "\(pixelWidth) × \(pixelHeight)" as NSString
        let attributes: [NSAttributedString.Key: Any] = [
            .font: NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .medium),
            .foregroundColor: NSColor.white
        ]
        let textSize = text.size(withAttributes: attributes)
        var origin = NSPoint(x: selection.minX, y: selection.minY - textSize.height - 10)
        if origin.y < 4 {
            origin.y = selection.minY + 6
        }
        origin.x = min(max(4, origin.x), bounds.width - textSize.width - 16)
        let background = NSRect(
            x: origin.x - 6,
            y: origin.y - 4,
            width: textSize.width + 12,
            height: textSize.height + 8
        )
        NSColor.black.withAlphaComponent(0.72).setFill()
        NSBezierPath(roundedRect: background, xRadius: 4, yRadius: 4).fill()
        text.draw(at: origin, withAttributes: attributes)
    }
}

final class SelectionCoordinator {
    private let request: CaptureRequest
    private var windowsByDisplay: [CGDirectDisplayID: SelectionWindow] = [:]
    private var viewsByDisplay: [CGDirectDisplayID: SelectionView] = [:]
    private var captureTask: Task<Void, Never>?
    private var captureSession: ScreenCaptureSession?
    private var scrollCapture: ScrollCaptureController?
    private var previousApplication: NSRunningApplication?
    private var completedPath: String?
    private var completedWidth: Int?
    private var completedHeight: Int?
    private var errorMessage: String?
    private var finished = false

    init(request: CaptureRequest) {
        self.request = request
    }

    func run(startedAt: TimeInterval) -> CaptureResponse {
        let application = NSApplication.shared
        application.setActivationPolicy(.accessory)
        application.finishLaunching()
        var screenInfos: [DisplayScreenInfo] = []
        for screen in NSScreen.screens {
            guard let displayId = screenNumber(screen) else {
                continue
            }
            screenInfos.append(
                DisplayScreenInfo(
                    displayId: displayId,
                    logicalSize: screen.frame.size,
                    scale: screen.backingScaleFactor
                )
            )
            let window = SelectionWindow(
                contentRect: screen.frame,
                styleMask: [.borderless],
                backing: .buffered,
                defer: false
            )
            window.level = .screenSaver
            window.collectionBehavior = [
                .canJoinAllSpaces,
                .fullScreenAuxiliary,
                .stationary,
                .ignoresCycle
            ]
            window.isOpaque = false
            window.backgroundColor = NSColor.clear
            window.hasShadow = false
            window.hidesOnDeactivate = false
            window.isReleasedWhenClosed = false
            window.isMovable = false
            window.acceptsMouseMovedEvents = true
            window.animationBehavior = .none
            window.sharingType = .none
            window.setFrame(screen.frame, display: false)

            let view = SelectionView(
                onComplete: { [self] capture, selection in
                    complete(capture: capture, selection: selection)
                },
                onCancel: { [self] in
                    cancel()
                }
            )
            view.frame = NSRect(origin: .zero, size: screen.frame.size)
            window.contentView = view
            window.makeFirstResponder(view)
            windowsByDisplay[displayId] = window
            viewsByDisplay[displayId] = view
        }
        guard !windowsByDisplay.isEmpty else {
            errorMessage = "没有找到可截图的显示器"
            return response()
        }

        let frontmostApplication = NSWorkspace.shared.frontmostApplication
        if frontmostApplication?.processIdentifier != ProcessInfo.processInfo.processIdentifier {
            previousApplication = frontmostApplication
        }
        application.activate(ignoringOtherApps: true)
        for window in windowsByDisplay.values {
            window.orderFrontRegardless()
        }
        traceTiming("dim overlays shown displays=\(windowsByDisplay.count)", since: startedAt)
        let cursor = NSEvent.mouseLocation
        let preferredDisplayId = NSScreen.screens.first {
            NSMouseInRect(cursor, $0.frame, false)
        }.flatMap(screenNumber)
        (preferredDisplayId.flatMap { windowsByDisplay[$0] } ?? windowsByDisplay.values.first)?
            .makeKeyAndOrderFront(nil as Any?)
        scheduleCapture(
            startedAt: startedAt,
            screens: screenInfos,
            preferredDisplayId: preferredDisplayId
        )

        application.run()
        captureTask?.cancel()
        return response()
    }

    private func scheduleCapture(
        startedAt: TimeInterval,
        screens: [DisplayScreenInfo],
        preferredDisplayId: CGDirectDisplayID?
    ) {
        let timer = Timer(timeInterval: 0.01, repeats: false) { [weak self] _ in
            self?.startCapture(
                startedAt: startedAt,
                screens: screens,
                preferredDisplayId: preferredDisplayId
            )
        }
        RunLoop.main.add(timer, forMode: .common)
    }

    private func startCapture(
        startedAt: TimeInterval,
        screens: [DisplayScreenInfo],
        preferredDisplayId: CGDirectDisplayID?
    ) {
        trace("capture task scheduled")
        captureTask = Task.detached(priority: .userInitiated) { [weak self] in
            do {
                guard let self else { return }
                let session = try await ScreenCaptureSession(
                    screens: screens,
                    excludingCurrentApplication: self.request.mode == "scroll"
                )
                performOnMain { [weak self] in
                    guard let self, !self.finished else { return }
                    self.captureSession = session
                    traceTiming("capture-session-ready", since: startedAt)
                }

                let displayIds = session.orderedDisplayIds(preferring: preferredDisplayId)
                guard let activeDisplayId = displayIds.first else {
                    performOnMain { [weak self] in
                        self?.fail("没有找到可截图的显示器")
                    }
                    return
                }

                do {
                    let capture = try await session.capture(displayId: activeDisplayId)
                    if Task.isCancelled { return }
                    performOnMain { [weak self] in
                        guard let self, !self.finished else { return }
                        self.install(capture)
                        traceTiming(
                            "active-display-visible display=\(activeDisplayId)",
                            since: startedAt
                        )
                    }
                } catch {
                    if Task.isCancelled { return }
                    performOnMain { [weak self] in
                        self?.fail(error.localizedDescription)
                    }
                    return
                }

                for displayId in displayIds.dropFirst() {
                    if Task.isCancelled { return }
                    do {
                        let capture = try await session.capture(displayId: displayId)
                        if Task.isCancelled { return }
                        performOnMain { [weak self] in
                            guard let self, !self.finished else { return }
                            self.install(capture)
                            traceTiming(
                                "secondary-display-visible display=\(displayId)",
                                since: startedAt
                            )
                        }
                    } catch {
                        trace("secondary display capture failed display=\(displayId): \(error)")
                    }
                }
            } catch {
                if Task.isCancelled { return }
                performOnMain { [weak self] in
                    self?.fail(error.localizedDescription)
                }
            }
        }
    }

    private func install(_ capture: DisplayCapture) {
        viewsByDisplay[capture.displayId]?.install(capture)
    }

    private func fail(_ message: String) {
        guard !finished else { return }
        trace("capture failed: \(message)")
        errorMessage = message
        finish()
    }

    private func complete(capture: DisplayCapture, selection: NSRect) {
        guard !finished else { return }
        if request.mode == "scroll" {
            MainActor.assumeIsolated {
                beginScrollCapture(capture: capture, selection: selection)
            }
            return
        }
        let image = capture.image
        let viewSize = capture.logicalSize
        let widthRatio = CGFloat(image.width) / max(viewSize.width, 1)
        let heightRatio = CGFloat(image.height) / max(viewSize.height, 1)
        let cropRect = CGRect(
            x: floor(selection.minX * widthRatio),
            y: floor(selection.minY * heightRatio),
            width: ceil(selection.width * widthRatio),
            height: ceil(selection.height * heightRatio)
        ).integral.intersection(
            CGRect(x: 0, y: 0, width: image.width, height: image.height)
        ).integral
        guard
            cropRect.width >= 1,
            cropRect.height >= 1,
            let cropped = image.cropping(to: cropRect)
        else {
            errorMessage = "截图选区无效"
            finish()
            return
        }
        do {
            try writePNG(cropped, to: URL(fileURLWithPath: request.outputPath))
            completedPath = request.outputPath
            completedWidth = cropped.width
            completedHeight = cropped.height
        } catch {
            errorMessage = error.localizedDescription
        }
        finish()
    }

    @MainActor
    private func beginScrollCapture(capture: DisplayCapture, selection: NSRect) {
        guard let captureSession else {
            fail("长截图会话尚未准备完成")
            return
        }
        let screenFrame = matchingScreen(for: capture.displayId)?.frame
            ?? NSScreen.main?.frame
            ?? NSRect(x: 0, y: 0, width: capture.logicalSize.width, height: capture.logicalSize.height)
        for window in windowsByDisplay.values {
            window.orderOut(nil)
        }
        let selectionScreenRect = NSRect(
            x: screenFrame.minX + selection.minX,
            y: screenFrame.maxY - selection.maxY,
            width: selection.width,
            height: selection.height
        )
        let targetApplication = application(under: selectionScreenRect)
            ?? previousApplication
        let controller = ScrollCaptureController(
            request: request,
            session: captureSession,
            displayId: capture.displayId,
            selection: selection,
            screenFrame: screenFrame,
            initialCapture: capture
        ) { [weak self] result in
            guard let self else { return }
            switch result {
            case .success(let output):
                self.completedPath = output.path
                self.completedWidth = output.width
                self.completedHeight = output.height
            case .failure(let error):
                self.errorMessage = error.localizedDescription
            }
            self.scrollCapture = nil
            self.finish()
        }
        scrollCapture = controller
        controller.start()
        targetApplication?.activate(options: [])
        previousApplication = nil
    }

    private func application(under selection: NSRect) -> NSRunningApplication? {
        guard selection.width > 0,
              selection.height > 0,
              let windows = CGWindowListCopyWindowInfo(
                [.optionOnScreenOnly, .excludeDesktopElements],
                kCGNullWindowID
              ) as? [[String: Any]] else {
            return nil
        }
        let primaryMaxY = NSScreen.screens.first?.frame.maxY ?? selection.maxY
        let center = NSPoint(
            x: selection.midX,
            y: primaryMaxY - selection.midY
        )
        let currentPid = ProcessInfo.processInfo.processIdentifier
        let ownBundleId = Bundle.main.bundleIdentifier
        for window in windows {
            guard let layer = window[kCGWindowLayer as String] as? Int,
                  layer == 0,
                  let pid = window[kCGWindowOwnerPID as String] as? Int32,
                  pid != currentPid,
                  let boundsDictionary = window[kCGWindowBounds as String] as? NSDictionary,
                  let bounds = CGRect(
                    dictionaryRepresentation: boundsDictionary as CFDictionary
                  ),
                  bounds.contains(center),
                  let application = NSRunningApplication(processIdentifier: pid),
                  application.bundleIdentifier != ownBundleId,
                  application.bundleIdentifier != "com.chenjianhui01.corgibox" else {
                continue
            }
            return application
        }
        return nil
    }

    private func cancel() {
        trace("selection cancelled")
        errorMessage = "截图已取消"
        finish()
    }

    private func finish() {
        guard !finished else { return }
        finished = true
        captureTask?.cancel()
        for window in windowsByDisplay.values {
            window.orderOut(nil)
            window.contentView = nil
            window.close()
        }
        windowsByDisplay.removeAll()
        viewsByDisplay.removeAll()
        ScreenCaptureSelectionCLI.emit(response())
        fflush(stdout)
        exit(0)
    }

    private func response() -> CaptureResponse {
        CaptureResponse(
            id: request.id,
            selectionPath: completedPath,
            width: completedWidth,
            height: completedHeight,
            error: errorMessage
        )
    }
}

@main
struct ScreenCaptureSelectionCLI {
    static func main() async {
        if CommandLine.arguments.count == 2,
           CommandLine.arguments[1] == "--self-test" {
            exit(ScrollCaptureSelfTest.run() ? 0 : 1)
        }
        guard CommandLine.arguments.count == 2 else {
            emitError(id: "unknown", message: "缺少请求 JSON")
            return
        }
        let request: CaptureRequest
        do {
            request = try JSONDecoder().decode(
                CaptureRequest.self,
                from: Data(CommandLine.arguments[1].utf8)
            )
        } catch {
            emitError(id: "unknown", message: error.localizedDescription)
            return
        }
        let startedAt = ProcessInfo.processInfo.systemUptime
        trace("capture start")
        let response = await MainActor.run {
            SelectionCoordinator(request: request).run(startedAt: startedAt)
        }
        emit(response)
    }

    static func emitError(id: String, message: String) {
        emit(
            CaptureResponse(
                id: id,
                selectionPath: nil,
                width: nil,
                height: nil,
                error: message
            )
        )
    }

    static func emit(_ response: CaptureResponse) {
        do {
            let data = try JSONEncoder().encode(response)
            FileHandle.standardOutput.write(data)
            FileHandle.standardOutput.write(Data([0x0A]))
        } catch {
            let fallback = #"{"id":"unknown","error":"响应序列化失败"}"#
            FileHandle.standardOutput.write(Data(fallback.utf8))
            FileHandle.standardOutput.write(Data([0x0A]))
        }
    }
}
