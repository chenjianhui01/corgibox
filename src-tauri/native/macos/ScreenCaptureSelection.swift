import AppKit
import Carbon.HIToolbox
import CoreGraphics
import CoreImage
import Darwin
import Foundation
import ImageIO
import QuartzCore
import ScreenCaptureKit
import UniformTypeIdentifiers

struct CaptureRequest: Decodable {
    let id: String
    let outputPath: String
    let mode: String?
    let startedAtMs: Double?
}

struct CaptureResponse: Encodable {
    let id: String
    let selectionPath: String?
    let width: Int?
    let height: Int?
    let selectionX: Double?
    let selectionY: Double?
    let selectionWidth: Double?
    let selectionHeight: Double?
    let screenVisibleTop: Double?
    let screenVisibleBottom: Double?
    let action: String?
    let error: String?
    let overlayHeld: Bool?
    var parts: [ScrollPart]? = nil
    var cancelled: Bool? = nil
}

struct FreezePreviewRequest: Decodable {
    let id: String
    let outputDir: String
    let command: String?
    let displayId: UInt32?
    let crop: PixelRegion?
    let outputPath: String?
}

struct PixelRegion: Decodable {
    let x, y, width, height: Int
}

struct ScrollRegionRequest: Decodable {
    let id: String
    let outputPath: String
    let displayId: UInt32
    let selectionX: Double
    let selectionY: Double
    let selectionWidth: Double
    let selectionHeight: Double
}

struct FreezePreviewDisplay: Encodable {
    let displayId: UInt32
    let imagePath: String
    let previewPath: String
    let logicalWidth: Double
    let logicalHeight: Double
    let scale: Double
    let positionX: Double
    let positionY: Double
    let appKitX: Double
    let appKitY: Double
    let appKitWidth: Double
    let appKitHeight: Double
    var pixelWidth: Int?
    var pixelHeight: Int?
}

struct FreezePreviewResponse: Encodable {
    let id: String
    let displays: [FreezePreviewDisplay]
    let preferredDisplayId: UInt32?
    let durationMs: Int
    let ready: Bool
    let screenDurationMs: Int?
    let captureDurationMs: Int?
    let writeDurationMs: Int?
    let error: String?
    var sample: Data?
}

