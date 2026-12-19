package com.dotobokuri.fleet.nativeapp.openui

/**
 * 정제된 OpenUI 트리와 판정. 웹 runtime/fleet-openui/openui-prune.ts의 LIMITS·자식 자리·Form/Checklist 규칙을 따른다.
 * 틀린 요소만 빼고 나머지를 그린다. 웹은 그릴 것이 없는 확정 블록을 숨기지만 네이티브는 [OpenUiVerdict.Fallback]으로 읽을 수 있게 대체한다.
 * 단추·대상 카드·Form·Checklist는 웹 openui-library.tsx와 같은 조건으로 동작한다([OpenUiActionGate]). 트리는 동작에 필요한 원문(대상 문자열·필드 이름·템플릿)을 보존한다.
 */
enum class OpenUiTone { GOOD, WARN, BAD, WAIT }
enum class OpenUiState { TODO, RUNNING, WAITING, DONE, BLOCKED }
enum class OpenUiSnippetKind { PATH, COMMAND, DIFF, CODE }

/** 단추의 동작. 웹 sourceAction(openui-prune.ts)과 같은 판정이다. */
sealed interface OpenUiAction {
  /** 대화로 보낸다(최대 200자). */
  data class Send(val message: String) : OpenUiAction
  /** 입력창만 채운다(보내지 않음). */
  data class Draft(val message: String) : OpenUiAction
  /** 대상을 연다. [url]은 원문 그대로(`commodore:<uuid>`·`objective:<uuid>`·`mission:N`·정식 https). */
  data class Open(val url: String, val target: OpenUiTarget) : OpenUiAction
  /** 형태는 단일 @OpenUrl인데 대상이 거부됨 — 웹처럼 누를 수 없는 라벨 + "열 수 없음". */
  data object Unavailable : OpenUiAction
  /** 리터럴 하나가 아닌 동작(@Run, 인자 여럿). 웹은 단추를 빼지만 네이티브는 읽을 수 있게 비활성 라벨로 남긴다. */
  data object Unsupported : OpenUiAction
}

sealed interface OpenUiNode {
  data class Card(val title: String, val subtitle: String?, val children: List<OpenUiNode>) : OpenUiNode
  data class Stat(val label: String, val value: String, val note: String?, val tone: OpenUiTone?)
  data class Stats(val items: List<Stat>) : OpenUiNode
  data class Step(val label: String, val state: OpenUiState, val note: String?)
  data class Steps(val items: List<Step>) : OpenUiNode
  data class Bars(val items: List<Pair<String, Double>>, val unit: String?) : OpenUiNode
  data class Table(val columns: List<String>, val rows: List<List<String>>) : OpenUiNode
  data class Fact(val label: String, val value: String, val tone: OpenUiTone?, val copyable: Boolean)
  data class Facts(val items: List<Fact>) : OpenUiNode
  data class Callout(val text: String, val tone: OpenUiTone?, val title: String?) : OpenUiNode
  data class Progress(val label: String, val done: Double, val total: Double, val note: String?) : OpenUiNode
  data class Moment(val time: String, val label: String, val state: OpenUiState?, val note: String?)
  data class Timeline(val items: List<Moment>) : OpenUiNode
  data class Delta(val label: String, val before: String, val after: String, val tone: OpenUiTone?)
  data class Compare(val before: String, val after: String, val items: List<Delta>) : OpenUiNode
  data class Tag(val label: String, val tone: OpenUiTone?)
  data class Tags(val items: List<Tag>) : OpenUiNode
  data class Sparkline(val label: String, val values: List<Double>, val unit: String?, val tone: OpenUiTone?)
  data class Sparklines(val items: List<Sparkline>) : OpenUiNode
  data class Segment(val label: String, val value: Double, val tone: OpenUiTone?)
  data class Breakdown(val label: String, val segments: List<Segment>, val note: String?) : OpenUiNode
  data class Snippet(val label: String, val code: String, val kind: OpenUiSnippetKind) : OpenUiNode
  data class EntityCard(val raw: String, val target: OpenUiTarget?, val title: String?, val subtitle: String?, val badge: String?, val tone: OpenUiTone?) : OpenUiNode
  data class EntityList(val items: List<EntityCard>) : OpenUiNode
  data class Button(val label: String, val action: OpenUiAction, val draft: Boolean, val primary: Boolean = false) : OpenUiNode
  data class Actions(val items: List<Button>) : OpenUiNode
  data class Tab(val label: String, val children: List<OpenUiNode>)
  data class Tabs(val items: List<Tab>) : OpenUiNode
  data class Collapsible(val label: String, val children: List<OpenUiNode>, val open: Boolean) : OpenUiNode
  /** [value]가 있으면 고른 값으로, 없으면 [label]을 쓴다(웹과 같다). */
  data class CheckItem(val label: String, val value: String?, val checked: Boolean, val note: String?)
  data class Checklist(val items: List<CheckItem>, val template: String, val submit: String) : OpenUiNode
  sealed interface Field { val name: String; val label: String }
  data class Input(override val name: String, override val label: String, val placeholder: String?) : Field
  data class Select(override val name: String, override val label: String, val options: List<String>) : Field
  data class Form(val fields: List<Field>, val template: String, val submit: String) : OpenUiNode
}

