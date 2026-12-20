package com.dotobokuri.fleet.nativeapp.admiral

import org.json.JSONObject
import org.junit.Assert.assertEquals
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

    // Activity title with raw objective status suffix
    val objEvent = JSONObject()
      .put("kind", "objective_update")
      .put("title", "릴리스 준비 · done")
      .put("objectiveTitle", "릴리스 준비")
    assertEquals("릴리스 준비 · 완료", localizeActivityTitle(objEvent, ko = true))
    assertEquals("릴리스 준비 · Done", localizeActivityTitle(objEvent, ko = false))

    // Normal prose is never mangled.
    val prose = "모든 사령관에게 배포 점검을 맡겼어요."
    assertEquals(prose, localizeAdmiralText(prose, ko = true))
    assertEquals(prose, localizeAdmiralError(prose, ko = true))
  }
}