enum SelectionAction: String, Encodable {
    case annotate
    case copy
    case save
    case pin
    case ocr
    case translate
    case longCapture = "long"
    case close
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

struct DisplayScreenInfo: Equatable {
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

func applicationUnderScreenRect(_ selection: NSRect) -> NSRunningApplication? {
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

func topLeftScreenRect(_ cocoaRect: NSRect, mainScreenHeight: CGFloat) -> NSRect {
    NSRect(
        x: cocoaRect.minX,
        y: mainScreenHeight - cocoaRect.maxY,
        width: cocoaRect.width,
        height: cocoaRect.height
    )
}

func mainScreenLogicalHeight() -> CGFloat {
    matchingScreen(for: CGMainDisplayID())?.frame.height
        ?? NSScreen.screens.first?.frame.height
        ?? 0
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

// CIContext 可跨屏复用，禁用中间图像缓存。预览保持屏幕分辨率和 ICC 信息。
private let previewContext = CIContext(options: [
    .cacheIntermediates: false, .workingColorSpace: NSNull()
])

func writePreviewJPEG(_ image: CGImage, to url: URL) throws {
    if let space = image.colorSpace, space.model == .rgb {
        do {
            try previewContext.writeJPEGRepresentation(
                of: CIImage(cgImage: image), to: url, colorSpace: space,
                options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.9]
            )
            return
        } catch {
            // 某些显示器配置可能不被 Core Image 接受，保留 ImageIO 路径。
            try? FileManager.default.removeItem(at: url)
        }
    }
    guard let destination = CGImageDestinationCreateWithURL(
        url as CFURL,
        UTType.jpeg.identifier as CFString,
        1,
        nil
    ) else {
        throw CaptureFailure.image("无法创建冻结预览文件")
    }
    CGImageDestinationAddImage(
        destination,
        image,
        [
            kCGImageDestinationLossyCompressionQuality: 0.9,
        ] as CFDictionary
    )
    guard CGImageDestinationFinalize(destination) else {
        throw CaptureFailure.image("无法写入冻结预览文件")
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

        let plansStarted = ProcessInfo.processInfo.systemUptime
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
            let filterStarted = ProcessInfo.processInfo.systemUptime
            let filter = SCContentFilter(
                display: display,
                excludingApplications: excludedApplications,
                exceptingWindows: []
            )
            traceTiming("display-filter-ready display=\(display.displayID)", since: filterStarted)
            let configurationStarted = ProcessInfo.processInfo.systemUptime
            let configuration = SCStreamConfiguration()
            configuration.width = Int((screen.logicalSize.width * screen.scale).rounded())
            configuration.height = Int((screen.logicalSize.height * screen.scale).rounded())
            configuration.showsCursor = false
            configuration.capturesAudio = false
            configuration.scalesToFit = false
            configuration.captureResolution = .best
            traceTiming(
                "display-configuration-ready display=\(display.displayID)",
                since: configurationStarted
            )
            nextPlans[display.displayID] = DisplayCapturePlan(
                displayId: display.displayID,
                filter: filter,
                configuration: configuration,
                logicalSize: screen.logicalSize
            )
        }
        traceTiming(
            "capture-plans-ready displays=\(nextPlans.count)",
            since: plansStarted
        )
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

    // 长截图使用显示器局部逻辑坐标。只在系统拒绝局部捕获或返回尺寸异常时回退。
    func captureRegion(displayId: CGDirectDisplayID, selection: CGRect) async throws -> CGImage {
        guard let plan = plans[displayId] else { throw CaptureFailure.screen("显示器已断开") }
        let sx = CGFloat(plan.configuration.width) / plan.logicalSize.width
        let sy = CGFloat(plan.configuration.height) / plan.logicalSize.height
        let pixels = selection.applying(CGAffineTransform(scaleX: sx, y: sy)).integral.intersection(
            CGRect(x: 0, y: 0, width: plan.configuration.width, height: plan.configuration.height))
        guard !pixels.isEmpty else { throw CaptureFailure.screen("长截图选区无效") }
        let config = SCStreamConfiguration()
        config.sourceRect = pixels.applying(CGAffineTransform(scaleX: 1 / sx, y: 1 / sy))
        config.width = Int(pixels.width)
        config.height = Int(pixels.height)
        config.showsCursor = false
        config.scalesToFit = false
        config.captureResolution = .best
        if let region = try? await SCScreenshotManager.captureImage(contentFilter: plan.filter, configuration: config),
           region.width == config.width, region.height == config.height { return region }
        let full = try await capture(displayId: displayId)
        guard let cropped = full.image.cropping(to: pixels) else { throw CaptureFailure.screen("无法裁剪长截图画面") }
        return cropped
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

private final class SelectionToolbarButton: NSButton {
    var hoverText = ""
    private(set) var hovered = false

    func setHovered(_ hovered: Bool) {
        guard self.hovered != hovered else { return }
        self.hovered = hovered
        layer?.backgroundColor = hovered
            ? NSColor.systemOrange.withAlphaComponent(0.24).cgColor
            : NSColor.clear.cgColor
        layer?.borderWidth = hovered ? 1 : 0
        layer?.borderColor = NSColor.systemOrange.withAlphaComponent(0.55).cgColor
        contentTintColor = hovered ? .systemOrange : .labelColor
    }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool {
        true
    }

    override func resetCursorRects() {
        addCursorRect(bounds, cursor: .pointingHand)
    }

    override func highlight(_ flag: Bool) {
        super.highlight(flag)
        layer?.backgroundColor = (flag || hovered)
            ? NSColor.systemOrange.withAlphaComponent(flag ? 0.34 : 0.24).cgColor
            : NSColor.clear.cgColor
    }
}

private final class SelectionActionBar: NSVisualEffectView {
    static let height: CGFloat = 52

    private let buttonSize: CGFloat = 40
    private let horizontalPadding: CGFloat = 8
    private let buttonSpacing: CGFloat = 5
    private let actions: [(SelectionAction, String, String)] = [
        (.annotate, "pencil.and.outline", "标注"),
        (.copy, "doc.on.doc", "复制"),
        (.save, "square.and.arrow.down", "另存为"),
        (.pin, "pin", "贴图"),
        (.ocr, "text.viewfinder", "OCR 识别文字"),
        (.translate, "character.bubble", "识别并翻译"),
        (.longCapture, "arrow.down.doc", "长截图"),
        (.close, "xmark", "关闭"),
    ]

    var onAction: ((SelectionAction) -> Void)?
    var onClose: (() -> Void)?
    var onHoverLabel: ((String?, NSRect) -> Void)?

    private var hoverTrackingArea: NSTrackingArea?
    private weak var hoveredButton: SelectionToolbarButton?
    private var mouseMonitor: Any?

    init() {
        let buttonCount = 8
        let width =
            horizontalPadding * 2 +
            CGFloat(buttonCount) * buttonSize +
            CGFloat(buttonCount - 1) * buttonSpacing
        super.init(frame: NSRect(x: 0, y: 0, width: width, height: Self.height))
        material = .hudWindow
        blendingMode = .withinWindow
        state = .active
        wantsLayer = true
        layer?.cornerRadius = 8
        layer?.masksToBounds = true
        layer?.borderWidth = 1
        layer?.borderColor = NSColor.white.withAlphaComponent(0.16).cgColor

        for (index, item) in actions.enumerated() {
            let (action, symbol, label) = item
            let button = SelectionToolbarButton(title: "", target: self, action: #selector(handleButton))
            button.identifier = NSUserInterfaceItemIdentifier(action.rawValue)
            let symbolConfiguration = NSImage.SymbolConfiguration(
                pointSize: 17,
                weight: .medium
            )
            button.image = NSImage(
                systemSymbolName: symbol,
                accessibilityDescription: label
            )?.withSymbolConfiguration(symbolConfiguration)
            button.image?.isTemplate = true
            button.imageScaling = .scaleProportionallyDown
            button.imagePosition = .imageOnly
            button.bezelStyle = .texturedRounded
            button.isBordered = false
            button.controlSize = .small
            button.hoverText = label
            button.setAccessibilityLabel(label)
            button.wantsLayer = true
            button.layer?.cornerRadius = 7
            button.layer?.backgroundColor = NSColor.clear.cgColor
            button.contentTintColor = .labelColor
            button.frame = NSRect(
                x: horizontalPadding + CGFloat(index) * (buttonSize + buttonSpacing),
                y: (Self.height - buttonSize) / 2,
                width: buttonSize,
                height: buttonSize
            )
            addSubview(button)
        }
        isHidden = true
    }

    required init?(coder: NSCoder) {
        nil
    }

    deinit {
        stopMouseMonitor()
    }

    override func resetCursorRects() {
        addCursorRect(bounds, cursor: .arrow)
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let hoverTrackingArea {
            removeTrackingArea(hoverTrackingArea)
        }
        let trackingArea = NSTrackingArea(
            rect: bounds,
            options: [
                .mouseEnteredAndExited,
                .mouseMoved,
                .activeAlways,
                .inVisibleRect,
            ],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(trackingArea)
        hoverTrackingArea = trackingArea
    }

    override func mouseEntered(with event: NSEvent) {
        updateHover(at: convert(event.locationInWindow, from: nil))
        super.mouseEntered(with: event)
    }

    override func mouseMoved(with event: NSEvent) {
        updateHover(at: convert(event.locationInWindow, from: nil))
        super.mouseMoved(with: event)
    }

    override func mouseExited(with event: NSEvent) {
        updateHover(at: nil)
        super.mouseExited(with: event)
    }

    func show(anchor selection: NSRect, safeBounds: NSRect) {
        let gap: CGFloat = 8
        let edgeGap: CGFloat = 8
        let size = frame.size
        var x = selection.minX
        var y = selection.maxY + gap

        if y + size.height > safeBounds.maxY - edgeGap {
            y = selection.minY - size.height - gap
        }
        if y < safeBounds.minY + edgeGap {
            if selection.height >= size.height + edgeGap * 3 {
                y = min(
                    selection.maxY - size.height - edgeGap,
                    safeBounds.maxY - size.height - edgeGap
                )
            } else {
                y = safeBounds.minY + edgeGap
            }
        }

        x = min(x, safeBounds.maxX - size.width - edgeGap)
        x = max(x, safeBounds.minX + edgeGap)
        y = min(y, safeBounds.maxY - size.height - edgeGap)
        y = max(y, safeBounds.minY + edgeGap)
        setFrameOrigin(NSPoint(x: x, y: y))
        isHidden = false
        window?.invalidateCursorRects(for: self)
        subviews.forEach { window?.invalidateCursorRects(for: $0) }
        startMouseMonitor()
        updateHoverFromCurrentMouseLocation()
    }

    func hide() {
        stopMouseMonitor()
        updateHover(at: nil)
        onHoverLabel?(nil, .zero)
        isHidden = true
    }

    func selfTest() -> Bool {
        let converted = topLeftScreenRect(
            NSRect(x: 100, y: 780, width: 300, height: 200),
            mainScreenHeight: 1080
        )
        guard converted.minX == 100,
              converted.minY == 100,
              converted.width == 300,
              converted.height == 200 else {
            return false
        }

        let buttons = subviews.compactMap { $0 as? SelectionToolbarButton }
        guard buttons.count == actions.count,
              buttons.allSatisfy({
                  $0.image != nil &&
                      !$0.hoverText.isEmpty &&
                      $0.frame.width >= 40 &&
                      $0.frame.height >= 40
              }) else {
            return false
        }

        var selectedAction: SelectionAction?
        onAction = { selectedAction = $0 }
        buttons[1].performClick(nil)
        guard selectedAction == .copy else {
            return false
        }

        var closeRequested = false
        onClose = { closeRequested = true }
        buttons[7].performClick(nil)
        guard closeRequested else {
            return false
        }

        var hoveredLabel: String?
        onHoverLabel = { label, _ in hoveredLabel = label }
        updateHover(at: NSPoint(x: buttons[1].frame.midX, y: buttons[1].frame.midY))
        guard buttons[1].hovered,
              hoveredLabel == buttons[1].hoverText,
              buttons[1].layer?.backgroundColor != NSColor.clear.cgColor else {
            return false
        }
        updateHover(at: nil)

        let safeBounds = NSRect(x: 0, y: 24, width: 900, height: 700)
        show(
            anchor: NSRect(x: 20, y: 650, width: 200, height: 60),
            safeBounds: safeBounds
        )
        guard !isHidden,
              frame.minX >= safeBounds.minX + 8,
              frame.maxX <= safeBounds.maxX - 8,
              frame.minY >= safeBounds.minY + 8,
              frame.maxY <= safeBounds.maxY - 8 else {
            return false
        }

        show(
            anchor: NSRect(x: 860, y: 40, width: 30, height: 20),
            safeBounds: safeBounds
        )
        return !isHidden &&
            frame.minX >= safeBounds.minX + 8 &&
            frame.maxX <= safeBounds.maxX - 8 &&
            frame.minY >= safeBounds.minY + 8 &&
            frame.maxY <= safeBounds.maxY - 8
    }

    @objc private func handleButton(_ sender: NSButton) {
        guard let identifier = sender.identifier?.rawValue else { return }
        guard let action = SelectionAction(rawValue: identifier) else { return }
        if action == .close {
            onClose?()
            return
        }
        onAction?(action)
    }

    private func updateHover(at point: NSPoint?) {
        let button = point.flatMap { point in
            subviews
                .compactMap { $0 as? SelectionToolbarButton }
                .first { $0.frame.contains(point) }
        }
        if button !== hoveredButton {
            hoveredButton?.setHovered(false)
            hoveredButton = button
            button?.setHovered(true)
        }
        guard let button, !button.hoverText.isEmpty else {
            onHoverLabel?(nil, .zero)
            return
        }
        let buttonFrame = convert(button.frame, to: superview)
        onHoverLabel?(button.hoverText, buttonFrame)
    }

    private func startMouseMonitor() {
        guard mouseMonitor == nil else { return }
        mouseMonitor = NSEvent.addLocalMonitorForEvents(
            matching: [.mouseMoved, .leftMouseDragged]
        ) { [weak self] event in
            guard let self,
                  !self.isHidden,
                  event.window === self.window else {
                return event
            }
            self.updateHover(at: self.convert(event.locationInWindow, from: nil))
            return event
        }
    }

    private func stopMouseMonitor() {
        if let mouseMonitor {
            NSEvent.removeMonitor(mouseMonitor)
            self.mouseMonitor = nil
        }
    }

    private func updateHoverFromCurrentMouseLocation() {
        guard let window else { return }
        let windowPoint = window.convertPoint(fromScreen: NSEvent.mouseLocation)
        updateHover(at: convert(windowPoint, from: nil))
    }
}

private final class SelectionHoverLabel: NSView {
    private var labelText = ""

    override var isFlipped: Bool { true }

    init() {
        super.init(frame: .zero)
        wantsLayer = true
        layer?.backgroundColor = NSColor.black.withAlphaComponent(0.82).cgColor
        layer?.cornerRadius = 6
        layer?.borderWidth = 1
        layer?.borderColor = NSColor.white.withAlphaComponent(0.14).cgColor
        isHidden = true
    }

    required init?(coder: NSCoder) {
        nil
    }

    func show(text: String, anchor: NSRect, safeBounds: NSRect) {
        labelText = text
        let attributes: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 12, weight: .medium),
            .foregroundColor: NSColor.white,
        ]
        let textSize = (text as NSString).size(withAttributes: attributes)
        let size = NSSize(width: ceil(textSize.width) + 18, height: 26)
        var origin = NSPoint(
            x: anchor.midX - size.width / 2,
            y: anchor.maxY + 6
        )
        if origin.y + size.height > safeBounds.maxY - 6 {
            origin.y = anchor.minY - size.height - 6
        }
        origin.x = min(
            max(safeBounds.minX + 6, origin.x),
            safeBounds.maxX - size.width - 6
        )
        origin.y = min(
            max(safeBounds.minY + 6, origin.y),
            safeBounds.maxY - size.height - 6
        )
        frame = NSRect(origin: origin, size: size)
        needsDisplay = true
        isHidden = false
    }

    func hide() {
        isHidden = true
    }

    override func draw(_ dirtyRect: NSRect) {
        super.draw(dirtyRect)
        let attributes: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 12, weight: .medium),
            .foregroundColor: NSColor.white,
        ]
        let textSize = (labelText as NSString).size(withAttributes: attributes)
        let origin = NSPoint(
            x: (bounds.width - textSize.width) / 2,
            y: (bounds.height - textSize.height) / 2
        )
        (labelText as NSString).draw(at: origin, withAttributes: attributes)
    }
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
    private var image: CGImage?
    private let onComplete: (DisplayCapture, NSRect, SelectionAction) -> Void
    private let onCancel: () -> Void
    private let onActivate: () -> Void
    private let actionBar: SelectionActionBar
    private let hoverLabel: SelectionHoverLabel
    private let visualContainer = CALayer()
    private let imageLayer = CALayer()
    private let shadeLayer = CAShapeLayer()
    private let selectionBorderLayer = CAShapeLayer()
    private let handlesLayer = CAShapeLayer()
    private let sizeBackgroundLayer = CALayer()
    private let sizeTextLayer = CATextLayer()
    private let showsActionBar: Bool
    private let safeBounds: NSRect
    private var interaction: Interaction?
    private(set) var selection: NSRect?
    private var pendingCompletion = false
    private var pendingAction: SelectionAction = .annotate
    private var closeRequested = false
    private let minimumSelectionSize: CGFloat = 4
    private let handleRadius: CGFloat = 4

    init(
        safeBounds: NSRect,
        showsActionBar: Bool,
        onComplete: @escaping (DisplayCapture, NSRect, SelectionAction) -> Void,
        onCancel: @escaping () -> Void,
        onActivate: @escaping () -> Void
    ) {
        self.safeBounds = safeBounds
        self.showsActionBar = showsActionBar
        self.onComplete = onComplete
        self.onCancel = onCancel
        self.onActivate = onActivate
        self.actionBar = SelectionActionBar()
        self.hoverLabel = SelectionHoverLabel()
        super.init(frame: .zero)
        wantsLayer = true
        layer?.masksToBounds = true
        visualContainer.masksToBounds = true
        imageLayer.contentsGravity = .resize
        imageLayer.masksToBounds = true
        shadeLayer.fillColor = NSColor(calibratedWhite: 0, alpha: 0.5).cgColor
        shadeLayer.fillRule = .evenOdd
        selectionBorderLayer.fillColor = NSColor.clear.cgColor
        selectionBorderLayer.strokeColor = NSColor(
            calibratedRed: 0.94,
            green: 0.64,
            blue: 0.36,
            alpha: 1
        ).cgColor
        selectionBorderLayer.lineWidth = 2
        handlesLayer.fillColor = NSColor.white.cgColor
        handlesLayer.strokeColor = NSColor.black.withAlphaComponent(0.35).cgColor
        handlesLayer.lineWidth = 1
        sizeBackgroundLayer.backgroundColor = NSColor.black.withAlphaComponent(0.72).cgColor
        sizeBackgroundLayer.cornerRadius = 4
        sizeTextLayer.font = NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .medium)
        sizeTextLayer.fontSize = 11
        sizeTextLayer.foregroundColor = NSColor.white.cgColor
        sizeTextLayer.alignmentMode = .center
        sizeTextLayer.isWrapped = false
        sizeTextLayer.truncationMode = .none
        visualContainer.addSublayer(imageLayer)
        visualContainer.addSublayer(shadeLayer)
        visualContainer.addSublayer(selectionBorderLayer)
        visualContainer.addSublayer(handlesLayer)
        visualContainer.addSublayer(sizeBackgroundLayer)
        visualContainer.addSublayer(sizeTextLayer)
        layer?.addSublayer(visualContainer)
        hiddenSizeLayers()
        addSubview(actionBar)
        addSubview(hoverLabel)
        actionBar.onAction = { [weak self] action in
            self?.completeSelection(action: action)
        }
        actionBar.onClose = { [weak self] in self?.cancel() }
        actionBar.onHoverLabel = { [weak self] label, anchor in
            guard let self else { return }
            if let label {
                self.hoverLabel.show(
                    text: label,
                    anchor: anchor,
                    safeBounds: self.safeBounds
                )
            } else {
                self.hoverLabel.hide()
            }
        }
    }

    required init?(coder: NSCoder) {
        nil
    }

    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func layout() {
        super.layout()
        visualContainer.frame = bounds
        imageLayer.frame = bounds
        shadeLayer.frame = bounds
        selectionBorderLayer.frame = bounds
        handlesLayer.frame = bounds
        sizeTextLayer.contentsScale = window?.backingScaleFactor
            ?? matchingScreen(for: CGMainDisplayID())?.backingScaleFactor
            ?? 2
        updateCanvasLayers()
    }

    override func resetCursorRects() {
        addCursorRect(bounds, cursor: .crosshair)
    }

    func install(_ capture: DisplayCapture) {
        self.capture = capture
        image = capture.image
        imageLayer.contents = capture.image
        updateCanvasLayers()
        if pendingCompletion {
            pendingCompletion = false
            let action = pendingAction
            pendingAction = .annotate
            DispatchQueue.main.async { [weak self] in
                self?.completeSelection(action: action)
            }
        } else if let selection {
            showActionBar(for: selection)
        }
    }

    override func mouseDown(with event: NSEvent) {
        window?.makeKey()
        window?.makeFirstResponder(self)
        onActivate()
        let point = clamped(convert(event.locationInWindow, from: nil))

        if let selection {
            if event.clickCount >= 2, selection.contains(point) {
                completeSelection(action: .annotate)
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
        pendingAction = .annotate
        closeRequested = false
        actionBar.hide()
        hoverLabel.hide()
        selection = NSRect(origin: point, size: .zero)
        updateCanvasLayers()
    }

    override func mouseDragged(with event: NSEvent) {
        guard let interaction else { return }
        actionBar.hide()
        hoverLabel.hide()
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
        updateCanvasLayers()
    }

    override func mouseUp(with event: NSEvent) {
        let completedInteraction = interaction
        interaction = nil
        if let selection,
           selection.width < minimumSelectionSize || selection.height < minimumSelectionSize {
            self.selection = nil
            actionBar.hide()
        } else if case .drawing = completedInteraction {
            completeSelection(action: .annotate)
        } else if let selection, capture != nil {
            showActionBar(for: selection)
        }
        updateCanvasLayers()
    }

    override func rightMouseDown(with event: NSEvent) {
        actionBar.hide()
        hoverLabel.hide()
        onCancel()
    }

    override func keyDown(with event: NSEvent) {
        if event.modifierFlags.contains(.command),
           let key = event.charactersIgnoringModifiers?.lowercased() {
            switch key {
            case "c":
                completeSelection(action: .copy)
                return
            case "s":
                completeSelection(action: .save)
                return
            case "o":
                completeSelection(action: .ocr)
                return
            case "t":
                completeSelection(action: .translate)
                return
            default:
                break
            }
        }
        switch event.keyCode {
        case 53:
            onCancel()
        case 36, 76:
            completeSelection(action: .annotate)
        case 123, 124, 125, 126:
            moveSelection(with: event)
        default:
            super.keyDown(with: event)
        }
    }

    private func completeSelection(action: SelectionAction) {
        guard let selection,
              selection.width >= minimumSelectionSize,
              selection.height >= minimumSelectionSize else {
            return
        }
        guard let capture else {
            pendingAction = action
            pendingCompletion = true
            return
        }
        actionBar.hide()
        onComplete(capture, selection, action)
    }

    private func cancel() {
        closeRequested = true
        actionBar.hide()
        hoverLabel.hide()
        onCancel()
    }

    private func showActionBar(for selection: NSRect) {
        guard showsActionBar, !closeRequested else {
            actionBar.hide()
            return
        }
        actionBar.show(anchor: selection, safeBounds: safeBounds)
    }

    func hideActionBar() {
        actionBar.hide()
        hoverLabel.hide()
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
        updateCanvasLayers()
        showActionBar(for: self.selection ?? selection)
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

    private func updateCanvasLayers() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }

        let shadePath = CGMutablePath()
        shadePath.addRect(bounds)
        if let selection, selection.width > 0, selection.height > 0 {
            shadePath.addRect(selection)
        }
        shadeLayer.path = shadePath

        guard let selection, selection.width > 0, selection.height > 0 else {
            selectionBorderLayer.path = nil
            handlesLayer.path = nil
            hiddenSizeLayers()
            return
        }

        selectionBorderLayer.path = CGPath(rect: selection, transform: nil)
        let handlesPath = CGMutablePath()
        for (_, point) in handlePoints(for: selection) {
            handlesPath.addEllipse(in: CGRect(
                x: point.x - handleRadius,
                y: point.y - handleRadius,
                width: handleRadius * 2,
                height: handleRadius * 2
            ))
        }
        handlesLayer.path = handlesPath
        updateSizeLayers(for: selection)
    }

    private func updateSizeLayers(for selection: NSRect) {
        guard let image else {
            hiddenSizeLayers()
            return
        }
        let pixelWidth = Int((selection.width * CGFloat(image.width) / max(bounds.width, 1)).rounded())
        let pixelHeight = Int((selection.height * CGFloat(image.height) / max(bounds.height, 1)).rounded())
        let text = "\(pixelWidth) × \(pixelHeight)"
        let attributes: [NSAttributedString.Key: Any] = [
            .font: NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .medium),
        ]
        let textSize = (text as NSString).size(withAttributes: attributes)
        var origin = NSPoint(x: selection.minX, y: selection.minY - textSize.height - 10)
        if !actionBar.isHidden || origin.y < 4 {
            origin.y = selection.minY + 6
        }
        origin.x = min(max(4, origin.x), bounds.width - textSize.width - 16)
        let backgroundFrame = NSRect(
            x: origin.x - 6,
            y: origin.y - 4,
            width: textSize.width + 12,
            height: textSize.height + 8
        )
        sizeBackgroundLayer.frame = backgroundFrame
        sizeTextLayer.frame = NSRect(
            x: origin.x,
            y: origin.y - 1,
            width: textSize.width,
            height: textSize.height
        )
        sizeTextLayer.string = text
        sizeBackgroundLayer.isHidden = false
        sizeTextLayer.isHidden = false
    }

    private func hiddenSizeLayers() {
        sizeBackgroundLayer.isHidden = true
        sizeTextLayer.isHidden = true
    }
}

final class SelectionCoordinator {
    private let request: CaptureRequest
    private let onFinish: (CaptureResponse) -> Void
    private let onDismiss: () -> Void
    private let holdsOverlayForEditor: Bool
    private var windowsByDisplay: [CGDirectDisplayID: SelectionWindow] = [:]
    private var viewsByDisplay: [CGDirectDisplayID: SelectionView] = [:]
    private var captureTask: Task<Void, Never>?
    private var captureSession: ScreenCaptureSession?
    private var scrollCapture: ScrollCaptureController?
    private var previousApplication: NSRunningApplication?
    private var completedPath: String?
    private var completedWidth: Int?
    private var completedHeight: Int?
    private var completedScreenFrame: NSRect?
    private var completedScreenVisibleFrame: NSRect?
    private var completedAction: String?
    private var errorMessage: String?
    private var finished = false
    private var overlayDismissWorkItem: DispatchWorkItem?

