package com.dotobokuri.fleet.nativeapp.openui

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** 기기·서버 없이 도는 OpenUI 분할·파서·정제 테스트. 예시는 웹 openui-guide.ts 문법과 iOS 공통 예시를 따른다. */
class OpenUiParserTest {
  private fun fence(vararg lines: String, lang: String = "openui-lang") = (listOf("```$lang") + lines + "```").joinToString("\n")

  private fun render(source: String, final: Boolean = true): OpenUiVerdict.Render {
    val verdict = judgeOpenUi(source, final)
    assertTrue("expected Render, got $verdict", verdict is OpenUiVerdict.Render)
    return verdict as OpenUiVerdict.Render
  }

  // ---- 공통 실측 예시(사령관 제공)

  @Test
  fun sharedFinalCardContentAndActions() {
    val samples = JSONArray(requireNotNull(javaClass.getResource("/parity.json")).readText())
    val gate = OpenUiActionGate(true, OpenUiPorts(send = {}, draft = {}, canOpen = { true }), {})
    for (i in 0 until samples.length()) {
      val sample = samples.getJSONObject(i)
      val expected = sample.getJSONArray("visible")
      val verdict = judgeOpenUi(sample.getString("source"), true)
      val id = sample.getString("id")
      if (expected.length() == 0) {
        assertTrue(id, verdict is OpenUiVerdict.Fallback)
        continue
      }
      val result = verdict as OpenUiVerdict.Render
      if (sample.optString("feedback") == "corrected") assertEquals(id, 0, result.dropped)
      val actual = buildList<List<String>> {
        for (node in result.card.children) when (node) {
          is OpenUiNode.Callout -> {
            assertEquals(id, null, node.tone)
            add(listOf("callout", node.text, node.title.orEmpty()))
          }
          is OpenUiNode.Table -> {
            add(listOf("columns") + node.columns)
            node.rows.forEach { add(listOf("row") + it) }
          }
          is OpenUiNode.Bars -> node.items.forEach { (label, value) -> add(listOf("bar", label, OpenUiText.number(value))) }
          is OpenUiNode.Button -> {
            val kind = when {
              !gate.buttonEnabled(node.action) -> "inert"
              node.action is OpenUiAction.Draft -> "draft"
              else -> error("Unexpected enabled action in $id")
            }
            add(listOf(kind, node.label))
          }
          else -> error("Unexpected content in $id: $node")
        }
      }
      val rows = List(expected.length()) { index ->
        val row = expected.getJSONArray(index)
        List(row.length()) { row.getString(it) }
      }
      assertEquals(id, rows, actual)
    }
  }

  private val launchExample = listOf(
    """root = Card("출시 준비", [p, s, Callout("검토 후 배포합니다.", "warn")])""",
    """p = Progress("전체 진행", 2, 3)""",
    """s = Steps([Step("설계", "done"), Step("구현", "done"), Step("검토", "running")])""",
  )

  @Test
  fun commonExampleRendersStructureWithInlineAndLineReferences() {
    val r = render(launchExample.joinToString("\n"))
    assertEquals(0, r.dropped)
    assertEquals("출시 준비", r.card.title)
    val (progress, steps, callout) = r.card.children
    assertEquals(OpenUiNode.Progress("전체 진행", 2.0, 3.0, null), progress)
    steps as OpenUiNode.Steps
    assertEquals(listOf("설계", "구현", "검토"), steps.items.map { it.label })
    assertEquals(OpenUiState.RUNNING, steps.items[2].state)
    assertEquals(OpenUiNode.Callout("검토 후 배포합니다.", OpenUiTone.WARN, null), callout)
  }

