import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import Darwin
import ImageIO
import UniformTypeIdentifiers

// Each scroll capture runs in a dedicated process.
private let scrollEnglish = ProcessInfo.processInfo.environment["CORGIBOX_UI_LANGUAGE"] == "en"

private func scrollText(_ zh: String, _ en: String) -> String {
    scrollEnglish ? en : zh
}

struct ScrollPart: Encodable {
    let path: String
    let width, height: Int
    let preview: Data?
}

struct ScrollCaptureOutput {
    let parts: [ScrollPart]
    let path: String
    let width: Int
    let height: Int
}

enum ScrollCaptureError: LocalizedError {
    case image(String)
    case cancelled
    case permission
    case limit

    var errorDescription: String? {
        switch self {
        case .image(let message):
            return message
        case .cancelled:
            return scrollText("长截图已取消", "Capture cancelled")
        case .permission:
            return scrollText("自动滚动需要辅助功能权限。请在系统设置中授权后重试", "Allow Accessibility in System Settings to auto-scroll.")
        case .limit:
            return scrollText("长截图已达到最大高度，请分段截取", "Height limit reached. Capture in parts.")
        }
    }
}

private struct PixelFrame {
    let width: Int
    let height: Int
    let bytesPerRow: Int
    let pixels: [UInt8]

    var fingerprint: UInt64 {
        let targetWidth = min(160, width)
        let targetHeight = min(160, height)
        var hash: UInt64 = 14_695_981_039_346_656_037
        for y in 0..<targetHeight {
            let sourceY = min(height - 1, y * height / targetHeight)
            for x in 0..<targetWidth {
                let sourceX = min(width - 1, x * width / targetWidth)
                let index = sourceY * bytesPerRow + sourceX * 4
                for channel in 0..<3 {
                    hash ^= UInt64(pixels[index + channel])
                    hash &*= 1_099_511_628_211
                }
            }
        }
        return hash
    }

    func changedSampleRatio(from other: PixelFrame) -> Double {
        guard width == other.width,
              height == other.height else {
            return 1
        }
        let targetWidth = min(160, width)
        let targetHeight = min(160, height)
        var changed = 0
        var total = 0
        for y in 0..<targetHeight {
            let sourceY = min(height - 1, y * height / targetHeight)
            for x in 0..<targetWidth {
                let sourceX = min(width - 1, x * width / targetWidth)
                let index = sourceY * bytesPerRow + sourceX * 4
                let otherIndex = sourceY * other.bytesPerRow + sourceX * 4
                let difference = max(
                    abs(Int(pixels[index]) - Int(other.pixels[otherIndex])),
                    abs(Int(pixels[index + 1]) - Int(other.pixels[otherIndex + 1])),
                    abs(Int(pixels[index + 2]) - Int(other.pixels[otherIndex + 2]))
                )
                if difference > 8 {
                    changed += 1
                }
                total += 1
            }
        }
        return total > 0 ? Double(changed) / Double(total) : 0
    }

    init(cgImage: CGImage) throws {
        let localWidth = cgImage.width
        let localHeight = cgImage.height
        let localBytesPerRow = localWidth * 4
        guard localWidth > 0, localHeight > 0 else {
            throw ScrollCaptureError.image(scrollText("截图为空", "Empty screenshot"))
        }
        var buffer = [UInt8](
            repeating: 0,
            count: localBytesPerRow * localHeight
        )
        let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue
            | CGBitmapInfo.byteOrder32Big.rawValue
        let drew = buffer.withUnsafeMutableBytes { raw -> Bool in
            guard let base = raw.baseAddress,
                  let context = CGContext(
                    data: base,
                    width: localWidth,
                    height: localHeight,
                    bitsPerComponent: 8,
                    bytesPerRow: localBytesPerRow,
                    space: CGColorSpaceCreateDeviceRGB(),
                    bitmapInfo: bitmapInfo
                  ) else {
                return false
            }
            context.interpolationQuality = .none
            context.draw(
                cgImage,
                in: CGRect(
                    x: 0,
                    y: 0,
                    width: localWidth,
                    height: localHeight
                )
            )
            return true
        }
        guard drew else {
            throw ScrollCaptureError.image(scrollText("无法读取截图像素", "Could not read pixels"))
        }
        width = localWidth
        height = localHeight
        bytesPerRow = localBytesPerRow
        pixels = buffer
    }

    init(width: Int, height: Int, pixels: [UInt8]) {
        self.width = width
        self.height = height
        bytesPerRow = width * 4
        self.pixels = pixels
    }

    func makeCGImage() -> CGImage? {
        let data = Data(pixels) as CFData
        guard let provider = CGDataProvider(data: data) else {
            return nil
        }
        let bitmapInfo = CGBitmapInfo(rawValue:
            CGImageAlphaInfo.premultipliedLast.rawValue
                | CGBitmapInfo.byteOrder32Big.rawValue
        )
        return CGImage(
            width: width,
            height: height,
            bitsPerComponent: 8,
            bitsPerPixel: 32,
            bytesPerRow: bytesPerRow,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: bitmapInfo,
            provider: provider,
            decode: nil,
            shouldInterpolate: false,
            intent: .defaultIntent
        )
    }
}

enum ScrollCaptureSelfTest {
    static func run() -> Bool {
        let width = 160
        let frameHeight = 260
        let pageHeight = 760
        let offsets = [0, 120, 240, 360, 480]
        let page = makePage(
            width: width,
            height: pageHeight
        )
        do {
            let first = frame(
                page: page,
                width: width,
                frameHeight: frameHeight,
                offset: offsets[0],
                footerRows: 28
            )
            let stitcher = try ScrollStitcher(firstFrame: first)
            for offset in offsets.dropFirst() {
                let next = frame(
                    page: page,
                    width: width,
                    frameHeight: frameHeight,
                    offset: offset,
                    footerRows: 28
                )
                _ = stitcher.add(next)
            }
            guard stitcher.preview(maxWidth: 320, maxHeight: 112) != nil, stitcher.undo(), stitcher.undo(),
                  stitcher.outputHeight == 260 + 240 else { return false }
            for offset in offsets.suffix(2) {
                _ = stitcher.add(frame(page: page, width: width, frameHeight: frameHeight, offset: offset, footerRows: 28))
            }
            let expectedHeight = frameHeight + 120 * (offsets.count - 1)
            guard let image = stitcher.finish(),
                  abs(image.height - expectedHeight) <= 2 else {
                fputs(
                    "scroll self-test failed: expected=\(expectedHeight) actual=\(stitcher.outputHeight)\n",
                    stderr
                )
                return false
            }
            try verifyMatching()
            let path = "/tmp/corgibox-scroll-selftest.png"
            guard writePNG(
                image,
                to: URL(fileURLWithPath: path)
            ) else {
                fputs("scroll self-test failed: PNG write failed\n", stderr)
                return false
            }
            print(
                "scroll self-test passed height=\(image.height) path=\(path)"
            )
            return true
        } catch {
            fputs(
                "scroll self-test failed: \(error.localizedDescription)\n",
                stderr
            )
            return false
        }
    }