    init(
        request: CaptureRequest,
        holdsOverlayForEditor: Bool = false,
        onFinish: @escaping (CaptureResponse) -> Void,
        onDismiss: @escaping () -> Void = {}
    ) {
        self.request = request
        self.holdsOverlayForEditor = holdsOverlayForEditor
        self.onFinish = onFinish
        self.onDismiss = onDismiss
    }

    var requestId: String {
        request.id
    }

    func start(startedAt: TimeInterval) {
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
        }
        guard !screenInfos.isEmpty else {
            errorMessage = "没有找到可截图的显示器"
            finish()
            return
        }

        let frontmostApplication = NSWorkspace.shared.frontmostApplication
        if frontmostApplication?.processIdentifier != ProcessInfo.processInfo.processIdentifier {
            previousApplication = frontmostApplication
        }
        let frontmostName = previousApplication?.localizedName ?? "unknown"
        trace("capture freeze preserving focus app=\(frontmostName)")
        let cursor = NSEvent.mouseLocation
        let preferredDisplayId = NSScreen.screens.first {
            NSMouseInRect(cursor, $0.frame, false)
        }.flatMap(screenNumber)
        startCapture(
            startedAt: startedAt,
            screens: screenInfos,
            preferredDisplayId: preferredDisplayId
        )
        createSelectionWindows(
            screens: screenInfos
        )
        guard !windowsByDisplay.isEmpty else {
            captureTask?.cancel()
            errorMessage = "没有找到可截图的显示器"
            finish()
            return
        }
        traceTiming(
            "selection-windows-created displays=\(windowsByDisplay.count)",
            since: startedAt
        )

    }

