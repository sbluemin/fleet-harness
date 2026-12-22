import Combine
import Foundation

// OpenUI 네이티브 판정 — SwiftUI·UIKit 의존 없이 메시지 본문을 나누고 `openui-lang` 블록을 읽기 전용 트리로 바꾼다.
//
// 기준은 웹이다: runtime/fleet-openui/openui-guide.ts(모델 문법), openui-prune.ts(위치 인자 순서·상한·정제),
// runtime/fleet-screen/foundation/markdown/core.ts(펜스 언어 `openui-lang`, 별칭 `openui`).
// 웹처럼 틀린 요소만 빼고 나머지를 그린다. 그릴 것이 남지 않으면 호출부가 안내와 접힌 원문으로 대체한다.
// 상호작용은 웹(openui-library.tsx)과 같다: 확정된 블록에서 사람이 누를 때만, 블록당 전송 1회, 초안은 입력창만 채운다.
// 내부 대상(사령관·목표·임무)은 호출부 포트가, 정식 HTTPS 링크는 렌더러가 외부로 연다.
// 상한은 Android(openui/OpenUiParser.kt)와 같게 둔다: 원문 16KB, 토큰 2만, 식 깊이 32, 참조 깊이 24, 요소 400.

enum OpenUILimits {
  static let maxSource = 16 * 1024
  static let maxTokens = 20_000
  static let maxExpressionDepth = 32
  static let maxReferenceDepth = 24
  static let maxElements = 400
  /// 참조 풀이 때 방문하는 모든 노드(값·배열·호출·액션·참조) 수. 넘으면 블록 전체를 대체한다.
  static let maxVisits = 20_000
  /// 참조와 식 중첩을 합친 실제 재귀 깊이. 넘으면 블록 전체를 대체한다.
  static let maxResolveDepth = 64
}

// MARK: - 본문 분할

/// 메시지 본문 조각. 글 조각에는 펜스가 없으므로 기존 마크다운 렌더러에 그대로 넘긴다.
enum OpenUIMessageSegment: Equatable, Sendable {
  /// 펜스 밖의 일반 글(앞뒤 빈 줄만 정리).
  case prose(String)
  /// OpenUI가 아닌 펜스. 안의 글은 한 글자도 해석하지 않는다.
  case code(language: String?, content: String, closed: Bool)
  /// 최상위 `openui-lang`/`openui` 펜스 본문. closed가 false면 메시지 끝까지 닫히지 않았다.
  case openUI(source: String, closed: Bool)
  /// 펜스 밖의 GFM 표(웹 Marked GFM과 같은 판정).
  case table(MarkdownTable)
}

enum OpenUIMessageSplitter {
  static let languages: Set<String> = ["openui-lang", "openui"]

  private struct Fence {
    let char: Character
    let length: Int
    let indent: Int
    let info: String
  }

  /// CommonMark식 펜스로 나눈다. 들여쓰기 4칸 이상·인용·목록 안의 펜스는 일반 글로 남는다.
  /// openUI가 false면(사람 글 등) OpenUI 펜스도 코드 조각이 된다.
  static func segments(_ raw: String, openUI: Bool) -> [OpenUIMessageSegment] {
    let normalized = raw.replacingOccurrences(of: "\r\n", with: "\n")
    let lines = normalized.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
    var out: [OpenUIMessageSegment] = []
    var prose: [String] = []

    func flushProse() {
      guard !prose.isEmpty else { return }
      let joined = prose.joined(separator: "\n")
      prose.removeAll()
      let trimmed = joined.trimmingCharacters(in: CharacterSet(charactersIn: "\n"))
      if !trimmed.trimmingCharacters(in: .whitespaces).isEmpty { out.append(.prose(trimmed)) }
    }

    var index = 0
    while index < lines.count {
      let line = lines[index]
      guard let fence = fenceOf(line) else {
        prose.append(line)
        index += 1
        continue
      }
      flushProse()
      index += 1
      var body: [String] = []
      var closed = false
      while index < lines.count {
        let inner = lines[index]
        index += 1
        if closes(fence, inner) { closed = true; break }
        body.append(stripIndent(inner, upTo: fence.indent))
      }
      let language = fence.info.split(whereSeparator: { $0 == " " || $0 == "\t" }).first.map(String.init)
      if openUI, let language, languages.contains(language) {
        out.append(.openUI(source: body.joined(separator: "\n"), closed: closed))
      } else {
        out.append(.code(language: language, content: body.joined(separator: "\n"), closed: closed))
      }
    }
    flushProse()
    return out.isEmpty ? [.prose(raw)] : out
  }

  /// 그릴 OpenUI 펜스가 있을 때만 조각을 돌려준다. nil이면 호출부는 원문을 기존 렌더러에 그대로 넘긴다
  /// (펜스가 없거나 일반 코드 펜스만 있는 응답, openUI가 꺼진 화자는 기존 본문 그대로).
  /// 표도 같이 찾는다. 그릴 OpenUI 블록이나 표가 하나도 없으면 nil이라 기존 본문 그대로다.
  static func openUISegments(_ raw: String, openUI: Bool) -> [OpenUIMessageSegment]? {
    guard openUI else { return nil }
    let mayHaveBlock = raw.contains("openui") && (raw.contains("```") || raw.contains("~~~"))
    let mayHaveTable = raw.contains("|") && raw.contains("-")
    guard mayHaveBlock || mayHaveTable else { return nil }
    var parts = segments(raw, openUI: true)
    if mayHaveTable {
      parts = parts.flatMap { part -> [OpenUIMessageSegment] in
        if case .prose(let text) = part { return MarkdownTableScanner.split(text) }
        return [part]
      }
    }
    let drawn = parts.contains { part in
      switch part {
      case .openUI, .table: return true
      case .prose, .code: return false
      }
    }
    return drawn ? parts : nil
  }

  private static func fenceOf(_ line: String) -> Fence? {
    let chars = Array(line)
    var indent = 0
    while indent < chars.count, chars[indent] == " " { indent += 1 }
    guard indent <= 3, indent < chars.count else { return nil }
    let ch = chars[indent]
    guard ch == "`" || ch == "~" else { return nil }
    var end = indent
    while end < chars.count, chars[end] == ch { end += 1 }
    let length = end - indent
    guard length >= 3 else { return nil }
    let info = String(chars[end...]).trimmingCharacters(in: .whitespaces)
    if ch == "`", info.contains("`") { return nil }
    return Fence(char: ch, length: length, indent: indent, info: info)
  }

  private static func closes(_ open: Fence, _ line: String) -> Bool {
    guard let candidate = fenceOf(line) else { return false }
    return candidate.char == open.char && candidate.length >= open.length && candidate.info.isEmpty
  }

  private static func stripIndent(_ line: String, upTo count: Int) -> String {
    guard count > 0 else { return line }
    var removed = 0
    var rest = Substring(line)
    while removed < count, rest.first == " " { rest = rest.dropFirst(); removed += 1 }
    return String(rest)
  }
}

// MARK: - 읽기 전용 트리

enum OpenUITone: String, Equatable, Sendable { case good, warn, bad, wait }
enum OpenUIStepState: String, Equatable, Sendable { case todo, running, waiting, done, blocked }
enum OpenUISnippetKind: String, Equatable, Sendable { case path, command, diff, code }

struct OpenUIStat: Equatable, Sendable { let label: String; let value: String; let note: String?; let tone: OpenUITone? }
struct OpenUIStep: Equatable, Sendable { let label: String; let state: OpenUIStepState; let note: String? }
struct OpenUIFact: Equatable, Sendable { let label: String; let value: String; let tone: OpenUITone?; let copyable: Bool }
struct OpenUIMoment: Equatable, Sendable { let time: String; let label: String; let state: OpenUIStepState?; let note: String? }
struct OpenUIDelta: Equatable, Sendable { let label: String; let before: String; let after: String; let tone: OpenUITone? }
struct OpenUITag: Equatable, Sendable { let label: String; let tone: OpenUITone? }
struct OpenUISparkline: Equatable, Sendable { let label: String; let values: [Double]; let unit: String?; let tone: OpenUITone? }
struct OpenUISegmentPart: Equatable, Sendable { let label: String; let value: Double; let tone: OpenUITone? }

/// 대상은 화면에 원문 ID를 드러내지 않도록 종류만 남긴다.
enum OpenUITargetKind: Equatable, Sendable {
  case commodore
  case taskforce
  case objective
  case mission(Int)
  case link(host: String)
  case unknown

  /// 호출부 포트(canOpen/open)가 맡는 내부 대상.
  var isInternal: Bool {
    switch self {
    case .commodore, .taskforce, .objective, .mission: return true
    case .link, .unknown: return false
    }
  }
}

struct OpenUIEntity: Equatable, Sendable {
  /// 원문 대상(`objective:<uuid>` 등). 화면에는 쓰지 않고 열기 포트에만 넘긴다.
  let raw: String
  let target: OpenUITargetKind
  let title: String?
  let subtitle: String?
  let badge: String?
  let tone: OpenUITone?
}

