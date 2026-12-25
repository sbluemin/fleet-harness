package com.dotobokuri.fleet.nativeapp.ui.home

import androidx.compose.material.icons.outlined.Menu
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.runtime.compositionLocalOf
import com.dotobokuri.fleet.nativeapp.attention.AttentionMotionSpecs
import com.dotobokuri.fleet.nativeapp.attention.AttentionReturnOrigin
import com.dotobokuri.fleet.nativeapp.attention.AttentionUiBridge
import com.dotobokuri.fleet.nativeapp.attention.attentionSecondsLeft
import com.dotobokuri.fleet.nativeapp.attention.rememberAttentionClockMillis
import com.dotobokuri.fleet.nativeapp.mongle.ListAvatar
import com.dotobokuri.fleet.nativeapp.ui.FleetIconButton
import com.dotobokuri.fleet.nativeapp.ui.FleetMark
import com.dotobokuri.fleet.nativeapp.ui.FleetRow
import com.dotobokuri.fleet.nativeapp.ui.FleetRowMark
import com.dotobokuri.fleet.nativeapp.ui.FleetShape
import com.dotobokuri.fleet.nativeapp.ui.FleetTitle
import com.dotobokuri.fleet.nativeapp.ui.FleetTopBar
import com.dotobokuri.fleet.nativeapp.ui.label
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.GridView
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ChatBubble
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.GridView
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.outlined.TrackChanges
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dotobokuri.fleet.nativeapp.attention.AttentionCountBadge
import com.dotobokuri.fleet.nativeapp.attention.LocalAttentionUiBridge
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.CommodoreStatus
import java.util.Locale
import kotlin.math.roundToInt

@Immutable
internal data class HomePalette(
  val isDark: Boolean,
  val canvas: Color,
  val floatingSurface: Color,
  val subtleSurface: Color,
  val selectedRowBg: Color,
  val tabIndicatorBg: Color,
  val hairline: Color,
  val hairlineStrong: Color,
  val drawerGlass: Color,
  val drawerBorder: Color,
  val scrim: Color,
  val monogramBg: Color,
  val monogramText: Color,
  val primaryText: Color,
  val secondaryText: Color,
  val mutedText: Color,
  val statusLive: Color,
  val statusWaiting: Color,
  val statusError: Color,
  val statusOffline: Color,
  val statusAurora: Color,
  val statusAuroraBg: Color,
  val statusApex: Color,
  val statusApexBg: Color,
  val statusPositive: Color,
  val statusPositiveBg: Color,
  val statusWarn: Color,
  val statusWarnBg: Color,
  val summaryBadgeBg: Color,
  val summaryBadgeIcon: Color,
)

@Composable
internal fun rememberHomePalette(): HomePalette {
  val scheme = MaterialTheme.colorScheme
  val isDark = scheme.background.luminance() < 0.5f
  val tokens = com.dotobokuri.fleet.nativeapp.ui.fleetTokens(isDark)
  return remember(tokens) {
    HomePalette(
      isDark = tokens.isDark,
      canvas = tokens.canvas,
      floatingSurface = tokens.surfaceCapsule,
      subtleSurface = tokens.surfacePanel,
      selectedRowBg = tokens.rowSelected,
      tabIndicatorBg = tokens.surfaceRaised,
      hairline = tokens.hairline,
      hairlineStrong = tokens.hairlineStrong,
      drawerGlass = tokens.drawerGlass,
      drawerBorder = tokens.drawerRim,
      scrim = tokens.scrim,
      monogramBg = tokens.surfaceRaised,
      monogramText = tokens.textPrimary,
      primaryText = tokens.textPrimary,
      secondaryText = tokens.textSecondary,
      mutedText = tokens.textTertiary,
      statusLive = tokens.positive,
      statusWaiting = tokens.warn,
      statusError = tokens.coral,
      statusOffline = tokens.textTertiary,
      statusAurora = tokens.auroraInk,
      statusAuroraBg = tokens.auroraGlow,
      statusApex = tokens.apexInk,
      statusApexBg = tokens.apexGlow,
      statusPositive = tokens.positiveInk,
      statusPositiveBg = tokens.positiveGlow,
      statusWarn = tokens.warnInk,
      statusWarnBg = tokens.warnGlow,
      summaryBadgeBg = tokens.positiveGlow,
      summaryBadgeIcon = tokens.positiveInk,
    )
  }
}

