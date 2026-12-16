package com.dotobokuri.fleet.nativeapp.openui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 사령관·지휘관·TF 공통 마크다운 본문 파서와 인라인 안전 규칙. */
class MarkdownBlocksTest {
  private fun p(text: String) = MdBlock.Paragraph(text)

  @Test
  fun headingsAtxAndSetext() {
    val blocks = parseMarkdownBlocks("# 하나\n###### 여섯 ##\n#해시태그\n제목\n===\n부제\n---")
    // "#해시태그"는 제목이 아니라 문단이고, 다음 줄과 함께 setext 제목이 된다(CommonMark).
    assertEquals(
      listOf(MdBlock.Heading(1, "하나"), MdBlock.Heading(6, "여섯"), MdBlock.Heading(1, "#해시태그 제목"), MdBlock.Heading(2, "부제")),
      blocks,
    )
  }

  @Test
  fun thematicBreaksAndNotBreaks() {
    assertEquals(listOf(p("앞"), MdBlock.Rule, p("뒤")), parseMarkdownBlocks("앞\n\n* * *\n\n뒤"))
    assertEquals(listOf(MdBlock.Rule), parseMarkdownBlocks("___"))
    assertTrue(isThematicBreak("- - -"))
    assertTrue(!isThematicBreak("--x"))
    assertTrue(!isThematicBreak("    ---"))
    // 긴 반복 줄도 선형으로 판정한다.
    assertTrue(!isThematicBreak("- ".repeat(50_000) + "x"))
  }

  @Test
  fun listsBulletsOrderedNestedAndTasks() {
    val blocks = parseMarkdownBlocks(
      listOf(
        "- 하나",
        "  - 중첩",
        "    1. 깊은 번호",
        "+ 다른 기호는 새 목록",
        "",
        "3. 셋부터",
        "4. 넷",
        "",
        "- [ ] 할 일",
        "- [x] 끝난 일",
      ).joinToString("\n"),
    )
    val first = blocks[0] as MdBlock.ListBlock
    assertEquals(false, first.ordered)
    val nested = first.items[0].blocks[1] as MdBlock.ListBlock
    assertEquals(p("중첩"), nested.items[0].blocks[0])
    val deep = nested.items[0].blocks[1] as MdBlock.ListBlock
    assertTrue(deep.ordered)
    val plus = blocks[1] as MdBlock.ListBlock
    assertEquals(p("다른 기호는 새 목록"), plus.items[0].blocks[0])
    val ordered = blocks[2] as MdBlock.ListBlock
    assertEquals(3, ordered.start)
    assertEquals(2, ordered.items.size)
    val tasks = blocks[3] as MdBlock.ListBlock
    assertEquals(listOf(false, true), tasks.items.map { it.task })
    assertEquals(p("할 일"), tasks.items[0].blocks[0])
  }

  @Test
  fun listItemLazyContinuationAndBoldNotList() {
    val blocks = parseMarkdownBlocks("- 첫 줄\n이어지는 줄\n\n**굵게** 시작 문단")
    val list = blocks[0] as MdBlock.ListBlock
    assertEquals(p("첫 줄\n이어지는 줄"), list.items[0].blocks[0])
    assertEquals(p("**굵게** 시작 문단"), blocks[1])
    // 번호 목록은 1로 시작할 때만 문단을 끊는다.
    assertEquals(listOf(p("2024년\n2. 이건 문단")), parseMarkdownBlocks("2024년\n2. 이건 문단"))
  }

  @Test
  fun quotesNestAndContinueLazily() {
    val blocks = parseMarkdownBlocks("> 인용\n이어짐\n> > 안쪽\n\n밖")
    val quote = blocks[0] as MdBlock.Quote
    assertEquals(p("인용\n이어짐"), quote.blocks[0])
    assertTrue(quote.blocks[1] is MdBlock.Quote)
    assertEquals(p("밖"), blocks[1])
    // 깊이 상한을 넘는 중첩은 글로 남는다(유실 없음).
    val deep = parseMarkdownBlocks(">".repeat(40) + " 끝")
    var node: MdBlock = deep.single()
    var levels = 0
    while (node is MdBlock.Quote) { levels++; node = node.blocks.single() }
    assertTrue(levels <= 9)
    assertTrue((node as MdBlock.Paragraph).text.endsWith("끝"))
  }

