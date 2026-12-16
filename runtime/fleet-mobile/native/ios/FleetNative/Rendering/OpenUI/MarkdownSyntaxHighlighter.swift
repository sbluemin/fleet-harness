import Foundation
import SwiftUI

// 선형 시간 O(n) 네이티브 코드 문법 강조기 — 정규식 백트래킹 없이 문자 스캐너로만 동작한다.
// 40,000자 상한을 넘으면 강조 없이 평문으로 돌려주며, (언어, 다크모드, 내용) 키로 NSCache 메모이제이션한다.

enum MarkdownSyntaxHighlighter {
  static let maxHighlightedChars = 40_000

  enum TokenKind: Equatable, Sendable {
    case keyword
    case type
    case string
    case comment
    case number
    case property
    case tag
    case attribute
    case diffAdd
    case diffDel
    case plain
  }

  struct Token: Equatable, Sendable {
    let text: String
    let kind: TokenKind
  }

  private final class CacheBox: NSObject {
    let attributed: AttributedString
    init(_ attributed: AttributedString) { self.attributed = attributed }
  }

  nonisolated(unsafe) private static let cache: NSCache<NSString, CacheBox> = {
    let c = NSCache<NSString, CacheBox>()
    c.countLimit = 128
    c.totalCostLimit = 6 * 1024 * 1024
    return c
  }()

  /// 지원하는 언어 별칭을 정규화한다. 미지원이면 nil.
  static func normalizedLanguage(_ raw: String?) -> String? {
    guard let raw else { return nil }
    let lower = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !lower.isEmpty else { return nil }
    switch lower {
    case "swift": return "swift"
    case "kotlin", "kt", "kts": return "kotlin"
    case "ts", "tsx", "typescript": return "typescript"
    case "js", "jsx", "javascript", "mjs", "cjs": return "javascript"
    case "py", "python": return "python"
    case "bash", "sh", "shell", "zsh": return "bash"
    case "json", "jsonc": return "json"
    case "html", "xml", "svg": return "html"
    case "css", "scss": return "css"
    case "md", "markdown": return "markdown"
    case "yaml", "yml": return "yaml"
    case "sql": return "sql"
    case "diff", "patch": return "diff"
    case "go", "golang": return "go"
    case "rust", "rs": return "rust"
    case "java": return "java"
    case "c", "cpp", "c++", "cc", "cxx", "h", "hpp": return "cpp"
    default: return nil
    }
  }

  /// 문법 강조된 AttributedString을 캐시해 돌려준다.
  static func highlight(_ content: String, language: String?, isDark: Bool) -> AttributedString {
    guard content.count <= maxHighlightedChars,
          let lang = normalizedLanguage(language) else {
      return AttributedString(content)
    }
    let key = "\(lang)|\(isDark ? "d" : "l")|\(content)" as NSString
    if let hit = cache.object(forKey: key) {
      return hit.attributed
    }
    let tokens = tokenize(content, language: lang)
    var result = AttributedString()
    for token in tokens {
      var part = AttributedString(token.text)
      if let color = color(for: token.kind, isDark: isDark) {
        part.foregroundColor = color
      }
      if token.kind == .keyword {
        part.inlinePresentationIntent = nil
      }
      result.append(part)
    }
    cache.setObject(CacheBox(result), forKey: key, cost: content.utf8.count * 2)
    return result
  }

  /// 테스트 및 렌더링에서 쓰는 선형 스캐너 토크나이저.
  static func tokenize(_ content: String, language: String) -> [Token] {
    guard content.count <= maxHighlightedChars else {
      return [Token(text: content, kind: .plain)]
    }
    switch language {
    case "diff": return tokenizeDiff(content)
    case "json": return tokenizeJSON(content)
    case "html": return tokenizeHTML(content)
    case "css": return tokenizeCSS(content)
    case "yaml": return tokenizeYAML(content)
    case "markdown": return tokenizeMarkdown(content)
    default: return tokenizeCode(content, language: language)
    }
  }

