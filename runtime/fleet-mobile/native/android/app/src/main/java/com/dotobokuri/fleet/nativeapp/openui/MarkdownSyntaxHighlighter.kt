package com.dotobokuri.fleet.nativeapp.openui

/**
 * O(n) 선형 스캐너 기반 코드 블록 문법 강조기 — Android·Compose 의존이 없다.
 *
 * 역추적 정규식을 쓰지 않고 한 번의 선형 스캔으로 토큰을 뽑는다.
 * [MAX_HIGHLIGHT_CHARS]를 넘는 긴 코드는 빈 토큰 목록을 돌려줘 일반 고정폭 글꼴로 표시한다.
 */
enum class SyntaxTokenKind {
  KEYWORD,
  TYPE,
  STRING,
  COMMENT,
  NUMBER,
  PROPERTY,
  DIFF_ADD,
  DIFF_DEL,
  PLAIN,
}

data class SyntaxToken(val start: Int, val end: Int, val kind: SyntaxTokenKind)

object MarkdownSyntaxHighlighter {
  const val MAX_HIGHLIGHT_CHARS = 40_000

  fun canonicalLanguage(raw: String?): String? {
    val lang = raw?.trim()?.lowercase()?.takeIf { it.isNotEmpty() } ?: return null
    return when (lang) {
      "kotlin", "kt", "kts" -> "kotlin"
      "swift" -> "swift"
      "typescript", "ts", "tsx" -> "typescript"
      "javascript", "js", "jsx", "mjs", "cjs" -> "javascript"
      "python", "py" -> "python"
      "bash", "sh", "shell", "zsh" -> "bash"
      "json", "jsonc" -> "json"
      "html", "htm", "xml", "svg" -> "html"
      "css", "scss" -> "css"
      "markdown", "md" -> "markdown"
      "yaml", "yml" -> "yaml"
      "sql" -> "sql"
      "diff", "patch" -> "diff"
      "go", "golang" -> "go"
      "rust", "rs" -> "rust"
      "java" -> "java"
      "c", "h", "cpp", "cc", "cxx", "hpp", "c++" -> "cpp"
      else -> null
    }
  }

  fun tokenize(code: String, language: String?): List<SyntaxToken> {
    if (code.isEmpty() || code.length > MAX_HIGHLIGHT_CHARS) return emptyList()
    val canonical = canonicalLanguage(language) ?: return emptyList()
    return when (canonical) {
      "diff" -> scanDiff(code)
      "json" -> scanJson(code)
      "yaml" -> scanYaml(code)
      "html" -> scanHtml(code)
      "css" -> scanCss(code)
      "markdown" -> scanMarkdown(code)
      "bash" -> scanBash(code)
      "python" -> scanPython(code)
      "sql" -> scanSql(code)
      else -> scanCFamily(code, canonical)
    }
  }

  private fun scanDiff(code: String): List<SyntaxToken> {
    val out = ArrayList<SyntaxToken>()
    var i = 0
    val n = code.length
    while (i < n) {
      val lineEnd = code.indexOf('\n', i).let { if (it < 0) n else it }
      if (lineEnd > i) {
        val kind = when {
          code.startsWith("@@", i) -> SyntaxTokenKind.KEYWORD
          code.startsWith("+++", i) || code.startsWith("---", i) ||
            code.startsWith("diff ", i) || code.startsWith("index ", i) -> SyntaxTokenKind.COMMENT
          code[i] == '+' -> SyntaxTokenKind.DIFF_ADD
          code[i] == '-' -> SyntaxTokenKind.DIFF_DEL
          else -> null
        }
        if (kind != null) out.add(SyntaxToken(i, lineEnd, kind))
      }
      i = lineEnd + 1
    }
    return out
  }

