import AppKit

private final class CaptureOutlineView: NSView {
  var color = NSColor.systemOrange
  override var isOpaque: Bool { false }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    NSColor.black.withAlphaComponent(0.55).setStroke()
    let outer = NSBezierPath(rect: bounds.insetBy(dx: 1, dy: 1))
    outer.lineWidth = 4
    outer.stroke()

    color.setStroke()
    let inner = NSBezierPath(rect: bounds.insetBy(dx: 2, dy: 2))
    inner.lineWidth = 2
    inner.stroke()
  }
}

final class CaptureOutlineController {
  private let panel: NSPanel

  init(selectionScreenRect: NSRect, color: NSColor = .systemOrange) {
    panel = NSPanel(
      contentRect: selectionScreenRect.insetBy(dx: -3, dy: -3),
      styleMask: [.borderless, .nonactivatingPanel],
      backing: .buffered,
      defer: false
    )
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = false
    panel.level = .screenSaver
    panel.hidesOnDeactivate = false
    panel.isReleasedWhenClosed = false
    panel.ignoresMouseEvents = true
    panel.animationBehavior = .none
    panel.sharingType = .none
    panel.collectionBehavior = [
      .canJoinAllSpaces,
      .fullScreenAuxiliary,
      .stationary,
      .ignoresCycle,
    ]
    let view = CaptureOutlineView(
      frame: NSRect(origin: .zero, size: panel.frame.size)
    )
    view.color = color
    panel.contentView = view
  }

  func tint(_ color: NSColor) {
    guard let view = panel.contentView as? CaptureOutlineView, view.color != color else { return }
    view.color = color
    view.needsDisplay = true
  }

  func show() {
    panel.orderFrontRegardless()
  }

  func close() {
    panel.orderOut(nil)
  }
}