  // MARK: - 접근성 라이트/다크 팔레트

  static func color(for kind: TokenKind, isDark: Bool) -> Color? {
    switch kind {
    case .plain:
      return nil
    case .keyword:
      return isDark ? Color(red: 0.99, green: 0.48, blue: 0.67) : Color(red: 0.65, green: 0.08, blue: 0.42)
    case .type:
      return isDark ? Color(red: 0.56, green: 0.84, blue: 0.99) : Color(red: 0.07, green: 0.36, blue: 0.65)
    case .string:
      return isDark ? Color(red: 0.99, green: 0.58, blue: 0.45) : Color(red: 0.72, green: 0.16, blue: 0.08)
    case .comment:
      return isDark ? Color(red: 0.56, green: 0.62, blue: 0.66) : Color(red: 0.38, green: 0.44, blue: 0.48)
    case .number:
      return isDark ? Color(red: 0.82, green: 0.75, blue: 0.48) : Color(red: 0.11, green: 0.38, blue: 0.52)
    case .property:
      return isDark ? Color(red: 0.60, green: 0.85, blue: 0.68) : Color(red: 0.16, green: 0.45, blue: 0.25)
    case .tag:
      return isDark ? Color(red: 0.52, green: 0.80, blue: 0.98) : Color(red: 0.09, green: 0.35, blue: 0.62)
    case .attribute:
      return isDark ? Color(red: 0.86, green: 0.74, blue: 0.52) : Color(red: 0.52, green: 0.33, blue: 0.06)
    case .diffAdd:
      return isDark ? Color(red: 0.45, green: 0.88, blue: 0.56) : Color(red: 0.08, green: 0.48, blue: 0.20)
    case .diffDel:
      return isDark ? Color(red: 0.98, green: 0.50, blue: 0.50) : Color(red: 0.74, green: 0.12, blue: 0.14)
    }
  }

  // MARK: - 언어별 키워드

