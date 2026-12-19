import Foundation

// 마크다운 링크·이미지 분류와 안전 판정 — 웹(core.ts, file-ref.ts, CSP)과 PRIVACY.md 기준을 따른다.
// 네트워크 호출 없이 페어링된 콘솔 출처 이미지, 안전한 로컬 래스터 data: URL, 외부 https 이미지 카드,
// 목표 링크(objective:<uuid>), 파일 좌표(path:line:col), 미해결 위키 링크([[wiki:id]]), 목적지 미리보기를 분류한다.

/// 목표 링크 미리보기에 표시할 메타데이터(호출부 포트가 선택적으로 제공).
struct ObjectiveLinkPreview: Equatable, Sendable {
  let title: String
  let subtitle: String?
  let badge: String?

  init(title: String, subtitle: String? = nil, badge: String? = nil) {
    self.title = title
    self.subtitle = subtitle
    self.badge = badge
  }
}

/// 페어링된 콘솔 출처 이미지를 불러오는 포트.
/// 외부 제3자 호스트로는 절대 요청하지 않으며, 경로 검증과 래스터 매직바이트 검증을 거친다.
struct MarkdownImageLoader: Sendable {
  /// 페어링된 콘솔의 정확한 출처(`https://host` 또는 `https://host:port`).
  let pairedConsoleOrigin: String
  /// 검증된 상대 경로+쿼리(`/...`)를 페어링된 콘솔에서 불러오는 비동기 로더.
  let fetch: @Sendable (_ pathAndQuery: String) async throws -> Data

  init(
    pairedConsoleOrigin: String,
    fetch: @escaping @Sendable (_ pathAndQuery: String) async throws -> Data
  ) {
    self.pairedConsoleOrigin = pairedConsoleOrigin
    self.fetch = fetch
  }
}

// MARK: - 이미지 출처 분류

enum MarkdownImageSource: Equatable, Sendable {
  /// 페어링된 콘솔 출처(상대 경로 또는 동일 scheme+host+port) — 핀된 전송으로 자동 불러오기.
  case pairedConsole(pathAndQuery: String, displaySrc: String)
  /// 안전한 로컬 래스터 `data:image/(png|jpeg|jpg|webp|gif);base64,...` — 무네트워크 메모리 디코딩.
  case inlineData(data: Data, format: AttachmentImageFormat)
  /// 임의 외부 제3자 `https://` 이미지 — 자동 다운로드 금지, 카드 + 브라우저에서 열기만 제공.
  case externalHTTPS(url: URL, host: String)
  /// 안전하지 않거나 차단된 출처 — 평문 대체 글만 표시(비클릭).
  case blocked
}

enum MarkdownImageClassifier {
  /// 페어링된 콘솔 이미지 최대 크기(10 MiB).
  static let maxRemoteBytes = 10 * 1024 * 1024
  /// 인라인 base64 data: 이미지 최대 디코딩 크기(4 MiB).
  static let maxInlineDataBytes = 4 * 1024 * 1024
  /// 인라인 이미지 디코딩 최대 픽셀.
  static let inlineMaxPixelSize = 1024
  /// 확대 라이트박스 이미지 디코딩 최대 픽셀.
  static let lightboxMaxPixelSize = 2048

  /// 페어링된 콘솔 상대 경로가 안전한지 검증한다.
  /// `/s/`, `/_multi/`, `..`, `\`, 제어 문자, 프로토콜 상대(`//`)를 절대 차단한다.
  static func validatedConsolePath(_ rawPathAndQuery: String) -> String? {
    let trimmed = rawPathAndQuery.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty,
          trimmed.utf16.count <= 4096,
          trimmed.hasPrefix("/"),
          !trimmed.hasPrefix("//"),
          !trimmed.unicodeScalars.contains(where: { $0.value < 0x21 || $0.value == 0x7F || $0 == "\\" }),
          !trimmed.lowercased().contains("%5c") else {
      return nil
    }

    // 조각(#...) 제거 후 경로 부분만 분리해 검사한다.
    let withoutFragment: String
    if let hash = trimmed.firstIndex(of: "#") {
      withoutFragment = String(trimmed[..<hash])
    } else {
      withoutFragment = trimmed
    }

    let pathOnly: String
    if let query = withoutFragment.firstIndex(of: "?") {
      pathOnly = String(withoutFragment[..<query])
    } else {
      pathOnly = withoutFragment
    }

    guard isSafeConsolePathOnly(pathOnly) else { return nil }
    return withoutFragment
  }