    private func createSelectionWindows(
        screens: [DisplayScreenInfo]
    ) {
        for screenInfo in screens {
            guard let screen = matchingScreen(for: screenInfo.displayId) else {
                continue
            }
            let displayId = screenInfo.displayId
            let windowStarted = ProcessInfo.processInfo.systemUptime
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

            let visibleFrame = screen.visibleFrame
            let safeBounds = NSRect(
                x: visibleFrame.minX - screen.frame.minX,
                y: screen.frame.maxY - visibleFrame.maxY,
                width: visibleFrame.width,
                height: visibleFrame.height
            )
            let view = SelectionView(
                safeBounds: safeBounds,
                showsActionBar: request.mode != "scroll",
                onComplete: { [self] capture, selection, action in
                    complete(capture: capture, selection: selection, action: action)
                },
                onCancel: { [self] in
                    cancel()
                },
                onActivate: { [self] in
                    for view in viewsByDisplay.values {
                        view.hideActionBar()
                    }
                }
            )
            view.frame = NSRect(origin: .zero, size: screen.frame.size)
            windowsByDisplay[displayId] = window
            viewsByDisplay[displayId] = view
            traceTiming(
                "selection-window-created display=\(displayId)",
                since: windowStarted
            )
        }
    }

    private func startCapture(
        startedAt: TimeInterval,
        screens: [DisplayScreenInfo],
        preferredDisplayId: CGDirectDisplayID?
    ) {
        traceTiming("capture-start-immediate", since: startedAt)
        trace("capture task scheduled")
        captureTask = Task.detached(priority: .userInitiated) { [weak self] in
            let activity = beginCaptureActivity()
            defer { ProcessInfo.processInfo.endActivity(activity) }
            do {
                guard let self else { return }
                traceTiming("capture-task-begin", since: startedAt)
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
                trace(
                    "capture-display-start active=\(activeDisplayId) displays=\(displayIds.count)"
                )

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
                performOnMain { [weak self] in
                    guard let self, !self.finished else { return }
                    self.revealFrozenOverlays(
                        startedAt: startedAt,
                        preferredDisplayId: preferredDisplayId
                    )
                }
            } catch {
                if Task.isCancelled { return }
                performOnMain { [weak self] in
                    self?.fail(error.localizedDescription)
                }
            }
        }
    }

