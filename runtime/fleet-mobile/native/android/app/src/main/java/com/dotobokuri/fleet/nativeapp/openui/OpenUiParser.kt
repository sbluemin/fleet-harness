package com.dotobokuri.fleet.nativeapp.openui

/**
 * openui-lang 원문 파서 — 웹이 쓰는 @openuidev/lang-core의 정적 부분집합만 읽는다. Android·Compose 의존이 없다.
 *
 * 문장: `이름 = 식`. 괄호 안의 줄바꿈은 이어 쓴 것으로 본다. 식은 문자열("…", '…'), 숫자, true/false/null, 배열 `[…]`,
 * 컴포넌트 호출 `Name(…)`, 동작 `@Name(…)`, 다른 문장 이름 참조만 정적으로 읽는다.
 * 객체 `{…}`, `$변수`, 연산·멤버 접근·삼항 등 식은 [OpenUiValue.Dynamic]으로 남겨 정제 단계가 그 요소를 뺀다.
 * 비용 상한: 원문 16 KiB, 토큰 20 000, 읽기 단계 식 깊이 32. 펼치기 단계는 모든 노드(값·배열·참조·동작·요소) 방문 20 000회,
 * 참조와 식을 합친 실제 재귀 깊이 64, 펼친 요소 400 — 하나라도 넘으면 블록 전체를 대체한다. 순환 참조는 그 자리만 Dynamic이다.
 * 원문이 문자열·괄호 도중에 끝나면 [OpenUiProgram.incomplete]를 세운다(흐르는 중 판단용).
 */
sealed interface OpenUiValue {
  data class Str(val value: String) : OpenUiValue
  data class Num(val value: Double) : OpenUiValue
  data class Bool(val value: Boolean) : OpenUiValue
  data object Null : OpenUiValue
  data class Arr(val items: List<OpenUiValue>) : OpenUiValue
  data class Element(val name: String, val args: List<OpenUiValue>) : OpenUiValue
  data class Action(val name: String, val args: List<OpenUiValue>) : OpenUiValue
  data class Ref(val name: String) : OpenUiValue

  /** 아직 정의되지 않았거나 끝내 정의되지 않은 참조. */
  data class Unresolved(val name: String) : OpenUiValue

  /** 정적으로 읽을 수 없는 값(식·객체·변수·순환·상한 초과). */
  data class Dynamic(val reason: String) : OpenUiValue
}

data class OpenUiProgram(
  /** 펼친 루트 값. 문장이 없으면 null. */
  val root: OpenUiValue?,
  /** 원문이 문자열·괄호 도중에 끝났다. */
  val incomplete: Boolean,
  /** 상한(크기·토큰·요소 수)을 넘었다. 넘으면 그리지 않는다. */
  val overBudget: Boolean,
  /** 참조했지만 정의하지 않은 이름. */
  val unresolved: Set<String>,
)

object OpenUiLimits {
  const val MAX_SOURCE = 16 * 1024
  const val MAX_TOKENS = 20_000
  const val MAX_EXPR_DEPTH = 32
  const val MAX_VISITS = 20_000
  const val MAX_DEPTH = 64
  const val MAX_ELEMENTS = 400
}

private enum class T { NL, LP, RP, LB, RB, LC, RC, COMMA, COLON, EQ, STR, NUM, TRUE, FALSE, NULL, IDENT, TYPE, STATE, ACTION, OTHER }

private data class Tok(val t: T, val s: String = "", val n: Double = 0.0)

private class Lexed(val tokens: List<Tok>, val incomplete: Boolean, val overBudget: Boolean)

private fun isIdentStart(c: Char) = c in 'a'..'z' || c in 'A'..'Z' || c == '_'
private fun isIdentPart(c: Char) = isIdentStart(c) || c in '0'..'9'

