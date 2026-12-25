package com.dotobokuri.fleet.nativeapp.taskforce

import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.mongle.ListAvatar
import com.dotobokuri.fleet.nativeapp.ui.FleetMark
import com.dotobokuri.fleet.nativeapp.ui.FleetRow
import com.dotobokuri.fleet.nativeapp.ui.FleetRowMark

@Composable
internal fun TaskForceHomeRow(
  summary: TaskForceSummary,
  avatarLooks: Map<String, AvatarLook>,
  memberName: (String) -> String,
  onClick: () -> Unit,
  selected: Boolean = false,
  strings: TaskForceStrings = TaskForceStrings.forLocale(com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale()),
) {
  val judging = if (summary.chainPaused) emptySet() else summary.judging.toSet()
  FleetRow(
    title = summary.name,
    onClick = onClick,
    isSelected = selected,
    leading = {
      ListAvatar(working = judging.isNotEmpty()) {
        TaskForceAvatarCluster(summary.members, avatarLooks, memberName, judging, size = 36.dp)
      }
    },
    trailing = if (summary.unread > 0) ({ FleetRowMark(FleetMark.UNREAD, strings.unread(summary.unread)) }) else null,
  )
}
