package com.dotobokuri.fleet.nativeapp.openui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 웹 openui-library.tsx·openui-actions.ts와 같은 동작 판정을 기기 없이 확인한다. */
class OpenUiActionsTest {
  private val objective = "objective:01234567-89ab-cdef-0123-456789abcdef"
  private val commodore = "commodore:01234567-89ab-cdef-0123-456789abcdef"

  private class Recorder {
    val sent = ArrayList<String>()
    val drafted = ArrayList<String>()
    val opened = ArrayList<String>()
    val external = ArrayList<String>()
  }

  private fun gate(
    rec: Recorder,
    final: Boolean = true,
    send: Boolean = true,
    draft: Boolean = true,
    accepts: (String) -> Boolean = { it == objective },
    sentKey: String? = null,
  ) = OpenUiActionGate(
    final = final,
    ports = OpenUiPorts(
      send = if (send) { m -> rec.sent.add(m) } else null,
      draft = if (draft) { m -> rec.drafted.add(m) } else null,
      canOpen = accepts,
      open = { rec.opened.add(it) },
    ),
    openExternal = { rec.external.add(it) },
    sentKey = sentKey,
  )

  // ---- 전송: 확정·포트·블록당 1회·문장 판정

  @Test
  fun sendHappensOncePerBlock() {
    val rec = Recorder()
    val g = gate(rec)
    assertTrue(g.send("c0.b0", "진행해 줘", OpenUiCompose.REPLY_MAX))
    assertEquals("c0.b0", g.sentKey)
    assertFalse(g.canSend)
    assertFalse(g.send("c0.b1", "다른 답", OpenUiCompose.REPLY_MAX))
    assertFalse(g.inputsEnabled)
    assertEquals(listOf("진행해 줘"), rec.sent)
    // 보존된 잠금으로 다시 만든 문지기도 잠겨 있다(스크롤 후 재구성).
    assertFalse(gate(rec, sentKey = "c0.b0").canSend)
  }

  @Test
  fun sendRequiresFinalPortAndSendableText() {
    val rec = Recorder()
    assertFalse(gate(rec, final = false).send("k", "진행", 200))
    assertFalse(gate(rec, send = false).send("k", "진행", 200))
    val g = gate(rec)
    assertFalse(g.send("k", "/clear", 200))
    assertFalse(g.send("k", "@누군가 확인", 200))
    assertFalse(g.send("k", "확인 @누군가", 200))
    assertFalse(g.send("k", "줄\n바꿈", 200))
    assertFalse(g.send("k", "가".repeat(201), 200))
    assertNull(g.sentKey) // 실패한 시도는 잠그지 않는다.
    assertTrue(g.send("k", "  앞뒤 공백  ", 200))
    assertEquals(listOf("앞뒤 공백"), rec.sent)
  }

  @Test
  fun draftFillsInputOnlyAndIgnoresSendLock() {
    val rec = Recorder()
    val g = gate(rec, sentKey = "already")
    assertTrue(g.draft("수정 후 보낼 말", OpenUiCompose.REPLY_MAX))
    assertTrue(g.draft("한 번 더", OpenUiCompose.REPLY_MAX))
    assertEquals(listOf("수정 후 보낼 말", "한 번 더"), rec.drafted)
    assertTrue(rec.sent.isEmpty())
    assertFalse(gate(rec, draft = false).draft("x", 200))
    assertFalse(gate(rec, final = false).draft("x", 200))
    assertFalse(g.draft("가".repeat(201), OpenUiCompose.REPLY_MAX))
    assertTrue(g.draft("가".repeat(480), OpenUiCompose.DRAFT_MAX))
  }

