import Foundation

// AI 응답 본문의 공통 마크다운 블록 판정 — 사령관·지휘관·TF 대화가 같이 쓴다. SwiftUI·UIKit 의존이 없다.
// 웹(Marked gfm)에서 실용적으로 쓰이는 블록만 다룬다: ATX·setext 제목(1~6), 구분선, 인용(중첩), 목록(-·*·+·번호, 작업, 중첩),
// 펜스·들여쓴 코드, GFM 표, 문단. 인라인 서식은 뷰가 AttributedString으로 그리고 링크는 안전한 주소만 남긴다.
// HTML은 실행하지 않는다(`<br>`만 줄바꿈으로 바꾸고 나머지는 글자 그대로).

struct MarkdownListItem: Equatable, Sendable {
  /// 0부터 시작하는 중첩 깊이(최대 MarkdownBlockParser.maxListDepth).
  let depth: Int
  /// 글머리표(`•`) 또는 번호(`3.`).
  let marker: String
  /// 작업 목록이면 완료 여부, 아니면 nil.
  let task: Bool?
  let text: String
}

indirect enum MarkdownBlock: Equatable, Sendable {
  case paragraph(String)
  case heading(level: Int, text: String)
  case quote([MarkdownBlock])
  case list([MarkdownListItem])
  case code(language: String?, content: String)
  case rule
  case table(MarkdownTable)
}

enum MarkdownBlockParser {
  static let maxQuoteDepth = 4
  static let maxListDepth = 5

  private final class CacheBox: NSObject {
    let blocks: [MarkdownBlock]
    init(_ blocks: [MarkdownBlock]) { self.blocks = blocks }
  }
  nonisolated(unsafe) private static let cache: NSCache<NSString, CacheBox> = {
    let cache = NSCache<NSString, CacheBox>()
    cache.countLimit = 256
    cache.totalCostLimit = 4 * 1024 * 1024
    return cache
  }()

  /// 메시지 전체(펜스 포함)를 블록으로 나눈다. OpenUI 펜스는 OpenUIMessageSplitter가 먼저 떼어 낸 뒤의 글을 넘긴다.
  /// references는 같은 메시지 전체에서 모은 참조형 링크 정의(표·OpenUI로 나뉜 조각 사이에서도 쓰려고 밖에서 넘긴다).
  static func parseCached(_ text: String, references: [String: String] = [:]) -> [MarkdownBlock] {
    // Reference destinations are message-scoped, not a property of a shared prose fragment.
    guard references.isEmpty else { return parse(text, references: references) }
    let key = text as NSString
    if let hit = cache.object(forKey: key) { return hit.blocks }
    let blocks = parse(text)
    cache.setObject(CacheBox(blocks), forKey: key, cost: key.length * 2)
    return blocks
  }

  static func parse(_ text: String, quoteDepth: Int = 0, references: [String: String]? = nil) -> [MarkdownBlock] {
    let refs = references.map { $0.merging(referenceDefinitions(in: text)) { outer, _ in outer } } ?? referenceDefinitions(in: text)
    var out: [MarkdownBlock] = []
    for segment in OpenUIMessageSplitter.segments(text, openUI: false) {
      switch segment {
      case .prose(let prose):
        out += parseProse(prose, quoteDepth: quoteDepth, references: refs)
      case .code(let language, let content, _):
        out.append(.code(language: language, content: content))
      case .openUI(let source, _):
        out.append(.code(language: "openui-lang", content: source))
      case .table(let table):
        out.append(.table(table))
      }
    }
    guard !refs.isEmpty else { return out }
    return out.map { resolveReferences($0, refs) }
  }

  // MARK: 참조형 링크