sealed interface OpenUiVerdict {
  /** [dropped]는 확정 판정에서만 센 뺀 요소 수다. */
  data class Render(val card: OpenUiNode.Card, val dropped: Int) : OpenUiVerdict
  /** 흐르는 중이라 아직 그릴 것이 없다. 원문을 보이지 않는다. */
  data object Pending : OpenUiVerdict
  /** 확정됐지만 그릴 수 없다. 원문은 접힌 상태로 읽을 수 있게 둔다. */
  data class Fallback(val reason: OpenUiFallbackReason) : OpenUiVerdict
}

enum class OpenUiFallbackReason { EMPTY, TOO_LARGE, INCOMPLETE, NO_ROOT, NOTHING_TO_DRAW }

private val STATES = mapOf(
  "todo" to OpenUiState.TODO, "running" to OpenUiState.RUNNING, "waiting" to OpenUiState.WAITING,
  "done" to OpenUiState.DONE, "blocked" to OpenUiState.BLOCKED,
)
private val TONES = mapOf("good" to OpenUiTone.GOOD, "warn" to OpenUiTone.WARN, "bad" to OpenUiTone.BAD)
private val EXTENDED_TONES = TONES + ("wait" to OpenUiTone.WAIT)
private val SNIPPET_KINDS = mapOf(
  "path" to OpenUiSnippetKind.PATH, "command" to OpenUiSnippetKind.COMMAND,
  "diff" to OpenUiSnippetKind.DIFF, "code" to OpenUiSnippetKind.CODE,
)

/** 위치 인자 이름 — 웹 SPECS의 Zod 키 순서와 같다. */
private val ARGS: Map<String, List<String>> = mapOf(
  "Card" to listOf("title", "children", "subtitle"),
  "Stats" to listOf("items"), "Stat" to listOf("label", "value", "note", "tone"),
  "Steps" to listOf("items"), "Step" to listOf("label", "state", "note"),
  "Bars" to listOf("labels", "values", "unit"),
  "Table" to listOf("columns", "rows"),
  "Facts" to listOf("items"), "Fact" to listOf("label", "value", "tone", "copyable"),
  "Callout" to listOf("text", "tone", "title"),
  "Progress" to listOf("label", "done", "total", "note"),
  "Choices" to listOf("items"), "Choice" to listOf("label", "reply", "why", "effect"),
  "Timeline" to listOf("items"), "Moment" to listOf("time", "label", "state", "note"),
  "Compare" to listOf("before", "after", "items"), "Delta" to listOf("label", "before", "after", "tone"),
  "Tags" to listOf("items"), "Tag" to listOf("label", "tone"),
  "Sparklines" to listOf("items"), "Sparkline" to listOf("label", "values", "unit", "tone"),
  "Button" to listOf("label", "action", "variant"), "Actions" to listOf("items"),
  "Form" to listOf("fields", "template", "submit"),
  "Input" to listOf("name", "label", "placeholder"), "Select" to listOf("name", "label", "options"),
  "EntityCard" to listOf("target", "title", "subtitle", "badge", "tone"), "EntityList" to listOf("items"),
  "Checklist" to listOf("items", "template", "submit"), "CheckItem" to listOf("label", "value", "checked", "note"),
  "Tabs" to listOf("items"), "Tab" to listOf("label", "children"),
  "Collapsible" to listOf("label", "children", "open"),
  "Snippet" to listOf("label", "code", "kind"),
  "Breakdown" to listOf("label", "segments", "note"), "Segment" to listOf("label", "value", "tone"),
)

