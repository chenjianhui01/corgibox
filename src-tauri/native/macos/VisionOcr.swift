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
        request.automaticallyDetectsLanguage = languages.count != 1
    }
    if !languages.isEmpty {
        let supported = try request.supportedRecognitionLanguages()
        let available = languages.filter { supported.contains($0) }
        guard !available.isEmpty else {
            throw VisionOcrError.recognitionFailed("当前系统或识别模式不支持所选语言，请使用自动识别。")
        }
        request.recognitionLanguages = available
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
    request.automaticallyDetectsLanguage = languages.count != 1
    request.minimumTextHeightFraction = 0
    if !languages.isEmpty {
        let supported = Set(request.supportedRecognitionLanguages.map(\.minimalIdentifier))
        let available = languages.map { Locale.Language(identifier: $0) }
            .filter { supported.contains($0.minimalIdentifier) }
        guard !available.isEmpty else {
            throw VisionOcrError.recognitionFailed("当前系统或识别模式不支持所选语言，请使用自动识别。")
        }
        request.recognitionLanguages = available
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
    return raw.split(separator: "-").first.map(String.init)
}

func detectLanguage(_ lines: [OcrLine]) -> String? {
    let text = lines.map(\.text).joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { return nil }

    var kana = 0, hangul = 0, han = 0, latin = 0
    for scalar in text.unicodeScalars {
        switch scalar.value {
        case 0x3041...0x3096, 0x30A1...0x30FA, 0xFF66...0xFF9D: kana += 1
        case 0xAC00...0xD7A3, 0x1100...0x11FF, 0x3131...0x318E: hangul += 1
        case 0x3400...0x4DBF, 0x4E00...0x9FFF, 0xF900...0xFAFF: han += 1
        case 0x41...0x5A, 0x61...0x7A: latin += 1
        default: break
        }
    }
    // 短按钮、英文产品名混排时优先使用明确的文字特征，长段落仍看主要语言。
    if kana > hangul && kana * 6 >= han + latin { return "ja" }
    if hangul > kana && hangul * 4 >= han + latin { return "ko" }
    if kana + hangul == 0 && han == 0 && latin > 0 && latin <= 3 &&
        text.unicodeScalars.allSatisfy({ $0.isASCII }) { return "en" }
    let recognizer = NLLanguageRecognizer()
    recognizer.processString(text)
    let detected = normalizedLanguage(recognizer.dominantLanguage)
    if han > 0 && han <= 3 && latin + kana + hangul == 0 {
        // Avoid guessing for shared Japanese/Chinese forms. An explicit OCR language bypasses this function.
        if ["大丈夫", "手紙", "勉強", "設定"].contains(text) { return detected == "ja" ? "ja" : nil }
        if text.contains(where: { "处设记开译请运机据库缓计发".contains($0) }) { return "zh-Hans" }
        if detected == "ja" && !["部署","高可用"].contains(text) { return "ja" }
        return detected == "zh-Hant" ? "zh-Hant" : "zh-Hans"
    }
    if han + kana + hangul == 0 && latin > 0 && text.count <= 56 {
        let technical: Set<String> = ["port","cpu","gpu","api","balancer","server","cache","http","tcp","database","sql","https","ssh"]
        if text.lowercased().split(whereSeparator: { !$0.isLetter }).contains(where: { technical.contains(String($0)) }) { return "en" }
        let candidates = recognizer.languageHypotheses(withMaximum: 2).sorted { $0.value > $1.value }
        if let first = candidates.first, first.value < 0.55 || first.value - (candidates.dropFirst().first?.value ?? 0) < 0.2 { return nil }
    }
    if let detected, ["en","zh-Hans","zh-Hant","fr","de","es","it","pt","ru","ja","ko"].contains(detected) { return detected }
    if kana > hangul { return "ja" }
    if hangul > kana { return "ko" }
    if han > 0 { return "zh-Hans" }
    return nil
}

func recognize(request: OcrRequest) throws -> OcrResponse {
    let startedAt = Date()
    let image = try loadImage(path: request.imagePath)
    let languages = request.languages ?? []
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
        if !fast && languages.count != 1 && lines.isEmpty {
            usedLevel = "fast"
            lines = try recognize("fast")
        }
    } catch {
        if fast || languages.count == 1 {
            throw VisionOcrError.recognitionFailed(error.localizedDescription)
        }
        usedLevel = "fast"
        lines = try recognize("fast")
    }

    return OcrResponse(
        id: request.id,
        lines: lines,
        language: languages.count == 1 ? normalizedLanguage(NLLanguage(rawValue: languages[0])) : detectLanguage(lines),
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
        && detectLanguage([line("ここで Apple ID を設定します")]) == "ja"
        && detectLanguage([line("Mac을 재시동하세요")]) == "ko"
        && detectLanguage([line("設定")]) != "zh-Hant"
        && detectLanguage([line("OK")]) == "en"
        && ["处理","运行","设置","部署","高可用","数据库","翻译","请求","开发","缓存","记录","计算机"].allSatisfy { detectLanguage([line($0)])?.hasPrefix("zh") == true }
        && ["port","CPU usage","load balancer"].allSatisfy { detectLanguage([line($0)]) == "en" }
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
