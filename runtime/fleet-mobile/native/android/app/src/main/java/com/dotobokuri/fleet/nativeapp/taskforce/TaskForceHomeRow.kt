package com.dotobokuri.fleet.nativeapp.taskforce

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.data.AvatarLook

@Composable
internal fun TaskForceHomeRow(
  summary: TaskForceSummary,
  avatarLooks: Map<String, AvatarLook>,
  memberName: (String) -> String,
  timeLabel: String,
  onClick: () -> Unit,
  selected: Boolean = false,
  showSelectedDot: Boolean = false,
  strings: TaskForceStrings = TaskForceStrings.forLocale(com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale()),
  modifier: Modifier = Modifier,
) {
  val subtitle = taskForceRowPreview(summary, strings.noMessage)
  val bg = if (selected) MaterialTheme.colorScheme.secondaryContainer else Color.Transparent
  val a11y = listOf(summary.name, timeLabel, subtitle).filter { it.isNotBlank() }.joinToString(", ")

  Row(
    modifier = modifier
      .fillMaxWidth()
      .clip(RoundedCornerShape(14.dp))
      .background(bg)
      .semantics {
        this.selected = selected
        contentDescription = a11y
      }
      .clickable(role = Role.Button, onClick = onClick)
      .padding(horizontal = 12.dp, vertical = 10.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    TaskForceAvatarCluster(
      memberIds = summary.members,
      avatarLooks = avatarLooks,
      memberName = memberName,
      judgingIds = if (summary.chainPaused) emptySet() else summary.judging.toSet(),
      size = 40.dp,
      ringColor = if (selected) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.background,
    )
    Spacer(Modifier.width(12.dp))
    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
      Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(
          text = summary.name,
          style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
        if (showSelectedDot && selected) {
          Spacer(Modifier.width(6.dp))
          Box(Modifier.size(6.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primary))
        }
        if (summary.unread > 0) {
          Spacer(Modifier.width(6.dp))
          Text(
            text = summary.unread.toString(),
            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
            color = MaterialTheme.colorScheme.onPrimary,
            modifier = Modifier.clip(CircleShape).background(MaterialTheme.colorScheme.primary)
              .padding(horizontal = 7.dp, vertical = 2.dp)
              .semantics { contentDescription = strings.unread(summary.unread) },
          )
        }
        if (timeLabel.isNotBlank()) {
          Spacer(Modifier.width(8.dp))
          Text(
            text = timeLabel,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
          )
        }
      }
      Text(
        text = subtitle,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
    }
  }
}
