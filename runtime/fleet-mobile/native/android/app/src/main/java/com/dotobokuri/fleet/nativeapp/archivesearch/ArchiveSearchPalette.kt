package com.dotobokuri.fleet.nativeapp.archivesearch

import android.provider.Settings
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.TrackChanges
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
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
  return remember(isDark, scheme) {
    if (isDark) {
      ArchiveSearchPalette(
        isDark = true,
        canvas = Color(0xFF0B0B0E),
        surface = Color(0xFF17171C),
        subtleSurface = Color(0xFF141419),
        selectedBg = Color(0xFF1C1C23),
        chipBg = Color(0xFF202028),
        chipSelectedBg = Color(0xFFF4F4F6),
        chipSelectedText = Color(0xFF141419),
        hairline = Color(0xFF26262F),
        hairlineStrong = Color(0xFF343440),
        primaryText = Color(0xFFF4F4F6),
        secondaryText = Color(0xFFB4B4BF),
        mutedText = Color(0xFF8E8E9B),
        faintText = Color(0xFF6B6B78),
        statusRunning = Color(0xFF22C55E),
        statusAwaiting = Color(0xFFF59E0B),
        statusDone = Color(0xFF4ADE80),
        statusEnded = Color(0xFF71717A),
        statusError = Color(0xFFF87171),
        avatarBg = Color(0xFF23232D),
        avatarTint = Color(0xFFD4D4DF),
      )
    } else {
      ArchiveSearchPalette(
        isDark = false,
        canvas = Color(0xFFFFFFFF),
        surface = Color(0xFFFFFFFF),
        subtleSurface = Color(0xFFF7F7F9),
        selectedBg = Color(0xFFF2F2F6),
        chipBg = Color(0xFFF1F1F5),
        chipSelectedBg = Color(0xFF1C1C1E),
        chipSelectedText = Color(0xFFFFFFFF),
        hairline = Color(0xFFE8E8EE),
        hairlineStrong = Color(0xFFDDDDE5),
        primaryText = Color(0xFF18181B),
        secondaryText = Color(0xFF52525B),
        mutedText = Color(0xFF71717A),
        faintText = Color(0xFF9A9AA6),
        statusRunning = Color(0xFF16A34A),
        statusAwaiting = Color(0xFFD97706),
        statusDone = Color(0xFF16A34A),
        statusEnded = Color(0xFFA1A1AA),
        statusError = Color(0xFFDC2626),
        avatarBg = Color(0xFFEEEEF4),
        avatarTint = Color(0xFF3F3F46),
      )
    }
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
          ObjectiveSearchFace.AWAITING, ObjectiveSearchFace.REVIEW -> palette.statusAwaiting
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
  Surface(
    modifier = modifier
      .fillMaxWidth()
      .padding(horizontal = 16.dp, vertical = 12.dp),
    shape = RoundedCornerShape(20.dp),
    color = palette.surface,
    border = BorderStroke(1.dp, if (palette.isDark) palette.hairline else palette.hairlineStrong),
  ) {
    Column(
      modifier = Modifier.padding(horizontal = 20.dp, vertical = 22.dp),
      horizontalAlignment = Alignment.CenterHorizontally,
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Icon(
        imageVector = Icons.Outlined.Lock,
        contentDescription = null,
        tint = palette.mutedText,
        modifier = Modifier.size(28.dp),
      )
      Text(
        text = strings.blockedTitle(reason),
        color = palette.primaryText,
        fontSize = 15.sp,
        fontWeight = FontWeight.SemiBold,
        textAlign = TextAlign.Center,
      )
      Text(
        text = strings.blockedBody(reason),
        color = palette.secondaryText,
        fontSize = 13.sp,
        lineHeight = 18.sp,
        textAlign = TextAlign.Center,
      )
    }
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
  Surface(
    modifier = modifier
      .fillMaxWidth()
      .padding(horizontal = 16.dp, vertical = 12.dp),
    shape = RoundedCornerShape(20.dp),
    color = palette.surface,
    border = BorderStroke(1.dp, if (palette.isDark) palette.hairline else palette.hairlineStrong),
  ) {
    Column(
      modifier = Modifier.padding(horizontal = 20.dp, vertical = 20.dp),
      horizontalAlignment = Alignment.CenterHorizontally,
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Text(
        text = message,
        color = palette.primaryText,
        fontSize = 14.sp,
        textAlign = TextAlign.Center,
      )
      OutlinedButton(
        onClick = onRetry,
        shape = RoundedCornerShape(999.dp),
        border = BorderStroke(1.dp, palette.hairlineStrong),
      ) {
        Text(
          text = strings.retry,
          color = palette.primaryText,
          fontSize = 13.sp,
          fontWeight = FontWeight.Medium,
        )
      }
    }
  }
}

@Composable
internal fun SearchKindTag(
  label: String,
  palette: ArchiveSearchPalette,
) {
  Text(
    text = label,
    color = palette.mutedText,
    fontSize = 11.sp,
    fontWeight = FontWeight.Medium,
    maxLines = 1,
    overflow = TextOverflow.Ellipsis,
  )
}

@Composable
internal fun SearchSectionHeading(
  title: String,
  palette: ArchiveSearchPalette,
) {
  Text(
    text = title,
    color = palette.mutedText,
    fontSize = 12.sp,
    fontWeight = FontWeight.SemiBold,
    modifier = Modifier
      .fillMaxWidth()
      .padding(start = 18.dp, end = 18.dp, top = 12.dp, bottom = 6.dp),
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

@Composable
internal fun InlineMetaSpacer() {
  Spacer(modifier = Modifier.width(6.dp))
}