private val LEAF_CHILDREN = setOf(
  "Stats", "Steps", "Bars", "Table", "Facts", "Callout", "Progress", "Timeline", "Compare", "Tags",
  "Sparklines", "EntityCard", "EntityList", "Snippet", "Breakdown", "Actions", "Button",
)
private val CARD_CHILDREN = LEAF_CHILDREN + setOf("Choices", "Form", "Checklist", "Tabs", "Collapsible")
private val FIELD_NAME = Regex("^[a-z][a-z0-9_]{0,15}$")
private val TEMPLATE_FIELD = Regex("\\{([a-z][a-z0-9_]{0,15})\\}")

/** 요소를 뺐다는 신호. 정제 중에만 쓴다. */
private class Drop : Exception(null, null, false, false)

private class Pruner {
  var dropped = 0
  var forms = 0
  var checklists = 0

  private fun drop(): Nothing = throw Drop()

  private class Props(val values: Map<String, OpenUiValue>) {
    fun has(key: String): Boolean = values[key].let { it != null && it != OpenUiValue.Null && it !is OpenUiValue.Unresolved }
    operator fun get(key: String): OpenUiValue? = values[key]?.takeIf { it != OpenUiValue.Null && it !is OpenUiValue.Unresolved }
  }

  private fun props(el: OpenUiValue.Element): Props {
    val names = ARGS[el.name] ?: drop()
    if (el.args.size > names.size) drop()
    val map = HashMap<String, OpenUiValue>()
    el.args.forEachIndexed { index, value ->
      // 식·변수·객체를 쓴 인자는 정적으로 그릴 수 없다(Button.action은 아래에서 따로 판정).
      if (value is OpenUiValue.Dynamic && !(el.name == "Button" && index == 1)) drop()
      if (value is OpenUiValue.Arr && containsDynamic(value)) drop()
      map[names[index]] = value
    }
    return Props(map)
  }

  private fun containsDynamic(value: OpenUiValue): Boolean = when (value) {
    is OpenUiValue.Dynamic -> true
    is OpenUiValue.Arr -> value.items.any { containsDynamic(it) }
    else -> false
  }

  // ---- 스칼라
  private fun str(p: Props, key: String): String = (p[key] as? OpenUiValue.Str)?.value ?: drop()
  private fun optStr(p: Props, key: String): String? = if (!p.has(key)) null else (p[key] as? OpenUiValue.Str)?.value ?: drop()
  private fun text(p: Props, key: String): String = when (val v = p[key]) {
    is OpenUiValue.Str -> v.value
    is OpenUiValue.Num -> OpenUiText.number(v.value)
    else -> drop()
  }
  private fun optText(p: Props, key: String): String? = if (!p.has(key)) null else text(p, key)
  private fun num(p: Props, key: String): Double {
    val v = (p[key] as? OpenUiValue.Num)?.value ?: drop()
    if (v.isNaN() || v.isInfinite()) drop()
    return v
  }
  private fun optBool(p: Props, key: String): Boolean? = if (!p.has(key)) null else (p[key] as? OpenUiValue.Bool)?.value ?: drop()
  private fun <E> enum(p: Props, key: String, table: Map<String, E>): E? {
    if (!p.has(key)) return null
    val raw = (p[key] as? OpenUiValue.Str)?.value ?: drop()
    return table[raw] ?: drop()
  }
  private fun line(value: String?, max: Int): String? {
    if (value == null) return null
    if (!OpenUiText.line(value, max)) drop()
    return value
  }
  private fun short(value: String, max: Int): String {
    if (!OpenUiText.short(value, max)) drop()
    return value
  }
  private fun strings(p: Props, key: String): List<String> {
    val arr = p[key] as? OpenUiValue.Arr ?: drop()
    return arr.items.map { (it as? OpenUiValue.Str)?.value ?: drop() }
  }
  private fun numbers(p: Props, key: String): List<Double> {
    val arr = p[key] as? OpenUiValue.Arr ?: drop()
    return arr.items.map { v ->
      val n = (v as? OpenUiValue.Num)?.value ?: drop()
      if (n.isNaN() || n.isInfinite()) drop()
      n
    }
  }