    private static func verifyMatching() throws {
        let width = 360, height = 420
        func sample(_ offset: Int, animate: Bool = false, repeated: Bool = false) -> PixelFrame {
            var pixels = [UInt8](repeating: 255, count: width * height * 4)
            for y in 0..<height {
                for x in 0..<width {
                    let i = (y * width + x) * 4
                    let row = repeated ? (y + offset) % 40 : y + offset
                    var shade = (row * 37 + (x / 9) * 17 + row / 7) % 226
                    if x < 84 || y < 64 || y >= height - 38 { shade = (x + y) % 110 }
                    if animate && x > 296 && y > 88 && y < 140 { shade = 0 }
                    for c in 0..<3 { pixels[i+c] = UInt8(shade) }
                }
            }
            return PixelFrame(width: width, height: height, pixels: pixels)
        }
        let stitch = try ScrollStitcher(firstFrame: sample(0))
        func check(_ ok: Bool, _ name: String) throws {
            if !ok { throw ScrollCaptureError.image("自检失败 " + name) }
        }
        let visible = NSRect(x: -1280, y: 40, width: 1280, height: 820)
        let safe = visible.insetBy(dx: 10, dy: 10)
        for (name, selection) in [
            ("右侧", NSRect(x: -1240, y: 100, width: 700, height: 650)),
            ("左侧", NSRect(x: -810, y: 340, width: 795, height: 480)),
            ("上方", NSRect(x: -1240, y: 60, width: 1200, height: 510)),
            ("下方", NSRect(x: -1230, y: 270, width: 1180, height: 560)),
            ("窄侧栏", NSRect(x: -1275, y: 40, width: 940, height: 820)),
            ("全屏", visible)
        ] {
            let frame = ScrollHUDLayout.frame(selection: selection, visible: visible)
            try check(safe.contains(frame), name + "面板位于可用屏幕内")
            try check(selection == visible || !frame.intersects(selection), name + "面板避让选区")
            let dragged = frame.offsetBy(dx: 3000, dy: -4000)
            try check(safe.contains(ScrollHUDLayout.constrained(dragged, to: safe)), "拖动边界")
        }
        for (w, h) in [(100, 45), (320, 114), (536, 164)] {
            guard let preview = stitch.preview(maxWidth: w, maxHeight: h),
                  let bytes = preview.dataProvider?.data else {
                throw ScrollCaptureError.image("末尾预览为空")
            }
            let last = sample(0).pixels.suffix(4)
            try check((bytes as Data).suffix(4).elementsEqual(last), "保留预览末行和最右列")
            let expectedHeight = preview.width * h / w
            try check(abs(preview.height - expectedHeight) <= 1, "预览宽高比")
        }
        for offset in [47, 103, 195] {
            let before = stitch.outputHeight
            let result = stitch.add(sample(offset, animate: offset == 103))
            guard case .appended = result else { throw ScrollCaptureError.image("动态区域未对齐 " + String(offset)) }
            try check(stitch.outputHeight == height + offset && stitch.outputHeight > before, "固定边缘")
        }
        let good = stitch.outputHeight
        _ = stitch.add(sample(786, repeated: true))
        try check(stitch.outputHeight == good, "拒绝错误跳帧")
        _ = stitch.add(sample(254))
        try check(stitch.outputHeight == good + 59, "回滚后恢复")
        let table = try ScrollStitcher(firstFrame: sample(0, repeated: true))
        _ = table.add(sample(17, repeated: true))
        try check(table.acceptedFrames == 0, "重复行歧义")
        try check(table.direction == nil, "重复行不锁定方向")
        // 首次判断方向时使用非周期图案，避免样例中近似重复的条纹落入歧义阈值。
        func chat(_ offset: Int) -> PixelFrame {
            var pixels = sample(offset).pixels
            for y in 64..<(height - 38) {
                for x in 84..<width {
                    let row = y + offset
                    pixels[(y * width + x) * 4] = UInt8(truncatingIfNeeded: (row * row * 17 + x * row) / 37)
                }
            }
            return PixelFrame(width: width, height: height, pixels: pixels)
        }
        let up = try ScrollStitcher(firstFrame: chat(254))
        _ = up.add(chat(254), hint: .down)
        _ = up.add(chat(253), hint: .down)
        try check(up.direction == nil && up.acceptedFrames == 0, "静止和轻微抖动不锁定方向")
        _ = up.add(chat(195), hint: .down)
        try check(up.direction == .up && up.outputHeight == height + 59, "画面优先于滚轮提示")
        _ = up.add(chat(254), hint: .up)
        try check(up.direction == .up && up.acceptedFrames == 1, "向上锁定后回滚不追加")
        _ = up.add(chat(195))
        _ = up.add(chat(103), hint: .up)
        try check(up.undo() && up.undo() && up.direction == .up && up.outputHeight == height, "撤销仍锁定向上")
        _ = up.add(chat(310), hint: .down)
        try check(up.outputHeight == height, "撤销后拒绝反向拼接")
        var expected = Data(chat(0).pixels.prefix(64 * width * 4))
        var previousOffset = 254
        for offset in [195, 103, 47, 0] {
            _ = up.add(chat(offset), hint: .up)
            try check(up.outputHeight == height + 254 - offset, "向上连续拼接 \(offset)")
            let frame = chat(offset)
            let start = 64 * frame.bytesPerRow
            let end = start + (previousOffset - offset) * frame.bytesPerRow
            expected.insert(contentsOf: frame.pixels[start..<end], at: start)
            previousOffset = offset
        }
        expected.append(contentsOf: chat(254).pixels.dropFirst(64 * width * 4))
        let preview = up.preview(maxWidth: width, maxHeight: 120)?.dataProvider?.data
        try check(preview as Data? == expected.subdata(in: (64 * width * 4)..<(184 * width * 4)), "顶部预览跨块且不重复标题")
        try check(up.finish()?.dataProvider?.data as Data? == expected, "固定标题、页脚、侧边与向上接缝")
        _ = stitch.add(sample(195), hint: .down)
        try check(stitch.direction == .down && stitch.outputHeight == good + 59, "向下锁定后回滚不追加")
        // Retina 文本页，白色行间距和非整数缩放不能吞行或错位。
        let w = 720, h = 1346
        var document = [UInt8](repeating: 255, count: w * 4000 * 4)
        for y in 0..<4000 where y % 37 < 22 {
            for x in 16..<(w - 120) where (x / 6 + y / 37 * 3 + y / 5) % 11 < 6 {
                let i = (y * w + x) * 4
                document[i] = UInt8(y / 37)
                document[i+1] = 48
                document[i+2] = 72
            }
        }
        func text(_ y: Int) -> PixelFrame {
            frame(page: document, width: w, frameHeight: h, offset: y, footerRows: 0)
        }
        let textPage = try ScrollStitcher(firstFrame: text(0))
        for y in [127, 358, 688, 997, 1280] {
            _ = textPage.add(text(y))
            try check(textPage.outputHeight == h + y, "文本接缝 " + String(y) + " actual=" + String(textPage.outputHeight))
        }
        guard let final = textPage.finish(), let actual = final.dataProvider?.data else {
            throw ScrollCaptureError.image("文本页结果丢失")
        }
        try check((actual as Data).elementsEqual(document.prefix(w * (h + 1280) * 4)), "文本逐像素一致")
        let paged = try ScrollStitcher(firstFrame: text(0), pageRows: 911)
        for y in [127, 358, 688, 997, 1280] { _ = paged.add(text(y)) }
        try check(paged.parts == 3, "分段数量")
        var combined = Data()
        for page in 0..<paged.parts {
            guard let data = paged.finish(page: page)?.dataProvider?.data else {
                throw ScrollCaptureError.image("分段映射失败")
            }
            combined.append(data as Data)
        }
        try check(combined == (actual as Data), "跨页像素无重复无遗漏")
        let upward = try ScrollStitcher(firstFrame: text(1280), pageRows: 911)
        for y in [997, 688, 358, 127, 0] { _ = upward.add(text(y)) }
        try check(upward.direction == .up && upward.parts == 3, "向上分页")
        try check(upward.undo() && upward.undo(), "向上跨块撤销")
        for y in [127, 0] { _ = upward.add(text(y)) }
        var upwardData = Data()
        for page in 0..<upward.parts {
            guard let data = upward.finish(page: page)?.dataProvider?.data else {
                throw ScrollCaptureError.image("向上分段映射失败")
            }
            upwardData.append(data as Data)
        }
        try check(upwardData == combined, "上下方向分段逐像素一致")
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: directory) }
        let cancelled = Progress(totalUnitCount: -1)
        cancelled.cancel()
        let cancelledURL = directory.appendingPathComponent("cancelled.png")
        do {
            _ = try ScrollCaptureController.export(paged, to: cancelledURL, progress: cancelled)
            throw ScrollCaptureError.image("取消导出后仍返回图片")
        } catch ScrollCaptureError.cancelled {
            try check(!FileManager.default.fileExists(atPath: cancelledURL.path), "取消导出不写入文件")
        }
        let exported = try ScrollCaptureController.export(paged, to: directory.appendingPathComponent("test.png"))
        try check(exported.parts.count == 3 && exported.parts[1].path.hasSuffix("test.part-2.png"), "分段命名")
        for part in exported.parts {
            let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: part.path) as CFURL, nil)
            let image = src.flatMap { CGImageSourceCreateImageAtIndex($0, 0, nil) }
            try check(image?.height == part.height && part.preview != nil, "实际分段 PNG")
        }
        let upPNG = try ScrollCaptureController.export(upward, to: directory.appendingPathComponent("up.png"))
        try check(upPNG.parts.count == exported.parts.count, "向上 PNG 页数")
        for (a, b) in zip(upPNG.parts, exported.parts) {
            let upData = try Data(contentsOf: URL(fileURLWithPath: a.path))
            let downData = try Data(contentsOf: URL(fileURLWithPath: b.path))
            try check(upData == downData, "上下方向导出 PNG 一致")
        }
        print("scroll matching passed: direction lock, fixed edges, undo, recovery, ambiguous rows, bidirectional PNG parity")
    }

    private static func makePage(
        width: Int,
        height: Int
    ) -> [UInt8] {
        var page = [UInt8](repeating: 255, count: width * height * 4)
        for y in 0..<height {
            let row = y * width * 4
            let band = (y / 20) % 7
            for x in 0..<width {
                let index = row + x * 4
                let marker = ((x + y * 3) / 11) % 5
                let value = UInt8(
                    (40 + band * 24 + marker * 9 + (x % 17)) % 220
                )
                page[index] = y < 12 ? 220 : value
                page[index + 1] = y < 12 ? 70 : value
                page[index + 2] = y < 12 ? 70 : UInt8(
                    (Int(value) + band * 5) % 255
                )
                page[index + 3] = 255
            }
            for x in stride(from: 8, to: width - 8, by: 28) {
                let index = row + x * 4
                page[index] = 20
                page[index + 1] = 35
                page[index + 2] = 55
            }
        }
        return page
    }

    private static func frame(
        page: [UInt8],
        width: Int,
        frameHeight: Int,
        offset: Int,
        footerRows: Int
    ) -> PixelFrame {
        let pageHeight = page.count / (width * 4)
        var pixels = [UInt8](
            repeating: 0,
            count: width * frameHeight * 4
        )
        for y in 0..<frameHeight {
            let sourceY = min(pageHeight - 1, y + offset)
            let source = sourceY * width * 4
            let destination = y * width * 4
            pixels.replaceSubrange(
                destination..<(destination + width * 4),
                with: page[source..<(source + width * 4)]
            )
        }
        if footerRows > 0 {
            for y in (frameHeight - footerRows)..<frameHeight {
                let row = y * width * 4
                for x in 0..<width {
                    let index = row + x * 4
                    let stripe = x / 24 % 2
                    pixels[index] = stripe == 0 ? 28 : 43
                    pixels[index + 1] = stripe == 0 ? 48 : 64
                    pixels[index + 2] = stripe == 0 ? 80 : 96
                    pixels[index + 3] = 255
                }
            }
        }
        return PixelFrame(
            width: width,
            height: frameHeight,
            pixels: pixels
        )
    }

    private static func writePNG(_ image: CGImage, to url: URL) -> Bool {
        guard let destination = CGImageDestinationCreateWithURL(
            url as CFURL,
            UTType.png.identifier as CFString,
            1,
            nil
        ) else {
            return false
        }
        CGImageDestinationAddImage(destination, image, nil)
        return CGImageDestinationFinalize(destination)
    }
}

private struct LumaFrame {
    let width: Int
    let height: Int
    let pixels: [UInt8]

    init(_ frame: PixelFrame) {
        let targetWidth = min(180, max(32, frame.width))
        let targetHeight = min(620, max(64, frame.height))
        width = targetWidth
        height = targetHeight
        var samples = [UInt8](
            repeating: 0,
            count: targetWidth * targetHeight
        )
        for y in 0..<targetHeight {
            let sourceY = min(
                frame.height - 1,
                (y * frame.height) / targetHeight
            )
            for x in 0..<targetWidth {
                let sourceX = min(
                    frame.width - 1,
                    (x * frame.width) / targetWidth
                )
                let index = sourceY * frame.bytesPerRow + sourceX * 4
                let red = Int(frame.pixels[index])
                let green = Int(frame.pixels[index + 1])
                let blue = Int(frame.pixels[index + 2])
                samples[y * targetWidth + x] =
                    UInt8((red * 299 + green * 587 + blue * 114) / 1000)
            }
        }
        pixels = samples
    }

    func value(x: Int, y: Int) -> Int {
        Int(pixels[y * width + x])
    }
}

private enum ScrollDirection {
    case up, down

    var label: String { self == .up ? scrollText("向上", "up") : scrollText("向下", "down") }
    var opposite: ScrollDirection { self == .up ? .down : .up }
    var previewTitle: String { self == .up ? scrollText("↑ 顶部预览", "↑ Top") : scrollText("↓ 末尾预览", "↓ Bottom") }
}

private struct ScrollMatch {
    let direction: ScrollDirection
    let shift: Int
    let fixedEdge: Int
}

private enum ScrollMatchResult {
    case matched(ScrollMatch)
    case noMovement
    case reverse
    case failed
}

private enum ScrollAppendOutcome {
    case appended(shift: Int, totalHeight: Int)
    case noMovement
    case reverse
    case noMatch
    case heightLimit
}

