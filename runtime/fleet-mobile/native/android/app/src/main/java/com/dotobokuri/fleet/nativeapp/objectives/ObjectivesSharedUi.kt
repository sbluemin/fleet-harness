package com.dotobokuri.fleet.nativeapp.objectives

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

internal object ObjectivesMotion {
  const val PUSH_MS = 260
  const val POP_MS = 230
  const val TAB_MS = 250
  const val REDUCED_FADE_MS = 60
  const val EXPAND_MS = 240
  val EaseOut = CubicBezierEasing(0.22f, 1f, 0.36f, 1f)
}

@Composable
internal fun CenteredStatusPane(
  modifier: Modifier,
  loading: Boolean,
  title: String,
  body: String?,
  actionLabel: String?,
  onAction: (() -> Unit)?,
  isBlocked: Boolean = false,
) {
  Column(
    modifier = modifier
      .padding(horizontal = 24.dp)
      .semantics { liveRegion = LiveRegionMode.Polite },
    verticalArrangement = Arrangement.Center,
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    if (loading) {
      CircularProgressIndicator(modifier = Modifier.size(28.dp), strokeWidth = 2.5.dp)
      Spacer(modifier = Modifier.height(14.dp))
    } else if (isBlocked) {
      Icon(
        imageVector = Icons.Outlined.Lock,
        contentDescription = null,
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.size(28.dp),
      )
      Spacer(modifier = Modifier.height(12.dp))
    }
    Text(
      text = title,
      style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Medium),
      color = MaterialTheme.colorScheme.onSurface,
    )
    if (!body.isNullOrBlank()) {
      Spacer(modifier = Modifier.height(6.dp))
      Text(
        text = body,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
    if (actionLabel != null && onAction != null) {
      Spacer(modifier = Modifier.height(16.dp))
      OutlinedButton(
        onClick = onAction,
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier.heightIn(min = 48.dp),
      ) {
        Text(actionLabel)
      }
    }
  }
}

internal fun blockedCopy(
  reason: ObjectivesBlockReason,
  strings: ObjectivesStrings,
): Pair<String, String> = when (reason) {
  ObjectivesBlockReason.UNAUTHORIZED,
  ObjectivesBlockReason.SESSION_ENDED,
  ObjectivesBlockReason.SESSION_INVALIDATED,
  -> strings.blockedSessionTitle to strings.blockedSessionBody
  ObjectivesBlockReason.ACCESS_DENIED ->
    strings.blockedAccessTitle to strings.blockedAccessBody
  ObjectivesBlockReason.COMMODORE_DELETED ->
    strings.blockedCommodoreDeletedTitle to strings.blockedCommodoreDeletedBody
}
