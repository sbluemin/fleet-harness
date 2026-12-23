package com.dotobokuri.fleet.nativeapp.objectives

import androidx.compose.runtime.compositionLocalOf
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import org.json.JSONObject

internal const val OBJECTIVE_MODES_LIMIT = 100

internal sealed interface ObjectiveModesFetchResult {
  data class Success(val modes: Map<String, String?>) : ObjectiveModesFetchResult
  data object Unsupported : ObjectiveModesFetchResult
  data object Failed : ObjectiveModesFetchResult
}

internal val LocalObjectiveReferenceModes = compositionLocalOf<ObjectiveReferenceModesStore?> { null }

/**
 * Per-console batching and caching store for `GET /api/v1/objectives/modes?objectiveId=...`,
 * matching `runtime/fleet-screen/features/objectives/client/reference-modes.ts`.
 *
 * Concurrency invariants:
 * - Batches requested IDs asynchronously in chunks of at most [OBJECTIVE_MODES_LIMIT] (100).
 * - Tracks an entry/generation identity and tri-state (`Unset` vs `Known`) per objective ID.
 * - Live WS `objectives:objective` events call [update] and immediately resolve to `Known`,
 *   preventing late HTTP `/modes` responses from overwriting live updates.
 * - WS reconnect calls [refresh], replacing every tracked entry with a fresh `Unset` generation
 *   so in-flight responses from prior generations are discarded.
 * - Old servers (HTTP 404) or transient failures fail silently without UI errors or tight-loop
 *   retries until the next reconnect [refresh].
 */