  private fun scanJson(code: String): List<SyntaxToken> {
    val out = ArrayList<SyntaxToken>()
    var i = 0
    val n = code.length
    while (i < n) {
      val c = code[i]
      when {
        c == '"' -> {
          val end = scanQuoted(code, i, '"')
          var j = end
          while (j < n && (code[j] == ' ' || code[j] == '\t')) j++
          val kind = if (j < n && code[j] == ':') SyntaxTokenKind.PROPERTY else SyntaxTokenKind.STRING
          out.add(SyntaxToken(i, end, kind))
          i = end
        }
        c == '/' && i + 1 < n && code[i + 1] == '/' -> {
          val end = scanLineEnd(code, i)
          out.add(SyntaxToken(i, end, SyntaxTokenKind.COMMENT))
          i = end
        }
        c == '/' && i + 1 < n && code[i + 1] == '*' -> {
          val end = scanBlockComment(code, i)
          out.add(SyntaxToken(i, end, SyntaxTokenKind.COMMENT))
          i = end
        }
        c.isDigit() || (c == '-' && i + 1 < n && code[i + 1].isDigit()) -> {
          val end = scanNumber(code, i)
          out.add(SyntaxToken(i, end, SyntaxTokenKind.NUMBER))
          i = end
        }
        c.isLetter() -> {
          val end = scanIdent(code, i)
          val word = code.substring(i, end)
          if (word == "true" || word == "false" || word == "null") {
            out.add(SyntaxToken(i, end, SyntaxTokenKind.KEYWORD))
          }
          i = end
        }
        else -> i++
      }
    }
    return out
  }

  private fun scanYaml(code: String): List<SyntaxToken> {
    val out = ArrayList<SyntaxToken>()
    var i = 0
    val n = code.length
    while (i < n) {
      val lineEnd = code.indexOf('\n', i).let { if (it < 0) n else it }
      var p = i
      while (p < lineEnd && (code[p] == ' ' || code[p] == '\t')) p++
      if (p < lineEnd && code[p] == '#') {
        out.add(SyntaxToken(p, lineEnd, SyntaxTokenKind.COMMENT))
        i = lineEnd + 1
        continue
      }
      if (p < lineEnd && code[p] == '-' && (p + 1 == lineEnd || code[p + 1] == ' ')) {
        p++
        while (p < lineEnd && code[p] == ' ') p++
      }
      // key: value
      val colon = findYamlColon(code, p, lineEnd)
      if (colon > p) {
        out.add(SyntaxToken(p, colon, SyntaxTokenKind.PROPERTY))
        p = colon + 1
      }
      while (p < lineEnd) {
        val c = code[p]
        when {
          c == '#' && (p == i || code[p - 1].isWhitespace()) -> {
            out.add(SyntaxToken(p, lineEnd, SyntaxTokenKind.COMMENT))
            p = lineEnd
          }
          c == '"' || c == '\'' -> {
            val end = scanQuoted(code, p, c, lineEnd)
            out.add(SyntaxToken(p, end, SyntaxTokenKind.STRING))
            p = end
          }
          c.isDigit() || (c == '-' && p + 1 < lineEnd && code[p + 1].isDigit()) -> {
            val end = scanNumber(code, p, lineEnd)
            out.add(SyntaxToken(p, end, SyntaxTokenKind.NUMBER))
            p = end
          }
          c.isLetter() -> {
            val end = scanIdent(code, p, lineEnd)
            val word = code.substring(p, end)
            if (word == "true" || word == "false" || word == "null" || word == "yes" || word == "no") {
              out.add(SyntaxToken(p, end, SyntaxTokenKind.KEYWORD))
            }
            p = end
          }
          else -> p++
        }
      }
      i = lineEnd + 1
    }
    return out
  }

  private fun findYamlColon(code: String, from: Int, lineEnd: Int): Int {
    var p = from
    while (p < lineEnd) {
      val c = code[p]
      if (c == '"' || c == '\'' || c == '#') return -1
      if (c == ':' && (p + 1 == lineEnd || code[p + 1] == ' ' || code[p + 1] == '\t')) return p
      p++
    }
    return -1
  }