    private func revealFrozenOverlays(
        startedAt: TimeInterval,
        preferredDisplayId: CGDirectDisplayID?
    ) {
        traceTiming("capture-freeze-ready", since: startedAt)
        for (displayId, window) in windowsByDisplay {
            guard let view = viewsByDisplay[displayId] else { continue }
            window.contentView = view
            window.makeFirstResponder(view)
        }
        traceTiming("selection-views-attached", since: startedAt)
        NSApplication.shared.activate(ignoringOtherApps: true)
        for window in windowsByDisplay.values {
            window.orderFrontRegardless()
        }
        traceTiming("dim overlays shown displays=\(windowsByDisplay.count)", since: startedAt)
        (preferredDisplayId.flatMap { windowsByDisplay[$0] } ?? windowsByDisplay.values.first)?
            .makeKeyAndOrderFront(nil as Any?)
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

    private func complete(
        capture: DisplayCapture,
        selection: NSRect,
        action: SelectionAction
    ) {
        guard !finished else { return }
        if request.mode == "scroll" || action == .longCapture {
            completedAction = SelectionAction.longCapture.rawValue
            MainActor.assumeIsolated {
                beginScrollCapture(capture: capture, selection: selection)
            }
            return
        }
        let image = capture.image
        let viewSize = capture.logicalSize
        if let screenFrame = matchingScreen(for: capture.displayId)?.frame {
            let mainHeight = mainScreenLogicalHeight()
            completedScreenFrame = topLeftScreenRect(
                NSRect(
                    x: screenFrame.minX + selection.minX,
                    y: screenFrame.maxY - selection.maxY,
                    width: selection.width,
                    height: selection.height
                ),
                mainScreenHeight: mainHeight
            )
            if let visibleFrame = matchingScreen(for: capture.displayId)?.visibleFrame {
                completedScreenVisibleFrame = topLeftScreenRect(
                    visibleFrame,
                    mainScreenHeight: mainHeight
                )
            }
        }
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
            completedAction = action.rawValue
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
        let targetApplication = applicationUnderScreenRect(selectionScreenRect)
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

    private func cancel() {
        trace("selection cancelled")
        errorMessage = "截图已取消"
        finish()
    }

    private func finish() {
        guard !finished else { return }
        finished = true
        captureTask?.cancel()
        let shouldHoldOverlay =
            holdsOverlayForEditor &&
            completedAction == SelectionAction.annotate.rawValue &&
            completedPath != nil &&
            !windowsByDisplay.isEmpty
        if shouldHoldOverlay {
            let workItem = DispatchWorkItem { [weak self] in
                self?.dismissHeldOverlay()
            }
            overlayDismissWorkItem = workItem
            DispatchQueue.main.asyncAfter(
                deadline: .now() + 8,
                execute: workItem
            )
            onFinish(response(overlayHeld: true))
            return
        }
        closeWindows()
        if completedPath == nil || completedAction == SelectionAction.copy.rawValue {
            previousApplication?.activate(options: [])
        }
        onFinish(response(overlayHeld: false))
    }

    func dismissHeldOverlay() {
        guard !windowsByDisplay.isEmpty else { return }
        overlayDismissWorkItem?.cancel()
        overlayDismissWorkItem = nil
        closeWindows()
        onDismiss()
    }

    private func closeWindows() {
        for window in windowsByDisplay.values {
            window.orderOut(nil)
            window.contentView = nil
            window.close()
        }
        windowsByDisplay.removeAll()
        viewsByDisplay.removeAll()
    }

    private func response(overlayHeld: Bool = false) -> CaptureResponse {
        CaptureResponse(
            id: request.id,
            selectionPath: completedPath,
            width: completedWidth,
            height: completedHeight,
            selectionX: completedScreenFrame.map { Double($0.minX) },
            selectionY: completedScreenFrame.map { Double($0.minY) },
            selectionWidth: completedScreenFrame.map { Double($0.width) },
            selectionHeight: completedScreenFrame.map { Double($0.height) },
            screenVisibleTop: completedScreenVisibleFrame.map { Double($0.minY) },
            screenVisibleBottom: completedScreenVisibleFrame.map { Double($0.maxY) },
            action: completedAction,
            error: errorMessage,
            overlayHeld: overlayHeld
        )
    }
}

// 预热服务常驻，但只在抓帧期间请求低延迟，空闲休眠由用户的保持唤醒设置决定。
private func beginCaptureActivity() -> NSObjectProtocol {
    ProcessInfo.processInfo.beginActivity(
        options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical],
        reason: "CorgiBox active screen capture"
    )
}

final class ResidentSelectionService {
    private var coordinator: SelectionCoordinator?
    private var inputBuffer = Data()
    private let inputQueue = DispatchQueue(label: "com.chenjianhui01.corgibox.selection-input")
    private var parentWatchdog: DispatchSourceTimer?

    init() {
        if let parentPid = ProcessInfo.processInfo.environment["CORGIBOX_PARENT_PID"]
            .flatMap(Int32.init) {
            let watchdog = DispatchSource.makeTimerSource(queue: inputQueue)
            watchdog.schedule(deadline: .now() + 1, repeating: 1)
            watchdog.setEventHandler {
                if getppid() != parentPid {
                    exit(0)
                }
            }
            watchdog.resume()
            parentWatchdog = watchdog
        }
        FileHandle.standardInput.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard let self else { return }
            if data.isEmpty {
                handle.readabilityHandler = nil
                performOnMain {
                    exit(0)
                }
                return
            }
            self.inputQueue.async {
                self.inputBuffer.append(data)
                self.consumeCompleteLines()
            }
        }
    }

    deinit {
        FileHandle.standardInput.readabilityHandler = nil
        parentWatchdog?.cancel()
    }

    private func consumeCompleteLines() {
        while let newline = inputBuffer.firstIndex(of: 0x0A) {
            let line = inputBuffer[..<newline]
            inputBuffer.removeSubrange(...newline)
            let payload = Data(line).filter { $0 != 0x0D }
            guard !payload.isEmpty else { continue }
            performOnMain { [weak self] in
                self?.handle(payload)
            }
        }
    }