  /// 펜스 밖, 문단 시작에 오는 `[label]: url "title"` 정의를 모은다(라벨은 대소문자·공백 무시). 첫 정의가 이긴다.
  static func referenceDefinitions(in text: String) -> [String: String] {
    guard text.contains("]:") else { return [:] }
    var refs: [String: String] = [:]
    for segment in OpenUIMessageSplitter.segments(text, openUI: false) {
      guard case .prose(let prose) = segment else { continue }
      var previousBlank = true
      for line in prose.split(separator: "\n", omittingEmptySubsequences: false) {
        let current = String(line)
        if let (label, url) = definition(current), previousBlank {
          if refs[label] == nil { refs[label] = url }
          previousBlank = true
          continue
        }
        previousBlank = current.trimmingCharacters(in: .whitespaces).isEmpty
      }
    }
    return refs
  }

  /// 한 줄 정의 — 들여쓰기 3칸 이하, 주소에 공백 없음, 선택 제목 하나.
  static func definition(_ line: String) -> (String, String)? {
    let pattern = "^ {0,3}\\[([^\\]\\[]{1,200})\\]:[ \t]*<?([^\\s<>]+)>?(?:[ \t]+(?:\"[^\"]*\"|'[^']*'|\\([^)]*\\)))?[ \t]*$"
    guard let regex = try? NSRegularExpression(pattern: pattern),
          let match = regex.firstMatch(in: line, range: NSRange(location: 0, length: (line as NSString).length)) else { return nil }
    let ns = line as NSString
    return (normalizeLabel(ns.substring(with: match.range(at: 1))), ns.substring(with: match.range(at: 2)))
  }

  static func normalizeLabel(_ label: String) -> String {
    label.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ").lowercased()
  }

  private static func resolveReferences(_ block: MarkdownBlock, _ refs: [String: String]) -> MarkdownBlock {
    switch block {
    case .paragraph(let text): return .paragraph(MarkdownReferenceLinks.resolve(text, refs))
    case .heading(let level, let text): return .heading(level: level, text: MarkdownReferenceLinks.resolve(text, refs))
    case .quote(let inner): return .quote(inner.map { resolveReferences($0, refs) })
    case .list(let items):
      return .list(items.map { MarkdownListItem(depth: $0.depth, marker: $0.marker, task: $0.task, text: MarkdownReferenceLinks.resolve($0.text, refs)) })
    case .table(let table):
      return .table(MarkdownTable(header: table.header.map { MarkdownReferenceLinks.resolve($0, refs) }, alignments: table.alignments,
                                  rows: table.rows.map { $0.map { MarkdownReferenceLinks.resolve($0, refs) } }, source: table.source,
                                  totalColumns: table.totalColumns, totalRows: table.totalRows))
    case .code, .rule: return block
    }
  }

  // MARK: 펜스 밖 글