  // ---- 요소 배열: 소속이 틀린 자식·떨어진 참조는 그 자식만, 개수 초과는 뒤쪽만 뺀다. 비면 요소를 뺀다.
  /** 자리의 요소 중 소속이 맞는 것만 남긴다. 틀린 소속·떨어진 참조는 그 자식만, 개수 초과는 뒤쪽만 빼고 센다. */
  private fun filterChildren(p: Props, key: String, allowed: Set<String>, max: Int): List<OpenUiValue.Element> {
    val arr = p[key] as? OpenUiValue.Arr ?: drop()
    val kept = ArrayList<OpenUiValue.Element>()
    for (item in arr.items) {
      when {
        // 은퇴한 선택지는 웹도 그리지 않는다 — 세지 않고 형제를 지킨다.
        item is OpenUiValue.Element && (item.name == "Choices" || item.name == "Choice") -> {}
        item is OpenUiValue.Unresolved -> dropped++
        item is OpenUiValue.Element && item.name in allowed -> kept.add(item)
        item is OpenUiValue.Element -> dropped++
        else -> drop() // 자리에 요소가 아닌 값(문자열 등) — 스키마 위반
      }
    }
    if (kept.size > max) {
      dropped += kept.size - max
      while (kept.size > max) kept.removeAt(kept.size - 1)
    }
    if (kept.isEmpty()) drop()
    return kept
  }

  /** 각 자식을 정제한다. 틀린 자식만 빼고(셈), 남은 것이 [min]보다 적으면 요소를 뺀다. */
  private fun <N> children(p: Props, key: String, allowed: Set<String>, max: Int, min: Int = 1, build: (OpenUiValue.Element) -> N?): List<N> {
    val built = filterChildren(p, key, allowed, max).mapNotNull { child -> attempt { build(child) } }
    if (built.isEmpty() || built.size < min) drop()
    return built
  }

  /** 요소 하나를 정제한다. 빠지면 null(셈 포함). 은퇴한 요소는 세지 않고 null. */
  private fun <N> attempt(block: () -> N?): N? = try {
    block()
  } catch (_: Drop) {
    dropped++
    null
  }

  fun card(el: OpenUiValue.Element): OpenUiNode.Card {
    val p = props(el)
    val title = str(p, "title")
    val subtitle = line(optStr(p, "subtitle"), 80)
    val kids = children(p, "children", CARD_CHILDREN, 10) { cardChild(it) }
    return OpenUiNode.Card(title, subtitle, kids)
  }

  private fun cardChild(el: OpenUiValue.Element): OpenUiNode? = when (el.name) {
    "Form" -> form(el)
    "Checklist" -> checklist(el)
    "Tabs" -> tabs(el)
    "Collapsible" -> collapsible(el)
    else -> leaf(el)
  }