  @Test
  fun buttonEnabledMatchesWebDisabledRules() {
    val rec = Recorder()
    val g = gate(rec)
    assertTrue(g.buttonEnabled(OpenUiAction.Send("a")))
    assertTrue(g.buttonEnabled(OpenUiAction.Draft("a")))
    assertTrue(g.buttonEnabled(OpenUiAction.Open(objective, OpenUiTarget.Objective)))
    assertFalse(g.buttonEnabled(OpenUiAction.Open(commodore, OpenUiTarget.Commodore))) // 화면이 받지 않음
    assertFalse(g.buttonEnabled(OpenUiAction.Unavailable))
    assertFalse(g.buttonEnabled(OpenUiAction.Unsupported))
    val streaming = gate(rec, final = false)
    assertFalse(streaming.buttonEnabled(OpenUiAction.Send("a")))
    assertFalse(streaming.buttonEnabled(OpenUiAction.Open("https://github.com/o/r/pull/1", OpenUiTarget.Https("github.com"))))
    val noDraft = gate(rec, draft = false)
    assertFalse(noDraft.buttonEnabled(OpenUiAction.Draft("a")))
    assertFalse(noDraft.hasDraft)
  }

  // ---- 열기: 정식 https는 렌더러가 외부로, 내부 대상은 화면 포트로, 그 밖은 열 수 없음

  @Test
  fun openRoutesTargets() {
    val rec = Recorder()
    val g = gate(rec)
    assertEquals(OpenUiOpenRoute.EXTERNAL, g.route("https://github.com/o/r/pull/1"))
    assertEquals(OpenUiOpenRoute.INTERNAL, g.route(objective))
    assertEquals(OpenUiOpenRoute.UNAVAILABLE, g.route(commodore))
    assertEquals(OpenUiOpenRoute.UNAVAILABLE, g.route("mission:2"))
    assertEquals(OpenUiOpenRoute.UNAVAILABLE, g.route("javascript:alert(1)"))
    assertTrue(g.open("https://github.com/o/r/pull/1"))
    assertTrue(g.open(objective))
    assertFalse(g.open(commodore))
    assertFalse(g.open("http://github.com/"))
    assertEquals(listOf("https://github.com/o/r/pull/1"), rec.external)
    assertEquals(listOf(objective), rec.opened)
    // 흐르는 중에는 아무것도 열지 않는다.
    assertFalse(gate(rec, final = false).open("https://github.com/o/r/pull/1"))
    assertEquals(1, rec.external.size)
  }

  @Test
  fun canOpenFailureIsUnavailable() {
    val rec = Recorder()
    val g = gate(rec, accepts = { error("boom") })
    assertEquals(OpenUiOpenRoute.UNAVAILABLE, g.route(objective))
    assertFalse(g.open(objective))
  }

  @Test
  fun canonicalHttpsIsStrict() {
    val ok = listOf(
      "https://github.com/o/r/pull/1",
      "https://example.com/",
      "https://example.com/a?b=c&d=%2F#frag",
      "https://sub.example.co.kr/path/to;x=1",
    )
    for (url in ok) assertEquals(url, url.substringAfter("https://").substringBefore('/'), OpenUiText.canonicalHttps(url))
    val bad = listOf(
      "https://example.com", "https://Example.com/", "https://example.com:443/", "https://example.com:/",
      "https://user@example.com/", "https://127.0.0.1/", "https://localhost/", "https://example.com/a b",
      "https://example.com/%zz", "https://example.com/a/../b", "https://example.com/./a", "https://example.com/%2e%2E/a",
      "https://example.com/한글", "https://example.com/a'b", "https://example.com/<x>", "https://example.com/#a#b",
      "http://example.com/", "HTTPS://example.com/", "https://.example.com/", "https://example.com\\@evil.com/",
    )
    for (url in bad) assertNull(url, OpenUiText.canonicalHttps(url))
  }

  // ---- Form·Checklist 초안 구성(웹 composeDraft·composeChecklistDraft)

  @Test
  fun composeDraftSubstitutesOnceAndCleansValues() {
    val values = mapOf("pr" to "  #12\n줄 ", "mode" to "{pr} $&")
    assertEquals("#12 줄을 {pr} $& 방식", OpenUiCompose.composeDraft("{pr}을 {mode} 방식", values))
    assertEquals("x".repeat(80), OpenUiCompose.composeDraft("{a}", mapOf("a" to "x".repeat(100))))
    assertNull(OpenUiCompose.composeDraft("{a}", mapOf("a" to "   "))) // 빈 문장
    assertNull(OpenUiCompose.composeDraft("{a}", mapOf("a" to "/clear"))) // 명령 접두
    assertNull(OpenUiCompose.composeDraft("확인 {a}", mapOf("a" to "@누군가"))) // 끝 @멘션
    assertEquals("A 없음", OpenUiCompose.composeDraft("A {b}없음", mapOf("a" to "x")))
  }