  private static func keywords(for language: String) -> Set<String> {
    switch language {
    case "swift":
      return [
        "actor", "as", "associatedtype", "async", "await", "break", "case", "catch", "class",
        "continue", "default", "defer", "deinit", "do", "else", "enum", "extension", "fallthrough",
        "false", "fileprivate", "for", "func", "guard", "if", "import", "in", "indirect", "init",
        "inout", "internal", "is", "let", "mutating", "nil", "nonisolated", "open", "operator",
        "override", "private", "protocol", "public", "repeat", "rethrows", "return", "self", "Self",
        "some", "any", "static", "struct", "subscript", "super", "switch", "throw", "throws",
        "true", "try", "typealias", "var", "weak", "where", "while",
      ]
    case "kotlin":
      return [
        "abstract", "actual", "annotation", "as", "break", "by", "catch", "class", "companion",
        "const", "constructor", "continue", "data", "do", "else", "enum", "expect", "external",
        "false", "final", "finally", "for", "fun", "if", "import", "in", "infix", "init", "inline",
        "inner", "interface", "internal", "is", "lateinit", "null", "object", "open", "operator",
        "out", "override", "package", "private", "protected", "public", "reified", "return",
        "sealed", "super", "suspend", "this", "throw", "true", "try", "typealias", "val", "var",
        "vararg", "when", "where", "while",
      ]
    case "typescript", "javascript":
      return [
        "abstract", "as", "async", "await", "break", "case", "catch", "class", "const", "continue",
        "debugger", "declare", "default", "delete", "do", "else", "enum", "export", "extends",
        "false", "finally", "for", "from", "function", "get", "if", "implements", "import", "in",
        "infer", "instanceof", "interface", "is", "keyof", "let", "module", "namespace", "new",
        "null", "of", "override", "private", "protected", "public", "readonly", "return", "set",
        "static", "super", "switch", "this", "throw", "true", "try", "type", "typeof", "undefined",
        "var", "void", "while", "with", "yield",
      ]
    case "python":
      return [
        "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del",
        "elif", "else", "except", "False", "finally", "for", "from", "global", "if", "import",
        "in", "is", "lambda", "None", "nonlocal", "not", "or", "pass", "raise", "return", "True",
        "try", "while", "with", "yield", "match", "case",
      ]
    case "bash":
      return [
        "if", "then", "else", "elif", "fi", "for", "in", "do", "done", "while", "until", "case",
        "esac", "function", "return", "exit", "export", "local", "readonly", "set", "unset",
        "shift", "trap", "echo", "printf", "cd", "pwd", "test", "true", "false",
      ]
    case "sql":
      return [
        "select", "from", "where", "insert", "into", "values", "update", "set", "delete", "create",
        "table", "index", "view", "drop", "alter", "add", "column", "join", "inner", "left",
        "right", "outer", "full", "on", "as", "and", "or", "not", "in", "is", "null", "like",
        "between", "group", "by", "order", "asc", "desc", "having", "limit", "offset", "distinct",
        "union", "all", "case", "when", "then", "else", "end", "primary", "key", "foreign",
        "references", "default", "begin", "commit", "rollback", "transaction",
      ]
    case "go":
      return [
        "break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough",
        "for", "func", "go", "goto", "if", "import", "interface", "map", "package", "range",
        "return", "select", "struct", "switch", "type", "var", "true", "false", "nil", "iota",
      ]
    case "rust":
      return [
        "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum",
        "extern", "false", "fn", "for", "if", "impl", "in", "let", "loop", "match", "mod", "move",
        "mut", "pub", "ref", "return", "self", "Self", "static", "struct", "super", "trait",
        "true", "type", "unsafe", "use", "where", "while",
      ]
    case "java":
      return [
        "abstract", "assert", "boolean", "break", "byte", "case", "catch", "char", "class",
        "continue", "default", "do", "double", "else", "enum", "extends", "false", "final",
        "finally", "float", "for", "if", "implements", "import", "instanceof", "int", "interface",
        "long", "native", "new", "null", "package", "private", "protected", "public", "record",
        "return", "sealed", "short", "static", "super", "switch", "synchronized", "this", "throw",
        "throws", "transient", "true", "try", "var", "void", "volatile", "while",
      ]
    case "cpp":
      return [
        "alignas", "alignof", "auto", "bool", "break", "case", "catch", "char", "class", "const",
        "constexpr", "continue", "default", "delete", "do", "double", "else", "enum", "explicit",
        "extern", "false", "float", "for", "friend", "goto", "if", "inline", "int", "long",
        "mutable", "namespace", "new", "noexcept", "nullptr", "operator", "override", "private",
        "protected", "public", "return", "short", "signed", "sizeof", "static", "struct", "switch",
        "template", "this", "throw", "true", "try", "typedef", "typename", "union", "unsigned",
        "using", "virtual", "void", "volatile", "while",
      ]
    default:
      return []
    }
  }

  // MARK: - 일반 코드 스캐너