    private func handle(_ payload: Data) {
        if let control = try? JSONDecoder().decode(ResidentControl.self, from: payload),
           control.command == "dismiss" {
            if coordinator?.requestId == control.id {
                coordinator?.dismissHeldOverlay()
                coordinator = nil
            }
            return
        }
        let request: CaptureRequest
        do {
            request = try JSONDecoder().decode(CaptureRequest.self, from: payload)
        } catch {
            ScreenCaptureSelectionCLI.emitError(
                id: "unknown",
                message: "截图请求格式无效：\(error.localizedDescription)"
            )
            return
        }
        guard coordinator == nil else {
            ScreenCaptureSelectionCLI.emitError(
                id: request.id,
                message: "已有截图选区正在进行"
            )
            return
        }

        ScreenCaptureSelectionCLI.logRequestEntry(request)
        let startedAt = ProcessInfo.processInfo.systemUptime
        let coordinator = SelectionCoordinator(
            request: request,
            holdsOverlayForEditor: true,
            onFinish: { [weak self] response in
                ScreenCaptureSelectionCLI.emit(response)
                if response.overlayHeld != true {
                    self?.coordinator = nil
                }
            },
            onDismiss: { [weak self] in
                self?.coordinator = nil
            }
        )
        self.coordinator = coordinator
        coordinator.start(startedAt: startedAt)
    }
}

// 坐标以冻结图左上角为原点。越界部分保留透明像素，鼠标始终对应取样块中心。
func sampleFrozenPixels(_ image: CGImage, _ region: PixelRegion) throws -> Data {
    guard (1...33).contains(region.width), (1...33).contains(region.height),
          (0..<image.width).contains(region.x), (0..<image.height).contains(region.y),
          let space = CGColorSpace(name: CGColorSpace.sRGB) else {
        throw CaptureFailure.image("取色区域无效")
    }
    let tile = CGRect(x: region.x - region.width / 2, y: region.y - region.height / 2,
                      width: region.width, height: region.height)
    let rect = tile.intersection(CGRect(x: 0, y: 0, width: image.width, height: image.height))
    guard let part = image.cropping(to: rect) else { throw CaptureFailure.image("取色区域无效") }
    var pixels = Data(count: region.width * region.height * 4)
    try pixels.withUnsafeMutableBytes { (bytes: UnsafeMutableRawBufferPointer) in
        guard let context = CGContext(data: bytes.baseAddress, width: region.width, height: region.height,
            bitsPerComponent: 8, bytesPerRow: region.width * 4, space: space,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue)
        else { throw CaptureFailure.image("无法创建取色画布") }
        context.interpolationQuality = .none
        context.draw(part, in: CGRect(x: rect.minX - tile.minX, y: tile.maxY - rect.maxY,
                                      width: rect.width, height: rect.height))
    }
    return pixels
}

private func testFrozenPixels() -> Bool {
    // 上红绿、下蓝白。验证原点、RGBA 通道顺序和边缘的透明填充。
    let pixels = Data([255, 0, 0, 255, 0, 255, 0, 255,
                       0, 0, 255, 255, 255, 255, 255, 255])
    guard let provider = CGDataProvider(data: pixels as CFData),
          let space = CGColorSpace(name: CGColorSpace.sRGB),
          let image = CGImage(width: 2, height: 2, bitsPerComponent: 8, bitsPerPixel: 32,
              bytesPerRow: 8, space: space,
              bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
              provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
    else { return false }
    for y in 0...1 {
        for x in 0...1 {
            let region = PixelRegion(x: x, y: y, width: 3, height: 3)
            guard let data = try? sampleFrozenPixels(image, region), data.count == 36 else { return false }
            let offset = (y * 2 + x) * 4
            guard data[16..<20] == pixels[offset..<(offset + 4)], data[x == 0 ? 15 : 23] == 0,
                  data[y == 0 ? 7 : 31] == 0 else { return false }
        }
    }
    return (try? sampleFrozenPixels(image, PixelRegion(x: 2, y: 1, width: 3, height: 3))) == nil
}

final class ResidentFreezeService {
    // 只保留一轮截图。所有读写都在主线程，旧会话的 release 不能影响新会话。
    private var frozen: (id: String, displays: [DisplayCapture])?

    private func handleFrameCommand(_ request: FreezePreviewRequest, startedAt: TimeInterval) throws {
        var sample: Data?
        if request.command == "sample" {
            guard frozen?.id == request.id, let region = request.crop,
                  let image = frozen?.displays.first(where: { $0.displayId == request.displayId })?.image
            else { throw CaptureFailure.image("冻结原图已失效") }
            sample = try autoreleasepool { try sampleFrozenPixels(image, region) }
        } else if request.command == "release" {
            if frozen?.id == request.id { frozen = nil }
        } else {
            guard request.command == "crop", frozen?.id == request.id,
                  let image = frozen?.displays.first(where: { $0.displayId == request.displayId })?.image,
                  let path = request.outputPath else {
                throw CaptureFailure.image("冻结原图已失效，请重新截图")
            }
            try autoreleasepool {
                let result: CGImage
                if let rect = request.crop {
                    guard rect.x >= 0, rect.y >= 0, rect.width > 0, rect.height > 0,
                          rect.x <= image.width - rect.width, rect.y <= image.height - rect.height,
                          let cropped = image.cropping(to: CGRect(
                            x: rect.x, y: rect.y, width: rect.width, height: rect.height
                          )) else {
                        throw CaptureFailure.image("冻结选区无效")
                    }
                    result = cropped
                } else {
                    // 仅在裁剪回退时写出这一块屏幕的完整原图。
                    result = image
                }
                try writePNG(result, to: URL(fileURLWithPath: path))
            }
        }
        ScreenCaptureSelectionCLI.emitFreezePreview(FreezePreviewResponse(
            id: request.id, displays: [], preferredDisplayId: nil,
            durationMs: Int((ProcessInfo.processInfo.systemUptime - startedAt) * 1000),
            ready: true, screenDurationMs: nil, captureDurationMs: nil, writeDurationMs: nil, error: nil,
            sample: sample
        ))
    }

    private var inputBuffer = Data()
    private let inputQueue = DispatchQueue(label: "com.chenjianhui01.corgibox.freeze-input")
    private var parentWatchdog: DispatchSourceTimer?
    private var processing = false
    private let pressure = DispatchSource.makeMemoryPressureSource(eventMask: [.normal, .warning, .critical], queue: .main)
    private let plans = FreezePlanCache()
    private var retainBudget = 256 * 1024 * 1024

    init() {
        if let parentPid = ProcessInfo.processInfo.environment["CORGIBOX_PARENT_PID"]
            .flatMap(Int32.init) {
            let watchdog = DispatchSource.makeTimerSource(queue: inputQueue)
            watchdog.schedule(deadline: .now() + 1, repeating: 1)
            watchdog.setEventHandler {
                if getppid() != parentPid {
                    exit(0)
                }
            }
            watchdog.resume()
            parentWatchdog = watchdog
        }
        // 只用合成色块预热编码器，直到用户触发快捷键才读取桌面。
        DispatchQueue.global(qos: .utility).async {
            autoreleasepool {
                let tile = CIImage(color: .black).cropped(to: CGRect(x: 0, y: 0, width: 32, height: 32))
                _ = previewContext.jpegRepresentation(of: tile, colorSpace: CGColorSpaceCreateDeviceRGB())
            }
        }
        pressure.setEventHandler { [weak self] in
            guard let self else { return }
            // 只调整下一次抓帧。不能在取色或裁剪期间释放当前会话。
            previewContext.clearCaches()
            Task { @MainActor in self.plans.clear() }
            self.retainBudget = self.pressure.data.contains(.normal) ? 256 * 1024 * 1024 : 0
        }
        pressure.resume()
        FileHandle.standardInput.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard let self else { return }
            if data.isEmpty {
                handle.readabilityHandler = nil
                performOnMain {
                    exit(0)
                }
                return
            }
            self.inputQueue.async {
                self.inputBuffer.append(data)
                self.consumeCompleteLines()
            }
        }
    }

    deinit {
        FileHandle.standardInput.readabilityHandler = nil
        pressure.cancel()
        parentWatchdog?.cancel()
    }

    private func consumeCompleteLines() {
        while let newline = inputBuffer.firstIndex(of: 0x0A) {
            let line = inputBuffer[..<newline]
            inputBuffer.removeSubrange(...newline)
            let payload = Data(line).filter { $0 != 0x0D }
            guard !payload.isEmpty else { continue }
            performOnMain { [weak self] in
                self?.handle(payload)
            }
        }
    }

    private func handle(_ payload: Data) {
        let request: FreezePreviewRequest
        do {
            request = try JSONDecoder().decode(FreezePreviewRequest.self, from: payload)
        } catch {
            emitError(id: "unknown", startedAt: ProcessInfo.processInfo.systemUptime, error: error)
            return
        }
        guard !processing else {
            emitError(
                id: request.id,
                startedAt: ProcessInfo.processInfo.systemUptime,
                message: "已有冻结抓帧正在进行"
            )
            return
        }

        let startedAt = ProcessInfo.processInfo.systemUptime
        if let command = request.command, command != "retain" {
            do {
                try handleFrameCommand(request, startedAt: startedAt)
            } catch {
                emitError(id: request.id, startedAt: startedAt, error: error)
            }
            return
        }
        frozen = nil
        processing = true
        Task { @MainActor [weak self] in
            guard let self else { return }
            defer { self.processing = false }
            let activity = beginCaptureActivity()
            defer { ProcessInfo.processInfo.endActivity(activity) }
            do {
                let response = try await captureFreezePreview(request, startedAt: startedAt, retainBudget: self.retainBudget, plans: self.plans) { captures in
                    self.frozen = (request.id, captures)
                }
                ScreenCaptureSelectionCLI.emitFreezePreview(response)
            } catch {
                self.emitError(id: request.id, startedAt: startedAt, error: error)
            }
        }
    }

    private func emitError(id: String, startedAt: TimeInterval, error: Error) {
        emitError(id: id, startedAt: startedAt, message: error.localizedDescription)
    }

    private func emitError(id: String, startedAt: TimeInterval, message: String) {
        ScreenCaptureSelectionCLI.emitFreezePreview(
            FreezePreviewResponse(
                id: id,
                displays: [],
                preferredDisplayId: nil,
                durationMs: Int((ProcessInfo.processInfo.systemUptime - startedAt) * 1000),
                ready: false,
                screenDurationMs: nil,
                captureDurationMs: nil,
                writeDurationMs: nil,
                error: message
            )
        )
    }
}

private struct ResidentControl: Decodable {
    let command: String
    let id: String
}

@main
struct ScreenCaptureSelectionCLI {
    static func main() async {
        if CommandLine.arguments.count == 2,
           CommandLine.arguments[1] == "--toolbar-self-test" {
            exit(SelectionActionBar().selfTest() ? 0 : 1)
        }
        if CommandLine.arguments.count == 2,
           CommandLine.arguments[1] == "--self-test" {
            guard testFrozenPixels() else {
                fputs("frozen pixel self-test failed\n", stderr)
                exit(1)
            }
            exit(ScrollCaptureSelfTest.run() ? 0 : 1)
        }
        let application = NSApplication.shared
        application.setActivationPolicy(.accessory)
        application.finishLaunching()
        if CommandLine.arguments.count == 3,
           CommandLine.arguments[1] == "--freeze-preview" {
            let startedAt = ProcessInfo.processInfo.systemUptime
            do {
                let request = try JSONDecoder().decode(
                    FreezePreviewRequest.self,
                    from: Data(CommandLine.arguments[2].utf8)
                )
                let response = try await captureFreezePreview(request, startedAt: startedAt)
                emitFreezePreview(response)
            } catch {
                emitFreezePreview(
                    FreezePreviewResponse(
                        id: "unknown",
                        displays: [],
                        preferredDisplayId: nil,
                        durationMs: Int(
                            (ProcessInfo.processInfo.systemUptime - startedAt) * 1000
                        ),
                        ready: false,
                        screenDurationMs: nil,
                        captureDurationMs: nil,
                        writeDurationMs: nil,
                        error: error.localizedDescription
                    )
                )
            }
            return
        }
        if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--gif-region" {
            GifCaptureController.run(Data(CommandLine.arguments[2].utf8), application)
            return
        }
        if CommandLine.arguments.count == 3,
           CommandLine.arguments[1] == "--scroll-region" {
            let startedAt = ProcessInfo.processInfo.systemUptime
            do {
                let request = try JSONDecoder().decode(
                    ScrollRegionRequest.self,
                    from: Data(CommandLine.arguments[2].utf8)
                )
                ScrollRegionRunner(request: request, startedAt: startedAt).run(application)
            } catch {
                emitError(id: "unknown", message: error.localizedDescription)
            }
            return
        }
        if CommandLine.arguments.count == 2,
           CommandLine.arguments[1] == "--resident-freeze" {
            let service = ResidentFreezeService()
            application.run()
            _ = service
            return
        }
        if CommandLine.arguments.count == 2,
           CommandLine.arguments[1] == "--resident" {
            let service = ResidentSelectionService()
            application.run()
            _ = service
            return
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
        logRequestEntry(request)
        var finalResponse: CaptureResponse?
        let coordinator = SelectionCoordinator(request: request) { response in
            finalResponse = response
            DispatchQueue.main.async {
                application.stop(nil)
            }
        }
        coordinator.start(startedAt: startedAt)
        application.run()
        if let finalResponse {
            emit(finalResponse)
        } else {
            emitError(id: request.id, message: "截图任务没有返回结果")
        }
    }