private final class TiledCanvas {
    let width: Int
    private(set) var height = 0
    // 向上时只记录新增块的起始行。首帧的固定标题保留在最前面，块内像素顺序不变。
    private var upperStarts: [Int] = []
    private var headerRows = 0
    // 匿名临时文件随最后一个映射释放，取消、异常退出均不会遗留截图。
    private let spool = tmpfile()
    deinit { if let spool { fclose(spool) } }
    private let bytesPerRow: Int
    private let maxHeight: Int
    private let maxPixels: Int
    var pageRows: Int { min(maxHeight, maxPixels / width) }

    init(width: Int, maxHeight: Int = 30_000) {
        self.width = width
        bytesPerRow = width * 4
        self.maxHeight = maxHeight
        maxPixels = 72_000_000
    }

    func appendFull(_ frame: PixelFrame) throws {
        try append(
            frame,
            startRow: 0,
            rowCount: frame.height
        )
    }

    func append(
        _ frame: PixelFrame,
        startRow: Int,
        rowCount: Int,
        aboveHeader: Int? = nil
    ) throws {
        guard frame.width == width,
              startRow >= 0,
              rowCount > 0,
              startRow + rowCount <= frame.height else {
            throw ScrollCaptureError.image(scrollText("拼接区域无效", "Invalid stitching area"))
        }
        let nextHeight = height + rowCount
        // 每段维持原有像素、行数限制，保留会话上限，避免临时文件无限增长。
        guard nextHeight <= pageRows * 8 else {
            throw ScrollCaptureError.limit
        }
        let start = startRow * frame.bytesPerRow
        let end = start + rowCount * bytesPerRow
        guard let spool else { throw ScrollCaptureError.image(scrollText("无法创建长截图临时文件", "Could not create temporary image")) }
        // 每次写入最多 512 行，避免数组扩容和最终 Data(pixels) 的整图复制。
        var committed = false
        defer { if !committed { clearerr(spool); fseek(spool, height * bytesPerRow, SEEK_SET) } }
        try frame.pixels.withUnsafeBytes { buffer in
            guard let base = buffer.baseAddress, end <= buffer.count else {
                throw ScrollCaptureError.image(scrollText("截图数据不完整", "Incomplete capture"))
            }
            for offset in stride(from: start, to: end, by: 512 * bytesPerRow) {
                let count = min(512 * bytesPerRow, end - offset)
                guard fwrite(base.advanced(by: offset), 1, count, spool) == count else {
                    throw ScrollCaptureError.image(scrollText("写入长截图失败，请检查可用空间", "Save failed. Check free space."))
                }
            }
        }
        if let aboveHeader {
            headerRows = aboveHeader
            upperStarts.append(height)
        }
        committed = true
        height = nextHeight
    }

    func removeTrailingRows(_ rowCount: Int) {
        let count = min(max(0, rowCount), height)
        guard count > 0 else { return }
        guard let spool, fseek(spool, -count * bytesPerRow, SEEK_CUR) == 0 else { return }
        height -= count
        while let start = upperStarts.last, start >= height { upperStarts.removeLast() }
    }

    // 将阅读顺序的行区间映射到临时文件。撤销前可以直接读取上一个检查点。
    private func spans(_ range: Range<Int>, at limit: Int) -> [Range<Int>] {
        guard !upperStarts.isEmpty else { return [range] }
        var result: [Range<Int>] = []
        var skip = range.lowerBound, remaining = range.count
        func take(_ block: Range<Int>) {
            if skip >= block.count { skip -= block.count; return }
            let first = block.lowerBound + skip
            let count = min(remaining, block.upperBound - first)
            if count > 0 { result.append(first..<(first + count)) }
            remaining -= count
            skip = 0
        }
        take(0..<headerRows)
        var end = limit
        for start in upperStarts.reversed() where start < limit {
            if remaining == 0 { break }
            take(start..<end)
            end = start
        }
        if remaining > 0 { take(headerRows..<end) }
        return result
    }

    func readRows(_ start: Int, _ count: Int, at limit: Int) -> [UInt8]? {
        guard let spool, start >= 0, count > 0, start + count <= limit,
              limit <= height, fflush(spool) == 0 else { return nil }
        let size = count * bytesPerRow
        var bytes = [UInt8](repeating: 0, count: size)
        let ok = bytes.withUnsafeMutableBytes { buffer -> Bool in
            var offset = 0
            for block in spans(start..<(start + count), at: limit) {
                let n = block.count * bytesPerRow
                guard pread(fileno(spool), buffer.baseAddress!.advanced(by: offset), n,
                            off_t(block.lowerBound * bytesPerRow)) == n else { return false }
                offset += n
            }
            return offset == size
        }
        return ok ? bytes : nil
    }

    // 只采样最近拼接的一端，跳过固定标题，保留左右边缘。
    func preview(maxWidth: Int, maxHeight: Int, upward: Bool) -> CGImage? {
        guard let spool, width > 0, height > 0, maxWidth > 0, maxHeight > 0,
              fflush(spool) == 0 else { return nil }
        let w = min(width, maxWidth)
        let top = upperStarts.isEmpty ? 0 : headerRows
        let sourceRows = min(height - top, max(1, width * maxHeight / maxWidth))
        let first = upward ? top : height - sourceRows
        let blocks = spans(first..<(first + sourceRows), at: height)
        var blockIndex = 0, blockStart = 0
        let h = max(1, sourceRows * w / width)
        let columns = (0..<w).map { $0 * (width - 1) / max(1, w - 1) * 4 }
        var row = [UInt8](repeating: 0, count: bytesPerRow)
        var small = [UInt8](repeating: 255, count: w * h * 4)
        for y in 0..<h {
            let logical = h == 1 ? (upward ? 0 : sourceRows - 1) : y * (sourceRows - 1) / (h - 1)
            while logical >= blockStart + blocks[blockIndex].count {
                blockStart += blocks[blockIndex].count
                blockIndex += 1
            }
            let source = blocks[blockIndex].lowerBound + logical - blockStart
            let n = row.withUnsafeMutableBytes {
                pread(fileno(spool), $0.baseAddress!, bytesPerRow, off_t(source * bytesPerRow))
            }
            guard n == bytesPerRow else { return nil }
            for x in 0..<w {
                let i = columns[x], j = (y * w + x) * 4
                small[j] = row[i]; small[j+1] = row[i+1]; small[j+2] = row[i+2]
            }
        }
        return PixelFrame(width: w, height: h, pixels: small).makeCGImage()
    }

    func makeImage(page: Int = 0) -> CGImage? {
        let start = page * pageRows
        let rows = min(pageRows, height - start)
        guard let spool, rows > 0, fflush(spool) == 0, ftell(spool) == bytesPerRow * height else { return nil }
        // 向下直接映射原文件。向上仅重排当前导出页，额外内存限制在约 1 MiB。
        let blocks = spans(start..<(start + rows), at: height)
        var ordered: UnsafeMutablePointer<FILE>?
        defer { if let ordered { fclose(ordered) } }
        if blocks.count > 1 {
            guard let file = tmpfile() else { return nil }
            ordered = file
            var buffer = [UInt8](repeating: 0, count: min(1 << 20, rows * bytesPerRow))
            let ok = buffer.withUnsafeMutableBytes { raw -> Bool in
                for block in blocks {
                    var pos = block.lowerBound * bytesPerRow
                    let end = block.upperBound * bytesPerRow
                    while pos < end {
                        let size = min(raw.count, end - pos)
                        guard pread(fileno(spool), raw.baseAddress!, size, off_t(pos)) == size,
                              fwrite(raw.baseAddress!, 1, size, file) == size else { return false }
                        pos += size
                    }
                }
                return fflush(file) == 0 && ftell(file) == rows * bytesPerRow
            }
            guard ok else { return nil }
        }
        let offset = ordered == nil ? blocks[0].lowerBound * bytesPerRow : 0
        let padding = offset % Int(getpagesize())
        let length = bytesPerRow * rows
        let mapped = length + padding
        guard let address = mmap(nil, mapped, PROT_READ, MAP_PRIVATE, fileno(ordered ?? spool), off_t(offset - padding)),
              address != MAP_FAILED else { return nil }
        madvise(address, mapped, MADV_SEQUENTIAL)
        guard let provider = CGDataProvider(
            dataInfo: address, data: address.advanced(by: padding), size: length,
            releaseData: { base, data, size in
                if let base { munmap(base, size + UnsafeRawPointer(base).distance(to: data)) }
            }
        ) else {
            munmap(address, mapped)
            return nil
        }
        let bitmapInfo = CGBitmapInfo(rawValue:
            CGImageAlphaInfo.premultipliedLast.rawValue
                | CGBitmapInfo.byteOrder32Big.rawValue
        )
        return CGImage(
            width: width,
            height: rows,
            bitsPerComponent: 8,
            bitsPerPixel: 32,
            bytesPerRow: bytesPerRow,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: bitmapInfo,
            provider: provider,
            decode: nil,
            shouldInterpolate: false,
            intent: .defaultIntent
        )
    }
}

private final class ScrollStitcher: @unchecked Sendable {
    private var references: [(frame: LumaFrame, distance: Int)] = []
    private var checkpoints: [(height: Int, shift: Int)] = []
    var outputWidth: Int { canvas.width }
    private(set) var direction: ScrollDirection?
    var canUndo: Bool { !checkpoints.isEmpty }
    func preview(maxWidth: Int, maxHeight: Int) -> CGImage? {
        canvas.preview(maxWidth: maxWidth, maxHeight: maxHeight, upward: direction == .up)
    }

    func undo() -> Bool {
        guard let mark = checkpoints.last else { return false }
        let body = previous.height - footerRows
        guard var bytes = canvas.readRows(direction == .up ? 0 : mark.height - body, body, at: mark.height) else { return false }
        bytes.append(contentsOf: previous.pixels.suffix(footerRows * previous.bytesPerRow))
        canvas.removeTrailingRows(canvas.height - mark.height)
        guard canvas.height == mark.height else { return false }
        checkpoints.removeLast()
        references.removeAll()
        acceptedFrames -= 1
        lastShift = mark.shift
        previous = PixelFrame(width: previous.width, height: previous.height, pixels: bytes)
        previousLuma = LumaFrame(previous)
        lastFrame = previous
        lastFingerprint = previous.fingerprint
        return true
    }

    private var previous: PixelFrame
    private var previousLuma: LumaFrame
    private let canvas: TiledCanvas
    private(set) var acceptedFrames = 0
    private(set) var lastShift = 0
    private var headerRows = 0
    private var footerRows = 0
    private var footerDetached = false
    private var lastFrame: PixelFrame
    private var lastFingerprint: UInt64

