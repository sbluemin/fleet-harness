package com.dotobokuri.fleet.nativeapp.handoff

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem
import com.dotobokuri.fleet.nativeapp.objectives.SwarmTitleText
import com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean

/** Verified taps are a layer above the current visit, scoped to this login and never saved. */
internal class ObjectiveHandoffStack {
  private var visits by mutableStateOf(emptyList<ObjectiveItem>())
  val top get() = visits.lastOrNull()

  fun push(objective: ObjectiveItem) { visits = visits + objective }
  fun pop(shown: ObjectiveItem) {
    if (top === shown) visits = visits.dropLast(1)
  }
  fun clear() { visits = emptyList() }
}

@Composable
internal fun ObjectiveHandoffBanner(
  banner: HandoffBanner,
  onOpen: () -> Unit,
  onDismiss: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val korean = isAppKorean()
  val colors = MaterialTheme.colorScheme
  val typography = MaterialTheme.typography
  val checking = banner.status == HandoffBanner.Status.CHECKING
  Surface(
    modifier = modifier.statusBarsPadding().padding(horizontal = 12.dp, vertical = 8.dp)
      .widthIn(max = 520.dp).fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite },
    shape = RoundedCornerShape(18.dp),
    color = colors.surfaceContainerHigh,
    border = BorderStroke(1.dp, colors.outlineVariant),
    shadowElevation = 8.dp,
  ) {
    Column(Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 6.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(Icons.Outlined.Computer, contentDescription = null, tint = colors.primary)
        Text(
          if (korean) "콘솔에서 이어 보기" else "Continue from Console",
          style = typography.labelLarge,
          color = colors.primary,
        )
      }
      val isSwarm = rememberObjectiveIsSwarm(banner.handoff.target.objectiveId)
      SwarmTitleText(
        title = banner.handoff.objectiveTitle,
        isSwarm = isSwarm,
        modifier = Modifier.padding(top = 6.dp),
        style = typography.titleMedium,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
        korean = korean,
      )
      Text(
        banner.handoff.commodoreName,
        style = typography.bodyMedium,
        color = colors.onSurfaceVariant,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
      if (banner.status == HandoffBanner.Status.FAILED) {
        Text(
          if (korean) "목표를 확인할 수 없습니다. 다시 시도해 주세요."
          else "Couldn’t verify this objective. Please try again.",
          style = typography.bodySmall,
          color = colors.error,
        )
      }
      Row(Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        TextButton(onClick = onDismiss) { Text(if (korean) "닫기" else "Dismiss") }
        Button(onClick = onOpen, enabled = !checking) {
          Text(if (checking) {
            if (korean) "확인 중…" else "Checking…"
          } else {
            if (korean) "열기" else "Open"
          })
        }
      }
    }
  }
}
