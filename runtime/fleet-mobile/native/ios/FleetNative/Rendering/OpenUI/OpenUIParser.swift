import Foundation

// OpenUI 네이티브 판정 — SwiftUI·UIKit 의존 없이 메시지 본문을 나누고 `openui-lang` 블록을 읽기 전용 트리로 바꾼다.
//
// 기준은 웹이다: runtime/fleet-openui/openui-guide.ts(모델 문법), openui-prune.ts(위치 인자 순서·상한·정제),
// runtime/fleet-screen/foundation/markdown/core.ts(펜스 언어 `openui-lang`, 별칭 `openui`).
// 웹처럼 틀린 요소만 빼고 나머지를 그린다. 그릴 것이 남지 않으면 호출부가 안내와 접힌 원문으로 대체한다.
// 네이티브 앱은 버튼·폼·엔티티를 실행하지 않는다 — 내용과 제약만 보여 주는 읽기 전용이다.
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
  static func openUISegments(_ raw: String, openUI: Bool) -> [OpenUIMessageSegment]? {
    guard openUI, raw.contains("openui"), raw.contains("```") || raw.contains("~~~") else { return nil }
    let parts = segments(raw, openUI: true)
    return parts.contains(where: { if case .openUI = $0 { return true }; return false }) ? parts : nil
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
  case objective
  case mission(Int)
  case link(host: String)
  case unknown
}

struct OpenUIEntity: Equatable, Sendable {
  let target: OpenUITargetKind
  let title: String?
  let subtitle: String?
  let badge: String?
  let tone: OpenUITone?
}

enum OpenUIButtonEffect: Equatable, Sendable {
  /// 누르면 이 문장을 보낸다(앱에서는 실행하지 않는다).
  case send(String)
  /// 입력창에 초안으로 채운다(앱에서는 실행하지 않는다).
  case draft(String)
  /// 대상을 연다(앱에서는 열지 않는다).
  case open(OpenUITargetKind)
}

struct OpenUIButton: Equatable, Sendable { let label: String; let effect: OpenUIButtonEffect; let primary: Bool }

enum OpenUIField: Equatable, Sendable {
  case input(name: String, label: String, placeholder: String?)
  case select(name: String, label: String, options: [String])
}

struct OpenUIForm: Equatable, Sendable { let fields: [OpenUIField]; let template: String; let submit: String }
struct OpenUICheckItem: Equatable, Sendable { let label: String; let checked: Bool; let note: String? }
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
      guard !columns.isEmpty || !rows.isEmpty else { return nil }
      return .table(columns: columns, rows: rows)
    case "Facts":
      return children(args.array(0), name: "Fact", arity: 4, min: 1, max: 8) { builder, a in
        guard let label = a.string(0), let value = a.text(1), let tone = builder.tone(a, 2), let copyable = a.optional(3, a.bool) else { return nil }
        return OpenUIFact(label: label, value: value, tone: tone, copyable: copyable ?? false)
      }.map(OpenUIElement.facts)
    case "Callout":
      guard let text = args.string(0), let tone = tone(args, 1), let title = args.optional(2, { OpenUIText.line(args.string($0), max: 60) }) else { return nil }
      return .callout(text: text, tone: tone, title: title)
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
      return button(args).map { .actions([$0]) }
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
    return OpenUIEntity(target: OpenUIText.target(target), title: title, subtitle: subtitle, badge: badge, tone: tone)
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
        effect = .open(OpenUIText.target(raw))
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
            c.optional(1, { OpenUIText.line(c.string($0), max: 80) }) != nil,
            let checked = c.optional(2, c.bool), let note = c.optional(3, c.text) else { return nil }
      items.append(OpenUICheckItem(label: label, checked: checked ?? false, note: note))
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
    if raw.range(of: "^objective:\(uuid)$", options: .regularExpression) != nil { return .objective }
    if raw.range(of: "^mission:[1-9][0-9]{0,2}$", options: .regularExpression) != nil, let n = Int(raw.dropFirst(8)) { return .mission(n) }
    if raw.hasPrefix("https://"), !hasControl(raw), !raw.contains(where: { $0.isWhitespace }),
       let url = URL(string: raw), url.scheme == "https", url.user == nil, url.password == nil, url.port == nil,
       let host = url.host, host.range(of: "^[a-z0-9.-]+\\.[a-z0-9.-]+$", options: .regularExpression) != nil,
       host.range(of: "^[0-9.]+$", options: .regularExpression) == nil {
      return .link(host: host)
    }
    return .unknown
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
  var showSource: String { korean ? "원문 보기" : "Show source" }
  var readOnlyNote: String { korean ? "앱에서는 읽기 전용이에요. 필요하면 직접 입력해 주세요." : "Read-only in the app. Type your reply yourself if needed." }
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
    case .open(let target): return "\(opensPrefix): \(targetLabel(target))"
    }
  }
}