  private static func parseProse(_ prose: String, quoteDepth: Int, references: [String: String]) -> [MarkdownBlock] {
    let lines = prose.replacingOccurrences(of: "\r\n", with: "\n").split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
    var out: [MarkdownBlock] = []
    var paragraph: [String] = []
    func flush() {
      guard !paragraph.isEmpty else { return }
      out.append(.paragraph(paragraph.joined(separator: "\n")))
      paragraph.removeAll()
    }

    var index = 0
    while index < lines.count {
      let line = lines[index]
      let trimmed = line.trimmingCharacters(in: .whitespaces)
      let ind = indent(line)
      if trimmed.isEmpty { flush(); index += 1; continue }
      // 참조형 링크 정의 줄은 그리지 않는다(문단 중간 줄은 정의가 아니다).
      if paragraph.isEmpty, !references.isEmpty, let (label, _) = definition(line), references[label] != nil { index += 1; continue }

      if let (table, end) = MarkdownTableScanner.table(in: lines, at: index) {
        flush()
        out.append(.table(table))
        index = end
        continue
      }

      if ind >= 4 {
        if paragraph.isEmpty {
          var code: [String] = []
          while index < lines.count, indent(lines[index]) >= 4 || lines[index].trimmingCharacters(in: .whitespaces).isEmpty {
            code.append(dropIndent(lines[index], 4))
            index += 1
          }
          while code.last?.trimmingCharacters(in: .whitespaces).isEmpty == true { code.removeLast() }
          out.append(.code(language: nil, content: code.joined(separator: "\n")))
        } else {
          paragraph.append(trimmed)
          index += 1
        }
        continue
      }

      if let heading = atxHeading(trimmed) { flush(); out.append(heading); index += 1; continue }
      if !paragraph.isEmpty, trimmed.range(of: "^=+$", options: .regularExpression) != nil {
        out.append(.heading(level: 1, text: paragraph.joined(separator: "\n")))
        paragraph.removeAll()
        index += 1
        continue
      }
      if !paragraph.isEmpty, trimmed.range(of: "^-+$", options: .regularExpression) != nil {
        out.append(.heading(level: 2, text: paragraph.joined(separator: "\n")))
        paragraph.removeAll()
        index += 1
        continue
      }
      if isRule(trimmed) { flush(); out.append(.rule); index += 1; continue }

      if trimmed.hasPrefix(">") {
        flush()
        var inner: [String] = []
        while index < lines.count {
          let current = lines[index].trimmingCharacters(in: .whitespaces)
          guard current.hasPrefix(">") else { break }
          var rest = current.dropFirst()
          if rest.first == " " { rest = rest.dropFirst() }
          inner.append(String(rest))
          index += 1
        }
        let body = inner.joined(separator: "\n")
        out.append(.quote(quoteDepth < maxQuoteDepth ? parse(body, quoteDepth: quoteDepth + 1, references: references) : [.paragraph(body)]))
        continue
      }

      if listMarker(line) != nil {
        flush()
        let (items, end) = parseList(lines, from: index)
        out.append(.list(items))
        index = end
        continue
      }

      paragraph.append(trimmed)
      index += 1
    }
    flush()
    return out
  }

  // MARK: 목록

  private struct Marker {
    let indent: Int
    let marker: String
    let content: String
  }

  private static func listMarker(_ line: String) -> Marker? {
    let ind = indent(line)
    let trimmed = line.trimmingCharacters(in: .whitespaces)
    guard let match = trimmed.range(of: "^([-*+]|[0-9]{1,9}[.)])(\\s+|$)", options: .regularExpression) else { return nil }
    let token = trimmed[match].trimmingCharacters(in: .whitespaces)
    let content = String(trimmed[match.upperBound...])
    if isRule(trimmed) { return nil }
    let marker = token.first.map { "-*+".contains($0) } == true ? "•" : String(token.dropLast()) + "."
    return Marker(indent: ind, marker: marker, content: content)
  }

  private static func parseList(_ lines: [String], from start: Int) -> ([MarkdownListItem], Int) {
    var items: [MarkdownListItem] = []
    var stack: [Int] = []
    var index = start
    var pendingBlank = false
    var lastContentIndent = 0
    while index < lines.count {
      let line = lines[index]
      let trimmed = line.trimmingCharacters(in: .whitespaces)
      if trimmed.isEmpty { pendingBlank = true; index += 1; continue }
      if let marker = listMarker(line) {
        if let base = stack.first, marker.indent < base { break }
        if let last = stack.last, marker.indent >= last + 2 {
          if stack.count <= maxListDepth { stack.append(marker.indent) }
        } else {
          while stack.count > 1, marker.indent < stack[stack.count - 1] - 1 { stack.removeLast() }
          if stack.isEmpty { stack.append(marker.indent) }
        }
        var content = marker.content
        var task: Bool? = nil
        if let box = content.range(of: "^\\[( |x|X)\\](\\s+|$)", options: .regularExpression) {
          task = content[box].lowercased().hasPrefix("[x")
          content = String(content[box.upperBound...])
        }
        items.append(MarkdownListItem(depth: min(stack.count - 1, maxListDepth), marker: marker.marker, task: task, text: content))
        lastContentIndent = marker.indent + 2
        pendingBlank = false
        index += 1
        continue
      }
      // 들여쓴 줄은 이어 쓰기, 빈 줄 없이 오는 줄은 게으른 이어 쓰기(다른 블록 시작이면 끝).
      let ind = indent(line)
      let blockStart = trimmed.hasPrefix("#") || trimmed.hasPrefix(">") || isRule(trimmed)
        || MarkdownTableScanner.table(in: lines, at: index) != nil
      if items.isEmpty || blockStart || (pendingBlank && ind < lastContentIndent) { break }
      let last = items.removeLast()
      items.append(MarkdownListItem(depth: last.depth, marker: last.marker, task: last.task,
                                    text: last.text.isEmpty ? trimmed : last.text + (pendingBlank ? "\n\n" : "\n") + trimmed))
      pendingBlank = false
      index += 1
    }
    return (items, index)
  }

