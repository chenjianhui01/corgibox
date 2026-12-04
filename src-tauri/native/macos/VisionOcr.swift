import Foundation
import ImageIO
import NaturalLanguage
import Vision

struct OcrRequest: Decodable {
    let id: String
    let imagePath: String
    let languages: [String]?
    let level: String?
    let languageCorrection: Bool?
}

struct OcrLine: Encodable {
    let text: String
    let confidence: Float
    let x: Double
    let y: Double
    let width: Double
    let height: Double
}

struct OcrResponse: Encodable {
    let id: String
    let lines: [OcrLine]?
    let language: String?
    let engine: String?
    let level: String?
    let durationMs: Int?
    let error: String?
}

enum VisionOcrError: LocalizedError {
    case imageLoadFailed(String)
    case recognitionFailed(String)

    var errorDescription: String? {
        switch self {
        case .imageLoadFailed(let message):
            return "无法读取图片：\(message)"
        case .recognitionFailed(let message):
            return "Vision OCR 失败：\(message)"
        }
    }
}

func loadImage(path: String) throws -> CGImage {
    let url = URL(fileURLWithPath: path) as CFURL
    guard
        let source = CGImageSourceCreateWithURL(url, nil),
        let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
    else {
        throw VisionOcrError.imageLoadFailed(path)
    }
    return image
}

func lineFromLegacyObservation(_ observation: VNRecognizedTextObservation) -> OcrLine? {
    guard let candidate = observation.topCandidates(1).first else {
        return nil
    }
    let box = observation.boundingBox
    return OcrLine(
        text: candidate.string,
        confidence: candidate.confidence,
        x: box.origin.x,
        y: 1.0 - box.origin.y - box.size.height,
        width: box.size.width,
        height: box.size.height
    )
}

func recognizeWithLegacyApi(
    image: CGImage,
    languages: [String],
    level: VNRequestTextRecognitionLevel,
    languageCorrection: Bool
) throws -> [OcrLine] {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = level
    request.usesLanguageCorrection = languageCorrection
    request.minimumTextHeight = 0
    if #available(macOS 13.0, *) {
        request.automaticallyDetectsLanguage = true
    }
    if !languages.isEmpty {
        request.recognitionLanguages = languages
    }
    let handler = VNImageRequestHandler(cgImage: image, options: [:])
    try handler.perform([request])
    return (request.results ?? []).compactMap(lineFromLegacyObservation)
}

@available(macOS 15.0, *)
func lineFromModernObservation(_ observation: RecognizedTextObservation) -> OcrLine? {
    guard let candidate = observation.topCandidates(1).first else {
        return nil
    }
    let box = observation.boundingBox.cgRect
    return OcrLine(
        text: candidate.string,
        confidence: candidate.confidence,
        x: box.origin.x,
        y: 1.0 - box.origin.y - box.size.height,
        width: box.size.width,
        height: box.size.height
    )
}

@available(macOS 15.0, *)
func recognizeWithModernApi(
    image: CGImage,
    languages: [String],
    level: RecognizeTextRequest.RecognitionLevel,
    languageCorrection: Bool
) async throws -> [OcrLine] {
    var request = RecognizeTextRequest()
    request.recognitionLevel = level
    request.usesLanguageCorrection = languageCorrection
    request.automaticallyDetectsLanguage = true
    request.minimumTextHeightFraction = 0
    if !languages.isEmpty {
        request.recognitionLanguages = languages.map {
            Locale.Language(identifier: $0)
        }
    }
    let observations = try await request.perform(on: image)
    return observations.compactMap(lineFromModernObservation)
}

func runAsync<T>(_ operation: @escaping () async throws -> T) throws -> T {
    let semaphore = DispatchSemaphore(value: 0)
    var result: Result<T, Error>?
    Task {
        do {
            result = .success(try await operation())
        } catch {
            result = .failure(error)
        }
        semaphore.signal()
    }
    semaphore.wait()
    guard let result else {
        throw VisionOcrError.recognitionFailed("异步任务没有返回结果")
    }
    return try result.get()
}

func normalizedLanguage(_ language: NLLanguage?) -> String? {
    guard let language else {
        return nil
    }
    let raw = language.rawValue
    let lower = raw.lowercased()
    if lower.hasPrefix("zh-hant") || lower.hasPrefix("zh-tw") || lower.hasPrefix("zh-hk") {
        return "zh-Hant"
    }
    if lower.hasPrefix("zh") {
        return "zh-Hans"
    }
    if lower.hasPrefix("en") {
        return "en"
    }
    return raw
}