  private static func isSafeConsolePathOnly(_ pathOnly: String) -> Bool {
    guard pathOnly.hasPrefix("/"), !pathOnly.hasPrefix("//") else { return false }
    // 원문과 최대 2회 퍼센트 디코딩한 경로 모두에서 역슬래시·제어문자·경로 순회·중계 경로를 차단한다.
    var variants: [String] = [pathOnly]
    var current = pathOnly
    for _ in 0..<2 {
      if let decoded = current.removingPercentEncoding, decoded != current {
        variants.append(decoded)
        current = decoded
      } else {
        break
      }
    }

    for candidate in variants {
      if candidate.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7F || $0 == "\\" }) {
        return false
      }
      if candidate.hasPrefix("//") { return false }
      let segments = candidate.split(separator: "/", omittingEmptySubsequences: true)
      for seg in segments {
        let lower = seg.lowercased()
        if lower == "." || lower == ".." { return false }
      }
      if let first = segments.first?.lowercased(), first == "s" || first == "_multi" {
        return false
      }
    }
    return true
  }

  /// 페어링된 콘솔 출처 문자열(`https://host` 또는 `https://host:port`)을 `(scheme, host, port)`로 정규화한다.
  private static func normalizedOrigin(_ origin: String?) -> (scheme: String, host: String, port: Int)? {
    guard let origin, !origin.isEmpty,
          let comps = URLComponents(string: origin),
          let scheme = comps.scheme?.lowercased(), scheme == "https",
          let host = comps.host?.lowercased(), !host.isEmpty else {
      return nil
    }
    return (scheme, host, comps.port ?? 443)
  }

  /// 마크다운 이미지 주소를 분류한다.
  static func classify(_ rawSource: String, pairedConsoleOrigin: String?) -> MarkdownImageSource {
    let trimmed = rawSource.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, trimmed.utf16.count <= 6 * 1024 * 1024 else { return .blocked }

    // 1) 안전한 로컬 래스터 data:image/(png|jpeg|jpg|webp|gif);base64,...
    if trimmed.lowercased().hasPrefix("data:") {
      return classifyDataURI(trimmed)
    }

    // 제어 문자·역슬래시 포함 시 즉시 차단
    guard !trimmed.unicodeScalars.contains(where: { $0.value < 0x21 || $0.value == 0x7F || $0 == "\\" }),
          !trimmed.lowercased().contains("%5c") else {
      return .blocked
    }

    // 2) 상대 경로(`/...`) — 페어링된 콘솔 출처
    if trimmed.hasPrefix("/") {
      guard pairedConsoleOrigin != nil,
            let safePath = validatedConsolePath(trimmed) else {
        return .blocked
      }
      return .pairedConsole(pathAndQuery: safePath, displaySrc: safePath)
    }

    // 3) 전체 URL (`https://...`만 허용)
    guard trimmed.lowercased().hasPrefix("https://"),
          let url = URL(string: trimmed),
          let comps = URLComponents(url: url, resolvingAgainstBaseURL: false),
          comps.scheme?.lowercased() == "https",
          comps.user == nil, comps.password == nil,
          let host = comps.host?.lowercased(), !host.isEmpty,
          MarkdownInline.isSafeHost(host) else {
      return .blocked
    }

    let port = comps.port ?? 443
    // 페어링된 콘솔과 정확히 같은 scheme + host + port인지 확인
    if let paired = normalizedOrigin(pairedConsoleOrigin),
       paired.scheme == "https", paired.host == host, paired.port == port {
      let rawPath = comps.percentEncodedPath.isEmpty ? "/" : comps.percentEncodedPath
      let pathAndQuery = comps.percentEncodedQuery.map { "\(rawPath)?\($0)" } ?? rawPath
      guard let safePath = validatedConsolePath(pathAndQuery) else {
        return .blocked
      }
      return .pairedConsole(pathAndQuery: safePath, displaySrc: trimmed)
    }

    // 외부 제3자 URL이라도 /s/ 또는 /_multi/ 같은 위험 패턴은 안전하게 표시만 하되 자동 불러오기는 절대 금지
    return .externalHTTPS(url: url, host: host)
  }

  private static func classifyDataURI(_ raw: String) -> MarkdownImageSource {
    // data:image/(png|jpeg|jpg|webp|gif);base64,<payload>
    guard let commaIndex = raw.firstIndex(of: ",") else { return .blocked }
    let header = raw[..<commaIndex].lowercased()
    let allowedHeaders: Set<String> = [
      "data:image/png;base64",
      "data:image/jpeg;base64",
      "data:image/jpg;base64",
      "data:image/webp;base64",
      "data:image/gif;base64",
    ]
    guard allowedHeaders.contains(header) else { return .blocked }

    let payload = String(raw[raw.index(after: commaIndex)...])
    // base64 길이가 4 MiB 디코딩 상한을 크게 넘으면 디코딩 전에 차단
    let maxBase64Chars = ((maxInlineDataBytes + 2) / 3) * 4 + 256
    guard !payload.isEmpty, payload.utf8.count <= maxBase64Chars else { return .blocked }

    guard let data = Data(base64Encoded: payload, options: [.ignoreUnknownCharacters]),
          !data.isEmpty,
          data.count <= maxInlineDataBytes,
          let format = AttachmentWire.sniffImageFormat(data) else {
      return .blocked
    }
    return .inlineData(data: data, format: format)
  }
}