  @Test
  fun commonExampleKeepsSurroundingProseAndAcceptsAlias() {
    for (lang in listOf("openui-lang", "openui")) {
      val raw = "앞 문장입니다.\n\n" + fence(*launchExample.toTypedArray(), lang = lang) + "\n\n뒤 문장 **강조**."
      val segments = splitOpenUiSegments(raw)
      assertEquals(3, segments.size)
      assertEquals(OpenUiSegment.Markdown("앞 문장입니다."), segments[0])
      val block = segments[1] as OpenUiSegment.Block
      assertTrue(block.closed)
      assertEquals(launchExample.joinToString("\n"), block.source)
      assertEquals(OpenUiSegment.Markdown("뒤 문장 **강조**."), segments[2])
      assertTrue(judgeOpenUi(block.source, true) is OpenUiVerdict.Render)
    }
  }

  @Test
  fun forwardBackwardReferencesAndMultilineStatements() {
    val source = """
      root = Card(
        "개요",
        [kpi, facts],
        "부제"
      )
      facts = Facts([Fact("경로", "~/workspace/x", null, true), Fact("PR", 42)])
      kpi = Stats([Stat("완료", "3", null, "good"), Stat("진행", 2)])
    """.trimIndent()
    val r = render(source)
    assertEquals("부제", r.card.subtitle)
    val stats = r.card.children[0] as OpenUiNode.Stats
    assertEquals("2", stats.items[1].value)
    val facts = r.card.children[1] as OpenUiNode.Facts
    assertTrue(facts.items[0].copyable)
    assertEquals("42", facts.items[1].value)
  }

  @Test
  fun rendersEveryGuideComponent() {
    val source = listOf(
      """root = Card("전체", [ents, acts, tabs, fold, snip, brk, form])""",
      """ents = EntityList([EntityCard("objective:01234567-89ab-cdef-0123-456789abcdef", "목표 A", null, "진행", "wait"), EntityCard("mission:2"), EntityCard("https://github.com/o/r/pull/1", "PR")])""",
      """acts = Actions([Button("진행해 줘", @ToAssistant("진행해 줘"), "primary"), Button("초안", @ToAssistant("수정 후 보낼 말"), "draft"), Button("PR", @OpenUrl("https://github.com/o/r/pull/1"))])""",
      """tabs = Tabs([Tab("요약", [Callout("요약", null, "제목"), Tags([Tag("a", "good"), Tag("b")])]), Tab("수치", [Bars(["a", "b"], [1, 2], "건"), Sparklines([Sparkline("추세", [1, 3, 2])]), Table(["열"], [["칸"], [3]])])])""",
      """fold = Collapsible("더 보기", [Timeline([Moment("10:00", "시작", "done")]), Compare("전", "후", [Delta("속도", 1, 2, "good")])], true)""",
      """snip = Snippet("변경", "+a\n-b", "diff")""",
      """brk = Breakdown("분포", [Segment("완료", 3, "good"), Segment("대기", 1, "wait")])""",
      """form = Form([Input("pr", "PR", "번호"), Select("mode", "방식", ["병합", "대기"])], "{pr}을 {mode}", "보내기")""",
    ).joinToString("\n")
    val r = render(source)
    assertEquals(0, r.dropped)
    assertEquals(7, r.card.children.size)
    val ents = r.card.children[0] as OpenUiNode.EntityList
    assertEquals(OpenUiTarget.Objective, ents.items[0].target)
    assertEquals(OpenUiTarget.Mission(2), ents.items[1].target)
    assertEquals(OpenUiTarget.Https("github.com"), ents.items[2].target)
    val acts = r.card.children[1] as OpenUiNode.Actions
    assertEquals(OpenUiAction.Send("진행해 줘"), acts.items[0].action)
    assertEquals(OpenUiAction.Draft("수정 후 보낼 말"), acts.items[1].action)
    assertEquals(OpenUiAction.Open("https://github.com/o/r/pull/1", OpenUiTarget.Https("github.com")), acts.items[2].action)
    assertTrue(acts.items[0].primary)
    assertTrue(acts.items[1].draft)
    val tabs = r.card.children[2] as OpenUiNode.Tabs
    assertEquals(listOf(2, 3), tabs.items.map { it.children.size })
    val snip = r.card.children[4] as OpenUiNode.Snippet
    assertEquals("+a\n-b", snip.code)
    assertEquals(OpenUiSnippetKind.DIFF, snip.kind)
    val form = r.card.children[6] as OpenUiNode.Form
    assertEquals(listOf("PR", "방식"), form.fields.map { it.label })
  }