  private fun leaf(el: OpenUiValue.Element): OpenUiNode {
    val p = props(el)
    return when (el.name) {
      "Stats" -> OpenUiNode.Stats(children(p, "items", setOf("Stat"), 4) { stat(it) })
      "Steps" -> OpenUiNode.Steps(children(p, "items", setOf("Step"), 50) { step(it) })
      "Bars" -> {
        val labels = strings(p, "labels")
        val values = numbers(p, "values")
        if (minOf(labels.size, values.size) > 12) drop()
        val pairs = labels.zip(values)
        if (pairs.isEmpty()) drop()
        OpenUiNode.Bars(pairs, optStr(p, "unit"))
      }
      "Table" -> {
        val columns = strings(p, "columns")
        if (columns.size > 8) drop()
        val rowsArr = p["rows"] as? OpenUiValue.Arr ?: drop()
        if (rowsArr.items.size > 50) drop()
        val rows = rowsArr.items.map { row ->
          val cells = (row as? OpenUiValue.Arr)?.items ?: drop()
          if (cells.size > 8) drop()
          cells.map { cell ->
            when (cell) {
              is OpenUiValue.Str -> cell.value
              is OpenUiValue.Num -> OpenUiText.number(cell.value)
              else -> drop()
            }
          }
        }
        val width = maxOf(columns.size, rows.maxOfOrNull { it.size } ?: 0)
        if (width == 0) drop()
        fun padded(cells: List<String>) = cells + List(width - cells.size) { "" }
        OpenUiNode.Table(padded(columns), rows.map(::padded))
      }
      "Facts" -> OpenUiNode.Facts(children(p, "items", setOf("Fact"), 8) { fact(it) })
      "Callout" -> OpenUiNode.Callout(str(p, "text"), TONES[optStr(p, "tone")], line(optStr(p, "title"), 60))
      "Progress" -> {
        val done = num(p, "done")
        val total = num(p, "total")
        if (done < 0 || total <= 0 || done > total) drop()
        OpenUiNode.Progress(str(p, "label"), done, total, optText(p, "note"))
      }
      "Timeline" -> OpenUiNode.Timeline(children(p, "items", setOf("Moment"), 12) { moment(it) })
      "Compare" -> OpenUiNode.Compare(
        short(str(p, "before"), 40), short(str(p, "after"), 40),
        children(p, "items", setOf("Delta"), 8) { delta(it) },
      )
      "Tags" -> OpenUiNode.Tags(children(p, "items", setOf("Tag"), 12) { tag(it) })
      "Sparklines" -> OpenUiNode.Sparklines(children(p, "items", setOf("Sparkline"), 4) { sparkline(it) })
      "EntityCard" -> entity(el)
      "EntityList" -> OpenUiNode.EntityList(children(p, "items", setOf("EntityCard"), 6) { entity(it) })
      "Snippet" -> {
        val code = str(p, "code")
        if (!OpenUiText.multiline(code, 1200, 16)) drop()
        OpenUiNode.Snippet(line(str(p, "label"), 60)!!, code, enum(p, "kind", SNIPPET_KINDS) ?: OpenUiSnippetKind.CODE)
      }
      "Breakdown" -> {
        val segments = children(p, "segments", setOf("Segment"), 6, min = 2) { segment(it) }
        if (segments.sumOf { it.value } <= 0) drop()
        OpenUiNode.Breakdown(line(str(p, "label"), 80)!!, segments, optText(p, "note"))
      }
      "Actions" -> OpenUiNode.Actions(children(p, "items", setOf("Button"), 4) { button(it) })
      "Button" -> button(el)
      else -> drop()
    }
  }

  private fun stat(el: OpenUiValue.Element): OpenUiNode.Stat {
    val p = props(el)
    return OpenUiNode.Stat(str(p, "label"), text(p, "value"), optText(p, "note"), enum(p, "tone", TONES))
  }

  private fun step(el: OpenUiValue.Element): OpenUiNode.Step {
    val p = props(el)
    return OpenUiNode.Step(str(p, "label"), enum(p, "state", STATES) ?: drop(), optText(p, "note"))
  }

  private fun fact(el: OpenUiValue.Element): OpenUiNode.Fact {
    val p = props(el)
    return OpenUiNode.Fact(str(p, "label"), text(p, "value"), enum(p, "tone", TONES), optBool(p, "copyable") == true)
  }

  private fun moment(el: OpenUiValue.Element): OpenUiNode.Moment {
    val p = props(el)
    return OpenUiNode.Moment(short(str(p, "time"), 20), str(p, "label"), enum(p, "state", STATES), optText(p, "note"))
  }