// MARK: - 파일 링크 좌표 파싱 (desktop file-ref.ts 규칙)

struct MarkdownFileRef: Equatable, Sendable {
  let path: String
  let line: Int?
  let column: Int?

  var isAbsolute: Bool {
    path.hasPrefix("/") || path.range(of: "^[A-Za-z]:/", options: .regularExpression) != nil
  }

  // 내부 링크에는 원래 목적지만 담는다. 발화자와 권한은 항상 대화 화면에서 결정한다.
  static let linkScheme = "fleet-chat-file"

  static func fromLink(_ url: URL) -> Self? {
    guard url.scheme == linkScheme,
          let data = Data(base64Encoded: String(url.absoluteString.dropFirst(linkScheme.count + 1))),
          let raw = String(data: data, encoding: .utf8) else { return nil }
    return parse(raw)
  }

  private static func blocked(_ value: String) -> Bool {
    let path = value.replacingOccurrences(of: "\\", with: "/")
    if path.hasPrefix("#") || path.hasPrefix("?") || path.hasPrefix("//") { return true }
    guard path.hasPrefix("/") else { return false }
    let first = path.dropFirst().prefix { !"/?#".contains($0) }.lowercased()
    return first == "s" || first == "_multi"
  }

  /// `path`, `path:line`, `path:line:col` 형태로 보존한다.
  var formattedCoordinate: String {
    if let line, let column {
      return "\(path):\(line):\(column)"
    }
    if let line {
      return "\(path):\(line)"
    }
    return path
  }

  /// 라벨과 파일 좌표를 누락 없이 표시할 문자열을 만든다.
  func displayText(label: String) -> String {
    let trimmedLabel = label.trimmingCharacters(in: .whitespacesAndNewlines)
    let coord = formattedCoordinate
    if trimmedLabel.isEmpty { return coord }
    // 라벨이 이미 경로와 행·열을 모두 담고 있으면 중복하지 않는다.
    let normalizedLabel = trimmedLabel.replacingOccurrences(of: "\\", with: "/")
    if normalizedLabel == coord { return trimmedLabel }
    if normalizedLabel.contains(path) {
      if let line {
        let hasLine = normalizedLabel.contains(":\(line)") || normalizedLabel.contains("#L\(line)") || normalizedLabel.contains("(\(line)")
        if let column {
          let hasCol = normalizedLabel.contains(":\(line):\(column)") || normalizedLabel.contains("C\(column)") || normalizedLabel.contains("\(line), \(column)") || normalizedLabel.contains("\(line),\(column)")
          if hasLine && hasCol { return trimmedLabel }
        } else if hasLine {
          return trimmedLabel
        }
      } else {
        return trimmedLabel
      }
    }
    return "\(trimmedLabel) (\(coord))"
  }