enum OpenUIButtonEffect: Equatable, Sendable {
  /// 누르면 이 문장을 보낸다(최대 200자).
  case send(String)
  /// 입력창에 초안으로 채운다(전송하지 않는다).
  case draft(String)
  /// 대상을 연다. target이 .unknown이면 누를 수 없는 라벨로 남는다(웹의 거부된 @OpenUrl).
  case open(raw: String, target: OpenUITargetKind)
}

struct OpenUIButton: Equatable, Sendable { let label: String; let effect: OpenUIButtonEffect; let primary: Bool }

enum OpenUIField: Equatable, Sendable {
  case input(name: String, label: String, placeholder: String?)
  case select(name: String, label: String, options: [String])
}

struct OpenUIForm: Equatable, Sendable { let fields: [OpenUIField]; let template: String; let submit: String }
struct OpenUICheckItem: Equatable, Sendable {
  let label: String
  /// 고를 때 보낼 값. 없으면 label을 쓴다.
  let value: String?
  let checked: Bool
  let note: String?
  var selectedValue: String { value ?? label }
}
struct OpenUIChecklist: Equatable, Sendable { let items: [OpenUICheckItem]; let template: String; let submit: String }
struct OpenUITab: Equatable, Sendable { let label: String; let children: [OpenUIElement] }

indirect enum OpenUIElement: Equatable, Sendable {
  case stats([OpenUIStat])
  case steps([OpenUIStep])
  case bars(labels: [String], values: [Double], unit: String?)
  case table(columns: [String], rows: [[String]])
  case facts([OpenUIFact])
  case callout(text: String, tone: OpenUITone?, title: String?)
  case progress(label: String, done: Double, total: Double, note: String?)
  case timeline([OpenUIMoment])
  case compare(before: String, after: String, items: [OpenUIDelta])
  case tags([OpenUITag])
  case sparklines([OpenUISparkline])
  case entities([OpenUIEntity])
  case snippet(label: String, code: String, kind: OpenUISnippetKind?)
  case breakdown(label: String, segments: [OpenUISegmentPart], note: String?)
  case actions([OpenUIButton])
  case form(OpenUIForm)
  case checklist(OpenUIChecklist)
  case tabs([OpenUITab])
  case collapsible(label: String, children: [OpenUIElement], open: Bool)
}

struct OpenUICard: Equatable, Sendable {
  let title: String
  let subtitle: String?
  let children: [OpenUIElement]
}

enum OpenUIUnavailableReason: Error, Equatable, Sendable {
  /// 블록이 비었다.
  case empty
  /// 상한(원문·토큰·요소)을 넘었다.
  case tooLarge
  /// 확정됐는데 펜스가 닫히지 않았다(구문이 불완전).
  case incomplete
  /// `root = Card(...)`가 없거나 Card가 아니다.
  case noRoot
  /// 정제 후 그릴 것이 남지 않았다.
  case nothingToDraw
}

enum OpenUIBlockOutcome: Equatable, Sendable {
  /// 그릴 수 있다. omitted는 빠진 요소 수(0이면 안내 없음).
  case card(OpenUICard, omitted: Int)
  /// 흐르는 중이며 아직 닫히지 않았다.
  case pending
  /// 그릴 수 없다. 호출부는 안내와 접힌 원문을 보여 준다.
  case unavailable(OpenUIUnavailableReason)
}

// MARK: - 판정 진입점

enum OpenUIBlockJudge {
  private final class CacheBox: NSObject {
    let outcome: OpenUIBlockOutcome
    init(_ outcome: OpenUIBlockOutcome) { self.outcome = outcome }
  }
  nonisolated(unsafe) private static let cache: NSCache<NSString, CacheBox> = {
    let cache = NSCache<NSString, CacheBox>()
    cache.countLimit = 128
    return cache
  }()

  /// 블록 하나를 판정한다. 흐르는 중 미종결은 대기, 확정 미종결은 구문 불완전으로 대체한다.
  static func judge(source: String, closed: Bool, isStreaming: Bool) -> OpenUIBlockOutcome {
    if !closed { return isStreaming ? .pending : .unavailable(.incomplete) }
    let key = source as NSString
    if let hit = cache.object(forKey: key) { return hit.outcome }
    let outcome = evaluate(source)
    cache.setObject(CacheBox(outcome), forKey: key)
    return outcome
  }

  static func evaluate(_ source: String) -> OpenUIBlockOutcome {
    if source.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return .unavailable(.empty) }
    if source.utf16.count > OpenUILimits.maxSource { return .unavailable(.tooLarge) }
    let program: OpenUIProgram
    switch OpenUIProgram.parse(source) {
    case .success(let parsed): program = parsed
    case .failure(let failure): return .unavailable(failure)
    }
    var builder = OpenUITreeBuilder(program: program)
    return builder.build()
  }
}

// MARK: - 어휘·구문

private enum OpenUIToken: Equatable {
  case identifier(String)
  case string(String)
  case number(Double)
  case action(String)
  case variable(String)
  case punct(Character)
  /// 지원하지 않는 기호(연산자 등).
  case other(Character)
  /// 닫히지 않은 문자열.
  case broken
}

/// 해석한 식. 참조는 판정 단계에서 푼다.
private indirect enum OpenUIExpr: Equatable {
  case string(String)
  case number(Double)
  case bool(Bool)
  case null
  case array([OpenUIExpr])
  case call(String, [OpenUIExpr])
  case reference(String)
  case action(String, [OpenUIExpr])
  /// $변수·객체·식·깨진 구문 — 이를 담은 요소는 그리지 않는다.
  case unsupported
}

private struct OpenUIProgram {
  var statements: [String: OpenUIExpr] = [:]
  var rootName: String?
  var malformedStatements = 0

  static func parse(_ source: String) -> Result<OpenUIProgram, OpenUIUnavailableReason> {
    var program = OpenUIProgram()
    var tokenTotal = 0
    var pending: [OpenUIToken] = []
    var depth = 0

    func finish() {
      defer { pending.removeAll(); depth = 0 }
      guard !pending.isEmpty else { return }
      guard pending.count >= 3, case .identifier(let name) = pending[0], pending[1] == .punct("=") else {
        program.malformedStatements += 1
        return
      }
      var parser = OpenUIExprParser(tokens: Array(pending[2...]))
      let expr = parser.parseStatementValue()
      program.statements[name] = expr
      if program.rootName == nil || name == "root" {
        if name == "root" || program.rootName == nil { program.rootName = name }
      }
    }

    for rawLine in source.replacingOccurrences(of: "\r\n", with: "\n").split(separator: "\n", omittingEmptySubsequences: false) {
      let line = String(rawLine)
      let trimmed = line.trimmingCharacters(in: .whitespaces)
      if depth == 0, trimmed.isEmpty || trimmed.hasPrefix("//") { continue }
      let tokens = lex(line)
      tokenTotal += tokens.count
      if tokenTotal > OpenUILimits.maxTokens { return .failure(.tooLarge) }
      pending.append(contentsOf: tokens)
      for token in tokens {
        if case .punct(let ch) = token {
          if ch == "(" || ch == "[" || ch == "{" { depth += 1 }
          if ch == ")" || ch == "]" || ch == "}" { depth = max(0, depth - 1) }
        }
      }
      if tokens.contains(.broken) { depth = 0 }
      if depth == 0 { finish() }
    }
    finish()
    if program.statements["root"] != nil { program.rootName = "root" }
    return .success(program)
  }

  private static func lex(_ line: String) -> [OpenUIToken] {
    let chars = Array(line)
    var out: [OpenUIToken] = []
    var i = 0
    func isIdentStart(_ c: Character) -> Bool { c == "_" || (c.isASCII && c.isLetter) }
    func isIdentPart(_ c: Character) -> Bool { c == "_" || (c.isASCII && (c.isLetter || c.isNumber)) }
    while i < chars.count {
      let c = chars[i]
      if c == " " || c == "\t" { i += 1; continue }
      if c == "/", i + 1 < chars.count, chars[i + 1] == "/" { break }
      if c == "\"" {
        var value = ""
        var j = i + 1
        var terminated = false
        while j < chars.count {
          let d = chars[j]
          if d == "\"" { terminated = true; j += 1; break }
          if d == "\\", j + 1 < chars.count {
            let e = chars[j + 1]
            switch e {
            case "n": value.append("\n"); j += 2
            case "t": value.append("\t"); j += 2
            case "r": value.append("\r"); j += 2
            case "\"": value.append("\""); j += 2
            case "\\": value.append("\\"); j += 2
            case "/": value.append("/"); j += 2
            case "u":
              let hex = j + 6 <= chars.count ? String(chars[(j + 2)..<(j + 6)]) : ""
              if hex.count == 4, let code = UInt32(hex, radix: 16), let scalar = Unicode.Scalar(code) {
                value.unicodeScalars.append(scalar)
                j += 6
              } else {
                value.append("u"); j += 2
              }
            default: value.append(e); j += 2
            }
            continue
          }
          value.append(d)
          j += 1
        }
        out.append(terminated ? .string(value) : .broken)
        i = j
        continue
      }
      let startsNumber = c.isASCII && c.isNumber
        || (c == "-" && i + 1 < chars.count && chars[i + 1].isASCII && chars[i + 1].isNumber)
        || (c == "." && i + 1 < chars.count && chars[i + 1].isASCII && chars[i + 1].isNumber)
      if startsNumber {
        var j = i + (c == "-" ? 1 : 0)
        while j < chars.count, chars[j].isASCII, chars[j].isNumber || chars[j] == "." { j += 1 }
        if j < chars.count, chars[j] == "e" || chars[j] == "E" {
          var k = j + 1
          if k < chars.count, chars[k] == "+" || chars[k] == "-" { k += 1 }
          if k < chars.count, chars[k].isASCII, chars[k].isNumber {
            j = k
            while j < chars.count, chars[j].isASCII, chars[j].isNumber { j += 1 }
          }
        }
        if let value = Double(String(chars[i..<j])) { out.append(.number(value)) } else { out.append(.other(c)) }
        i = j
        continue
      }
      if isIdentStart(c) || ((c == "@" || c == "$") && i + 1 < chars.count && isIdentStart(chars[i + 1])) {
        var j = i + ((c == "@" || c == "$") ? 1 : 0)
        let start = j
        while j < chars.count, isIdentPart(chars[j]) { j += 1 }
        let name = String(chars[start..<j])
        out.append(c == "@" ? .action(name) : c == "$" ? .variable(name) : .identifier(name))
        i = j
        continue
      }
      if "()[]{},=:".contains(c) { out.append(.punct(c)) } else { out.append(.other(c)) }
      i += 1
    }
    return out
  }
}

