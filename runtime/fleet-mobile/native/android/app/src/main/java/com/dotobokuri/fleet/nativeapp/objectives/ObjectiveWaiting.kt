package com.dotobokuri.fleet.nativeapp.objectives

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import org.json.JSONObject

/*
 * Objective details: who is waiting for input, and the last thing they wrote. Read-only — it never sends,
 * stores or streams. Waiting comes from the agent session list Home already reads
 * (`chatActive && attentionPending`), limited to this objective's commander (session id = objective id) and
 * its own members (session id = member id). The text comes from that speaker's saved chat history
 * (`GET /api/v1/agent/sessions/{id}/chat-history`): an unsettled ask first, else the latest unanswered text.
 */

/** The waiting participant of one objective. [role] is the member's board role; null for the commander or a blank role. */
internal data class ObjectiveWaitingSpeaker(val sessionId: String, val isCommander: Boolean, val role: String?)

internal data class ObjectiveWaitingQuestion(val speaker: ObjectiveWaitingSpeaker, val text: String?)

internal object ObjectiveWaitingRules {
  /** At most this many characters of the last message. */
  const val QUESTION_LIMIT = 280

  /**
   * The one waiting speaker of [objective], by Home's rule (`withWaitingSessions`, iOS the same): the commander
   * when it waits, otherwise the smallest waiting member id. Only this objective's commander (session id =
   * objective id) and its own members are matched, so sessions of other objectives or commodores in the list
   * never are; ids that are not canonical UUIDs are dropped before any history read. Empty or one element.
   */
  fun waitingSpeakers(objective: ObjectiveItem, sessions: List<AgentSessionSnapshot>): List<ObjectiveWaitingSpeaker> {
    val waiting = sessions.filter { it.chatActive && it.attentionPending }.mapTo(HashSet()) { it.sessionId }
    if (objective.id in waiting && canonicalId(objective.id) != null) {
      return listOf(ObjectiveWaitingSpeaker(objective.id, isCommander = true, role = null))
    }
    val member = objective.members
      .filter { it.id != objective.id && it.id in waiting && canonicalId(it.id) != null }
      .minByOrNull { it.id } ?: return emptyList()
    // The role is the label; an id is never shown in its place.
    return listOf(ObjectiveWaitingSpeaker(member.id, isCommander = false, role = member.role.trim().takeIf { it.isNotEmpty() }))
  }

  fun canonicalId(value: String): UUID? {
    val id = runCatching { UUID.fromString(value) }.getOrNull() ?: return null
    return id.takeIf { it.toString().equals(value, ignoreCase = true) }
  }

  /**
   * What the speaker is waiting on, from a chat-history body (`{ entries: [{ seq, event }] }`), the same
   * order as iOS `lastOpenAsk`:
   * 1. the last `ask` with no later `ask-settled` of the same id — its `questions[].question` joined by line,
   *    or its `plan` body;
   * 2. otherwise the last assistant text (`text`, or a `text-delta` run) after the last prompt. A later
   *    `dispatch`/`turn-inject` (the person or system spoke) or `cleared` means nothing is unanswered.
   * Older questions, settled asks and user or system messages never show; null leaves only the speaker.
   */
  fun lastMessage(rawBody: String): String? {
    val root = runCatching { JSONObject(rawBody) }.getOrNull() ?: return null
    val entries = root.optJSONArray("entries") ?: return null
    val events = (0 until entries.length()).mapNotNull { entries.optJSONObject(it)?.optJSONObject("event") }
    openAsk(events)?.let { return excerpt(it) }
    return lastText(events)?.let(::excerpt)
  }

  private fun openAsk(events: List<JSONObject>): String? {
    val settled = HashSet<String>()
    for (event in events.asReversed()) {
      val kind = event.optString("kind").trim()
      val id = event.optString("id", "")
      if (kind == "ask-settled") {
        settled.add(id)
        continue
      }
      if (kind != "ask" || id in settled) continue
      val questions = event.optJSONArray("questions")
      val text = if (questions != null && questions.length() > 0) {
        (0 until questions.length())
          .mapNotNull { questions.optJSONObject(it)?.optString("question", "")?.trim()?.takeIf(String::isNotEmpty) }
          .joinToString("\n")
      } else {
        event.optString("plan", "").trim()
      }
      return text.takeIf { it.isNotEmpty() }
    }
    return null
  }

  private fun lastText(events: List<JSONObject>): String? {
    var last: String? = null
    val delta = StringBuilder()
    fun flush() {
      if (delta.isNotBlank()) last = delta.toString()
      delta.setLength(0)
    }
    for (event in events) {
      when (event.optString("kind").trim()) {
        "text-delta" -> delta.append(event.optString("text", ""))
        "text" -> {
          delta.setLength(0)
          event.optString("text", "").takeIf { it.isNotBlank() }?.let { last = it }
        }
        "dispatch", "turn-inject", "cleared" -> {
          delta.setLength(0)
          last = null
        }
        else -> flush()
      }
    }
    flush()
    return last
  }