    init(firstFrame: PixelFrame, pageRows: Int = 30_000) throws {
        previous = firstFrame
        previousLuma = LumaFrame(firstFrame)
        lastFrame = firstFrame
        lastFingerprint = firstFrame.fingerprint
        canvas = TiledCanvas(width: firstFrame.width, maxHeight: pageRows)
        try canvas.appendFull(firstFrame)
    }

    func add(_ frame: PixelFrame, hint: ScrollDirection? = nil) -> ScrollAppendOutcome {
        let fingerprint = frame.fingerprint
        if fingerprint == lastFingerprint {
            return .noMovement
        }
        guard frame.width == previous.width,
              frame.height == previous.height else {
            return .noMatch
        }
        let currentLuma = LumaFrame(frame)
        let changeRatio = previous.changedSampleRatio(from: frame)
        // 小范围动画和不足三行的滚动不改变参考帧，小步位移需要累积。
        if changeRatio < 0.008 { return .noMovement }
        let result = Self.match(previous: previous, current: frame, previousLuma: previousLuma,
                                currentLuma: currentLuma, references: references, locked: direction,
                                hint: hint, fixedEdge: headerRows + footerRows)
        switch result {
        case .failed: return .noMatch
        case .reverse: return .reverse
        case .noMovement: return .noMovement
        case .matched(let match):
            guard match.shift >= 3 else { return .noMovement }
            let upward = match.direction == .up
            if upward {
                headerRows = match.fixedEdge
            } else if !footerDetached {
                footerRows = match.fixedEdge
                if footerRows > 0,
                   canvas.height >= footerRows {
                    canvas.removeTrailingRows(footerRows)
                    footerDetached = true
                }
            }
            let newRows = match.shift
            let startRow = upward ? headerRows : frame.height - footerRows - newRows
            let mark = (canvas.height, lastShift)
            do {
                if canvas.height + newRows + footerRows > canvas.pageRows * 8 { return .heightLimit }
                try canvas.append(
                    frame,
                    startRow: startRow,
                    rowCount: newRows, aboveHeader: upward ? headerRows : nil
                )
            } catch ScrollCaptureError.limit {
                return .heightLimit
            } catch {
                return .noMatch
            }
            direction = match.direction
            references = references.compactMap { ref in
                let distance = ref.distance + match.shift
                return distance < frame.height * 3 / 4 ? (ref.frame, distance) : nil
            }
            references.insert((previousLuma, match.shift), at: 0)
            if references.count > 3 { references.removeLast() }
            previous = frame
            previousLuma = currentLuma
            lastFrame = frame
            lastFingerprint = fingerprint
            lastShift = match.shift
            checkpoints.append(mark)
            acceptedFrames += 1
            return .appended(
                shift: match.shift,
                totalHeight: canvas.height
            )
        }
    }

    var parts: Int { (outputHeight + canvas.pageRows - 1) / canvas.pageRows }
    func finish(page: Int = 0) -> CGImage? {
        if footerDetached && footerRows > 0 {
            do {
                try canvas.append(lastFrame, startRow: lastFrame.height - footerRows, rowCount: footerRows)
                footerDetached = false
            } catch { return nil }
        }
        return canvas.makeImage(page: page)
    }

    var outputHeight: Int {
        canvas.height + (footerDetached ? footerRows : 0)
    }

    // 从边缘向内找连续静止带。只对匹配降权，不裁掉用户选择的侧栏。
    private struct MotionArea {
        let left, right, top, bottom: Int
        init(_ a: LumaFrame, _ b: LumaFrame) {
            func edge(_ count: Int, _ span: Int, _ horizontal: Bool, _ reverse: Bool) -> Int {
                var busy = 0
                for i in 0..<(count / 3) {
                    let n = reverse ? count - i - 1 : i
                    var changed = 0
                    for p in stride(from: 0, to: span, by: max(1, span / 90)) {
                        let x = horizontal ? p : n, y = horizontal ? n : p
                        if abs(a.value(x: x, y: y) - b.value(x: x, y: y)) > 9 { changed += 1 }
                    }
                    busy = changed >= 2 ? busy + 1 : 0
                    if busy >= 2 { return max(0, i - 1) }
                }
                return count / 3
            }
            left = edge(a.width, a.height, false, false)
            right = a.width - edge(a.width, a.height, false, true)
            top = edge(a.height, a.width, true, false)
            bottom = a.height - edge(a.height, a.width, true, true)
        }
    }

    // 先在缩略灰度图中取多个互不相邻的候选位移，保留重复表格的歧义信息。
    private static func candidates(_ a: LumaFrame, _ b: LumaFrame, _ area: MotionArea) -> [Int] {
        let end = min(a.height * 80 / 100, area.bottom - area.top - 12)
        guard end >= 1 else { return [] }
        var scores: [(Int, Double)] = []
        for dy in 1...end {
            let rows = area.bottom - area.top - dy
            var sum = 0, count = 0
            for y in stride(from: area.top, to: area.bottom - dy, by: max(1, rows / 56)) {
                for x in stride(from: area.left, to: area.right, by: max(1, (area.right - area.left) / 48)) {
                    let v = b.value(x: x, y: y)
                    let old = a.value(x: x, y: y)
                    let aligned = a.value(x: x, y: y + dy)
                    if abs(old - v) < 5 && abs(v - aligned) < 5 { continue }
                    sum += min(60, abs(aligned - v))
                    count += 1
                }
            }
            if count >= 12 { scores.append((dy, Double(sum) / Double(count))) }
        }
        var result: [Int] = []
        for (offset, _) in scores.sorted(by: { $0.1 < $1.1 }) {
            if result.allSatisfy({ abs($0 - offset) > 2 }) { result.append(offset) }
            if result.count == 4 { break }
        }
        return result
    }

    private struct Evidence {
        let direction: ScrollDirection
        let offset: Int
        let cost, agreement: Double
        let seamOK: Bool
    }

    // 3 × 4 独立区域投票。仅使用有位移信息的像素，允许少数动画块不一致。
    private static func evidence(_ a: PixelFrame, _ b: PixelFrame, _ area: MotionArea,
                                 _ scale: (x: Double, y: Double), _ dy: Int, _ direction: ScrollDirection) -> Evidence? {
        let left = Int(Double(area.left) * scale.x), right = Int(Double(area.right) * scale.x)
        let top = Int(Double(area.top) * scale.y)
        let end = min(a.height, Int(Double(area.bottom) * scale.y)) - dy
        guard end - top >= 10, right > left else { return nil }
        var errors: [Double] = []
        var seamGood = 0, seamBad = 0
        for iy in 0..<4 {
            let y0 = top + (end - top) * iy / 4, y1 = top + (end - top) * (iy + 1) / 4
            for ix in 0..<3 {
                let x0 = left + (right - left) * ix / 3, x1 = left + (right - left) * (ix + 1) / 3
                var error = 0, motion = 0, count = 0
                for y in stride(from: y0, to: y1, by: max(1, (y1 - y0) / 18)) {
                    for x in stride(from: x0, to: x1, by: max(1, (x1 - x0) / 24)) {
                        let i = y * a.bytesPerRow + 4 * x
                        let j = i + dy * a.bytesPerRow
                        var diff = 0, zero = 0
                        for c in 0..<3 {
                            let v = Int(b.pixels[i + c])
                            diff += abs(v - Int(a.pixels[j + c]))
                            zero += abs(v - Int(a.pixels[i + c]))
                        }
                        if max(diff, zero) < 18 { continue }
                        error += min(diff, 270)
                        motion += min(zero, 270)
                        count += 1
                    }
                }
                guard count >= 5, motion >= count * 9 else { continue }
                let ratio = Double(error) / Double(motion)
                let score = Double(error) / Double(count * 3)
                errors.append(min(90, score + 12 * ratio))
                if iy == (direction == .up ? 0 : 3) {
                    if score < 17 && ratio < 0.65 { seamGood += 1 } else { seamBad += 1 }
                }
            }
        }
        guard errors.count >= 2 else { return nil }
        errors.sort()
        let kept = errors.prefix(errors.count - errors.count / 4)
        let cost = kept.reduce(0, +) / Double(kept.count)
        let agreement = Double(errors.filter { $0 < 22 }.count) / Double(errors.count)
        return Evidence(direction: direction, offset: dy, cost: cost, agreement: agreement, seamOK: seamBad == 0 || seamGood >= seamBad)
    }

    private static func match(previous: PixelFrame, current: PixelFrame, previousLuma a: LumaFrame,
                              currentLuma b: LumaFrame, references: [(frame: LumaFrame, distance: Int)],
                              locked: ScrollDirection?, hint: ScrollDirection?, fixedEdge: Int) -> ScrollMatchResult {
        let area = MotionArea(a, b)
        let scale = (x: Double(current.width) / Double(b.width), y: Double(current.height) / Double(b.height))
        // 向上时交换参考帧和当前帧，复用位移搜索，接缝改在上缘。无需翻转像素。
        let radius = max(2, Int(ceil(scale.y * 1.5)))
        var options: [Evidence] = [], votes: [Int] = []
        func evaluate(_ direction: ScrollDirection) {
            let up = direction == .up
            let offsets = up ? candidates(b, a, area) : candidates(a, b, area)
            var centers = offsets.map { Int((Double($0) * scale.y).rounded()) }
            if direction == locked {
                for ref in references where ref.distance < current.height * 2 / 3 {
                    let motion = MotionArea(ref.frame, b)
                    let prior = up ? candidates(b, ref.frame, motion) : candidates(ref.frame, b, motion)
                    guard let first = prior.first else { continue }
                    let dy = Int((Double(first) * scale.y).rounded()) - ref.distance
                    if dy > 0 { votes.append(dy); centers.append(dy) }
                }
            }
            var checked = Set<Int>()
            for center in centers {
                for dy in max(1, center - radius)...(center + radius) where checked.insert(dy).inserted {
                    if let result = evidence(up ? current : previous, up ? previous : current,
                                             area, scale, dy, direction) { options.append(result) }
                }
            }
        }
        // 首次比较两个方向。锁定后仅在滚轮与高精度匹配一致时跳过反向复核。
        let primary = locked ?? hint ?? .down
        evaluate(primary)
        if locked == nil || hint != locked || !options.contains(where: { $0.cost < 0.05 && $0.seamOK }) {
            evaluate(primary.opposite)
        }
        options.sort { $0.cost < $1.cost }
        guard let best = options.first, best.agreement >= 0.6, best.cost < 20, best.seamOK else { return .failed }
        let margin = (options.first {
            $0.direction != best.direction || abs($0.offset - best.offset) > radius
        }?.cost ?? 90) - best.cost
        let support = best.direction == locked ? votes.filter { abs($0 - best.offset) <= radius }.count : 0
        guard margin > 0.8 || (best.cost < 0.05 && margin > 0.25) || (margin > 0.15 && support >= 2) else { return .failed }
        if best.offset < 3 { return .noMovement }
        let confidence = 0.55 * best.agreement + 0.3 * (1 - best.cost / 20) + 0.15 * min(1, margin / 6)
        guard confidence >= 0.64 else { return .failed }
        if let locked, best.direction != locked { return .reverse }
        let edge = locked == nil
            ? detectFixedEdge(previous: previous, current: current, shift: best.offset, direction: best.direction)
            : fixedEdge
        return .matched(ScrollMatch(direction: best.direction, shift: best.offset, fixedEdge: edge))
    }

