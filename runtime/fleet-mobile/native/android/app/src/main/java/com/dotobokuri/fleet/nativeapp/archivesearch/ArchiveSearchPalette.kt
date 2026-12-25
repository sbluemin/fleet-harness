package com.dotobokuri.fleet.nativeapp.archivesearch

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.material3.TextButton
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import android.provider.Settings
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.TrackChanges
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * Visual tokens aligned with `HomePalette` (`FleetHomeChrome.kt`) and `mobile-tools-search.css`.
 */
@Immutable
internal data class ArchiveSearchPalette(
  val isDark: Boolean,
  val canvas: Color,
  val surface: Color,
  val subtleSurface: Color,
  val selectedBg: Color,
  val chipBg: Color,
  val chipSelectedBg: Color,
  val chipSelectedText: Color,
  val hairline: Color,
  val hairlineStrong: Color,
  val primaryText: Color,
  val secondaryText: Color,
  val mutedText: Color,
  val faintText: Color,
  val statusRunning: Color,
  val statusAwaiting: Color,
  val statusReview: Color,
  val statusDone: Color,
  val statusEnded: Color,
  val statusError: Color,
  val avatarBg: Color,
  val avatarTint: Color,
)

@Composable
internal fun rememberArchiveSearchPalette(): ArchiveSearchPalette {
  val scheme = MaterialTheme.colorScheme
  val isDark = scheme.background.luminance() < 0.5f
  val tokens = com.dotobokuri.fleet.nativeapp.ui.fleetTokens(isDark)
  return remember(tokens) {
    ArchiveSearchPalette(
      isDark = tokens.isDark,
      canvas = tokens.canvas,
      surface = tokens.surfacePanel,
      subtleSurface = tokens.surfaceRaised,
      selectedBg = tokens.rowSelected,
      chipBg = tokens.surfaceRaised,
      chipSelectedBg = tokens.surfaceRaised,
      chipSelectedText = tokens.textPrimary,
      hairline = tokens.hairline,
      hairlineStrong = tokens.hairlineStrong,
      primaryText = tokens.textPrimary,
      secondaryText = tokens.textSecondary,
      mutedText = tokens.textSecondary,
      faintText = tokens.textSecondary,
      statusRunning = tokens.textSecondary,
      statusAwaiting = tokens.warnInk,
      statusReview = tokens.textSecondary,
      statusDone = tokens.textSecondary,
      statusEnded = tokens.textSecondary,
      statusError = tokens.coralInk,
      avatarBg = tokens.surfaceRaised,
      avatarTint = tokens.textSecondary,
    )
  }
}

internal object ArchiveSearchMotion {
  const val TRANSITION_MS: Int = 220
  const val REDUCED_MS: Int = 0
}

/**
 * Reads system animator duration scale so transitions respect Android's Reduce Motion /
 * Remove Animations accessibility setting.
 */
@Composable
internal fun rememberArchiveReducedMotion(overrideReducedMotion: Boolean? = null): Boolean {
  if (overrideReducedMotion != null) return overrideReducedMotion
  val context = LocalContext.current
  return remember(context) {
    runCatching {
      Settings.Global.getFloat(
        context.contentResolver,
        Settings.Global.ANIMATOR_DURATION_SCALE,
        1f,
      ) == 0f
    }.getOrDefault(false)
  }
}

/**
 * Optional avatar slot allowing the host app to plug in `MongleAvatarView` during integration
 * while rendering clean native fallback avatars standalone.
 */
interface ArchiveSearchAvatarSlots {
  @Composable
  fun CommodoreAvatar(commodoreId: String, displayName: String, size: Dp)

  @Composable
  fun TaskForceAvatar(taskForceId: String, name: String, memberIds: List<String>, size: Dp)

  @Composable
  fun ObjectiveAvatar(objectiveId: String, face: ObjectiveSearchFace, size: Dp)

  @Composable
  fun ArchivedAvatar(targetId: String, size: Dp)

