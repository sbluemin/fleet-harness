package com.dotobokuri.fleet.nativeapp.openui

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** GFM 표 추출·칸 인라인 서식·keep-all·칸 폭 배분. 예시는 첨부 6의 실제 사령관 응답과 같은 모양이다. */
class MarkdownTablesTest {
  private val attachmentTable = listOf(
    "| 조건 (iOS 시뮬레이터 60Hz, 같은 데이터) | 기존 앱 | 네이티브 앱 |",
    "|---|---|---|",
    "| 입력 후 700ms, 첫 진입 지연 프레임 | 0/84 | 3/70 (4.29%), 최대 144.7ms |",
    "| 입력 후 700ms, 반복 진입 지연 프레임 | 0/840 | 40/781 (5.12%), p95 25.1ms |",
    "| 탭 전 420ms 지연 프레임 | 지휘관 보고에 없음 | 첫 진입 11/20, 반복 134/224 |",
  )

  private fun tables(raw: String) = splitMessageSegments(raw).filterIsInstance<MessageSegment.Table>().map { it.table }

  @Test
  fun attachmentTableIsExtractedWithSurroundingProse() {
    val raw = listOf("계측으로 확인됐어요. 원인은 아직 몰라요.", "") + attachmentTable + listOf("", "- **읽는 법**: 탭하기 전부터 밀려요.")
    val segments = splitMessageSegments(raw.joinToString("\n"))
    assertEquals(3, segments.size)
    assertEquals(MessageSegment.Markdown("계측으로 확인됐어요. 원인은 아직 몰라요."), segments[0])
    val table = (segments[1] as MessageSegment.Table).table
    assertEquals(listOf("조건 (iOS 시뮬레이터 60Hz, 같은 데이터)", "기존 앱", "네이티브 앱"), table.header)
    assertEquals(3, table.rows.size)
    assertEquals(listOf("탭 전 420ms 지연 프레임", "지휘관 보고에 없음", "첫 진입 11/20, 반복 134/224"), table.rows[2])
    assertEquals(attachmentTable.joinToString("\n"), table.raw)
    assertEquals(MessageSegment.Markdown("- **읽는 법**: 탭하기 전부터 밀려요."), segments[2])
  }

  @Test
  fun noTableKeepsRawExactly() {
    for (raw in listOf("그냥 글 | 파이프 하나", "a | b\n---", "제목\n---\n본문", "| a |\n| b |", "- 목록 | x\n- |---|")) {
      assertEquals(raw, listOf(MessageSegment.Markdown(raw)), splitMessageSegments(raw))
    }
  }

  @Test
  fun alignmentAndPipelessForms() {
    val t = tables("a | b | c\n:-- | :-: | --:\n1 | 2 | 3").single()
    assertEquals(listOf(TableAlign.LEFT, TableAlign.CENTER, TableAlign.RIGHT), t.align)
    assertEquals(listOf(listOf("1", "2", "3")), t.rows)
    val single = tables("| 하나 |\n|---|\n| 값 |").single()
    assertEquals(listOf("하나"), single.header)
    assertEquals(listOf(listOf("값")), single.rows)
  }

  @Test
  fun headerAndDelimiterCountsMustMatch() {
    val raw = "| a | b |\n|---|\n| 1 | 2 |"
    assertEquals(listOf(MessageSegment.Markdown(raw)), splitMessageSegments(raw))
  }

  @Test
  fun rowsArePaddedOrTruncatedAndEscapedPipesStay() {
    val t = tables("| a | b |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |\n| `x \\| y` | c\\|d |").single()
    assertEquals(listOf("1", ""), t.rows[0])
    assertEquals(listOf("1", "2"), t.rows[1])
    assertEquals(listOf("`x | y`", "c|d"), t.rows[2])
  }

  @Test
  fun tableInterruptsParagraphAndEndsAtBlocks() {
    val raw = "앞 문단\n| a | b |\n|---|---|\n| 1 | 2 |\n# 제목\n뒤"
    val s = splitMessageSegments(raw)
    assertEquals(MessageSegment.Markdown("앞 문단"), s[0])
    assertEquals(1, (s[1] as MessageSegment.Table).table.rows.size)
    assertEquals(MessageSegment.Markdown("# 제목\n뒤"), s[2])
    for (end in listOf("> 인용", "```", "- 목록", "1. 번호", "---", "")) {
      val t = tables("| a |\n|---|\n| 1 |\n$end\n끝").single()
      assertEquals(end, 1, t.rows.size)
    }
  }