private fun lex(src: String): Lexed {
  val out = ArrayList<Tok>()
  var i = 0
  val n = src.length
  var incomplete = false
  while (i < n) {
    if (out.size > OpenUiLimits.MAX_TOKENS) return Lexed(out, incomplete, overBudget = true)
    val c = src[i]
    when {
      c == ' ' || c == '\t' || c == '\r' -> { i++ }
      c == '\n' -> { out.add(Tok(T.NL)); i++ }
      c == '(' -> { out.add(Tok(T.LP)); i++ }
      c == ')' -> { out.add(Tok(T.RP)); i++ }
      c == '[' -> { out.add(Tok(T.LB)); i++ }
      c == ']' -> { out.add(Tok(T.RB)); i++ }
      c == '{' -> { out.add(Tok(T.LC)); i++ }
      c == '}' -> { out.add(Tok(T.RC)); i++ }
      c == ',' -> { out.add(Tok(T.COMMA)); i++ }
      c == ':' -> { out.add(Tok(T.COLON)); i++ }
      c == '=' -> {
        if (i + 1 < n && src[i + 1] == '=') { out.add(Tok(T.OTHER, "==")); i += 2 } else { out.add(Tok(T.EQ)); i++ }
      }
      c == '"' || c == '\'' -> {
        val sb = StringBuilder()
        i++
        var closed = false
        while (i < n) {
          val ch = src[i]
          if (ch == '\\') {
            if (i + 1 >= n) { i++; break }
            val e = src[i + 1]
            i += 2
            when (e) {
              'n' -> sb.append('\n')
              't' -> sb.append('\t')
              'r' -> sb.append('\r')
              'b' -> sb.append('\b')
              'f' -> sb.append('\u000c')
              '/' -> sb.append('/')
              'u' -> {
                val hex = if (i + 4 <= n) src.substring(i, i + 4) else ""
                val code = hex.toIntOrNull(16)
                if (code != null && hex.length == 4) { sb.append(code.toChar()); i += 4 } else sb.append('u')
              }
              else -> sb.append(e)
            }
            continue
          }
          if (ch == c) { i++; closed = true; break }
          sb.append(ch)
          i++
        }
        if (!closed) incomplete = true
        out.add(Tok(T.STR, sb.toString()))
      }
      c in '0'..'9' || (c == '-' && i + 1 < n && src[i + 1] in '0'..'9' && negativeAllowed(out.lastOrNull())) -> {
        val start = i
        if (src[i] == '-') i++
        while (i < n && src[i] in '0'..'9') i++
        if (i + 1 < n && src[i] == '.' && src[i + 1] in '0'..'9') {
          i++
          while (i < n && src[i] in '0'..'9') i++
        }
        if (i < n && (src[i] == 'e' || src[i] == 'E')) {
          i++
          if (i < n && (src[i] == '+' || src[i] == '-')) i++
          while (i < n && src[i] in '0'..'9') i++
        }
        val value = src.substring(start, i).toDoubleOrNull()
        out.add(if (value == null) Tok(T.OTHER, src.substring(start, i)) else Tok(T.NUM, n = value))
      }
      c == '$' && i + 1 < n && isIdentStart(src[i + 1]) -> {
        val start = i
        i++
        while (i < n && isIdentPart(src[i])) i++
        out.add(Tok(T.STATE, src.substring(start, i)))
      }
      c == '@' && i + 1 < n && isIdentStart(src[i + 1]) -> {
        val start = i + 1
        i++
        while (i < n && isIdentPart(src[i])) i++
        out.add(Tok(T.ACTION, src.substring(start, i)))
      }
      isIdentStart(c) -> {
        val start = i
        while (i < n && isIdentPart(src[i])) i++
        val word = src.substring(start, i)
        out.add(
          when (word) {
            "true" -> Tok(T.TRUE)
            "false" -> Tok(T.FALSE)
            "null" -> Tok(T.NULL)
            else -> if (c in 'A'..'Z') Tok(T.TYPE, word) else Tok(T.IDENT, word)
          },
        )
      }
      else -> { out.add(Tok(T.OTHER, c.toString())); i++ }
    }
  }
  return Lexed(out, incomplete, overBudget = false)
}