  // MARK: 줄 판정

  private static func atxHeading(_ trimmed: String) -> MarkdownBlock? {
    var level = 0
    for ch in trimmed { if ch == "#" { level += 1 } else { break } }
    guard (1...6).contains(level) else { return nil }
    let rest = trimmed.dropFirst(level)
    guard rest.isEmpty || rest.first == " " || rest.first == "\t" else { return nil }
    var title = rest.trimmingCharacters(in: .whitespaces)
    // 닫는 #들은 앞에 공백이 있을 때만 뗀다.
    if let closing = title.range(of: "\\s+#+$", options: .regularExpression) { title = String(title[..<closing.lowerBound]) }
    else if title.allSatisfy({ $0 == "#" }) { title = "" }
    return .heading(level: level, text: title)
  }

  static func isRule(_ trimmed: String) -> Bool {
    trimmed.range(of: "^([-*_])(\\s*\\1){2,}\\s*$", options: .regularExpression) != nil
  }

  private static func indent(_ line: String) -> Int {
    var count = 0
    for ch in line { if ch == " " { count += 1 } else if ch == "\t" { count += 4 } else { break } }
    return count
  }

  private static func dropIndent(_ line: String, _ count: Int) -> String {
    var removed = 0
    var rest = Substring(line)
    while removed < count, let first = rest.first, first == " " || first == "\t" {
      removed += first == "\t" ? 4 : 1
      rest = rest.dropFirst()
    }
    return String(rest)
  }
}

/// 인라인 글 준비 — 웹(core.ts)과 같은 범위만 링크로 둔다.
/// `<br>`은 코드 구간·이스케이프 밖에서만 줄바꿈으로 바꾸고, 일반 `http(s)://` 주소는 코드·기존 링크 밖에서 자동 링크한다(GFM autolink).
/// 링크는 호스트가 분명한 https·http(사용자 정보·포트 외 이상 문자 없음)와 mailto만 남기고 나머지는 글자로 둔다.
/// 상대·프로토콜 상대 주소는 받지 않으므로 앱 출처의 중계 경로(`/s/…`, `/_multi/…`)로 가는 링크도 생기지 않는다.
enum MarkdownInline {
  /// 코드 구간(같은 길이 백틱 쌍)과 `\` 이스케이프 밖의 `<br>`·`<br/>`·`<br />`만 줄바꿈으로 바꾼다.
  static func normalizeBreaks(_ raw: String) -> String {
    guard raw.range(of: "<br", options: .caseInsensitive) != nil else { return raw }
    let chars = Array(raw)
    var out = ""
    var i = 0
    while i < chars.count {
      let ch = chars[i]
      if ch == "\\", i + 1 < chars.count {
        out.append(ch); out.append(chars[i + 1]); i += 2; continue
      }
      if ch == "`" {
        var run = 0
        while i + run < chars.count, chars[i + run] == "`" { run += 1 }
        // 같은 길이의 닫는 백틱을 찾으면 그 사이를 그대로 옮긴다.
        var j = i + run
        var closed: Int? = nil
        while j < chars.count {
          if chars[j] == "`" {
            var r = 0
            while j + r < chars.count, chars[j + r] == "`" { r += 1 }
            if r == run { closed = j; break }
            j += r
          } else {
            j += 1
          }
        }
        if let closed {
          out.append(contentsOf: chars[i..<(closed + run)])
          i = closed + run
        } else {
          out.append(contentsOf: chars[i..<(i + run)])
          i += run
        }
        continue
      }
      if ch == "<", let end = breakTagEnd(chars, at: i) {
        out.append("\n")
        i = end
        continue
      }
      out.append(ch)
      i += 1
    }
    return out
  }

