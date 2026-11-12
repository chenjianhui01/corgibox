import AppKit
import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

struct CaptureRequest: Decodable {
    let id: String
    let outputPath: String
    let excludeBundleId: String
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

@MainActor
func captureDisplays(request: CaptureRequest) async throws -> [DisplayCapture] {
    let content: SCShareableContent
    do {
        content = try await SCShareableContent.excludingDesktopWindows(
            false,
            onScreenWindowsOnly: true
        )
    } catch {
        throw CaptureFailure.screen(error.localizedDescription)
    }

    let excluded = content.applications.filter {
        $0.bundleIdentifier == request.excludeBundleId
    }
    let displayOrder = Dictionary(
        uniqueKeysWithValues: content.displays.enumerated().map {
            ($0.element.displayID, $0.offset)
        }
    )
    var plans: [DisplayCapturePlan] = []
    for display in content.displays {
        guard let screen = matchingScreen(for: display.displayID) else {
            continue
        }
        let filter = SCContentFilter(
            display: display,
            excludingApplications: excluded,
            exceptingWindows: []
        )
        let scale = screen.backingScaleFactor
        let configuration = SCStreamConfiguration()
        configuration.width = Int((screen.frame.width * scale).rounded())
        configuration.height = Int((screen.frame.height * scale).rounded())
        configuration.showsCursor = false
        configuration.capturesAudio = false
        configuration.scalesToFit = false
        configuration.captureResolution = .best
        plans.append(
            DisplayCapturePlan(
                displayId: display.displayID,
                filter: filter,
                configuration: configuration,
                logicalSize: screen.frame.size
            )
        )
    }

    // Keep multi-display startup close to the slowest display instead of the sum.
    let captures = try await withThrowingTaskGroup(of: DisplayCapture.self) { group in
        for plan in plans {
            group.addTask {
                do {
                    let image = try await SCScreenshotManager.captureImage(
                        contentFilter: plan.filter,
                        configuration: plan.configuration
                    )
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

        var result: [DisplayCapture] = []
        for try await capture in group {
            result.append(capture)
        }
        return result.sorted {
            (displayOrder[$0.displayId] ?? Int.max) <
                (displayOrder[$1.displayId] ?? Int.max)
        }
    }
    guard !captures.isEmpty else {
        throw CaptureFailure.screen("没有找到可截图的显示器")
    }
    return captures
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

        if image != nil, let selection, selection.width > 0, selection.height > 0 {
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

            drawSizeLabel(for: selection)
        }
    }

    override func mouseDown(with event: NSEvent) {
        guard let capture else { return }
        window?.makeKey()
        window?.makeFirstResponder(self)
        let point = clamped(convert(event.locationInWindow, from: nil))

        if let selection {
            if event.clickCount >= 2, selection.contains(point) {
                onComplete(capture, selection)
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
        selection = NSRect(origin: point, size: .zero)
        needsDisplay = true
    }

    override func mouseDragged(with event: NSEvent) {
        guard capture != nil, let interaction else { return }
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
        guard let capture, let selection,
              selection.width >= minimumSelectionSize,
              selection.height >= minimumSelectionSize else {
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

@MainActor
final class SelectionCoordinator {
    private let request: CaptureRequest
    private let captures: [DisplayCapture]
    private var windows: [SelectionWindow] = []
    private var views: [SelectionView] = []
    private var completedPath: String?
    private var completedWidth: Int?
    private var completedHeight: Int?
    private var cancelled = false
    private var errorMessage: String?
    private var finished = false

    init(request: CaptureRequest, captures: [DisplayCapture]) {
        self.request = request
        self.captures = captures
    }

    func run() -> CaptureResponse {
        let application = NSApplication.shared
        application.setActivationPolicy(.accessory)
        application.finishLaunching()
        for capture in captures {
            guard let screen = matchingScreen(for: capture.displayId) else {
                continue
            }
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
            view.install(capture)
            window.contentView = view
            window.makeFirstResponder(view)
            windows.append(window)
            views.append(view)
        }

        application.activate(ignoringOtherApps: true)
        for window in windows {
            window.orderFrontRegardless()
        }
        trace("dim overlays shown")
        let cursor = NSEvent.mouseLocation
        (windows.first { $0.frame.contains(cursor) } ?? windows.first)?
            .makeKeyAndOrderFront(nil as Any?)
        trace("frozen overlays shown displays=\(windows.count)")

        application.run()
        return CaptureResponse(
            id: request.id,
            selectionPath: completedPath,
            width: completedWidth,
            height: completedHeight,
            error: errorMessage
        )
    }

    private func complete(capture: DisplayCapture, selection: NSRect) {
        guard !finished else { return }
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

    private func cancel() {
        trace("selection cancelled")
        errorMessage = "截图已取消"
        finish()
    }

    private func finish() {
        guard !finished else { return }
        finished = true
        for window in windows {
            window.orderOut(nil)
            window.contentView = nil
            window.close()
        }
        windows.removeAll()
        views.removeAll()
        NSApplication.shared.stop(nil)
    }
}

@main
struct ScreenCaptureSelectionCLI {
    static func main() async {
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
        do {
            trace("capture start")
            let captures = try await captureDisplays(request: request)
            trace("capture complete displays=\(captures.count)")
            let response = await MainActor.run {
                SelectionCoordinator(request: request, captures: captures).run()
            }
            emit(response)
        } catch {
            trace("capture failed: \(error.localizedDescription)")
            emitError(id: request.id, message: error.localizedDescription)
        }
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