func scriptFallbackLanguage(_ text: String) -> String? {
    var hanCount = 0
    var latinCount = 0
    for scalar in text.unicodeScalars {
        switch scalar.value {
        case 0x3400...0x4DBF, 0x4E00...0x9FFF, 0xF900...0xFAFF:
            hanCount += 1
        case 0x41...0x5A, 0x61...0x7A:
            latinCount += 1
        default:
            break
        }
    }
    if hanCount == 0 && latinCount > 0 {
        return "en"
    }
    if hanCount > 0 {
        return "zh-Hans"
    }
    return nil
}

func detectLanguage(_ lines: [OcrLine]) -> String? {
    let text = lines
        .map(\.text)
        .joined(separator: "\n")
        .trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else {
        return nil
    }

    let recognizer = NLLanguageRecognizer()
    recognizer.processString(text)
    if let detected = normalizedLanguage(recognizer.dominantLanguage) {
        return detected
    }
    return scriptFallbackLanguage(text)
}

func recognize(request: OcrRequest) throws -> OcrResponse {
    let startedAt = Date()
    let image = try loadImage(path: request.imagePath)
    let languages = request.languages ?? ["zh-Hans", "zh-Hant", "en-US"]
    let fast = request.level == "fast"
    let languageCorrection = request.languageCorrection ?? true

    func recognizeLegacy(_ level: VNRequestTextRecognitionLevel) throws -> [OcrLine] {
        try recognizeWithLegacyApi(
            image: image,
            languages: languages,
            level: level,
            languageCorrection: languageCorrection
        )
    }

    func recognize(_ level: String) throws -> [OcrLine] {
        if #available(macOS 15.0, *) {
            let modernLevel: RecognizeTextRequest.RecognitionLevel = level == "fast" ? .fast : .accurate
            return try runAsync {
                try await recognizeWithModernApi(
                    image: image,
                    languages: languages,
                    level: modernLevel,
                    languageCorrection: languageCorrection
                )
            }
        }
        return try recognizeLegacy(level == "fast" ? .fast : .accurate)
    }

    let primaryLevel = fast ? "fast" : "accurate"
    var lines: [OcrLine]
    var usedLevel = primaryLevel
    do {
        lines = try recognize(primaryLevel)
        if !fast && lines.isEmpty {
            usedLevel = "fast"
            lines = try recognize("fast")
        }
    } catch {
        if fast {
            throw VisionOcrError.recognitionFailed(error.localizedDescription)
        }
        usedLevel = "fast"
        lines = try recognize("fast")
    }

    return OcrResponse(
        id: request.id,
        lines: lines,
        language: detectLanguage(lines),
        engine: "Apple Vision",
        level: usedLevel,
        durationMs: Int(Date().timeIntervalSince(startedAt) * 1000),
        error: nil
    )
}

let encoder = JSONEncoder()
let stdout = FileHandle.standardOutput

func emit(_ response: OcrResponse) {
    do {
        let data = try encoder.encode(response)
        stdout.write(data)
        stdout.write(Data([0x0A]))
    } catch {
        let fallback: [String: String] = [
            "id": response.id,
            "error": "响应序列化失败：\(error.localizedDescription)"
        ]
        if let data = try? JSONSerialization.data(withJSONObject: fallback) {
            stdout.write(data)
            stdout.write(Data([0x0A]))
        }
    }
}

func runLanguageSelfTest() -> Bool {
    func line(_ text: String) -> OcrLine {
        OcrLine(
            text: text,
            confidence: 1,
            x: 0,
            y: 0,
            width: 1,
            height: 1
        )
    }

    let english = detectLanguage([
        line("This is an English screenshot with a complete sentence."),
    ])
    let chinese = detectLanguage([
        line("这是一段中文截图文本，用于验证自动翻译方向。"),
    ])
    return english == "en" && chinese?.hasPrefix("zh") == true
}

if CommandLine.arguments.contains("--language-self-test") {
    exit(runLanguageSelfTest() ? 0 : 1)
}

while let rawLine = readLine() {
    let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
    if line.isEmpty {
        continue
    }
    let request: OcrRequest
    do {
        request = try JSONDecoder().decode(OcrRequest.self, from: Data(line.utf8))
    } catch {
        let fallback = OcrResponse(
            id: "unknown",
            lines: nil,
            language: nil,
            engine: "Apple Vision",
            level: nil,
            durationMs: nil,
            error: "请求 JSON 无效：\(error.localizedDescription)"
        )
        emit(fallback)
        continue
    }

    do {
        emit(try recognize(request: request))
    } catch {
        emit(
            OcrResponse(
                id: request.id,
                lines: nil,
                language: nil,
                engine: "Apple Vision",
                level: request.level,
                durationMs: nil,
                error: error.localizedDescription
            )
        )
    }
}
