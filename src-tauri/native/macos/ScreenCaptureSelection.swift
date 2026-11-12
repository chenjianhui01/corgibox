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
    var result: [DisplayCapture] = []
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

        do {
            let image = try await SCScreenshotManager.captureImage(
                contentFilter: filter,
                configuration: configuration
            )
            result.append(
                DisplayCapture(
                    displayId: display.displayID,
                    image: image,
                    logicalSize: screen.frame.size
                )
            )
        } catch {
            throw CaptureFailure.screen(error.localizedDescription)
        }
    }
    guard !result.isEmpty else {
        throw CaptureFailure.screen("没有找到可截图的显示器")
    }
    return result
}

final class SelectionWindow: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

final class SelectionView: NSView {
    private var capture: DisplayCapture?
    private var image: NSImage?
    private let onComplete: (DisplayCapture, NSRect) -> Void
    private let onCancel: () -> Void
    private var anchor: NSPoint?
    private(set) var selection: NSRect?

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
        }
    }

    override func mouseDown(with event: NSEvent) {
        guard capture != nil else { return }
        window?.makeKey()
        let point = convert(event.locationInWindow, from: nil)
        anchor = point
        selection = NSRect(origin: point, size: .zero)
        needsDisplay = true
    }

    override func mouseDragged(with event: NSEvent) {
        guard capture != nil, let anchor else { return }
        let point = convert(event.locationInWindow, from: nil)
        selection = NSRect(
            x: min(anchor.x, point.x),
            y: min(anchor.y, point.y),
            width: abs(point.x - anchor.x),
            height: abs(point.y - anchor.y)
        )
        needsDisplay = true
    }

    override func mouseUp(with event: NSEvent) {
        guard let capture, let selection, selection.width >= 2, selection.height >= 2 else {
            self.selection = nil
            anchor = nil
            needsDisplay = true
            return
        }
        onComplete(capture, selection)
    }

    override func rightMouseDown(with event: NSEvent) {
        onCancel()
    }

    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 {
            onCancel()
        } else {
            super.keyDown(with: event)
        }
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