  private fun scanHtml(code: String): List<SyntaxToken> {
    val out = ArrayList<SyntaxToken>()
    var i = 0
    val n = code.length
    while (i < n) {
      if (code.startsWith("<!--", i)) {
        val end = code.indexOf("-->", i + 4).let { if (it < 0) n else it + 3 }
        out.add(SyntaxToken(i, end, SyntaxTokenKind.COMMENT))
        i = end
        continue
      }
      if (code[i] == '<' && i + 1 < n && (code[i + 1].isLetter() || code[i + 1] == '/' || code[i + 1] == '!')) {
        var p = i + 1
        if (p < n && (code[p] == '/' || code[p] == '!')) p++
        val nameStart = p
        while (p < n && (code[p].isLetterOrDigit() || code[p] == '-' || code[p] == ':' || code[p] == '_')) p++
        if (p > nameStart) out.add(SyntaxToken(nameStart, p, SyntaxTokenKind.KEYWORD))
        while (p < n && code[p] != '>') {
          val ch = code[p]
          when {
            ch == '"' || ch == '\'' -> {
              val end = scanQuoted(code, p, ch)
              out.add(SyntaxToken(p, end, SyntaxTokenKind.STRING))
              p = end
            }
            ch.isLetter() || ch == '_' -> {
              val attrEnd = scanXmlName(code, p)
              out.add(SyntaxToken(p, attrEnd, SyntaxTokenKind.PROPERTY))
              p = attrEnd
            }
            else -> p++
          }
        }
        i = if (p < n) p + 1 else n
        continue
      }
      i++
    }
    return out
  }

  private fun scanXmlName(code: String, from: Int): Int {
    var p = from
    while (p < code.length && (code[p].isLetterOrDigit() || code[p] == '-' || code[p] == '_' || code[p] == ':')) p++
    return p
  }

  private fun scanCss(code: String): List<SyntaxToken> {
    val out = ArrayList<SyntaxToken>()
    var i = 0
    val n = code.length
    while (i < n) {
      val c = code[i]
      when {
        c == '/' && i + 1 < n && code[i + 1] == '*' -> {
          val end = scanBlockComment(code, i)
          out.add(SyntaxToken(i, end, SyntaxTokenKind.COMMENT))
          i = end
        }
        c == '"' || c == '\'' -> {
          val end = scanQuoted(code, i, c)
          out.add(SyntaxToken(i, end, SyntaxTokenKind.STRING))
          i = end
        }
        c == '@' -> {
          var end = i + 1
          while (end < n && (code[end].isLetterOrDigit() || code[end] == '-')) end++
          out.add(SyntaxToken(i, end, SyntaxTokenKind.KEYWORD))
          i = end
        }
        c == '#' && i + 1 < n && isHexDigit(code[i + 1]) -> {
          var end = i + 1
          while (end < n && isHexDigit(code[end])) end++
          out.add(SyntaxToken(i, end, SyntaxTokenKind.NUMBER))
          i = end
        }
        c.isDigit() -> {
          var end = scanNumber(code, i)
          while (end < n && (code[end].isLetter() || code[end] == '%')) end++
          out.add(SyntaxToken(i, end, SyntaxTokenKind.NUMBER))
          i = end
        }
        c.isLetter() || c == '-' -> {
          var end = i + 1
          while (end < n && (code[end].isLetterOrDigit() || code[end] == '-' || code[end] == '_')) end++
          var j = end
          while (j < n && (code[j] == ' ' || code[j] == '\t')) j++
          if (j < n && code[j] == ':') {
            out.add(SyntaxToken(i, end, SyntaxTokenKind.PROPERTY))
          }
          i = end
        }
        else -> i++
      }
    }
    return out
  }

  private fun scanMarkdown(code: String): List<SyntaxToken> {
    val out = ArrayList<SyntaxToken>()
    var i = 0
    val n = code.length
    while (i < n) {
      val lineEnd = code.indexOf('\n', i).let { if (it < 0) n else it }
      var p = i
      while (p < lineEnd && code[p] == ' ') p++
      if (p < lineEnd && code[p] == '#') {
        out.add(SyntaxToken(p, lineEnd, SyntaxTokenKind.KEYWORD))
        i = lineEnd + 1
        continue
      }
      while (p < lineEnd) {
        if (code[p] == '`') {
          val close = code.indexOf('`', p + 1)
          if (close in (p + 1) until lineEnd) {
            out.add(SyntaxToken(p, close + 1, SyntaxTokenKind.STRING))
            p = close + 1
            continue
          }
        }
        p++
      }
      i = lineEnd + 1
    }
    return out
  }

