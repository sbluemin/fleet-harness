package com.dotobokuri.fleet.mobile

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/**
 * Per-origin join serialization and cookie generation ledger wrapping [FleetCookieStore]
 * (mobile-internal-spec v1.1 §5.1 "자격의 순서: 줄 세우기와 쿠키 세대").
 *
 * Security invariants:
 * - Cookie name/attribute policy ([FleetCookiePolicy]) and TLS pinning ([CertificatePolicy]) remain untouched.
 * - [withOriginJoinLock] serializes `add`, `attach`, and `reopen` for the same remote origin while
 *   leaving different origins independent and never blocking relay responses behind a join.
 * - Every outbound request captures the origin's generation under `cookieLock`; response `Set-Cookie`
 *   application and failed-add snapshot rollbacks execute under the same `cookieLock` ONLY when the
 *   origin's generation still matches. Stale `Set-Cookie` headers are discarded without dropping the
 *   HTTP response itself.
 * - Lock order is strictly `joinLock` -> `cookieLock` (`cookieLock` is never held across network I/O).
 */
internal class OriginCookieLedger(
  private val store: FleetCookieStore,
) {
  private class OriginState {
    val joinLock = ReentrantLock(true)
    val cookieLock = ReentrantLock()
    var generation: Long = 0L
  }

  private val origins = ConcurrentHashMap<String, OriginState>()

  private fun stateFor(origin: String): OriginState =
    origins.computeIfAbsent(origin) { OriginState() }

  fun <T> withOriginJoinLock(origin: String, block: () -> T): T =
    stateFor(origin).joinLock.withLock(block)

  internal fun joinQueueLength(origin: String): Int =
    stateFor(origin).joinLock.queueLength

  fun currentGeneration(origin: String): Long {
    val state = stateFor(origin)
    return state.cookieLock.withLock { state.generation }
  }

  fun readRemoteWithGeneration(origin: String, port: Int): Pair<String?, Long> {
    val state = stateFor(origin)
    return state.cookieLock.withLock {
      store.readRemote(origin, port) to state.generation
    }
  }

  fun snapshotWithGeneration(origin: String, port: Int): Pair<FleetCookieSnapshot, Long> {
    val state = stateFor(origin)
    return state.cookieLock.withLock {
      store.snapshot(origin, port) to state.generation
    }
  }

  /**
   * Apply [setCookies] ONLY if the origin's generation still equals [expectedGeneration].
   * When [advanceGeneration] is true (a successful 2xx join that updated cookies), increments
   * the generation inside the same `cookieLock` immediately after persisting the cookies.
   *
   * Returns true if applied (or empty), false if discarded due to a newer generation.
   */
  fun applyIfGenerationMatches(
    origin: String,
    port: Int,
    expectedGeneration: Long,
    setCookies: List<String>,
    advanceGeneration: Boolean,
  ): Boolean {
    if (setCookies.isEmpty() && !advanceGeneration) return true
    val state = stateFor(origin)
    return state.cookieLock.withLock {
      if (state.generation != expectedGeneration) return@withLock false
      if (setCookies.isNotEmpty()) {
        store.applyRemoteAndAwait(origin, port, setCookies)
        if (advanceGeneration) {
          state.generation += 1L
        }
      }
      true
    }
  }

  /**
   * Roll back a failed add's cookies ONLY if the origin's generation still equals [expectedGeneration].
   * Returns true if restored, false if skipped because a newer join already committed.
   */
  fun restoreIfGenerationMatches(
    origin: String,
    port: Int,
    snapshot: FleetCookieSnapshot,
    expectedGeneration: Long,
  ): Boolean {
    val state = stateFor(origin)
    return state.cookieLock.withLock {
      if (state.generation != expectedGeneration) return@withLock false
      store.restoreAndAwait(origin, port, snapshot)
      true
    }
  }

  /** Clear cookies on forget and advance generation so in-flight responses cannot resurrect them. */
  fun clearAndAdvance(origin: String, port: Int) {
    val state = stateFor(origin)
    state.cookieLock.withLock {
      store.restoreAndAwait(origin, port, FleetCookieSnapshot(emptyMap()))
      state.generation += 1L
    }
  }
}