  @Test
  fun tablesInsideFencesQuotesAndIndentedCodeStayText() {
    val fenced = "```markdown\n| a | b |\n|---|---|\n| 1 | 2 |\n```"
    assertEquals(listOf(MessageSegment.Markdown(fenced)), splitMessageSegments(fenced))
    val quoted = "> | a | b |\n> |---|---|\n> | 1 | 2 |"
    assertEquals(listOf(MessageSegment.Markdown(quoted)), splitMessageSegments(quoted))
    val indented = "글\n\n    | a | b |\n    |---|---|"
    assertEquals(listOf(MessageSegment.Markdown(indented)), splitMessageSegments(indented))
  }

  @Test
  fun openUiAndTablesCoexist() {
    val raw = "앞\n```openui-lang\nroot = Card(\"x\", [Callout(\"a\")])\n```\n| a | b |\n|---|---|\n| 1 | 2 |\n뒤 | 문장"
    val s = splitMessageSegments(raw)
    assertTrue(s[0] == MessageSegment.Markdown("앞"))
    assertTrue(s[1] is MessageSegment.OpenUi)
    val table = (s[2] as MessageSegment.Table).table
    // 빈 줄이 없으면 GFM처럼 다음 줄도 표 행이다.
    assertEquals(listOf(listOf("1", "2"), listOf("뒤", "문장")), table.rows)
  }

  @Test
  fun streamingPartialTableRendersArrivedRows() {
    val t = tables("| a | b |\n|---|---|\n| 1 | 2 |\n| 3").single()
    assertEquals(listOf(listOf("1", "2"), listOf("3", "")), t.rows)
    // 구분줄이 아직 안 왔으면 표가 아니다.
    assertTrue(tables("| a | b |\n|--").isEmpty())
  }

  @Test
  fun largeTablesReportCellCount() {
    // 64열·5,000칸 이하 및 2,000자 초과 칸은 원문 덤프 없이 네이티브 표로 전부 보존한다.
    val rows600 = (1..600).joinToString("\n") { "| $it | x | y |" }
    val source600 = "| a | b | c |\n|---|---|---|\n$rows600"
    val t600 = tables(source600).single()
    assertFalse(t600.oversized)
    assertEquals(600, t600.rows.size)
    val wide30 = tables("|" + (1..30).joinToString("|") { "c$it" } + "|\n|" + (1..30).joinToString("|") { "---" } + "|\n| x |").single()
    assertFalse(wide30.oversized)
    assertEquals(30, wide30.columnCount)
    val longCellText = "가".repeat(MarkdownTableLimits.MAX_CELL_CHARS + 500)
    val longCell = tables("| a |\n|---|\n| $longCellText |").single()
    assertFalse(longCell.oversized)
    assertEquals(longCellText, longCell.rows[0][0])

    // 극단 경계(64열 초과 또는 5,000칸 초과)만 oversized로 막고 원문을 보존한다.
    val rows2000 = (1..2000).joinToString("\n") { "| $it | x | y |" }
    val extremeCells = "| a | b | c |\n|---|---|---|\n$rows2000"
    val tExtreme = tables(extremeCells).single()
    assertTrue(tExtreme.oversized)
    assertTrue(tExtreme.rows.isEmpty())
    assertEquals(extremeCells, tExtreme.raw)

    val wide65 = tables("|" + (1..65).joinToString("|") { "c$it" } + "|\n|" + (1..65).joinToString("|") { "---" } + "|\n| x |").single()
    assertTrue(wide65.oversized)
    assertEquals(MarkdownTableLimits.MAX_COLUMNS, wide65.header.size)
  }