  fun excerpt(text: String): String? {
    val clean = text.trim().replace(Regex("\n{3,}"), "\n\n")
    if (clean.isEmpty()) return null
    return if (clean.length > QUESTION_LIMIT) clean.take(QUESTION_LIMIT).trimEnd() + "…" else clean
  }
}

private class ObjectiveWaitingStrings(korean: Boolean) {
  val waiting = if (korean) "입력 대기" else "Waiting for input"
  val commander = if (korean) "지휘관" else "Commander"
  val member = if (korean) "대원" else "Member"
  val answerInChat = if (korean) "대화에서 답하기" else "Answer in chat"
  val talk = if (korean) "사령관에게 말하기" else "Talk to the Commodore"
}

/**
 * Shown on objective details only while this objective's commander or a member is really waiting for input:
 * the one waiting speaker (commander first, else the smallest member id) and their open question or last message —
 * the role alone when there is none — and [onAnswerInChat] / [onTalk] actions when given.
 * Needs a valid full-access session; anything else, or no waiting speaker, draws nothing.
 */
@Composable
internal fun ObjectiveWaitingInfo(
  session: ConsoleSessionHandle,
  objective: ObjectiveItem,
  korean: Boolean,
  onTalk: (() -> Unit)?,
  onAnswerInChat: ((sessionId: String, isCommander: Boolean) -> Unit)? = null,
) {
  val strings = remember(korean) { ObjectiveWaitingStrings(korean) }
  val ids = remember(objective.id, objective.members) { (listOf(objective.id) + objective.members.map { it.id }).toSet() }
  // Keyed to this login and this objective: a console switch or another objective starts from nothing.
  var questions by remember(session.sessionKey, objective.id) { mutableStateOf<List<ObjectiveWaitingQuestion>>(emptyList()) }
  var revision by remember(session.sessionKey, objective.id) { mutableIntStateOf(0) }
  val allowed = session.isValid && session.accessGrade == ConsoleEntry.ACCESS_FULL

  val current by rememberUpdatedState(objective)
  DisposableEffect(session, ids, allowed) {
    val hub = if (allowed) session.conversationEvents else null
    val release = hub?.watchAgents(ids) { revision++ }
    val detach = session.onInvalidate { questions = emptyList() }
    onDispose {
      release?.invoke()
      detach()
    }
  }

  // Keyed on the participant ids, not the whole board item, so ordinary board updates do not re-read history.
  LaunchedEffect(session.sessionKey, ids, revision) {
    if (revision > 0) delay(180)
    if (!session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL) {
      questions = emptyList()
      return@LaunchedEffect
    }
    val sessions = attempt { ConsoleAgentSessions(session).getSessions() } ?: return@LaunchedEffect
    val speakers = ObjectiveWaitingRules.waitingSpeakers(current, sessions)
    val read = speakers.map { speaker -> ObjectiveWaitingQuestion(speaker, attempt { readLastMessage(session, speaker.sessionId) }) }
    if (session.isValid && currentCoroutineContext().isActive) questions = read
  }

  if (!allowed || questions.isEmpty()) return
  Column(
    Modifier
      .fillMaxWidth()
      .semantics { liveRegion = LiveRegionMode.Polite }
      .testTag("objective-waiting"),
    verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    for (question in questions) {
      val who = if (question.speaker.isCommander) strings.commander else question.speaker.role ?: strings.member
      Text(
        "${strings.waiting} · $who",
        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
        color = MaterialTheme.colorScheme.tertiary,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
      question.text?.let { text ->
        Text(
          text,
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 4,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.testTag("objective-waiting-question"),
        )
      }
    }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      val firstSpeaker = questions.firstOrNull()?.speaker
      if (onAnswerInChat != null && firstSpeaker != null) {
        Button(
          onClick = { onAnswerInChat(firstSpeaker.sessionId, firstSpeaker.isCommander) },
          modifier = Modifier.testTag("objective-waiting-answer-in-chat"),
        ) {
          Text(strings.answerInChat)
        }
      }
      if (onTalk != null) {
        TextButton(onClick = onTalk, modifier = Modifier.testTag("objective-waiting-talk")) { Text(strings.talk) }
      }
    }
  }
}

/** Reads the speaker's saved history; only an id already matched to this objective gets here. */
private suspend fun readLastMessage(session: ConsoleSessionHandle, sessionId: String): String? {
  val id = ObjectiveWaitingRules.canonicalId(sessionId) ?: return null
  val response = session.agentRead(AgentReadRoute.History(id))
  if (response.status != 200) return null
  return withContext(Dispatchers.Default) {
    ObjectiveWaitingRules.lastMessage(response.body.decodeToString(throwOnInvalidSequence = true))
  }
}

private suspend fun <T> attempt(block: suspend () -> T?): T? = try {
  block()
} catch (e: CancellationException) {
  throw e
} catch (_: Throwable) {
  null
}