  @Test
  fun checklistRenders() {
    val r = render("""root = Card("체크", [Checklist([CheckItem("A", null, true), CheckItem("B")], "선택: {selected}", "전송")])""")
    val list = r.card.children.single() as OpenUiNode.Checklist
    assertEquals(listOf(true, false), list.items.map { it.checked })
  }

  // ---- 요소 단위 대체: 틀린 것만 빼고 앞뒤 형제는 남긴다

  @Test
  fun unsupportedElementsAreDroppedAndCounted() {
    val r = render("""root = Card("x", [Callout("남는다"), Html("<script>"), Tags([Tag("a"), Tag(1)])])""")
    assertEquals(2, r.dropped)
    assertEquals(OpenUiNode.Callout("남는다", null, null), r.card.children[0])
    assertEquals(listOf("a"), (r.card.children[1] as OpenUiNode.Tags).items.map { it.label })
  }

  @Test
  fun unsupportedAndRefusedActionsStayReadableButInert() {
    val r = render(
      """root = Card("x", [Button("실행", @Run("anything")), Button("둘", @ToAssistant("a", "b")), Button("초안 열기", @OpenUrl("https://example.com/"), "draft"), Button("나쁜 링크", @OpenUrl("javascript:alert(1)"))])""",
    )
    assertEquals(1, r.dropped)
    val actions = r.card.children.map { (it as OpenUiNode.Button).action }
    // 거부된 @OpenUrl 대상은 웹처럼 "열 수 없음" 라벨, 그 밖의 비리터럴 동작은 미지원 라벨.
    assertEquals(listOf(OpenUiAction.Unsupported, OpenUiAction.Unsupported, OpenUiAction.Unavailable), actions)
  }

  @Test
  fun commandLikeRepliesAreDropped() {
    val r = render(
      """root = Card("x", [Callout("유지"), Button("명령", @ToAssistant("/clear")), Button("멘션", @ToAssistant("확인 @누군가")), Button("긴", @ToAssistant("${"가".repeat(201)}"))])""",
    )
    assertEquals(3, r.dropped)
    assertEquals(1, r.card.children.size)
  }

  @Test
  fun dynamicValuesDropOnlyTheirElement() {
    val r = render(
      listOf(
        """root = Card("x", [Callout("유지"), Callout(${'$'}count), Callout(a + b), Callout({text: "x"}), Callout(q.field)])""",
        """${'$'}count = 1""",
      ).joinToString("\n"),
    )
    assertEquals(4, r.dropped)
    assertEquals(1, r.card.children.size)
  }

  @Test
  fun limitsMatchWeb() {
    // Stats 최대 4, Tabs 최소 2, Breakdown 합 0, Progress done > total, Snippet 17줄, 두 번째 Form
    val r = render(
      listOf(
        """root = Card("x", [Stats([Stat("1", 1), Stat("2", 2), Stat("3", 3), Stat("4", 4), Stat("5", 5)]), Tabs([Tab("a", [Callout("a")])]), Breakdown("b", [Segment("a", 0), Segment("b", 0)]), Progress("p", 4, 3), Snippet("s", "${(1..17).joinToString("\\n")}"), f1, f2, Callout("끝")])""",
        """f1 = Form([Input("a", "A")], "A {a}", "보내기")""",
        """f2 = Form([Input("b", "B")], "B {b}", "보내기")""",
      ).joinToString("\n"),
    )
    val kinds = r.card.children.map { it::class.simpleName }
    assertEquals(listOf("Stats", "Form", "Callout"), kinds)
    assertEquals(4, (r.card.children[0] as OpenUiNode.Stats).items.size)
    assertEquals(6, r.dropped) // Stat 1개 + Tabs + Breakdown + Progress + Snippet + Form
  }