    static func logRequestEntry(_ request: CaptureRequest) {
        trace("capture start")
        if let requestStartedAtMs = request.startedAtMs {
            let requestEntryMs = Date().timeIntervalSince1970 * 1000 - requestStartedAtMs
            trace(String(format: "helper-request-entry launch_to_entry_ms=%.1f", requestEntryMs))
        }
    }

    static func emitError(id: String, message: String) {
        emit(
            CaptureResponse(
                id: id,
                selectionPath: nil,
                width: nil,
                height: nil,
                selectionX: nil,
                selectionY: nil,
                selectionWidth: nil,
                selectionHeight: nil,
                screenVisibleTop: nil,
                screenVisibleBottom: nil,
                action: nil,
                error: message,
                overlayHeld: false
            )
        )
    }

    static func emitFreezePreview(_ response: FreezePreviewResponse) {
        do {
            let data = try JSONEncoder().encode(response)
            FileHandle.standardOutput.write(data)
            FileHandle.standardOutput.write(Data([0x0A]))
        } catch {
            let fallback = #"{"id":"unknown","error":"冻结抓帧响应序列化失败"}"#
            FileHandle.standardOutput.write(Data(fallback.utf8))
            FileHandle.standardOutput.write(Data([0x0A]))
        }
        fflush(stdout)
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
        fflush(stdout)
    }
}

// 独立长截图进程只处理一次请求。先启动 AppKit 事件循环，准备首帧时也能取消。
@MainActor
private final class ScrollRegionRunner {
    private let request: ScrollRegionRequest
    private let startedAt: TimeInterval
    private var controller: ScrollCaptureController?
    private var hotKey: EventHotKeyRef?
    private var handler: EventHandlerRef?
    private var localKeys: Any?

    init(request: ScrollRegionRequest, startedAt: TimeInterval) {
        self.request = request
        self.startedAt = startedAt
    }

    func run(_ application: NSApplication) {
        // 主程序正常退出或崩溃时，即使主线程正在等待系统抓帧也不能留下浮窗。
        let parent = ProcessInfo.processInfo.environment["CORGIBOX_PARENT_PID"]
            .flatMap(Int32.init) ?? getppid()
        guard parent > 1, getppid() == parent else { return }
        let watch = DispatchSource.makeProcessSource(identifier: parent, eventMask: .exit,
                                                      queue: .global(qos: .userInitiated))
        watch.setEventHandler { _exit(0) }
        watch.resume()
        defer { watch.cancel() }
        guard getppid() == parent else { return }

        installEscape()
        defer { removeEscape() }
        Task { @MainActor in
            do { try await self.start() }
            catch { self.complete(.failure(error)) }
        }
        withExtendedLifetime(self) { application.run() }
    }

    private func installEscape() {
        // 滚动时焦点在目标应用。仅临时注册 Esc，不依赖辅助功能或输入监控权限。
        let target = GetApplicationEventTarget()
        var type = EventTypeSpec(eventClass: OSType(kEventClassKeyboard),
                                 eventKind: UInt32(kEventHotKeyPressed))
        let installed = InstallEventHandler(target, { _, _, context in
            guard let context else { return OSStatus(eventNotHandledErr) }
            MainActor.assumeIsolated {
                Unmanaged<ScrollRegionRunner>.fromOpaque(context).takeUnretainedValue().cancel()
            }
            return noErr
        }, 1, &type, Unmanaged.passUnretained(self).toOpaque(), &handler)
        let key = EventHotKeyID(signature: 0x43424F58, id: 1)
        if installed != noErr || RegisterEventHotKey(UInt32(kVK_Escape), 0, key, target, 0, &hotKey) != noErr {
            trace("scroll-region Esc unavailable; use cancel button")
        }
        localKeys = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard event.keyCode == kVK_Escape,
                  event.modifierFlags.intersection([.command, .control, .option, .shift]).isEmpty
            else { return event }
            self?.cancel()
            return nil
        }
    }

    private func removeEscape() {
        if let hotKey { UnregisterEventHotKey(hotKey); self.hotKey = nil }
        if let handler { RemoveEventHandler(handler); self.handler = nil }
        if let localKeys { NSEvent.removeMonitor(localKeys); self.localKeys = nil }
    }

    private func cancel() {
        if let controller { controller.cancel() }
        else { complete(.failure(ScrollCaptureError.cancelled)) }
    }

    private func start() async throws {
        guard let screen = NSScreen.screens.first(where: { screenNumber($0) == request.displayId })
        else { throw CaptureFailure.screen("长截图显示器已断开") }
        let info = DisplayScreenInfo(displayId: request.displayId, logicalSize: screen.frame.size,
                                     scale: screen.backingScaleFactor)
        let session = try await ScreenCaptureSession(screens: [info], excludingCurrentApplication: true)
        let selection = NSRect(x: request.selectionX, y: request.selectionY,
                               width: request.selectionWidth, height: request.selectionHeight)
        let image = try await session.captureRegion(displayId: request.displayId, selection: selection)
        let capture = DisplayCapture(displayId: request.displayId, image: image, logicalSize: selection.size)
        controller = ScrollCaptureController(
            request: CaptureRequest(id: request.id, outputPath: request.outputPath, mode: "scroll", startedAtMs: nil),
            session: session, displayId: request.displayId, selection: selection,
            screenFrame: screen.frame, initialCapture: capture, regionOnly: true
        ) { [weak self] result in self?.complete(result) }
        controller?.onClose = { [weak self] in self?.removeEscape() }
        traceTiming("scroll-region start", since: startedAt)
        controller?.start()
    }

    private func complete(_ result: Result<ScrollCaptureOutput, Error>) {
        removeEscape()
        let output = try? result.get()
        var error: String?
        var cancelled = false
        if case .failure(ScrollCaptureError.cancelled) = result { cancelled = true }
        else if case .failure(let failure) = result { error = failure.localizedDescription }
        let response = CaptureResponse(
            id: request.id, selectionPath: output?.path, width: output?.width, height: output?.height,
            selectionX: nil, selectionY: nil, selectionWidth: nil, selectionHeight: nil,
            screenVisibleTop: nil, screenVisibleBottom: nil, action: "long",
            error: error, overlayHeld: false, parts: output?.parts, cancelled: cancelled
        )
        traceTiming("scroll-region finished", since: startedAt)
        ScreenCaptureSelectionCLI.emit(response)
        exit(0)
    }
}