private fun negativeAllowed(prev: Tok?): Boolean = when (prev?.t) {
  T.NUM, T.STR, T.IDENT, T.TYPE, T.RP, T.RB, T.TRUE, T.FALSE, T.NULL, T.STATE -> false
  else -> true
}

/** 문장 이름과 식 토큰. 괄호 깊이 0의 줄바꿈에서 끊는다. */
private class Statement(val name: String, val isState: Boolean, val tokens: List<Tok>)

private fun splitStatements(tokens: List<Tok>): Pair<List<Statement>, Boolean> {
  val out = ArrayList<Statement>()
  var pos = 0
  var unbalanced = false
  while (pos < tokens.size) {
    while (pos < tokens.size && tokens[pos].t == T.NL) pos++
    if (pos >= tokens.size) break
    val head = tokens[pos]
    val named = head.t == T.IDENT || head.t == T.TYPE || head.t == T.STATE
    if (!named || pos + 1 >= tokens.size || tokens[pos + 1].t != T.EQ) {
      while (pos < tokens.size && tokens[pos].t != T.NL) pos++
      continue
    }
    pos += 2
    val expr = ArrayList<Tok>()
    var depth = 0
    while (pos < tokens.size) {
      val tok = tokens[pos]
      if (tok.t == T.NL) {
        if (depth <= 0) break
        pos++
        continue
      }
      when (tok.t) {
        T.LP, T.LB, T.LC -> depth++
        T.RP, T.RB, T.RC -> if (depth > 0) depth--
        else -> {}
      }
      expr.add(tok)
      pos++
    }
    if (depth > 0) unbalanced = true
    if (expr.isNotEmpty()) out.add(Statement(head.s, head.t == T.STATE, expr))
  }
  return out to unbalanced
}

/** 토큰 목록 하나를 식 트리로 읽는다. 읽을 수 없는 부분은 Dynamic. */
private class ExprReader(private val toks: List<Tok>) {
  var pos = 0

  fun readAll(): OpenUiValue {
    val value = read(0)
    return if (pos < toks.size) OpenUiValue.Dynamic("expression") else value
  }

  private fun peek(): Tok? = toks.getOrNull(pos)

  private fun isDelimiter(t: T?) = t == null || t == T.COMMA || t == T.RP || t == T.RB || t == T.RC

  /** 값 하나를 읽고, 뒤에 구분자가 아닌 토큰(연산 등)이 오면 같은 깊이의 구분자까지 건너뛰고 Dynamic으로 만든다. */
  fun read(depth: Int): OpenUiValue {
    if (depth > OpenUiLimits.MAX_EXPR_DEPTH) {
      skipToDelimiter()
      return OpenUiValue.Dynamic("depth")
    }
    val primary = primary(depth)
    if (isDelimiter(peek()?.t)) return primary
    skipToDelimiter()
    return OpenUiValue.Dynamic("expression")
  }

  private fun skipToDelimiter() {
    var d = 0
    while (pos < toks.size) {
      val t = toks[pos].t
      if (d == 0 && isDelimiter(t)) return
      if (t == T.LP || t == T.LB || t == T.LC) d++
      if (t == T.RP || t == T.RB || t == T.RC) d--
      pos++
    }
  }

  private fun list(depth: Int, close: T): List<OpenUiValue> {
    val items = ArrayList<OpenUiValue>()
    while (pos < toks.size) {
      if (toks[pos].t == close) { pos++; return items }
      if (toks[pos].t == T.COMMA) { pos++; continue }
      val before = pos
      items.add(read(depth + 1))
      if (pos == before) pos++ // 진행 보장(짝 없는 닫는 괄호 등)
    }
    return items // 원문이 끝남 — incomplete는 렉서·문장 분리가 따로 표시한다.
  }

