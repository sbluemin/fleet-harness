package com.dotobokuri.fleet.nativeapp.objectives

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Undo
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.RadioButtonUnchecked
import androidx.compose.material.icons.outlined.SmartDisplay
import androidx.compose.material.icons.outlined.Verified
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens

/**
 * A Voyage's criteria. Each row holds the wording and where it stands; the rest opens on tap.
 * A returned criterion also shows why, because that is what the Commander has to act on.
 */
@Composable
internal fun VoyageCriteriaSection(
  objective: ObjectiveItem,
  strings: ObjectivesStrings,
  onOpenEvidence: (ObjectiveViewerTarget, List<ObjectiveViewerTarget>) -> Unit,
) {
  Column(Modifier.fillMaxWidth()) {
    objective.criteria.forEach { criterion ->
      VoyageCriterionRow(objective, criterion, strings, onOpenEvidence)
    }
  }
}

@Composable
private fun VoyageCriterionRow(
  objective: ObjectiveItem,
  criterion: ObjectiveCriterionItem,
  strings: ObjectivesStrings,
  onOpenEvidence: (ObjectiveViewerTarget, List<ObjectiveViewerTarget>) -> Unit,
) {
  var expanded by rememberSaveable(objective.id, criterion.id) { mutableStateOf(false) }
  val state = criterion.voyageState
  val quiet = MaterialTheme.colorScheme.onSurfaceVariant
  val stateColor = if (state == VoyageCriterionState.RETURNED) LocalFleetTokens.current.warn else quiet
  Column(Modifier.fillMaxWidth()) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .clickable(role = Role.Button) { expanded = !expanded }
        .padding(vertical = 12.dp)
        .semantics(mergeDescendants = true) {
          stateDescription = if (expanded) strings.briefLess else strings.briefMore
        },
      horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      Icon(state.icon, contentDescription = null, tint = stateColor, modifier = Modifier.padding(top = 1.dp).size(20.dp))
      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(criterion.text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onBackground)
        Text(
          strings.voyageCriterionState(state),
          style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = stateColor,
        )
        criterion.returnedReason?.takeIf(String::isNotBlank)?.let {
          Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onBackground)
        }
      }
      Icon(
        if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
        contentDescription = null, tint = quiet, modifier = Modifier.size(20.dp),
      )
    }
    if (expanded) VoyageCriterionDetail(objective, criterion, strings, onOpenEvidence)
  }
}

private val VoyageCriterionState.icon: ImageVector
  get() = when (this) {
    VoyageCriterionState.WAITING -> Icons.Outlined.RadioButtonUnchecked
    VoyageCriterionState.SEALED -> Icons.Outlined.Verified
    VoyageCriterionState.RETURNED -> Icons.AutoMirrored.Outlined.Undo
  }

@Composable
private fun VoyageCriterionDetail(
  objective: ObjectiveItem,
  criterion: ObjectiveCriterionItem,
  strings: ObjectivesStrings,
  onOpenEvidence: (ObjectiveViewerTarget, List<ObjectiveViewerTarget>) -> Unit,
) {
  val ko = strings.isKorean
  val returned = criterion.voyageState == VoyageCriterionState.RETURNED
  val seal = criterion.seal
  val evidence = seal?.let {
    it.resultIds.mapNotNull { id -> objective.results.firstOrNull { result -> result.id == id } }
      .map { result -> ObjectiveViewerTarget.Result(result) } + it.videos.map { video -> ObjectiveViewerTarget.Video(video) }
  }.orEmpty()
  Column(
    Modifier.fillMaxWidth().padding(start = 32.dp, bottom = 14.dp),
    verticalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    criterion.evidence?.let { Field(if (ko) "필요한 증거" else "Evidence needed", strings.voyageEvidenceNeed(it)) }
    seal?.summary?.let {
      Field(
        if (returned) (if (ko) "앞선 확인 내용" else "Previously confirmed") else if (ko) "확인 내용" else "What was confirmed",
        it,
      )
    }
    if (evidence.isNotEmpty()) {
      Column {
        FieldLabel(if (returned) (if (ko) "앞선 증거" else "Previous evidence") else if (ko) "증거" else "Evidence")
        evidence.forEach { target -> EvidenceRow(target, strings) { onOpenEvidence(target, evidence) } }
      }
    }
    criterion.revised?.let { revised ->
      Field(if (ko) "바뀐 이유" else "Why it changed", revised.reason)
      Field(if (ko) "앞 문구" else "Previous wording", revised.text)
      revised.evidence?.let { Field(if (ko) "앞서 필요했던 증거" else "Evidence needed before", strings.voyageEvidenceNeed(it)) }
    }
  }
}