// 缓存屏幕过滤器和分辨率配置，不缓存桌面内容。每次仍重新冻结所有屏幕。
@MainActor
final class FreezePlanCache {
    nonisolated init() {}
    private var entry: (screens: [DisplayScreenInfo], time: TimeInterval, session: ScreenCaptureSession)?
    func clear() { entry = nil }
    func session(for screens: [DisplayScreenInfo]) async throws -> ScreenCaptureSession {
        let now = ProcessInfo.processInfo.systemUptime
        if let entry, entry.screens == screens, now - entry.time < 30 {
            return entry.session
        }
        let session = try await ScreenCaptureSession(screens: screens)
        entry = (screens, now, session)
        return session
    }
}

@MainActor
func captureFreezePreview(
    _ request: FreezePreviewRequest,
    startedAt: TimeInterval,
    retainBudget: Int = 256 * 1024 * 1024,
    plans: FreezePlanCache? = nil,
    retain: (([DisplayCapture]) -> Void)? = nil
) async throws -> FreezePreviewResponse {
    trace("freeze-preview start")
    let screenStartedAt = ProcessInfo.processInfo.systemUptime
    let screens = NSScreen.screens
    var infos: [DisplayScreenInfo] = []
    for screen in screens {
        guard let displayId = screenNumber(screen) else { continue }
        infos.append(
            DisplayScreenInfo(
                displayId: displayId,
                logicalSize: screen.frame.size,
                scale: screen.backingScaleFactor
            )
        )
    }
    guard !infos.isEmpty else {
        throw CaptureFailure.screen("没有找到可截图的显示器")
    }
    let cursor = NSEvent.mouseLocation
    let preferredDisplayId = screens.first {
        NSMouseInRect(cursor, $0.frame, false)
    }.flatMap(screenNumber)
    let screenDurationMs = Int(
        (ProcessInfo.processInfo.systemUptime - screenStartedAt) * 1000
    )
    trace(String(format: "freeze-preview screens elapsed_ms=%.1f", Double(screenDurationMs)))

    let outputDirectory = URL(fileURLWithPath: request.outputDir, isDirectory: true)
    try FileManager.default.createDirectory(
        at: outputDirectory,
        withIntermediateDirectories: true,
        attributes: nil
    )
    let requestId = request.id
    let captureStartedAt = ProcessInfo.processInfo.systemUptime
    let session: ScreenCaptureSession
    if let plans {
        session = try await plans.session(for: infos)
    } else {
        session = try await ScreenCaptureSession(screens: infos)
    }
    let displayIds = session.orderedDisplayIds(preferring: preferredDisplayId)
    guard !displayIds.isEmpty else {
        throw CaptureFailure.screen("没有找到活动显示器")
    }
    // 每屏抓完即可并行编码，不等待另一屏完成抓帧。全部冻结后才向宿主交付。
    let results = await withTaskGroup(of: (DisplayCapture, TimeInterval)?.self) { group in
        for displayId in displayIds {
            group.addTask(priority: displayId == preferredDisplayId ? .high : .userInitiated) {
                do {
                    let frame = try await session.capture(displayId: displayId)
                    let capturedAt = ProcessInfo.processInfo.systemUptime
                    return try autoreleasepool {
                        var image = frame.image
                        if image.colorSpace?.name == CGColorSpaceCreateDeviceRGB().name,
                           let tagged = image.copy(colorSpace: CGDisplayCopyColorSpace(displayId)) {
                            image = tagged
                        }
                        let url = outputDirectory.appendingPathComponent("\(requestId)-display-\(displayId)-preview.jpg")
                        try writePreviewJPEG(image, to: url)
                        return (DisplayCapture(displayId: displayId, image: image, logicalSize: frame.logicalSize), capturedAt)
                    }
                } catch {
                    trace("freeze-preview display failed display=\(displayId): \(error)")
                    return nil
                }
            }
        }
        var results: [CGDirectDisplayID: (DisplayCapture, TimeInterval)] = [:]
        for await result in group {
            if let result { results[result.0.displayId] = result }
        }
        return displayIds.compactMap { results[$0] }
    }
    if results.count != displayIds.count, let plans {
        plans.clear()
        return try await captureFreezePreview(request, startedAt: startedAt, retainBudget: retainBudget, retain: retain)
    }
    let captures = results.map { $0.0 }
    guard let lastCapture = results.map({ $0.1 }).max(), captures.count == displayIds.count else {
        throw CaptureFailure.screen("显示器抓帧失败，请重试")
    }
    let captureDurationMs = Int(
        (lastCapture - captureStartedAt) * 1000
    )
    trace(
        String(
            format: "freeze-preview captured displays=%d elapsed_ms=%.1f",
            captures.count,
            Double(captureDurationMs)
        )
    )

    let preliminaryDisplays = captures.compactMap { capture -> FreezePreviewDisplay? in
        guard let screen = screens.first(where: { screenNumber($0) == capture.displayId }) else {
            return nil
        }
        let bounds = CGDisplayBounds(capture.displayId)
        let imagePath = outputDirectory.appendingPathComponent(
            "\(requestId)-display-\(capture.displayId).png"
        )
        let previewPath = outputDirectory.appendingPathComponent(
            "\(requestId)-display-\(capture.displayId)-preview.jpg"
        )
        return FreezePreviewDisplay(
            displayId: capture.displayId,
            imagePath: imagePath.path,
            previewPath: previewPath.path,
            logicalWidth: Double(capture.logicalSize.width),
            logicalHeight: Double(capture.logicalSize.height),
            scale: Double(screen.backingScaleFactor),
            positionX: Double(bounds.origin.x),
            positionY: Double(bounds.origin.y),
            appKitX: Double(screen.frame.minX),
            appKitY: Double(screen.frame.minY),
            appKitWidth: Double(screen.frame.width),
            appKitHeight: Double(screen.frame.height)
        )
    }
    guard preliminaryDisplays.count == captures.count else {
        throw CaptureFailure.screen("显示器元数据不完整")
    }
    // 大型多屏配置避免长期持有过多像素，沿用原有异步 PNG 流程。
    let frameBytes = captures.reduce(0) { $0 + $1.image.bytesPerRow * $1.image.height }
    if request.command == "retain", let retain, frameBytes <= retainBudget {
        retain(captures)
        var displays = preliminaryDisplays
        for index in captures.indices {
            displays[index].pixelWidth = captures[index].image.width
            displays[index].pixelHeight = captures[index].image.height
        }
        return FreezePreviewResponse(
            id: request.id, displays: displays, preferredDisplayId: preferredDisplayId,
            durationMs: Int((ProcessInfo.processInfo.systemUptime - startedAt) * 1000),
            ready: true, screenDurationMs: screenDurationMs, captureDurationMs: captureDurationMs,
            writeDurationMs: 0, error: nil
        )
    }
    ScreenCaptureSelectionCLI.emitFreezePreview(
        FreezePreviewResponse(
            id: request.id,
            displays: preliminaryDisplays,
            preferredDisplayId: preferredDisplayId,
            durationMs: Int((ProcessInfo.processInfo.systemUptime - startedAt) * 1000),
            ready: false,
            screenDurationMs: screenDurationMs,
            captureDurationMs: captureDurationMs,
            writeDurationMs: nil,
            error: nil
        )
    )

    let writeStartedAt = ProcessInfo.processInfo.systemUptime
    let displayResults = try await withThrowingTaskGroup(
        of: FreezePreviewDisplay.self,
        returning: [FreezePreviewDisplay].self
    ) { group in
        for display in preliminaryDisplays {
            guard let capture = captures.first(where: { $0.displayId == display.displayId }) else {
                continue
            }
            group.addTask {
                try writePNG(capture.image, to: URL(fileURLWithPath: display.imagePath))
                return display
            }
        }
        var results: [FreezePreviewDisplay] = []
        for try await display in group {
            results.append(display)
        }
        return results
    }
    let displays = captures.compactMap { capture in
        displayResults.first { $0.displayId == capture.displayId }
    }
    let writeDurationMs = Int(
        (ProcessInfo.processInfo.systemUptime - writeStartedAt) * 1000
    )
    trace(
        String(
            format: "freeze-preview written displays=%d elapsed_ms=%.1f",
            displays.count,
            Double(writeDurationMs)
        )
    )
    return FreezePreviewResponse(
        id: request.id,
        displays: displays,
        preferredDisplayId: preferredDisplayId,
        durationMs: Int((ProcessInfo.processInfo.systemUptime - startedAt) * 1000),
        ready: true,
        screenDurationMs: screenDurationMs,
        captureDurationMs: captureDurationMs,
        writeDurationMs: writeDurationMs,
        error: nil
    )
}
