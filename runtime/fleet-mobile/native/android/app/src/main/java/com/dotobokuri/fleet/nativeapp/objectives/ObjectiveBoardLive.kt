package com.dotobokuri.fleet.nativeapp.objectives

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.conversation.AttentionHubSignal
import java.time.LocalDate
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import org.json.JSONObject

internal data class BoardQuestions(
  val byOwner: Map<String, List<BoardAsk>> = emptyMap(),
  val failures: Set<String> = emptySet(),
  val loaded: Boolean = false,
)

/** Subscribe only while browsing the board. A failed read isn't proof that an ask was answered. */
@Composable
internal fun rememberBoardQuestions(
  session: ConsoleSessionHandle,
  owners: List<String>,
  reload: Int,
): BoardQuestions {
  if (owners.isEmpty() || !session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL) {
    return BoardQuestions(loaded = true)
  }
  val hub = session.conversationEvents
  var questions by remember(session, owners) { mutableStateOf(BoardQuestions()) }
  var dirty by remember(session, owners, reload) { mutableStateOf(owners.toSet()) }
  var revision by remember(session, owners, reload) { mutableIntStateOf(0) }
  DisposableEffect(session, owners, reload) {
    val release = hub?.subscribeAttention { signal ->
      when (signal) {
        AttentionHubSignal.Ready -> dirty = owners.toSet()
        is AttentionHubSignal.CommodoreAsksChanged -> {
          if (signal.commodoreId !in owners) return@subscribeAttention
          dirty = dirty + signal.commodoreId
        }
        else -> return@subscribeAttention
      }
      revision++
    }
    onDispose { release?.invoke() }
  }
  LaunchedEffect(session, owners, reload, revision) {
    delay(80)
    val targets = dirty
    val results = withContext(Dispatchers.Default) {
      targets.chunked(ObjectivesBoardController.DEFAULT_MAX_CONCURRENCY).flatMap { batch ->
        batch.map { owner ->
          async {
            owner to try {
              val body = JSONObject().put("commodoreId", owner).toString().encodeToByteArray()
              val response = session.post(ConsoleRoute.COMMODORE_STATE, body)
              if (response.status == 200) parseBoardAsks(response.body.decodeToString(), owner) else null
            } catch (e: CancellationException) {
              throw e
            } catch (_: Exception) {
              null
            }
          }
        }.awaitAll()
      }
    }
    if (!session.isValid) return@LaunchedEffect
    dirty = dirty - targets
    questions = BoardQuestions(
      questions.byOwner + results.mapNotNull { (owner, asks) -> asks?.let { owner to it } },
      (questions.failures - targets) + results.filter { it.second == null }.map { it.first },
      loaded = true,
    )
  }
  return questions
}

@Composable
internal fun rememberBoardActivity(
  session: ConsoleSessionHandle,
  items: List<ObjectiveItem>,
  reload: Int,
): Map<String, AgentSessionSnapshot> {
  val ids = remember(items) { items.flatMap { item -> item.members.map { it.id } + item.id }.toSet() }
  if (ids.isEmpty() || !session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL) return emptyMap()
  var activity by remember(session) { mutableStateOf(emptyMap<String, AgentSessionSnapshot>()) }
  var revision by remember(session) { mutableIntStateOf(0) }
  DisposableEffect(session, ids) {
    val release = session.conversationEvents?.watchAgents(ids) { revision++ }
    onDispose { release?.invoke() }
  }
  LaunchedEffect(session, ids, reload, revision) {
    if (revision > 0) delay(180)
    try {
      val sessions = ConsoleAgentSessions(session).getSessions()
      if (session.isValid) activity = sessions.filter { it.sessionId in ids }.associateBy { it.sessionId }
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      // Keep the last confirmed state until the next agent event or manual refresh.
    }
  }
  return activity
}

@Composable
internal fun rememberBoardDate(): String {
  var today by remember { mutableStateOf(LocalDate.now()) }
  LaunchedEffect(Unit) {
    while (true) {
      delay(60_000)
      today = LocalDate.now()
    }
  }
  return today.toString()
}

internal data class FinishedRows(
  val items: List<ObjectiveItem> = emptyList(),
  val loading: Boolean = false,
  val failures: Int = 0,
)

@Composable
internal fun rememberFinished(
  session: ConsoleSessionHandle,
  owners: Set<String>,
  language: String,
  reload: Int,
): FinishedRows {
  if (owners.isEmpty() || !session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL) return FinishedRows()
  var result by remember(session, owners, language) { mutableStateOf(FinishedRows(loading = true)) }
  LaunchedEffect(session, owners, language, reload) {
    result = result.copy(loading = true)
    val rows = withContext(Dispatchers.Default) {
      owners.chunked(ObjectivesBoardController.DEFAULT_MAX_CONCURRENCY).flatMap { chunk ->
        chunk.map { id ->
          async {
            try {
              val body = ObjectivesResponseParser.buildStateRequestBody(id, language)
              val response = session.post(ConsoleRoute.OBJECTIVES_FINISHED, body)
              if (response.status == 200) ObjectivesResponseParser.parseFinished(response.body, id) else null
            } catch (e: CancellationException) {
              throw e
            } catch (_: Exception) {
              null
            }
          }
        }.awaitAll()
      }
    }
    if (session.isValid) {
      result = FinishedRows(
        items = rows.filterNotNull().flatten().distinctBy { it.id }.sortedByDescending { it.doneAt },
        failures = rows.count { it == null },
      )
    }
  }
  return result
}
