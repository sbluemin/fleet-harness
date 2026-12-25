package com.dotobokuri.fleet.nativeapp.admiral

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
import org.json.JSONObject
import com.dotobokuri.fleet.nativeapp.attention.*
import org.json.JSONArray

internal val staleAsks = setOf("ask_withdrawn", "ask_already_answered", "unknown_ask", "unknown_delegation")

internal data class AskKey(val delegationId: String, val askId: String)

internal data class AdmiralAsk(
  val key: AskKey,
  val owner: String,
  val alias: String,
  val room: String,
  val payload: AttentionRequest.Payload.Ask,
  val objectiveTitle: String?,
  val objectiveExecutionMode: String? = null,
) {
  val request = AttentionRequest(key.askId, owner, payload)
  val target get() = if (owner.isBlank() && room.isNotEmpty()) TASKFORCE + room else owner
  val quick get() = payload.questions.singleOrNull()?.takeIf { !it.multiSelect && it.options.size in 2..3 }

  fun answerBody(decision: AttentionDecision): JSONObject? {
    if (decision !is AttentionDecision.Answers || !request.accepts(decision, System.currentTimeMillis())) return null
    val answers = JSONArray()
    for (answer in decision.answers) {
      answers.put(JSONObject().put("questionId", answer.questionId)
        .put("selectedOptionIds", JSONArray(answer.selectedOptionIds)).put("text", answer.text))
    }
    return JSONObject().put("delegationId", key.delegationId).put("askId", key.askId).put("answers", answers)
  }
}

internal fun collectAsks(rows: Collection<JSONObject>): List<AdmiralAsk> = buildList {
  for (row in rows) {
    if (row.has("excludedAt")) continue
    for (ask in row.rows("openAsks")) {
      val key = AskKey(row.str("id"), ask.str("id"))
      val questions = ask.rows("questions").map { question ->
        AttentionQuestion(
          question.str("id"), question.str("header"), question.str("text"),
          question.rows("options").map { option ->
            AttentionQuestion.Option(option.str("id"), option.str("label"), option.str("description"))
          }, question.optBoolean("multiSelect"),
        )
      }
      if (key.askId.isBlank() || key.delegationId.isBlank() || questions.isEmpty()) continue
      val objectiveId = ask.str("objectiveId").ifBlank { row.str("objectiveId") }.ifBlank { null }
      val matchedGoal = row.rows("objectives").firstOrNull { it.str("objectiveId") == objectiveId }
      val title = matchedGoal?.str("title")?.ifBlank { null }
        ?: row.str("objectiveTitle").takeIf { it.isNotBlank() && row.str("objectiveId") == objectiveId }
      val executionMode = matchedGoal?.str("executionMode")?.ifBlank { null }
        ?: row.str("objectiveExecutionMode").takeIf { it.isNotBlank() && row.str("objectiveId") == objectiveId }
      add(AdmiralAsk(
        key, ask.str("commodoreId").ifBlank { row.str("commodoreId") },
        ask.str("commodoreAlias").ifBlank { row.str("commodoreAlias") },
        ask.str("taskforceId").ifBlank { row.str("taskforceId") },
        AttentionRequest.Payload.Ask(ask.str("reason"), questions, objectiveId), title, executionMode,
      ))
    }
  }
}.distinctBy { it.key }