  /// chars[at]부터 `<br>`·`<br/>`·`<br />`(대소문자 무관)이면 끝 다음 위치.
  private static func breakTagEnd(_ chars: [Character], at start: Int) -> Int? {
    guard start + 3 < chars.count, chars[start + 1].lowercased() == "b", chars[start + 2].lowercased() == "r" else { return nil }
    var i = start + 3
    while i < chars.count, chars[i] == " " || chars[i] == "\t" { i += 1 }
    if i < chars.count, chars[i] == "/" { i += 1 }
    return i < chars.count && chars[i] == ">" ? i + 1 : nil
  }

  /// 링크 허용 — https·http는 분명한 호스트, 사용자 정보 없음, 제어 문자·역슬래시·공백 없음. mailto는 주소가 있을 때만.
  static func isSafeLink(_ url: URL) -> Bool {
    let raw = url.absoluteString
    guard raw.utf16.count <= 8192,
          !raw.unicodeScalars.contains(where: { $0.value < 0x21 || $0.value == 0x7f || $0 == "\\" }),
          !raw.lowercased().contains("%5c") else { return false }
    guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false), let scheme = components.scheme?.lowercased() else { return false }
    switch scheme {
    case "https", "http":
      guard raw.lowercased().hasPrefix(scheme + "://"), components.user == nil, components.password == nil,
            let host = components.host?.lowercased(), !host.isEmpty else { return false }
      let hostOK = host.range(of: "^[a-z0-9-]+(\\.[a-z0-9-]+)*\\.?$", options: .regularExpression) != nil
        || host.range(of: "^\\[[0-9a-f:.]+\\]$", options: .regularExpression) != nil
        || host == "localhost"
      return hostOK
    case "mailto":
      // 단일 주소만 — 쿼리(?subject=…)·여러 주소(,)·조각(#)은 받지 않는다.
      guard components.query == nil, components.fragment == nil, !raw.contains("?"), !raw.contains(",") else { return false }
      return components.path.range(of: "^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\\.[A-Za-z0-9-]+)+$", options: .regularExpression) != nil
    default:
      return false
    }
  }

  /// 인라인 마크다운을 해석해 위험한 링크·이미지 주소를 걷고, 코드·링크 밖의 일반 주소를 자동 링크한다.
  /// 해석에 실패하면 nil(호출부는 글자 그대로 그린다).
  static func attributed(_ raw: String) -> AttributedString? {
    let text = normalizeBreaks(raw)
    let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible)
    guard var attributed = try? AttributedString(markdown: text, options: options) else { return nil }
    for run in attributed.runs {
      if let link = run.link, !isSafeLink(link) { attributed[run.range].link = nil }
      if run.imageURL != nil { attributed[run.range].imageURL = nil }
    }
    autolink(&attributed)
    return attributed
  }

  /// GFM 자동 링크 — `http(s)://` 뒤 공백·`<` 전까지, 끝의 구두점(?!.,:*_~'")과 짝 없는 `)`는 뺀다.
  static func autolink(_ attributed: inout AttributedString) {
    guard String(attributed.characters).contains("http") else { return }
    var targets: [(Range<AttributedString.Index>, URL)] = []
    for run in attributed.runs where run.link == nil {
      if let intent = run.inlinePresentationIntent, intent.contains(.code) { continue }
      let segment = String(attributed[run.range].characters)
      for found in autolinkRanges(in: segment) {
        let startOffset = segment.distance(from: segment.startIndex, to: found.range.lowerBound)
        let length = segment.distance(from: found.range.lowerBound, to: found.range.upperBound)
        let lower = attributed.characters.index(run.range.lowerBound, offsetBy: startOffset)
        let upper = attributed.characters.index(lower, offsetBy: length)
        targets.append((lower..<upper, found.url))
      }
    }
    for (range, url) in targets { attributed[range].link = url }
  }

  /// 글 안의 자동 링크 후보(허용 검사 통과분만).
  static func autolinkRanges(in text: String) -> [(range: Range<String.Index>, url: URL)] {
    guard let regex = try? NSRegularExpression(pattern: "https?://[^\\s<]+", options: [.caseInsensitive]) else { return [] }
    let ns = text as NSString
    var out: [(Range<String.Index>, URL)] = []
    for match in regex.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
      // 단어 중간(앞이 글자·숫자)에서 시작하면 자동 링크가 아니다.
      if match.range.location > 0, let prev = ns.substring(with: NSRange(location: match.range.location - 1, length: 1)).unicodeScalars.first,
         CharacterSet.alphanumerics.contains(prev) { continue }
      var candidate = ns.substring(with: match.range)
      while let last = candidate.last {
        if "?!.,:*_~'\"".contains(last) { candidate.removeLast(); continue }
        if last == ")" && candidate.filter({ $0 == ")" }).count > candidate.filter({ $0 == "(" }).count { candidate.removeLast(); continue }
        break
      }
      guard let url = URL(string: candidate), isSafeLink(url),
            let range = Range(NSRange(location: match.range.location, length: (candidate as NSString).length), in: text) else { continue }
      out.append((range, url))
    }
    return out
  }
}


