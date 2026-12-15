package com.dotobokuri.fleet.nativeapp

import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarInput
import com.dotobokuri.fleet.nativeapp.mongle.MongleFrameState
import com.dotobokuri.fleet.nativeapp.mongle.drawMongleFrames
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MongleFrameStateTest {
  private val initial = MongleAvatarInput(5, null)
  private val assigned = MongleAvatarInput(1, "cerulean")

  @Test fun aLateLookNeedsOneCorrectionButPoseChangesStayPausedWhenCovered() {
    val frames = MongleFrameState()
    frames.record(initial, 10, true)
    assertTrue(frames.canPrewarm(assigned))
    frames.record(assigned, 20, true)
    assertFalse(frames.canPrewarm(assigned))
    assertFalse(frames.canPrewarm(assigned.copy(state = "running", activity = "write")))
    assertTrue(frames.canPrewarm(assigned.copy(tone = "teal")))
    assertTrue(frames.canPrewarm(assigned.copy(lightBg = true)))
  }

  @Test fun failedSwapsNeverMarkAnAppearanceOrNewSurfaceAsPresented() {
    val frames = MongleFrameState()
    frames.record(initial, 10, true)
    frames.record(assigned, 20, false)
    frames.record(assigned, 30, false)
    assertEquals(10L, frames.lastSwapMs)
    assertTrue(frames.needsLook(assigned))
    assertFalse(frames.canPrewarm(assigned))
    frames.resume(47)
    assertEquals(47L, frames.idleSinceMs)
    assertEquals(10L, frames.lastSwapMs)
    assertTrue(frames.canPrewarm(assigned))
    frames.record(assigned, 60, true)
    assertFalse(frames.needsLook(assigned))
    frames.resetSurface()
    assertTrue(frames.needsLook(assigned))
    assertEquals(0L, frames.lastSwapMs)
  }

  @Test fun aNewAppearanceRearmsAFailedHiddenRowButNewActivityDoesNot() {
    val frames = MongleFrameState()
    repeat(2) { frames.record(initial, 10L, false) }
    frames.inputChanged(initial, initial.copy(activity = "read"))
    assertFalse(frames.canPrewarm(initial))
    frames.inputChanged(initial, assigned)
    assertTrue(frames.canPrewarm(assigned))
  }

  @Test fun visibleFirstThenRegularThenOneHiddenPerVsyncWithoutStaleQueuedWork() {
    val live = mutableListOf("closed1", "idle", "removed", "closed2", "new")
    val first = mutableSetOf("new", "closed1", "closed2")
    val rendered = mutableListOf<String>()
    val scratch = ArrayList<String>()
    fun pass(vsync: Boolean): Boolean {
      rendered.clear()
      return drawMongleFrames(live, scratch, vsync, attached = { it != "removed" },
        hidden = { it.startsWith("closed") }, first = { it in first }, canPrewarm = { it in first }) {
        rendered.add(it)
        first.remove(it)
      }
    }
    assertTrue(pass(false))
    assertEquals(listOf("new", "idle"), rendered)
    assertTrue(pass(true))
    assertEquals(listOf("idle", "new", "closed1"), rendered)
    assertTrue(scratch.isEmpty())
    live.clear()
    live += "nextSession"
    assertFalse(pass(true))
    assertEquals(listOf("nextSession"), rendered)
  }
}