    private static func detectFixedEdge(
        previous: PixelFrame,
        current: PixelFrame,
        shift: Int,
        direction: ScrollDirection
    ) -> Int {
        guard shift > 0 else { return 0 }
        let height = current.height
        let width = current.width
        let maximum = min(
            height - shift - 2,
            height * 35 / 100
        )
        guard maximum > 0 else { return 0 }
        let rowStep = max(1, width / 80)
        var count = 0
        var unknown = 0
        var textured = false
        var fixedTexture = false
        let up = direction == .up
        let edgeIndex = (up ? 0 : height - 1) * current.bytesPerRow
        for offset in 0..<maximum {
            let currentY = up ? offset : height - 1 - offset
            let previousMovedY = currentY + (up ? -shift : shift)
            var fixedDifference = 0.0
            var movedDifference = 0.0
            var samples = 0
            let currentRow = currentY * current.bytesPerRow
            let fixedRow = currentY * previous.bytesPerRow
            let movedRow = (0..<height).contains(previousMovedY)
                ? previousMovedY * previous.bytesPerRow
                : nil
            var x = 0
            while x < width {
                let currentIndex = currentRow + x * 4
                // 纯色页边或行间空白也可能暂时不动，不能据此剥离固定边缘。
                if abs(Int(current.pixels[currentIndex]) - Int(current.pixels[edgeIndex])) > 8 {
                    textured = true
                }
                let fixedIndex = fixedRow + x * 4
                let movedIndex = movedRow.map { $0 + x * 4 }
                fixedDifference += Double(
                    abs(Int(current.pixels[currentIndex])
                        - Int(previous.pixels[fixedIndex]))
                        + abs(Int(current.pixels[currentIndex + 1])
                            - Int(previous.pixels[fixedIndex + 1]))
                        + abs(Int(current.pixels[currentIndex + 2])
                            - Int(previous.pixels[fixedIndex + 2]))
                ) / 3.0
                if let movedIndex {
                    movedDifference += Double(
                        abs(Int(current.pixels[currentIndex])
                            - Int(previous.pixels[movedIndex]))
                            + abs(Int(current.pixels[currentIndex + 1])
                                - Int(previous.pixels[movedIndex + 1]))
                            + abs(Int(current.pixels[currentIndex + 2])
                                - Int(previous.pixels[movedIndex + 2]))
                    ) / 3.0
                } else {
                    movedDifference += 255
                }
                samples += 1
                x += rowStep
            }
            guard samples > 0 else { break }
            fixedDifference /= Double(samples)
            movedDifference /= Double(samples)
            if fixedDifference <= 4 &&
                movedDifference >= fixedDifference + 5 {
                count = offset + 1
                fixedTexture = textured
                unknown = 0
            } else if fixedDifference <= 8 && count > 0 {
                unknown += 1
                if unknown > 4 {
                    break
                }
            } else {
                break
            }
        }
        return count >= 6 && fixedTexture ? count : 0
    }
}

private final class HUDButton: NSButton {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool {
        true
    }
}

private final class ScrollCaptureOutlineView: NSView {
    override var isOpaque: Bool { false }

    override func draw(_ dirtyRect: NSRect) {
        super.draw(dirtyRect)
        NSColor.black.withAlphaComponent(0.55).setStroke()
        let outer = NSBezierPath(rect: bounds.insetBy(dx: 1, dy: 1))
        outer.lineWidth = 4
        outer.stroke()

        NSColor.systemOrange.setStroke()
        let inner = NSBezierPath(rect: bounds.insetBy(dx: 2, dy: 2))
        inner.lineWidth = 2
        inner.stroke()
    }
}

private final class ScrollCaptureOutlineController {
    private let panel: NSPanel

    init(selectionScreenRect: NSRect) {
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
        panel.contentView = ScrollCaptureOutlineView(
            frame: NSRect(origin: .zero, size: panel.frame.size)
        )
    }

    func show() {
        panel.orderFrontRegardless()
    }

    func close() {
        panel.orderOut(nil)
    }
}

private enum ScrollHUDLayout {
    static func frame(selection: NSRect, visible: NSRect) -> NSRect {
        let safe = visible.insetBy(dx: 10, dy: 10)
        let gap: CGFloat = 10
        let right = safe.maxX - selection.maxX - gap
        let left = selection.minX - safe.minX - gap
        let above = safe.maxY - selection.maxY - gap
        let below = selection.minY - safe.minY - gap
        let width = min(344, safe.width), height = min(236, safe.height)
        let minWidth = min(292, width), minHeight = min(176, height)
        func place(_ x: CGFloat, _ top: CGFloat, _ w: CGFloat, _ h: CGFloat) -> NSRect {
            let bounds = NSRect(x: x, y: top - h, width: w, height: h)
            return constrained(bounds, to: safe)
        }
        // 优先完整放在侧边，其次适当收窄或利用选区上下留白。
        if right >= width || (right >= minWidth && right >= left) {
            return place(selection.maxX + gap, selection.maxY, min(width, right), height)
        }
        if left >= minWidth {
            let w = min(width, left)
            return place(selection.minX - gap - w, selection.maxY, w, height)
        }
        if above >= height || (above >= minHeight && above >= below) {
            let h = min(height, above)
            return place(selection.minX, selection.maxY + gap + h, width, h)
        }
        if below >= minHeight {
            return place(selection.minX, selection.minY - gap, width, min(height, below))
        }
        // 近全屏时选覆盖最少的角落，保留可拖动的预览和独立操作行。
        let x = left > right ? safe.minX : safe.maxX - minWidth
        let compactHeight = min(204, height)
        let top = below > above ? safe.minY + compactHeight : safe.maxY
        return place(x, top, minWidth, compactHeight)
    }

    static func constrained(_ frame: NSRect, to bounds: NSRect) -> NSRect {
        var result = frame
        result.origin.x = max(bounds.minX, min(frame.minX, bounds.maxX - frame.width))
        result.origin.y = max(bounds.minY, min(frame.minY, bounds.maxY - frame.height))
        return result
    }
}

private final class ScrollHUDProgress: NSTextField {
    var dragBounds = NSRect.zero
    private var offset = NSPoint.zero
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }
    override func mouseDown(with event: NSEvent) { offset = event.locationInWindow }
    override func mouseDragged(with event: NSEvent) {
        guard let window else { return }
        let point = NSEvent.mouseLocation
        let frame = NSRect(origin: NSPoint(x: point.x - offset.x, y: point.y - offset.y), size: window.frame.size)
        window.setFrameOrigin(ScrollHUDLayout.constrained(frame, to: dragBounds).origin)
    }
}

private final class ScrollHUDPreview: NSImageView {
    var onClick: (() -> Void)?
    private var dragged = false
    private let seam = CALayer()
    func highlight(upward: Bool, fraction: CGFloat) {
        guard !isHidden, let layer else { return }
        if seam.superlayer == nil { layer.addSublayer(seam) }
        let h = min(bounds.height, bounds.width * (image?.size.height ?? 0) / max(1, image?.size.width ?? 1))
        guard h > 4 else { return }
        let extent = min(h - 2, max(2, fraction * h))
        let fromTop = upward != layer.isGeometryFlipped
        let y = (bounds.height - h) / 2 + (fromTop ? h - extent : extent)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        seam.frame = CGRect(x: 0, y: y - 1, width: bounds.width, height: 2)
        seam.backgroundColor = NSColor.systemTeal.cgColor
        seam.opacity = 0
        CATransaction.commit()
        let flash = CABasicAnimation(keyPath: "opacity")
        flash.fromValue = 1
        flash.toValue = 0
        flash.duration = 0.65
        seam.add(flash, forKey: "newRows")
    }

    var dragBounds = NSRect.zero
    private var offset = NSPoint.zero

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }
    override func mouseDown(with event: NSEvent) {
        dragged = false
        offset = event.locationInWindow
    }
    override func mouseUp(with event: NSEvent) {
        if !dragged { onClick?() }
    }
    override func mouseDragged(with event: NSEvent) {
        guard let window else { return }
        dragged = true
        let point = NSEvent.mouseLocation
        let frame = NSRect(x: point.x - offset.x, y: point.y - offset.y,
                           width: window.frame.width, height: window.frame.height)
        window.setFrameOrigin(ScrollHUDLayout.constrained(frame, to: dragBounds).origin)
    }
}

private final class ScrollCaptureHUDController {
    private let preview = ScrollHUDPreview()
    private let fold = HUDButton(title: scrollText("收起", "Hide"), target: nil, action: nil)
    var onExpand: (() -> Void)?
    private var folded = false
    private var enlarged = false
    private var normalSize = NSSize.zero
    private var transient: Timer?
    private var latestStatus = ("", "", NSColor.labelColor)
    private let selection: NSRect
    private let displayId: CGDirectDisplayID
    private let progress = ScrollHUDProgress(labelWithString: "")
    private let pauseButton = HUDButton(title: scrollText("暂停", "Pause"), target: nil, action: nil)
    private let undoButton = HUDButton(title: scrollText("撤销上段", "Undo"), target: nil, action: nil)
    var onPause: (() -> Void)?
    var onUndo: (() -> Void)?
    private let panel: NSPanel
    private let statusLabel = NSTextField(labelWithString: scrollText("请向上或向下滚动", "Scroll up or down"))
    private let detailLabel = NSTextField(labelWithString: scrollText("准备开始…", "Preparing…"))
    private let autoButton = HUDButton(
        title: scrollText("自动滚动", "Auto"),
        target: nil,
        action: nil
    )
    private let finishButton = HUDButton(
        title: scrollText("完成", "Done"),
        target: nil,
        action: nil
    )
    private let cancelButton = HUDButton(
        title: scrollText("取消", "Cancel"),
        target: nil,
        action: nil
    )
    var onAuto: (() -> Void)?
    var onFinish: (() -> Void)?
    var onCancel: (() -> Void)?

