package com.dotobokuri.fleet.nativeapp.taskforce

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView

@Composable
internal fun TaskForceAvatarCluster(
  memberIds: List<String>,
  avatarLooks: Map<String, AvatarLook>,
  memberName: (String) -> String,
  judgingIds: Set<String> = emptySet(),
  size: Dp = 36.dp,
  ringColor: Color = MaterialTheme.colorScheme.background,
  modifier: Modifier = Modifier,
) {
  val shown = memberIds.take(4)

  Box(modifier = modifier.size(size).clearAndSetSemantics {}) {
    if (shown.isEmpty()) {
      Box(
        modifier = Modifier
          .size(size)
          .clip(CircleShape)
          .background(MaterialTheme.colorScheme.surfaceVariant),
        contentAlignment = Alignment.Center,
      ) {
        Text(
          text = "TF",
          style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
      return@Box
    }

    val avatarSize = if (shown.size == 1) size else size * 0.60f
    val inset = size * 0.05f
    val far = size - avatarSize - inset
    val centerX = size * 0.20f

    shown.forEachIndexed { index, memberId ->
      val (xOffset, yOffset) = when (shown.size) {
        1 -> 0.dp to 0.dp
        2 -> if (index == 0) inset to inset else far to far
        3 -> when (index) {
          0 -> inset to inset
          1 -> far to inset
          else -> centerX to far
        }
        else -> when (index) {
          0 -> inset to inset
          1 -> far to inset
          2 -> inset to far
          else -> far to far
        }
      }
      val initial = memberName(memberId).trim().firstOrNull()?.uppercaseChar()?.toString() ?: "C"
      val ring = if (shown.size > 1) Modifier.clip(CircleShape).border(1.dp, ringColor, CircleShape) else Modifier

      Box(
        modifier = Modifier
          .offset(x = xOffset, y = yOffset)
          .zIndex((index + 1).toFloat())
          .size(avatarSize)
          .then(ring),
      ) {
        MongleAvatarView(
          commodoreId = memberId,
          avatarLooks = avatarLooks,
          runPhase = if (memberId in judgingIds) "turn" else null,
          runStep = null,
          fallbackInitial = initial,
          size = avatarSize,
        )
      }
    }
  }
}