private struct OpenUIExprParser {
  let tokens: [OpenUIToken]
  var position = 0

  init(tokens: [OpenUIToken]) { self.tokens = tokens }

  mutating func parseStatementValue() -> OpenUIExpr {
    let value = parse(depth: 0)
    return position == tokens.count ? value : .unsupported
  }

  private var current: OpenUIToken? { position < tokens.count ? tokens[position] : nil }

  /// 인자 하나. 뒤에 연산자 등이 붙으면 다음 쉼표·닫는 괄호까지 건너뛰고 미지원으로 본다.
  private mutating func parseArgument(depth: Int) -> OpenUIExpr {
    let value = parse(depth: depth)
    if let token = current, token != .punct(","), token != .punct(")"), token != .punct("]") {
      skipToSeparator()
      return .unsupported
    }
    return value
  }

  private mutating func skipToSeparator() {
    var nested = 0
    while let token = current {
      if case .punct(let ch) = token {
        if ch == "(" || ch == "[" || ch == "{" { nested += 1 }
        if ch == ")" || ch == "]" || ch == "}" {
          if nested == 0 { return }
          nested -= 1
        }
        if ch == ",", nested == 0 { return }
      }
      position += 1
    }
  }

  private mutating func parse(depth: Int) -> OpenUIExpr {
    guard depth <= OpenUILimits.maxExpressionDepth, let token = current else {
      skipToSeparator()
      return .unsupported
    }
    switch token {
    case .string(let value):
      position += 1
      return .string(value)
    case .number(let value):
      position += 1
      return .number(value)
    case .identifier(let name):
      position += 1
      if current == .punct("(") {
        guard let args = parseList(closing: ")", depth: depth) else { return .unsupported }
        return .call(name, args)
      }
      switch name {
      case "true": return .bool(true)
      case "false": return .bool(false)
      case "null": return .null
      default: return .reference(name)
      }
    case .action(let name):
      position += 1
      guard current == .punct("("), let args = parseList(closing: ")", depth: depth) else { return .unsupported }
      return .action(name, args)
    case .punct("["):
      guard let items = parseList(closing: "]", depth: depth) else { return .unsupported }
      return .array(items)
    case .punct("{"):
      position += 1
      skipBalanced(closing: "}")
      return .unsupported
    default:
      position += 1
      return .unsupported
    }
  }

  /// 여는 괄호에서 시작해 닫는 괄호까지. 닫히지 않으면 nil.
  private mutating func parseList(closing: Character, depth: Int) -> [OpenUIExpr]? {
    position += 1
    var items: [OpenUIExpr] = []
    if current == .punct(closing) { position += 1; return items }
    while current != nil {
      items.append(parseArgument(depth: depth + 1))
      if current == .punct(",") {
        position += 1
        if current == .punct(closing) { position += 1; return items }
        continue
      }
      if current == .punct(closing) { position += 1; return items }
      return nil
    }
    return nil
  }

  private mutating func skipBalanced(closing: Character) {
    var nested = 0
    while let token = current {
      position += 1
      if case .punct(let ch) = token {
        if ch == "(" || ch == "[" || ch == "{" { nested += 1 }
        if ch == ")" || ch == "]" || ch == "}" {
          if nested == 0 { return }
          nested -= 1
        }
      }
    }
  }
}

// MARK: - 참조 풀이와 정제

/// 참조를 푼 값. 요소 수 상한을 넘으면 블록 전체를 대체한다.
private indirect enum OpenUIValue {
  case string(String)
  case number(Double)
  case bool(Bool)
  case null
  case array([OpenUIValue])
  case node(String, [OpenUIValue])
  case action(String, [OpenUIValue])
  case bad
}

private struct OpenUIBudgetExceeded: Error {}

private struct OpenUITreeBuilder {
  let program: OpenUIProgram
  var elements = 0
  var visits = 0
  var omitted = 0
  var forms = 0
  var checklists = 0

  init(program: OpenUIProgram) { self.program = program }

  static let leafChildren: Set<String> = [
    "Stats", "Steps", "Bars", "Table", "Facts", "Callout", "Progress", "Timeline", "Compare", "Tags",
    "Sparklines", "EntityCard", "EntityList", "Snippet", "Breakdown", "Actions", "Button",
  ]
  static let cardChildren: Set<String> = leafChildren.union(["Choices", "Form", "Checklist", "Tabs", "Collapsible"])

  mutating func build() -> OpenUIBlockOutcome {
    guard let rootName = program.rootName, let rootExpr = program.statements[rootName] else {
      return .unavailable(.noRoot)
    }
    let root: OpenUIValue
    do {
      var visiting: Set<String> = [rootName]
      root = try resolve(rootExpr, depth: 0, refDepth: 0, visiting: &visiting)
    } catch {
      return .unavailable(.tooLarge)
    }
    guard case .node("Card", let args) = root else { return .unavailable(.noRoot) }
    omitted += program.malformedStatements
    guard let card = card(args) else { return .unavailable(.nothingToDraw) }
    return .card(card, omitted: omitted)
  }

  /// depth는 참조와 식 중첩을 합친 재귀 깊이, refDepth는 참조만의 깊이다.
  private mutating func resolve(_ expr: OpenUIExpr, depth: Int, refDepth: Int, visiting: inout Set<String>) throws -> OpenUIValue {
    visits += 1
    if visits > OpenUILimits.maxVisits || depth > OpenUILimits.maxResolveDepth { throw OpenUIBudgetExceeded() }
    switch expr {
    case .string(let value): return .string(value)
    case .number(let value): return .number(value)
    case .bool(let value): return .bool(value)
    case .null: return .null
    case .unsupported: return .bad
    case .array(let items):
      var out: [OpenUIValue] = []
      for item in items {
        let value = try resolve(item, depth: depth + 1, refDepth: refDepth, visiting: &visiting)
        // 정의되지 않았거나 순환하는 참조 항목만 빼고 형제는 남긴다. 식·변수는 요소째 뺀다(웹과 같음).
        if case .reference = item, case .bad = value { omitted += 1; continue }
        out.append(value)
      }
      return .array(out)
    case .call(let name, let args):
      elements += 1
      if elements > OpenUILimits.maxElements { throw OpenUIBudgetExceeded() }
      return .node(name, try args.map { try resolve($0, depth: depth + 1, refDepth: refDepth, visiting: &visiting) })
    case .action(let name, let args):
      return .action(name, try args.map { try resolve($0, depth: depth + 1, refDepth: refDepth, visiting: &visiting) })
    case .reference(let name):
      guard refDepth < OpenUILimits.maxReferenceDepth, !visiting.contains(name), let target = program.statements[name] else {
        return .bad
      }
      visiting.insert(name)
      defer { visiting.remove(name) }
      return try resolve(target, depth: depth + 1, refDepth: refDepth + 1, visiting: &visiting)
    }
  }

  // MARK: 인자 읽기

  private struct Args {
    let values: [OpenUIValue]
    let arity: Int
    var tooMany: Bool { values.count > arity }
    func raw(_ i: Int) -> OpenUIValue? {
      guard i < values.count else { return nil }
      if case .null = values[i] { return nil }
      return values[i]
    }
    func string(_ i: Int) -> String? { if case .string(let s)? = raw(i) { return s }; return nil }
    func text(_ i: Int) -> String? {
      switch raw(i) {
      case .string(let s)?: return s
      case .number(let n)?: return OpenUIText.number(n)
      default: return nil
      }
    }
    func number(_ i: Int) -> Double? { if case .number(let n)? = raw(i), n.isFinite { return n }; return nil }
    func bool(_ i: Int) -> Bool? { if case .bool(let b)? = raw(i) { return b }; return nil }
    func array(_ i: Int) -> [OpenUIValue]? { if case .array(let a)? = raw(i) { return a }; return nil }
    func isPresent(_ i: Int) -> Bool { raw(i) != nil }
    /// 선택 인자는 없거나 null이거나 올바른 값이어야 한다. 틀린 값이면 요소를 뺀다.
    func optional<T>(_ i: Int, _ read: (Int) -> T?) -> T?? {
      guard isPresent(i) else { return .some(nil) }
      guard let value = read(i) else { return nil }
      return .some(value)
    }
    var hasBad: Bool {
      func bad(_ value: OpenUIValue) -> Bool {
        switch value {
        case .bad: return true
        case .array(let items): return items.contains(where: bad)
        default: return false
        }
      }
      return values.contains(where: bad)
    }
  }