  private fun primary(depth: Int): OpenUiValue {
    val tok = peek() ?: return OpenUiValue.Null
    pos++
    return when (tok.t) {
      T.STR -> OpenUiValue.Str(tok.s)
      T.NUM -> OpenUiValue.Num(tok.n)
      T.TRUE -> OpenUiValue.Bool(true)
      T.FALSE -> OpenUiValue.Bool(false)
      T.NULL -> OpenUiValue.Null
      T.LB -> OpenUiValue.Arr(list(depth, T.RB))
      T.LC -> { pos--; skipBalanced(); OpenUiValue.Dynamic("object") }
      T.STATE -> OpenUiValue.Dynamic("state")
      T.TYPE, T.IDENT -> {
        if (peek()?.t == T.LP) {
          pos++
          val args = list(depth, T.RP)
          if (tok.t == T.TYPE) OpenUiValue.Element(tok.s, args) else OpenUiValue.Dynamic("call")
        } else {
          OpenUiValue.Ref(tok.s)
        }
      }
      T.ACTION -> {
        if (peek()?.t == T.LP) {
          pos++
          OpenUiValue.Action(tok.s, list(depth, T.RP))
        } else {
          OpenUiValue.Action(tok.s, emptyList())
        }
      }
      else -> OpenUiValue.Dynamic("expression")
    }
  }

  private fun skipBalanced() {
    var d = 0
    while (pos < toks.size) {
      val t = toks[pos].t
      if (t == T.LP || t == T.LB || t == T.LC) d++
      if (t == T.RP || t == T.RB || t == T.RC) d--
      pos++
      if (d <= 0) return
    }
  }
}

/** 원문을 읽어 루트를 펼친다. 루트는 `root` 문장, 없으면 첫 문장이다. */
fun parseOpenUiProgram(source: String): OpenUiProgram {
  if (source.length > OpenUiLimits.MAX_SOURCE) return OpenUiProgram(null, false, true, emptySet())
  val lexed = lex(source)
  if (lexed.overBudget) return OpenUiProgram(null, lexed.incomplete, true, emptySet())
  val (statements, unbalanced) = splitStatements(lexed.tokens)
  val incomplete = lexed.incomplete || unbalanced
  val defs = HashMap<String, OpenUiValue>()
  var first: String? = null
  for (st in statements) {
    if (st.isState) continue
    defs[st.name] = ExprReader(st.tokens).readAll()
    if (first == null) first = st.name
  }
  val rootName = if (defs.containsKey("root")) "root" else first
    ?: return OpenUiProgram(null, incomplete, false, emptySet())

  val unresolved = LinkedHashSet<String>()
  var elements = 0
  var visits = 0
  var overBudget = false
  val resolving = HashSet<String>()

  // depth는 참조를 따라갈 때와 배열·요소·동작 인자로 내려갈 때 모두 1씩 는다(실제 재귀 깊이).
  fun expand(value: OpenUiValue, depth: Int): OpenUiValue {
    if (overBudget) return OpenUiValue.Dynamic("budget")
    if (++visits > OpenUiLimits.MAX_VISITS || depth > OpenUiLimits.MAX_DEPTH) {
      overBudget = true
      return OpenUiValue.Dynamic("budget")
    }
    return when (value) {
      is OpenUiValue.Ref -> {
        val target = defs[value.name]
        when {
          target == null -> { unresolved.add(value.name); OpenUiValue.Unresolved(value.name) }
          value.name in resolving -> OpenUiValue.Dynamic("cycle")
          else -> {
            resolving.add(value.name)
            val expanded = expand(target, depth + 1)
            resolving.remove(value.name)
            expanded
          }
        }
      }
      is OpenUiValue.Arr -> OpenUiValue.Arr(value.items.map { expand(it, depth + 1) })
      is OpenUiValue.Element -> {
        if (++elements > OpenUiLimits.MAX_ELEMENTS) {
          overBudget = true
          OpenUiValue.Dynamic("budget")
        } else {
          OpenUiValue.Element(value.name, value.args.map { expand(it, depth + 1) })
        }
      }
      is OpenUiValue.Action -> OpenUiValue.Action(value.name, value.args.map { expand(it, depth + 1) })
      else -> value
    }
  }

  resolving.add(rootName)
  val root = expand(defs.getValue(rootName), 0)
  return OpenUiProgram(if (overBudget) null else root, incomplete, overBudget, unresolved)
}