internal fun connectionDotColor(
  status: HomeConnectionStatus,
  palette: HomePalette,
): Color = when (status) {
  HomeConnectionStatus.LIVE -> palette.statusLive
  HomeConnectionStatus.CONNECTING, HomeConnectionStatus.RECONNECTING -> palette.statusWaiting
  HomeConnectionStatus.FAILED -> palette.statusError
  HomeConnectionStatus.OFFLINE -> palette.statusOffline
}

internal fun CommodoreItem.homeStatus(count: Int): CommodoreStatus = when {
  runPhase == "error" || status == CommodoreStatus.ERROR -> CommodoreStatus.ERROR
  runPhase == "retrying" || status == CommodoreStatus.RETRYING -> CommodoreStatus.RETRYING
  count > 0 -> CommodoreStatus.WAITING
  runPhase == "turn" || status == CommodoreStatus.WORKING -> CommodoreStatus.WORKING
  else -> status
}

internal fun CommodoreItem.homeAvatarState(count: Int): String = when (homeStatus(count)) {
  CommodoreStatus.ERROR, CommodoreStatus.RETRYING -> "error"
  CommodoreStatus.WAITING -> if (count > 0) "decision" else "idle"
  CommodoreStatus.WORKING -> "running"
  else -> "idle"
}

internal fun commodoreStatusDotColor(
  status: CommodoreStatus,
  palette: HomePalette,
): Color? = when (status) {
  CommodoreStatus.WORKING -> palette.statusLive
  CommodoreStatus.WAITING, CommodoreStatus.RETRYING -> palette.statusWaiting
  CommodoreStatus.ERROR -> palette.statusError
  CommodoreStatus.IDLE, CommodoreStatus.OFF, CommodoreStatus.UNKNOWN -> null
}

@Composable
internal fun HomeCircularIconButton(
  onClick: () -> Unit,
  contentDescriptionText: String,
  modifier: Modifier = Modifier,
  content: @Composable () -> Unit,
) {
  Box(
    modifier = modifier
      .size(48.dp)
      .clip(CircleShape)
      .clickable(role = Role.Button, onClick = onClick)
      .semantics { contentDescription = contentDescriptionText },
    contentAlignment = Alignment.Center,
  ) {
    content()
  }
}

@Composable
internal fun HomeFloatingMenuButton(
  onClick: () -> Unit,
  contentDescriptionText: String,
  modifier: Modifier = Modifier,
) {
  val palette = rememberHomePalette()
  HomeCircularIconButton(
    onClick = onClick,
    contentDescriptionText = contentDescriptionText,
    modifier = modifier,
  ) {
    Canvas(modifier = Modifier.size(18.dp)) {
      val stroke = 1.9.dp.toPx()
      val y1 = size.height * 0.34f
      val y2 = size.height * 0.66f
      drawLine(
        color = palette.primaryText,
        start = Offset(size.width * 0.12f, y1),
        end = Offset(size.width * 0.88f, y1),
        strokeWidth = stroke,
        cap = StrokeCap.Round,
      )
      drawLine(
        color = palette.primaryText,
        start = Offset(size.width * 0.12f, y2),
        end = Offset(size.width * 0.68f, y2),
        strokeWidth = stroke,
        cap = StrokeCap.Round,
      )
    }
  }
}

@Composable
internal fun HomeFloatingBackButton(
  onClick: () -> Unit,
  contentDescriptionText: String,
  modifier: Modifier = Modifier,
) {
  val palette = rememberHomePalette()
  HomeCircularIconButton(
    onClick = onClick,
    contentDescriptionText = contentDescriptionText,
    modifier = modifier,
  ) {
    Icon(
      imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
      contentDescription = null,
      tint = palette.primaryText,
      modifier = Modifier.size(20.dp),
    )
  }
}