  @Test
  fun composeChecklistDraftJoinsSelection() {
    assertEquals("선택: A, b-value", OpenUiCompose.composeChecklistDraft("선택: {selected}", listOf("A", "b-value")))
    assertNull(OpenUiCompose.composeChecklistDraft("선택: {selected}", emptyList()))
    assertNull(OpenUiCompose.composeChecklistDraft("선택: {selected}", listOf("  ", "\n")))
    assertEquals("선택: a b", OpenUiCompose.composeChecklistDraft("선택: {selected}", listOf(" a b ")))
  }

  @Test
  fun formAndChecklistStateFromParsedBlock() {
    val source = listOf(
      """root = Card("입력", [form, list])""",
      """form = Form([Input("pr", "PR", "번호"), Select("mode", "방식", ["병합", "대기"])], "{pr}을 {mode}", "보내기")""",
      """list = Checklist([CheckItem("항목 A", "a-value", true), CheckItem("항목 B")], "선택: {selected}", "전송")""",
    ).joinToString("\n")
    val card = (judgeOpenUi(source, true) as OpenUiVerdict.Render).card
    val form = card.children[0] as OpenUiNode.Form
    val initial = OpenUiCompose.initialFormValues(form)
    assertEquals(mapOf("pr" to "", "mode" to "병합"), initial)
    assertFalse(OpenUiCompose.formComplete(form, initial))
    val filled = initial + ("pr" to "42")
    assertTrue(OpenUiCompose.formComplete(form, filled))
    assertEquals("42을 병합", OpenUiCompose.composeDraft(form.template, filled))

    val list = card.children[1] as OpenUiNode.Checklist
    val checked = list.items.map { it.checked }
    assertEquals(listOf("a-value"), OpenUiCompose.checklistSelection(list, checked))
    assertEquals(listOf("a-value", "항목 B"), OpenUiCompose.checklistSelection(list, listOf(true, true)))
    assertEquals("선택: a-value, 항목 B", OpenUiCompose.composeChecklistDraft(list.template, listOf("a-value", "항목 B")))

    // 제출은 480자 한도로 블록당 1회, 초안은 입력만.
    val rec = Recorder()
    val g = gate(rec)
    assertTrue(g.draft("42을 병합", OpenUiCompose.DRAFT_MAX))
    assertTrue(g.send("c0.send", "42을 병합", OpenUiCompose.DRAFT_MAX))
    assertFalse(g.send("c1.send", "선택: a-value", OpenUiCompose.DRAFT_MAX))
    assertEquals(listOf("42을 병합"), rec.sent)
    assertEquals(listOf("42을 병합"), rec.drafted)
  }

  @Test
  fun entityAndButtonKeepRawTargetsForPorts() {
    val card = (judgeOpenUi(
      """root = Card("x", [EntityCard("$objective", "목표 A"), Button("사령관", @OpenUrl("$commodore")), Button("PR", @OpenUrl("https://github.com/o/r/pull/1"))])""",
      true,
    ) as OpenUiVerdict.Render).card
    val entity = card.children[0] as OpenUiNode.EntityCard
    assertEquals(objective, entity.raw)
    assertEquals(OpenUiTarget.Objective, entity.target)
    assertEquals(OpenUiAction.Open(commodore, OpenUiTarget.Commodore), (card.children[1] as OpenUiNode.Button).action)
    // 화면에 보일 기본 제목에는 UUID가 없다.
    assertEquals("사령관", OpenUiLabels.KO.targetTitle(OpenUiTarget.Commodore))
    assertEquals(OpenUiTarget.TaskForce, OpenUiText.target("taskforce:2c04c116-11b3-4e10-aec7-35d2f32cf7cd"))
    assertEquals("임무 #2", OpenUiLabels.KO.targetTitle(OpenUiTarget.Mission(2)))
    assertEquals("열 수 없음", OpenUiLabels.KO.targetTitle(null))
  }
}
