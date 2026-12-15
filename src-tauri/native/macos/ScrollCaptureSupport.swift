import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import Darwin
import ImageIO
import UniformTypeIdentifiers

struct ScrollCaptureOutput {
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
            return "长截图已取消"
        case .permission:
            return "自动滚动需要辅助功能权限。请在系统设置中授权后重试"
        case .limit:
            return "长截图已达到最大高度，请分段截取"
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
            throw ScrollCaptureError.image("截图为空")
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
            throw ScrollCaptureError.image("无法读取截图像素")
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
            let expectedHeight = frameHeight + 120 * (offsets.count - 1)
            guard let image = stitcher.finish(),
                  abs(image.height - expectedHeight) <= 2 else {
                fputs(
                    "scroll self-test failed: expected=\(expectedHeight) actual=\(stitcher.outputHeight)\n",
                    stderr
                )
                return false
            }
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

private struct ScrollMatch {
    let shift: Int
    let fixedBottom: Int
    let score: Double
    let moved: Bool
}

private enum ScrollMatchResult {
    case matched(ScrollMatch)
    case noMovement
    case failed
}

private enum ScrollAppendOutcome {
    case appended(shift: Int, totalHeight: Int)
    case noMovement
    case noMatch
    case heightLimit
}

private final class TiledCanvas {
    let width: Int
    private(set) var height = 0
    // 匿名临时文件随最后一个映射释放，取消、异常退出均不会遗留截图。
    private let spool = tmpfile()
    deinit { if let spool { fclose(spool) } }
    private let bytesPerRow: Int
    private let maxHeight: Int
    private let maxPixels: Int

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
        rowCount: Int
    ) throws {
        guard frame.width == width,
              startRow >= 0,
              rowCount > 0,
              startRow + rowCount <= frame.height else {
            throw ScrollCaptureError.image("拼接区域无效")
        }
        let nextHeight = height + rowCount
        guard nextHeight <= maxHeight,
              nextHeight * width <= maxPixels else {
            throw ScrollCaptureError.limit
        }
        let start = startRow * frame.bytesPerRow
        let end = start + rowCount * bytesPerRow
        guard let spool else { throw ScrollCaptureError.image("无法创建长截图临时文件") }
        // 每次写入最多 512 行，避免数组扩容和最终 Data(pixels) 的整图复制。
        try frame.pixels.withUnsafeBytes { buffer in
            guard let base = buffer.baseAddress, end <= buffer.count else {
                throw ScrollCaptureError.image("截图数据不完整")
            }
            for offset in stride(from: start, to: end, by: 512 * bytesPerRow) {
                let count = min(512 * bytesPerRow, end - offset)
                guard fwrite(base.advanced(by: offset), 1, count, spool) == count else {
                    throw ScrollCaptureError.image("写入长截图失败，请检查可用空间")
                }
            }
        }
        height = nextHeight
    }

    func removeTrailingRows(_ rowCount: Int) {
        let count = min(max(0, rowCount), height)
        guard count > 0 else { return }
        guard let spool, fseek(spool, -count * bytesPerRow, SEEK_CUR) == 0 else { return }
        height -= count
    }