  private func tone(_ args: Args, _ i: Int, extended: Bool = false) -> OpenUITone?? {
    args.optional(i) { index -> OpenUITone? in
      guard let raw = args.string(index), let tone = OpenUITone(rawValue: raw) else { return nil }
      return (!extended && tone == .wait) ? nil : tone
    }
  }

  /// 같은 종류 자식 목록 — 틀린 자식만 빼고, 넘친 뒤쪽은 잘라 생략으로 센다. 하한을 못 채우면 nil.
  private mutating func children<T>(_ raw: [OpenUIValue]?, name: String, arity: Int, min: Int, max: Int, _ make: (inout OpenUITreeBuilder, Args) -> T?) -> [T]? {
    guard let raw else { return nil }
    var out: [T] = []
    for item in raw {
      guard case .node(let typeName, let values) = item, typeName == name else { omitted += 1; continue }
      let args = Args(values: values, arity: arity)
      if args.tooMany || args.hasBad { omitted += 1; continue }
      if let built = make(&self, args) { out.append(built) } else { omitted += 1 }
    }
    if out.count > max { omitted += out.count - max; out = Array(out.prefix(max)) }
    return out.count >= Swift.max(min, 1) ? out : nil
  }

  // MARK: 요소

  private mutating func card(_ values: [OpenUIValue]) -> OpenUICard? {
    let args = Args(values: values, arity: 3)
    guard !args.tooMany, let title = args.string(0), let raw = args.array(1) else { return nil }
    guard let subtitle = args.optional(2, { OpenUIText.line(args.string($0), max: 80) }) else { return nil }
    var children = elementList(raw, allowed: Self.cardChildren)
    if children.count > 10 { omitted += children.count - 10; children = Array(children.prefix(10)) }
    // 은퇴한 Choices는 자리만 차지하고 그리지 않는다(웹과 같음).
    let drawn = children.compactMap { $0 }
    guard !children.isEmpty else { return nil }
    return OpenUICard(title: title, subtitle: subtitle, children: drawn)
  }

  /// Choices는 nil 원소로 남겨 자리 수에만 넣는다.
  private mutating func elementList(_ raw: [OpenUIValue], allowed: Set<String>) -> [OpenUIElement?] {
    var out: [OpenUIElement?] = []
    for item in raw {
      guard case .node(let name, let values) = item, allowed.contains(name) else { omitted += 1; continue }
      if name == "Choices" { out.append(nil); continue }
      if let element = element(name, values) { out.append(element) } else { omitted += 1 }
    }
    return out
  }

  private mutating func element(_ name: String, _ values: [OpenUIValue]) -> OpenUIElement? {
    let arity: [String: Int] = [
      "Stats": 1, "Steps": 1, "Bars": 3, "Table": 2, "Facts": 1, "Callout": 3, "Progress": 4, "Timeline": 1,
      "Compare": 3, "Tags": 1, "Sparklines": 1, "EntityCard": 5, "EntityList": 1, "Snippet": 3, "Breakdown": 3,
      "Actions": 1, "Button": 3, "Form": 3, "Checklist": 3, "Tabs": 1, "Collapsible": 3,
    ]
    guard let count = arity[name] else { return nil }
    let args = Args(values: values, arity: count)
    // 액션 인자는 Button 안에서 따로 판정한다.
    if args.tooMany || (name != "Button" && args.hasBad) { return nil }
    switch name {
    case "Stats":
      return children(args.array(0), name: "Stat", arity: 4, min: 1, max: 4) { builder, a in
        guard let label = a.string(0), let value = a.text(1), let note = a.optional(2, a.text), let tone = builder.tone(a, 3) else { return nil }
        return OpenUIStat(label: label, value: value, note: note, tone: tone)
      }.map(OpenUIElement.stats)
    case "Steps":
      return children(args.array(0), name: "Step", arity: 3, min: 1, max: 50) { _, a in
        guard let label = a.string(0), let state = a.string(1).flatMap(OpenUIStepState.init(rawValue:)), let note = a.optional(2, a.text) else { return nil }
        return OpenUIStep(label: label, state: state, note: note)
      }.map(OpenUIElement.steps)
    case "Bars":
      guard let labelValues = args.array(0), let numberValues = args.array(1), let unit = args.optional(2, args.string) else { return nil }
      var labels: [String] = []
      for value in labelValues { guard case .string(let s) = value else { return nil }; labels.append(s) }
      var numbers: [Double] = []
      for value in numberValues { guard case .number(let n) = value, n.isFinite else { return nil }; numbers.append(n) }
      let pairs = min(labels.count, numbers.count)
      guard pairs > 0, pairs <= 12 else { return nil }
      return .bars(labels: Array(labels.prefix(pairs)), values: Array(numbers.prefix(pairs)), unit: unit)
    case "Table":
      guard let columnValues = args.array(0), let rowValues = args.array(1), columnValues.count <= 8, rowValues.count <= 50 else { return nil }
      var columns: [String] = []
      for value in columnValues { guard case .string(let s) = value else { return nil }; columns.append(s) }
      var rows: [[String]] = []
      for row in rowValues {
        guard case .array(let cells) = row, cells.count <= 8 else { return nil }
        var texts: [String] = []
        for cell in cells {
          switch cell {
          case .string(let s): texts.append(s)
          case .number(let n): texts.append(OpenUIText.number(n))
          default: return nil
          }
        }
        rows.append(texts)
      }
      let width = max(columns.count, rows.map(\.count).max() ?? 0)
      guard width > 0 else { return nil }
      func padded(_ cells: [String]) -> [String] {
        cells + Array(repeating: "", count: width - cells.count)
      }
      return .table(columns: padded(columns), rows: rows.map(padded))
    case "Facts":
      return children(args.array(0), name: "Fact", arity: 4, min: 1, max: 8) { builder, a in
        guard let label = a.string(0), let value = a.text(1), let tone = builder.tone(a, 2), let copyable = a.optional(3, a.bool) else { return nil }
        return OpenUIFact(label: label, value: value, tone: tone, copyable: copyable ?? false)
      }.map(OpenUIElement.facts)
    case "Callout":
      guard let text = args.string(0), let rawTone = args.optional(1, args.string), let title = args.optional(2, { OpenUIText.line(args.string($0), max: 60) }) else { return nil }
      // 잘못된 표현 문자열만 무색으로 되돌린다. 제목·본문 검증은 그대로 둔다.
      let tone = rawTone.flatMap(OpenUITone.init(rawValue:))
      return .callout(text: text, tone: tone == .wait ? nil : tone, title: title)
    case "Progress":
      guard let label = args.string(0), let done = args.number(1), let total = args.number(2), done >= 0, total > 0, done <= total,
            let note = args.optional(3, args.text) else { return nil }
      return .progress(label: label, done: done, total: total, note: note)
    case "Timeline":
      return children(args.array(0), name: "Moment", arity: 4, min: 1, max: 12) { _, a in
        guard let time = OpenUIText.short(a.string(0), max: 20), let label = a.string(1),
              let state = a.optional(2, { a.string($0).flatMap(OpenUIStepState.init(rawValue:)) }), let note = a.optional(3, a.text) else { return nil }
        return OpenUIMoment(time: time, label: label, state: state, note: note)
      }.map(OpenUIElement.timeline)
    case "Compare":
      guard let before = OpenUIText.short(args.string(0), max: 40), let after = OpenUIText.short(args.string(1), max: 40) else { return nil }
      return children(args.array(2), name: "Delta", arity: 4, min: 1, max: 8) { builder, a in
        guard let label = a.string(0), let b = a.text(1), let c = a.text(2), let tone = builder.tone(a, 3) else { return nil }
        return OpenUIDelta(label: label, before: b, after: c, tone: tone)
      }.map { OpenUIElement.compare(before: before, after: after, items: $0) }
    case "Tags":
      return children(args.array(0), name: "Tag", arity: 2, min: 1, max: 12) { builder, a in
        guard let label = OpenUIText.short(a.string(0), max: 32), let tone = builder.tone(a, 1) else { return nil }
        return OpenUITag(label: label, tone: tone)
      }.map(OpenUIElement.tags)
    case "Sparklines":
      return children(args.array(0), name: "Sparkline", arity: 4, min: 1, max: 4) { builder, a in
        guard let label = a.string(0), let raw = a.array(1), (2...32).contains(raw.count), let unit = a.optional(2, a.string), let tone = builder.tone(a, 3) else { return nil }
        var values: [Double] = []
        for value in raw { guard case .number(let n) = value, n.isFinite, abs(n) <= 1e15 else { return nil }; values.append(n) }
        return OpenUISparkline(label: label, values: values, unit: unit, tone: tone)
      }.map(OpenUIElement.sparklines)
    case "EntityCard":
      return entity(args).map { .entities([$0]) }
    case "EntityList":
      return children(args.array(0), name: "EntityCard", arity: 5, min: 1, max: 6) { builder, a in builder.entity(a) }.map(OpenUIElement.entities)
    case "Snippet":
      guard let label = OpenUIText.line(args.string(0), max: 60), let code = OpenUIText.multiline(args.string(1), maxChars: 1200, maxLines: 16),
            let kind = args.optional(2, { args.string($0).flatMap(OpenUISnippetKind.init(rawValue:)) }) else { return nil }
      return .snippet(label: label, code: code, kind: kind)
    case "Breakdown":
      guard let label = OpenUIText.line(args.string(0), max: 80), let note = args.optional(2, args.text) else { return nil }
      guard let parts = children(args.array(1), name: "Segment", arity: 3, min: 2, max: 6, { builder, a -> OpenUISegmentPart? in
        guard let label = OpenUIText.short(a.string(0), max: 32), let value = a.number(1), value >= 0, let tone = builder.tone(a, 2, extended: true) else { return nil }
        return OpenUISegmentPart(label: label, value: value, tone: tone)
      }), parts.reduce(0, { $0 + $1.value }) > 0 else { return nil }
      return .breakdown(label: label, segments: parts, note: note)
    case "Actions":
      return children(args.array(0), name: "Button", arity: 3, min: 1, max: 4) { builder, a in builder.button(a) }.map(OpenUIElement.actions)
    case "Button":
      guard let button = button(args) else { return nil }
      // 카드 직속의 내부 대상 열기 단추는 웹처럼 엔티티 카드로 승격한다(Actions 안의 단추는 그대로).
      if case .open(let raw, let target) = button.effect, target.isInternal {
        return .entities([OpenUIEntity(raw: raw, target: target, title: button.label, subtitle: nil, badge: nil, tone: nil)])
      }
      return .actions([button])
    case "Form":
      forms += 1
      guard forms == 1 else { return nil }
      return form(args).map(OpenUIElement.form)
    case "Checklist":
      checklists += 1
      guard checklists == 1 else { return nil }
      return checklist(args).map(OpenUIElement.checklist)
    case "Tabs":
      return children(args.array(0), name: "Tab", arity: 2, min: 2, max: 4) { builder, a in
        guard let label = OpenUIText.short(a.string(0), max: 24), let raw = a.array(1) else { return nil }
        let kids = builder.leafChildren(raw)
        return kids.isEmpty ? nil : OpenUITab(label: label, children: kids)
      }.map(OpenUIElement.tabs)
    case "Collapsible":
      guard let label = OpenUIText.line(args.string(0), max: 60), let raw = args.array(1), let open = args.optional(2, args.bool) else { return nil }
      let kids = leafChildren(raw)
      return kids.isEmpty ? nil : .collapsible(label: label, children: kids, open: open ?? false)
    default:
      return nil
    }
  }