  @Test
  fun formAndChecklistFollowWebOrder() {
    // 웹 오라클(openui-prune.ts)과 같은 결과: 소속이 틀린 Html만 빼고 Form은 남고, 1항목 Checklist와 두 번째 Form은 빠진다.
    val r = render(
      """root = Card("x", [Callout("유지"), Form([Input("pr", "PR"), Html("x")], "{pr}", "보내기"), Checklist([CheckItem("A")], "{selected}", "보내기"), Form([Input("pr", "PR")], "/merge {pr}", "보내기")])""",
    )
    assertEquals(listOf("Callout", "Form"), r.card.children.map { it::class.simpleName })
    assertEquals(3, r.dropped)
    // 틀린 필드는 그 필드만 빼고, 남은 필드로 템플릿이 맞지 않으면 Form도 뺀다(웹: Input, Form 2개).
    val bad = render("""root = Card("x", [Callout("유지"), Form([Input("pr", "PR"), Input("Bad", "B")], "{pr} {Bad}", "보내기")])""")
    assertEquals(1, bad.card.children.size)
    assertEquals(2, bad.dropped)
    // 남은 필드로 템플릿이 맞으면 Form은 남는다(웹과 같다).
    val kept = render("""root = Card("x", [Form([Input("pr", "PR"), Input("x", "")], "{pr}", "보내기")])""")
    assertEquals(listOf("PR"), (kept.card.children.single() as OpenUiNode.Form).fields.map { it.label })
    assertEquals(1, kept.dropped)
  }

  @Test
  fun retiredChoicesAreIgnoredWithoutCounting() {
    val r = render(
      """root = Card("x", [Callout("유지"), Choices([Choice("a", "b")])])""",
    )
    assertEquals(0, r.dropped)
    assertEquals(1, r.card.children.size)
  }

  // ---- 블록 단위 대체: 그릴 것이 없으면 읽을 수 있게 대체(웹은 숨김)

  @Test
  fun wholeBlockFallbacks() {
    assertEquals(OpenUiVerdict.Fallback(OpenUiFallbackReason.NOTHING_TO_DRAW), judgeOpenUi("""root = Card("x", [])""", true))
    assertEquals(OpenUiVerdict.Fallback(OpenUiFallbackReason.NOTHING_TO_DRAW), judgeOpenUi("""root = Card("x", [Html("a")])""", true))
    assertEquals(OpenUiVerdict.Fallback(OpenUiFallbackReason.NO_ROOT), judgeOpenUi("""root = Stats([Stat("a", 1)])""", true))
    assertEquals(OpenUiVerdict.Fallback(OpenUiFallbackReason.NO_ROOT), judgeOpenUi("그냥 글입니다", true))
    assertEquals(OpenUiVerdict.Fallback(OpenUiFallbackReason.EMPTY), judgeOpenUi("  \n", true))
    assertEquals(OpenUiVerdict.Fallback(OpenUiFallbackReason.TOO_LARGE), judgeOpenUi("x".repeat(OpenUiLimits.MAX_SOURCE + 1), true))
  }

  @Test
  fun incompleteSourceWaitsWhileStreamingAndFallsBackWhenFinal() {
    val partial = """root = Card("출시 준비", [p, s])
p = Progress("전체 진행", 2, 3)
s = Steps([Step("설계", "done"), Step("구""""
    // 흐르는 중: 이미 온 부분으로 그리되 빠진 것은 세지 않는다.
    val streaming = judgeOpenUi(partial, false)
    assertTrue(streaming is OpenUiVerdict.Render)
    assertEquals(0, (streaming as OpenUiVerdict.Render).dropped)
    // 아직 루트도 없으면 대기
    assertEquals(OpenUiVerdict.Pending, judgeOpenUi("root = Ca", false))
    assertEquals(OpenUiVerdict.Pending, judgeOpenUi("", false))
    // 확정인데 문자열·괄호가 끝나지 않았으면 일부만 그리지 않는다.
    assertEquals(OpenUiVerdict.Fallback(OpenUiFallbackReason.INCOMPLETE), judgeOpenUi(partial, true))
  }