  @Test
  fun codeFencesKeepContentAndIndentedCode() {
    val blocks = parseMarkdownBlocks("```kotlin\n# 제목 아님\n- 목록 아님\n```\n\n    들여쓴 코드\n\n~~~\n열린 채 끝")
    assertEquals(MdBlock.Code("kotlin", "# 제목 아님\n- 목록 아님"), blocks[0])
    assertEquals(MdBlock.Code(null, "들여쓴 코드"), blocks[1])
    assertEquals(MdBlock.Code(null, "열린 채 끝"), blocks[2])
  }

  @Test
  fun everyLineOfTextSurvives() {
    val text = "문단\n> 인용\n- 목록\n## 제목\n<b>html은 글</b>"
    val blocks = parseMarkdownBlocks(text)
    val flat = blocks.toString()
    for (word in listOf("문단", "인용", "목록", "제목", "<b>html은 글</b>")) assertTrue(word, flat.contains(word))
  }

  // ---- 인라인 링크 안전·경계

  @Test
  fun onlySafeLinksGetUrls() {
    val r = parseInline("[좋음](https://github.com/o/r) [나쁨](javascript:alert(1)) [평문](http://x.y/) <https://a.b/c> 맨 https://c.d/e. ![그림](https://img.x/p.png)")
    val links = r.spans.filter { it.style == InlineStyle.LINK }
    // 웹 허용 범위(http·https·mailto)만. javascript:는 글만 남는다.
    assertEquals(listOf("https://github.com/o/r", "http://x.y/", "https://a.b/c", "https://c.d/e", "https://img.x/p.png"), links.map { it.url })
    assertTrue(r.text.contains("나쁨") && r.text.contains("평문"))
    assertTrue(!r.text.contains("javascript"))
    assertTrue(r.text.contains("https://c.d/e."))
    // 이미지는 불러오지 않고 대체 글을 링크로 둔다.
    assertTrue(r.text.endsWith("그림"))
    assertNull(safeLinkUrl("https://user@x.y/"))
    assertNull(safeLinkUrl("https://x.y/‮evil"))
    assertNull(safeLinkUrl("https://localhost/"))
    assertNull(safeLinkUrl("https://x.y\\@evil.com/"))
    assertNull(safeLinkUrl("ftp://x.y/"))
    assertNull(safeLinkUrl("mailto:a@b.co?subject=x"))
    assertEquals("mailto:me@example.com", safeLinkUrl("mailto:me@example.com"))
    // 웹(Marked 16)처럼 단어 경계를 요구하지 않는다. 인라인 코드 안은 링크가 아니다.
    val www = parseInline("참고 www.example.com/a, 그리고 `https://code.only/` 와 x-https://yes.link/ 가www.x.com")
    assertEquals(
      listOf("http://www.example.com/a", "https://yes.link/", "http://www.x.com"),
      www.spans.filter { it.style == InlineStyle.LINK }.map { it.url },
    )
    assertTrue(www.text.contains("www.example.com/a,"))
  }

  @Test
  fun brOnlyOutsideCodeAndUnderscoreRules() {
    assertEquals("a\nb `<br>` c", parseInline("a<br>b ``` `<br>` ``` c").text)
    assertEquals("코드 <br/> 그대로", parseInline("`코드 <br/> 그대로`").text)
    val u = parseInline("_기울임_ 그리고 snake_case_name 과 __굵게__")
    assertEquals("기울임 그리고 snake_case_name 과 굵게", u.text)
    assertEquals(listOf(InlineStyle.ITALIC, InlineStyle.BOLD), u.spans.map { it.style })
  }

  @Test
  fun deepNestingIsBounded() {
    val deep = "[".repeat(5_000) + "x" + "](https://a.b/)".repeat(5_000)
    val r = parseInline(deep)
    assertTrue(r.text.contains("x"))
    val stars = parseInline("**".repeat(20_000))
    assertEquals("*".repeat(40_000), stars.text)
  }