internal class ObjectiveReferenceModesStore(
  private val fetchModes: suspend (List<String>) -> ObjectiveModesFetchResult,
  private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Default),
  private val batchDelayMs: Long = 16L,
  private val ownsScope: Boolean = true,
) {
  private sealed interface ModeState {
    data object Unset : ModeState
    data class Known(val mode: String?) : ModeState
  }

  private class Entry(
    var refCount: Int = 0,
    var state: ModeState = ModeState.Unset,
  )

  private val lock = Any()
  private val entries = LinkedHashMap<String, Entry>()
  private val pending = LinkedHashSet<String>()
  private var unsupported = false
  private var cleared = false
  private var flushJob: Job? = null

  private val _modes = MutableStateFlow<Map<String, String?>>(emptyMap())
  val modes: StateFlow<Map<String, String?>> = _modes.asStateFlow()

  fun peek(objectiveId: String): String? = _modes.value[objectiveId]

  fun retain(objectiveId: String): () -> Unit {
    val id = objectiveId.trim()
    if (id.isEmpty()) return {}
    var released = false
    synchronized(lock) {
      if (cleared) return {}
      val existing = entries[id]
      if (existing != null) {
        existing.refCount += 1
      } else {
        val state = if (unsupported) ModeState.Known(null) else ModeState.Unset
        entries[id] = Entry(refCount = 1, state = state)
        if (!unsupported) {
          pending.add(id)
          scheduleFlushLocked()
        }
      }
    }
    return {
      if (!released) {
        released = true
        release(id)
      }
    }
  }

  private fun release(id: String) {
    synchronized(lock) {
      val entry = entries[id] ?: return
      entry.refCount -= 1
      if (entry.refCount <= 0) {
        entries.remove(id)
        pending.remove(id)
        if (_modes.value.containsKey(id)) {
          _modes.value = _modes.value - id
        }
      }
    }
  }

  /**
   * Authoritative live update (e.g. WS `objectives:objective` event or fresh `/state` snapshot).
   * Applies immediately to any currently tracked entry and prevents in-flight HTTP responses
   * from overwriting it.
   */
  fun update(objectiveId: String, mode: String?) {
    val id = objectiveId.trim()
    if (id.isEmpty()) return
    val normalized = mode?.trim()?.takeIf { it.isNotEmpty() }
    synchronized(lock) {
      if (cleared) return
      val entry = entries[id] ?: return
      entry.state = ModeState.Known(normalized)
      pending.remove(id)
      publishModeLocked(id, normalized)
    }
  }

  /**
   * Called on WS reconnect (`Opened` / `Ready`). Resets old-server unsupported state,
   * replaces every tracked entry with a fresh `Unset` generation so in-flight responses
   * from before the reconnect are ignored, and re-enqueues all tracked IDs.
   */
  fun refresh() {
    synchronized(lock) {
      if (cleared) return
      unsupported = false
      if (entries.isEmpty()) return
      pending.clear()
      val ids = entries.keys.toList()
      for (id in ids) {
        val old = entries[id] ?: continue
        entries[id] = Entry(refCount = old.refCount, state = ModeState.Unset)
        pending.add(id)
      }
      scheduleFlushLocked()
    }
  }

  fun clear() {
    val jobToCancel: Job?
    synchronized(lock) {
      cleared = true
      entries.clear()
      pending.clear()
      unsupported = false
      jobToCancel = flushJob
      flushJob = null
      _modes.value = emptyMap()
    }
    jobToCancel?.cancel()
    if (ownsScope) scope.cancel()
  }

  private fun publishModeLocked(id: String, mode: String?) {
    val current = _modes.value
    if (current[id] == mode && current.containsKey(id)) return
    val next = LinkedHashMap<String, String?>(current.size + 1)
    next.putAll(current)
    next[id] = mode
    _modes.value = next
  }

  private fun scheduleFlushLocked() {
    if (cleared || unsupported || pending.isEmpty()) return
    if (flushJob?.isActive == true) return
    flushJob = scope.launch {
      if (batchDelayMs > 0L) delay(batchDelayMs)
      drainPending()
    }
  }

  private suspend fun drainPending() {
    while (true) {
      val batch: List<Pair<String, Entry>> = synchronized(lock) {
        if (cleared || unsupported || pending.isEmpty()) {
          flushJob = null
          return
        }
        val chunk = ArrayList<Pair<String, Entry>>(minOf(pending.size, OBJECTIVE_MODES_LIMIT))
        val iterator = pending.iterator()
        while (iterator.hasNext() && chunk.size < OBJECTIVE_MODES_LIMIT) {
          val id = iterator.next()
          iterator.remove()
          val entry = entries[id]
          if (entry != null && entry.state is ModeState.Unset) {
            chunk.add(id to entry)
          }
        }
        chunk
      }
      if (batch.isEmpty()) continue
      val ids = batch.map { it.first }
      val result = try {
        fetchModes(ids)
      } catch (e: CancellationException) {
        throw e
      } catch (_: Throwable) {
        ObjectiveModesFetchResult.Failed
      }
      applyBatchResult(batch, result)
    }
  }

  private fun applyBatchResult(
    batch: List<Pair<String, Entry>>,
    result: ObjectiveModesFetchResult,
  ) {
    synchronized(lock) {
      if (cleared) return
      when (result) {
        is ObjectiveModesFetchResult.Success -> {
          var nextMap: LinkedHashMap<String, String?>? = null
          for ((id, captured) in batch) {
            val current = entries[id]
            if (current !== captured || captured.state !is ModeState.Unset) continue
            val mode = result.modes[id]?.trim()?.takeIf { it.isNotEmpty() }
            captured.state = ModeState.Known(mode)
            val base = nextMap ?: LinkedHashMap(_modes.value)
            base[id] = mode
            nextMap = base
          }
          if (nextMap != null) {
            _modes.value = nextMap
          }
        }
        ObjectiveModesFetchResult.Unsupported -> {
          val stillCurrent = batch.any { (id, captured) -> entries[id] === captured }
          if (!stillCurrent) return
          unsupported = true
          pending.clear()
          for ((id, captured) in batch) {
            if (entries[id] === captured && captured.state is ModeState.Unset) {
              captured.state = ModeState.Known(null)
            }
          }
          for (entry in entries.values) {
            if (entry.state is ModeState.Unset) {
              entry.state = ModeState.Known(null)
            }
          }
        }
        ObjectiveModesFetchResult.Failed -> {
          // Do not tight-loop retry; resolve captured entries as Known(null) until reconnect refresh().
          for ((id, captured) in batch) {
            if (entries[id] === captured && captured.state is ModeState.Unset) {
              captured.state = ModeState.Known(null)
            }
          }
        }
      }
    }
  }

  companion object {
    fun parseResponse(status: Int, body: ByteArray): ObjectiveModesFetchResult {
      if (status == 404) return ObjectiveModesFetchResult.Unsupported
      if (status !in 200..299) return ObjectiveModesFetchResult.Failed
      return try {
        val root = JSONObject(body.decodeToString(throwOnInvalidSequence = true))
        val obj = root.optJSONObject("modes") ?: return ObjectiveModesFetchResult.Failed
        val out = LinkedHashMap<String, String?>()
        val keys = obj.keys()
        while (keys.hasNext()) {
          val key = keys.next()
          val mode = if (obj.isNull(key)) {
            null
          } else {
            (obj.opt(key) as? String)?.trim()?.takeIf { it.isNotEmpty() }
          }
          out[key] = mode
        }
        ObjectiveModesFetchResult.Success(out)
      } catch (_: Throwable) {
        ObjectiveModesFetchResult.Failed
      }
    }
  }
}