  @Test
  fun unclosedTrailingFenceIsMarkedOpen() {
    val raw = "앞 글\n```openui-lang\n" + launchExample.joinToString("\n")
    val segments = splitOpenUiSegments(raw)
    assertEquals(OpenUiSegment.Markdown("앞 글"), segments[0])
    assertFalse((segments[1] as OpenUiSegment.Block).closed)
  }

  // ---- 비용 상한·순환

  @Test
  fun cyclicAndSelfReferencesAreBounded() {
    val r = render(
      listOf(
        """root = Card("x", [Callout("유지"), a])""",
        """a = Collapsible("a", [b])""",
        """b = Collapsible("b", [a])""",
      ).joinToString("\n"),
    )
    assertEquals(1, r.card.children.size)
    assertEquals(OpenUiVerdict.Fallback(OpenUiFallbackReason.NOTHING_TO_DRAW), judgeOpenUi("root = Card(\"x\", [root])", true))
  }

  @Test
  fun exponentialFanOutHitsElementBudget() {
    val lines = ArrayList<String>()
    lines.add("""root = Card("x", [Callout("x"), t0])""")
    for (i in 0 until 20) lines.add("t$i = Tags([t${i + 1}, t${i + 1}])")
    lines.add("""t20 = Tag("leaf")""")
    assertEquals(OpenUiVerdict.Fallback(OpenUiFallbackReason.TOO_LARGE), judgeOpenUi(lines.joinToString("\n"), true))
  }

  @Test
  fun arrayFanOutHitsVisitBudget() {
    // 요소가 거의 없어도 배열·참조 방문이 2^n으로 늘면 방문 상한(20 000)에서 블록 전체를 대체한다.
    val lines = ArrayList<String>()
    lines.add("""root = Card("x", [Callout("x"), Table(["a"], a0)])""")
    for (i in 0 until 18) lines.add("a$i = [a${i + 1}, a${i + 1}]")
    lines.add("""a18 = ["leaf"]""")
    assertEquals(OpenUiVerdict.Fallback(OpenUiFallbackReason.TOO_LARGE), judgeOpenUi(lines.joinToString("\n"), true))
  }

  @Test
  fun longReferenceChainHitsDepthBudget() {
    // 참조 깊이와 배열 깊이를 합쳐 64를 넘으면 블록 전체를 대체한다(참조 하나당 참조+배열 2단계).
    val lines = ArrayList<String>()
    lines.add("""root = Card("x", [Callout("x"), Table(["a"], r0)])""")
    for (i in 0 until 40) lines.add("r$i = [r${i + 1}]")
    lines.add("""r40 = ["leaf"]""")
    assertEquals(OpenUiVerdict.Fallback(OpenUiFallbackReason.TOO_LARGE), judgeOpenUi(lines.joinToString("\n"), true))
    // 얕은 참조 사슬은 그대로 그린다.
    val shallow = listOf("""root = Card("x", [c0])""", "c0 = c1", "c1 = c2", """c2 = Callout("ok")""").joinToString("\n")
    assertEquals("ok", (render(shallow).card.children.single() as OpenUiNode.Callout).text)
  }

  @Test
  fun deepNestingIsBounded() {
    // 깊이 상한에서 읽기를 멈추고(스택 넘침 없음) 요소 자리에 배열이 온 스키마 위반이라 블록 대체로 끝난다.
    val deep = "root = Card(\"x\", [Callout(\"a\"), " + "[".repeat(5000) + "]".repeat(5000) + "])"
    assertEquals(OpenUiVerdict.Fallback(OpenUiFallbackReason.NOTHING_TO_DRAW), judgeOpenUi(deep, true))
    val deepElements = "root = Card(\"x\", [Callout(\"a\"), " + "Tabs([".repeat(2000) + "])".repeat(2000) + "])"
    val r = render(deepElements)
    assertEquals(1, r.card.children.size)
  }

