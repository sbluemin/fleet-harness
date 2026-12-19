package com.dotobokuri.fleet.nativeapp.presence

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.Devices
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material.icons.outlined.PhoneIphone
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale
import com.dotobokuri.fleet.nativeapp.ui.home.HomeMotionSpecs
import com.dotobokuri.fleet.nativeapp.ui.home.HomePalette
import com.dotobokuri.fleet.nativeapp.ui.home.rememberHomePalette
import java.util.Locale

@Immutable
internal data class PresenceStrings(val isKorean: Boolean) {
  val sheetTitle: String
    get() = if (isKorean) "접속 기기" else "Connected devices"

  val closeLabel: String
    get() = if (isKorean) "닫기" else "Close"

  val thisDeviceBadge: String
    get() = if (isKorean) "이 기기" else "This device"

  fun drawerCountLine(count: Int): String = if (isKorean) {
    "접속 기기 ${count}대"
  } else if (count == 1) {
    "1 connected device"
  } else {
    "$count connected devices"
  }

  fun drawerAccessibilityLabel(count: Int): String = if (isKorean) {
    "접속 기기 ${count}대, 목록 보기"
  } else {
    "${drawerCountLine(count)}, view list"
  }

  fun stateLabel(state: PresenceDeviceState): String = when (state) {
    PresenceDeviceState.ONLINE -> if (isKorean) "접속 중" else "Online"
    PresenceDeviceState.AWAY -> if (isKorean) "자리 비움" else "Away"
  }

  fun kindLabel(kind: PresenceDeviceKind): String = when (kind) {
    PresenceDeviceKind.DESKTOP -> if (isKorean) "데스크톱" else "Desktop"
    PresenceDeviceKind.BROWSER -> if (isKorean) "브라우저" else "Browser"
    PresenceDeviceKind.IOS -> "iOS"
    PresenceDeviceKind.ANDROID -> "Android"
  }

  fun deviceRowAccessibility(row: PresenceDeviceRow, isSelf: Boolean): String = buildString {
    append(row.name)
    if (isSelf) {
      append(", ")
      append(thisDeviceBadge)
    }
    append(", ")
    append(kindLabel(row.kind))
    append(", ")
    append(stateLabel(row.state))
  }

  companion object {
    fun forLocale(locale: Locale = Locale.getDefault()): PresenceStrings =
      PresenceStrings(isKorean = locale.language.equals("ko", ignoreCase = true))
  }
}

internal fun presenceDeviceIcon(kind: PresenceDeviceKind): ImageVector = when (kind) {
  PresenceDeviceKind.DESKTOP -> Icons.Outlined.Computer
  PresenceDeviceKind.BROWSER -> Icons.Outlined.Language
  PresenceDeviceKind.IOS -> Icons.Outlined.PhoneIphone
  PresenceDeviceKind.ANDROID -> Icons.Outlined.PhoneAndroid
}

