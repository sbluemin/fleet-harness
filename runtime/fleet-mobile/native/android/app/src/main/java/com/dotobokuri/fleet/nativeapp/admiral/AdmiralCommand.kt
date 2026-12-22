package com.dotobokuri.fleet.nativeapp.admiral

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.conversation.ConversationAccent
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
import kotlinx.coroutines.delay
import org.json.JSONObject

@Composable
internal fun ConversationAccent.buttonColors() = ButtonDefaults.buttonColors(containerColor = button, contentColor = icon)

@Composable
internal fun Confirm(title: String, body: String, action: String, danger: Boolean, dismiss: () -> Unit, run: () -> Unit) {
  AlertDialog(
    onDismissRequest = dismiss,
    title = { Text(title) },
    text = { Text(body, Modifier.verticalScroll(rememberScrollState())) },
    confirmButton = {
      TextButton(onClick = { dismiss(); run() }) {
        Text(action, color = if (danger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
      }
    },
    dismissButton = {
      TextButton(onClick = dismiss) { Text(isAppKorean().word("취소", "Cancel"), color = MaterialTheme.colorScheme.onSurface) }
    },
  )
}

@Composable
internal fun ConfirmFullCommand(store: AdmiralStore, dismiss: () -> Unit) {
  val ko = isAppKorean()
  Confirm(ko.word("전권 위임을 켤까요?", "Turn on full command?"),
    ko.word("켜면 제독이 작전을 세우고 사령관에게 일을 묻지 않고 바로 맡깁니다. 사령관의 질문은 계속 직접 답할 수 있어요.",
      "Admiral will create operations and delegate to Commodores without asking first. You will still answer Commodore questions."),
    ko.word("전권 켜기", "Turn on"), danger = false, dismiss = dismiss) { store.command("full") }
}

@Composable
internal fun ConfirmRecall(store: AdmiralStore, operation: JSONObject, dismiss: () -> Unit) {
  val ko = isAppKorean()
  Confirm(ko.word("이 작전을 거둬들일까요?", "Recall this operation?"),
    listOf(operation.str("emoji"), operation.str("title")).filter(String::isNotBlank).joinToString(" ") + "\n\n" +
      ko.word("멈추는 것: 대기 중인 위임 취소, 진행 중인 턴 중지, 남은 다음 진 삭제.\n남는 것: 이미 만들어진 목표와 태스크포스 방에 올라간 말은 되돌릴 수 없어요.",
        "Stops: cancels queued delegations, stops active turns, and drops upcoming waves.\nRemains: already-created objectives and messages posted in TaskForce rooms cannot be retracted."),
    ko.word("거둬들이기", "Recall"), danger = true, dismiss = dismiss) { store.recall(operation.str("id")) }
}

/** Resume banner shown above chat when an operation plan is active but folded back to chat. */
@Composable
internal fun PlanningResumeBanner(
  nav: AdmiralNavigation,
  plan: AdmiralPlan,
  accent: ConversationAccent,
) {
  val store = nav.store
  val ko = isAppKorean()
  var confirmClose by remember(plan.id) { mutableStateOf(false) }
  val titleSuffix = if (plan.name.isNotBlank()) " 〈${plan.name}〉" else ""
  val label = ko.word("작전 입안 중 · 계속 입안하기", "Operation planning in progress · Resume") + titleSuffix

  Surface(
    modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp),
    shape = RoundedCornerShape(14.dp),
    color = accent.button.copy(alpha = 0.12f),
    contentColor = MaterialTheme.colorScheme.onSurface,
    border = BorderStroke(1.dp, accent.button.copy(alpha = 0.45f)),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(start = 12.dp, end = 4.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      Row(
        modifier = Modifier
          .weight(1f)
          .clickable(role = Role.Button) { store.reopenPlanStage() }
          .heightIn(min = 44.dp)
          .padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Icon(Icons.Rounded.EditNote, null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.onSurface)
        Text(
          text = label,
          style = MaterialTheme.typography.labelMedium,
          fontWeight = FontWeight.SemiBold,
          color = MaterialTheme.colorScheme.onSurface,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
      }
      TextButton(
        enabled = store.pending == null,
        onClick = {
          if (plan.ships.isEmpty()) {
            store.closePlan(plan.id)
          } else {
            confirmClose = true
          }
        },
        colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onSurfaceVariant),
      ) {
        Text(ko.word("입안 접기", "Close plan"), style = MaterialTheme.typography.labelMedium, maxLines = 1)
      }
    }
  }

  if (confirmClose) {
    PlanCloseConfirmSheet(
      nav = nav,
      plan = plan,
      onClose = { confirmClose = false },
      onConfirmClose = {
        confirmClose = false
        store.closePlan(plan.id)
      },
    )
  }
}

/** Pinned above the transcript for as long as Admiral may delegate without asking. */
@Composable
internal fun FullCommandBar(store: AdmiralStore, accent: ConversationAccent, compact: Boolean) {
  val ko = isAppKorean()
  val state = store.state
  val recallable = remember(state.tasks, state.delegations) { operations(state.tasks, state.delegations).filter { it.recallable } }
  var choosing by remember { mutableStateOf(false) }
  var recall by remember { mutableStateOf<JSONObject?>(null) }
  Surface(Modifier.fillMaxWidth().padding(bottom = 6.dp), shape = RoundedCornerShape(16.dp),
    color = accent.button.copy(alpha = .16f), contentColor = MaterialTheme.colorScheme.onSurface,
    border = BorderStroke(1.dp, accent.button.copy(alpha = .55f))) {
    Column(Modifier.padding(start = 12.dp, end = 6.dp, top = 8.dp)) {
      if (!compact) Text(ko.word("전권 위임 켜짐 · 묻지 않고 바로 맡겨요", "Full command active · delegating without asking first"),
        style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, maxLines = 2)
      Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
        if (compact) Text(ko.word("전권 위임 켜짐", "Full command active"), Modifier.weight(1f),
          style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (recallable.isNotEmpty()) Box {
          TextButton(enabled = store.pending == null, onClick = {
            if (recallable.size == 1) recall = recallable.single().task else choosing = true
          }) { Text(ko.word("거둬들이기", "Recall"), color = MaterialTheme.colorScheme.error, maxLines = 1) }
          DropdownMenu(choosing, onDismissRequest = { choosing = false }) {
            recallable.forEach { operation ->
              DropdownMenuItem(text = { Text(operation.task.str("emoji") + " " + operation.task.str("title")) },
                onClick = { choosing = false; recall = operation.task })
            }
          }
        }
        TextButton(enabled = store.pending == null, onClick = { store.command("ask") }) {
          Text(ko.word("대화 모드로", "Back to chat"), color = MaterialTheme.colorScheme.onSurface, maxLines = 1)
        }
      }
    }
  }
  recall?.let { ConfirmRecall(store, it) { recall = null } }
}

@Composable
internal fun RecallResult(nav: AdmiralNavigation) {
  val store = nav.store
  val result = store.recalled ?: return
  val ko = isAppKorean()
  val cancelled = result.optInt("cancelled")
  val stopped = result.optInt("stopped")
  val posted = result.ids("posted")
  val goals = result.rows("objectives")
  Surface(Modifier.fillMaxWidth().padding(bottom = 6.dp).semantics { liveRegion = LiveRegionMode.Polite },
    shape = RoundedCornerShape(18.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh,
    contentColor = MaterialTheme.colorScheme.onSurface) {
    Column(Modifier.padding(start = 14.dp, end = 4.dp, bottom = 10.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Text(ko.word("작전을 거둬들였어요", "Operation recalled"), Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
        IconButton(onClick = { store.recalled = null }) {
          Icon(Icons.Rounded.Close, ko.word("거둬들이기 결과 닫기", "Dismiss recall summary"))
        }
      }
      Text(when {
        cancelled > 0 && stopped > 0 -> ko.word("대기 중이던 위임 ${cancelled}건을 취소하고 진행 중이던 턴 ${stopped}건을 멈췄어요.",
          "Cancelled $cancelled queued, stopped $stopped active turns.")
        cancelled > 0 -> ko.word("대기 중이던 위임 ${cancelled}건을 취소했어요.", "Cancelled $cancelled queued delegations.")
        stopped > 0 -> ko.word("진행 중이던 턴 ${stopped}건을 멈췄어요.", "Stopped $stopped active turns.")
        else -> ko.word("남아 있던 대기열이나 진행 중인 턴은 없었어요. 작전을 정리했어요.",
          "Closed the operation. No queued messages or active turns remained to stop.")
      }, Modifier.padding(end = 10.dp), style = MaterialTheme.typography.bodySmall)
      if (posted.isNotEmpty()) Text(ko.word("태스크포스 방에 이미 올라가 되물릴 수 없는 말(범위에서 제외됨): ",
        "Already posted in TaskForce rooms (cannot retract; excluded from operation): ") + posted.joinToString(", "),
        Modifier.padding(top = 6.dp, end = 10.dp), style = MaterialTheme.typography.bodySmall)
      if (goals.isNotEmpty()) {
        Text(ko.word("이미 만들어져 열려 있는 목표:", "Already-created objectives left open:"),
          Modifier.padding(top = 6.dp), style = MaterialTheme.typography.bodySmall)
        goals.forEach { goal ->
          val id = goal.str("objectiveId")
          val owner = goal.str("commodoreId").ifEmpty { store.state.objective(id)?.owner.orEmpty() }
          TextButton(enabled = owner.isNotEmpty(), onClick = { nav.objective(owner, id) }) {
            Text(goal.str("title"), color = MaterialTheme.colorScheme.primary)
          }
        }
      }
    }
  }
}

/** `< 1/N >`: one judgment on screen, the rest one tap away. */
@Composable
internal fun Stepper(index: Int, count: Int, previous: String, next: String, go: (Int) -> Unit) {
  if (count < 2) return
  Row(verticalAlignment = Alignment.CenterVertically) {
    IconButton(enabled = index > 0, onClick = { go(index - 1) }, modifier = Modifier.size(40.dp)) { Icon(Icons.Rounded.ChevronLeft, previous) }
    Text("${index + 1}/$count", style = MaterialTheme.typography.labelLarge, maxLines = 1)
    IconButton(enabled = index < count - 1, onClick = { go(index + 1) }, modifier = Modifier.size(40.dp)) { Icon(Icons.Rounded.ChevronRight, next) }
  }
}

private enum class Judgment { APPROVAL, QUESTION }

/**
 * Approvals and Commodore questions share this one place. Only one of them is ever open;
 * chips switch between them when both wait.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun JudgmentDock(nav: AdmiralNavigation, accent: ConversationAccent, compact: Boolean, imeVisible: Boolean, modifier: Modifier, open: (AskKey) -> Unit, focus: () -> Unit) {
  val store = nav.store
  val ko = isAppKorean()
  val approvals = store.state.approvals
  val asks = store.asks
  var chosen by remember(store) { mutableStateOf(Judgment.APPROVAL) }
  var folded by remember(store) { mutableStateOf(false) }
  var approvalSheet by remember(store) { mutableStateOf(false) }
  LaunchedEffect(approvals.isEmpty()) {
    if (approvals.isEmpty()) approvalSheet = false
  }
  LaunchedEffect(store.approvalFocus) {
    if (store.approvalFocus > 0) {
      chosen = Judgment.APPROVAL
      folded = false
      if (compact && !imeVisible && approvals.isNotEmpty()) approvalSheet = true
    }
  }
  val shown = when {
    approvals.isEmpty() && asks.isEmpty() -> return
    approvals.isEmpty() -> Judgment.QUESTION
    asks.isEmpty() -> Judgment.APPROVAL
    else -> chosen
  }
  Column(modifier) {
    if (approvals.isNotEmpty() && asks.isNotEmpty() && !compact) {
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        val colors = FilterChipDefaults.filterChipColors(selectedContainerColor = accent.button, selectedLabelColor = accent.icon)
        FilterChip(shown == Judgment.APPROVAL, { chosen = Judgment.APPROVAL; folded = false },
          { Text(ko.word("승인 대기 ${approvals.size}", "Approvals ${approvals.size}")) }, colors = colors)
        FilterChip(shown == Judgment.QUESTION, { chosen = Judgment.QUESTION },
          { Text(ko.word("질문 ${asks.size}", "Questions ${asks.size}")) }, colors = colors)
      }
    }
    if (shown == Judgment.APPROVAL) {
      ApprovalCard(nav, accent, folded || compact, Modifier.weight(1f, fill = false)) {
        // Put the keyboard away first when it consumes the pane; on a short window with no keyboard, open a sheet so buttons stay reachable.
        if (compact) {
          if (imeVisible) { focus(); folded = false } else approvalSheet = true
        } else folded = !folded
      }
    } else DecisionDock(nav, compact, open)
  }
  if (approvalSheet && approvals.isNotEmpty()) {
    ModalBottomSheet(onDismissRequest = { approvalSheet = false }) {
      Box(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp)) {
        ApprovalCard(nav, accent, folded = false, Modifier.fillMaxWidth()) { approvalSheet = false }
      }
    }
  }
}

@Composable
private fun ApprovalCard(nav: AdmiralNavigation, accent: ConversationAccent, folded: Boolean, modifier: Modifier, toggle: () -> Unit) {
  val store = nav.store
  val ko = isAppKorean()
  val approvals = store.state.approvals
  var current by remember(store) { mutableStateOf("") }
  // When a decided card leaves, stay at the same place in line instead of jumping back to the first.
  var place by remember(store) { mutableIntStateOf(0) }
  val index = approvals.indexOfFirst { it.str("id") == current }.takeIf { it >= 0 } ?: place.coerceIn(approvals.indices)
  val approval = approvals[index]
  val id = approval.str("id")
  SideEffect { current = id; place = index }
  Surface(modifier.fillMaxWidth(), shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh,
    contentColor = MaterialTheme.colorScheme.onSurface, border = BorderStroke(1.dp, accent.button.copy(alpha = .6f))) {
    Column(Modifier.padding(horizontal = 14.dp)) {
      Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.weight(1f).clickable(role = Role.Button, onClick = toggle).heightIn(min = 48.dp)
          .semantics { contentDescription = ko.word("승인 카드 펼치기·접기", "Expand or collapse the approval") },
          verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
          Text(ko.word("승인 대기", "Awaiting approval"), Modifier.background(accent.button.copy(alpha = .2f), RoundedCornerShape(50))
            .padding(horizontal = 9.dp, vertical = 3.dp), style = MaterialTheme.typography.labelMedium, maxLines = 1)
          if (folded) Text(approval.str("title"), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium,
            maxLines = 1, overflow = TextOverflow.Ellipsis) else Spacer(Modifier.weight(1f))
          Icon(if (folded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (!folded) Stepper(index, approvals.size, ko.word("이전 승인", "Previous approval"), ko.word("다음 승인", "Next approval")) {
          current = approvals[it].str("id")
        }
      }
      if (!folded) key(id) {
        // The next card slides under the same finger; hold its buttons briefly so a double tap cannot approve it unread.
        var ready by remember { mutableStateOf(false) }
        LaunchedEffect(Unit) { delay(600); ready = true }
        val error = store.approvalErrors[id]
        Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Text(listOf(approval.str("emoji"), approval.str("title")).filter(String::isNotBlank).joinToString(" "),
            style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
          if (approval.str("description").isNotBlank()) Text(approval.str("description"),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
          approval.rows("items").forEach { item ->
            val target = item.str("commodoreId").ifEmpty { TASKFORCE + item.str("taskforceId") }
            val name = item.str("alias").ifBlank { nav.crewName(target) }
            Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceContainer, RoundedCornerShape(14.dp)).padding(10.dp),
              horizontalArrangement = Arrangement.spacedBy(10.dp)) {
              CrewAvatar(nav, target, name, 30.dp)
              Column(Modifier.weight(1f)) {
                Text(name, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
                Text(item.str("request"), style = MaterialTheme.typography.bodyMedium)
              }
            }
          }
        }
        if (error != null) Text(localizeAdmiralError(error, ko), Modifier.padding(top = 6.dp).semantics { liveRegion = LiveRegionMode.Assertive },
          color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
        val idle = ready && store.pending == null
        Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
          OutlinedButton(enabled = idle, onClick = { store.decide(id, false) }, contentPadding = PaddingValues(horizontal = 16.dp),
            colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.onSurface)) {
            Text(ko.word("거절", "Reject"), maxLines = 1)
          }
          Button(enabled = idle, onClick = { store.decide(id, true) }, modifier = Modifier.weight(1f), colors = accent.buttonColors()) {
            if (store.pending == ConsoleRoute.ADMIRAL_APPROVAL) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
            else Text(ko.word("승인하고 보내기", "Approve & send"), maxLines = 1)
          }
        }
      }
    }
  }
}