  // ---- 마지막 보완: 맨 이메일·단일 물결·참조형 링크·frontmatter (Marked 16.4.2 오라클 결과와 같게)

  private fun links(text: String, refs: Map<String, String> = emptyMap()) =
    parseInline(text, refs).spans.filter { it.style == InlineStyle.LINK }.map { it.url }

  @Test
  fun bareEmailSingleAddress() {
    assertEquals(listOf("mailto:me@example.com"), links("메일 me@example.com 끝"))
    assertEquals(listOf("mailto:x-me@example.com"), links("x-me@example.com"))
    assertEquals(listOf("mailto:me@example.com"), links("me@example.com."))
    assertEquals(listOf("mailto:me@x.com"), links("가me@x.com 끝"))
    assertEquals(emptyList<String?>(), links("me@ex-"))
    assertEquals(emptyList<String?>(), links("a.b@c.d_"))
    assertEquals(emptyList<String?>(), links("`me@example.com`"))
    assertEquals(emptyList<String?>(), links("확인 @누군가"))
    assertEquals(listOf("mailto:me@x.com"), links("<me@x.com>"))
  }

  @Test
  fun singleTildeStrikeMatchesWeb() {
    fun strikes(text: String): List<String> {
      val r = parseInline(text)
      return r.spans.filter { it.style == InlineStyle.STRIKE }.map { r.text.substring(it.start, it.end) }
    }
    assertEquals(listOf("취소", "이중"), strikes("~취소~ 그리고 ~~이중~~"))
    assertEquals(listOf("b"), strikes("a ~b~ c"))
    // 웹도 범위 표기를 취소선으로 읽는다(그대로 맞춤 — 보고된 위험).
    assertEquals(listOf("3일, 5"), strikes("1~3일, 5~7일"))
    assertEquals(emptyList<String>(), strikes("~3분 ~ 5분"))
    assertEquals(emptyList<String>(), strikes("약~3분"))
    assertEquals(listOf("https://a.b/"), links("~https://a.b/~"))
  }

  @Test
  fun referenceLinks() {
    val doc = parseMarkdownDocument("[글][r] 그리고 [R] 그리고 [빈][] 그리고 [없음]\n\n[r]: https://r.example/x \"제목\"\n[빈]: <https://e.example/>")
    assertEquals(mapOf("r" to "https://r.example/x", "빈" to "https://e.example/"), doc.refs)
    assertEquals(listOf(MdBlock.Paragraph("[글][r] 그리고 [R] 그리고 [빈][] 그리고 [없음]")), doc.blocks)
    val r = parseInline((doc.blocks[0] as MdBlock.Paragraph).text, doc.refs)
    assertEquals("글 그리고 R 그리고 빈 그리고 [없음]", r.text)
    assertEquals(listOf("https://r.example/x", "https://r.example/x", "https://e.example/"), r.spans.map { it.url })
    // 안전하지 않은 주소의 정의는 숨기되 링크로 만들지 않는다(웹은 href를 정제로 지운다).
    val bad = parseMarkdownDocument("[글][]\n\n[글]: javascript:alert(1)")
    assertEquals(emptyList<String?>(), links((bad.blocks[0] as MdBlock.Paragraph).text, bad.refs))
    // 문단 중간의 정의 모양·따옴표 없는 제목은 글이다.
    assertEquals(listOf(MdBlock.Paragraph("단락\n[x]: https://d.e/")), parseMarkdownBlocks("단락\n[x]: https://d.e/"))
    assertEquals(listOf(MdBlock.Paragraph("[참고]: 아래 내용")), parseMarkdownBlocks("[참고]: 아래 내용"))
    // 코드 안·이미 링크인 글은 다시 해석하지 않는다.
    assertEquals(emptyList<String?>(), links("`[r]`", mapOf("r" to "https://r.example/")))
    assertEquals(listOf("https://c.d"), links("[https://a.b](https://c.d)"))
    assertEquals(listOf("https://c.d"), links("[me@x.com www.y.com](https://c.d)"))
  }