  @Test
  fun nestedEmphasisAndNestedBracketLinks() {
    val triple = parseInline("***굵은 기울임*** 그리고 **_혼합_** 그리고 **굵게 *안쪽* 굵게**")
    assertEquals("굵은 기울임 그리고 혼합 그리고 굵게 안쪽 굵게", triple.text)
    assertFalse(triple.text.contains('*'))
    assertFalse(triple.text.contains('_'))
    assertTrue(triple.spans.any { it.style == InlineStyle.BOLD && triple.text.substring(it.start, it.end) == "굵은 기울임" })
    assertTrue(triple.spans.any { it.style == InlineStyle.ITALIC && triple.text.substring(it.start, it.end) == "굵은 기울임" })

    val nested = parseInline("[바깥 [안쪽]](https://example.com/a) 및 [참고 [둘]][r]", mapOf("r" to "https://example.com/b"))
    assertEquals("바깥 [안쪽] 및 참고 [둘]", nested.text)
    assertEquals(listOf("https://example.com/a", "https://example.com/b"), nested.spans.filter { it.style == InlineStyle.LINK }.map { it.url })

    val pctMail = parseInline("메일 user%tag@example.com.")
    assertEquals(listOf("mailto:user%tag@example.com"), pctMail.spans.filter { it.style == InlineStyle.LINK }.map { it.url })
  }

  // ---- 인라인 서식

  @Test
  fun inlineFormatting() {
    val r = parseInline("**굵게** *기울임* `코드 *별*` ~~취소~~ [링크](https://x.y/) a * b * c \\*별\\*<br>줄")
    assertEquals("굵게 기울임 코드 *별* 취소 링크 a * b * c *별*\n줄", r.text)
    assertEquals(
      listOf(InlineStyle.BOLD, InlineStyle.ITALIC, InlineStyle.CODE, InlineStyle.STRIKE, InlineStyle.LINK),
      r.spans.map { it.style },
    )
    assertEquals("https://x.y/", r.spans[4].url)
    val bold = r.spans[0]
    assertEquals("굵게", r.text.substring(bold.start, bold.end))
    val code = r.spans[2]
    assertEquals("코드 *별*", r.text.substring(code.start, code.end))
  }

  @Test
  fun unmatchedMarksStayLiteral() {
    assertEquals("**열림만", parseInline("**열림만").text)
    assertEquals("`열림만", parseInline("`열림만").text)
    assertEquals("[글](열림", parseInline("[글](열림").text)
    assertEquals("snake_case_name", parseInline("snake_case_name").text)
  }

  // ---- keep-all

  @Test
  fun keepAllJoinsOnlyCjkNeighbours() {
    val r = keepAll(parseInline("**첫 진입** 11/20, ab-cd"))
    assertEquals("첫⁠ 진⁠입 11/20, ab-cd".replace("⁠ ", " "), r.text)
    assertFalse(r.text.contains("1⁠1"))
    val bold = r.spans.single()
    assertEquals("첫 진⁠입", r.text.substring(bold.start, bold.end))
    assertEquals(parseInline("plain ascii"), keepAll(parseInline("plain ascii")))
  }

  // ---- 칸 폭 배분

  @Test
  fun columnWidthsFollowAutoTableLayout() {
    // 다 들어가면 최대 폭
    assertArrayEquals(intArrayOf(50, 80), distributeColumnWidths(intArrayOf(20, 30), intArrayOf(50, 80), 200))
    // 최소 폭 합도 안 들어가면 최소 폭(가로 스크롤)
    assertArrayEquals(intArrayOf(120, 130), distributeColumnWidths(intArrayOf(120, 130), intArrayOf(300, 300), 200))
    // 사이: 최소 + 남는 폭을 (최대-최소) 비율로, 합은 정확히 자리 폭
    val w = distributeColumnWidths(intArrayOf(20, 40, 10), intArrayOf(120, 40, 410), 300)
    assertEquals(300, w.sum())
    assertEquals(40, w[1]) // 가변 폭이 없는 열은 그대로
    assertTrue(w[0] in 20..120 && w[2] in 10..410)
    assertTrue(w[2] > w[0])
    // 무한 자리면 최대 폭
    assertArrayEquals(intArrayOf(5, 9), distributeColumnWidths(intArrayOf(5, 9), intArrayOf(5, 9), 0))
  }
}