    func makeImage() -> CGImage? {
        let length = bytesPerRow * height
        guard let spool, length > 0, fflush(spool) == 0, ftell(spool) == length,
              let address = mmap(nil, length, PROT_READ, MAP_PRIVATE, fileno(spool), 0),
              address != MAP_FAILED else { return nil }
        madvise(address, length, MADV_SEQUENTIAL)
        guard let provider = CGDataProvider(
            dataInfo: nil, data: address, size: length,
            releaseData: { _, data, size in munmap(UnsafeMutableRawPointer(mutating: data), size) }
        ) else {
            munmap(address, length)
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

private final class ScrollStitcher: @unchecked Sendable {
    private var previous: PixelFrame
    private var previousLuma: LumaFrame
    private let canvas: TiledCanvas
    private(set) var acceptedFrames = 0
    private(set) var lastShift = 0
    private var footerRows = 0
    private var footerDetached = false
    private var lastFrame: PixelFrame
    private var lastFingerprint: UInt64

    init(firstFrame: PixelFrame) throws {
        previous = firstFrame
        previousLuma = LumaFrame(firstFrame)
        lastFrame = firstFrame
        lastFingerprint = firstFrame.fingerprint
        canvas = TiledCanvas(width: firstFrame.width)
        try canvas.appendFull(firstFrame)
    }

    func add(_ frame: PixelFrame) -> ScrollAppendOutcome {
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
        if changeRatio < 0.012 {
            acceptNoMovement(
                frame,
                luma: currentLuma,
                fingerprint: fingerprint
            )
            return .noMovement
        }
        let result = Self.match(
            previous: previous,
            current: frame,
            previousLuma: previousLuma,
            currentLuma: currentLuma
        )
        switch result {
        case .failed:
            return .noMatch
        case .noMovement:
            acceptNoMovement(
                frame,
                luma: currentLuma,
                fingerprint: fingerprint
            )
            return .noMovement
        case .matched(let match):
            guard match.moved else {
                acceptNoMovement(
                    frame,
                    luma: currentLuma,
                    fingerprint: fingerprint
                )
                return .noMovement
            }
            guard match.shift > 0 else {
                return .noMatch
            }
            if !footerDetached {
                if match.fixedBottom > footerRows {
                    footerRows = match.fixedBottom
                }
                if footerRows > 0,
                   canvas.height >= footerRows {
                    canvas.removeTrailingRows(footerRows)
                    footerDetached = true
                }
            }
            let activeFooter = footerDetached
                ? footerRows
                : match.fixedBottom
            let available = max(0, frame.height - activeFooter)
            let newRows = min(match.shift, available)
            guard newRows >= 3 else {
                acceptNoMovement(
                    frame,
                    luma: currentLuma,
                    fingerprint: fingerprint
                )
                return .noMovement
            }
            let startRow = max(0, available - newRows)
            do {
                try canvas.append(
                    frame,
                    startRow: startRow,
                    rowCount: newRows
                )
            } catch ScrollCaptureError.limit {
                previous = frame
                previousLuma = currentLuma
                lastFrame = frame
                lastFingerprint = fingerprint
                lastShift = match.shift
                return .heightLimit
            } catch {
                return .noMatch
            }
            previous = frame
            previousLuma = currentLuma
            lastFrame = frame
            lastFingerprint = fingerprint
            lastShift = match.shift
            acceptedFrames += 1
            return .appended(
                shift: match.shift,
                totalHeight: canvas.height
            )
        }
    }

    func finish() -> CGImage? {
        if footerDetached,
           footerRows > 0,
           canvas.height + footerRows <= 30_000 {
            try? canvas.append(
                lastFrame,
                startRow: max(0, lastFrame.height - footerRows),
                rowCount: footerRows
            )
        }
        return canvas.makeImage()
    }

    var outputHeight: Int {
        canvas.height
    }

    private func acceptNoMovement(
        _ frame: PixelFrame,
        luma: LumaFrame,
        fingerprint: UInt64
    ) {
        previous = frame
        previousLuma = luma
        lastFrame = frame
        lastFingerprint = fingerprint
    }

    private static func match(
        previous: PixelFrame,
        current: PixelFrame,
        previousLuma: LumaFrame,
        currentLuma: LumaFrame
    ) -> ScrollMatchResult {
        let coarse = coarseOffset(
            previous: previousLuma,
            current: currentLuma
        )
        guard let coarse else {
            return .failed
        }
        let scaleY = Double(current.height) / Double(currentLuma.height)
        let center = Int(
            (Double(coarse.offset) * scaleY).rounded()
        )
        let radius = max(3, Int((8.0 / max(scaleY, 0.25)).rounded()))
        let lower = max(1, center - radius)
        let upper = min(
            Int(Double(current.height) * 0.82),
            center + radius
        )
        guard lower <= upper else {
            return .failed
        }
        var bestOffset = 0
        var bestScore = Double.infinity
        for offset in lower...upper {
            let score = physicalScore(
                previous: previous,
                current: current,
                offset: offset
            )
            if score < bestScore {
                bestScore = score
                bestOffset = offset
            }
        }
        let zeroScore = physicalScore(
            previous: previous,
            current: current,
            offset: 0
        )
        if bestOffset <= 0 ||
            bestScore > 22 ||
            (bestScore > zeroScore * 0.82 &&
                abs(bestScore - zeroScore) < 1.8) {
            return bestScore <= 22 ? .noMovement : .failed
        }
        let fixedBottom = detectFixedBottom(
            previous: previous,
            current: current,
            shift: bestOffset
        )
        return .matched(
            ScrollMatch(
                shift: bestOffset,
                fixedBottom: fixedBottom,
                score: bestScore,
                moved: true
            )
        )
    }

    private static func coarseOffset(
        previous: LumaFrame,
        current: LumaFrame
    ) -> (offset: Int, score: Double)? {
        guard previous.width == current.width,
              previous.height == current.height else {
            return nil
        }
        let height = current.height
        let width = current.width
        let top = max(2, height * 5 / 100)
        let bottom = max(2, height * 4 / 100)
        let maxOffset = min(
            height * 78 / 100,
            height - top - bottom - 24
        )
        guard maxOffset > 8 else {
            return nil
        }
        let columnMargin = max(1, width / 24)
        let usableWidth = width - columnMargin * 2
        let bandWidth = max(1, usableWidth / 3)
        var best: (offset: Int, score: Double)?
        for offset in 1...maxOffset {
            let overlap = height - bottom - offset - top
            guard overlap >= 24 else {
                continue
            }
            let rowStep = max(1, overlap / 56)
            var bandScores: [(score: Double, activity: Double)] = []
            for band in 0..<3 {
                let bandStart = columnMargin + band * bandWidth
                let bandEnd = band == 2
                    ? width - columnMargin
                    : bandStart + bandWidth
                let columnStep = max(1, max(1, bandEnd - bandStart) / 42)
                var sum = 0.0
                var lumaSum = 0.0
                var lumaSquareSum = 0.0
                var count = 0
                var y = top
                while y < height - bottom - offset {
                    let previousY = y + offset
                    var x = bandStart
                    while x < bandEnd {
                        sum += Double(abs(
                            previous.value(x: x, y: previousY)
                                - current.value(x: x, y: y)
                        ))
                        let luma = Double(current.value(x: x, y: y))
                        lumaSum += luma
                        lumaSquareSum += luma * luma
                        count += 1
                        x += columnStep
                    }
                    y += rowStep
                }
                guard count > 0 else {
                    bandScores.append((.infinity, 0))
                    continue
                }
                let mean = lumaSum / Double(count)
                let variance = max(
                    0,
                    lumaSquareSum / Double(count) - mean * mean
                )
                bandScores.append((
                    score: sum / Double(count),
                    activity: sqrt(variance)
                ))
            }
            let score = robustBandScore(bandScores)
            if best == nil || score < best!.score {
                best = (offset, score)
            }
        }
        return best
    }

    private static func physicalScore(
        previous: PixelFrame,
        current: PixelFrame,
        offset: Int
    ) -> Double {
        guard offset >= 0,
              offset < current.height,
              previous.width == current.width,
              previous.height == current.height else {
            return .infinity
        }
        let height = current.height
        let width = current.width
        let top = max(2, height * 5 / 100)
        let bottom = max(2, height * 4 / 100)
        let lower = top
        let upper = height - bottom - offset
        guard upper - lower >= 8 else {
            return .infinity
        }
        let rowStep = max(1, (upper - lower) / 96)
        let margin = max(2, width / 24)
        let usable = max(1, width - margin * 2)
        let bandWidth = max(1, usable / 3)
        var bands: [(score: Double, activity: Double)] = []
        for band in 0..<3 {
            let startX = margin + band * bandWidth
            let endX = band == 2
                ? width - margin
                : startX + bandWidth
            let columnStep = max(1, max(1, endX - startX) / 72)
            var sum = 0.0
            var lumaSum = 0.0
            var lumaSquareSum = 0.0
            var count = 0
            var y = lower
            while y < upper {
                let currentRow = y * current.bytesPerRow
                let previousRow = (y + offset) * previous.bytesPerRow
                var x = startX
                while x < endX {
                    let currentIndex = currentRow + x * 4
                    let previousIndex = previousRow + x * 4
                    let difference =
                        abs(Int(current.pixels[currentIndex])
                            - Int(previous.pixels[previousIndex]))
                        + abs(Int(current.pixels[currentIndex + 1])
                            - Int(previous.pixels[previousIndex + 1]))
                        + abs(Int(current.pixels[currentIndex + 2])
                            - Int(previous.pixels[previousIndex + 2]))
                    sum += Double(difference) / 3.0
                    let luma = Double(current.pixels[currentIndex])
                    lumaSum += luma
                    lumaSquareSum += luma * luma
                    count += 1
                    x += columnStep
                }
                y += rowStep
            }
            guard count > 0 else {
                bands.append((.infinity, 0))
                continue
            }
            let mean = lumaSum / Double(count)
            let variance = max(
                0,
                lumaSquareSum / Double(count) - mean * mean
            )
            bands.append((
                score: sum / Double(count),
                activity: sqrt(variance)
            ))
        }
        return robustBandScore(bands)
    }

    private static func robustBandScore(
        _ bands: [(score: Double, activity: Double)]
    ) -> Double {
        let active = bands
            .filter { $0.activity >= 1.0 }
            .map(\.score)
            .sorted()
        if !active.isEmpty {
            return active[active.count / 2]
        }
        let all = bands.map(\.score).sorted()
        return all[all.count / 2]
    }

    private static func detectFixedBottom(
        previous: PixelFrame,
        current: PixelFrame,
        shift: Int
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
        for offset in 0..<maximum {
            let currentY = height - 1 - offset
            let previousMovedY = currentY + shift
            var fixedDifference = 0.0
            var movedDifference = 0.0
            var samples = 0
            let currentRow = currentY * current.bytesPerRow
            let fixedRow = currentY * previous.bytesPerRow
            let movedRow = previousMovedY < height
                ? previousMovedY * previous.bytesPerRow
                : nil
            var x = 0
            while x < width {
                let currentIndex = currentRow + x * 4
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
        return count >= 6 ? count : 0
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

private final class ScrollCaptureHUDController {
    private let panelWidth: CGFloat = 360
    private let panelHeight: CGFloat = 105
    private let panel: NSPanel
    private let statusLabel = NSTextField(labelWithString: "请向下滚动")
    private let detailLabel = NSTextField(labelWithString: "准备开始…")
    private let autoButton = HUDButton(
        title: "自动滚动",
        target: nil,
        action: nil
    )
    private let finishButton = HUDButton(
        title: "完成",
        target: nil,
        action: nil
    )
    private let cancelButton = HUDButton(
        title: "取消",
        target: nil,
        action: nil
    )
    var onAuto: (() -> Void)?
    var onFinish: (() -> Void)?
    var onCancel: (() -> Void)?

    init(selectionScreenRect: NSRect) {
        panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 360, height: 105),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.level = .floating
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

        let effect = NSVisualEffectView(
            frame: NSRect(x: 0, y: 0, width: 360, height: 105)
        )
        effect.material = .hudWindow
        effect.blendingMode = .behindWindow
        effect.state = .active
        effect.wantsLayer = true
        effect.layer?.cornerRadius = 12
        effect.layer?.masksToBounds = true
        panel.contentView = effect

        let root = NSStackView()
        root.orientation = .vertical
        root.alignment = .leading
        root.spacing = 8
        root.translatesAutoresizingMaskIntoConstraints = false
        effect.addSubview(root)

        statusLabel.font = .systemFont(ofSize: 14, weight: .semibold)
        statusLabel.textColor = .labelColor
        detailLabel.font = .systemFont(ofSize: 11)
        detailLabel.textColor = .secondaryLabelColor
        detailLabel.lineBreakMode = .byTruncatingTail

        let buttons = NSStackView()
        buttons.orientation = .horizontal
        buttons.alignment = .centerY
        buttons.spacing = 8

        autoButton.bezelStyle = .rounded
        autoButton.controlSize = .small
        autoButton.target = self
        autoButton.action = #selector(startAutoScroll)
        autoButton.isHidden = true

        finishButton.bezelStyle = .rounded
        finishButton.controlSize = .small
        finishButton.keyEquivalent = "\r"
        finishButton.target = self
        finishButton.action = #selector(finishCapture)

        cancelButton.bezelStyle = .rounded
        cancelButton.controlSize = .small
        cancelButton.keyEquivalent = "\u{1b}"
        cancelButton.target = self
        cancelButton.action = #selector(cancelCapture)

        let spacer = NSView()
        spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)
        buttons.addArrangedSubview(autoButton)
        buttons.addArrangedSubview(spacer)
        buttons.addArrangedSubview(cancelButton)
        buttons.addArrangedSubview(finishButton)

        root.addArrangedSubview(statusLabel)
        root.addArrangedSubview(detailLabel)
        root.addArrangedSubview(buttons)
        buttons.widthAnchor.constraint(equalTo: root.widthAnchor).isActive = true
        NSLayoutConstraint.activate([
            root.leadingAnchor.constraint(equalTo: effect.leadingAnchor, constant: 16),
            root.trailingAnchor.constraint(equalTo: effect.trailingAnchor, constant: -16),
            root.topAnchor.constraint(equalTo: effect.topAnchor, constant: 14),
            root.bottomAnchor.constraint(equalTo: effect.bottomAnchor, constant: -14),
            detailLabel.widthAnchor.constraint(equalTo: root.widthAnchor),
        ])

        let screen = NSScreen.screens.first {
            $0.frame.intersects(selectionScreenRect)
        } ?? NSScreen.main
        let visible = screen?.visibleFrame
            ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        var originX = selectionScreenRect.minX
        var originY = selectionScreenRect.maxY + 8
        if originY + panelHeight > visible.maxY {
            originY = selectionScreenRect.minY - panelHeight - 8
        }
        originX = min(
            max(visible.minX + 8, originX),
            visible.maxX - panelWidth - 8
        )
        originY = min(
            max(visible.minY + 8, originY),
            visible.maxY - panelHeight - 8
        )
        panel.setFrameOrigin(NSPoint(x: originX, y: originY))
    }

    func show() {
        panel.orderFrontRegardless()
    }

    func close() {
        panel.orderOut(nil)
    }

    func update(status: String, detail: String) {
        statusLabel.stringValue = status
        detailLabel.stringValue = detail
    }

    func markAutoActive(_ active: Bool) {
        autoButton.isEnabled = !active
        autoButton.title = active ? "自动滚动中" : "自动滚动"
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
    private let initialCapture: DisplayCapture
    private let completion: (Result<ScrollCaptureOutput, Error>) -> Void
    private let globalSelection: NSRect
    private let cropRect: CGRect
    private let hud: ScrollCaptureHUDController
    private let selectionOutline: ScrollCaptureOutlineController
    private var stitcher: ScrollStitcher?
    private var globalScrollMonitor: Any?
    private var localScrollMonitor: Any?
    private var manualTimer: Timer?
    private var pollTimer: Timer?
    private var autoTask: Task<Void, Never>?
    private var captureInFlight = false
    private var autoScrollActive = false
    private var finishing = false
    private var finishRequested = false
    private var finalizing = false
    private var canceled = false
    private var lastScrollAt: TimeInterval = 0
    private var lastCaptureAt: TimeInterval = 0
    private var lastSettledCaptureAt: TimeInterval = 0
    private var noNewContentCount = 0
    private var reachedLimit = false

    init(
        request: CaptureRequest,
        session: ScreenCaptureSession,
        displayId: CGDirectDisplayID,
        selection: NSRect,
        screenFrame: NSRect,
        initialCapture: DisplayCapture,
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
        cropRect = CGRect(
            x: floor(selection.minX * scaleX),
            y: floor(selection.minY * scaleY),
            width: ceil(selection.width * scaleX),
            height: ceil(selection.height * scaleY)
        ).integral.intersection(
            CGRect(x: 0, y: 0, width: image.width, height: image.height)
        ).integral
        hud = ScrollCaptureHUDController(
            selectionScreenRect: globalSelection
        )
        selectionOutline = ScrollCaptureOutlineController(
            selectionScreenRect: globalSelection
        )
        hud.onAuto = { [weak self] in self?.startAutoScroll() }
        hud.onFinish = { [weak self] in
            self?.finish()
        }
        hud.onCancel = { [weak self] in self?.cancel() }
    }

    func start() {
        do {
            guard let cropped = initialCapture.image.cropping(to: cropRect) else {
                throw ScrollCaptureError.image("长截图选区无效")
            }
            let first = try PixelFrame(cgImage: cropped)
            stitcher = try ScrollStitcher(firstFrame: first)
        } catch {
            completion(.failure(error))
            return
        }
        hud.update(
            status: "请向下滚动",
            detail: "只框选滚动内容效果最好 · 0 帧"
        )
        hud.show()
        selectionOutline.show()
        installManualMonitors()
        applicationUnderScreenRect(globalSelection)?.activate(options: [])
    }

    private func installManualMonitors() {
        globalScrollMonitor = NSEvent.addGlobalMonitorForEvents(
            matching: .scrollWheel
        ) { [weak self] event in
            DispatchQueue.main.async {
                self?.handleScroll(event)
            }
        }
        localScrollMonitor = NSEvent.addLocalMonitorForEvents(
            matching: .scrollWheel
        ) { [weak self] event in
            self?.handleScroll(event)
            return event
        }
        let timer = Timer(
            timeInterval: 0.12,
            repeats: true
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.manualTick()
            }
        }
        RunLoop.main.add(timer, forMode: .common)
        manualTimer = timer

        let pollTimer = Timer(
            timeInterval: 0.16,
            repeats: true
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.pollManualFrame()
            }
        }
        RunLoop.main.add(pollTimer, forMode: .common)
        self.pollTimer = pollTimer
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
        manualTimer?.invalidate()
        manualTimer = nil
        pollTimer?.invalidate()
        pollTimer = nil
    }

    private func pollManualFrame() {
        guard !finishing,
              !autoScrollActive,
              !captureInFlight,
              !canceled else {
            return
        }
        beginManualCapture()
    }

    private func handleScroll(_ event: NSEvent) {
        guard !finishing,
              !autoScrollActive,
              !captureInFlight else {
            return
        }
        let point = NSEvent.mouseLocation
        guard globalSelection.insetBy(dx: -28, dy: -28).contains(point) else {
            return
        }
        let now = ProcessInfo.processInfo.systemUptime
        lastScrollAt = now
        if abs(event.scrollingDeltaY) < 0.5 {
            return
        }
        hud.update(
            status: "抓取滚动画面",
            detail: "向下滚动，系统会自动记录新增内容"
        )
    }

    private func manualTick() {
        guard !finishing,
              !autoScrollActive,
              !captureInFlight,
              lastScrollAt > 0 else {
            return
        }
        let now = ProcessInfo.processInfo.systemUptime
        let sinceScroll = now - lastScrollAt
        let sinceCapture = now - lastCaptureAt
        guard sinceScroll <= 0.9, sinceCapture >= 0.14 else {
            return
        }
        let needsSettledFrame =
            sinceScroll >= 0.42 &&
            lastSettledCaptureAt < lastScrollAt + 0.32
        if sinceScroll < 0.42 || needsSettledFrame {
            beginManualCapture()
        }
    }

    private func beginManualCapture() {
        guard !captureInFlight,
              !finishing,
              !canceled,
              let stitcher else {
            return
        }
        captureInFlight = true
        lastCaptureAt = ProcessInfo.processInfo.systemUptime
        if lastScrollAt > 0 &&
            lastCaptureAt - lastScrollAt >= 0.4 {
            lastSettledCaptureAt = lastCaptureAt
        }
        let captureSession = session
        let targetDisplayId = displayId
        let targetCropRect = cropRect
        Task.detached(priority: .userInitiated) { [weak self] in
            do {
                let capture = try await captureSession.capture(displayId: targetDisplayId)
                guard let cropped = capture.image.cropping(to: targetCropRect) else {
                    throw ScrollCaptureError.image("无法裁剪长截图画面")
                }
                let pixelFrame = try PixelFrame(cgImage: cropped)
                let outcome = stitcher.add(pixelFrame)
                performOnMain {
                    MainActor.assumeIsolated {
                        guard let self, !self.canceled else { return }
                        self.captureInFlight = false
                        self.handle(outcome: outcome, stitcher: stitcher)
                        if self.finishRequested {
                            self.generateFinalImage()
                        }
                    }
                }
            } catch {
                performOnMain {
                    MainActor.assumeIsolated {
                        guard let self, !self.canceled else { return }
                        self.captureInFlight = false
                        self.hud.update(
                            status: "抓帧失败",
                            detail: error.localizedDescription
                        )
                        if self.finishRequested {
                            self.generateFinalImage()
                        }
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
        if lastScrollAt > 0 &&
            lastCaptureAt - lastScrollAt >= 0.4 {
            lastSettledCaptureAt = lastCaptureAt
        }
        do {
            let capture = try await session.capture(displayId: displayId)
            guard !finishing, !canceled else {
                return
            }
            guard let cropped = capture.image.cropping(to: cropRect) else {
                throw ScrollCaptureError.image("无法裁剪长截图画面")
            }
            let pixelFrame = try PixelFrame(cgImage: cropped)
            let outcome = await Task.detached(priority: .userInitiated) {
                stitcher.add(pixelFrame)
            }.value
            handle(outcome: outcome, stitcher: stitcher)
        } catch ScrollCaptureError.limit {
            reachedLimit = true
            stopAutoScroll()
            hud.update(
                status: "已达到最大高度",
                detail: "可以点击完成保存当前长截图"
            )
        } catch {
            hud.update(
                status: "抓帧失败",
                detail: error.localizedDescription
            )
        }
    }

    private func handle(
        outcome: ScrollAppendOutcome,
        stitcher: ScrollStitcher
    ) {
        switch outcome {
        case .appended(let shift, let totalHeight):
            noNewContentCount = 0
            hud.update(
                status: "正在拼接",
                detail: "新增 \(shift)px · 总高度 \(totalHeight)px"
            )
        case .noMovement:
            noNewContentCount += 1
            if stitcher.acceptedFrames > 0 {
                hud.update(
                    status: autoScrollActive ? "等待新增内容" : "画面没有继续滚动",
                    detail: "完成后会保留已经拼接的部分"
                )
            }
            if autoScrollActive && noNewContentCount >= 8 {
                stopAutoScroll()
                hud.update(
                    status: "可能已到底",
                    detail: "已停止自动滚动，请检查后点击完成"
                )
            }
        case .noMatch:
            hud.update(
                status: "滚动可能过快",
                detail: "请稍微放慢滚动速度，或重新选择更窄的区域"
            )
        case .heightLimit:
            reachedLimit = true
            stopAutoScroll()
            hud.update(
                status: "已达到最大高度",
                detail: "点击完成即可保存当前内容"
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
                status: "需要辅助功能权限",
                detail: "在系统设置中允许柯基盒控制滚动后再点击自动滚动"
            )
            return
        }
        autoScrollActive = true
        hud.markAutoActive(true)
        hud.update(
            status: "自动滚动中",
            detail: "按 Esc 取消，或点击完成保存"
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
                wheel1: -3,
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
    }

    private func finish() {
        guard !finishing else { return }
        finishing = true
        finishRequested = true
        stopAutoScroll()
        removeMonitors()
        guard let stitcher else { return }
        hud.update(
            status: "正在生成图片",
            detail: "\(stitcher.outputHeight)px"
        )
        if !captureInFlight {
            generateFinalImage()
        }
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
        DispatchQueue.global(qos: .userInitiated).async { [weak self, stitcher] in
            let image = stitcher.finish()
            performOnMain {
                MainActor.assumeIsolated {
                    guard let self, !self.canceled else { return }
                    guard let image else {
                        self.closeOverlays()
                        self.completion(.failure(ScrollCaptureError.image("无法生成长截图")))
                        return
                    }
                    do {
                        try Self.writePNG(
                            image,
                            to: URL(fileURLWithPath: outputPath)
                        )
                        self.closeOverlays()
                        self.completion(.success(
                            ScrollCaptureOutput(
                                path: outputPath,
                                width: image.width,
                                height: image.height
                            )
                        ))
                    } catch {
                        self.closeOverlays()
                        self.completion(.failure(error))
                    }
                }
            }
        }
    }

    private func closeOverlays() {
        hud.close()
        selectionOutline.close()
    }

    private func cancel() {
        guard !finishing else { return }
        canceled = true
        finishing = true
        stopAutoScroll()
        removeMonitors()
        closeOverlays()
        completion(.failure(ScrollCaptureError.cancelled))
    }

    nonisolated private static func writePNG(_ image: CGImage, to url: URL) throws {
        guard let destination = CGImageDestinationCreateWithURL(
            url as CFURL,
            UTType.png.identifier as CFString,
            1,
            nil
        ) else {
            throw ScrollCaptureError.image("无法创建长截图文件")
        }
        CGImageDestinationAddImage(destination, image, nil)
        guard CGImageDestinationFinalize(destination) else {
            throw ScrollCaptureError.image("无法写入长截图文件")
        }
    }
}