  @Test
  fun frontmatterOnlyAtStartWithValidEntries() {
    val s = splitMessageSegments("---\ntitle: 제목\nowner: 나\ntags:\n  - a\n  - b\n---\n본문")
    assertEquals(
      MessageSegment.Frontmatter(listOf(FrontmatterEntry("title", "제목"), FrontmatterEntry("owner", "나"), FrontmatterEntry("tags", "- a - b"))),
      s[0],
    )
    assertEquals(MessageSegment.Markdown("본문"), s[1])
    // 구분선으로 시작하는 일반 글은 메타데이터가 아니다(원문 보존 — 웹은 이 경우 본문을 잃는다).
    for (raw in listOf("---\n\n본문\n---\n뒤", "---\n문장입니다\n---", "---\ntitle: 닫힘 없음", "앞\n---\na: b\n---", "----\na: b\n----")) {
      assertEquals(raw, listOf(MessageSegment.Markdown(raw)), splitMessageSegments(raw))
    }
    // 메타데이터 뒤의 표·OpenUI도 그대로 나뉜다.
    val mixed = splitMessageSegments("---\na: b\n---\n| x |\n|---|\n| 1 |")
    assertTrue(mixed[0] is MessageSegment.Frontmatter && mixed[1] is MessageSegment.Table)
  }

  @Test
  fun nestedTablesInsideQuotesAndLists() {
    val quoted = parseMarkdownBlocks("> 인용 머리\n>\n> | A | B |\n> |---|---|\n> | 1 | 2 |")
    val q = quoted.single() as MdBlock.Quote
    assertTrue(q.blocks[1] is MdBlock.Table)
    val qt = (q.blocks[1] as MdBlock.Table).table
    assertEquals(listOf("A", "B"), qt.header)
    assertEquals(listOf(listOf("1", "2")), qt.rows)

    val listed = parseMarkdownBlocks("- 항목\n\n  | X | Y |\n  |---|---|\n  | 3 | 4 |")
    val list = listed.single() as MdBlock.ListBlock
    assertTrue(list.items[0].blocks[1] is MdBlock.Table)
    assertEquals(listOf(listOf("3", "4")), (list.items[0].blocks[1] as MdBlock.Table).table.rows)
  }

  @Test
  fun messageWideMultiLineRefsAndMermaidStreamingDeferral() {
    val raw = "| 항목 |\n|---|\n| [문서][doc] |\n\n[doc]:\n  https://example.com/docs\n  \"설명\"\n[pic]: /api/v1/assets/chart.png"
    val refs = extractReferenceDefinitions(raw)
    assertEquals("https://example.com/docs", refs["doc"])
    assertEquals("/api/v1/assets/chart.png", refs["pic"])
    val pieces = splitParagraphImages("앞 ![차트][pic] 뒤", refs)
    assertEquals(
      listOf(ParagraphPiece.Text("앞"), ParagraphPiece.Image("차트", "/api/v1/assets/chart.png"), ParagraphPiece.Text("뒤")),
      pieces,
    )

    // 스트리밍 중 닫히지 않은 mermaid 펜스는 코드 블록으로 보류하고, 확정 또는 닫히면 Mermaid 블록이 된다.
    val unclosed = "```mermaid\nflowchart TD\nA --> B"
    assertTrue(parseMarkdownBlocks(unclosed, streaming = true).single() is MdBlock.Code)
    assertTrue(parseMarkdownBlocks(unclosed, streaming = false).single() is MdBlock.Mermaid)
    assertTrue(parseMarkdownBlocks("$unclosed\n```", streaming = true).single() is MdBlock.Mermaid)
  }

  @Test
  fun rawHtmlRemainsPlainText() {
    val html = "<script>alert(1)</script> <img src=x onerror=alert(1)> <form><iframe src='https://evil.test'></iframe></form> 줄<br/>바꿈"
    val parsed = parseInline(html)
    assertTrue(parsed.text.contains("<script>alert(1)</script>"))
    assertTrue(parsed.text.contains("<img src=x onerror=alert(1)>"))
    assertTrue(parsed.text.contains("<form><iframe"))
    assertTrue(parsed.text.endsWith("줄\n바꿈"))
    assertTrue(parsed.spans.isEmpty())
  }
}