/** Menu, the console's name, create. The name says so only when the connection is not live. */
@Composable
internal fun HomeTopBar(
  consoleLabel: String,
  connectionStatus: HomeConnectionStatus,
  onOpenDrawer: () -> Unit,
  onOpenConsoleManager: () -> Unit,
  onOpenCreate: (() -> Unit)? = null,
  modifier: Modifier = Modifier,
) {
  val korean = com.dotobokuri.fleet.nativeapp.settings.isAppKorean()
  val tokens = com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens.current
  FleetTopBar(
    modifier = modifier.statusBarsPadding(),
    leading = { FleetIconButton(Icons.Outlined.Menu, if (korean) "탐색 서랍 열기" else "Open navigation drawer", onOpenDrawer) },
    trailing = {
      if (onOpenCreate != null) FleetIconButton(Icons.Rounded.Add, if (korean) "새로 만들기" else "Create new", onOpenCreate)
      else Spacer(Modifier.size(48.dp))
    },
  ) {
    Column(
      Modifier.heightIn(min = 48.dp).clip(FleetShape.Card)
        .clickable(onClickLabel = if (korean) "콘솔 관리" else "Manage consoles", role = Role.Button, onClick = onOpenConsoleManager)
        .padding(horizontal = 12.dp),
      verticalArrangement = Arrangement.Center,
      horizontalAlignment = Alignment.CenterHorizontally,
    ) {
      FleetTitle(consoleLabel.ifBlank { "Fleet Console" })
      if (connectionStatus != HomeConnectionStatus.LIVE) {
        Text(
          connectionStatus.label(korean), maxLines = 1, style = MaterialTheme.typography.bodySmall,
          color = if (connectionStatus == HomeConnectionStatus.FAILED) tokens.coralInk else tokens.textSecondary,
        )
      }
    }
  }
}

@Composable
internal fun HomeSectionHeader(
  title: String,
  modifier: Modifier = Modifier,
) {
  val palette = rememberHomePalette()
  Text(
    text = title,
    style = MaterialTheme.typography.labelLarge.copy(
      fontWeight = FontWeight.Medium,
    ),
    color = palette.mutedText,
    modifier = modifier
      .fillMaxWidth()
      .padding(horizontal = 20.dp, vertical = 6.dp)
      .semantics { heading() },
  )
}

/** Commodores whose newest answer arrived after the person last had that conversation open. */
internal val LocalUnreadCommodores = compositionLocalOf { emptySet<String>() }

@Composable
internal fun HomeCommodoreRow(
  commodore: CommodoreItem,
  isSelected: Boolean,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  onClick: () -> Unit,
  onLongClick: (() -> Unit)? = null,
) {
  val korean = com.dotobokuri.fleet.nativeapp.settings.isAppKorean()
  val waiting = LocalAttentionUiBridge.current?.counts?.byOwnerId?.get(commodore.id) ?: 0
  val status = commodore.homeStatus(waiting)
  val mark = when {
    waiting > 0 || status == CommodoreStatus.WAITING -> FleetMark.NEEDS_YOU
    status == CommodoreStatus.ERROR -> FleetMark.FAILED
    commodore.id in LocalUnreadCommodores.current && !isSelected -> FleetMark.UNREAD
    else -> null
  }
  FleetRow(
    title = commodore.name,
    onClick = onClick,
    onLongClick = onLongClick,
    onLongClickLabel = if (korean) "사령관 메뉴" else "Commodore menu",
    isSelected = isSelected,
    modifier = Modifier.semantics { stateDescription = status.label(korean) },
    leading = { ListAvatar(working = status == CommodoreStatus.WORKING) { commodoreAvatar(commodore) } },
    trailing = mark?.let { { FleetRowMark(it, it.label(korean)) } },
  )
}

/** What waits for the person, as one line. A request that runs out keeps its remaining time. */
@Composable
internal fun HomeAttentionRow(attention: AttentionUiBridge) {
  val first = attention.rows.firstOrNull() ?: return
  val korean = com.dotobokuri.fleet.nativeapp.settings.isAppKorean()
  val tokens = com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens.current
  val total = attention.counts.total
  val now = rememberAttentionClockMillis(active = attention.counts.hasUrgent, clock = attention.clock)
  val left = attention.rows.mapNotNull { it.expiresAt }.minOrNull()?.let { attentionSecondsLeft(it, now) }
  val needsYou = if (korean) "확인 필요" else "Needs you"
  val kind = first.badgeLabel?.takeIf(String::isNotBlank) ?: needsYou
  val what = first.detail.takeUnless { it.isBlank() || it == kind } ?: first.title
  FleetRow(
    title = when {
      total == 1 -> "$kind · $what"
      korean -> "확인 필요 ${total}건"
      else -> "$total need you"
    },
    onClick = { if (total == 1) attention.openRow(first) else attention.openFullList(AttentionReturnOrigin.HOME) },
    leading = {
      Box(Modifier.width(36.dp), contentAlignment = Alignment.Center) {
        Icon(Icons.Outlined.Notifications, needsYou.takeIf { total == 1 && kind != needsYou }, Modifier.size(22.dp), tint = tokens.warnInk)
      }
    },
    trailing = left?.let {
      {
        Text(
          if (korean) "${it}초" else "${it}s", maxLines = 1, style = MaterialTheme.typography.bodySmall,
          color = if (it <= AttentionMotionSpecs.LOW_SECONDS) tokens.coralInk else tokens.warnInk,
        )
      }
    },
  )
}