  private fun delta(el: OpenUiValue.Element): OpenUiNode.Delta {
    val p = props(el)
    return OpenUiNode.Delta(str(p, "label"), text(p, "before"), text(p, "after"), enum(p, "tone", TONES))
  }

  private fun tag(el: OpenUiValue.Element): OpenUiNode.Tag {
    val p = props(el)
    return OpenUiNode.Tag(short(str(p, "label"), 32), enum(p, "tone", TONES))
  }

  private fun sparkline(el: OpenUiValue.Element): OpenUiNode.Sparkline {
    val p = props(el)
    val values = numbers(p, "values")
    if (values.size < 2 || values.size > 32 || values.any { it < -1e15 || it > 1e15 }) drop()
    return OpenUiNode.Sparkline(str(p, "label"), values, optStr(p, "unit"), enum(p, "tone", TONES))
  }

  private fun segment(el: OpenUiValue.Element): OpenUiNode.Segment {
    val p = props(el)
    val value = num(p, "value")
    if (value < 0) drop()
    return OpenUiNode.Segment(short(str(p, "label"), 32), value, enum(p, "tone", EXTENDED_TONES))
  }

  private fun entity(el: OpenUiValue.Element): OpenUiNode.EntityCard {
    val p = props(el)
    val raw = str(p, "target")
    if (raw.isEmpty() || raw.length > 8192) drop()
    val badge = optStr(p, "badge")?.let { short(it, 24) }
    return OpenUiNode.EntityCard(
      raw = raw,
      target = OpenUiText.target(raw),
      title = line(optStr(p, "title"), 80),
      subtitle = line(optStr(p, "subtitle"), 120),
      badge = badge,
      tone = enum(p, "tone", EXTENDED_TONES),
    )
  }

  private fun button(el: OpenUiValue.Element): OpenUiNode.Button {
    val p = props(el)
    val label = line(str(p, "label"), 40)!!
    val variant = if (!p.has("variant")) null else (p["variant"] as? OpenUiValue.Str)?.value ?: drop()
    if (variant != null && variant != "primary" && variant != "draft") drop()
    val isDraft = variant == "draft"
    val action = p["action"]
    val resolved: OpenUiAction = when {
      action == null -> OpenUiText.sendableReply(label)?.let { if (isDraft) OpenUiAction.Draft(it) else OpenUiAction.Send(it) } ?: drop()
      action is OpenUiValue.Action && action.args.size == 1 && action.args[0] is OpenUiValue.Str -> {
        val arg = (action.args[0] as OpenUiValue.Str).value
        when (action.name) {
          "ToAssistant" -> OpenUiText.sendableReply(arg)?.let { if (isDraft) OpenUiAction.Draft(it) else OpenUiAction.Send(it) } ?: drop()
          "OpenUrl" -> if (isDraft) drop() else OpenUiText.target(arg)?.let { OpenUiAction.Open(arg, it) } ?: OpenUiAction.Unavailable
          // 미지원 동작은 실행하지 않되 라벨은 읽을 수 있게 남긴다(웹은 단추를 뺀다).
          else -> OpenUiAction.Unsupported
        }
      }
      else -> OpenUiAction.Unsupported
    }
    return OpenUiNode.Button(label, resolved, isDraft, variant == "primary")
  }

  private fun tabs(el: OpenUiValue.Element): OpenUiNode.Tabs {
    val p = props(el)
    return OpenUiNode.Tabs(children(p, "items", setOf("Tab"), 4, min = 2) { tab(it) })
  }

  private fun tab(el: OpenUiValue.Element): OpenUiNode.Tab {
    val p = props(el)
    return OpenUiNode.Tab(short(str(p, "label"), 24), children(p, "children", LEAF_CHILDREN, 4) { leaf(it) })
  }

  private fun collapsible(el: OpenUiValue.Element): OpenUiNode.Collapsible {
    val p = props(el)
    val label = line(str(p, "label"), 60)!!
    return OpenUiNode.Collapsible(label, children(p, "children", LEAF_CHILDREN, 4) { leaf(it) }, optBool(p, "open") == true)
  }