  private static func tokenizeCode(_ content: String, language: String) -> [Token] {
    let chars = Array(content)
    let kw = keywords(for: language)
    let hashComments = (language == "python" || language == "bash")
    let dashComments = (language == "sql")
    let slashComments = !hashComments
    let caseInsensitiveKW = (language == "sql")

    var tokens: [Token] = []
    var plainBuf = ""
    func flushPlain() {
      if !plainBuf.isEmpty {
        tokens.append(Token(text: plainBuf, kind: .plain))
        plainBuf = ""
      }
    }

    var i = 0
    while i < chars.count {
      let c = chars[i]

      // 한 줄 주석 (#, //, --)
      if hashComments && c == "#" {
        flushPlain()
        let start = i
        while i < chars.count && chars[i] != "\n" { i += 1 }
        tokens.append(Token(text: String(chars[start..<i]), kind: .comment))
        continue
      }
      if slashComments && c == "/", i + 1 < chars.count, chars[i + 1] == "/" {
        flushPlain()
        let start = i
        while i < chars.count && chars[i] != "\n" { i += 1 }
        tokens.append(Token(text: String(chars[start..<i]), kind: .comment))
        continue
      }
      if dashComments && c == "-", i + 1 < chars.count, chars[i + 1] == "-" {
        flushPlain()
        let start = i
        while i < chars.count && chars[i] != "\n" { i += 1 }
        tokens.append(Token(text: String(chars[start..<i]), kind: .comment))
        continue
      }
      // 블록 주석 /* ... */
      if slashComments && c == "/", i + 1 < chars.count, chars[i + 1] == "*" {
        flushPlain()
        let start = i
        i += 2
        while i + 1 < chars.count {
          if chars[i] == "*" && chars[i + 1] == "/" { i += 2; break }
          i += 1
        }
        if i == chars.count - 1 { i = chars.count }
        tokens.append(Token(text: String(chars[start..<i]), kind: .comment))
        continue
      }

      // 문자열 ("...", '...', `...`)
      if c == "\"" || c == "'" || (c == "`" && (language == "javascript" || language == "typescript" || language == "go" || language == "bash")) {
        flushPlain()
        let start = i
        let quote = c
        // 삼중 따옴표(""" 또는 ''') 지원
        if (quote == "\"" || quote == "'"), i + 2 < chars.count, chars[i + 1] == quote, chars[i + 2] == quote {
          i += 3
          while i + 2 < chars.count {
            if chars[i] == quote && chars[i + 1] == quote && chars[i + 2] == quote {
              i += 3
              break
            }
            if chars[i] == "\\", i + 1 < chars.count { i += 2; continue }
            i += 1
          }
          if i < chars.count && i + 2 >= chars.count && !(i >= start + 6 && chars[i - 1] == quote) {
            i = chars.count
          }
          tokens.append(Token(text: String(chars[start..<i]), kind: .string))
          continue
        }
        i += 1
        while i < chars.count {
          if chars[i] == "\\", i + 1 < chars.count { i += 2; continue }
          if chars[i] == quote { i += 1; break }
          if chars[i] == "\n" && quote != "`" { break }
          i += 1
        }
        tokens.append(Token(text: String(chars[start..<i]), kind: .string))
        continue
      }

      // 숫자 리터럴
      if c.isASCII && c.isNumber {
        flushPlain()
        let start = i
        if c == "0", i + 1 < chars.count, (chars[i + 1] == "x" || chars[i + 1] == "X") {
          i += 2
          while i < chars.count, chars[i].isHexDigit || chars[i] == "_" { i += 1 }
        } else {
          while i < chars.count, (chars[i].isASCII && chars[i].isNumber) || chars[i] == "_" || chars[i] == "." {
            i += 1
          }
          if i < chars.count, (chars[i] == "e" || chars[i] == "E") {
            i += 1
            if i < chars.count, (chars[i] == "+" || chars[i] == "-") { i += 1 }
            while i < chars.count, chars[i].isASCII && chars[i].isNumber { i += 1 }
          }
        }
        tokens.append(Token(text: String(chars[start..<i]), kind: .number))
        continue
      }

      // 어노테이션 / 전처리기 (@MainActor, #include 등)
      if (c == "@" && (language == "swift" || language == "kotlin" || language == "java" || language == "python" || language == "typescript"))
        || (c == "#" && language == "cpp") {
        let start = i
        if i + 1 < chars.count, isIdentStart(chars[i + 1]) {
          flushPlain()
          i += 1
          while i < chars.count, isIdentPart(chars[i]) { i += 1 }
          tokens.append(Token(text: String(chars[start..<i]), kind: .attribute))
          continue
        }
      }

      // 쉘 변수 ($VAR)
      if c == "$" && language == "bash" {
        flushPlain()
        let start = i
        i += 1
        if i < chars.count, chars[i] == "{" {
          while i < chars.count, chars[i] != "}" { i += 1 }
          if i < chars.count { i += 1 }
        } else {
          while i < chars.count, isIdentPart(chars[i]) { i += 1 }
        }
        tokens.append(Token(text: String(chars[start..<i]), kind: .property))
        continue
      }

      // 식별자·키워드·타입
      if isIdentStart(c) {
        let start = i
        while i < chars.count, isIdentPart(chars[i]) { i += 1 }
        let word = String(chars[start..<i])
        let lookup = caseInsensitiveKW ? word.lowercased() : word
        if kw.contains(lookup) {
          flushPlain()
          tokens.append(Token(text: word, kind: .keyword))
        } else if let first = word.first, first.isUppercase, word.count > 1,
                  word.contains(where: { $0.isLowercase }) {
          flushPlain()
          tokens.append(Token(text: word, kind: .type))
        } else {
          plainBuf.append(word)
        }
        continue
      }

      plainBuf.append(c)
      i += 1
    }
    flushPlain()
    return tokens
  }

