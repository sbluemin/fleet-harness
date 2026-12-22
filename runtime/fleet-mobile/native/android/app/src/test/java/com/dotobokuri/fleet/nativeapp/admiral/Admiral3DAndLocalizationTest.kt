package com.dotobokuri.fleet.nativeapp.admiral

import com.dotobokuri.fleet.nativeapp.conversation.CommodoreOutgoingReference
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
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
  fun taskForceChipsReachTheServerAsTaskForces() {
    val rows = admiralReferences(listOf(CommodoreOutgoingReference.Commodore("c1"), CommodoreOutgoingReference.Commodore("taskforce:t1"),
      CommodoreOutgoingReference.PeerObjective("o1", "c1")))
    assertEquals(listOf("commodore:c1", "taskforce:t1", "peerObjective:o1"),
      (0 until rows.length()).map { rows.getJSONObject(it).run { str("kind") + ":" + str("id") } })
    assertEquals("already_retried:d2", refusalCode(JSONObject("""{"error":"already_retried","retriedBy":"d2"}""")))
    assertEquals("이미 다시 맡긴 위임이에요. (새 위임: d2)", localizeAdmiralError("already_retried:d2", ko = true))
  }
}