@Composable
internal fun DecisionDock(nav: AdmiralNavigation, compact: Boolean, open: (AskKey) -> Unit) {
  val store = nav.store
  val asks = store.asks
  if (asks.isEmpty()) return
  var current by remember(store) { mutableStateOf<AskKey?>(null) }
  val index = asks.indexOfFirst { it.key == current }.coerceAtLeast(0)
  val ask = asks[index]
  val ko = isAppKorean()
  Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.secondaryContainer,
    contentColor = MaterialTheme.colorScheme.onSecondaryContainer) {
    Column(Modifier.padding(horizontal = 12.dp)) {
      Row(Modifier.fillMaxWidth().clickable(onClickLabel = ko.word("결정 열기", "Review decisions")) { open(ask.key) }.heightIn(min = 48.dp).padding(vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        CrewAvatar(nav, ask.target, ask.alias, 28.dp)
        Column(Modifier.weight(1f)) {
          if (!compact) Text(ko.word("결정 ${asks.size}건", "Decisions · ${asks.size}") + "  ·  " + ask.alias,
            style = MaterialTheme.typography.labelSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
          Text(ask.payload.questions.first().text, maxLines = if (compact) 1 else 2,
            style = MaterialTheme.typography.bodyMedium, overflow = TextOverflow.Ellipsis)
        }
        if (compact) Icon(Icons.Rounded.ExpandLess, null)
        else if (asks.size > 1) Stepper(index, asks.size, ko.word("이전 결정", "Previous decision"), ko.word("다음 결정", "Next decision")) {
          current = asks[it].key
        } else Icon(Icons.Rounded.ExpandLess, null)
      }
      if (!compact) key(ask) { QuickAnswers(store, ask) }
    }
  }
}

@Composable
private fun QuickAnswers(store: AdmiralStore, ask: AdmiralAsk) {
  val question = ask.quick ?: return
  // The first choice starts where the question text does.
  Row(Modifier.horizontalScroll(rememberScrollState()).padding(start = 36.dp, bottom = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
    question.options.forEach { option ->
      OutlinedButton(colors = ButtonDefaults.outlinedButtonColors(contentColor = LocalContentColor.current), enabled = store.pending == null, onClick = {
        store.answer(ask, AttentionDecision.Answers(listOf(AttentionAnswer(question.id, listOf(option.id), ""))))
      }) { Text(option.label) }
    }
  }
}

@Composable
internal fun DecisionSheet(nav: AdmiralNavigation, selected: AskKey, choose: (AskKey) -> Unit, close: () -> Unit) {
  val store = nav.store
  val asks = store.asks
  val drafts = remember(store) { mutableMapOf<AdmiralAsk, QuestionDraft>() }
  SideEffect { drafts.keys.retainAll(asks.toSet()) }
  val index = asks.indexOfFirst { it.key == selected }
  val ask = asks.getOrNull(index)
  if (ask == null) {
    // Never silently substitute a different pending decision under the person's finger.
    LaunchedEffect(selected) { close() }
    return
  }
  val ko = isAppKorean()
  AdmiralSheet(ko.word("결정", "Decisions"), store, close) {
    item {
      Column {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
          TextButton(onClick = {
            close()
            if (ask.owner.startsWith(TASKFORCE)) nav.taskforce(ask.room) else nav.commodore(ask.owner)
          }, modifier = Modifier.weight(1f)) {
            CrewAvatar(nav, ask.target, ask.alias, 26.dp)
            Text(ask.alias, Modifier.padding(start = 8.dp), color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
          }
          IconButton(enabled = index > 0, onClick = { choose(asks[index - 1].key) }) {
            Icon(Icons.Rounded.ChevronLeft, ko.word("이전 결정", "Previous decision"))
          }
          Text("${index + 1} / ${asks.size}", style = MaterialTheme.typography.labelLarge)
          IconButton(enabled = index < asks.lastIndex, onClick = { choose(asks[index + 1].key) }) {
            Icon(Icons.Rounded.ChevronRight, ko.word("다음 결정", "Next decision"))
          }
        }
        if (ask.room.isNotEmpty()) TextButton(onClick = { close(); nav.taskforce(ask.room) }) {
          Text(ko.word("태스크포스 열기", "Open TaskForce"))
        }
        ask.payload.objectiveId?.let { id ->
          val askObjIsSwarm = com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
            objectiveId = id,
            explicitMode = ask.objectiveExecutionMode,
            knownMode = store.state.objective(id)?.row?.str("executionMode")?.ifEmpty { null },
          )
          TextButton(onClick = { close(); nav.objective(ask.owner, id) }) {
            com.dotobokuri.fleet.nativeapp.objectives.SwarmTitleText(
              title = ask.objectiveTitle ?: ko.word("목표 보기", "Open objective"),
              isSwarm = askObjIsSwarm,
              korean = ko,
            )
          }
        }
      }
    }
    item {
      key(ask) {
        val session = store.session
        val localizedRequest = if (ask.payload.reason.isNotBlank()) {
          val reason = localizeAdmiralText(ask.payload.reason, ko)
          if (reason != ask.payload.reason) ask.request.copy(payload = ask.payload.copy(reason = reason)) else ask.request
        } else {
          ask.request
        }
        val selection = AttentionSelection(AttentionScope(session.activeConsoleId, session.accountKey, session.sessionKey),
          localizedRequest, revision = 0L)
        AttentionQuestionCard(
          selection = selection,
          draft = drafts.getOrPut(ask) { QuestionDraft() },
          onDecide = { rendered, decision -> if (rendered == selection) store.answer(ask, decision) },
          status = if (store.pending == ConsoleRoute.ADMIRAL_ANSWER_ASK) AttentionCardStatus.SUBMITTING else AttentionCardStatus.IDLE,
          readOnly = store.pending != null && store.pending != ConsoleRoute.ADMIRAL_ANSWER_ASK,
          objectiveTitle = ask.objectiveTitle,
          objectiveExecutionMode = ask.objectiveExecutionMode ?: ask.payload.objectiveId?.let { store.state.objective(it)?.row?.str("executionMode")?.ifEmpty { null } },
        )
      }
    }
  }
}
