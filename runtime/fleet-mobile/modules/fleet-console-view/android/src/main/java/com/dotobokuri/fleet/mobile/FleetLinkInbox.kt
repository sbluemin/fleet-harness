package com.dotobokuri.fleet.mobile

import java.util.concurrent.atomic.AtomicReference

/**
 * Process-only one-shot handoff between the exported link activity and the native Console view.
 * Android never persists this object, so a process death deliberately drops an unconsumed credential.
 */
internal object FleetLinkInbox {
  const val MAX_INPUT_LENGTH = 4096
  private const val PREFIX = "fleet://join?code="

  private val pending = AtomicReference<String?>(null)
  private val receiver = AtomicReference<((String) -> Unit)?>(null)

  fun isCandidate(value: String?): Boolean = value != null &&
    value.length in 1..MAX_INPUT_LENGTH &&
    value.startsWith(PREFIX)

  fun offer(value: String) {
    if (!isCandidate(value)) return
    pending.set(value)
    drain()
  }

  /** Returns whether a pending link was handed to [next] during attach. */
  fun attach(next: (String) -> Unit): Boolean {
    receiver.set(next)
    return drain()
  }

  fun detach(next: (String) -> Unit) {
    receiver.compareAndSet(next, null)
  }

  internal fun consume(): String? = pending.getAndSet(null)

  private fun drain(): Boolean {
    val active = receiver.get() ?: return false
    val link = consume() ?: return false
    active(link)
    return true
  }
}

/**
 * Bounded cold-start deep-link queue held only until the embedded gateway starts, fails, or the
 * view detaches. Caps buffered raw links (which carry pairing tokens) at [maxEntries] (dropping
 * the oldest when full) and immediately clears all buffered links on detach or startup failure so
 * credentials never linger in memory.
 */
internal class PendingLinkQueue<T : Any>(
  val maxEntries: Int = DEFAULT_MAX_ENTRIES,
) {
  init {
    require(maxEntries > 0) { "maxEntries must be positive" }
  }

  private val queue = ArrayDeque<String>()
  private var target: T? = null
  private var closed = false
  private var detached = false

  @Synchronized
  fun beginRetry(): Boolean {
    if (!closed || detached) return false
    closed = false
    return true
  }

  /**
   * Returns the active gateway if already started; otherwise buffers [link] up to [maxEntries]
   * (evicting the oldest entry if full) and returns null. Dropped immediately if already closed.
   */
  @Synchronized
  fun enqueueOrTarget(link: String): T? {
    if (closed) return null
    target?.let { return it }
    while (queue.size >= maxEntries) {
      queue.removeFirst()
    }
    queue.addLast(link)
    return null
  }

  /**
   * Publishes [readyTarget] and drains all buffered links in FIFO order. Returns null if the queue
   * was already closed by detach or startup failure (leaving the queue empty).
   */
  @Synchronized
  fun activate(readyTarget: T): List<String>? {
    if (closed) {
      queue.clear()
      return null
    }
    target = readyTarget
    val drained = queue.toList()
    queue.clear()
    return drained
  }

  /** Clears buffered links on gateway startup failure and prevents further buffering. */
  @Synchronized
  fun onStartFailed() {
    closed = true
    target = null
    queue.clear()
  }

  /** Clears buffered links on view detach, returning any previously activated target. */
  @Synchronized
  fun onDetached(): T? {
    val previous = target
    detached = true
    closed = true
    target = null
    queue.clear()
    return previous
  }

  @Synchronized
  internal fun pendingCount(): Int = queue.size

  @Synchronized
  internal fun pendingSnapshot(): List<String> = queue.toList()

  companion object {
    const val DEFAULT_MAX_ENTRIES = 4
  }
}