  /// `runtime/fleet-screen/foundation/markdown/file-ref.ts`의 `parseFileRef`와 같은 규칙.
  static func parse(_ raw: String) -> MarkdownFileRef? {
    let href = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !blocked(href), let decoded = href.removingPercentEncoding else { return nil }
    var value = decoded.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty, !blocked(value),
          !value.unicodeScalars.contains(where: { $0.value <= 0x1F || $0.value == 0x7F }) else {
      return nil
    }

    let pairs: [(Character, Character)] = [
      ("\"", "\""), ("'", "'"), ("`", "`"),
      ("(", ")"), ("[", "]"), ("{", "}"), ("<", ">"),
    ]
    var previous = ""
    while previous != value {
      previous = value
      while let last = value.last, ".,;!?".contains(last) { value.removeLast() }
      value = value.trimmingCharacters(in: .whitespacesAndNewlines)
      if let first = value.first, let last = value.last,
         pairs.contains(where: { $0.0 == first && $0.1 == last }),
         value.count >= 2 {
        value = String(value.dropFirst().dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
      }
      for (open, close) in pairs where open != close {
        let opens = value.filter { $0 == open }.count
        let closes = value.filter { $0 == close }.count
        if closes > opens, value.last == close {
          value.removeLast()
          value = value.trimmingCharacters(in: .whitespacesAndNewlines)
        } else if opens > closes, value.first == open {
          value.removeFirst()
          value = value.trimmingCharacters(in: .whitespacesAndNewlines)
        }
      }
    }

    guard !value.isEmpty else { return nil }
    let lowered = value.lowercased()
    for scheme in ["http:", "https:", "mailto:", "javascript:", "data:", "file:", "ftp:", "vscode:", "objective:", "commodore:", "mission:", "vbscript:"] {
      if lowered.hasPrefix(scheme) { return nil }
    }

    // 좌표 접미사: #L12C3, (12, 3), :12:3
    let coordPattern = "(?:#L(-?\\d+)(?:C(-?\\d+))?|\\((-?\\d+)(?:,\\s*(-?\\d+))?\\)|:(-?\\d+)(?::(-?\\d+))?)$"
    var line: Int?
    var column: Int?
    if let regex = try? NSRegularExpression(pattern: coordPattern, options: [.caseInsensitive]),
       let match = regex.firstMatch(in: value, range: NSRange(location: 0, length: (value as NSString).length)) {
      let ns = value as NSString
      func groupInt(_ idx: Int) -> Int? {
        let r = match.range(at: idx)
        guard r.location != NSNotFound else { return nil }
        return Int(ns.substring(with: r))
      }
      let parsedLine = groupInt(1) ?? groupInt(3) ?? groupInt(5)
      let parsedCol = groupInt(2) ?? groupInt(4) ?? groupInt(6)
      let valid = 1...9_007_199_254_740_991
      guard let validLine = parsedLine, valid.contains(validLine) else { return nil }
      if [2, 4, 6].contains(where: { match.range(at: $0).location != NSNotFound }) {
        guard let parsedCol, valid.contains(parsedCol) else { return nil }
      }
      line = validLine
      column = parsedCol
      value = ns.substring(to: match.range.location).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    guard !value.isEmpty else { return nil }
    // 다른 URI 스킴 차단(Windows 드라이브 C:/ 또는 C:\ 는 허용)
    let hasScheme = value.range(of: "^[A-Za-z][A-Za-z0-9+.-]*:", options: .regularExpression) != nil
    let isWindowsDrive = value.range(of: "^[A-Za-z]:[/\\\\]", options: .regularExpression) != nil
    if hasScheme && !isWindowsDrive { return nil }

    let normalizedPath = value.replacingOccurrences(of: "\\", with: "/")
    guard !blocked(normalizedPath) else { return nil }
    return MarkdownFileRef(path: normalizedPath, line: line, column: column)
  }
}

// MARK: - 링크 분류·축약·목적지 미리보기

enum MarkdownSiteKind: String, Equatable, Sendable {
  case github
  case google
  case youtube
  case wikipedia
  case npm
  case stackoverflow
  case globe

  var symbolName: String {
    switch self {
    case .github: return "chevron.left.forwardslash.chevron.right"
    case .google: return "magnifyingglass.circle"
    case .youtube: return "play.rectangle"
    case .wikipedia: return "book.closed"
    case .npm: return "shippingbox"
    case .stackoverflow: return "square.stack.3d.up"
    case .globe: return "globe"
    }
  }

  var badgeText: String? {
    switch self {
    case .github: return "GitHub"
    case .google: return "Google"
    case .youtube: return "YouTube"
    case .wikipedia: return "Wikipedia"
    case .npm: return "npm"
    case .stackoverflow: return "Stack Overflow"
    case .globe: return nil
    }
  }

  static func classify(host: String) -> MarkdownSiteKind {
    let h = host.lowercased()
    if h == "github.com" || h.hasSuffix(".github.com") || h == "gist.github.com" { return .github }
    if h == "google.com" || h.hasSuffix(".google.com") { return .google }
    if h == "youtube.com" || h.hasSuffix(".youtube.com") || h == "youtu.be" { return .youtube }
    if h == "wikipedia.org" || h.hasSuffix(".wikipedia.org") { return .wikipedia }
    if h == "npmjs.com" || h.hasSuffix(".npmjs.com") || h == "npmjs.org" { return .npm }
    if h == "stackoverflow.com" || h.hasSuffix(".stackoverflow.com") { return .stackoverflow }
    return .globe
  }
}

enum MarkdownLinkDestination: Equatable, Sendable, Identifiable {
  case objective(id: String, label: String)
  case external(url: URL, label: String, host: String, displayDestination: String, site: MarkdownSiteKind)

  var id: String {
    switch self {
    case .objective(let id, _): return "objective:\(id)"
    case .external(let url, _, _, _, _): return "url:\(url.absoluteString)"
    }
  }
}

enum MarkdownLinkClassifier {
  /// 앱 내부 목표 링크 가로채기용 스킴(시스템 브라우저로 새지 않게 SwiftUI openURL에서 가로챈다).
  static let internalObjectiveScheme = "fleet-objective"

  static let shortLinkMax = 40
  static let shortSegmentMax = 24

  /// `objective:<uuid>`(대소문자 무관)이면 소문자 UUID를 돌려준다.
  static func parseObjectiveId(_ raw: String) -> String? {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    let lowered = trimmed.lowercased()
    guard lowered.hasPrefix("objective:") else { return nil }
    let id = String(lowered.dropFirst("objective:".count))
    guard id.utf8.count == 36,
          id.range(of: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", options: .regularExpression) != nil else {
      return nil
    }
    return id
  }

  /// 내부 `fleet-objective://<uuid>` URL을 만든다.
  static func internalObjectiveURL(id: String) -> URL? {
    URL(string: "\(internalObjectiveScheme)://\(id.lowercased())")
  }

  /// 내부 `fleet-objective://<uuid>` URL에서 목표 UUID를 꺼낸다.
  static func objectiveId(fromInternalURL url: URL) -> String? {
    guard url.scheme?.lowercased() == internalObjectiveScheme,
          let host = url.host?.lowercased(),
          host.utf8.count == 36,
          host.range(of: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", options: .regularExpression) != nil else {
      return nil
    }
    return host
  }

  /// 데스크톱 `shortLinkLabel`(core.ts:665-674)과 동일한 규칙으로 외부 주소를 축약한다.
  static func shortLinkLabel(_ url: URL) -> String {
    let rawHost = (url.host ?? "").replacingOccurrences(of: "^www\\.", with: "", options: .regularExpression)
    let host: String
    if let port = url.port {
      host = "\(rawHost):\(port)"
    } else {
      host = rawHost
    }
    let segments = url.path.split(separator: "/").map { seg -> String in
      let s = String(seg)
      return s.removingPercentEncoding ?? s
    }
    if segments.isEmpty { return host }
    let full = "\(host)/\(segments.joined(separator: "/"))"
    if full.count <= shortLinkMax { return full }
    let last = segments[segments.count - 1]
    let tail = last.count > shortSegmentMax ? String(last.prefix(shortSegmentMax - 1)) + "…" : last
    return segments.count == 1 ? "\(host)/\(tail)" : "\(host)/…/\(tail)"
  }

  /// 목적지 미리보기 카드에 보여 줄 실제 디코딩된 목적지 문자열(`host + path + query`).
  static func decodedDestination(_ url: URL) -> String {
    let host = url.host ?? ""
    let portSuffix = url.port.map { ":\($0)" } ?? ""
    let decodedPath = url.path.removingPercentEncoding ?? url.path
    let querySuffix = url.query.map { "?\($0.removingPercentEncoding ?? $0)" } ?? ""
    let combined = "\(host)\(portSuffix)\(decodedPath)\(querySuffix)"
    if combined.count > 120 {
      return String(combined.prefix(119)) + "…"
    }
    return combined
  }

  /// 메시지 원문(참조형 링크 풀이 후)에서 지원 링크 목적지를 중복 제거해 최대 `maxCount`개 추출한다.
  static func extractDestinations(
    from text: String,
    references: [String: String] = [:],
    ports: OpenUIPorts,
    maxCount: Int = 4
  ) -> [MarkdownLinkDestination] {
    guard maxCount > 0 else { return [] }
    var out: [MarkdownLinkDestination] = []
    var seen: Set<String> = []

    func appendDestination(_ dest: MarkdownLinkDestination) {
      guard out.count < maxCount, !seen.contains(dest.id) else { return }
      seen.insert(dest.id)
      out.append(dest)
    }

    // 펜스(코드·OpenUI·Mermaid) 밖 글만 검사한다.
    for segment in OpenUIMessageSplitter.segments(text, openUI: false) {
      guard case .prose(let prose) = segment else { continue }
      let resolved = references.isEmpty ? prose : MarkdownReferenceLinks.resolve(prose, references)
      scanDestinations(in: resolved, ports: ports, append: appendDestination)
      if out.count >= maxCount { break }
    }
    return out
  }

  private static func scanDestinations(
    in text: String,
    ports: OpenUIPorts,
    append: (MarkdownLinkDestination) -> Void
  ) {
    let chars = Array(text)
    var i = 0
    while i < chars.count {
      let ch = chars[i]
      if ch == "\\", i + 1 < chars.count { i += 2; continue }
      // 인라인 코드 구간 건너뛰기
      if ch == "`" {
        var run = 0
        while i + run < chars.count, chars[i + run] == "`" { run += 1 }
        var j = i + run
        var closed: Int? = nil
        while j < chars.count {
          if chars[j] == "`" {
            var r = 0
            while j + r < chars.count, chars[j + r] == "`" { r += 1 }
            if r == run { closed = j + r; break }
            j += r
          } else { j += 1 }
        }
        i = closed ?? (i + run)
        continue
      }
      // 위키 링크 `[[wiki:...]]` 건너뛰기
      if ch == "[", i + 1 < chars.count, chars[i + 1] == "[" {
        if let end = findWikiClose(chars, from: i + 2) {
          i = end
          continue
        }
      }
      // 이미지 `![alt](src)` 건너뛰기
      if ch == "!", i + 1 < chars.count, chars[i + 1] == "[" {
        if let parsed = parseInlineLink(chars, at: i + 1) {
          i = parsed.nextIndex
          continue
        }
      }
      // 마크다운 인라인 링크 `[label](dest)`
      if ch == "[", let parsed = parseInlineLink(chars, at: i) {
        let dest = parsed.destination
        if let objId = parseObjectiveId(dest), ports.canOpen("objective:\(objId)") {
          append(.objective(id: objId, label: parsed.label))
        } else if let url = URL(string: dest), MarkdownInline.isSafeExternalHTTPURL(url) {
          let host = (url.host ?? "").lowercased()
          let label = parsed.label.trimmingCharacters(in: .whitespacesAndNewlines)
          let finalLabel = (label.isEmpty || label == dest) ? shortLinkLabel(url) : label
          append(.external(
            url: url,
            label: finalLabel,
            host: host,
            displayDestination: decodedDestination(url),
            site: MarkdownSiteKind.classify(host: host)
          ))
        }
        i = parsed.nextIndex
        continue
      }
      // 맨 주소 `objective:<uuid>`
      if (ch == "o" || ch == "O"),
         i == 0 || !chars[i - 1].isLetter && !chars[i - 1].isNumber,
         i + 46 <= chars.count {
        let slice = String(chars[i..<(i + 46)])
        if let objId = parseObjectiveId(slice) {
          let afterOK = (i + 46 == chars.count) || !(chars[i + 46].isLetter || chars[i + 46].isNumber || chars[i + 46] == "-")
          if afterOK, ports.canOpen("objective:\(objId)") {
            append(.objective(id: objId, label: slice))
          }
          i += 46
          continue
        }
      }
      // 맨 주소 `http(s)://...`
      if (ch == "h" || ch == "H"),
         i == 0 || (!chars[i - 1].isLetter && !chars[i - 1].isNumber) {
        let tail = String(chars[i...])
        if tail.lowercased().hasPrefix("https://") || tail.lowercased().hasPrefix("http://") {
          var j = i
          while j < chars.count, !chars[j].isWhitespace, chars[j] != "<", chars[j] != ">" { j += 1 }
          var candidate = String(chars[i..<j])
          while let last = candidate.last {
            if "?!.,:*_~'\"".contains(last) { candidate.removeLast(); continue }
            if last == ")" && candidate.filter({ $0 == ")" }).count > candidate.filter({ $0 == "(" }).count {
              candidate.removeLast(); continue
            }
            break
          }
          if let url = URL(string: candidate), MarkdownInline.isSafeExternalHTTPURL(url) {
            let host = (url.host ?? "").lowercased()
            append(.external(
              url: url,
              label: shortLinkLabel(url),
              host: host,
              displayDestination: decodedDestination(url),
              site: MarkdownSiteKind.classify(host: host)
            ))
          }
          i = j
          continue
        }
      }
      i += 1
    }
  }

  private static func findWikiClose(_ chars: [Character], from start: Int) -> Int? {
    var j = start
    while j + 1 < chars.count {
      if chars[j] == "]", chars[j + 1] == "]" { return j + 2 }
      if chars[j] == "\n" { return nil }
      j += 1
    }
    return nil
  }

  /// `[label](dest)` 파싱(중첩 대괄호 `[outer [inner]](dest)`와 `<dest>`·선택 제목 지원).
  static func parseInlineLink(_ chars: [Character], at openBracket: Int) -> (label: String, destination: String, nextIndex: Int)? {
    guard openBracket < chars.count, chars[openBracket] == "[" else { return nil }
    var depth = 1
    var j = openBracket + 1
    while j < chars.count {
      if chars[j] == "\\", j + 1 < chars.count { j += 2; continue }
      if chars[j] == "`" {
        var run = 0
        while j + run < chars.count, chars[j + run] == "`" { run += 1 }
        var k = j + run
        var end: Int? = nil
        while k < chars.count {
          if chars[k] == "`" {
            var r = 0
            while k + r < chars.count, chars[k + r] == "`" { r += 1 }
            if r == run { end = k + r; break }
            k += r
          } else { k += 1 }
        }
        j = end ?? (j + run)
        continue
      }
      if chars[j] == "[" { depth += 1 }
      else if chars[j] == "]" {
        depth -= 1
        if depth == 0 { break }
      }
      j += 1
    }
    guard depth == 0, j < chars.count, j + 1 < chars.count, chars[j + 1] == "(" else { return nil }
    let label = String(chars[(openBracket + 1)..<j])
    var k = j + 2
    while k < chars.count, chars[k] == " " || chars[k] == "\t" { k += 1 }
    guard k < chars.count else { return nil }

    let dest: String
    if chars[k] == "<" {
      k += 1
      let destStart = k
      while k < chars.count, chars[k] != ">", chars[k] != "\n" { k += 1 }
      guard k < chars.count, chars[k] == ">" else { return nil }
      dest = String(chars[destStart..<k])
      k += 1
    } else {
      let destStart = k
      var parenDepth = 0
      while k < chars.count {
        let c = chars[k]
        if c == "\\", k + 1 < chars.count { k += 2; continue }
        if c == "(" { parenDepth += 1; k += 1; continue }
        if c == ")" {
          if parenDepth == 0 { break }
          parenDepth -= 1; k += 1; continue
        }
        if c == " " || c == "\t" || c == "\n" { break }
        k += 1
      }
      dest = String(chars[destStart..<k])
    }

    // 선택 제목 건너뛰기
    while k < chars.count, chars[k] == " " || chars[k] == "\t" { k += 1 }
    if k < chars.count, chars[k] == "\"" || chars[k] == "'" {
      let quote = chars[k]
      k += 1
      while k < chars.count, chars[k] != quote {
        if chars[k] == "\\", k + 1 < chars.count { k += 2; continue }
        k += 1
      }
      if k < chars.count { k += 1 }
      while k < chars.count, chars[k] == " " || chars[k] == "\t" { k += 1 }
    }
    guard k < chars.count, chars[k] == ")" else { return nil }
    return (label, dest, k + 1)
  }
}