@Composable
private fun FieldLabel(label: String) =
  Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
private fun Field(label: String, value: String) {
  if (value.isBlank()) return
  Column(Modifier.semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(2.dp)) {
    FieldLabel(label)
    Text(objectiveLinks(value), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onBackground)
  }
}

@Composable
private fun EvidenceRow(target: ObjectiveViewerTarget, strings: ObjectivesStrings, onOpen: () -> Unit) {
  val title: String
  val detail: String?
  val icon: ImageVector
  when (target) {
    is ObjectiveViewerTarget.Result -> {
      title = strings.resultTitle(target.item)
      detail = strings.resultSubtitle(target.item)
      icon = target.item.icon
    }
    is ObjectiveViewerTarget.Video -> {
      title = target.video.displayTitle
      detail = strings.formatBytes(target.video.bytes)
      icon = Icons.Outlined.SmartDisplay
    }
    else -> return
  }
  Row(
    Modifier.fillMaxWidth()
      .clickable(role = Role.Button, onClickLabel = strings.fileViewerOpenAria(title), onClick = onOpen)
      .heightIn(min = 48.dp).padding(vertical = 6.dp)
      .semantics(mergeDescendants = true) {},
    horizontalArrangement = Arrangement.spacedBy(10.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
    Icon(icon, contentDescription = null, tint = quiet, modifier = Modifier.size(20.dp))
    Column(Modifier.weight(1f)) {
      Text(title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, color = MaterialTheme.colorScheme.onBackground)
      if (!detail.isNullOrBlank()) Text(detail, style = MaterialTheme.typography.bodySmall, color = quiet)
    }
    Icon(Icons.Outlined.ChevronRight, contentDescription = null, tint = quiet, modifier = Modifier.size(18.dp))
  }
}

internal val ObjectiveResultItem.icon: ImageVector
  get() = when (this) {
    is ObjectiveResultItem.PullRequest, is ObjectiveResultItem.Artifact -> Icons.Outlined.Link
    is ObjectiveResultItem.Evidence -> if (isImage) Icons.Outlined.Image else Icons.Outlined.Description
  }

internal fun ObjectivesStrings.resultTitle(entry: ObjectiveResultItem): String = when (entry) {
  is ObjectiveResultItem.PullRequest -> entry.label ?: entry.observationTitle ?: "${entry.owner}/${entry.repo} #${entry.number}"
  is ObjectiveResultItem.Evidence -> entry.label ?: entry.name
  is ObjectiveResultItem.Artifact -> entry.label ?: resultUntitledArtifact
}

internal fun ObjectivesStrings.resultSubtitle(entry: ObjectiveResultItem): String = when (entry) {
  is ObjectiveResultItem.PullRequest ->
    "${entry.owner}/${entry.repo} #${entry.number}$affiliationSeparator${prStateLabel(entry.observationState)}"
  is ObjectiveResultItem.Evidence -> listOfNotNull(
    entry.name.takeIf { entry.label != null },
    formatBytes(entry.bytes),
  ).joinToString(affiliationSeparator)
  is ObjectiveResultItem.Artifact -> entry.note ?: entry.url
}

internal fun ObjectivesStrings.voyageCriterionState(state: VoyageCriterionState): String = when (state) {
  VoyageCriterionState.WAITING -> if (isKorean) "기다림" else "Waiting"
  VoyageCriterionState.SEALED -> if (isKorean) "봉인됨" else "Sealed"
  VoyageCriterionState.RETURNED -> if (isKorean) "돌려보냄" else "Returned"
}

internal fun ObjectivesStrings.voyageSealedSummary(sealed: Int, total: Int): String =
  if (isKorean) "${total}개 중 ${sealed}개 봉인" else "$sealed of $total sealed"

/** Kinds this app has no name for keep their description. */
internal fun ObjectivesStrings.voyageEvidenceNeed(need: ObjectiveEvidenceNeed): String {
  val kind = when (need.type) {
    "image" -> if (isKorean) "이미지" else "Image"
    "video" -> if (isKorean) "동영상" else "Video"
    "text" -> if (isKorean) "텍스트 파일" else "Text file"
    "pr" -> "PR"
    "artifact" -> "Artifact"
    else -> null
  }
  return listOfNotNull(kind, need.what.takeIf(String::isNotBlank)).joinToString(" · ")
}