  // MARK: - JSON

  private static func tokenizeJSON(_ content: String) -> [Token] {
    let chars = Array(content)
    var tokens: [Token] = []
    var plainBuf = ""
    func flushPlain() {
      if !plainBuf.isEmpty { tokens.append(Token(text: plainBuf, kind: .plain)); plainBuf = "" }
    }
    var i = 0
    while i < chars.count {
      let c = chars[i]
      if c == "\"" {
        flushPlain()
        let start = i
        i += 1
        while i < chars.count {
          if chars[i] == "\\", i + 1 < chars.count { i += 2; continue }
          if chars[i] == "\"" { i += 1; break }
          i += 1
        }
        var look = i
        while look < chars.count, chars[look] == " " || chars[look] == "\t" { look += 1 }
        let isKey = look < chars.count && chars[look] == ":"
        tokens.append(Token(text: String(chars[start..<i]), kind: isKey ? .property : .string))
        continue
      }
      if (c.isASCII && c.isNumber) || (c == "-" && i + 1 < chars.count && chars[i + 1].isASCII && chars[i + 1].isNumber) {
        flushPlain()
        let start = i
        i += 1
        while i < chars.count, (chars[i].isASCII && chars[i].isNumber) || ".-+eE".contains(chars[i]) { i += 1 }
        tokens.append(Token(text: String(chars[start..<i]), kind: .number))
        continue
      }
      if isIdentStart(c) {
        let start = i
        while i < chars.count, isIdentPart(chars[i]) { i += 1 }
        let word = String(chars[start..<i])
        if word == "true" || word == "false" || word == "null" {
          flushPlain()
          tokens.append(Token(text: word, kind: .keyword))
        } else {
          plainBuf.append(word)
        }
        continue
      }
      plainBuf.append(c)
      i += 1
    }
    flushPlain()
    return tokens
  }

  // MARK: - HTML / XML