    init(selectionScreenRect: NSRect, displayId: CGDirectDisplayID) {
        self.selection = selectionScreenRect
        self.displayId = displayId
        panel = NSPanel(
            contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered, defer: false
        )
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.level = .screenSaver
        panel.becomesKeyOnlyIfNeeded = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [
            .canJoinAllSpaces,
            .fullScreenAuxiliary,
            .stationary,
            .ignoresCycle,
        ]
        panel.sharingType = .none

        panel.animationBehavior = .none
        let effect = NSVisualEffectView()
        effect.material = .hudWindow
        effect.blendingMode = .behindWindow
        effect.state = .active
        effect.wantsLayer = true
        effect.layer?.cornerRadius = 12
        effect.layer?.masksToBounds = true
        panel.contentView = effect

        statusLabel.font = .systemFont(ofSize: 14, weight: .semibold)
        statusLabel.textColor = .labelColor
        detailLabel.font = .systemFont(ofSize: 11)
        detailLabel.textColor = .secondaryLabelColor
        progress.font = .monospacedDigitSystemFont(ofSize: 11, weight: .medium)
        progress.textColor = .secondaryLabelColor
        progress.toolTip = scrollText("拖动此处移动面板", "Drag to move")
        fold.bezelStyle = .rounded
        fold.controlSize = .small
        fold.target = self
        fold.action = #selector(togglePreview)
        effect.addSubview(fold)
        for label in [statusLabel, detailLabel, progress] {
            label.usesSingleLineMode = true
            label.lineBreakMode = .byTruncatingTail
            effect.addSubview(label)
        }

        autoButton.target = self
        autoButton.action = #selector(startAutoScroll)
        autoButton.isHidden = true

        finishButton.keyEquivalent = "\r"
        finishButton.bezelColor = .controlAccentColor
        finishButton.target = self
        finishButton.action = #selector(finishCapture)

        cancelButton.keyEquivalent = "\u{1b}"
        cancelButton.keyEquivalentModifierMask = []
        cancelButton.toolTip = scrollText("取消长截图（Esc）", "Cancel capture (Esc)")
        cancelButton.target = self
        cancelButton.action = #selector(cancelCapture)

        pauseButton.target = self
        pauseButton.action = #selector(togglePause)
        undoButton.target = self
        undoButton.action = #selector(undoStep)
        for button in [pauseButton, undoButton, autoButton, cancelButton, finishButton] {
            button.bezelStyle = .rounded
            button.controlSize = .regular
            effect.addSubview(button)
        }
        preview.imageScaling = .scaleProportionallyUpOrDown
        preview.toolTip = scrollText("单击放大或还原，拖动移动面板", "Click to zoom or reset, drag to move")
        preview.onClick = { [weak self] in
            guard let self else { return }
            self.enlarged.toggle()
            self.resizePanel()
        }
        preview.wantsLayer = true
        preview.layer?.cornerRadius = 6
        preview.layer?.masksToBounds = true
        preview.layer?.backgroundColor = NSColor.black.withAlphaComponent(0.12).cgColor
        effect.addSubview(preview)
        layout(nil)
    }

    @objc private func togglePreview() {
        folded.toggle()
        enlarged = false
        resizePanel()
        if !folded { onExpand?() }
    }

    // 按钮直接锚定在面板底部，避免图片原始尺寸或较长的状态文案将按钮挤出屏幕。
    @objc private func layout(_ notification: Notification?) {
        guard let screen = NSScreen.screens.first(where: { screenNumber($0) == displayId }) ?? NSScreen.main
        else { return }
        let visible = screen.visibleFrame
        let frame = ScrollHUDLayout.frame(selection: selection, visible: visible)
        normalSize = frame.size
        preview.dragBounds = visible.insetBy(dx: 10, dy: 10)
        progress.dragBounds = preview.dragBounds
        resizePanel(origin: frame.origin)
    }

    private func resizePanel(origin: NSPoint? = nil) {
        // 保持操作行位置，展开后仍约束在当前显示器。
        let safe = preview.dragBounds
        var size = normalSize
        if folded {
            size.height = 114
        } else if enlarged {
            let factor = min(1.65, (safe.width - 24) / (normalSize.width - 24),
                             (safe.height - 122) / max(1, normalSize.height - 122))
            size.width = round((normalSize.width - 24) * factor) + 24
            size.height = round((normalSize.height - 122) * factor) + 122
        }
        let frame = NSRect(origin: origin ?? panel.frame.origin, size: size)
        panel.setFrame(ScrollHUDLayout.constrained(frame, to: safe), display: true)
        let w = size.width, h = size.height
        preview.isHidden = folded
        if !folded { preview.frame = NSRect(x: 12, y: 110, width: w - 24, height: h - 122) }
        fold.title = folded ? scrollText("展开", "Show") : scrollText("收起", "Hide")
        fold.frame = NSRect(x: w - 64, y: 84, width: 56, height: 23)
        progress.frame = NSRect(x: 12, y: 88, width: w - 78, height: 16)
        statusLabel.frame = NSRect(x: 12, y: 63, width: w - 24, height: 20)
        detailLabel.frame = NSRect(x: 12, y: 44, width: w - 24, height: 17)
        let buttonWidth = min(64, floor((w - 56) / 4))
        pauseButton.frame = NSRect(x: 8, y: 8, width: buttonWidth, height: 28)
        undoButton.frame = NSRect(x: 10 + buttonWidth, y: 8, width: buttonWidth + 20, height: 28)
        cancelButton.frame = NSRect(x: w - 10 - buttonWidth * 2, y: 8, width: buttonWidth, height: 28)
        finishButton.frame = NSRect(x: w - 8 - buttonWidth, y: 8, width: buttonWidth, height: 28)
    }

    func show() {
        NotificationCenter.default.addObserver(self, selector: #selector(layout(_:)),
            name: NSApplication.didChangeScreenParametersNotification, object: nil)
        panel.orderFrontRegardless()
    }

    func close() {
        transient?.invalidate()
        NotificationCenter.default.removeObserver(self)
        panel.orderOut(nil)
    }

    private func display(_ message: (String, String, NSColor)) {
        statusLabel.stringValue = message.0
        detailLabel.stringValue = message.1
        statusLabel.textColor = message.2
    }

    func update(status: String, detail: String, color: NSColor = .labelColor, ongoing: Bool = false) {
        latestStatus = (status, detail, color)
        if ongoing && transient != nil { return }
        transient?.invalidate()
        transient = nil
        display(latestStatus)
    }

    func flash(_ title: String, detail: String, warning: Bool = false) {
        transient?.invalidate()
        display((title, detail, warning ? .systemOrange : .systemGreen))
        let timer = Timer(timeInterval: 1.35, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.transient = nil
                self.display(self.latestStatus)
            }
        }
        transient = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    func refresh(_ stitcher: ScrollStitcher, paused: Bool, added: Int = 0) {
        if !folded, let image = stitcher.preview(maxWidth: Int(preview.bounds.width * 2),
                                        maxHeight: Int(preview.bounds.height * 2)) {
            preview.image = NSImage(cgImage: image, size: .zero)
            if added > 0 {
                let rows = CGFloat(stitcher.outputWidth) * CGFloat(image.height) / CGFloat(image.width)
                preview.highlight(upward: stitcher.direction == .up, fraction: CGFloat(added) / max(1, rows))
            }
        }
        let title = stitcher.direction?.previewTitle ?? scrollText("选区预览", "Preview")
        progress.stringValue = scrollText("\(title) · \(stitcher.acceptedFrames + 1) 段 · \(stitcher.outputWidth) × \(stitcher.outputHeight)", "\(title) · \(stitcher.acceptedFrames + 1) · \(stitcher.outputWidth) × \(stitcher.outputHeight)")
        if stitcher.parts > 1 { progress.stringValue += scrollText(" · \(stitcher.parts) 张", " · \(stitcher.parts) images") }
        progress.toolTip = progress.stringValue + scrollText(" px · 拖动移动面板", " px · Drag to move")
        undoButton.isEnabled = stitcher.canUndo
        pauseButton.title = paused ? scrollText("继续", "Resume") : scrollText("暂停", "Pause")
    }

    @objc private func togglePause() { onPause?() }
    @objc private func undoStep() { onUndo?() }

    func markAutoActive(_ active: Bool) {
        autoButton.isEnabled = !active
        autoButton.title = active ? scrollText("自动滚动中", "Auto-scroll") : scrollText("自动滚动", "Auto")
    }

    @objc private func startAutoScroll() {
        onAuto?()
    }

    @objc private func finishCapture() {
        onFinish?()
    }

    @objc private func cancelCapture() {
        onCancel?()
    }
}

@MainActor
final class ScrollCaptureController {
    private let request: CaptureRequest
    private let session: ScreenCaptureSession
    private let displayId: CGDirectDisplayID
    private let selection: NSRect
    private let screenFrame: NSRect
    private var initialCapture: DisplayCapture?
    private let completion: (Result<ScrollCaptureOutput, Error>) -> Void
    private let globalSelection: NSRect
    private let cropRect: CGRect
    private let hud: ScrollCaptureHUDController
    private let selectionOutline: ScrollCaptureOutlineController
    private var stitcher: ScrollStitcher?
    private var globalScrollMonitor: Any?
    private var localScrollMonitor: Any?
    private var pollTimer: Timer?
    private var autoTask: Task<Void, Never>?
    private var paused = false
    private var undoPending = false
    private var refreshAfterCapture = false
    private var captureInFlight = false
    private var autoScrollActive = false
    private var finishing = false
    private var finishRequested = false
    private var finalizing = false
    private let exportProgress = Progress(totalUnitCount: -1)
    var onClose: (() -> Void)?
    private var canceled = false
    private var lastScrollAt: TimeInterval = 0
    private var lastCaptureAt: TimeInterval = 0
    private var fastUntil: TimeInterval = 0
    private var speedSampleStart: TimeInterval = 0
    private var scrollDistance: CGFloat = 0
    private var lastSpeedWarning: TimeInterval = 0
    private var noNewContentCount = 0
    private var lastAdvance: TimeInterval = 0
    // 主线程仅在采集任务完成时同步方向，避免读取后台正在修改的拼接状态。
    private var direction: ScrollDirection?
    private var wheelHint: ScrollDirection?
    private var prompt: String {
        direction.map { scrollText("请\($0.label)滚动", "Scroll \($0.label)") } ?? scrollText("请向上或向下滚动", "Scroll up or down")
    }
    private var scrollAttempts = 0
    private var recovering = false
    private var reachedLimit = false