  private fun scanBash(code: String): List<SyntaxToken> {
    val out = ArrayList<SyntaxToken>()
    var i = 0
    val n = code.length
    while (i < n) {
      val c = code[i]
      when {
        c == '#' && (i == 0 || code[i - 1].isWhitespace() || code[i - 1] == ';') -> {
          val end = scanLineEnd(code, i)
          out.add(SyntaxToken(i, end, SyntaxTokenKind.COMMENT))
          i = end
        }
        c == '"' || c == '\'' -> {
          val end = scanQuoted(code, i, c)
          out.add(SyntaxToken(i, end, SyntaxTokenKind.STRING))
          i = end
        }
        c == '$' -> {
          var end = i + 1
          if (end < n && code[end] == '{') {
            val close = code.indexOf('}', end + 1)
            end = if (close > 0) close + 1 else end + 1
          } else {
            while (end < n && (code[end].isLetterOrDigit() || code[end] == '_')) end++
          }
          if (end > i + 1) out.add(SyntaxToken(i, end, SyntaxTokenKind.PROPERTY))
          i = end
        }
        c.isDigit() && (i == 0 || !isIdentChar(code[i - 1])) -> {
          val end = scanNumber(code, i)
          out.add(SyntaxToken(i, end, SyntaxTokenKind.NUMBER))
          i = end
        }
        isIdentStart(c) -> {
          val end = scanIdent(code, i)
          val word = code.substring(i, end)
          if (word in BASH_KEYWORDS) out.add(SyntaxToken(i, end, SyntaxTokenKind.KEYWORD))
          i = end
        }
        else -> i++
      }
    }
    return out
  }

  private fun scanPython(code: String): List<SyntaxToken> {
    val out = ArrayList<SyntaxToken>()
    var i = 0
    val n = code.length
    while (i < n) {
      val c = code[i]
      when {
        c == '#' -> {
          val end = scanLineEnd(code, i)
          out.add(SyntaxToken(i, end, SyntaxTokenKind.COMMENT))
          i = end
        }
        (c == '"' || c == '\'') && i + 2 < n && code[i + 1] == c && code[i + 2] == c -> {
          val triple = if (c == '"') "\"\"\"" else "'''"
          val end = code.indexOf(triple, i + 3).let { if (it < 0) n else it + 3 }
          out.add(SyntaxToken(i, end, SyntaxTokenKind.STRING))
          i = end
        }
        c == '"' || c == '\'' -> {
          val end = scanQuoted(code, i, c)
          out.add(SyntaxToken(i, end, SyntaxTokenKind.STRING))
          i = end
        }
        c == '@' && (i == 0 || code[i - 1] == '\n' || code[i - 1] == ' ') -> {
          var end = i + 1
          while (end < n && (isIdentChar(code[end]) || code[end] == '.')) end++
          if (end > i + 1) out.add(SyntaxToken(i, end, SyntaxTokenKind.PROPERTY))
          i = end
        }
        c.isDigit() && (i == 0 || !isIdentChar(code[i - 1])) -> {
          val end = scanNumber(code, i)
          out.add(SyntaxToken(i, end, SyntaxTokenKind.NUMBER))
          i = end
        }
        isIdentStart(c) -> {
          val end = scanIdent(code, i)
          val word = code.substring(i, end)
          when {
            word in PYTHON_KEYWORDS -> out.add(SyntaxToken(i, end, SyntaxTokenKind.KEYWORD))
            word in PYTHON_TYPES || isUpperCamel(word) -> out.add(SyntaxToken(i, end, SyntaxTokenKind.TYPE))
          }
          i = end
        }
        else -> i++
      }
    }
    return out
  }