/// 인라인 참조형 링크 `[글][라벨]`·`[글][]`·`[라벨]`을 정의된 주소의 인라인 링크로 바꾼다.
/// 코드 구간·이스케이프·이미지(`![`)·이미 인라인 링크인 `[글](…)`·정의 없는 라벨은 그대로 둔다. 주소 허용 검사는 렌더 때 한다.
enum MarkdownReferenceLinks {
  static func resolve(_ text: String, _ refs: [String: String]) -> String {
    guard !refs.isEmpty, text.contains("[") else { return text }
    // Repeated shorthand must not multiply a large URL into an unbounded inline string.
    var remainingExpansion = min(65_536, 2_048 + text.utf8.count * 4)
    let chars = Array(text)
    var out = ""
    var i = 0
    func closing(from start: Int) -> Int? {
      var j = start
      while j < chars.count {
        if chars[j] == "\\" { j += 2; continue }
        if chars[j] == "[" || chars[j] == "`" { return nil }
        if chars[j] == "]" { return j }
        j += 1
      }
      return nil
    }
    while i < chars.count {
      let ch = chars[i]
      if ch == "\\", i + 1 < chars.count { out.append(ch); out.append(chars[i + 1]); i += 2; continue }
      if ch == "`" {
        var run = 0
        while i + run < chars.count, chars[i + run] == "`" { run += 1 }
        var j = i + run
        var end: Int? = nil
        while j < chars.count {
          if chars[j] == "`" {
            var r = 0
            while j + r < chars.count, chars[j + r] == "`" { r += 1 }
            if r == run { end = j + r; break }
            j += r
          } else { j += 1 }
        }
        let stop = end ?? (i + run)
        out.append(contentsOf: chars[i..<stop])
        i = stop
        continue
      }
      // 이미지 `![대체][라벨]`은 통째로 그대로 둔다(이미지는 그리지 않으며 참조도 풀지 않는다).
      if ch == "[", i > 0, chars[i - 1] == "!", let close = closing(from: i + 1) {
        var end = close + 1
        if end < chars.count, chars[end] == "[", let refClose = closing(from: end + 1) { end = refClose + 1 }
        out.append(contentsOf: chars[i..<end])
        i = end
        continue
      }
      if ch == "[", let close = closing(from: i + 1) {
        let label = String(chars[(i + 1)..<close])
        let next = close + 1 < chars.count ? chars[close + 1] : nil
        if next == "(" || next == ":" { out.append(contentsOf: chars[i...close]); i = close + 1; continue }
        var refLabel = label
        var end = close + 1
        if next == "[", let refClose = closing(from: close + 2) {
          let inner = String(chars[(close + 2)..<refClose])
          refLabel = inner.isEmpty ? label : inner
          end = refClose + 1
        }
        if !label.isEmpty, let url = refs[MarkdownBlockParser.normalizeLabel(refLabel)], url.utf8.count <= remainingExpansion, !url.contains(">") {
          remainingExpansion -= url.utf8.count
          out += "[\(label)](<\(url)>)"
          i = end
          continue
        }
      }
      out.append(ch)
      i += 1
    }
    return out
  }
}