    init(
        request: CaptureRequest,
        session: ScreenCaptureSession,
        displayId: CGDirectDisplayID,
        selection: NSRect,
        screenFrame: NSRect,
        initialCapture: DisplayCapture,
        regionOnly: Bool = false,
        completion: @escaping (Result<ScrollCaptureOutput, Error>) -> Void
    ) {
        self.request = request
        self.session = session
        self.displayId = displayId
        self.selection = selection
        self.screenFrame = screenFrame
        self.initialCapture = initialCapture
        self.completion = completion
        globalSelection = NSRect(
            x: screenFrame.minX + selection.minX,
            y: screenFrame.maxY - selection.maxY,
            width: selection.width,
            height: selection.height
        )
        let image = initialCapture.image
        let scaleX = CGFloat(image.width) / max(initialCapture.logicalSize.width, 1)
        let scaleY = CGFloat(image.height) / max(initialCapture.logicalSize.height, 1)
        cropRect = regionOnly ? CGRect(x: 0, y: 0, width: image.width, height: image.height) : CGRect(
            x: floor(selection.minX * scaleX),
            y: floor(selection.minY * scaleY),
            width: ceil(selection.width * scaleX),
            height: ceil(selection.height * scaleY)
        ).integral.intersection(
            CGRect(x: 0, y: 0, width: image.width, height: image.height)
        ).integral
        hud = ScrollCaptureHUDController(
            selectionScreenRect: globalSelection, displayId: displayId
        )
        selectionOutline = ScrollCaptureOutlineController(
            selectionScreenRect: globalSelection
        )
        hud.onExpand = { [weak self] in
            guard let self, !self.finalizing, let stitcher = self.stitcher else { return }
            if self.captureInFlight { self.refreshAfterCapture = true; return }
            self.hud.refresh(stitcher, paused: self.paused)
        }
        hud.onUndo = { [weak self] in self?.requestUndo() }
        hud.onPause = { [weak self] in self?.togglePause() }
        hud.onAuto = { [weak self] in self?.startAutoScroll() }
        hud.onFinish = { [weak self] in
            self?.finish()
        }
        hud.onCancel = { [weak self] in self?.cancel() }
    }

    func start() {
        do {
            guard let cropped = initialCapture?.image.cropping(to: cropRect) else {
                throw ScrollCaptureError.image(scrollText("长截图选区无效", "Invalid capture area"))
            }
            initialCapture = nil
            let first = try PixelFrame(cgImage: cropped)
            stitcher = try ScrollStitcher(firstFrame: first)
        } catch {
            completion(.failure(error))
            return
        }
        hud.update(
            status: prompt,
            detail: scrollText("仅框选滚动内容效果最好 · 按 Esc 取消", "Select scrolling content · Esc cancels")
        )
        if let stitcher { hud.refresh(stitcher, paused: false) }
        selectionOutline.show()
        hud.show()
        installManualMonitors()
        applicationUnderScreenRect(globalSelection)?.activate(options: [])
    }

    private func togglePause() {
        guard !finishing, !reachedLimit, let stitcher else { return }
        paused.toggle()
        if paused { pollTimer?.invalidate() }
        if !captureInFlight { hud.refresh(stitcher, paused: paused) }
        hud.update(status: paused ? scrollText("已暂停", "Paused") : prompt,
                   detail: paused ? scrollText("继续前请将页面对齐到预览位置", "Align with preview before resuming") : scrollText("等待匹配滚动内容", "Waiting for scrolling content"))
        if !paused { beginManualCapture() }
    }

    private func requestUndo() {
        guard !finishing, let stitcher else { return }
        paused = true
        pollTimer?.invalidate()
        if captureInFlight { undoPending = true; return }
        undoPending = false
        direction = stitcher.direction
        if stitcher.undo() {
            reachedLimit = false
            noNewContentCount = 0
            recovering = false
            scrollAttempts = 0
            wheelHint = nil
            let back = direction?.opposite.label ?? ""
            hud.update(status: scrollText("已撤销上一段", "Last part removed"), detail: scrollText("请\(back)回滚到预览位置，再点击继续", "Scroll \(back) to preview, then resume"))
        } else {
            hud.update(status: scrollText("已暂停", "Paused"), detail: scrollText("没有可撤销的内容", "Nothing to undo"))
        }
        hud.refresh(stitcher, paused: true)
    }

    private func installManualMonitors() {
        globalScrollMonitor = NSEvent.addGlobalMonitorForEvents(
            matching: .scrollWheel
        ) { [weak self] event in
            performOnMain {
                MainActor.assumeIsolated { self?.handleScroll(event) }
            }
        }
        localScrollMonitor = NSEvent.addLocalMonitorForEvents(
            matching: .scrollWheel
        ) { [weak self] event in
            self?.handleScroll(event)
            return event
        }
        scheduleCapture(after: 0.18)
    }

    private func scheduleCapture(after delay: TimeInterval) {
        pollTimer?.invalidate()
        guard !paused, !finishing, !canceled, !reachedLimit, !autoScrollActive else { return }
        let timer = Timer(timeInterval: delay, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated { self?.beginManualCapture() }
        }
        timer.tolerance = min(0.04, delay / 6)
        RunLoop.main.add(timer, forMode: .common)
        pollTimer = timer
    }

    private func reschedule() {
        let now = ProcessInfo.processInfo.systemUptime
        let active = now - max(lastScrollAt, lastAdvance) < 0.7
        let interval = now < fastUntil ? 0.065 : active ? 0.125 : 0.7
        scheduleCapture(after: max(0.012, interval - (now - lastCaptureAt)))
    }

    private func removeMonitors() {
        if let monitor = globalScrollMonitor {
            NSEvent.removeMonitor(monitor)
            globalScrollMonitor = nil
        }
        if let monitor = localScrollMonitor {
            NSEvent.removeMonitor(monitor)
            localScrollMonitor = nil
        }
        pollTimer?.invalidate()
        pollTimer = nil
    }

    private func handleScroll(_ event: NSEvent) {
        guard !finishing, !paused, !reachedLimit,
              !autoScrollActive else {
            return
        }
        let point = NSEvent.mouseLocation
        guard globalSelection.insetBy(dx: -28, dy: -28).contains(point) else {
            return
        }
        let now = ProcessInfo.processInfo.systemUptime
        if abs(event.scrollingDeltaY) < 0.5 {
            return
        }
        // 一次手势可能带来数十个惯性事件，不能按事件数判定到顶或到底。
        let hint: ScrollDirection = event.scrollingDeltaY < 0 ? .down : .up
        let newGesture = event.phase.contains(.began) || now - lastScrollAt > 0.25 || wheelHint != hint
        if hint != direction || recovering {
            scrollAttempts = 0
        } else if newGesture && event.momentumPhase.isEmpty {
            scrollAttempts += 1
        }
        wheelHint = hint
        lastScrollAt = now
        if abs(event.scrollingDeltaY) > 16 { fastUntil = now + 0.28 }
        if !captureInFlight && now - lastCaptureAt >= 0.06 { beginManualCapture() }
        // 短时间内滚过大半个选区会损失帧间重叠，按选区高度判断，避免仅凭单次滚轮值报警。
        if newGesture || now - speedSampleStart > 0.16 {
            speedSampleStart = now
            scrollDistance = 0
        }
        scrollDistance += abs(event.scrollingDeltaY) * (event.hasPreciseScrollingDeltas ? 1 : 10)
        if !recovering {
            hud.update(status: direction.map { scrollText("正在\($0.label)拼接", "Scrolling \($0.label)") } ?? scrollText("正在识别滚动方向", "Detecting direction"),
                       detail: scrollText("缓慢滚动，系统会自动记录新增内容", "Scroll slowly to capture more"), ongoing: true)
            if scrollDistance > max(60, globalSelection.height * 0.65), now - lastSpeedWarning > 1.8 {
                lastSpeedWarning = now
                hud.flash(scrollText("滚动过快，请放慢速度", "Slow down"), detail: scrollText("保留画面重叠，避免漏截内容", "Keep some overlap between frames"), warning: true)
            }
        }
    }

    private func beginManualCapture(final: Bool = false) {
        guard !captureInFlight, !paused, !reachedLimit,
              (!finishing || final),
              !canceled,
              let stitcher else {
            return
        }
        pollTimer?.invalidate()
        captureInFlight = true
        lastCaptureAt = ProcessInfo.processInfo.systemUptime
        let hint = lastCaptureAt - lastScrollAt < 0.35 ? wheelHint : nil
        let captureSession = session
        let targetDisplayId = displayId
        let targetRegion = selection
        Task.detached(priority: .userInitiated) { [weak self] in
            do {
                let cropped = try await captureSession.captureRegion(displayId: targetDisplayId, selection: targetRegion)
                let pixelFrame = try PixelFrame(cgImage: cropped)
                let outcome = stitcher.add(pixelFrame, hint: hint)
                performOnMain {
                    MainActor.assumeIsolated {
                        guard let self, !self.canceled else { return }
                        self.captureInFlight = false
                        if self.undoPending && !self.finishing { self.requestUndo(); return }
                        self.handle(outcome: outcome, stitcher: stitcher)
                        if final, case .noMatch = outcome { self.reviewLastFrame(); return }
                        if self.paused {
                            self.hud.refresh(stitcher, paused: true)
                            self.hud.update(status: scrollText("已暂停", "Paused"), detail: scrollText("继续前请将页面对齐到预览位置", "Align with preview before resuming"))
                        }
                        if self.finishRequested { self.finishAfterCapture(final: final) }
                        else { self.reschedule() }
                    }
                }
            } catch {
                performOnMain {
                    MainActor.assumeIsolated {
                        guard let self, !self.canceled else { return }
                        self.captureInFlight = false
                        if final { self.reviewLastFrame(); return }
                        self.hud.update(
                            status: scrollText("抓帧失败", "Could not capture frame"),
                            detail: error.localizedDescription
                        )
                        if self.undoPending && !self.finishing { self.requestUndo(); return }
                        if self.finishRequested { self.finishAfterCapture(final: final) }
                        else { self.reschedule() }
                    }
                }
            }
        }
    }

    private func captureAndAppend() async {
        guard !captureInFlight,
              !finishing,
              !canceled,
              let stitcher else {
            return
        }
        captureInFlight = true
        defer {
            captureInFlight = false
            if finishRequested && !canceled {
                generateFinalImage()
            }
        }
        lastCaptureAt = ProcessInfo.processInfo.systemUptime
        do {
            let cropped = try await session.captureRegion(displayId: displayId, selection: selection)
            guard !finishing, !canceled else { return }
            let pixelFrame = try PixelFrame(cgImage: cropped)
            let outcome = await Task.detached(priority: .userInitiated) {
                stitcher.add(pixelFrame)
            }.value
            handle(outcome: outcome, stitcher: stitcher)
        } catch ScrollCaptureError.limit {
            reachedLimit = true
            stopAutoScroll()
            hud.update(
                status: scrollText("已达到最大高度", "Height limit reached"),
                detail: scrollText("可以点击完成保存当前长截图", "Click Done to save")
            )
        } catch {
            hud.update(
                status: scrollText("抓帧失败", "Could not capture frame"),
                detail: error.localizedDescription
            )
        }
    }