  private fun scanSql(code: String): List<SyntaxToken> {
    val out = ArrayList<SyntaxToken>()
    var i = 0
    val n = code.length
    while (i < n) {
      val c = code[i]
      when {
        c == '-' && i + 1 < n && code[i + 1] == '-' -> {
          val end = scanLineEnd(code, i)
          out.add(SyntaxToken(i, end, SyntaxTokenKind.COMMENT))
          i = end
        }
        c == '/' && i + 1 < n && code[i + 1] == '*' -> {
          val end = scanBlockComment(code, i)
          out.add(SyntaxToken(i, end, SyntaxTokenKind.COMMENT))
          i = end
        }
        c == '\'' || c == '"' -> {
          val end = scanQuoted(code, i, c)
          out.add(SyntaxToken(i, end, SyntaxTokenKind.STRING))
          i = end
        }
        c.isDigit() && (i == 0 || !isIdentChar(code[i - 1])) -> {
          val end = scanNumber(code, i)
          out.add(SyntaxToken(i, end, SyntaxTokenKind.NUMBER))
          i = end
        }
        isIdentStart(c) -> {
          val end = scanIdent(code, i)
          if (code.substring(i, end).uppercase() in SQL_KEYWORDS) {
            out.add(SyntaxToken(i, end, SyntaxTokenKind.KEYWORD))
          }
          i = end
        }
        else -> i++
      }
    }
    return out
  }

  private fun scanCFamily(code: String, language: String): List<SyntaxToken> {
    val keywords = KEYWORDS_BY_LANG[language] ?: emptySet()
    val allowBacktick = language == "javascript" || language == "typescript" || language == "go"
    val allowTripleQuote = language == "kotlin" || language == "swift"
    val out = ArrayList<SyntaxToken>()
    var i = 0
    val n = code.length
    while (i < n) {
      val c = code[i]
      when {
        c == '/' && i + 1 < n && code[i + 1] == '/' -> {
          val end = scanLineEnd(code, i)
          out.add(SyntaxToken(i, end, SyntaxTokenKind.COMMENT))
          i = end
        }
        c == '/' && i + 1 < n && code[i + 1] == '*' -> {
          val end = scanBlockComment(code, i)
          out.add(SyntaxToken(i, end, SyntaxTokenKind.COMMENT))
          i = end
        }
        allowTripleQuote && c == '"' && i + 2 < n && code[i + 1] == '"' && code[i + 2] == '"' -> {
          val end = code.indexOf("\"\"\"", i + 3).let { if (it < 0) n else it + 3 }
          out.add(SyntaxToken(i, end, SyntaxTokenKind.STRING))
          i = end
        }
        c == '"' || c == '\'' || (allowBacktick && c == '`') -> {
          val end = scanQuoted(code, i, c)
          out.add(SyntaxToken(i, end, SyntaxTokenKind.STRING))
          i = end
        }
        c == '@' && i + 1 < n && isIdentStart(code[i + 1]) -> {
          val end = scanIdent(code, i + 1)
          out.add(SyntaxToken(i, end, SyntaxTokenKind.PROPERTY))
          i = end
        }
        c.isDigit() && (i == 0 || !isIdentChar(code[i - 1])) -> {
          val end = scanNumber(code, i)
          out.add(SyntaxToken(i, end, SyntaxTokenKind.NUMBER))
          i = end
        }
        isIdentStart(c) -> {
          val end = scanIdent(code, i)
          val word = code.substring(i, end)
          when {
            word in keywords -> out.add(SyntaxToken(i, end, SyntaxTokenKind.KEYWORD))
            word in COMMON_TYPES || isUpperCamel(word) -> out.add(SyntaxToken(i, end, SyntaxTokenKind.TYPE))
          }
          i = end
        }
        else -> i++
      }
    }
    return out
  }

  private fun scanLineEnd(code: String, from: Int): Int {
    val nl = code.indexOf('\n', from)
    return if (nl < 0) code.length else nl
  }

  private fun scanBlockComment(code: String, from: Int): Int {
    val close = code.indexOf("*/", from + 2)
    return if (close < 0) code.length else close + 2
  }

