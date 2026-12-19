import Foundation

// AI 응답 본문의 공통 마크다운 블록 판정 — 사령관·지휘관·TF 대화가 같이 쓴다. SwiftUI·UIKit 의존이 없다.
// 웹(Marked gfm)에서 실용적으로 쓰이는 블록을 다룬다: ATX·setext 제목(1~6), 구분선, 인용(중첩),
// 목록(-·*·+·번호, 작업, 중첩 및 다중 블록 항목), 펜스·들여쓴 코드, Mermaid 다이어그램, 이미지, GFM 표, 문단.
// 인라인 서식은 뷰가 AttributedString으로 그리고 링크는 안전한 주소·목표 링크·파일 좌표·미해결 위키 규칙을 따른다.
// HTML은 실행하지 않는다(`<br>`만 줄바꿈으로 바꾸고 나머지는 글자 그대로).

struct MarkdownListItem: Equatable, Sendable {
  /// 0부터 시작하는 중첩 깊이(최대 MarkdownBlockParser.maxListDepth).
  let depth: Int
  /// 글머리표(`•`) 또는 번호(`3.`).
  let marker: String
  /// 작업 목록이면 완료 여부, 아니면 nil.
  let task: Bool?
  /// 항목 안의 재귀 블록들(여러 문단·코드 블록·표·인용·이미지 포함).
  let blocks: [MarkdownBlock]

  init(depth: Int, marker: String, task: Bool?, blocks: [MarkdownBlock]) {
    self.depth = depth
    self.marker = marker
    self.task = task
    self.blocks = blocks
  }

  init(depth: Int, marker: String, task: Bool?, text: String) {
    self.depth = depth
    self.marker = marker
    self.task = task
    self.blocks = text.isEmpty ? [] : [.paragraph(text)]
  }

  /// 단일 문단 항목을 읽는 편의 접근자.
  var text: String {
    blocks.compactMap { block -> String? in
      if case .paragraph(let s) = block { return s }
      return nil
    }.joined(separator: "\n\n")
  }
}