    private func handle(
        outcome: ScrollAppendOutcome,
        stitcher: ScrollStitcher
    ) {
        if refreshAfterCapture {
            refreshAfterCapture = false
            hud.refresh(stitcher, paused: paused)
        }
        switch outcome {
        case .appended(let shift, _):
            let first = direction == nil
            direction = stitcher.direction
            hud.refresh(stitcher, paused: paused, added: shift)
            noNewContentCount = 0
            scrollAttempts = 0
            lastAdvance = ProcessInfo.processInfo.systemUptime
            let status = recovering ? scrollText("已重新对齐", "Aligned") : scrollText("正在\(direction?.label ?? "")拼接", "Scrolling \(direction?.label ?? "")")
            recovering = false
            hud.update(status: status, detail: scrollText("新增 \(shift) px · 总高度 \(stitcher.outputHeight) px", "+\(shift) px · \(stitcher.outputHeight) px total"),
                       color: .systemGreen, ongoing: true)
            if first, let direction {
                hud.flash(scrollText("已锁定\(direction.label)拼接", "Locked · Scroll \(direction.label)"), detail: scrollText("反向滚动仅用于重新对齐", "Reverse only to realign"))
            }
        case .noMovement:
            noNewContentCount += 1
            let now = ProcessInfo.processInfo.systemUptime
            if recovering {
                recovering = false
                scrollAttempts = 0
                noNewContentCount = 0
                hud.update(status: scrollText("已回到上次位置", "Back at previous position"), detail: prompt)
            } else if direction == nil, lastScrollAt > 0, now - lastScrollAt > 0.45 {
                hud.update(status: prompt, detail: scrollText("检测到有效位移后将锁定拼接方向", "Scroll to lock direction"))
            } else if stitcher.acceptedFrames > 0, scrollAttempts >= 2, noNewContentCount >= 3,
                      now - lastAdvance > 0.55, now - lastScrollAt < 1.8 {
                hud.update(status: direction == .up ? scrollText("可能已到顶", "Top reached?") : scrollText("可能已到底", "Bottom reached?"), detail: scrollText("如有延迟加载可继续滚动，或点击完成", "Scroll to load more or click Done"))
            }
            if autoScrollActive && noNewContentCount >= 8 { stopAutoScroll() }
        case .reverse:
            noNewContentCount = 0
            scrollAttempts = 0
            recovering = true
            hud.update(status: scrollText("已锁定\(direction?.label ?? "")拼接", "Locked · Scroll \(direction?.label ?? "")"), detail: scrollText("\(prompt)回到预览位置，已截内容会保留", "\(prompt) to realign"))
        case .noMatch:
            noNewContentCount = 0
            scrollAttempts = 0
            recovering = true
            let tip = direction.map { scrollText("请对齐预览位置，再慢慢\($0.label)滚动", "Align with preview, then scroll \($0.label)") } ?? scrollText("请回到起始位置，再缓慢向上或向下滚动", "Return to start and scroll slowly")
            let nowIsFast = ProcessInfo.processInfo.systemUptime - lastSpeedWarning < 1.5
            hud.update(status: nowIsFast ? scrollText("滚动过快，已保留上段", "Too fast · Last part kept") : scrollText("暂未对齐，已保留上段", "No match · Last part kept"), detail: tip, color: .systemOrange)
        case .heightLimit:
            reachedLimit = true
            stopAutoScroll()
            hud.update(
                status: scrollText("已达到最大高度", "Height limit reached"),
                detail: scrollText("点击完成即可保存当前内容", "Click Done to save")
            )
        }
    }

    private func startAutoScroll() {
        guard !autoScrollActive,
              !finishing,
              !reachedLimit else {
            return
        }
        let options = [
            kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true,
        ] as CFDictionary
        guard AXIsProcessTrustedWithOptions(options) else {
            hud.update(
                status: scrollText("需要辅助功能权限", "Accessibility access required"),
                detail: scrollText("在系统设置中允许柯基盒控制滚动后再点击自动滚动", "Allow CorgiBox in System Settings")
            )
            return
        }
        autoScrollActive = true
        hud.markAutoActive(true)
        hud.update(
            status: scrollText("自动滚动中", "Auto-scroll"),
            detail: scrollText("按 Esc 取消，或点击完成保存", "Esc to cancel or Done to save")
        )
        autoTask = Task { [weak self] in
            await self?.autoScrollLoop()
        }
    }

    private func autoScrollLoop() async {
        while autoScrollActive && !Task.isCancelled && !finishing {
            await postScrollStep()
            try? await Task.sleep(nanoseconds: 300_000_000)
            guard autoScrollActive, !Task.isCancelled else {
                return
            }
            await captureAndAppend()
            if reachedLimit {
                return
            }
            try? await Task.sleep(nanoseconds: 90_000_000)
        }
    }

    private func postScrollStep() async {
        let primaryHeight = NSScreen.screens.first?.frame.height
            ?? screenFrame.height
        let center = globalSelection
        let quartzPoint = CGPoint(
            x: center.midX,
            y: primaryHeight - center.midY
        )
        for tick in 0..<3 {
            if let event = CGEvent(
                scrollWheelEvent2Source: nil,
                units: .line,
                wheelCount: 1,
                wheel1: direction == .up ? 3 : -3,
                wheel2: 0,
                wheel3: 0
            ) {
                event.location = quartzPoint
                event.post(tap: .cgSessionEventTap)
            }
            if tick < 2 {
                try? await Task.sleep(nanoseconds: 16_000_000)
            }
        }
    }

    private func stopAutoScroll() {
        autoScrollActive = false
        autoTask?.cancel()
        autoTask = nil
        hud.markAutoActive(false)
        if !captureInFlight { reschedule() }
    }

    private func finish() {
        guard !finishing else { return }
        finishing = true
        finishRequested = true
        stopAutoScroll()
        removeMonitors()
        hud.update(status: scrollText("正在收尾", "Finishing"), detail: scrollText("正在检查最后一段…", "Checking last frame…"))
        if !captureInFlight { finishAfterCapture(final: false) }
    }

    private func reviewLastFrame() {
        finishing = false
        finishRequested = false
        paused = true
        if let stitcher { hud.refresh(stitcher, paused: true) }
        hud.update(status: scrollText("末段未对齐，已暂停", "Last part unmatched · Paused"), detail: scrollText("回滚后继续，或再次点击完成仅保存预览中的内容", "Realign or click Done to save preview"))
        installManualMonitors()
    }

    private func finishAfterCapture(final: Bool) {
        if final || paused || reachedLimit {
            generateFinalImage()
            return
        }
        // 等待触控板惯性结束。暂停、撤销后完成时不重新追加已经丢弃的内容。
        let timer = Timer(timeInterval: 0.24, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated { self?.beginManualCapture(final: true) }
        }
        pollTimer = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    private func generateFinalImage() {
        guard finishRequested,
              !finalizing,
              !canceled,
              let stitcher else {
            return
        }
        finalizing = true
        let outputPath = request.outputPath
        hud.update(status: scrollText("正在保存", "Saving"), detail: stitcher.parts > 1 ? scrollText("各段将保存到历史，先打开第一张", "Parts saved to History · Opening first") : scrollText("正在生成长截图…", "Building image…"))
        DispatchQueue.global(qos: .userInitiated).async { [weak self, stitcher, exportProgress] in
            let result = Result {
                try Self.export(stitcher, to: URL(fileURLWithPath: outputPath), progress: exportProgress)
            }
            performOnMain {
                MainActor.assumeIsolated {
                    guard let self else { return }
                    if self.canceled {
                        // 等待写入线程结束后再清理，防止留下半张图或重复回调。
                        if case .success(let output) = result {
                            for part in output.parts { try? FileManager.default.removeItem(atPath: part.path) }
                        }
                        self.completion(.failure(ScrollCaptureError.cancelled))
                        return
                    }
                    self.closeOverlays()
                    self.completion(result)
                }
            }
        }
    }

    nonisolated fileprivate static func export(
        _ stitcher: ScrollStitcher, to url: URL, progress: Progress? = nil
    ) throws -> ScrollCaptureOutput {
        var files: [URL] = [], parts: [ScrollPart] = []
        do {
            for index in 0..<stitcher.parts {
                try autoreleasepool {
                    if progress?.isCancelled == true { throw ScrollCaptureError.cancelled }
                    guard let image = stitcher.finish(page: index) else { throw ScrollCaptureError.image(scrollText("无法生成长截图", "Could not generate image")) }
                    let output = index == 0 ? url : url.deletingPathExtension()
                        .appendingPathExtension("part-\(index + 1).png")
                    files.append(output)
                    try writePNG(image, to: output)
                    if progress?.isCancelled == true { throw ScrollCaptureError.cancelled }
                    parts.append(ScrollPart(path: output.path, width: image.width, height: image.height,
                                            preview: thumbnail(image)))
                }
            }
        } catch {
            for file in files { try? FileManager.default.removeItem(at: file) }
            throw error
        }
        let first = parts[0]
        return ScrollCaptureOutput(parts: parts, path: first.path, width: first.width, height: first.height)
    }

    nonisolated private static func thumbnail(_ image: CGImage) -> Data? {
        let ratio = min(1, min(320 / Double(image.width), 240 / Double(image.height)))
        let w = max(1, Int(Double(image.width) * ratio)), h = max(1, Int(Double(image.height) * ratio))
        let data = NSMutableData()
        guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8,
                                  bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
              let dest = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)
        else { return nil }
        ctx.interpolationQuality = .low
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        guard let scaled = ctx.makeImage() else { return nil }
        CGImageDestinationAddImage(dest, scaled, nil)
        return CGImageDestinationFinalize(dest) ? data as Data : nil
    }

    private func closeOverlays() {
        hud.close()
        selectionOutline.close()
        onClose?()
    }

    func cancel() {
        // 收尾时还可能在等抓帧、惯性滚动或 PNG 编码，仍须立即撤掉浮窗。
        guard !canceled else { return }
        canceled = true
        exportProgress.cancel()
        finishRequested = false
        finishing = true
        stopAutoScroll()
        removeMonitors()
        closeOverlays()
        if !finalizing { completion(.failure(ScrollCaptureError.cancelled)) }
    }

    nonisolated private static func writePNG(_ image: CGImage, to url: URL) throws {
        guard let destination = CGImageDestinationCreateWithURL(
            url as CFURL,
            UTType.png.identifier as CFString,
            1,
            nil
        ) else {
            throw ScrollCaptureError.image(scrollText("无法创建长截图文件", "Could not create image"))
        }
        CGImageDestinationAddImage(destination, image, nil)
        guard CGImageDestinationFinalize(destination) else {
            throw ScrollCaptureError.image(scrollText("无法写入长截图文件", "Could not write image"))
        }
    }
}