  private mutating func leafChildren(_ raw: [OpenUIValue]) -> [OpenUIElement] {
    var kids = elementList(raw, allowed: Self.leafChildren).compactMap { $0 }
    if kids.count > 4 { omitted += kids.count - 4; kids = Array(kids.prefix(4)) }
    return kids
  }

  private func entity(_ a: Args) -> OpenUIEntity? {
    guard let target = a.string(0), !target.isEmpty, target.utf16.count <= 8192,
          let title = a.optional(1, { OpenUIText.line(a.string($0), max: 80) }),
          let subtitle = a.optional(2, { OpenUIText.line(a.string($0), max: 120) }),
          let badge = a.optional(3, { OpenUIText.short(a.string($0), max: 24) }),
          let tone = tone(a, 4, extended: true) else { return nil }
    return OpenUIEntity(raw: target, target: OpenUIText.target(target), title: title, subtitle: subtitle, badge: badge, tone: tone)
  }

  private func button(_ a: Args) -> OpenUIButton? {
    guard !a.tooMany, let label = OpenUIText.line(a.string(0), max: 40) else { return nil }
    guard let variant = a.optional(2, { a.string($0).flatMap { ["primary", "draft"].contains($0) ? $0 : nil } }) else { return nil }
    let draft = variant == "draft"
    let effect: OpenUIButtonEffect
    switch a.raw(1) {
    case nil:
      guard let message = OpenUIText.sendable(label, max: 200) else { return nil }
      effect = draft ? .draft(message) : .send(message)
    case .action(let name, let actionArgs)?:
      guard actionArgs.count == 1, case .string(let raw) = actionArgs[0] else { return nil }
      switch name {
      case "ToAssistant":
        guard let message = OpenUIText.sendable(raw, max: 200) else { return nil }
        effect = draft ? .draft(message) : .send(message)
      case "OpenUrl":
        guard !draft else { return nil }
        effect = .open(raw: raw, target: OpenUIText.target(raw))
      default:
        return nil
      }
    default:
      return nil
    }
    return OpenUIButton(label: label, effect: effect, primary: variant == "primary")
  }

  private func form(_ a: Args) -> OpenUIForm? {
    guard let raw = a.array(0), (1...4).contains(raw.count), let template = OpenUIText.line(a.string(1), max: 160),
          let submit = OpenUIText.line(a.string(2), max: 24), !template.hasPrefix("/"), !template.hasPrefix("@") else { return nil }
    var fields: [OpenUIField] = []
    for item in raw {
      guard case .node(let name, let values) = item else { return nil }
      let f = Args(values: values, arity: 3)
      guard !f.tooMany, !f.hasBad, let fieldName = f.string(0), OpenUIText.isFieldName(fieldName), let label = OpenUIText.line(f.string(1), max: 40) else { return nil }
      if name == "Input" {
        guard let placeholder = f.optional(2, { OpenUIText.line(f.string($0), max: 60) }) else { return nil }
        fields.append(.input(name: fieldName, label: label, placeholder: placeholder))
      } else if name == "Select" {
        guard let options = f.array(2), (2...6).contains(options.count) else { return nil }
        var texts: [String] = []
        for option in options {
          guard case .string(let s) = option, OpenUIText.line(s, max: 40) != nil else { return nil }
          texts.append(s)
        }
        guard Set(texts).count == texts.count else { return nil }
        fields.append(.select(name: fieldName, label: label, options: texts))
      } else {
        return nil
      }
    }
    let names = fields.map { field -> String in
      switch field { case .input(let n, _, _), .select(let n, _, _): return n }
    }
    guard Set(names).count == names.count else { return nil }
    let placeholders = OpenUIText.placeholders(in: template)
    guard let used = placeholders, Set(used) == Set(names) else { return nil }
    return OpenUIForm(fields: fields, template: template, submit: submit)
  }

  private func checklist(_ a: Args) -> OpenUIChecklist? {
    guard let raw = a.array(0), (2...8).contains(raw.count), let template = OpenUIText.line(a.string(1), max: 160),
          let submit = OpenUIText.line(a.string(2), max: 24), !template.hasPrefix("/"), !template.hasPrefix("@") else { return nil }
    guard let used = OpenUIText.placeholders(in: template), used == ["selected"] else { return nil }
    var items: [OpenUICheckItem] = []
    for item in raw {
      guard case .node("CheckItem", let values) = item else { return nil }
      let c = Args(values: values, arity: 4)
      guard !c.tooMany, !c.hasBad, let label = OpenUIText.line(c.string(0), max: 60),
            let value = c.optional(1, { OpenUIText.line(c.string($0), max: 80) }),
            let checked = c.optional(2, c.bool), let note = c.optional(3, c.text) else { return nil }
      items.append(OpenUICheckItem(label: label, value: value, checked: checked ?? false, note: note))
    }
    return OpenUIChecklist(items: items, template: template, submit: submit)
  }
}

// MARK: - 글자 판정

enum OpenUIText {
  /// JavaScript String(number)에 가깝게 적는다.
  static func number(_ value: Double) -> String {
    if value.isFinite, value == value.rounded(), abs(value) < 1e15 { return String(Int64(value)) }
    return String(value)
  }

  static func hasControl(_ value: String, allowNewline: Bool = false) -> Bool {
    value.unicodeScalars.contains { scalar in
      if allowNewline, scalar == "\n" || scalar == "\t" || scalar == "\r" { return false }
      if scalar.value < 0x20 || scalar.value == 0x7f { return true }
      let category = scalar.properties.generalCategory
      return category == .lineSeparator || category == .paragraphSeparator
    }
  }

  /// 한 줄 글: 비지 않고 max 이하, 제어 문자·줄 구분 없음.
  static func line(_ value: String?, max: Int) -> String? {
    guard let value else { return nil }
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, trimmed.utf16.count <= max, !hasControl(value) else { return nil }
    return value
  }

  static func short(_ value: String?, max: Int) -> String? {
    guard let value else { return nil }
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    return !trimmed.isEmpty && trimmed.utf16.count <= max ? value : nil
  }