/// 메시지 맨 앞 YAML 머리말(`---` … `---`) — 웹 core.ts extractFrontmatter와 같은 위치 판정.
/// 구분선 오인을 막으려고 맨 위 줄들이 모두 `key: value`(들여쓴 이어 쓰기·`- ` 목록 허용)일 때만 머리말로 본다.
enum MarkdownFrontmatter {
  struct Entry: Equatable, Sendable { let key: String; let value: String }

  static func extract(_ raw: String) -> (entries: [Entry], content: String)? {
    var text = Substring(raw)
    if text.hasPrefix("\u{FEFF}") { text = text.dropFirst() }
    let lines = text.replacingOccurrences(of: "\r\n", with: "\n").split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
    guard lines.count >= 3, lines[0].trimmingCharacters(in: .whitespaces) == "---", lines[0].hasPrefix("---") else { return nil }
    guard let close = lines.dropFirst().firstIndex(where: { $0.hasPrefix("---") && $0.trimmingCharacters(in: .whitespaces) == "---" }) else { return nil }
    var entries: [Entry] = []
    for line in lines[1..<close] {
      let trimmedEnd = line.replacingOccurrences(of: "\\s+$", with: "", options: .regularExpression)
      if trimmedEnd.trimmingCharacters(in: .whitespaces).isEmpty { continue }
      let topLevel = !(trimmedEnd.first?.isWhitespace ?? false)
      if topLevel, !trimmedEnd.hasPrefix("- "),
         let match = trimmedEnd.range(of: "^\\S[^:]{0,39}?:([ \t]|$)", options: .regularExpression) {
        let key = String(trimmedEnd[..<trimmedEnd[match].lastIndex(of: ":")!]).trimmingCharacters(in: .whitespaces)
        let value = String(trimmedEnd[match.upperBound...]).trimmingCharacters(in: .whitespaces)
        entries.append(Entry(key: key, value: value))
        continue
      }
      // 들여쓴 줄·목록 줄만 앞 항목에 이어 붙인다. 그 밖의 맨 위 글이 있으면 머리말이 아니다.
      guard let last = entries.popLast(), !topLevel || trimmedEnd.hasPrefix("- ") else { return nil }
      let folded = trimmedEnd.trimmingCharacters(in: .whitespaces)
      entries.append(Entry(key: last.key, value: last.value.isEmpty ? folded : last.value + " " + folded))
    }
    guard !entries.isEmpty else { return nil }
    let content = lines[(close + 1)...].joined(separator: "\n")
    return (entries, content)
  }
}
