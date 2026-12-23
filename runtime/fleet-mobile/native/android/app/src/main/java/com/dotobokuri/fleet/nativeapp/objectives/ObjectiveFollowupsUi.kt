package com.dotobokuri.fleet.nativeapp.objectives

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import java.util.UUID

/** Picks belong to the detail, not the dialog. A revision acknowledged by the person must never be silently upgraded. */
internal class FollowupPicks(
  val selected: Map<String, Int> = emptyMap(),
  val adoptBatch: String = UUID.randomUUID().toString(),
  val completeBatch: String = UUID.randomUUID().toString(),
) {
  fun toggle(candidate: ObjectiveFollowupCandidate): FollowupPicks =
    if (candidate.id in selected) FollowupPicks(selected - candidate.id)
    else FollowupPicks(selected + (candidate.id to candidate.rev))

  fun stale(candidates: List<ObjectiveFollowupCandidate>): Boolean =
    selected.any { (id, rev) -> candidates.none { it.id == id && it.rev == rev && it.state == "open" } }

  companion object {
    val Saver = listSaver<FollowupPicks, String>(
      save = { picks ->
        listOf(picks.adoptBatch, picks.completeBatch) + picks.selected.flatMap { (id, rev) -> listOf(id, rev.toString()) }
      },
      restore = { FollowupPicks(it.drop(2).chunked(2).associate { (id, rev) -> id to rev.toInt() }, it[0], it[1]) },
    )
  }
}

@Composable
internal fun FollowupOriginBanner(origin: ObjectiveFollowupOrigin, strings: ObjectivesStrings, open: (String) -> Unit) {
  val ko = strings.isKorean
  Surface(
    color = MaterialTheme.colorScheme.surfaceVariant,
    shape = MaterialTheme.shapes.medium,
    modifier = Modifier.fillMaxWidth(),
  ) {
    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
      Text(if (ko) "후속 목표 출처" else "Follow-up source", style = MaterialTheme.typography.labelMedium)
      if (origin.title == null) {
        Text(if (ko) "원본 목표가 삭제되었습니다." else "The original objective was deleted.")
      } else {
        RelatedLink(origin.title, objectiveId = origin.objectiveId, korean = ko) { open(origin.objectiveId) }
      }
      origin.userImpact?.let { FollowupImpact(it, ko) }
    }
  }
}

@Composable
private fun RelatedLink(
  title: String,
  objectiveId: String? = null,
  korean: Boolean = isSwarmLocaleKorean(),
  open: () -> Unit,
) {
  val isSwarm = rememberObjectiveIsSwarm(objectiveId)
  Row(Modifier.fillMaxWidth().clickable(onClick = open).padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
    SwarmTitleText(
      title = title,
      isSwarm = isSwarm,
      modifier = Modifier.weight(1f),
      color = MaterialTheme.colorScheme.primary,
      fontWeight = FontWeight.Medium,
      korean = korean,
    )
    Icon(Icons.Outlined.ChevronRight, contentDescription = null)
  }
}

@Composable
private fun FollowupImpact(text: String, ko: Boolean) {
  Text(objectiveLinks(if (ko) "사용자 영향 · $text" else "User impact · $text"), style = MaterialTheme.typography.bodySmall)
}

@Composable
internal fun FollowupChoice(
  candidate: ObjectiveFollowupCandidate,
  strings: ObjectivesStrings,
  checked: Boolean,
  enabled: Boolean,
  onToggle: (() -> Unit)?,
  onDiscard: (() -> Unit)? = null,
  onOpen: (() -> Unit)? = null,
  createdObjectiveId: String? = null,
) {
  var expanded by rememberSaveable(candidate.id, candidate.rev) { mutableStateOf(false) }
  val hasDetails = candidate.brief != null || candidate.evidence.isNotEmpty()
  Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
    if (onOpen != null) {
      RelatedLink(candidate.title, objectiveId = createdObjectiveId, korean = strings.isKorean, open = onOpen)
    } else Row(
      Modifier.fillMaxWidth().then(
        if (onToggle != null) Modifier.heightIn(min = 48.dp)
          .toggleable(checked, enabled, Role.Checkbox) { onToggle() } else Modifier,
      ),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      if (onToggle != null) {
        Checkbox(checked = checked, enabled = enabled, onCheckedChange = null)
      }
      Text(candidate.title, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
      if (candidate.state == "discarded") Text(strings.followupStateLabel(candidate.state), style = MaterialTheme.typography.labelSmall)
    }
    candidate.summary?.let { Text(objectiveLinks(it), style = MaterialTheme.typography.bodySmall) }
    candidate.userImpact?.let { FollowupImpact(it, strings.isKorean) }
    if (hasDetails || onDiscard != null) {
      Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        if (hasDetails) TextButton(onClick = { expanded = !expanded }) {
          Text(if (expanded) strings.briefLess else strings.briefMore)
          Icon(if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore, contentDescription = null)
        }
        if (onDiscard != null) TextButton(enabled = enabled, onClick = onDiscard) {
          Text(strings.followupDiscardAction, color = MaterialTheme.colorScheme.error)
        }
      }
    }
    if (expanded) {
      candidate.brief?.let {
        Text(strings.sectionOverview, style = MaterialTheme.typography.labelMedium)
        Text(objectiveLinks(it), style = MaterialTheme.typography.bodyMedium)
      }
      if (candidate.evidence.isNotEmpty()) {
        Text(if (strings.isKorean) "근거" else "Evidence", style = MaterialTheme.typography.labelMedium)
        candidate.evidence.forEach { entry ->
          val location = entry.line?.let { "${entry.value}:$it" } ?: entry.value
          Text(location, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Medium)
          entry.note?.let { Text(objectiveLinks(it), style = MaterialTheme.typography.bodySmall) }
        }
      }
    }
  }
}

