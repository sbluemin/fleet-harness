package com.dotobokuri.fleet.nativeapp.objectives

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

internal enum class MissionStatus(val ko: String, val en: String) {
  DONE("완료", "Done"), RUNNING("진행 중", "Running"), AWAITING("입력 대기", "Awaiting input"),
  READY("준비됨", "Ready"), BLOCKED("막힘", "Blocked"), UNPLACED("미배치", "Unplaced"), ERROR("담당 실패", "Owner failed"),
}

/** Only the first ready mission per owner claims live activity. A missing prerequisite no longer blocks work. */
internal fun ObjectiveItem.missionStates(activity: Map<String, AgentSessionSnapshot>): Map<String, MissionStatus> {
  val byId = missions.associateBy { it.id }
  val failed = members.filter { it.outcomeFailed }.mapTo(mutableSetOf()) { it.id }
  val active = mutableSetOf<String>()
  return missions.associate { mission ->
    val owner = mission.memberId ?: id
    val state = activity[owner].rosterActivity(archived)
    val ownerFailed = if (mission.memberId == null) commanderFailed else owner in failed
    val status = when {
      mission.done -> MissionStatus.DONE
      mission.unplaced -> MissionStatus.UNPLACED
      mission.prerequisites.any { byId[it]?.done == false } -> MissionStatus.BLOCKED
      state == RosterActivity.AWAITING && active.add(owner) -> MissionStatus.AWAITING
      state == RosterActivity.WORKING && active.add(owner) -> MissionStatus.RUNNING
      ownerFailed -> MissionStatus.ERROR
      else -> MissionStatus.READY
    }
    mission.id to status
  }
}

private fun recordStamp(at: Long, ko: Boolean): String {
  if (at <= 0) return ""
  val zone = ZoneId.systemDefault()
  val time = Instant.ofEpochMilli(at).atZone(zone)
  val pattern = when {
    time.toLocalDate() == LocalDate.now(zone) -> "HH:mm"
    ko -> "M월 d일 HH:mm"
    else -> "MMM d HH:mm"
  }
  return time.format(DateTimeFormatter.ofPattern(pattern, if (ko) Locale.KOREAN else Locale.US))
}

@Composable
internal fun DetailMissionRow(
  index: Int,
  mission: ObjectiveMissionItem,
  status: MissionStatus,
  numbered: Map<String, IndexedValue<ObjectiveMissionItem>>,
  assigneeRole: String,
  strings: ObjectivesStrings,
  showDivider: Boolean,
  focused: Boolean,
) {
  val ko = strings.isKorean
  val tokens = LocalFleetTokens.current
  val tint = when (status) {
    MissionStatus.DONE -> tokens.positive
    MissionStatus.RUNNING -> tokens.aurora
    MissionStatus.AWAITING -> tokens.apexInk
    MissionStatus.ERROR -> MaterialTheme.colorScheme.error
    else -> tokens.textSecondary
  }
  val label = if (ko) status.ko else status.en
  val running = status == MissionStatus.RUNNING
  var expanded by rememberSaveable(mission.id, focused, running) { mutableStateOf(focused || running) }
  Column(
    Modifier.fillMaxWidth().background(if (focused) tokens.apexGlow else Color.Transparent),
    verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    Column(
      Modifier.fillMaxWidth().clickable(role = Role.Button) { expanded = !expanded }
        .semantics { stateDescription = if (expanded) strings.briefLess else strings.briefMore }
        .padding(vertical = 6.dp),
      verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      Row(
        Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Text("#$index", style = MaterialTheme.typography.labelMedium, color = tokens.textSecondary)
        Surface(color = tint.copy(alpha = 0.1f), shape = MaterialTheme.shapes.small) {
          Text(label, Modifier.padding(horizontal = 7.dp, vertical = 4.dp), color = tint, style = MaterialTheme.typography.labelMedium)
        }
        Text(assigneeRole, Modifier.weight(1f), style = MaterialTheme.typography.labelMedium, color = tokens.textSecondary)
        Icon(if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore, contentDescription = null)
      }
      Text(mission.displayTitle, style = MaterialTheme.typography.titleSmall)
      if (!expanded && mission.prerequisites.isNotEmpty()) {
        val numbers = mission.prerequisites.joinToString(" · ") { id ->
          numbered[id]?.let { "#${it.index + 1}" } ?: "#?"
        }
        Text(if (ko) "선행 $numbers" else "Needs $numbers", style = MaterialTheme.typography.labelMedium, color = tokens.textSecondary)
      }
      if (mission.records.isNotEmpty()) {
        val count = mission.records.size
        Text(if (ko) "기록 ${count}건" else "Records ($count)", style = MaterialTheme.typography.labelMedium, color = tokens.textSecondary)
      }
    }
    if (status == MissionStatus.UNPLACED) {
      Text(
        if (ko) "선행 관계를 정하면 시작할 수 있습니다." else "Set prerequisites to place this mission.",
        style = MaterialTheme.typography.bodySmall, color = tokens.textSecondary,
      )
    }
    if (expanded) {
      if (mission.text.isNotBlank() && mission.text.trim() != mission.displayTitle) {
        Text(objectiveLinks(mission.text), style = MaterialTheme.typography.bodyMedium)
      }
      mission.prerequisites.forEach { id ->
        val parent = numbered[id]
        val number = parent?.let { (it.index + 1).toString() } ?: "?"
        val title = parent?.value?.displayTitle ?: id
        val why = mission.why[id]?.takeIf { it.isNotBlank() && it != "human" && it != title }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Top) {
          Surface(color = MaterialTheme.colorScheme.surfaceVariant, shape = MaterialTheme.shapes.small) {
            Text(
              if (ko) "선행 #$number" else "Needs #$number",
              Modifier.padding(horizontal = 8.dp, vertical = 4.dp), style = MaterialTheme.typography.labelMedium,
              color = if (parent?.value?.done == true) tokens.positive else tokens.textSecondary,
            )
          }
          Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodySmall)
            if (why != null) Text(objectiveLinks(why), style = MaterialTheme.typography.bodySmall, color = tokens.textSecondary)
          }
        }
      }
      mission.records.forEachIndexed { recordIndex, record ->
        val kind = if (record.kind == "redone") (if (ko) "다시 완료" else "Done again") else (if (ko) "완료" else "Done")
        val stamp = recordStamp(record.at, ko)
        Column(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
          Text(
            listOf("#${recordIndex + 1}", stamp, kind).filter { it.isNotEmpty() }.joinToString(" · "),
            style = MaterialTheme.typography.labelMedium, color = tokens.textSecondary,
          )
          record.lines.forEachIndexed { lineIndex, line ->
            Text(
              objectiveLinks(line), style = MaterialTheme.typography.bodySmall,
              fontWeight = if (lineIndex == 0) FontWeight.Medium else FontWeight.Normal,
            )
          }
        }
      }
    } else {
      mission.latestSummaryLine?.let {
        Text(objectiveLinks(it), style = MaterialTheme.typography.bodySmall, color = tokens.textSecondary,
          maxLines = 1, overflow = TextOverflow.Ellipsis)
      }
    }
    if (showDivider) HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
  }
}