@Composable
internal fun DrawerConnectedDevicesRow(
  deviceCount: Int,
  onClick: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val palette = rememberHomePalette()
  val appLocale = rememberAppLocale()
  val strings = remember(appLocale) { PresenceStrings.forLocale(appLocale) }
  val countLabel = strings.drawerCountLine(deviceCount)
  val a11yLabel = strings.drawerAccessibilityLabel(deviceCount)

  Surface(
    onClick = onClick,
    modifier = modifier
      .fillMaxWidth()
      .heightIn(min = 44.dp)
      .semantics(mergeDescendants = true) {
        contentDescription = a11yLabel
      },
    shape = RoundedCornerShape(12.dp),
    color = palette.subtleSurface,
    border = BorderStroke(1.dp, palette.hairline),
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 12.dp, vertical = 10.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Icon(
        imageVector = Icons.Outlined.Devices,
        contentDescription = null,
        tint = palette.secondaryText,
        modifier = Modifier.size(18.dp),
      )
      Spacer(modifier = Modifier.width(10.dp))
      Text(
        text = countLabel,
        style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
        color = palette.primaryText,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.weight(1f),
      )
      Spacer(modifier = Modifier.width(8.dp))
      Icon(
        imageVector = Icons.Rounded.ChevronRight,
        contentDescription = null,
        tint = palette.mutedText,
        modifier = Modifier.size(18.dp),
      )
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PresenceDevicesSheet(
  consoleLabel: String,
  payload: PresenceDevicesPayload,
  reducedMotion: Boolean,
  onDismiss: () -> Unit,
) {
  val palette = rememberHomePalette()
  val appLocale = rememberAppLocale()
  val strings = remember(appLocale) { PresenceStrings.forLocale(appLocale) }
  val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

  val fadeSpec = remember(reducedMotion) {
    if (reducedMotion) {
      null
    } else {
      tween<Float>(
        durationMillis = PresenceProtocol.DEVICE_TRANSITION_MS,
        easing = HomeMotionSpecs.EaseOut,
      )
    }
  }
  val placementSpec = remember(reducedMotion) {
    if (reducedMotion) {
      null
    } else {
      tween<IntOffset>(
        durationMillis = PresenceProtocol.DEVICE_TRANSITION_MS,
        easing = HomeMotionSpecs.EaseOut,
      )
    }
  }

  ModalBottomSheet(
    onDismissRequest = onDismiss,
    sheetState = sheetState,
    containerColor = palette.canvas,
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .navigationBarsPadding(),
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(start = 20.dp, end = 12.dp, top = 4.dp, bottom = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Column(modifier = Modifier.weight(1f)) {
          Text(
            text = strings.sheetTitle,
            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
            color = palette.primaryText,
            modifier = Modifier.semantics { heading() },
          )
          Spacer(modifier = Modifier.height(2.dp))
          Text(
            text = "${consoleLabel.ifBlank { "Fleet Console" }} · ${strings.drawerCountLine(payload.devices.size)}",
            style = MaterialTheme.typography.bodySmall,
            color = palette.mutedText,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
        TextButton(onClick = onDismiss) {
          Text(strings.closeLabel)
        }
      }

      Box(
        modifier = Modifier
          .fillMaxWidth()
          .height(0.5.dp)
          .background(palette.hairline),
      )

      LazyColumn(
        modifier = Modifier
          .fillMaxWidth()
          .heightIn(max = 420.dp),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        items(
          items = payload.devices,
          key = { it.id },
        ) { device ->
          PresenceDeviceRowItem(
            device = device,
            isSelf = device.id == payload.selfId,
            strings = strings,
            palette = palette,
            reducedMotion = reducedMotion,
            modifier = Modifier.animateItem(
              fadeInSpec = fadeSpec,
              placementSpec = placementSpec,
              fadeOutSpec = fadeSpec,
            ),
          )
        }
      }
    }
  }
}

@Composable
private fun PresenceDeviceRowItem(
  device: PresenceDeviceRow,
  isSelf: Boolean,
  strings: PresenceStrings,
  palette: HomePalette,
  reducedMotion: Boolean,
  modifier: Modifier = Modifier,
) {
  val isAway = device.state == PresenceDeviceState.AWAY
  val rowAlpha by animateFloatAsState(
    targetValue = if (isAway) 0.62f else 1f,
    animationSpec = if (reducedMotion) {
      snap()
    } else {
      tween(
        durationMillis = PresenceProtocol.DEVICE_TRANSITION_MS,
        easing = HomeMotionSpecs.EaseOut,
      )
    },
    label = "presenceDeviceAlpha",
  )
  val dotColor by animateColorAsState(
    targetValue = if (isAway) palette.statusOffline else palette.statusLive,
    animationSpec = if (reducedMotion) {
      snap()
    } else {
      tween(
        durationMillis = PresenceProtocol.DEVICE_TRANSITION_MS,
        easing = HomeMotionSpecs.EaseOut,
      )
    },
    label = "presenceDeviceDotColor",
  )
  val a11yLabel = strings.deviceRowAccessibility(device, isSelf)

  Surface(
    modifier = modifier
      .fillMaxWidth()
      .semantics(mergeDescendants = true) {
        contentDescription = a11yLabel
      },
    shape = RoundedCornerShape(14.dp),
    color = palette.subtleSurface,
    border = BorderStroke(1.dp, if (isSelf) palette.hairlineStrong else palette.hairline),
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .graphicsLayer { alpha = rowAlpha }
        .padding(horizontal = 14.dp, vertical = 12.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Surface(
        modifier = Modifier.size(36.dp),
        shape = RoundedCornerShape(10.dp),
        color = palette.floatingSurface,
        border = BorderStroke(1.dp, palette.hairline),
      ) {
        Box(contentAlignment = Alignment.Center) {
          Icon(
            imageVector = presenceDeviceIcon(device.kind),
            contentDescription = null,
            tint = palette.primaryText,
            modifier = Modifier.size(19.dp),
          )
        }
      }

      Spacer(modifier = Modifier.width(12.dp))

      Column(modifier = Modifier.weight(1f)) {
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Text(
            text = device.name,
            style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.SemiBold),
            color = palette.primaryText,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
          )
          if (isSelf) {
            Surface(
              shape = CircleShape,
              color = palette.tabIndicatorBg,
              border = BorderStroke(1.dp, palette.hairline),
            ) {
              Text(
                text = strings.thisDeviceBadge,
                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
                color = palette.secondaryText,
                maxLines = 1,
                modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
              )
            }
          }
        }
        Spacer(modifier = Modifier.height(2.dp))
        Text(
          text = "${strings.kindLabel(device.kind)} · ${strings.stateLabel(device.state)}",
          style = MaterialTheme.typography.bodySmall,
          color = palette.mutedText,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }

      Spacer(modifier = Modifier.width(10.dp))

      Box(
        modifier = Modifier
          .size(8.dp)
          .clip(CircleShape)
          .background(dotColor),
      )
    }
  }
}