  private fun scanQuoted(code: String, from: Int, quote: Char, limit: Int = code.length): Int {
    var p = from + 1
    while (p < limit) {
      val c = code[p]
      if (c == '\\' && quote != '`') {
        p += 2
        continue
      }
      if (c == quote) return p + 1
      if (c == '\n' && quote != '`') return p
      p++
    }
    return limit
  }

  private fun scanNumber(code: String, from: Int, limit: Int = code.length): Int {
    var p = from
    if (p < limit && code[p] == '-') p++
    if (p + 1 < limit && code[p] == '0' && (code[p + 1] == 'x' || code[p + 1] == 'X' || code[p + 1] == 'b' || code[p + 1] == 'B')) {
      p += 2
      while (p < limit && (isHexDigit(code[p]) || code[p] == '_')) p++
      return p
    }
    while (p < limit && (code[p].isDigit() || code[p] == '_')) p++
    if (p + 1 < limit && code[p] == '.' && code[p + 1].isDigit()) {
      p++
      while (p < limit && (code[p].isDigit() || code[p] == '_')) p++
    }
    if (p < limit && (code[p] == 'e' || code[p] == 'E')) {
      p++
      if (p < limit && (code[p] == '+' || code[p] == '-')) p++
      while (p < limit && code[p].isDigit()) p++
    }
    while (p < limit && code[p] in "fFlLuU") p++
    return p
  }

  private fun scanIdent(code: String, from: Int, limit: Int = code.length): Int {
    var p = from + 1
    while (p < limit && isIdentChar(code[p])) p++
    return p
  }

  private fun isIdentStart(c: Char): Boolean = c.isLetter() || c == '_' || c == '$'
  private fun isIdentChar(c: Char): Boolean = c.isLetterOrDigit() || c == '_' || c == '$'
  private fun isHexDigit(c: Char): Boolean = c in '0'..'9' || c in 'a'..'f' || c in 'A'..'F'
  private fun isUpperCamel(word: String): Boolean = word.length >= 2 && word[0].isUpperCase() && word.any { it.isLowerCase() }

  private val COMMON_TYPES = setOf(
    "Int", "Long", "Short", "Byte", "Float", "Double", "Boolean", "Char", "String", "Unit", "Any", "Nothing",
    "List", "Map", "Set", "Array", "Pair", "Result", "Flow", "StateFlow", "Modifier", "Color", "TextStyle",
    "Void", "Object", "Integer", "Number", "Promise", "Record", "ArrayList", "HashMap",
    "int", "long", "short", "byte", "float", "double", "boolean", "char", "void", "bool", "usize", "isize",
    "i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64", "f32", "f64", "str", "size_t", "uint32_t", "int64_t",
  )

  private val BASH_KEYWORDS = setOf(
    "if", "then", "else", "elif", "fi", "for", "in", "do", "done", "while", "until", "case", "esac",
    "function", "return", "export", "local", "readonly", "set", "unset", "true", "false", "echo", "cd", "exit",
  )

  private val PYTHON_KEYWORDS = setOf(
    "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else",
    "except", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal", "not",
    "or", "pass", "raise", "return", "try", "while", "with", "yield", "match", "case", "True", "False", "None",
  )

  private val PYTHON_TYPES = setOf("self", "cls", "int", "str", "float", "bool", "list", "dict", "set", "tuple", "bytes", "object")

  private val SQL_KEYWORDS = setOf(
    "SELECT", "FROM", "WHERE", "JOIN", "LEFT", "RIGHT", "INNER", "OUTER", "FULL", "CROSS", "ON", "AS",
    "AND", "OR", "NOT", "IN", "IS", "NULL", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE",
    "CREATE", "TABLE", "INDEX", "VIEW", "DROP", "ALTER", "ADD", "COLUMN", "GROUP", "BY", "ORDER",
    "ASC", "DESC", "LIMIT", "OFFSET", "HAVING", "UNION", "ALL", "DISTINCT", "CASE", "WHEN", "THEN",
    "ELSE", "END", "PRIMARY", "KEY", "FOREIGN", "REFERENCES", "TRUE", "FALSE", "EXISTS", "COUNT",
  )

