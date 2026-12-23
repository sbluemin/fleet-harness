package com.dotobokuri.fleet.nativeapp.ui.home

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
  val palette = rememberHomePalette()
  Surface(
    onClick = onClick,
    modifier = modifier
      .size(44.dp)
      .semantics { contentDescription = contentDescriptionText },
    shape = CircleShape,
    color = palette.floatingSurface,
    border = BorderStroke(1.dp, palette.hairline),
    shadowElevation = if (palette.isDark) 0.dp else 1.dp,
  ) {
    Box(contentAlignment = Alignment.Center) {
      content()
    }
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

@Composable
internal fun HomeConsolePill(
  consoleLabel: String,
  connectionStatus: HomeConnectionStatus,
  onClick: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val palette = rememberHomePalette()
  val initial = consoleLabel.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "F"
  val dotColor = connectionDotColor(connectionStatus, palette)
  val isKorean = com.dotobokuri.fleet.nativeapp.settings.isAppKorean()
  val a11yLabel = if (isKorean) {
    "콘솔 관리, $consoleLabel, ${connectionStatus.labelKo}"
  } else {
    "Manage consoles, $consoleLabel, ${connectionStatus.labelEn}"
  }

  Surface(
    onClick = onClick,
    modifier = modifier
      .heightIn(min = 44.dp)
      .semantics {
        contentDescription = a11yLabel
      },
    shape = CircleShape,
    color = palette.floatingSurface,
    border = BorderStroke(1.dp, palette.hairline),
    shadowElevation = if (palette.isDark) 0.dp else 1.dp,
  ) {
    Row(
      modifier = Modifier
        .padding(horizontal = 8.dp, vertical = 6.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
      val fontScale = androidx.compose.ui.platform.LocalDensity.current.fontScale
      val badgeSize = homeConsolePillBadgeSize(fontScale)
      Box(
        modifier = Modifier
          .size(badgeSize)
          .clip(CircleShape)
          .background(palette.monogramBg),
        contentAlignment = Alignment.Center,
      ) {
        Text(
          text = initial,
          color = palette.monogramText,
          fontSize = 12.sp,
          fontWeight = FontWeight.SemiBold,
          maxLines = 1,
        )
      }

      Text(
        text = consoleLabel.ifBlank { "Fleet Console" },
        style = MaterialTheme.typography.titleSmall.copy(
          fontWeight = FontWeight.SemiBold,
          fontSize = 15.sp,
        ),
        color = palette.primaryText,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.weight(1f),
      )

      Box(
        modifier = Modifier
          .size(8.dp)
          .clip(CircleShape)
          .background(dotColor),
      )

      Icon(
        imageVector = Icons.Rounded.KeyboardArrowDown,
        contentDescription = null,
        tint = palette.mutedText,
        modifier = Modifier.size(18.dp),
      )
    }
  }
}

private fun homeConsolePillBadgeSize(fontScale: Float): Dp = (28f * fontScale.coerceIn(1f, 1.55f)).dp

/**
 * Height of [HomeFloatingTopBar] below the status bar: 10dp vertical padding around the
 * 44dp controls, or around the console pill once its badge (plus 6dp padding each side)
 * outgrows them at large font scales. Its top fade ends here.
 */
internal fun homeFloatingTopBarHeight(fontScale: Float): Dp =
  20.dp + maxOf(44.dp, homeConsolePillBadgeSize(fontScale) + 12.dp)

@Composable
internal fun HomeFloatingTopBar(
  consoleLabel: String,
  connectionStatus: HomeConnectionStatus,
  onOpenDrawer: () -> Unit,
  onOpenConsoleManager: () -> Unit,
  onOpenCreate: (() -> Unit)? = null,
  onOpenSearch: (() -> Unit)? = null,
  modifier: Modifier = Modifier,
) {
  val palette = rememberHomePalette()
  val topFadeBrush = remember(palette) {
    Brush.verticalGradient(
      colors = listOf(
        palette.canvas,
        palette.canvas.copy(alpha = 0.94f),
        palette.canvas.copy(alpha = 0f),
      ),
    )
  }
  Row(
    modifier = modifier
      .fillMaxWidth()
      .background(topFadeBrush)
      .statusBarsPadding()
      .padding(horizontal = 16.dp, vertical = 10.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    val isKorean = com.dotobokuri.fleet.nativeapp.settings.isAppKorean()
    HomeFloatingMenuButton(
      onClick = onOpenDrawer,
      contentDescriptionText = if (isKorean) "탐색 서랍 열기" else "Open navigation drawer",
    )

    HomeConsolePill(
      consoleLabel = consoleLabel,
      connectionStatus = connectionStatus,
      onClick = onOpenConsoleManager,
      modifier = Modifier.weight(1f),
    )

    if (onOpenSearch != null) {
      HomeCircularIconButton(
        onClick = onOpenSearch,
        contentDescriptionText = if (isKorean) "전체 검색" else "Search",
      ) {
        Icon(Icons.Rounded.Search, contentDescription = null, tint = palette.primaryText, modifier = Modifier.size(21.dp))
      }
    }
    if (onOpenCreate != null) {
      HomeCircularIconButton(
        onClick = onOpenCreate,
        contentDescriptionText = if (isKorean) "새로 만들기" else "Create new",
      ) {
        Icon(
          imageVector = Icons.Rounded.Add,
          contentDescription = null,
          tint = palette.primaryText,
          modifier = Modifier.size(21.dp),
        )
      }
    }
  }
}

@Composable
internal fun HomeHeroHeader(
  consoleLabel: String,
  commodoreCount: Int,
  isLoading: Boolean,
  hasError: Boolean,
  selectedCommodore: CommodoreItem?,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  onResumeSelected: (CommodoreItem) -> Unit,
  modifier: Modifier = Modifier,
) {
  val palette = rememberHomePalette()

  Column(
    modifier = modifier
      .fillMaxWidth()
      .padding(start = 20.dp, end = 20.dp, top = 42.dp, bottom = 30.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    if (selectedCommodore == null) {
      Text(
        text = consoleLabel.ifBlank { "Fleet Console" },
        style = MaterialTheme.typography.headlineSmall.copy(
          fontWeight = FontWeight.Bold,
          letterSpacing = (-0.3).sp,
        ),
        color = palette.primaryText,
        textAlign = TextAlign.Center,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
      )
      Spacer(modifier = Modifier.height(6.dp))
      val isKorean = com.dotobokuri.fleet.nativeapp.settings.isAppKorean()
      val subtitle = when {
        isLoading && commodoreCount == 0 -> if (isKorean) "사령관 목록을 불러오는 중" else "Loading Commodores"
        hasError && commodoreCount == 0 -> if (isKorean) "사령관 목록을 불러오지 못했습니다" else "Could not load Commodores"
        else -> if (isKorean) "사령관 · ${commodoreCount}명" else "Commodores · $commodoreCount"
      }
      Text(
        text = subtitle,
        style = MaterialTheme.typography.bodyMedium,
        color = palette.mutedText,
        textAlign = TextAlign.Center,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
      )
    } else {
      val recentSummary = homePreviewText(selectedCommodore, com.dotobokuri.fleet.nativeapp.settings.isAppKorean())

      Column(
        modifier = Modifier
          .clip(RoundedCornerShape(20.dp))
          .clickable(
            role = Role.Button,
            onClick = { onResumeSelected(selectedCommodore) },
          )
          .padding(horizontal = 16.dp, vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
      ) {
        Box(
          modifier = Modifier.size(48.dp),
          contentAlignment = Alignment.Center,
        ) {
          commodoreAvatar(selectedCommodore)
        }
        Spacer(modifier = Modifier.height(10.dp))
        Text(
          text = selectedCommodore.name,
          style = MaterialTheme.typography.headlineSmall.copy(
            fontWeight = FontWeight.Bold,
            letterSpacing = (-0.3).sp,
          ),
          color = palette.primaryText,
          textAlign = TextAlign.Center,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
        Spacer(modifier = Modifier.height(4.dp))
        Text(
          text = recentSummary,
          style = MaterialTheme.typography.bodyMedium,
          color = palette.mutedText,
          textAlign = TextAlign.Center,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
      }

      Spacer(modifier = Modifier.height(16.dp))

      Surface(
        onClick = { onResumeSelected(selectedCommodore) },
        modifier = Modifier
          .fillMaxWidth()
          .widthIn(max = 440.dp)
          .heightIn(min = 68.dp),
        shape = RoundedCornerShape(20.dp),
        color = palette.floatingSurface,
        border = BorderStroke(1.dp, palette.hairlineStrong),
      ) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 12.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Box(
            modifier = Modifier
              .size(42.dp)
              .clip(RoundedCornerShape(12.dp))
              .background(palette.summaryBadgeBg),
            contentAlignment = Alignment.Center,
          ) {
            Icon(
              imageVector = Icons.Outlined.ChatBubbleOutline,
              contentDescription = null,
              tint = palette.summaryBadgeIcon,
              modifier = Modifier.size(20.dp),
            )
          }
          Spacer(modifier = Modifier.width(12.dp))
          Column(modifier = Modifier.weight(1f)) {
            Text(
              text = selectedCommodore.name,
              style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
              color = palette.primaryText,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
            Spacer(modifier = Modifier.height(2.dp))
            Text(
              text = recentSummary,
              style = MaterialTheme.typography.bodySmall,
              color = palette.mutedText,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
          Spacer(modifier = Modifier.width(8.dp))
          Icon(
            imageVector = Icons.Rounded.ChevronRight,
            contentDescription = if (com.dotobokuri.fleet.nativeapp.settings.isAppKorean()) "대화 이어가기" else "Continue chat",
            tint = palette.mutedText,
            modifier = Modifier.size(20.dp),
          )
        }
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

// Both the rendered text and the merged accessibility label use this safe value.
internal fun homePreviewText(commodore: CommodoreItem, isKorean: Boolean = true): String =
  commodore.preview?.takeIf { it.isNotBlank() } ?: if (isKorean) "아직 대화가 없습니다" else "No messages yet"

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun HomeCommodoreRow(
  commodore: CommodoreItem,
  isSelected: Boolean,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  onClick: () -> Unit,
  modifier: Modifier = Modifier,
  compact: Boolean = false,
  objectiveChips: List<HomeActiveObjectiveItem> = emptyList(),
  onOpenObjective: ((commodoreId: String, objectiveId: String) -> Unit)? = null,
  onLongClick: (() -> Unit)? = null,
) {
  val palette = rememberHomePalette()
  val previewText = homePreviewText(commodore, com.dotobokuri.fleet.nativeapp.settings.isAppKorean())
  val count = LocalAttentionUiBridge.current?.counts?.byOwnerId?.get(commodore.id) ?: 0
  val statusDot = commodoreStatusDotColor(commodore.homeStatus(count), palette)
  val horizontalOuterPadding = if (isSelected) 12.dp else 0.dp
  val horizontalInnerPadding = (if (compact) 16.dp else 24.dp) - horizontalOuterPadding

  val containerModifier = modifier
    .fillMaxWidth()
    .padding(horizontal = horizontalOuterPadding, vertical = if (isSelected) 2.dp else 0.dp)

  val rowContent: @Composable () -> Unit = {
    Column(modifier = Modifier.fillMaxWidth()) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .heightIn(min = if (compact) 64.dp else 76.dp)
          .combinedClickable(
            interactionSource = remember { MutableInteractionSource() },
            indication = ripple(),
            role = Role.Button,
            onClick = onClick,
            onLongClick = onLongClick,
          )
          .padding(horizontal = horizontalInnerPadding, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Box(
          modifier = Modifier.size(44.dp),
          contentAlignment = Alignment.Center,
        ) {
          commodoreAvatar(commodore)
        }

        Spacer(modifier = Modifier.width(14.dp))

        Column(modifier = Modifier.weight(1f)) {
          Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            Text(
              text = commodore.name,
              style = MaterialTheme.typography.titleMedium.copy(
                fontWeight = FontWeight.SemiBold,
                fontSize = 16.sp,
              ),
              color = palette.primaryText,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.weight(1f, fill = false),
            )
            if (count > 0) AttentionCountBadge(count)
            if (statusDot != null) {
              Box(
                modifier = Modifier
                  .size(7.dp)
                  .clip(CircleShape)
                  .background(statusDot),
              )
            }
          }
          Spacer(modifier = Modifier.height(2.dp))
          Text(
            text = previewText,
            style = MaterialTheme.typography.bodyMedium.copy(fontSize = 14.sp),
            color = palette.mutedText,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }

      if (!compact && objectiveChips.isNotEmpty() && onOpenObjective != null) {
        Column(
          modifier = Modifier
            .fillMaxWidth()
            .padding(
              start = horizontalInnerPadding + 58.dp,
              end = horizontalInnerPadding,
              bottom = 10.dp,
            ),
          verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          objectiveChips.forEach { chip ->
            HomeCommodoreObjectiveChip(
              item = chip,
              onClick = { onOpenObjective(chip.commodoreId, chip.id) },
            )
          }
        }
      }
    }
  }

  if (isSelected) {
    Surface(
      modifier = containerModifier,
      shape = RoundedCornerShape(16.dp),
      color = palette.selectedRowBg,
      border = BorderStroke(1.dp, palette.hairline),
    ) {
      rowContent()
    }
  } else {
    Box(modifier = containerModifier) {
      rowContent()
    }
  }
}

private const val HOME_OBJECTIVE_CHIP_LIMIT = 3

internal fun prioritizeHomeObjectiveChips(
  items: List<HomeActiveObjectiveItem>,
  limit: Int = HOME_OBJECTIVE_CHIP_LIMIT,
): List<HomeActiveObjectiveItem> = HomeActiveObjectivesCodec.sort(items).take(limit)

@Composable
internal fun HomeFlowObjectivesCard(
  activeObjectivesState: HomeActiveObjectivesState,
  onOpenObjectives: () -> Unit,
  onOpenObjective: ((commodoreId: String, objectiveId: String) -> Unit)? = null,
  modifier: Modifier = Modifier,
) {
  val palette = rememberHomePalette()
  val isKorean = com.dotobokuri.fleet.nativeapp.settings.isAppKorean()
  val flowTitle = if (isKorean) "플로우" else "Flow"
  val allObjectivesLabel = if (isKorean) "전체 목표" else "All objectives"
  val readyItems = (activeObjectivesState as? HomeActiveObjectivesState.Ready)?.items.orEmpty()
  val displayedItems = remember(readyItems) {
    readyItems.filter { it.tone == HomeObjectiveTone.RUNNING }.take(HOME_OBJECTIVE_CHIP_LIMIT)
  }
  val subtitle = if (activeObjectivesState == HomeActiveObjectivesState.Loading) {
    if (isKorean) "진행 중인 목표를 확인하는 중…" else "Checking active objectives…"
  } else allObjectivesLabel

  Column(
    modifier = modifier
      .fillMaxWidth()
      .padding(horizontal = 20.dp, vertical = 6.dp),
    verticalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Surface(
      onClick = onOpenObjectives,
      modifier = Modifier
        .fillMaxWidth()
        .heightIn(min = 56.dp)
        .semantics { contentDescription = allObjectivesLabel },
      shape = RoundedCornerShape(16.dp),
      color = palette.subtleSurface,
      border = BorderStroke(1.dp, palette.hairline),
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Box(
          modifier = Modifier
            .size(36.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(palette.tabIndicatorBg),
          contentAlignment = Alignment.Center,
        ) {
          Icon(
            imageVector = Icons.Outlined.TrackChanges,
            contentDescription = null,
            tint = palette.primaryText,
            modifier = Modifier.size(19.dp),
          )
        }
        Spacer(modifier = Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f)) {
          Text(
            text = flowTitle,
            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
            color = palette.primaryText,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
          Text(
            text = subtitle,
            style = MaterialTheme.typography.bodySmall,
            color = palette.mutedText,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
        Icon(
          imageVector = Icons.Rounded.ChevronRight,
          contentDescription = null,
          tint = palette.mutedText,
          modifier = Modifier.size(20.dp),
        )
      }
    }

    if (displayedItems.isNotEmpty() && onOpenObjective != null) {
      displayedItems.forEach { item ->
        HomeCommodoreObjectiveChip(
          item = item,
          isKorean = isKorean,
          showOwnerName = true,
          onClick = { onOpenObjective(item.commodoreId, item.id) },
        )
      }
    }
  }
}

@Composable
private fun HomeCommodoreObjectiveChip(
  item: HomeActiveObjectiveItem,
  onClick: () -> Unit,
  isKorean: Boolean = com.dotobokuri.fleet.nativeapp.settings.isAppKorean(),
  showOwnerName: Boolean = false,
) {
  val palette = rememberHomePalette()
  val (pillLabel, pillBg, pillFg) = when {
    item.tone == HomeObjectiveTone.RUNNING ->
      Triple(if (isKorean) "진행" else "Active", palette.statusAuroraBg, palette.statusAurora)
    item.tone == HomeObjectiveTone.AWAITING && item.reviewKind == "criteria" ->
      Triple(if (isKorean) "응답" else "Criteria", palette.statusPositiveBg, palette.statusPositive)
    item.tone == HomeObjectiveTone.AWAITING ->
      Triple(if (isKorean) "검토" else "Review", palette.statusApexBg, palette.statusApex)
    else ->
      Triple(if (isKorean) "대기" else "Idle", palette.tabIndicatorBg, palette.secondaryText)
  }
  val toneLabel = item.tone.label(isKorean)
  val isSwarm = com.dotobokuri.fleet.nativeapp.objectives.isSwarmExecutionMode(item.executionMode)
  val a11yText = buildList {
    if (isSwarm) add(com.dotobokuri.fleet.nativeapp.objectives.swarmAccessibilityLabel(isKorean))
    add(item.title)
    if (showOwnerName) add(item.commodoreName)
    add(toneLabel)
    item.progressLabel?.takeIf(String::isNotBlank)?.let(::add)
  }.joinToString(", ")

  Surface(
    onClick = onClick,
    modifier = Modifier
      .fillMaxWidth()
      .heightIn(min = 44.dp)
      .semantics { contentDescription = a11yText },
    shape = RoundedCornerShape(12.dp),
    color = palette.subtleSurface,
    border = BorderStroke(1.dp, palette.hairline),
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 12.dp, vertical = 9.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Surface(
        shape = RoundedCornerShape(6.dp),
        color = pillBg,
      ) {
        Text(
          text = pillLabel,
          style = MaterialTheme.typography.labelSmall.copy(
            fontWeight = FontWeight.SemiBold,
            fontSize = 11.sp,
          ),
          color = pillFg,
          maxLines = 1,
          modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
        )
      }
      com.dotobokuri.fleet.nativeapp.objectives.SwarmTitleText(
        title = item.title,
        isSwarm = isSwarm,
        style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
        color = palette.primaryText,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        korean = isKorean,
        modifier = Modifier.weight(1f),
      )
      if (showOwnerName) {
        Text(
          text = item.commodoreName,
          style = MaterialTheme.typography.labelSmall,
          color = palette.mutedText,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
      if (!item.progressLabel.isNullOrBlank()) {
        Text(
          text = item.progressLabel,
          style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
          color = palette.secondaryText,
          maxLines = 1,
        )
      }
      Icon(
        imageVector = Icons.Rounded.ChevronRight,
        contentDescription = null,
        tint = palette.mutedText,
        modifier = Modifier.size(16.dp),
      )
    }
  }
}

@Composable
internal fun HomeConversationHeader(
  profileSession: com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle?,
  profileKorean: Boolean,
  onRequest: (OwnerConversationRequest) -> Unit,
  commodore: CommodoreItem,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  avatarLooks: Map<String, com.dotobokuri.fleet.nativeapp.data.AvatarLook>,
  showBackButton: Boolean,
  onBack: () -> Unit,
  onOpenDrawer: (() -> Unit)? = null,
  modifier: Modifier = Modifier,
) {
  val palette = rememberHomePalette()
  val statusDot = commodoreStatusDotColor(commodore.status, palette)

  Box(
    modifier = modifier
      .fillMaxWidth()
      .statusBarsPadding()
      .windowInsetsPadding(
        WindowInsets.navigationBars
          .union(WindowInsets.displayCutout)
          .only(WindowInsetsSides.Horizontal),
      )
      .padding(horizontal = 16.dp, vertical = 10.dp),
    contentAlignment = Alignment.TopCenter,
  ) {
    val isKorean = com.dotobokuri.fleet.nativeapp.settings.isAppKorean()
    if (showBackButton) {
      HomeFloatingBackButton(onBack, if (isKorean) "홈으로 돌아가기" else "Back to Home", Modifier.align(Alignment.TopStart))
    }
    if (onOpenDrawer != null) {
      HomeFloatingMenuButton(onOpenDrawer, if (isKorean) "탐색 서랍 열기" else "Open navigation drawer", Modifier.align(Alignment.TopEnd))
    }
    // Avatar and name open the commodore detail screen (6272638ac), not a menu.
    val liveContext = rememberLiveCommodoreContext(profileSession, commodore.id, profileKorean)
    CommodoreToolsMenu(profileSession, commodore, profileKorean, commodoreAvatar, avatarLooks, onRequest) {
      Column(
        modifier = Modifier.padding(horizontal = 54.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
      ) {
        commodoreAvatar(commodore)
        Spacer(Modifier.height(4.dp))
        Surface(
          shape = CircleShape,
          color = palette.floatingSurface,
          border = BorderStroke(1.dp, palette.hairline),
        ) {
          Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            if (statusDot != null) {
              Box(Modifier.size(6.dp).clip(CircleShape).background(statusDot))
            }
            Text(
              text = commodore.name,
              style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
              color = palette.primaryText,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.weight(1f, fill = false).semantics { contentDescription = "${commodore.name}, ${commodore.status.label(isKorean)}" },
            )
            CompactHeaderContextMeter(liveContext, palette, profileKorean)
            if (profileSession != null) {
              Icon(
                imageVector = Icons.Rounded.ChevronRight,
                contentDescription = null,
                tint = palette.mutedText,
                modifier = Modifier.size(16.dp),
              )
            }
          }
        }
      }
    }
  }
}

@Composable
internal fun HomeBottomTabBar(
  activeTab: HomeTab,
  reducedMotion: Boolean,
  onSelectTab: (HomeTab) -> Unit,
  modifier: Modifier = Modifier,
  applyNavigationBarPadding: Boolean = true,
  moreBadgeCount: Int = 0,
  moreBadgeUrgent: Boolean = false,
  containerColor: Color? = null,
  showTopHairline: Boolean = true,
) {
  val palette = rememberHomePalette()
  val tabs = HomeTab.entries
  val targetIndex = tabs.indexOf(activeTab).coerceAtLeast(0).toFloat()
  val animatedIndex by animateFloatAsState(
    targetValue = targetIndex,
    animationSpec = if (reducedMotion) {
      snap()
    } else {
      tween(durationMillis = HomeMotionSpecs.TAB_MS, easing = HomeMotionSpecs.EaseOut)
    },
    label = "homeTabIndicator",
  )

  val barModifier = modifier
    .fillMaxWidth()
    .background(containerColor ?: palette.canvas)
    .let { if (applyNavigationBarPadding) it.navigationBarsPadding() else it }

  Column(modifier = barModifier) {
    Box(
      modifier = Modifier
        .fillMaxWidth()
        .height(0.5.dp)
        .background(if (showTopHairline) palette.hairline else Color.Transparent),
    )

    BoxWithConstraints(
      modifier = Modifier
        .fillMaxWidth()
        .height(48.dp)
        .padding(horizontal = 8.dp),
    ) {
      val slotWidthPx = constraints.maxWidth / tabs.size.toFloat()
      val pillWidth = 64.dp
      val pillHeight = 40.dp

      // Sliding active capsule behind the active icon.
      Box(
        modifier = Modifier
          .fillMaxHeight()
          .width(maxWidth / tabs.size)
          .offset {
            IntOffset(x = (animatedIndex * slotWidthPx).roundToInt(), y = 0)
          },
        contentAlignment = Alignment.Center,
      ) {
        Box(
          modifier = Modifier
            .size(width = pillWidth, height = pillHeight)
            .clip(CircleShape)
            .background(palette.tabIndicatorBg),
        )
      }

      Row(
        modifier = Modifier.fillMaxWidth().fillMaxHeight(),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        val isKorean = com.dotobokuri.fleet.nativeapp.settings.isAppKorean()
        tabs.forEach { tab ->
          val isSelected = tab == activeTab
          val icon = when (tab) {
            HomeTab.HOME -> if (isSelected) Icons.Rounded.Home else Icons.Outlined.Home
            HomeTab.CONVERSATION -> if (isSelected) Icons.Rounded.ChatBubble else Icons.Outlined.ChatBubbleOutline
            HomeTab.MORE -> if (isSelected) Icons.Rounded.GridView else Icons.Outlined.GridView
          }

          Box(
            modifier = Modifier
              .weight(1f)
              .fillMaxHeight()
              .semantics {
                selected = isSelected
                contentDescription = tab.label(isKorean)
              }
              .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                role = Role.Tab,
                onClick = { onSelectTab(tab) },
              ),
            contentAlignment = Alignment.Center,
          ) {
            Box(contentAlignment = Alignment.Center) {
              Icon(
                imageVector = icon,
                contentDescription = null,
                tint = if (isSelected) palette.primaryText else palette.mutedText,
                modifier = Modifier.size(23.dp),
              )
              if (tab == HomeTab.MORE && moreBadgeCount > 0) {
                AttentionCountBadge(
                  count = moreBadgeCount,
                  urgent = moreBadgeUrgent,
                  modifier = Modifier
                    .align(Alignment.TopEnd)
                    .offset(x = 12.dp, y = (-8).dp)
                    .background(palette.subtleSurface, CircleShape),
                )
              }
            }
          }
        }
      }
    }
  }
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