@Composable
internal fun StaleFollowupNotice(strings: ObjectivesStrings, enabled: Boolean, onReset: () -> Unit) {
  Text(strings.describeServerErrorCode("followup_changed"), color = MaterialTheme.colorScheme.error)
  TextButton(enabled = enabled, onClick = onReset) { Text(if (strings.isKorean) "다시 선택" else "Choose again") }
}

@Composable
internal fun DetailFollowupsSection(
  objective: ObjectiveItem,
  canMutate: Boolean,
  isMutating: Boolean,
  strings: ObjectivesStrings,
  onReturn: (String) -> Unit,
  picks: FollowupPicks,
  onPicks: (FollowupPicks) -> Unit,
  onAdopt: () -> Unit,
  onDiscard: (ObjectiveFollowupCandidate) -> Unit,
  onRetry: (ObjectiveFollowupBatchItem) -> Unit,
  onOpen: (String) -> Unit,
) {
  val selectable = canMutate && (objective.awaitingReview || objective.isDone)
  val stale = picks.stale(objective.followups)
  val rows = objective.followups.filter { candidate ->
    candidate.state != "selected" || objective.followupBatchItems.none { it.candidateId == candidate.id }
  }
  Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
    if (rows.isNotEmpty()) {
      Text(strings.followupsSectionTitle, style = MaterialTheme.typography.titleSmall)
      DetailHoldAction(objective, "followup", canMutate, isMutating, strings, onReturn)
      rows.forEach { candidate ->
        key(candidate.id) {
          HorizontalDivider()
          val open = candidate.state == "open"
          FollowupChoice(
            candidate, strings, candidate.id in picks.selected, !isMutating,
            onToggle = if (selectable && open) ({ onPicks(picks.toggle(candidate)) }) else null,
            onDiscard = if (canMutate && open) ({ onDiscard(candidate) }) else null,
          )
        }
      }
    }
    if (stale && canMutate) StaleFollowupNotice(strings, !isMutating) { onPicks(FollowupPicks()) }
    if (selectable && rows.any { it.state == "open" }) {
      Button(onClick = onAdopt, enabled = !isMutating && !stale && picks.selected.isNotEmpty()) {
        Text("${strings.followupAdoptAction} (${picks.selected.size})")
      }
    }
    if (objective.followupBatchItems.isNotEmpty()) {
      Text(strings.followupBatchesSectionTitle, style = MaterialTheme.typography.titleSmall)
      objective.followupBatchItems.forEach { item ->
        key(item.batchId, item.candidateId) {
          HorizontalDivider()
          val snapshot = item.snapshot ?: objective.followups.firstOrNull { it.id == item.candidateId }
          val createdId = item.objectiveId?.takeIf { item.state == "created" }
          if (snapshot != null) {
            FollowupChoice(
              snapshot, strings, checked = false, enabled = false, onToggle = null,
              onOpen = createdId?.let { { onOpen(it) } },
              createdObjectiveId = createdId,
            )
          } else if (createdId != null) {
            RelatedLink(item.title, objectiveId = createdId, korean = strings.isKorean) { onOpen(createdId) }
          } else {
            Text(item.title, style = MaterialTheme.typography.titleSmall)
          }
          val error = strings.followupBatchErrorLabel(item.error)
          Text(
            listOfNotNull(strings.followupStateLabel(item.state), error).joinToString(" · "),
            style = MaterialTheme.typography.bodySmall,
            color = if (item.state == "failed") MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
          )
          if (canMutate && (item.state == "failed" || item.state == "confirming")) {
            OutlinedButton(onClick = { onRetry(item) }, enabled = !isMutating) { Text(strings.followupRetryAction) }
          }
        }
      }
    }
  }
}