@Composable
internal fun HomeErrorBanner(
  message: String,
  onRetry: () -> Unit,
  modifier: Modifier = Modifier,
) {
  Surface(
    modifier = modifier
      .fillMaxWidth()
      .padding(horizontal = 16.dp, vertical = 6.dp),
    color = MaterialTheme.colorScheme.errorContainer,
    shape = RoundedCornerShape(16.dp),
  ) {
    Row(
      modifier = Modifier.padding(start = 14.dp, top = 10.dp, bottom = 10.dp, end = 6.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Icon(
        imageVector = Icons.Outlined.ErrorOutline,
        contentDescription = null,
        tint = MaterialTheme.colorScheme.onErrorContainer,
        modifier = Modifier.size(18.dp),
      )
      Spacer(modifier = Modifier.width(10.dp))
      Text(
        text = message,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onErrorContainer,
        modifier = Modifier.weight(1f),
      )
      TextButton(onClick = onRetry) {
        Text(
          text = if (com.dotobokuri.fleet.nativeapp.settings.isAppKorean()) "다시 시도" else "Retry",
          color = MaterialTheme.colorScheme.onErrorContainer,
          fontWeight = FontWeight.SemiBold,
        )
      }
    }
  }
}

@Composable
internal fun HomeLoadingState(
  modifier: Modifier = Modifier,
) {
  val palette = rememberHomePalette()
  Column(
    modifier = modifier
      .fillMaxWidth()
      .padding(horizontal = 24.dp, vertical = 48.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.Center,
  ) {
    CircularProgressIndicator(
      modifier = Modifier.size(26.dp),
      strokeWidth = 2.4.dp,
      color = palette.primaryText,
    )
    Spacer(modifier = Modifier.height(14.dp))
    Text(
      text = if (com.dotobokuri.fleet.nativeapp.settings.isAppKorean()) "사령관 목록을 불러오는 중..." else "Loading Commodores...",
      style = MaterialTheme.typography.bodyMedium,
      color = palette.mutedText,
    )
  }
}

@Composable
internal fun HomeEmptyState(
  onRefresh: () -> Unit,
  onCreateCommodore: (() -> Unit)? = null,
  modifier: Modifier = Modifier,
) {
  val palette = rememberHomePalette()
  val isKorean = com.dotobokuri.fleet.nativeapp.settings.isAppKorean()
  Column(
    modifier = modifier
      .fillMaxWidth()
      .padding(horizontal = 24.dp, vertical = 40.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.Center,
  ) {
    Text(
      text = if (isKorean) "첫 사령관을 만들어 보세요" else "Create your first commodore",
      style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
      color = palette.primaryText,
      textAlign = TextAlign.Center,
    )
    Spacer(modifier = Modifier.height(6.dp))
    Text(
      text = if (isKorean) {
        "사령관이 세션을 묶어 줘요. 만든 뒤에 작전 구역을 추가해 주세요."
      } else {
        "A commodore holds your sessions. After you create one, add Theaters to it."
      },
      style = MaterialTheme.typography.bodyMedium,
      color = palette.mutedText,
      textAlign = TextAlign.Center,
    )
    Spacer(modifier = Modifier.height(18.dp))
    Row(
      horizontalArrangement = Arrangement.spacedBy(10.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      if (onCreateCommodore != null) {
        Button(
          onClick = onCreateCommodore,
          shape = RoundedCornerShape(14.dp),
        ) {
          Text(if (isKorean) "새 사령관" else "New commodore")
        }
      }
      OutlinedButton(
        onClick = onRefresh,
        shape = RoundedCornerShape(14.dp),
        border = BorderStroke(1.dp, palette.hairlineStrong),
      ) {
        Text(
          text = if (isKorean) "새로고침" else "Refresh",
          color = palette.primaryText,
        )
      }
    }
  }
}
