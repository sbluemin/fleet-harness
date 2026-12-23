package com.dotobokuri.fleet.nativeapp.objectives

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

internal enum class DetailSection {
  BRIEF, RETRO_REFS, MEMBERS, CRITERIA, MISSIONS, EVIDENCE, FOLLOWUP;

  fun defaultOpen(objective: ObjectiveItem): Boolean = when (this) {
    RETRO_REFS -> objective.showRetroCount
    BRIEF -> objective.boardColumn == ObjectiveBoardColumn.FRESH
    MEMBERS, FOLLOWUP -> true
    CRITERIA -> objective.boardColumn != ObjectiveBoardColumn.ACTIVE ||
      objective.criteriaProposals.isNotEmpty() || "criteria" in objective.livePersonHoldTargets
    MISSIONS -> objective.boardColumn == ObjectiveBoardColumn.ACTIVE || objective.boardColumn == ObjectiveBoardColumn.FRESH
    EVIDENCE -> objective.boardColumn == ObjectiveBoardColumn.REVIEW || objective.boardColumn == ObjectiveBoardColumn.DONE
  }
}

@Composable
internal fun rememberDetailFold(sessionKey: String, objective: ObjectiveItem, section: DetailSection, force: Boolean = false) =
  rememberSaveable(sessionKey, objective.selectionKey, section, objective.boardColumn, objective.executionMode, force) {
    mutableStateOf(force || section.defaultOpen(objective))
  }

@Composable
internal fun DetailFoldHeader(
  title: String,
  strings: ObjectivesStrings,
  expanded: Boolean,
  meta: String? = null,
  toggle: () -> Unit,
) {
  Column(Modifier.fillMaxWidth()) {
    HorizontalDivider(thickness = 0.5.dp)
    Row(
      modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)
        .clickable(role = Role.Button, onClick = toggle)
        .semantics(mergeDescendants = true) {
          heading()
          stateDescription = if (expanded) strings.briefLess else strings.briefMore
        },
      horizontalArrangement = Arrangement.spacedBy(8.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Text(title, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
      if (meta != null) Text(meta, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
      Icon(if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore, contentDescription = null)
    }
  }
}