  companion object {
    val Default: ArchiveSearchAvatarSlots = object : ArchiveSearchAvatarSlots {
      @Composable
      override fun CommodoreAvatar(commodoreId: String, displayName: String, size: Dp) {
        val palette = rememberArchiveSearchPalette()
        Box(
          modifier = Modifier
            .size(size)
            .clip(CircleShape)
            .background(palette.avatarBg),
          contentAlignment = Alignment.Center,
        ) {
          Icon(
            imageVector = Icons.Outlined.Person,
            contentDescription = null,
            tint = palette.avatarTint,
            modifier = Modifier.size(size * 0.52f),
          )
        }
      }

      @Composable
      override fun TaskForceAvatar(
        taskForceId: String,
        name: String,
        memberIds: List<String>,
        size: Dp,
      ) {
        val palette = rememberArchiveSearchPalette()
        Box(
          modifier = Modifier
            .size(size)
            .clip(CircleShape)
            .background(palette.avatarBg),
          contentAlignment = Alignment.Center,
        ) {
          Icon(
            imageVector = Icons.Outlined.Groups,
            contentDescription = null,
            tint = palette.avatarTint,
            modifier = Modifier.size(size * 0.54f),
          )
        }
      }

      @Composable
      override fun ObjectiveAvatar(objectiveId: String, face: ObjectiveSearchFace, size: Dp) {
        val palette = rememberArchiveSearchPalette()
        val tint = when (face) {
          ObjectiveSearchFace.RUNNING -> palette.statusRunning
          ObjectiveSearchFace.REVIEW -> palette.statusReview
          ObjectiveSearchFace.AWAITING -> palette.statusAwaiting
          ObjectiveSearchFace.DONE -> palette.statusDone
          ObjectiveSearchFace.ENDED -> palette.statusEnded
          else -> palette.avatarTint
        }
        Box(
          modifier = Modifier
            .size(size)
            .clip(CircleShape)
            .background(palette.avatarBg),
          contentAlignment = Alignment.Center,
        ) {
          Icon(
            imageVector = if (face == ObjectiveSearchFace.DONE) {
              Icons.Outlined.CheckCircle
            } else {
              Icons.Outlined.TrackChanges
            },
            contentDescription = null,
            tint = tint,
            modifier = Modifier.size(size * 0.54f),
          )
        }
      }

      @Composable
      override fun ArchivedAvatar(targetId: String, size: Dp) {
        val palette = rememberArchiveSearchPalette()
        Box(
          modifier = Modifier
            .size(size)
            .clip(CircleShape)
            .background(palette.chipBg),
          contentAlignment = Alignment.Center,
        ) {
          Icon(
            imageVector = Icons.Outlined.Archive,
            contentDescription = null,
            tint = palette.statusEnded,
            modifier = Modifier.size(size * 0.56f),
          )
        }
      }
    }
  }
}

@Composable
internal fun ArchiveBlockedCard(
  reason: ArchiveBlockReason,
  strings: ArchiveSearchStrings,
  palette: ArchiveSearchPalette,
  modifier: Modifier = Modifier,
) {
  Column(
    modifier = modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 32.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Text(
      strings.blockedTitle(reason), style = MaterialTheme.typography.bodyLarge, color = palette.primaryText,
      textAlign = TextAlign.Center,
    )
    Text(
      strings.blockedBody(reason), style = MaterialTheme.typography.bodySmall, color = palette.secondaryText,
      textAlign = TextAlign.Center,
    )
  }
}

@Composable
internal fun ArchiveErrorCard(
  message: String,
  strings: ArchiveSearchStrings,
  palette: ArchiveSearchPalette,
  onRetry: () -> Unit,
  modifier: Modifier = Modifier,
) {
  Column(
    modifier = modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 32.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Text(message, style = MaterialTheme.typography.bodyLarge, color = palette.primaryText, textAlign = TextAlign.Center)
    TextButton(onClick = onRetry) { Text(strings.retry) }
  }
}

@Composable
internal fun SearchSectionHeading(
  title: String,
  palette: ArchiveSearchPalette,
) {
  Text(
    text = title,
    color = palette.mutedText,
    style = MaterialTheme.typography.bodySmall,
    modifier = Modifier
      .fillMaxWidth()
      .padding(start = 20.dp, end = 20.dp, top = 20.dp, bottom = 4.dp)
      .semantics { heading() },
  )
}

/** A chip that filters. The chosen one is a quiet surface, the others are plain words. */
@Composable
internal fun SearchFilterChip(label: String, isSelected: Boolean, palette: ArchiveSearchPalette, onClick: () -> Unit) {
  Text(
    label,
    Modifier
      .clip(CircleShape)
      .background(if (isSelected) palette.chipSelectedBg else Color.Transparent)
      .semantics { selected = isSelected }
      .clickable(role = Role.Tab, onClick = onClick)
      .heightIn(min = 48.dp)
      .wrapContentHeight()
      .padding(horizontal = 16.dp),
    style = MaterialTheme.typography.bodySmall,
    color = if (isSelected) palette.chipSelectedText else palette.secondaryText,
    maxLines = 1,
  )
}

@Composable
internal fun ArchiveEmptyNote(
  text: String,
  palette: ArchiveSearchPalette,
) {
  Box(
    modifier = Modifier
      .fillMaxWidth()
      .padding(horizontal = 24.dp, vertical = 32.dp),
    contentAlignment = Alignment.Center,
  ) {
    Text(
      text = text,
      color = palette.mutedText,
      fontSize = 14.sp,
      textAlign = TextAlign.Center,
    )
  }
}