  static func multiline(_ value: String?, maxChars: Int, maxLines: Int) -> String? {
    guard let value, !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, value.utf16.count <= maxChars,
          !hasControl(value, allowNewline: true) else { return nil }
    return value.split(separator: "\n", omittingEmptySubsequences: false).count <= maxLines ? value : nil
  }

  /// 웹 sendableReply와 같은 판정 — 명령(/)·멘션(@)으로 시작하거나 멘션으로 끝나면 버린다.
  static func sendable(_ value: String, max: Int) -> String? {
    let message = value.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !message.isEmpty, message.utf16.count <= max, !hasControl(message) else { return nil }
    if message.hasPrefix("/") || message.hasPrefix("@") { return nil }
    if let last = message.split(whereSeparator: { $0.isWhitespace }).last, last.hasPrefix("@") { return nil }
    return message
  }

  static func isFieldName(_ value: String) -> Bool {
    value.range(of: "^[a-z][a-z0-9_]{0,15}$", options: .regularExpression) != nil
  }

  /// `{name}` 자리를 차례로 돌려준다. 짝이 맞지 않는 중괄호가 남으면 nil.
  static func placeholders(in template: String) -> [String]? {
    guard let regex = try? NSRegularExpression(pattern: "\\{([a-z][a-z0-9_]{0,15})\\}") else { return nil }
    let range = NSRange(template.startIndex..., in: template)
    var names: [String] = []
    for match in regex.matches(in: template, range: range) {
      if let r = Range(match.range(at: 1), in: template) { names.append(String(template[r])) }
    }
    let rest = regex.stringByReplacingMatches(in: template, range: range, withTemplate: "")
    return rest.contains("{") || rest.contains("}") ? nil : names
  }

  static func target(_ raw: String) -> OpenUITargetKind {
    let uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
    if raw.range(of: "^commodore:\(uuid)$", options: .regularExpression) != nil { return .commodore }
    if raw.range(of: "^taskforce:\(uuid)$", options: .regularExpression) != nil { return .taskforce }
    if raw.range(of: "^objective:\(uuid)$", options: .regularExpression) != nil { return .objective }
    if raw.range(of: "^mission:[1-9][0-9]{0,2}$", options: .regularExpression) != nil, let n = Int(raw.dropFirst(8)) { return .mission(n) }
    if let host = canonicalHTTPSHost(raw) { return .link(host: host) }
    return .unknown
  }

  /// 웹 parseOpenUIOpenTarget의 https 판정 — WHATWG URL이 다시 쓰지 않는 정식 원문만 받는다(`href === raw`).
  /// ASCII 출력 문자만, 자격 증명·포트 없이, 소문자 도메인(점 포함, IP 아님), 비지 않은 경로("/"부터), 점 경로 조각 없음.
  static func canonicalHTTPSHost(_ raw: String) -> String? {
    guard raw.utf16.count <= 8192, raw.hasPrefix("https://") else { return nil }
    guard raw.unicodeScalars.allSatisfy({ $0.value > 0x20 && $0.value < 0x7f }) else { return nil }
    if raw.contains(where: { "\\\"<>`{}".contains($0) }) { return nil }
    let rest = raw.dropFirst("https://".count)
    let authorityEnd = rest.firstIndex(where: { $0 == "/" || $0 == "?" || $0 == "#" }) ?? rest.endIndex
    let host = String(rest[..<authorityEnd])
    let tail = rest[authorityEnd...]
    guard tail.first == "/" else { return nil }
    guard host.range(of: "^[a-z0-9-]+(\\.[a-z0-9-]+)+$", options: .regularExpression) != nil,
          host.range(of: "^[0-9.]+$", options: .regularExpression) == nil else { return nil }
    let pathEnd = tail.firstIndex(where: { $0 == "?" || $0 == "#" }) ?? tail.endIndex
    for segment in tail[..<pathEnd].split(separator: "/", omittingEmptySubsequences: false) {
      let lowered = segment.lowercased()
      if [".", "..", "%2e", "%2e%2e", ".%2e", "%2e."].contains(lowered) { return nil }
    }
    if let queryStart = tail.firstIndex(of: "?") {
      let queryEnd = tail[queryStart...].firstIndex(of: "#") ?? tail.endIndex
      if tail[queryStart..<queryEnd].contains("'") { return nil }
    }
    guard URL(string: raw) != nil else { return nil }
    return host
  }

  /// 웹 cleanFieldValue — 제어 문자·줄 구분을 공백으로, 공백을 하나로 모아 다듬고 max(UTF-16)로 자른다.
  static func cleanFieldValue(_ value: String, max: Int) -> String {
    var spaced = ""
    for scalar in value.unicodeScalars {
      let category = scalar.properties.generalCategory
      if scalar.value < 0x20 || scalar.value == 0x7f || category == .lineSeparator || category == .paragraphSeparator {
        spaced.unicodeScalars.append(" ")
      } else {
        spaced.unicodeScalars.append(scalar)
      }
    }
    let collapsed = spaced.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    var out = ""
    var units = 0
    for ch in collapsed {
      let size = String(ch).utf16.count
      if units + size > max { break }
      out.append(ch)
      units += size
    }
    return out
  }

  /// 웹 composeDraft — `{name}`을 한 번만 치환하고 완성 문장을 초안 판정(480자)한다.
  static func composeDraft(template: String, values: [String: String]) -> String? {
    guard let regex = try? NSRegularExpression(pattern: "\\{([a-z][a-z0-9_]{0,15})\\}") else { return nil }
    let ns = template as NSString
    var out = ""
    var cursor = 0
    for match in regex.matches(in: template, range: NSRange(location: 0, length: ns.length)) {
      out += ns.substring(with: NSRange(location: cursor, length: match.range.location - cursor))
      let name = ns.substring(with: match.range(at: 1))
      out += cleanFieldValue(values[name] ?? "", max: 80)
      cursor = match.range.location + match.range.length
    }
    out += ns.substring(from: cursor)
    return sendable(out, max: 480)
  }

  /// 웹 composeChecklistDraft — 고른 값을 ", "로 이어 `{selected}`에 한 번 치환한다.
  static func composeChecklistDraft(template: String, selected: [String]) -> String? {
    let joined = selected.map { cleanFieldValue($0, max: 80) }.filter { !$0.isEmpty }.joined(separator: ", ")
    guard !joined.isEmpty else { return nil }
    return sendable(template.replacingOccurrences(of: "{selected}", with: joined), max: 480)
  }
}

// MARK: - 표시 문구

/// OpenUI 블록의 한국어·영어 문구. 대상은 종류·제목만 보여 주고 원문 ID는 접힌 원문에만 남는다.
struct OpenUILabels: Equatable, Sendable {
  let korean: Bool

  init(korean: Bool) { self.korean = korean }

  var pending: String { korean ? "UI를 그리는 중…" : "Drawing…" }
  var unavailableTitle: String { korean ? "이 UI 블록은 앱에서 표시할 수 없어요" : "This UI block can’t be shown in the app" }
  func unavailableDetail(_ reason: OpenUIUnavailableReason) -> String {
    switch reason {
    case .empty: return korean ? "블록이 비어 있어요." : "The block is empty."
    case .tooLarge: return korean ? "블록이 너무 크거나 복잡해요." : "The block is too large or complex."
    case .incomplete: return korean ? "블록이 끝까지 오지 않았어요." : "The block was cut off."
    case .noRoot: return korean ? "카드 형식이 아니에요." : "It isn’t a card."
    case .nothingToDraw: return korean ? "표시할 수 있는 항목이 없어요." : "Nothing in it can be shown."
    }
  }
  var omittedNote: String { korean ? "일부 항목은 앱에서 표시할 수 없어 생략했어요." : "Some items can’t be shown in the app and were left out." }
  var tableTruncated: String { korean ? "표가 커서 앞부분만 보여요." : "Large table — showing the first part." }
  func tableShowMore(_ remaining: Int) -> String { korean ? "더 보기 (+\(remaining)행)" : "Show more (+\(remaining) rows)" }
  var tableShowAll: String { korean ? "전체 보기" : "Show all" }
  var showSource: String { korean ? "원문 보기" : "Show source" }
  var mermaidSource: String { korean ? "원문" : "Source" }
  var mermaidHideSource: String { korean ? "원문 숨기기" : "Hide source" }
  var mermaidExpand: String { korean ? "확대" : "Expand" }
  var mermaidFit: String { korean ? "맞춤" : "Fit" }
  var mermaidUnavailableTitle: String { korean ? "다이어그램을 표시할 수 없습니다" : "Couldn’t display diagram" }
  func mermaidErrorDetail(_ error: MermaidError) -> String {
    switch error {
    case .empty: return korean ? "다이어그램 내용이 비어 있어요." : "The diagram is empty."
    case .unsupported(let kind): return korean ? "아직 지원하지 않는 형식이에요 (\(kind))." : "Unsupported diagram type (\(kind))."
    case .syntaxError: return korean ? "구문을 해석할 수 없어요." : "Couldn’t parse the diagram syntax."
    case .tooLarge: return korean ? "다이어그램이 너무 커서 표시할 수 없어요." : "The diagram is too large to display."
    }
  }
  var imageLoading: String { korean ? "이미지 불러오는 중…" : "Loading image…" }
  var imageLoadFailed: String { korean ? "이미지를 불러올 수 없어요" : "Couldn’t load image" }
  var imageFallbackLabel: String { korean ? "이미지" : "Image" }
  var openInBrowser: String { korean ? "브라우저에서 열기" : "Open in browser" }
  var retry: String { korean ? "다시 시도" : "Retry" }
  var close: String { korean ? "닫기" : "Close" }
  func objectiveFallbackTitle(shortId: String) -> String { korean ? "목표 상세 · \(shortId)" : "Objective · \(shortId)" }
  var open: String { korean ? "열기" : "Open" }
  var unavailable: String { korean ? "열 수 없음" : "Unavailable" }
  var fillDraft: String { korean ? "입력창에서 고치기" : "Edit in input" }
  var draftFilled: String { korean ? "채웠어요" : "Filled" }
  var sent: String { korean ? "보냈어요" : "Sent" }
  var previewLabel: String { korean ? "보낼 메시지" : "Message to send" }
  func selectedCount(_ count: Int) -> String { korean ? "\(count)개 선택" : "\(count) selected" }
  var selectOneHint: String { korean ? "하나 이상 골라 주세요" : "Select at least one item" }
  var copy: String { korean ? "복사" : "Copy" }
  var copied: String { korean ? "복사됨" : "Copied" }
  var codeLabel: String { "code" }
  var sendsPrefix: String { korean ? "보낼 말" : "Sends" }
  var draftPrefix: String { korean ? "입력창 초안" : "Draft" }
  var opensPrefix: String { korean ? "열기" : "Opens" }
  var submitPrefix: String { korean ? "제출" : "Submit" }
  var templatePrefix: String { korean ? "보낼 문장" : "Message" }
  var options: String { korean ? "선택지" : "Options" }