  private fun template(p: Props): String {
    val template = str(p, "template")
    if (!OpenUiText.line(template, 160) || template.trim().startsWith("/") || template.trim().startsWith("@")) drop()
    return template
  }

  /**
   * 웹 순서와 같다: 틀린 필드 요소를 먼저 빼고(셈) → 구조(자리·제출 라벨) → 카드당 개수 → formReady(남은 필드 이름·템플릿).
   */
  private fun form(el: OpenUiValue.Element): OpenUiNode.Form {
    val p = props(el)
    val names = ArrayList<String>()
    val fields = children(p, "fields", setOf("Input", "Select"), 4) { field ->
      val fp = props(field)
      val name = str(fp, "name")
      if (!FIELD_NAME.matches(name)) drop()
      val label = line(str(fp, "label"), 40)!!
      val built = if (field.name == "Input") {
        OpenUiNode.Input(name, label, line(optStr(fp, "placeholder"), 60))
      } else {
        val options = strings(fp, "options")
        if (options.size < 2 || options.size > 6 || options.toSet().size != options.size || options.any { !OpenUiText.line(it, 40) }) drop()
        OpenUiNode.Select(name, label, options)
      }
      names.add(name) // 통과한 필드만 템플릿 판정에 넣는다.
      built
    }
    str(p, "template")
    val submit = line(str(p, "submit"), 24)!!
    if (++forms > 1) drop()
    val template = template(p)
    if (names.toSet().size != names.size) drop()
    val used = TEMPLATE_FIELD.findAll(template).map { it.groupValues[1] }.toSet()
    val rest = TEMPLATE_FIELD.replace(template, "")
    if (rest.contains('{') || rest.contains('}') || used != names.toSet()) drop()
    return OpenUiNode.Form(fields, template, submit)
  }

  private fun checklist(el: OpenUiValue.Element): OpenUiNode.Checklist {
    val p = props(el)
    val items = children(p, "items", setOf("CheckItem"), 8, min = 2) { item ->
      val ip = props(item)
      val label = line(str(ip, "label"), 60)!!
      val value = line(optStr(ip, "value"), 80)
      OpenUiNode.CheckItem(label, value, optBool(ip, "checked") == true, optText(ip, "note"))
    }
    str(p, "template")
    val submit = line(str(p, "submit"), 24)!!
    if (++checklists > 1) drop()
    val template = template(p)
    val hits = Regex("\\{selected\\}").findAll(template).count()
    val rest = template.replace("{selected}", "")
    if (hits != 1 || rest.contains('{') || rest.contains('}')) drop()
    return OpenUiNode.Checklist(items, template, submit)
  }
}

/**
 * 블록 하나를 판정한다. [final]이 false(흐르는 중)면 빠진 것을 세지 않고, 그릴 것이 없으면 Pending이다.
 * 확정인데 원문이 문자열·괄호 도중에 끝났으면 일부만 그리지 않고 Fallback으로 대체한다.
 */
fun judgeOpenUi(source: String, final: Boolean): OpenUiVerdict {
  fun none(reason: OpenUiFallbackReason): OpenUiVerdict = if (final) OpenUiVerdict.Fallback(reason) else OpenUiVerdict.Pending
  if (source.isBlank()) return none(OpenUiFallbackReason.EMPTY)
  if (source.length > OpenUiLimits.MAX_SOURCE) return OpenUiVerdict.Fallback(OpenUiFallbackReason.TOO_LARGE)
  val program = parseOpenUiProgram(source)
  if (program.overBudget) return OpenUiVerdict.Fallback(OpenUiFallbackReason.TOO_LARGE)
  if (final && program.incomplete) return OpenUiVerdict.Fallback(OpenUiFallbackReason.INCOMPLETE)
  val root = program.root as? OpenUiValue.Element
  if (root == null || root.name != "Card") return none(OpenUiFallbackReason.NO_ROOT)
  val pruner = Pruner()
  val card = try { pruner.card(root) } catch (_: Drop) { null } ?: return none(OpenUiFallbackReason.NOTHING_TO_DRAW)
  return OpenUiVerdict.Render(card, if (final) pruner.dropped else 0)
}