  // ---- 오인 방지

  @Test
  fun openUiExamplesInsideOtherFencesStayCode() {
    val raw = listOf("예시:", "````markdown", "```openui-lang", """root = Card("x", [Callout("a")])""", "```", "````", "끝").joinToString("\n")
    assertEquals(listOf(OpenUiSegment.Markdown(raw)), splitOpenUiSegments(raw))
    val tilde = listOf("~~~", "```openui", """root = Card("x", [Callout("a")])""", "```", "~~~").joinToString("\n")
    assertEquals(listOf(OpenUiSegment.Markdown(tilde)), splitOpenUiSegments(tilde))
  }

  @Test
  fun quotedIndentedAndOtherLanguagesStayText() {
    for (raw in listOf(
      "> ```openui-lang\n> root = Card(\"x\", [Callout(\"a\")])\n> ```",
      "    ```openui-lang\n    root = Card(\"x\", [Callout(\"a\")])\n    ```",
      "```kotlin\nval openui = 1\n```",
      "```openui-language\nroot = Card(\"x\", [Callout(\"a\")])\n```",
      "openui-lang 이라는 단어와 `openui` 인라인 코드",
    )) {
      assertEquals(raw, listOf(OpenUiSegment.Markdown(raw)), splitOpenUiSegments(raw))
    }
  }

  @Test
  fun closingFenceMustMatchCharAndLength() {
    val raw = listOf("````openui-lang", """root = Card("x", [Callout("a")])""", "```", "still inside", "````", "after").joinToString("\n")
    val segments = splitOpenUiSegments(raw)
    val block = segments[0] as OpenUiSegment.Block
    assertTrue(block.closed)
    assertTrue(block.source.contains("still inside"))
    assertEquals(OpenUiSegment.Markdown("after"), segments[1])
  }

  @Test
  fun multipleBlocksKeepEveryProseSegment() {
    val raw = "하나\n" + fence("""root = Card("a", [Callout("a")])""") + "\n둘\n" + fence("""root = Card("b", [])""") + "\n셋"
    val segments = splitOpenUiSegments(raw)
    assertEquals(5, segments.size)
    assertEquals(listOf("하나", "둘", "셋"), segments.filterIsInstance<OpenUiSegment.Markdown>().map { it.text })
  }

  // ---- 대상·문자 판정

  @Test
  fun targetsFollowWebCanonicalRules() {
    assertEquals(OpenUiTarget.Commodore, OpenUiText.target("commodore:01234567-89ab-cdef-0123-456789abcdef"))
    assertEquals(null, OpenUiText.target("commodore:01234567-89AB-cdef-0123-456789abcdef"))
    assertEquals(null, OpenUiText.target("mission:0"))
    assertEquals(null, OpenUiText.target("mission:1000"))
    assertEquals(null, OpenUiText.target("https://example.com"))
    assertEquals(null, OpenUiText.target("https://user:pw@example.com/"))
    assertEquals(null, OpenUiText.target("https://example.com:8443/"))
    assertEquals(null, OpenUiText.target("https://Example.com/"))
    assertEquals(null, OpenUiText.target("https://127.0.0.1/"))
    assertEquals(null, OpenUiText.target("http://example.com/"))
    assertEquals(null, OpenUiText.target("https://example.com/a b"))
    assertEquals(OpenUiTarget.Https("example.com"), OpenUiText.target("https://example.com/a?b=c#d"))
  }

  @Test
  fun uuidIsStrippedForDisplay() {
    assertEquals("목표 …", OpenUiText.withoutUuid("목표 01234567-89ab-cdef-0123-456789abcdef"))
  }

  @Test
  fun stringEscapesAndSingleQuotes() {
    val r = render("""root = Card('따옴표 \'안\'', [Callout("줄\n바꿈 \"인용\" A")])""")
    assertEquals("따옴표 '안'", r.card.title)
    assertEquals("줄\n바꿈 \"인용\" A", (r.card.children[0] as OpenUiNode.Callout).text)
  }
}