  func state(_ state: OpenUIStepState) -> String {
    switch state {
    case .todo: return korean ? "대기" : "Queued"
    case .running: return korean ? "진행 중" : "Running"
    case .waiting: return korean ? "확인 대기" : "Waiting"
    case .done: return korean ? "완료" : "Done"
    case .blocked: return korean ? "막힘" : "Blocked"
    }
  }

  func targetLabel(_ target: OpenUITargetKind) -> String {
    switch target {
    case .commodore: return korean ? "사령관" : "Commodore"
    case .taskforce: return korean ? "태스크포스" : "TaskForce"
    case .objective: return korean ? "목표" : "Objective"
    case .mission(let n): return korean ? "임무 \(n)" : "Mission \(n)"
    case .link(let host): return host
    case .unknown: return korean ? "열 수 없는 대상" : "Unavailable target"
    }
  }

  func effect(_ effect: OpenUIButtonEffect) -> String {
    switch effect {
    case .send(let message): return "\(sendsPrefix): \(message)"
    case .draft(let message): return "\(draftPrefix): \(message)"
    case .open(_, let target): return "\(opensPrefix): \(targetLabel(target))"
    }
  }
}

// MARK: - 상호작용 포트와 블록 상태

/// 화면 담당이 연결하는 포트. 내부 대상(`commodore:`·`objective:`·`mission:` 원문)만 canOpen/open으로 받는다.
/// 정식 HTTPS 링크는 렌더러가 직접 판정해 외부로 연다.
/// 사령관 카드가 보여 줄 이름·소속·몽글(호출부가 자기 명부에서 찾는다).
struct OpenUICommodorePreview {
  let title: String
  let subtitle: String
  let avatar: MongleAvatarInput
  let taskforceMemberIds: [String]?
  let avatarBook: [String: MongleLook]?

  init(
    title: String,
    subtitle: String,
    avatar: MongleAvatarInput,
    taskforceMemberIds: [String]? = nil,
    avatarBook: [String: MongleLook]? = nil
  ) {
    self.title = title
    self.subtitle = subtitle
    self.avatar = avatar
    self.taskforceMemberIds = taskforceMemberIds
    self.avatarBook = avatarBook
  }
}

struct OpenUIPorts {
  var send: ((String) -> Void)?
  var draft: ((String) -> Void)?
  var canOpen: (String) -> Bool
  var open: (String) -> Void
  /// 선택적 목표 미리보기 해석기(목표 UUID -> 제목·부제·배지).
  var resolveObjective: ((String) -> ObjectiveLinkPreview?)?
  var resolveCommodore: ((String) -> OpenUICommodorePreview?)?
  var resolveTaskforce: ((String) -> OpenUICommodorePreview?)?
  /// 페어링된 콘솔 출처 이미지 로더(외부 제3자 호스트에는 사용하지 않는다).
  var imageLoader: MarkdownImageLoader?
  var openFile: ((MarkdownFileRef) -> Void)?

  init(
    send: ((String) -> Void)? = nil,
    draft: ((String) -> Void)? = nil,
    canOpen: @escaping (String) -> Bool = { _ in false },
    open: @escaping (String) -> Void = { _ in },
    resolveObjective: ((String) -> ObjectiveLinkPreview?)? = nil,
    resolveCommodore: ((String) -> OpenUICommodorePreview?)? = nil,
    resolveTaskforce: ((String) -> OpenUICommodorePreview?)? = nil,
    imageLoader: MarkdownImageLoader? = nil,
    openFile: ((MarkdownFileRef) -> Void)? = nil
  ) {
    self.send = send
    self.draft = draft
    self.canOpen = canOpen
    self.open = open
    self.resolveObjective = resolveObjective
    self.resolveCommodore = resolveCommodore
    self.resolveTaskforce = resolveTaskforce
    self.imageLoader = imageLoader
    self.openFile = openFile
  }
}

/// 사람이 누른 동작. max는 웹과 같다: 단추 200자, 폼·체크리스트 480자.
enum OpenUIAction: Equatable, Sendable {
  case send(String, max: Int)
  case draft(String, max: Int)
  case open(String)
}

/// 블록 하나의 상호작용 상태 — 웹 OpenUIView의 sent·drafted·locked와 같다.
/// 확정된 블록에서만 동작하고, 전송은 블록당 한 번이며, 초안은 입력창만 채우고 잠시 뒤 표시를 되돌린다.
@MainActor
final class OpenUIBlockController: ObservableObject {
  @Published private(set) var sentKey: String?
  @Published private(set) var draftedKey: String?
  private var locked = false
  private var draftGeneration = 0
  static let draftFlashSeconds: Double = 1.8

  init() {}

  /// 대상을 이 블록에서 열 수 있는가. 정식 HTTPS는 렌더러가, 내부 대상은 포트가 판정한다.
  static func canOpen(_ raw: String, ports: OpenUIPorts) -> Bool {
    let target = OpenUIText.target(raw)
    if case .link = target { return true }
    return target.isInternal && ports.canOpen(raw)
  }

  /// 단추를 눌러도 아무 일도 일어나지 않을 때 true(웹의 disabled와 aria-disabled를 합친 것).
  func isDisabled(_ action: OpenUIAction, isFinal: Bool, ports: OpenUIPorts) -> Bool {
    guard isFinal else { return true }
    switch action {
    case .send(let message, let max): return ports.send == nil || sentKey != nil || OpenUIText.sendable(message, max: max) == nil
    case .draft(let message, let max): return ports.draft == nil || OpenUIText.sendable(message, max: max) == nil
    case .open(let raw): return !Self.canOpen(raw, ports: ports)
    }
  }

  /// 사람의 탭 하나로만 부른다. 실제로 무언가를 했으면 true.
  @discardableResult
  func activate(_ action: OpenUIAction, key: String, isFinal: Bool, ports: OpenUIPorts, openExternal: (URL) -> Void) -> Bool {
    guard isFinal else { return false }
    switch action {
    case .draft(let raw, let max):
      guard let draft = ports.draft, let message = OpenUIText.sendable(raw, max: max) else { return false }
      draft(message)
      draftedKey = key
      draftGeneration += 1
      let generation = draftGeneration
      DispatchQueue.main.asyncAfter(deadline: .now() + Self.draftFlashSeconds) { [weak self] in
        guard let self, self.draftGeneration == generation else { return }
        self.draftedKey = nil
      }
      return true
    case .send(let raw, let max):
      guard !locked, let send = ports.send, let message = OpenUIText.sendable(raw, max: max) else { return false }
      locked = true
      sentKey = key
      send(message)
      return true
    case .open(let raw):
      switch OpenUIText.target(raw) {
      case .link:
        guard let url = URL(string: raw) else { return false }
        openExternal(url)
        return true
      case let target where target.isInternal:
        guard ports.canOpen(raw) else { return false }
        ports.open(raw)
        return true
      default:
        return false
      }
    }
  }
}


// MARK: - GFM 표

/// 펜스 밖의 GFM 표. 웹은 Marked(gfm)로 그리며 칸 안 인라인 서식을 유지한다.
struct MarkdownTable: Equatable, Sendable {
  enum Alignment: Equatable, Sendable { case leading, center, trailing }

