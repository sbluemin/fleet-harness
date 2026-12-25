package com.dotobokuri.fleet.nativeapp.mongle

/** Owned by one GL slot. Only a successful swap establishes the surface's current look. */
internal class MongleFrameState {
  private var submitted: MongleAvatarInput? = null
  private var failures = 0
  private var resized = false
  var lastSwapMs = 0L
    private set
  var idleSinceMs = 0L
    private set

  fun resetSurface() {
    submitted = null
    failures = 0
    resized = false
    lastSwapMs = 0L
    idleSinceMs = 0L
  }

  /** The next swap still fills a buffer of the old size, so it does not settle the look. */
  fun surfaceResized() {
    resetSurface()
    resized = true
  }

  fun inputChanged(previous: MongleAvatarInput, next: MongleAvatarInput) {
    if (!previous.hasSameLook(next)) failures = 0
  }

  private fun MongleAvatarInput.hasSameLook(other: MongleAvatarInput) =
    baseId == other.baseId && tone == other.tone && role == other.role && lightBg == other.lightBg

  fun needsLook(input: MongleAvatarInput): Boolean {
    val last = submitted ?: return true
    return !last.hasSameLook(input)
  }

  fun resume(nowMs: Long) {
    // Don't let an idle phase boundary masquerade as a successful submission.
    idleSinceMs = nowMs
    failures = 0
  }

  fun record(input: MongleAvatarInput, nowMs: Long, success: Boolean) {
    if (!success) {
      failures++
      return
    }
    if (resized) resized = false else submitted = input
    lastSwapMs = nowMs
    idleSinceMs = nowMs
    failures = 0
  }

  // Stop retrying a broken hidden surface; reveal, a new look or reattachment will rearm it.
  fun canPrewarm(input: MongleAvatarInput) = failures < 2 && needsLook(input)
}

/** Traverse the live registry rather than retaining a queue of slots past a session or surface change. */
internal inline fun <T : Any> drawMongleFrames(
  slots: Collection<T>,
  regular: MutableList<T>,
  allowPrewarm: Boolean,
  attached: (T) -> Boolean,
  hidden: (T) -> Boolean,
  first: (T) -> Boolean,
  canPrewarm: (T) -> Boolean,
  draw: (T) -> Unit,
): Boolean {
  var pending = false
  var warm: T? = null
  for (slot in slots) {
    if (!attached(slot)) continue
    if (hidden(slot)) {
      if (canPrewarm(slot)) {
        if (allowPrewarm && warm == null) warm = slot else pending = true
      }
    } else if (first(slot)) {
      draw(slot)
    } else {
      regular.add(slot)
    }
  }
  regular.forEach(draw)
  regular.clear()
  warm?.let {
    draw(it)
    if (canPrewarm(it)) pending = true
  }
  return pending
}
