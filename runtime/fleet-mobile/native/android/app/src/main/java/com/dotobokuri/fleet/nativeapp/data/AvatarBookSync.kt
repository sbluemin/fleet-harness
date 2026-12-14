package com.dotobokuri.fleet.nativeapp.data

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Runs at most one background `GET /api/v1/avatars` request per commodore list generation.
 * Delays, failures, and stale responses from superseded refreshes or prior sessions are
 * discarded without blocking list display or mutating session cookies.
 */
class AvatarBookSync(
  private val scope: CoroutineScope,
  private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
  private val fetch: (SavedConsole, Map<String, String>) -> Map<String, AvatarLook>,
) {
  private var currentSessionId: Long = 0L
  private var currentListGeneration: Long = 0L
  private var activeJob: Job? = null

  fun syncForList(
    sessionId: Long,
    listGeneration: Long,
    target: SavedConsole,
    cookiesSnapshot: Map<String, String>,
    onResult: (Map<String, AvatarLook>) -> Unit,
  ) {
    currentSessionId = sessionId
    currentListGeneration = listGeneration
    activeJob?.cancel()
    val frozenCookies = cookiesSnapshot.toMap()
    activeJob = scope.launch {
      val avatars = try {
        withContext(ioDispatcher) {
          fetch(target, frozenCookies)
        }
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Exception) {
        null
      }
      if (avatars != null && currentSessionId == sessionId && currentListGeneration == listGeneration) {
        onResult(avatars)
      }
    }
  }

  fun invalidate(sessionId: Long, listGeneration: Long) {
    currentSessionId = sessionId
    currentListGeneration = listGeneration
    activeJob?.cancel()
    activeJob = null
  }
}