  /// 그릴 머리칸(최대 maxRenderedColumns개).
  let header: [String]
  let alignments: [Alignment]
  /// 그릴 행(최대 maxRenderedRows개). 행마다 그릴 머리칸 수로 맞춘다(모자라면 빈 칸, 넘치면 버림 — GFM 규칙).
  let rows: [[String]]
  /// 원문의 전체 열·행 수. 큰 표도 그리는 부분만 할당한다.
  let totalColumns: Int
  let totalRows: Int
  /// 표 원문(접힌 원문 보기와 복사용).
  let source: String

  init(header: [String], alignments: [Alignment], rows: [[String]], source: String, totalColumns: Int? = nil, totalRows: Int? = nil) {
    self.header = header
    self.alignments = alignments
    self.rows = rows
    self.source = source
    self.totalColumns = totalColumns ?? header.count
    self.totalRows = totalRows ?? rows.count
  }

  var isTruncated: Bool { totalRows > rows.count || totalColumns > header.count }

  /// 이보다 큰 표는 앞부분만 할당하고 전체 원문을 접어 둔다.
  /// 화면에서는 initialPageRows(60행)씩 페이지네이션으로 펼쳐 모든 행을 누락 없이 읽을 수 있다.
  static let maxRenderedRows = 2000
  static let maxRenderedColumns = 64
  static let initialPageRows = 60
  static let pageStepRows = 60
}

enum MarkdownTableScanner {
  /// 일반 글 조각에서 표를 찾아 앞뒤 글과 나눈다. 표가 없으면 글 그대로 한 조각이다.
  static func split(_ prose: String) -> [OpenUIMessageSegment] {
    let lines = prose.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
    var out: [OpenUIMessageSegment] = []
    var buffer: [String] = []
    func flush() {
      guard !buffer.isEmpty else { return }
      let text = buffer.joined(separator: "\n").trimmingCharacters(in: CharacterSet(charactersIn: "\n"))
      buffer.removeAll()
      if !text.trimmingCharacters(in: .whitespaces).isEmpty { out.append(.prose(text)) }
    }
    var index = 0
    while index < lines.count {
      if let (table, end) = table(in: lines, at: index) {
        flush()
        out.append(.table(table))
        index = end
        continue
      }
      buffer.append(lines[index])
      index += 1
    }
    flush()
    return out.isEmpty ? [.prose(prose)] : out
  }

  /// lines[index]에서 표가 시작하면 표와 다음 줄 번호를 돌려준다. 그릴 행·열만 할당한다.
  static func table(in lines: [String], at index: Int) -> (MarkdownTable, Int)? {
    guard index + 1 < lines.count, let headerCount = headerCellCount(lines[index]),
          let alignments = delimiter(lines[index + 1]), headerCount == alignments.count else { return nil }
    let columns = min(headerCount, MarkdownTable.maxRenderedColumns)
    let header = cells(lines[index], limit: columns) ?? []
    var rows: [[String]] = []
    var end = index + 2
    while end < lines.count, !endsTable(lines[end]) {
      if rows.count < MarkdownTable.maxRenderedRows {
        var cells = cells(lines[end], limit: columns) ?? [unescape(lines[end].trimmingCharacters(in: .whitespaces))]
        if cells.count < columns { cells += Array(repeating: "", count: columns - cells.count) }
        rows.append(Array(cells.prefix(columns)))
      }
      end += 1
    }
    let source = lines[index..<end].joined(separator: "\n")
    let table = MarkdownTable(header: header, alignments: Array(alignments.prefix(columns)), rows: rows, source: source,
                              totalColumns: headerCount, totalRows: end - index - 2)
    return (table, end)
  }

  private static func indent(_ line: String) -> Int {
    var count = 0
    for ch in line { if ch == " " { count += 1 } else if ch == "\t" { count += 4 } else { break } }
    return count
  }

  /// 머리 줄 — 들여쓰기 3칸 이하, 인용·목록이 아니며 이스케이프되지 않은 `|`가 있다.
  private static func headerCellCount(_ line: String) -> Int? {
    guard indent(line) <= 3 else { return nil }
    let trimmed = line.trimmingCharacters(in: .whitespaces)
    if trimmed.hasPrefix(">") || trimmed.hasPrefix("#") { return nil }
    return cells(line, limit: Int.max, countOnly: true)?.count
  }

  /// 구분 줄 — 칸마다 `:?-+:?`. 정렬을 돌려준다.
  static func delimiter(_ line: String) -> [MarkdownTable.Alignment]? {
    guard indent(line) <= 3, line.count <= 4096, let parts = cells(line), !parts.isEmpty else { return nil }
    var out: [MarkdownTable.Alignment] = []
    for part in parts {
      guard part.range(of: "^:?-+:?$", options: .regularExpression) != nil else { return nil }
      let left = part.hasPrefix(":"), right = part.hasSuffix(":")
      out.append(left && right ? .center : right ? .trailing : .leading)
    }
    return out
  }

  /// 칸 나누기 — 이스케이프된 `\|`만 글자로 남긴다(웹 Marked splitCells와 같다). `|`가 없으면 nil.
  /// limit칸까지만 글자를 모은다(넘친 칸은 세지도 않는다). countOnly면 칸 글자 대신 빈 문자열을 넣어 개수만 센다.
  static func cells(_ line: String, limit: Int = Int.max, countOnly: Bool = false) -> [String]? {
    var trimmed = Substring(line.trimmingCharacters(in: .whitespaces))
    var pieces: [String] = []
    var current = ""
    var currentBlank = true
    var sawPipe = false
    var escaped = false
    if trimmed.hasPrefix("|") { trimmed = trimmed.dropFirst(); sawPipe = true }
    for ch in trimmed {
      if !countOnly && pieces.count >= limit { break }
      if escaped { if !countOnly { current.append(ch) }; currentBlank = false; escaped = false; continue }
      if ch == "\\" { if !countOnly { current.append(ch) }; currentBlank = false; escaped = true; continue }
      if ch == "|" { pieces.append(current); current = ""; currentBlank = true; sawPipe = true; continue }
      if !countOnly { current.append(ch) }
      if ch != " " && ch != "\t" { currentBlank = false }
    }
    guard sawPipe else { return nil }
    // 끝의 `|` 뒤 빈 칸은 칸이 아니다.
    if pieces.count < limit || countOnly, !currentBlank || pieces.isEmpty { pieces.append(current) }
    if countOnly { return pieces }
    return pieces.prefix(limit).map { unescape($0.trimmingCharacters(in: .whitespaces)) }
  }

  private static func unescape(_ cell: String) -> String {
    cell.replacingOccurrences(of: "\\|", with: "|")
  }

  /// 빈 줄이나 다른 블록(제목·인용·펜스·목록·구분선·HTML)이 오면 표가 끝난다(Marked GFM).
  private static func endsTable(_ line: String) -> Bool {
    let trimmed = line.trimmingCharacters(in: .whitespaces)
    if trimmed.isEmpty { return true }
    if indent(line) > 3 { return false }
    if trimmed.hasPrefix("#") || trimmed.hasPrefix(">") || trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") || trimmed.hasPrefix("<") { return true }
    if trimmed.range(of: "^([-*+])\\s", options: .regularExpression) != nil { return true }
    if trimmed.range(of: "^[0-9]{1,9}[.)]\\s", options: .regularExpression) != nil { return true }
    if trimmed.range(of: "^([-*_])(\\s*\\1){2,}\\s*$", options: .regularExpression) != nil { return true }
    return false
  }
}


/// 넓은 표(4열 이상)의 칸 폭 추정 — 칸은 이 폭에서 줄을 바꾸고, 머리칸은 한 줄로 이 폭 이상을 차지한다.
/// 한중일·전각 글자는 1em, 나머지는 0.56em으로 어림하고 칸 오른쪽 여백 0.9em을 더한다.
enum MarkdownTableLayout {
  static func estimatedWidth(_ text: String, fontSize: CGFloat) -> CGFloat {
    var units: CGFloat = 0
    for scalar in text.unicodeScalars {
      let wide = (0x1100...0x115F).contains(scalar.value) || (0x2E80...0xA4CF).contains(scalar.value)
        || (0xAC00...0xD7A3).contains(scalar.value) || (0xF900...0xFAFF).contains(scalar.value)
        || (0xFE30...0xFE4F).contains(scalar.value) || (0xFF00...0xFF60).contains(scalar.value)
      units += wide ? 1.0 : 0.56
    }
    return ceil(units * fontSize + fontSize * 0.9)
  }

  /// 열마다 max(머리칸 한 줄 폭(상한 2배까지), min(가장 긴 칸, 상한)). 상한은 글자 14개 폭(최소 160pt)이다.
  /// 머리칸이 2배 상한보다 길면 그 폭에서 줄을 바꾼다(잘리지 않는다).
  static func columnWidths(_ table: MarkdownTable, columns: Int, fontSize: CGFloat) -> [CGFloat] {
    let cap = max(160, fontSize * 14)
    let floor = fontSize * 3
    return (0..<columns).map { column in
      let header = column < table.header.count ? min(estimatedWidth(table.header[column], fontSize: fontSize), cap * 2) : 0
      var longest: CGFloat = 0
      for row in table.rows.prefix(200) where column < row.count {
        longest = max(longest, estimatedWidth(row[column], fontSize: fontSize))
        if longest >= cap { break }
      }
      return max(floor, header, min(longest, cap))
    }
  }
}