  private val KEYWORDS_BY_LANG: Map<String, Set<String>> = mapOf(
    "kotlin" to setOf(
      "package", "import", "class", "interface", "object", "data", "sealed", "enum", "fun", "val", "var",
      "const", "lateinit", "override", "open", "abstract", "final", "private", "protected", "internal", "public",
      "companion", "init", "constructor", "if", "else", "when", "for", "while", "do", "try", "catch", "finally",
      "throw", "return", "break", "continue", "in", "is", "as", "true", "false", "null", "this", "super",
      "suspend", "inline", "noinline", "crossinline", "reified", "tailrec", "operator", "infix", "vararg",
      "by", "get", "set", "typealias", "where",
    ),
    "swift" to setOf(
      "import", "class", "struct", "enum", "protocol", "extension", "actor", "func", "let", "var",
      "private", "fileprivate", "internal", "public", "open", "static", "final", "override", "mutating",
      "if", "else", "guard", "switch", "case", "default", "for", "in", "while", "repeat", "do", "try", "catch",
      "throw", "throws", "rethrows", "return", "break", "continue", "where", "as", "is", "true", "false", "nil",
      "self", "Self", "super", "init", "deinit", "async", "await", "some", "any", "typealias", "weak", "unowned",
    ),
    "typescript" to setOf(
      "import", "export", "from", "default", "class", "interface", "type", "enum", "namespace", "function",
      "const", "let", "var", "readonly", "private", "protected", "public", "static", "abstract", "implements",
      "extends", "new", "if", "else", "switch", "case", "for", "of", "in", "while", "do", "try", "catch",
      "finally", "throw", "return", "break", "continue", "async", "await", "yield", "true", "false", "null",
      "undefined", "this", "super", "typeof", "keyof", "instanceof", "as", "satisfies", "declare", "module",
    ),
    "javascript" to setOf(
      "import", "export", "from", "default", "class", "extends", "function", "const", "let", "var", "new",
      "if", "else", "switch", "case", "for", "of", "in", "while", "do", "try", "catch", "finally", "throw",
      "return", "break", "continue", "async", "await", "yield", "true", "false", "null", "undefined",
      "this", "super", "typeof", "instanceof", "static", "get", "set", "delete", "void",
    ),
    "go" to setOf(
      "package", "import", "func", "type", "struct", "interface", "map", "chan", "var", "const",
      "if", "else", "switch", "case", "default", "for", "range", "select", "go", "defer", "return",
      "break", "continue", "fallthrough", "goto", "true", "false", "nil", "iota", "make", "new", "len", "cap",
    ),
    "rust" to setOf(
      "fn", "let", "mut", "const", "static", "struct", "enum", "trait", "impl", "type", "mod", "pub", "use",
      "crate", "super", "self", "Self", "if", "else", "match", "for", "in", "while", "loop", "break",
      "continue", "return", "async", "await", "move", "ref", "where", "as", "unsafe", "extern", "true", "false",
    ),
    "java" to setOf(
      "package", "import", "class", "interface", "enum", "record", "extends", "implements", "new",
      "private", "protected", "public", "static", "final", "abstract", "synchronized", "volatile", "transient",
      "if", "else", "switch", "case", "default", "for", "while", "do", "try", "catch", "finally", "throw",
      "throws", "return", "break", "continue", "instanceof", "true", "false", "null", "this", "super", "var",
    ),
    "cpp" to setOf(
      "include", "define", "ifdef", "ifndef", "endif", "pragma", "namespace", "using", "class", "struct",
      "enum", "union", "template", "typename", "typedef", "auto", "const", "constexpr", "static", "extern",
      "virtual", "override", "final", "public", "private", "protected", "new", "delete", "if", "else",
      "switch", "case", "default", "for", "while", "do", "try", "catch", "throw", "return", "break",
      "continue", "true", "false", "nullptr", "this", "sizeof", "noexcept",
    ),
  )
}
