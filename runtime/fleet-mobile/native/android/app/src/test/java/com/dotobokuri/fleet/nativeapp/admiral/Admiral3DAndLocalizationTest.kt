package com.dotobokuri.fleet.nativeapp.admiral

import androidx.compose.ui.text.input.TextFieldValue
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreOutgoingReference
import com.dotobokuri.fleet.nativeapp.conversation.ReferenceCandidate
import com.dotobokuri.fleet.nativeapp.conversation.ReferenceCandidateKind
import com.dotobokuri.fleet.nativeapp.conversation.ReferenceDocument
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class Admiral3DAndLocalizationTest {
  @Test
  fun styleParseValidatesAndSyncsOnLiveStyleEvent() {
    val parsed = AdmiralStyle.parse(
      JSONObject()
        .put("tone", "cerulean")
        .put("hat", "flower_crown")
        .put("cape", "aurora")
        .put("trail", "rainbow"),
    )
    assertEquals(AdmiralStyle("cerulean", "flower_crown", "aurora", "rainbow"), parsed)

    val invalid = AdmiralStyle.parse(
      JSONObject()
        .put("tone", "unknown_tone")
        .put("hat", "pirate")
        .put("cape", "cloak")
        .put("trail", "fire"),
    )
    assertEquals(AdmiralStyle.DEFAULT, invalid)

    val initial = AdmiralState()
    val updated = initial.apply(
      JSONObject()
        .put("op", "style")
        .put(
          "style",
          JSONObject()
            .put("tone", "plum")
            .put("hat", "crown")
            .put("cape", "hero")
            .put("trail", "sakura"),
        ),
    )
    assertEquals(AdmiralStyle("plum", "crown", "hero", "sakura"), updated.style)
    assertEquals("plum", updated.tone)
  }

  @Test
  fun rigSupportsAllFourStatesFrozenAndIdleTricksWithoutImmediateRepeat() {
    val amberRgb = resolveAdmiralStarRgb("amber")
    assertEquals(1.0f, amberRgb[0], 0.001f)
    assertEquals(0.86f, amberRgb[1], 0.001f)
    assertEquals(0.22f, amberRgb[2], 0.001f)

    val out = AdmiralAnimRig()
    computeAdmiralRig(out, "working", "working", 1f, "think", "warn", 0f, frozen = true, AdmiralStarTrick.NONE, 0f)
    assertEquals(4, out.exprMode)
    computeAdmiralRig(out, "complete", "complete", 1f, null, "warn", 0f, frozen = true, AdmiralStarTrick.NONE, 0f)
    assertEquals(1, out.exprMode)
    assertTrue(out.fightPose > 0.5f)
    computeAdmiralRig(out, "attention", "attention", 1f, null, "coral", 0f, frozen = true, AdmiralStarTrick.NONE, 0f)
    assertEquals(3, out.exprMode)
    assertTrue(out.roll > 0f)

    // Deterministic trick scheduler: verify trick starts after interval, completes, and never repeats immediately.
    val ctrl = AdmiralRigController("idle", randomFloat = { 0f })
    ctrl.advance(frozen = false, nowMs = 1000L)
    assertEquals(AdmiralStarTrick.NONE, ctrl.activeTrick)
    ctrl.advance(frozen = false, nowMs = 1000L + ADMIRAL_TRICK_MIN_INTERVAL_MS)
    val firstTrick = ctrl.activeTrick
    assertNotEquals(AdmiralStarTrick.NONE, firstTrick)

    ctrl.advance(frozen = false, nowMs = 1000L + ADMIRAL_TRICK_MIN_INTERVAL_MS + firstTrick.durationMs)
    assertEquals(AdmiralStarTrick.NONE, ctrl.activeTrick)
    ctrl.advance(frozen = false, nowMs = 1000L + ADMIRAL_TRICK_MIN_INTERVAL_MS * 2 + firstTrick.durationMs)
    assertNotEquals(AdmiralStarTrick.NONE, ctrl.activeTrick)
    assertNotEquals(firstTrick, ctrl.activeTrick)

    // Frozen mode immediately cancels active trick.
    ctrl.advance(frozen = true, nowMs = 20_000L)
    assertEquals(AdmiralStarTrick.NONE, ctrl.activeTrick)
  }

  @Test
  fun localizesRawStatusAndErrorCodesWhilePreservingProse() {
    assertEquals("진행 중", objectiveStatusLabel("open", ko = true))
    assertEquals("완료", objectiveStatusLabel("done", ko = true))
    assertEquals("보관됨", objectiveStatusLabel("archived", ko = true))
    assertEquals("Open", objectiveStatusLabel("open", ko = false))
    assertEquals("Done", objectiveStatusLabel("done", ko = false))
    assertEquals("Archived", objectiveStatusLabel("archived", ko = false))

    val authKo = localizeAdmiralError("authentication-required", ko = true)
    assertTrue(authKo.contains("로그인"))
    val signedOutKo = localizeAdmiralError("agent_signed_out", ko = true)
    assertTrue(signedOutKo.contains("로그인"))
    val turnErrKo = localizeAdmiralError("admiral_turn_error", ko = true)
    assertTrue(turnErrKo.contains("오류"))
    assertEquals("Sign-in required. Check agent authentication in Console.", localizeAdmiralError("agent_signed_out", ko = false))

    for (code in listOf("admiral_wave_paused", "admiral_delivery_paused")) {
      assertNotEquals(code, localizeAdmiralText(code, ko = true))
      assertNotEquals(code, localizeAdmiralText(code, ko = false))
    }

    val pausedRoutine = com.dotobokuri.fleet.nativeapp.routines.RoutinesWire.decodeRoutine(
      JSONObject("""{"id":"r1","name":"Daily","task":"Check","schedule":{"kind":"daily","time":"09:00","days":[1]},"enabled":false,"pausedBy":"person","pausedOnPromotion":true,"createdAt":1,"updatedAt":2}"""),
    )
    assertEquals("r1", pausedRoutine?.id)
    assertEquals(false, pausedRoutine?.enabled)
    assertEquals("person", pausedRoutine?.pausedBy)

    // Normal prose is never mangled.
    val prose = "모든 사령관에게 배포 점검을 맡겼어요."
    assertEquals(prose, localizeAdmiralText(prose, ko = true))
    assertEquals(prose, localizeAdmiralError(prose, ko = true))
  }

  @Test
  fun keepsReportsAndPlanTalkOutOfChatAndFollowsCommandEvents() {
    val entries = JSONObject("""{"entries":[
      {"seq":1,"kind":"message","text":"hi"},{"seq":2,"kind":"message","planId":"p","text":"plan"},
      {"seq":3,"kind":"thinking","text":"..."},{"seq":4,"kind":"tool","name":"x","ok":false,"error":"invalid_request"},
      {"seq":5,"kind":"tool","name":"x","ok":false,"error":"chrome_disconnected","turnId":"t"},
      {"seq":6,"kind":"tool","name":"y","ok":false,"error":"chrome_disconnected","turnId":"t"},
      {"seq":7,"kind":"text","text":"report","reportDelegationIds":["d"]},{"seq":8,"kind":"text","planId":"p","text":"plan"},
      {"seq":9,"kind":"text","text":"answer"},{"seq":10,"kind":"result","outcome":"ok"}]}""").rows("entries")
    assertEquals(listOf(1L, 5L, 9L), chatEntries(entries).map { it.optLong("seq") })
    val delta = JSONObject("""{"kind":"text-delta","text":"a","turnId":"t"}""")
    assertEquals("a", AdmiralLive().delta(delta).chatText)
    assertEquals("", AdmiralLive().delta(JSONObject(delta.toString()).put("planId", "p")).chatText)

    // An older server sends none of these; full command must never be assumed.
    val old = AdmiralState().snapshot(JSONObject("{}"))
    assertFalse(old.fullCommand)
    assertTrue(old.approvals.isEmpty() && old.planning == null)
    val held = old.apply(JSONObject("""{"op":"approvals","approvals":[{"id":"a"}],"star":{"state":"attention"}}"""))
      .apply(JSONObject("""{"op":"plan","plan":{"id":"p"}}"""))
    assertEquals("a", held.approvals.single().str("id"))
    assertEquals("p", held.planning?.str("id"))
    assertEquals(null, held.apply(JSONObject("""{"op":"plan","plan":null}""")).planning)
  }

  @Test
  fun operationsWithWavesLeftAreNeverFinishedAndRetriesFollowTheirReplacement() {
    fun operation(task: String, vararg links: String) = Operation(JSONObject(task), links.map(::JSONObject))
    val waves = """"upcoming":[{"id":"s","goal":"g","why":"w","wave":2}]"""
    assertEquals(Section.ACTIVE, operation("""{"id":"o","status":"completed",$waves}""").section)
    val held = operation("""{"id":"o","status":"active",$waves,"hold":{"reason":"delegation_cancelled","at":1}}""")
    assertEquals(Section.ATTENTION, held.section)
    assertTrue(held.recallable)

    val first = """{"id":"a","status":"failed"}"""
    assertEquals(Section.ATTENTION, operation("""{"id":"o","status":"active"}""", first).section)
    assertEquals(Section.ACTIVE, operation("""{"id":"o","status":"active"}""", first, """{"id":"b","status":"working","retryOf":"a"}""").section)

    val rows = listOf("""{"id":"a","recoveredBy":"c"}""", """{"id":"b","retryOf":"a"}""", """{"id":"c","retryOf":"b"}""",
      """{"id":"d","recoveredBy":"e"}""", """{"id":"e"}""", """{"id":"f","excludedAt":1,"recoveredBy":"e"}""")
      .map(::JSONObject).associateBy { it.str("id") }
    fun status(id: String) = delegationStatus(rows.getValue(id), rows::get)
    assertEquals(listOf("recovered", "superseded", "excluded"), listOf("a", "d", "f").map(::status))
  }

  @Test
  fun operationMentionsReachTheConsoleByIdAndFallBackToTheirTitle() {
    fun row(id: String, title: String, status: String, at: Long, completedAt: Long? = null) = Operation(
      JSONObject().put("id", id).put("title", title).put("status", status).put("createdAt", at).putOpt("completedAt", completedAt), emptyList())
    val day = 86_400_000L
    val recent = mentionableOperations(listOf(
      row("done", "정산", "completed", 9, 2 * day), row("old", "옛 정산", "completed", 8, 1),
      row("a1", "결제 수정", "active", 1), row("a2", "결제 문구", "active", 2), row("ask", "영수증", "attention", 0)), 2 * day + 1)
    assertEquals(listOf("ask", "a2", "a1", "done"), recent.map { it.id })
    assertEquals(listOf("a2", "a1"), recent.mentionMatches("결제").map { it.id })

    val document = ReferenceDocument(TextFieldValue("\uFFFC \uFFFC 상태는?"), mapOf(
      0 to ReferenceCandidate("a1", "결제 수정", kind = ReferenceCandidateKind.OPERATION, emoji = "🧾"),
      2 to ReferenceCandidate("taskforce:t1", "출시반")))
    val (text, references) = document.serializeCommodoreMessage()
    val wire = admiralReferences(references)
    assertEquals("\uFFFC \uFFFC 상태는?", text)
    assertEquals(listOf("operation:a1", "taskforce:t1"),
      (0 until wire.length()).map { wire.getJSONObject(it).run { str("kind") + ":" + str("id") } })
    val (plainText, plainReferences) = document.serializeCommodoreMessage(operationsAsText = true)
    assertEquals("@결제 수정 \uFFFC 상태는?", plainText)
    assertEquals(listOf(CommodoreOutgoingReference.Commodore("taskforce:t1")), plainReferences)
  }

  @Test
  fun taskForceChipsReachTheServerAsTaskForces() {
    val rows = admiralReferences(listOf(CommodoreOutgoingReference.Commodore("c1"), CommodoreOutgoingReference.Commodore("taskforce:t1"),
      CommodoreOutgoingReference.PeerObjective("o1", "c1")))
    assertEquals(listOf("commodore:c1", "taskforce:t1", "peerObjective:o1"),
      (0 until rows.length()).map { rows.getJSONObject(it).run { str("kind") + ":" + str("id") } })
    assertEquals("already_retried:d2", refusalCode(JSONObject("""{"error":"already_retried","retriedBy":"d2"}""")))
    assertEquals("이미 다시 맡긴 위임이에요. (새 위임: d2)", localizeAdmiralError("already_retried:d2", ko = true))
  }

  @Test
  fun parsesFullPlanComputesFourKindProposalDiffAndEnforcesShipEditRules() {
    val raw = JSONObject(
      """{
        "id":"plan_1","rev":3,"name":"배포 점검","aim":"릴리스 전 최종 검증","due":"오늘 18시","win":"전체 테스트 통과",
        "ships":[
          {"id":"s1","commodoreId":"c1","goal":"API 점검","items":["회귀 테스트"],"why":"백엔드 담당","wave":1,"fallback":"롤백"},
          {"id":"s2","commodoreId":"c2","goal":"UI 점검","items":["모바일 확인"],"why":"프론트 담당","wave":1},
          {"id":"s3","taskforceId":"tf1","goal":"릴리스 조율","items":["공지 초안"],"why":"합동 대응","wave":2}
        ],
        "aside":[{"id":"s4","commodoreId":"c3","goal":"문서 정리","items":[],"why":"보류","wave":2}],
        "moves":[{"id":"m1","at":1000,"by":"person","text":""}],
        "proposal":{"id":"p1","options":[{"id":"o1","label":"2진 조정","detail":"순서 조정","ships":[
          {"id":"s1","commodoreId":"c1","goal":"API 점검","items":["회귀 테스트","부하 점검"],"why":"백엔드 담당","wave":1},
          {"id":"s3","taskforceId":"tf1","goal":"릴리스 조율","items":["공지 초안"],"why":"합동 대응","wave":1},
          {"id":"s5","commodoreId":"c4","goal":"보안 점검","items":["권한 확인"],"why":"보안 담당","wave":2}
        ]}]},
        "consults":[{"id":"q1","commodoreId":"c1","question":"범위?","status":"answered","at":1000,"approach":"A","fallback":"B","check":"C"}],
        "createdAt":100,"updatedAt":200
      }""",
    )
    val plan = AdmiralPlan.parse(raw)!!
    assertEquals("plan_1", plan.id)
    assertEquals(3, plan.rev)
    assertEquals("오늘 18시", plan.due)
    assertEquals("전체 테스트 통과", plan.win)
    assertEquals(3, plan.ships.size)
    assertEquals(1, plan.aside.size)
    assertEquals("taskforce:tf1", plan.ships[2].targetId)
    assertEquals("answered", plan.consults.single().status)

    val optionShips = plan.proposal!!.options.single().ships!!
    val diffs = computeOptionDiff(plan.ships, optionShips)
    assertEquals(
      listOf(PlanShipDiffKind.CHANGED, PlanShipDiffKind.DROPPED, PlanShipDiffKind.MOVED, PlanShipDiffKind.JOINED),
      diffs.map { it.kind },
    )
    assertEquals("임무가 바뀌어요", diffBadgeLabel(diffs[0], "민수", ko = true))
    assertEquals("이번에는 빠져요", diffBadgeLabel(diffs[1], "서연", ko = true))
    assertEquals("합동TF, 1진으로", diffBadgeLabel(diffs[2], "합동TF", ko = true))
    assertEquals("지훈 합류", diffBadgeLabel(diffs[3], "지훈", ko = true))

    // Ship edit enablement rules matching Console
    assertFalse(canSendShipEarlier(plan.ships[0]))
    assertTrue(canSendShipEarlier(plan.ships[2]))
    assertTrue(canSendShipLater(plan.ships[0], plan.ships))
    assertFalse(canSendShipLater(plan.ships[2], plan.ships))
    assertTrue(canDropShip(plan.ships))
    assertFalse(canDropShip(plan.ships.take(1)))
  }

  @Test
  fun enforcesLaunchRevConflictGuardObscurationGateAndWaitingStages() {
    val open = PlanLaunchGuard.open(rev = 2)
    assertTrue(open.canConfirmLaunch(shipsCount = 2, isPending = false, nowMs = 1000L))
    assertFalse(open.canConfirmLaunch(shipsCount = 0, isPending = false, nowMs = 1000L))

    // Live SSE rev drift updates seenRev, warns, and locks for 500ms without auto-relaunch.
    val drifted = open.onRevisionChanged(latestRev = 3, nowMs = 1000L)
    assertEquals(3, drifted.seenRev)
    assertTrue(drifted.changedWarning)
    assertFalse(drifted.canConfirmLaunch(shipsCount = 2, isPending = false, nowMs = 1499L))
    assertTrue(drifted.canConfirmLaunch(shipsCount = 2, isPending = false, nowMs = 1500L))

    // 409 plan_changed conflict updates seenRev and re-applies 500ms lock.
    val conflicted = drifted.onConflict(latestRev = 4, nowMs = 2000L)
    assertEquals(4, conflicted.seenRev)
    assertTrue(conflicted.changedWarning)
    assertFalse(conflicted.canConfirmLaunch(shipsCount = 2, isPending = false, nowMs = 2499L))
    assertTrue(conflicted.canConfirmLaunch(shipsCount = 2, isPending = false, nowMs = 2500L))

    // Inline pinned launch is hidden when keyboard is open or height < 440dp; scroll-end launch opens confirm sheet only in short landscape with IME closed.
    assertFalse(PlanLaunchGuard.canTriggerInlineLaunch(shipsCount = 2, isPending = false, imeVisible = true, availableHeightDp = 700f))
    assertFalse(PlanLaunchGuard.canTriggerInlineLaunch(shipsCount = 2, isPending = false, imeVisible = false, availableHeightDp = 400f))
    assertTrue(PlanLaunchGuard.canTriggerInlineLaunch(shipsCount = 2, isPending = false, imeVisible = false, availableHeightDp = 440f))
    assertTrue(PlanLaunchGuard.canShowScrollEndLaunch(shipsCount = 2, isPending = false, imeVisible = false, availableHeightDp = 400f))
    assertFalse(PlanLaunchGuard.canShowScrollEndLaunch(shipsCount = 2, isPending = false, imeVisible = true, availableHeightDp = 400f))
    assertFalse(PlanLaunchGuard.canShowScrollEndLaunch(shipsCount = 2, isPending = false, imeVisible = false, availableHeightDp = 440f))

    // 4-stage waiting projection including 60s waitingSlow
    val emptyPlan = AdmiralPlan(id = "p1", rev = 0)
    val thinking = computePlanDialogState(emptyPlan, AdmiralFeed(), isTurning = true, sending = false,
      planWaitingSince = 1000L, fallbackWaitStart = null, nowMs = 5000L, planError = null, crewCount = 1, ko = true)
    assertEquals(PlanWaitKind.THINKING, thinking.waiting?.kind)

    val shipPlan = emptyPlan.copy(ships = listOf(AdmiralPlanShip(id = "s1", commodoreId = "c1", goal = "g")))
    val briefing = computePlanDialogState(shipPlan, AdmiralFeed(), isTurning = true, sending = false,
      planWaitingSince = 1000L, fallbackWaitStart = null, nowMs = 5000L, planError = null, crewCount = 1, ko = true)
    assertEquals(PlanWaitKind.BRIEFING, briefing.waiting?.kind)

    val consultingPlan = shipPlan.copy(consults = listOf(AdmiralPlanConsult(id = "q1", commodoreId = "c1", status = "pending")))
    val consulting = computePlanDialogState(consultingPlan, AdmiralFeed(), isTurning = true, sending = false,
      planWaitingSince = 1000L, fallbackWaitStart = null, nowMs = 5000L, planError = null, crewCount = 1, ko = true)
    assertEquals(PlanWaitKind.CONSULTING, consulting.waiting?.kind)

    val slow = computePlanDialogState(shipPlan, AdmiralFeed(), isTurning = true, sending = false,
      planWaitingSince = 1000L, fallbackWaitStart = null, nowMs = 61_000L, planError = null, crewCount = 1, ko = true)
    assertEquals(PlanWaitKind.SLOW, slow.waiting?.kind)
  }

  @Test
  fun localizesPlanErrorsAndGuardsMonitoringReadOnlyWrites() {
    assertEquals("monitoring_read_only", checkPlanWriteAccess("monitoring"))
    assertNull(checkPlanWriteAccess("full"))

    assertEquals("방금 편성이 바뀌었어요. 바뀐 함대를 확인한 뒤 다시 개시해 주세요.", localizePlanError("plan_changed", ko = true))
    assertEquals("The fleet just changed. Review the updated ships, then launch again.", localizePlanError("plan_changed", ko = false))
    assertEquals("지난 제안이에요. 최신 제안을 확인하거나 직접 말씀해 주세요.", localizePlanError("proposal_expired", ko = true))
    assertEquals("떠날 배가 한 척도 없어요. 먼저 사령관을 편성해 주세요.", localizePlanError("plan_empty", ko = true))
    assertEquals("되돌릴 수 있는 변경이 없어요.", localizePlanError("nothing_to_undo", ko = true))
    assertEquals("이미 개시했거나 취소한 입안이에요.", localizePlanError("unknown_plan", ko = true))
    assertEquals("편성에서 변경된 배예요. 최신 편성을 확인해 주세요.", localizePlanError("ship_set_aside", ko = true))
    assertEquals("이미 되돌렸거나 없는 일지 항목이에요.", localizePlanError("unknown_move", ko = true))
    assertEquals("입력 내용이 너무 길어요. 조금 줄여서 다시 시도해 주세요.", localizePlanError("plan_text_too_long", ko = true))
    assertEquals("구성원이 없는 태스크포스에는 맡길 수 없어요.", localizePlanError("taskforce_empty", ko = true))
    assertEquals("대상을 찾을 수 없어요. 최신 함대 목록을 확인해 주세요.", localizePlanError("commodore_unavailable", ko = true))
    assertEquals("Target is unavailable. Check the latest fleet roster.", localizePlanError("unknown_taskforce", ko = false))
    assertEquals("읽기 전용 연결에서는 이 동작을 실행할 수 없어요.", localizePlanError("monitoring_read_only", ko = true))
  }

  @Test
  fun formatsStructuredDelegationFieldsHeadlinesAndPlanShipFields() {
    val full = JSONObject(
      """{
        "goal":"배포 확인\n- 체크 1\n- 체크 2",
        "context":"정식 릴리스 전 확인\n두 번째 줄",
        "personWords":"한국어 제목으로 보여 줘",
        "constraints":"기존 서버 호환 유지"
      }""",
    )
    assertEquals(
      listOf(
        "목표" to "배포 확인\n- 체크 1\n- 체크 2",
        "배경" to "정식 릴리스 전 확인\n두 번째 줄",
        "사람 원문" to "한국어 제목으로 보여 줘",
        "제약" to "기존 서버 호환 유지",
      ),
      delegationFieldSections(full, ko = true),
    )
    assertEquals(
      listOf("Goal", "Context", "Person's words", "Constraints"),
      delegationFieldSections(full, ko = false).map { it.first },
    )

    val requiredOnly = JSONObject("""{"goal":"필수 목표","context":"필수 배경","personWords":"  ","constraints":""}""")
    assertEquals(
      listOf("목표" to "필수 목표", "배경" to "필수 배경"),
      delegationFieldSections(requiredOnly, ko = true),
    )

    val malformed = JSONObject("""{"fields":["not","object"]}""")
    assertTrue(delegationFieldSections(malformed.optJSONObject("fields"), ko = true).isEmpty())
    val wrongTypes = JSONObject("""{"goal":123,"context":null}""")
    assertTrue(delegationFieldSections(wrongTypes, ko = true).isEmpty())

    assertEquals("할 일 첫 줄", delegationHeadline("# 목표\n다른 줄", JSONObject("""{"goal":"할 일 첫 줄\n- 세부"}""")))
    assertEquals("Ship it", delegationHeadline("# Goal\nShip it\n- detail"))
    assertEquals("출시 점검", delegationHeadline("# 목표\n출시 점검\n- 세부"))
    assertEquals("Inline title", delegationHeadline("Goal: Inline title\n- detail"))
    assertEquals("한 줄 제목", delegationHeadline("목표: 한 줄 제목\n- 세부"))
    assertEquals("예전 요청 첫 줄", delegationHeadline("예전 요청 첫 줄\n둘째 줄"))
    assertEquals("", delegationHeadline("  \n  "))

    val ship = AdmiralPlanShip.parse(
      JSONObject("""{"id":"s1","commodoreId":"c1","goal":"배 목표","items":["항목 1"],"personWords":"사람 원문\n둘째 줄","constraints":"제약 조건","why":"담당","wave":1}"""),
    )
    assertEquals("사람 원문\n둘째 줄", ship.personWords)
    assertEquals("제약 조건", ship.constraints)
    val changedShip = ship.copy(constraints = "바뀐 제약")
    assertEquals(listOf(PlanShipDiffKind.CHANGED), computeOptionDiff(listOf(ship), listOf(changedShip)).map { it.kind })
  }
}