  private static func tokenizeHTML(_ content: String) -> [Token] {
    let chars = Array(content)
    var tokens: [Token] = []
    var plainBuf = ""
    func flushPlain() {
      if !plainBuf.isEmpty { tokens.append(Token(text: plainBuf, kind: .plain)); plainBuf = "" }
    }
    var i = 0
    while i < chars.count {
      if chars[i] == "<" {
        // 주석 <!-- ... -->
        if i + 3 < chars.count, chars[i + 1] == "!", chars[i + 2] == "-", chars[i + 3] == "-" {
          flushPlain()
          let start = i
          i += 4
          while i + 2 < chars.count {
            if chars[i] == "-" && chars[i + 1] == "-" && chars[i + 2] == ">" { i += 3; break }
            i += 1
          }
          if i + 2 >= chars.count && !(i >= start + 7 && chars[i - 1] == ">") { i = chars.count }
          tokens.append(Token(text: String(chars[start..<i]), kind: .comment))
          continue
        }
        // 태그 <tag attr="val">
        flushPlain()
        let tagStart = i
        i += 1
        if i < chars.count, chars[i] == "/" || chars[i] == "!" || chars[i] == "?" { i += 1 }
        while i < chars.count, isIdentPart(chars[i]) || chars[i] == "-" || chars[i] == ":" { i += 1 }
        tokens.append(Token(text: String(chars[tagStart..<i]), kind: .tag))
        while i < chars.count, chars[i] != ">" {
          if chars[i] == "\"" || chars[i] == "'" {
            let q = chars[i]
            let s = i
            i += 1
            while i < chars.count, chars[i] != q { i += 1 }
            if i < chars.count { i += 1 }
            tokens.append(Token(text: String(chars[s..<i]), kind: .string))
          } else if isIdentStart(chars[i]) {
            let s = i
            while i < chars.count, isIdentPart(chars[i]) || chars[i] == "-" || chars[i] == ":" { i += 1 }
            tokens.append(Token(text: String(chars[s..<i]), kind: .attribute))
          } else {
            tokens.append(Token(text: String(chars[i]), kind: .plain))
            i += 1
          }
        }
        if i < chars.count && chars[i] == ">" {
          tokens.append(Token(text: ">", kind: .tag))
          i += 1
        }
        continue
      }
      plainBuf.append(chars[i])
      i += 1
    }
    flushPlain()
    return tokens
  }

  // MARK: - CSS

  private static func tokenizeCSS(_ content: String) -> [Token] {
    let chars = Array(content)
    var tokens: [Token] = []
    var plainBuf = ""
    func flushPlain() {
      if !plainBuf.isEmpty { tokens.append(Token(text: plainBuf, kind: .plain)); plainBuf = "" }
    }
    var inRule = false
    var i = 0
    while i < chars.count {
      let c = chars[i]
      if c == "/", i + 1 < chars.count, chars[i + 1] == "*" {
        flushPlain()
        let start = i
        i += 2
        while i + 1 < chars.count {
          if chars[i] == "*" && chars[i + 1] == "/" { i += 2; break }
          i += 1
        }
        if i == chars.count - 1 { i = chars.count }
        tokens.append(Token(text: String(chars[start..<i]), kind: .comment))
        continue
      }
      if c == "{" { inRule = true; plainBuf.append(c); i += 1; continue }
      if c == "}" { inRule = false; plainBuf.append(c); i += 1; continue }
      if c == "\"" || c == "'" {
        flushPlain()
        let start = i; let q = c; i += 1
        while i < chars.count, chars[i] != q {
          if chars[i] == "\\", i + 1 < chars.count { i += 2; continue }
          i += 1
        }
        if i < chars.count { i += 1 }
        tokens.append(Token(text: String(chars[start..<i]), kind: .string))
        continue
      }
      if c == "#" && inRule {
        flushPlain()
        let start = i; i += 1
        while i < chars.count, chars[i].isHexDigit { i += 1 }
        tokens.append(Token(text: String(chars[start..<i]), kind: .number))
        continue
      }
      if c.isASCII && c.isNumber {
        flushPlain()
        let start = i
        while i < chars.count, (chars[i].isASCII && (chars[i].isNumber || chars[i].isLetter)) || chars[i] == "." || chars[i] == "%" { i += 1 }
        tokens.append(Token(text: String(chars[start..<i]), kind: .number))
        continue
      }
      if inRule && (c.isLetter || c == "-") {
        let start = i
        while i < chars.count, chars[i].isLetter || chars[i].isNumber || chars[i] == "-" { i += 1 }
        var look = i
        while look < chars.count, chars[look] == " " || chars[look] == "\t" { look += 1 }
        let word = String(chars[start..<i])
        if look < chars.count, chars[look] == ":" {
          flushPlain()
          tokens.append(Token(text: word, kind: .property))
        } else {
          plainBuf.append(word)
        }
        continue
      }
      plainBuf.append(c)
      i += 1
    }
    flushPlain()
    return tokens
  }