indirect enum MarkdownBlock: Equatable, Sendable {
  case paragraph(String)
  case heading(level: Int, text: String)
  case quote([MarkdownBlock])
  case list([MarkdownListItem])
  case code(language: String?, content: String)
  case mermaid(source: String)
  case image(alt: String, source: String)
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
  static func parseCached(_ text: String, references: [String: String] = [:], isStreaming: Bool = false) -> [MarkdownBlock] {
    // Reference destinations are message-scoped, not a property of a shared prose fragment.
    guard references.isEmpty, !isStreaming else { return parse(text, references: references, isStreaming: isStreaming) }
    let key = text as NSString
    if let hit = cache.object(forKey: key) { return hit.blocks }
    let blocks = parse(text, isStreaming: false)
    cache.setObject(CacheBox(blocks), forKey: key, cost: key.length * 2)
    return blocks
  }

  static func parse(_ text: String, quoteDepth: Int = 0, references: [String: String]? = nil, isStreaming: Bool = false) -> [MarkdownBlock] {
    let refs = references.map { $0.merging(referenceDefinitions(in: text)) { outer, _ in outer } } ?? referenceDefinitions(in: text)
    let out = parseProse(text, quoteDepth: quoteDepth, references: refs, isStreaming: isStreaming)
    let resolved = refs.isEmpty ? out : out.map { resolveReferences($0, refs) }
    return resolved.flatMap { expandImages($0) }
  }

  private struct Fence {
    let char: Character
    let length: Int
    let indent: Int
    let info: String
  }

  private static func fenceOf(_ line: String) -> Fence? {
    let chars = Array(line)
    var leading = 0
    while leading < chars.count, chars[leading] == " " { leading += 1 }
    guard leading <= 3, leading < chars.count else { return nil }
    let ch = chars[leading]
    guard ch == "`" || ch == "~" else { return nil }
    var end = leading
    while end < chars.count, chars[end] == ch { end += 1 }
    let length = end - leading
    guard length >= 3 else { return nil }
    let info = String(chars[end...]).trimmingCharacters(in: .whitespaces)
    if ch == "`", info.contains("`") { return nil }
    return Fence(char: ch, length: length, indent: leading, info: info)
  }

  private static func closes(_ open: Fence, _ line: String) -> Bool {
    guard let candidate = fenceOf(line) else { return false }
    return candidate.char == open.char && candidate.length >= open.length && candidate.info.isEmpty
  }

  // MARK: 참조형 링크 (한 줄 + 여러 줄 정의 지원)

  /// 펜스 밖, 문단 시작에 오는 `[label]: url "title"` 및 여러 줄 `[label]:\n  url\n  "title"` 정의를 모은다.
  /// 라벨은 대소문자·공백 무시, 첫 정의가 이긴다.
  static func referenceDefinitions(in text: String) -> [String: String] {
    guard text.contains("]:") else { return [:] }
    var refs: [String: String] = [:]
    for segment in OpenUIMessageSplitter.segments(text, openUI: false) {
      guard case .prose(let prose) = segment else { continue }
      let lines = prose.replacingOccurrences(of: "\r\n", with: "\n").split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
      var previousBlank = true
      var i = 0
      while i < lines.count {
        if previousBlank, let parsed = definitionSpan(in: lines, at: i) {
          if refs[parsed.label] == nil { refs[parsed.label] = parsed.url }
          previousBlank = true
          i = parsed.nextIndex
          continue
        }
        previousBlank = lines[i].trimmingCharacters(in: .whitespaces).isEmpty
        i += 1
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

  /// 한 줄 또는 여러 줄 참조형 링크 정의를 파싱해 `(label, url, nextIndex)`를 돌려준다.
  static func definitionSpan(in lines: [String], at index: Int) -> (label: String, url: String, nextIndex: Int)? {
    guard index < lines.count else { return nil }
    let first = lines[index]
    // 1) 한 줄 정의 (+ 선택적으로 다음 줄에 제목만 이어지는 경우)
    if let (label, url) = definition(first) {
      var next = index + 1
      if next < lines.count, isStandaloneRefTitle(lines[next]) {
        next += 1
      }
      return (label, url, next)
    }
    // 2) 여러 줄 정의: `[label]:` 다음 줄에 `<url>` 또는 `url`, 그 다음 줄에 선택 제목
    let labelOnlyPattern = "^ {0,3}\\[([^\\]\\[]{1,200})\\]:[ \t]*$"
    guard let labelRegex = try? NSRegularExpression(pattern: labelOnlyPattern),
          let labelMatch = labelRegex.firstMatch(in: first, range: NSRange(location: 0, length: (first as NSString).length)),
          index + 1 < lines.count else { return nil }
    let label = normalizeLabel((first as NSString).substring(with: labelMatch.range(at: 1)))
    let urlLine = lines[index + 1]
    let urlPattern = "^[ \t]*<?([^\\s<>]+)>?(?:[ \t]+(?:\"[^\"]*\"|'[^']*'|\\([^)]*\\)))?[ \t]*$"
    guard let urlRegex = try? NSRegularExpression(pattern: urlPattern),
          let urlMatch = urlRegex.firstMatch(in: urlLine, range: NSRange(location: 0, length: (urlLine as NSString).length)) else {
      return nil
    }
    let url = (urlLine as NSString).substring(with: urlMatch.range(at: 1))
    var next = index + 2
    if next < lines.count, isStandaloneRefTitle(lines[next]) {
      next += 1
    }
    return (label, url, next)
  }

  private static func isStandaloneRefTitle(_ line: String) -> Bool {
    line.range(of: "^[ \t]+(?:\"[^\"]*\"|'[^']*'|\\([^)]*\\))[ \t]*$", options: .regularExpression) != nil
  }

  static func normalizeLabel(_ label: String) -> String {
    label.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ").lowercased()
  }

  /// 표의 머리칸과 본문 칸에 참조형 링크 정의를 적용한다(최상위 `.table` 조각에서도 공용으로 사용).
  static func resolveTableReferences(_ table: MarkdownTable, _ refs: [String: String]) -> MarkdownTable {
    guard !refs.isEmpty else { return table }
    return MarkdownTable(
      header: table.header.map { MarkdownReferenceLinks.resolve($0, refs) },
      alignments: table.alignments,
      rows: table.rows.map { $0.map { MarkdownReferenceLinks.resolve($0, refs) } },
      source: table.source,
      totalColumns: table.totalColumns,
      totalRows: table.totalRows
    )
  }

  private static func resolveReferences(_ block: MarkdownBlock, _ refs: [String: String]) -> MarkdownBlock {
    switch block {
    case .paragraph(let text): return .paragraph(MarkdownReferenceLinks.resolve(text, refs))
    case .heading(let level, let text): return .heading(level: level, text: MarkdownReferenceLinks.resolve(text, refs))
    case .quote(let inner): return .quote(inner.map { resolveReferences($0, refs) })
    case .list(let items):
      return .list(items.map {
        MarkdownListItem(depth: $0.depth, marker: $0.marker, task: $0.task, blocks: $0.blocks.map { resolveReferences($0, refs) })
      })
    case .table(let table):
      return .table(resolveTableReferences(table, refs))
    case .code, .mermaid, .image, .rule: return block
    }
  }

  // MARK: 이미지 블록 분리

  private static func expandImages(_ block: MarkdownBlock) -> [MarkdownBlock] {
    switch block {
    case .paragraph(let text):
      return splitParagraphImages(text)
    case .quote(let inner):
      return [.quote(inner.flatMap { expandImages($0) })]
    case .list(let items):
      return [.list(items.map {
        MarkdownListItem(depth: $0.depth, marker: $0.marker, task: $0.task, blocks: $0.blocks.flatMap { expandImages($0) })
      })]
    default:
      return [block]
    }
  }

  /// 문단 안의 `![alt](src)`를 코드 구간·이스케이프 밖에서만 `.image(alt:source:)` 블록으로 분리한다.
  static func splitParagraphImages(_ text: String) -> [MarkdownBlock] {
    guard text.contains("![") else { return [.paragraph(text)] }
    let chars = Array(text)
    var out: [MarkdownBlock] = []
    var buf = ""
    func flushParagraph() {
      let trimmed = buf.trimmingCharacters(in: .whitespacesAndNewlines)
      if !trimmed.isEmpty { out.append(.paragraph(trimmed)) }
      buf = ""
    }

    var i = 0
    while i < chars.count {
      let ch = chars[i]
      if ch == "\\", i + 1 < chars.count {
        buf.append(ch); buf.append(chars[i + 1]); i += 2; continue
      }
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
        buf.append(contentsOf: chars[i..<stop])
        i = stop
        continue
      }
      if ch == "!", i + 1 < chars.count, chars[i + 1] == "[",
         let parsed = MarkdownLinkClassifier.parseInlineLink(chars, at: i + 1) {
        flushParagraph()
        out.append(.image(alt: parsed.label, source: parsed.destination))
        i = parsed.nextIndex
        continue
      }
      buf.append(ch)
      i += 1
    }
    flushParagraph()
    return out.isEmpty ? [.paragraph(text)] : out
  }

  // MARK: 펜스 밖 글

  private static func parseProse(_ prose: String, quoteDepth: Int, references: [String: String], isStreaming: Bool) -> [MarkdownBlock] {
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
      // 참조형 링크 정의 줄(한 줄·여러 줄)은 그리지 않는다(문단 중간 줄은 정의가 아니다).
      if paragraph.isEmpty, !references.isEmpty, let span = definitionSpan(in: lines, at: index), references[span.label] != nil {
        index = span.nextIndex
        continue
      }

      if let fence = fenceOf(line) {
        flush()
        index += 1
        var body: [String] = []
        var closed = false
        while index < lines.count {
          let inner = lines[index]
          index += 1
          if closes(fence, inner) { closed = true; break }
          body.append(dropIndent(inner, fence.indent))
        }
        let content = body.joined(separator: "\n")
        let language = fence.info.split(whereSeparator: { $0 == " " || $0 == "\t" }).first.map(String.init)
        if language?.lowercased() == "mermaid" {
          // 스트리밍 중 닫히지 않은 마지막 mermaid 펜스는 코드 블록으로 보류한다(데스크톱 deferUnclosedMermaid와 동일).
          if isStreaming && !closed {
            out.append(.code(language: language, content: content))
          } else {
            out.append(.mermaid(source: content))
          }
        } else {
          out.append(.code(language: language, content: content))
        }
        continue
      }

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
        out.append(.quote(quoteDepth < maxQuoteDepth ? parse(body, quoteDepth: quoteDepth + 1, references: references, isStreaming: isStreaming) : [.paragraph(body)]))
        continue
      }

      if listMarker(line) != nil {
        flush()
        let (items, end) = parseList(lines, from: index, quoteDepth: quoteDepth, references: references, isStreaming: isStreaming)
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

  // MARK: 목록 (재귀 다중 블록 항목 지원)

  private struct Marker {
    let indent: Int
    let contentIndent: Int
    let marker: String
    let content: String
  }

  private static func listMarker(_ line: String) -> Marker? {
    let ind = indent(line)
    let trimmed = line.trimmingCharacters(in: .whitespaces)
    guard let match = trimmed.range(of: "^([-*+]|[0-9]{1,9}[.)])(\\s+|$)", options: .regularExpression) else { return nil }
    let matchedStr = String(trimmed[match])
    let token = matchedStr.trimmingCharacters(in: .whitespaces)
    let content = String(trimmed[match.upperBound...])
    if isRule(trimmed) { return nil }
    let marker = token.first.map { "-*+".contains($0) } == true ? "•" : String(token.dropLast()) + "."
    let contentIndent = ind + max(2, matchedStr.count)
    return Marker(indent: ind, contentIndent: contentIndent, marker: marker, content: content)
  }

  private struct RawListItem {
    let depth: Int
    let marker: String
    let task: Bool?
    let contentIndent: Int
    var lines: [String]
  }

  private static func parseList(
    _ lines: [String],
    from start: Int,
    quoteDepth: Int,
    references: [String: String],
    isStreaming: Bool
  ) -> ([MarkdownListItem], Int) {
    var rawItems: [RawListItem] = []
    var stack: [Int] = []
    var index = start
    var pendingBlank = false
    var openFence: Fence? = nil

    while index < lines.count {
      let line = lines[index]
      let trimmed = line.trimmingCharacters(in: .whitespaces)
      let ind = indent(line)

      // 목록 항목 안의 펜스 코드 블록 진행 중이면 빈 줄·#·>·- 포함 닫힐 때까지 그대로 수집한다.
      if let fence = openFence, !rawItems.isEmpty {
        let lastIdx = rawItems.count - 1
        let stripped = dropIndent(line, min(ind, rawItems[lastIdx].contentIndent))
        rawItems[lastIdx].lines.append(stripped)
        if closes(fence, stripped) {
          openFence = nil
        }
        index += 1
        continue
      }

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
        rawItems.append(RawListItem(
          depth: min(stack.count - 1, maxListDepth),
          marker: marker.marker,
          task: task,
          contentIndent: marker.contentIndent,
          lines: content.isEmpty ? [] : [content]
        ))
        pendingBlank = false
        index += 1
        continue
      }

      guard !rawItems.isEmpty else { break }
      let lastIdx = rawItems.count - 1
      let minContIndent = max(rawItems[lastIdx].contentIndent - 1, (stack.last ?? 0) + 2)
      let indentedContinuation = ind >= minContIndent

      // 들여쓴 줄은 항목 안의 다중 블록(코드 펜스·표·인용·문단)으로 이어 붙인다.
      if indentedContinuation {
        if pendingBlank && !rawItems[lastIdx].lines.isEmpty {
          rawItems[lastIdx].lines.append("")
        }
        let stripped = dropIndent(line, min(ind, rawItems[lastIdx].contentIndent))
        if let fence = fenceOf(stripped) {
          openFence = fence
        }
        rawItems[lastIdx].lines.append(stripped)
        pendingBlank = false
        index += 1
        continue
      }

      // 빈 줄 없이 오는 줄은 게으른 이어 쓰기(다른 블록 시작이면 목록 종료).
      let blockStart = trimmed.hasPrefix("#") || trimmed.hasPrefix(">") || isRule(trimmed)
        || trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~")
        || MarkdownTableScanner.table(in: lines, at: index) != nil
      if blockStart || pendingBlank { break }
      rawItems[lastIdx].lines.append(trimmed)
      pendingBlank = false
      index += 1
    }

    let items: [MarkdownListItem] = rawItems.map { raw in
      let body = raw.lines.joined(separator: "\n")
      if body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        return MarkdownListItem(depth: raw.depth, marker: raw.marker, task: raw.task, blocks: [])
      }
      // 단순 문단이면 빠르게 처리, 다중 블록 가능성이 있으면 재귀 파싱한다.
      let mayBeMultiBlock = body.contains("\n\n") || body.contains("```") || body.contains("~~~")
        || body.contains("|") || body.contains(">") || body.contains("![")
      if mayBeMultiBlock && quoteDepth < maxQuoteDepth {
        let parsed = parse(body, quoteDepth: quoteDepth + 1, references: references, isStreaming: isStreaming)
        return MarkdownListItem(depth: raw.depth, marker: raw.marker, task: raw.task, blocks: parsed)
      }
      return MarkdownListItem(depth: raw.depth, marker: raw.marker, task: raw.task, blocks: [.paragraph(body)])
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
/// 허용된 `objective:<uuid>` 링크는 내부 `fleet-objective://`로 연결하고, 파일 링크는 경로·행·열을 보존하는 비클릭 코드 표기로 둔다.
/// 미해결 위키 링크 `[[wiki:id]]`는 원문 그대로 남긴다.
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

  static func isSafeHost(_ host: String) -> Bool {
    host.range(of: "^[a-z0-9-]+(\\.[a-z0-9-]+)*\\.?$", options: .regularExpression) != nil
      || host.range(of: "^\\[[0-9a-f:.]+\\]$", options: .regularExpression) != nil
      || host == "localhost"
  }

  static func isSafeExternalHTTPURL(_ url: URL) -> Bool {
    let raw = url.absoluteString
    guard raw.utf16.count <= 8192,
          !raw.unicodeScalars.contains(where: { $0.value < 0x21 || $0.value == 0x7f || $0 == "\\" }),
          !raw.lowercased().contains("%5c") else { return false }
    guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
          let scheme = components.scheme?.lowercased(),
          scheme == "https" || scheme == "http" else { return false }
    guard raw.lowercased().hasPrefix(scheme + "://"),
          components.user == nil, components.password == nil,
          let host = components.host?.lowercased(), !host.isEmpty else { return false }
    return isSafeHost(host)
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
      return isSafeHost(host)
    case "mailto":
      // 단일 주소만 — 쿼리(?subject=…)·여러 주소(,)·조각(#)은 받지 않는다.
      guard components.query == nil, components.fragment == nil, !raw.contains("?"), !raw.contains(",") else { return false }
      return components.path.range(of: "^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\\.[A-Za-z0-9-]+)+$", options: .regularExpression) != nil
    default:
      return false
    }
  }

  /// 인라인 마크다운을 해석해 목표 링크·파일 링크·위키 링크·위험한 주소를 처리하고 자동 링크를 붙인다.
  /// 해석에 실패하면 nil(호출부는 글자 그대로 그린다).
  static func attributed(_ raw: String, ports: OpenUIPorts = OpenUIPorts()) -> AttributedString? {
    let normalized = normalizeBreaks(raw)
    var fileLinks = Set<URL>()
    let prepared = preprocessInlineLinks(normalized, ports: ports, fileLinks: &fileLinks)
    let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible)
    guard var attributed = try? AttributedString(markdown: prepared, options: options) else { return nil }
    for run in attributed.runs {
      if let link = run.link {
        let isInternalObj = MarkdownLinkClassifier.objectiveId(fromInternalURL: link) != nil
        if !isInternalObj && !fileLinks.contains(link) && !isSafeLink(link) {
          attributed[run.range].link = nil
        }
      }
      if run.imageURL != nil { attributed[run.range].imageURL = nil }
    }
    autolink(&attributed)
    return attributed
  }

  /// 코드 구간 밖의 인라인 링크(`[label](dest)`), 맨 주소 `objective:<uuid>`, `[[wiki:...]]`를 전처리한다.
  private static func preprocessInlineLinks(_ text: String, ports: OpenUIPorts, fileLinks: inout Set<URL>) -> String {
    guard text.contains("[") || text.lowercased().contains("objective:") else { return text }
    let chars = Array(text)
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
      // 미해결 위키 링크 `[[wiki:...]]` 원문 보존
      if ch == "[", i + 1 < chars.count, chars[i + 1] == "[" {
        var j = i + 2
        var foundClose: Int? = nil
        while j + 1 < chars.count {
          if chars[j] == "]", chars[j + 1] == "]" { foundClose = j + 2; break }
          if chars[j] == "\n" { break }
          j += 1
        }
        if let end = foundClose {
          // AttributedString(markdown:)가 대괄호를 먹지 않도록 이스케이프해 원문 글자를 그대로 유지한다.
          let inner = String(chars[(i + 2)..<(end - 2)])
          out += "\\[\\[\(inner)\\]\\]"
          i = end
          continue
        }
      }
      // 이미지 `![alt](src)`가 인라인(예: 표 칸)에 남았으면 대체 글만 남긴다.
      if ch == "!", i + 1 < chars.count, chars[i + 1] == "[",
         let parsed = MarkdownLinkClassifier.parseInlineLink(chars, at: i + 1) {
        out += parsed.label
        i = parsed.nextIndex
        continue
      }
      // 마크다운 인라인 링크 `[label](dest)` (중첩 대괄호 포함)
      if ch == "[", let parsed = MarkdownLinkClassifier.parseInlineLink(chars, at: i) {
        let dest = parsed.destination
        if let objId = MarkdownLinkClassifier.parseObjectiveId(dest) {
          if ports.canOpen("objective:\(objId)"), let internalURL = MarkdownLinkClassifier.internalObjectiveURL(id: objId) {
            let escapedLabel = escapeBrackets(parsed.label.isEmpty ? "objective:\(objId)" : parsed.label)
            out += "[\(escapedLabel)](\(internalURL.absoluteString))"
          } else {
            out += parsed.label
          }
          i = parsed.nextIndex
          continue
        }
        if let fileRef = MarkdownFileRef.parse(dest) {
          let display = inlineCodeSpan(fileRef.displayText(label: parsed.label))
          if ports.openFile != nil,
             let url = URL(string: "\(MarkdownFileRef.linkScheme):\(Data(dest.utf8).base64EncodedString())") {
            fileLinks.insert(url)
            out += "[\(display)](\(url.absoluteString))"
          } else {
            out += display
          }
          i = parsed.nextIndex
          continue
        }
        if parsed.label.contains("[") || parsed.label.contains("]") {
          let escapedLabel = escapeBrackets(parsed.label)
          out += "[\(escapedLabel)](<\(dest)>)"
          i = parsed.nextIndex
          continue
        }
        out.append(contentsOf: chars[i..<parsed.nextIndex])
        i = parsed.nextIndex
        continue
      }
      // 맨 주소 `objective:<uuid>`
      if (ch == "o" || ch == "O"),
         i == 0 || (!chars[i - 1].isLetter && !chars[i - 1].isNumber),
         i + 46 <= chars.count {
        let slice = String(chars[i..<(i + 46)])
        if let objId = MarkdownLinkClassifier.parseObjectiveId(slice) {
          let afterOK = (i + 46 == chars.count) || !(chars[i + 46].isLetter || chars[i + 46].isNumber || chars[i + 46] == "-")
          if afterOK {
            if ports.canOpen("objective:\(objId)"), let internalURL = MarkdownLinkClassifier.internalObjectiveURL(id: objId) {
              let resolvedTitle = ports.resolveObjective?(objId)?.title
              let label = (resolvedTitle?.isEmpty == false ? resolvedTitle! : slice)
              out += "[\(escapeBrackets(label))](\(internalURL.absoluteString))"
            } else {
              out += slice
            }
            i += 46
            continue
          }
        }
      }
      out.append(ch)
      i += 1
    }
    return out
  }

  private static func escapeBrackets(_ text: String) -> String {
    text.replacingOccurrences(of: "[", with: "\\[").replacingOccurrences(of: "]", with: "\\]")
  }

  private static func inlineCodeSpan(_ text: String) -> String {
    let cleaned = text.replacingOccurrences(of: "\n", with: " ")
    let longest = cleaned.split(omittingEmptySubsequences: true) { $0 != "`" }.map(\.count).max() ?? 0
    let fence = String(repeating: "`", count: longest + 1)
    return "\(fence) \(cleaned) \(fence)"
  }

  /// GFM 자동 링크 — `http(s)://` 뒤 공백·`<` 전까지, 끝의 구두점(?!.,:*_~'")과 짝 없는 `)`는 뺀다.
  /// 맨 주소 `http(s)://`는 데스크톱 `shortLinkLabel` 규칙으로 표시 글자를 줄이되 실제 링크 URL은 원문 그대로 둔다.
  static func autolink(_ attributed: inout AttributedString) {
    guard String(attributed.characters).contains("http") else { return }
    var targets: [(Range<AttributedString.Index>, URL, String)] = []
    for run in attributed.runs where run.link == nil {
      if let intent = run.inlinePresentationIntent, intent.contains(.code) { continue }
      let segment = String(attributed[run.range].characters)
      for found in autolinkRanges(in: segment) {
        let startOffset = segment.distance(from: segment.startIndex, to: found.range.lowerBound)
        let length = segment.distance(from: found.range.lowerBound, to: found.range.upperBound)
        let lower = attributed.characters.index(run.range.lowerBound, offsetBy: startOffset)
        let upper = attributed.characters.index(lower, offsetBy: length)
        let short = MarkdownLinkClassifier.shortLinkLabel(found.url)
        targets.append((lower..<upper, found.url, short))
      }
    }
    // 뒤에서부터 치환해야 앞쪽 인덱스가 어긋나지 않는다.
    for (range, url, short) in targets.reversed() {
      let attrs = attributed[range].runs.first?.attributes ?? AttributeContainer()
      var replacement = AttributedString(short, attributes: attrs)
      replacement.link = url
      attributed.replaceSubrange(range, with: replacement)
    }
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


/// 인라인 참조형 링크 `[글][라벨]`·`[글][]`·`[라벨]`과 참조형 이미지 `![대체][라벨]`을 정의된 주소의 인라인 형태로 바꾼다.
/// 중첩 대괄호 라벨(`[a [b]][ref]`)을 지원하며, 코드 구간·이스케이프·`[[wiki:id]]`·이미 인라인인 `[글](…)`·정의 없는 라벨은 그대로 둔다.
enum MarkdownReferenceLinks {
  static func resolve(_ text: String, _ refs: [String: String]) -> String {
    guard !refs.isEmpty, text.contains("[") else { return text }
    // Repeated shorthand must not multiply a large URL into an unbounded inline string.
    var remainingExpansion = min(65_536, 2_048 + text.utf8.count * 4)
    let chars = Array(text)
    var out = ""
    var i = 0

    /// 중첩 대괄호(`[a [b]]`)를 허용하며 짝이 맞는 `]` 위치를 찾는다.
    func closingLabel(from start: Int) -> Int? {
      var depth = 1
      var j = start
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
          if depth == 0 { return j }
        }
        j += 1
      }
      return nil
    }

    func closingRef(from start: Int) -> Int? {
      var j = start
      while j < chars.count {
        if chars[j] == "\\", j + 1 < chars.count { j += 2; continue }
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
      // 미해결 위키 링크 `[[wiki:...]]`는 절대 건드리지 않는다.
      if ch == "[", i + 1 < chars.count, chars[i + 1] == "[" {
        var j = i + 2
        var foundClose: Int? = nil
        while j + 1 < chars.count {
          if chars[j] == "]", chars[j + 1] == "]" { foundClose = j + 2; break }
          if chars[j] == "\n" { break }
          j += 1
        }
        if let end = foundClose {
          out.append(contentsOf: chars[i..<end])
          i = end
          continue
        }
      }
      // 참조형 이미지 `![대체][라벨]`·`![대체][]`·`![라벨]`을 `![대체](<url>)`로 풀이한다.
      if ch == "!", i + 1 < chars.count, chars[i + 1] == "[", let close = closingLabel(from: i + 2) {
        let alt = String(chars[(i + 2)..<close])
        let next = close + 1 < chars.count ? chars[close + 1] : nil
        if next == "(" {
          out.append(contentsOf: chars[i...close])
          i = close + 1
          continue
        }
        var refLabel = alt
        var end = close + 1
        if next == "[", let refClose = closingRef(from: close + 2) {
          let inner = String(chars[(close + 2)..<refClose])
          refLabel = inner.isEmpty ? alt : inner
          end = refClose + 1
        }
        if !refLabel.isEmpty, let url = refs[MarkdownBlockParser.normalizeLabel(refLabel)], url.utf8.count <= remainingExpansion, !url.contains(">") {
          remainingExpansion -= url.utf8.count
          out += "![\(alt)](<\(url)>)"
          i = end
          continue
        }
        out.append(contentsOf: chars[i..<end])
        i = end
        continue
      }
      if ch == "[", let close = closingLabel(from: i + 1) {
        let label = String(chars[(i + 1)..<close])
        let next = close + 1 < chars.count ? chars[close + 1] : nil
        if next == "(" || next == ":" { out.append(contentsOf: chars[i...close]); i = close + 1; continue }
        var refLabel = label
        var end = close + 1
        if next == "[", let refClose = closingRef(from: close + 2) {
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
