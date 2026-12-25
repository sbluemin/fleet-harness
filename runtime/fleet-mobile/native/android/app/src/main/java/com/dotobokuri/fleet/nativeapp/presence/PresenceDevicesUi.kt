package com.dotobokuri.fleet.nativeapp.presence

import androidx.compose.animation.animateContentSize
import androidx.compose.runtime.key
import androidx.compose.ui.semantics.clearAndSetSemantics
import com.dotobokuri.fleet.nativeapp.ui.FleetGroupNote
import com.dotobokuri.fleet.nativeapp.ui.FleetMotion
import com.dotobokuri.fleet.nativeapp.ui.FleetSheet
import com.dotobokuri.fleet.nativeapp.ui.FleetSpace
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.Devices
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material.icons.outlined.PhoneIphone
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale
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

/** Who is on this Console. The Console name stays with the row that opened the sheet. */
@Composable
internal fun PresenceDevicesSheet(
  consoleLabel: String,
  payload: PresenceDevicesPayload,
  reducedMotion: Boolean,
  onDismiss: () -> Unit,
) {
  val appLocale = rememberAppLocale()
  val strings = remember(appLocale) { PresenceStrings.forLocale(appLocale) }
  FleetSheet(strings.sheetTitle, onDismiss) {
    if (consoleLabel.isNotBlank()) {
      FleetGroupNote(consoleLabel, Modifier.padding(start = 4.dp, end = 4.dp, bottom = 8.dp))
    }
    Column(if (reducedMotion) Modifier else Modifier.animateContentSize(tween(FleetMotion.APPEAR_MS, easing = FleetMotion.Ease))) {
      payload.devices.forEach { device -> key(device.id) { PresenceDeviceRowItem(device, device.id == payload.selfId, strings) } }
    }
  }
}

/** A device that is here says nothing more than its name; one that stepped away says so. */
@Composable
private fun PresenceDeviceRowItem(device: PresenceDeviceRow, isSelf: Boolean, strings: PresenceStrings) {
  val tokens = LocalFleetTokens.current
  val label = strings.deviceRowAccessibility(device, isSelf)
  val second = listOfNotNull(
    strings.thisDeviceBadge.takeIf { isSelf },
    strings.stateLabel(device.state).takeIf { device.state == PresenceDeviceState.AWAY },
  ).joinToString(" · ")
  Row(
    Modifier
      .fillMaxWidth()
      .clearAndSetSemantics { contentDescription = label }
      .heightIn(min = 52.dp)
      .padding(horizontal = FleetSpace.Page, vertical = 6.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Icon(presenceDeviceIcon(device.kind), null, Modifier.size(22.dp), tint = tokens.textPrimary)
    Column(Modifier.weight(1f)) {
      Text(
        device.name, style = MaterialTheme.typography.bodyLarge, color = tokens.textPrimary,
        maxLines = 1, overflow = TextOverflow.Ellipsis,
      )
      if (second.isNotEmpty()) Text(second, style = MaterialTheme.typography.bodySmall, color = tokens.textSecondary)
    }
  }
}