  // MARK: - YAML

  private static func tokenizeYAML(_ content: String) -> [Token] {
    let lines = content.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
    var tokens: [Token] = []
    for (idx, line) in lines.enumerated() {
      let trimmed = line.trimmingCharacters(in: .whitespaces)
      if trimmed.hasPrefix("#") {
        tokens.append(Token(text: line, kind: .comment))
      } else if let colon = line.firstIndex(of: ":"), !trimmed.hasPrefix("-") || line[..<colon].contains(where: { $0.isLetter }) {
        let keyPart = String(line[..<colon])
        let rest = String(line[colon...])
        tokens.append(Token(text: keyPart, kind: .property))
        let val = rest.dropFirst().trimmingCharacters(in: .whitespaces)
        if val == "true" || val == "false" || val == "null" {
          tokens.append(Token(text: ":", kind: .plain))
          let leadingSpaces = rest.dropFirst().prefix(while: { $0 == " " || $0 == "\t" })
          if !leadingSpaces.isEmpty { tokens.append(Token(text: String(leadingSpaces), kind: .plain)) }
          tokens.append(Token(text: val, kind: .keyword))
        } else if val.hasPrefix("\"") || val.hasPrefix("'") {
          tokens.append(Token(text: ":", kind: .plain))
          let leadingSpaces = rest.dropFirst().prefix(while: { $0 == " " || $0 == "\t" })
          if !leadingSpaces.isEmpty { tokens.append(Token(text: String(leadingSpaces), kind: .plain)) }
          tokens.append(Token(text: val, kind: .string))
        } else {
          tokens.append(Token(text: rest, kind: .plain))
        }
      } else {
        tokens.append(Token(text: line, kind: .plain))
      }
      if idx < lines.count - 1 {
        tokens.append(Token(text: "\n", kind: .plain))
      }
    }
    return tokens
  }

  // MARK: - Diff

  private static func tokenizeDiff(_ content: String) -> [Token] {
    let lines = content.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
    var tokens: [Token] = []
    for (idx, line) in lines.enumerated() {
      let kind: TokenKind
      if line.hasPrefix("+++") || line.hasPrefix("---") || line.hasPrefix("@@") {
        kind = .keyword
      } else if line.hasPrefix("+") {
        kind = .diffAdd
      } else if line.hasPrefix("-") {
        kind = .diffDel
      } else {
        kind = .plain
      }
      tokens.append(Token(text: line, kind: kind))
      if idx < lines.count - 1 {
        tokens.append(Token(text: "\n", kind: .plain))
      }
    }
    return tokens
  }

  // MARK: - Markdown

  private static func tokenizeMarkdown(_ content: String) -> [Token] {
    let lines = content.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
    var tokens: [Token] = []
    for (idx, line) in lines.enumerated() {
      let trimmed = line.trimmingCharacters(in: .whitespaces)
      if trimmed.hasPrefix("#") {
        tokens.append(Token(text: line, kind: .keyword))
      } else if trimmed.hasPrefix(">") {
        tokens.append(Token(text: line, kind: .comment))
      } else if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
        tokens.append(Token(text: line, kind: .type))
      } else {
        tokens.append(Token(text: line, kind: .plain))
      }
      if idx < lines.count - 1 {
        tokens.append(Token(text: "\n", kind: .plain))
      }
    }
    return tokens
  }

  private static func isIdentStart(_ c: Character) -> Bool {
    c == "_" || (c.isASCII && c.isLetter)
  }

  private static func isIdentPart(_ c: Character) -> Bool {
    c == "_" || (c.isASCII && (c.isLetter || c.isNumber))
  }
}
