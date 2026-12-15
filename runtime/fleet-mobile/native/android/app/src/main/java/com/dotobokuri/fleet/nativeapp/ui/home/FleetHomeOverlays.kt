package com.dotobokuri.fleet.nativeapp.ui.home

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.Dns
import androidx.compose.material.icons.outlined.GridView
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveSearchHomeEntry
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveSearchStrings
import com.dotobokuri.fleet.nativeapp.archivesearch.SearchReturnTarget
import com.dotobokuri.fleet.nativeapp.attention.AttentionReturnOrigin
import com.dotobokuri.fleet.nativeapp.attention.AttentionSplitSummarySection
import com.dotobokuri.fleet.nativeapp.attention.LocalAttentionUiBridge
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.CommodoreStatus
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceHomeMixedItem
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceHomeRow
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceStrings
import com.dotobokuri.fleet.nativeapp.taskforce.TaskForceSummary
import com.dotobokuri.fleet.nativeapp.taskforce.selectRecentMixedActivity
import com.dotobokuri.fleet.nativeapp.taskforce.taskForceRowTimestamp
import java.text.DateFormat
import java.util.Date
import java.util.Locale

@Composable
internal fun HomeGlassDrawerOverlay(
  progress: () -> Float,
  drawerWidthDp: Dp,
  reducedMotion: Boolean,
  activeTab: HomeTab,
  selectedCommodoreId: String?,
  showConversationPickHint: Boolean,
  commodores: List<CommodoreItem>,
  drawerListState: LazyListState,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  onClose: () -> Unit,
  onSelectHome: () -> Unit,
  onSelectConversation: () -> Unit,
  onSelectMore: () -> Unit,
  onSelectCommodore: (CommodoreItem) -> Unit,
  onOpenSearch: () -> Unit,
  onOpenConsoleManager: () -> Unit,
  taskForces: List<TaskForceSummary> = emptyList(),
  selectedTaskForceId: String? = null,
  avatarLooks: Map<String, AvatarLook> = emptyMap(),
  onSelectTaskForce: ((TaskForceSummary) -> Unit)? = null,
  modifier: Modifier = Modifier,
) {
  val palette = rememberHomePalette()
  val tfStrings = remember { TaskForceStrings.forLocale() }
  val memberNameById = remember(commodores) { commodores.associate { it.id to it.name } }
  val memberName: (String) -> String = { id -> memberNameById[id] ?: tfStrings.commodoreFallback }
  val density = LocalDensity.current
  val drawerWidthPx = with(density) { drawerWidthDp.toPx() }
  val drawerWashBrush = remember(palette) {
    Brush.linearGradient(listOf(palette.canvas.copy(alpha = 0.86f), palette.drawerGlass))
  }

  Box(modifier = modifier.fillMaxSize()) {
    // Scrim
    Box(
      modifier = Modifier
        .fillMaxSize()
        .graphicsLayer { alpha = progress().coerceIn(0f, 1f) }
        .background(palette.scrim)
        .clickable(
          interactionSource = remember { MutableInteractionSource() },
          indication = null,
          onClickLabel = "탐색 서랍 닫기",
          onClick = onClose,
        ),
    )

    // Left glass drawer surface
    Surface(
      modifier = Modifier
        .width(drawerWidthDp)
        .fillMaxHeight()
        .graphicsLayer {
          val clampedProgress = progress().coerceIn(0f, 1f)
          if (reducedMotion) {
            alpha = clampedProgress
          } else {
            translationX = -drawerWidthPx * (1f - clampedProgress)
          }
        },
      shape = RoundedCornerShape(topEnd = 24.dp, bottomEnd = 24.dp),
      color = palette.drawerGlass.copy(alpha = 0.96f),
      border = BorderStroke(1.dp, palette.drawerBorder),
      shadowElevation = 6.dp,
    ) {
      Column(
        modifier = Modifier
          .fillMaxSize()
          // Diffuse the backing surface with a translucent wash instead of continuously
          // blurring every live 3D surface behind the moving panel.
          .background(drawerWashBrush)
          .statusBarsPadding()
          .navigationBarsPadding(),
      ) {
        // Primary 3 destinations + close button
        Column(
          modifier = Modifier
            .fillMaxWidth()
            .padding(start = 16.dp, end = 12.dp, top = 12.dp, bottom = 8.dp),
        ) {
          Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            DrawerPrimaryRow(
              icon = Icons.Outlined.Home,
              label = HomeTab.HOME.labelKo,
              isSelected = activeTab == HomeTab.HOME,
              onClick = onSelectHome,
              modifier = Modifier.weight(1f),
            )
            IconButton(
              onClick = onClose,
              modifier = Modifier.semantics {
                contentDescription = "탐색 서랍 닫기"
              },
            ) {
              Icon(
                imageVector = Icons.Rounded.Close,
                contentDescription = null,
                tint = palette.primaryText,
                modifier = Modifier.size(20.dp),
              )
            }
          }

          DrawerPrimaryRow(
            icon = Icons.Outlined.ChatBubbleOutline,
            label = HomeTab.CONVERSATION.labelKo,
            isSelected = activeTab == HomeTab.CONVERSATION,
            onClick = onSelectConversation,
          )

          DrawerPrimaryRow(
            icon = Icons.Outlined.GridView,
            label = HomeTab.MORE.labelKo,
            isSelected = activeTab == HomeTab.MORE,
            onClick = onSelectMore,
          )
        }

        LazyColumn(
          state = drawerListState,
          modifier = Modifier
            .weight(1f)
            .fillMaxWidth(),
          contentPadding = PaddingValues(top = 8.dp, bottom = 16.dp),
        ) {
          if (showConversationPickHint) {
            item(key = "__drawer_pick_hint__") {
              Surface(
                modifier = Modifier
                  .fillMaxWidth()
                  .padding(horizontal = 16.dp, vertical = 4.dp),
                shape = RoundedCornerShape(12.dp),
                color = palette.selectedRowBg,
                border = BorderStroke(1.dp, palette.hairlineStrong),
              ) {
                Text(
                  text = if (commodores.isNotEmpty()) {
                    "대화를 시작할 사령관을 선택해 주세요."
                  } else {
                    "대화를 시작할 사령관이 없습니다."
                  },
                  style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
                  color = palette.primaryText,
                  modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                )
              }
            }
          }

          if (commodores.isNotEmpty()) {
            item(key = "__drawer_commodores_heading__") {
              Text(
                text = "사령관",
                style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Medium),
                color = palette.mutedText,
                modifier = Modifier
                  .fillMaxWidth()
                  .padding(horizontal = 24.dp, vertical = 8.dp)
                  .semantics { heading() },
              )
            }

            items(
              items = commodores,
              key = { it.id },
            ) { commodore ->
              DrawerCommodoreRow(
                commodore = commodore,
                isSelected = selectedTaskForceId == null && commodore.id == selectedCommodoreId,
                commodoreAvatar = commodoreAvatar,
                onClick = { onSelectCommodore(commodore) },
              )
            }

            if (taskForces.isNotEmpty() && onSelectTaskForce != null) {
              items(
                items = taskForces,
                key = { "tf:${it.id}" },
              ) { tf ->
                TaskForceHomeRow(
                  summary = tf,
                  avatarLooks = avatarLooks,
                  memberName = memberName,
                  timeLabel = formatHomeTaskForceTime(taskForceRowTimestamp(tf)),
                  onClick = { onSelectTaskForce(tf) },
                  selected = tf.id == selectedTaskForceId,
                  showSelectedDot = false,
                  strings = tfStrings,
                  modifier = Modifier.padding(horizontal = 12.dp, vertical = 2.dp),
                )
              }
            }
          }
        }

        // Footer with real actions only (Search & Console Manager)
        Box(
          modifier = Modifier
            .fillMaxWidth()
            .height(0.5.dp)
            .background(palette.hairline),
        )
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 12.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          Surface(
            onClick = onOpenSearch,
            modifier = Modifier
              .weight(1f)
              .heightIn(min = 44.dp),
            shape = CircleShape,
            color = palette.floatingSurface,
            border = BorderStroke(1.dp, palette.hairline),
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.Center,
            ) {
              Icon(
                imageVector = Icons.Rounded.Search,
                contentDescription = null,
                tint = palette.primaryText,
                modifier = Modifier.size(18.dp),
              )
              Spacer(modifier = Modifier.width(8.dp))
              Text(
                text = "검색",
                style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Medium),
                color = palette.primaryText,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }
          }

          HomeCircularIconButton(
            onClick = onOpenConsoleManager,
            contentDescriptionText = "콘솔 관리",
          ) {
            Icon(
              imageVector = Icons.Outlined.Dns,
              contentDescription = null,
              tint = palette.primaryText,
              modifier = Modifier.size(19.dp),
            )
          }
        }
      }
    }
  }
}

@Composable
private fun DrawerPrimaryRow(
  icon: ImageVector,
  label: String,
  isSelected: Boolean,
  onClick: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val palette = rememberHomePalette()
  Row(
    modifier = modifier
      .fillMaxWidth()
      .heightIn(min = 48.dp)
      .clip(RoundedCornerShape(14.dp))
      .let { if (isSelected) it.background(palette.selectedRowBg) else it }
      .semantics { selected = isSelected }
      .clickable(
        role = Role.Button,
        onClick = onClick,
      )
      .padding(horizontal = 10.dp, vertical = 10.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Icon(
      imageVector = icon,
      contentDescription = null,
      tint = if (isSelected) palette.primaryText else palette.secondaryText,
      modifier = Modifier.size(22.dp),
    )
    Spacer(modifier = Modifier.width(14.dp))
    Text(
      text = label,
      style = MaterialTheme.typography.titleMedium.copy(
        fontWeight = if (isSelected) FontWeight.Bold else FontWeight.SemiBold,
        fontSize = 18.sp,
      ),
      color = palette.primaryText,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )
  }
}

@Composable
private fun DrawerCommodoreRow(
  commodore: CommodoreItem,
  isSelected: Boolean,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  onClick: () -> Unit,
) {
  val palette = rememberHomePalette()
  val statusDot = commodoreStatusDotColor(commodore.status, palette)

  Row(
    modifier = Modifier
      .fillMaxWidth()
      .padding(horizontal = 12.dp, vertical = 1.dp)
      .clip(RoundedCornerShape(12.dp))
      .let { if (isSelected) it.background(palette.selectedRowBg) else it }
      .heightIn(min = 48.dp)
      .semantics { selected = isSelected }
      .clickable(
        interactionSource = remember { MutableInteractionSource() },
        indication = ripple(),
        role = Role.Button,
        onClick = onClick,
      )
      .padding(horizontal = 12.dp, vertical = 8.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Box(Modifier.size(32.dp), contentAlignment = Alignment.Center) {
      commodoreAvatar(commodore)
    }
    Spacer(modifier = Modifier.width(12.dp))

    Text(
      text = commodore.name,
      style = MaterialTheme.typography.bodyLarge.copy(
        fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
        fontSize = 15.sp,
      ),
      color = palette.primaryText,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier.weight(1f),
    )

    if (statusDot != null) {
      Spacer(modifier = Modifier.width(8.dp))
      Box(
        modifier = Modifier
          .size(7.dp)
          .clip(CircleShape)
          .background(statusDot),
      )
    }
  }
}

internal fun filterHomeCommodores(commodores: List<CommodoreItem>, query: String): List<CommodoreItem> {
  val trimmed = query.trim()
  if (trimmed.isEmpty()) return commodores
  return commodores.filter { item ->
    item.name.contains(trimmed, ignoreCase = true) ||
      item.preview?.contains(trimmed, ignoreCase = true) == true ||
      item.status.labelKo.contains(trimmed, ignoreCase = true)
  }
}

@Composable
internal fun HomeSearchOverlay(
  query: String,
  commodores: List<CommodoreItem>,
  selectedCommodoreId: String?,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  onQueryChange: (String) -> Unit,
  onSelectCommodore: (CommodoreItem) -> Unit,
  onClose: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val palette = rememberHomePalette()
  val focusRequester = remember { FocusRequester() }
  val focusManager = LocalFocusManager.current
  val keyboardController = LocalSoftwareKeyboardController.current

  val filtered = remember(query, commodores) { filterHomeCommodores(commodores, query) }

  LaunchedEffect(Unit) {
    focusRequester.requestFocus()
    keyboardController?.show()
  }

  DisposableEffect(Unit) {
    onDispose {
      keyboardController?.hide()
      focusManager.clearFocus(force = true)
    }
  }

  Surface(
    modifier = modifier.fillMaxSize(),
    color = palette.canvas,
  ) {
    Column(
      modifier = Modifier
        .fillMaxSize()
        .statusBarsPadding()
        .navigationBarsPadding()
        .imePadding(),
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        HomeFloatingBackButton(
          onClick = {
            keyboardController?.hide()
            onClose()
          },
          contentDescriptionText = "검색 닫기",
        )

        Surface(
          modifier = Modifier
            .weight(1f)
            .heightIn(min = 44.dp),
          shape = CircleShape,
          color = palette.subtleSurface,
          border = BorderStroke(1.dp, palette.hairline),
        ) {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .padding(start = 14.dp, end = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Icon(
              imageVector = Icons.Rounded.Search,
              contentDescription = null,
              tint = palette.mutedText,
              modifier = Modifier.size(18.dp),
            )
            Spacer(modifier = Modifier.width(8.dp))
            Box(
              modifier = Modifier
                .weight(1f)
                .padding(vertical = 10.dp),
              contentAlignment = Alignment.CenterStart,
            ) {
              if (query.isEmpty()) {
                Text(
                  text = "사령관 이름 또는 최근 대화 검색",
                  style = MaterialTheme.typography.bodyMedium,
                  color = palette.mutedText,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              }
              BasicTextField(
                value = query,
                onValueChange = onQueryChange,
                singleLine = true,
                textStyle = MaterialTheme.typography.bodyMedium.copy(color = palette.primaryText),
                cursorBrush = SolidColor(palette.primaryText),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(
                  onSearch = { keyboardController?.hide() },
                ),
                modifier = Modifier
                  .fillMaxWidth()
                  .focusRequester(focusRequester),
              )
            }
            if (query.isNotEmpty()) {
              IconButton(
                onClick = { onQueryChange("") },
                modifier = Modifier
                  .size(36.dp)
                  .semantics { contentDescription = "검색어 지우기" },
              ) {
                Icon(
                  imageVector = Icons.Rounded.Close,
                  contentDescription = null,
                  tint = palette.mutedText,
                  modifier = Modifier.size(16.dp),
                )
              }
            }
          }
        }
      }

      Box(
        modifier = Modifier
          .fillMaxWidth()
          .height(0.5.dp)
          .background(palette.hairline),
      )

      if (filtered.isEmpty()) {
        Box(
          modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 24.dp),
          contentAlignment = Alignment.Center,
        ) {
          Text(
            text = if (query.isBlank()) "표시할 사령관이 없습니다." else "일치하는 사령관이 없습니다.",
            style = MaterialTheme.typography.bodyLarge,
            color = palette.mutedText,
          )
        }
      } else {
        LazyColumn(
          modifier = Modifier.fillMaxSize(),
          contentPadding = PaddingValues(vertical = 10.dp),
        ) {
          item(key = "__search_count__") {
            HomeSectionHeader(
              title = if (query.isBlank()) "전체 사령관 · ${filtered.size}명" else "검색 결과 · ${filtered.size}명",
            )
          }
          items(
            items = filtered,
            key = { it.id },
          ) { commodore ->
            HomeCommodoreRow(
              commodore = commodore,
              isSelected = commodore.id == selectedCommodoreId,
              commodoreAvatar = commodoreAvatar,
              onClick = {
                keyboardController?.hide()
                onSelectCommodore(commodore)
              },
            )
          }
        }
      }
    }
  }
}

internal data class HomeArchiveActions(val entry: ArchiveSearchHomeEntry, val badgeCount: Int)

@Composable
internal fun HomeMorePane(
  consoleLabel: String,
  connectionStatus: HomeConnectionStatus,
  commodoreCount: Int,
  isRefreshing: Boolean,
  errorMessage: String?,
  showMenuButton: Boolean,
  archiveActions: HomeArchiveActions?,
  onOpenDrawer: () -> Unit,
  onOpenSearch: () -> Unit,
  onOpenConsoleManager: () -> Unit,
  onRefresh: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val palette = rememberHomePalette()

  Column(
    modifier = modifier
      .fillMaxSize()
      .background(palette.canvas),
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .statusBarsPadding()
        .padding(horizontal = 16.dp, vertical = 10.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      if (showMenuButton) {
        HomeFloatingMenuButton(
          onClick = onOpenDrawer,
          contentDescriptionText = "탐색 서랍 열기",
        )
        Spacer(modifier = Modifier.width(12.dp))
      }
      Text(
        text = "더보기",
        style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold),
        color = palette.primaryText,
        modifier = Modifier.semantics { heading() },
      )
    }

    LazyColumn(
      modifier = Modifier
        .weight(1f)
        .fillMaxWidth(),
      contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      if (errorMessage != null) {
        item(key = "__more_error__") {
          HomeErrorBanner(
            message = errorMessage,
            onRetry = onRefresh,
            modifier = Modifier.padding(horizontal = 0.dp),
          )
        }
      }

      if (archiveActions != null) {
        val strings = ArchiveSearchStrings.forLocale()
        item(key = "__global_search__") {
          MoreActionCard(
            icon = Icons.Rounded.Search,
            title = if (strings.isKorean) "전체 검색" else "Global search",
            subtitle = if (strings.isKorean) "사령관, 태스크포스, 목표 찾기" else "Find Commodores, Task Forces and Objectives",
            onClick = { archiveActions.entry.openUnifiedSearch(SearchReturnTarget.MORE) },
          )
        }
        item(key = "__archive__") {
          MoreActionCard(
            icon = Icons.Outlined.Archive,
            title = strings.archiveTitle,
            subtitle = if (strings.isKorean) "보관한 목표 보기 및 복원" else "View and restore archived Objectives",
            trailing = if (archiveActions.badgeCount > 0) {
              { androidx.compose.material3.Badge { Text(archiveActions.badgeCount.toString()) } }
            } else null,
            onClick = { archiveActions.entry.openArchive(SearchReturnTarget.MORE) },
          )
        }
      }
      item(key = "__more_search__") {
        MoreActionCard(
          icon = Icons.Rounded.Search,
          title = "사령관 검색",
          subtitle = "이름이나 최근 대화로 빠르게 찾기",
          onClick = onOpenSearch,
        )
      }

      item(key = "__more_console__") {
        MoreActionCard(
          icon = Icons.Outlined.Dns,
          title = "콘솔 관리",
          subtitle = "${consoleLabel.ifBlank { "Fleet Console" }} · ${connectionStatus.labelKo}",
          onClick = onOpenConsoleManager,
        )
      }

      item(key = "__more_refresh__") {
        MoreActionCard(
          icon = Icons.Rounded.Refresh,
          title = "사령관 목록 새로고침",
          subtitle = if (isRefreshing) "새로고침하는 중..." else "현재 사령관 ${commodoreCount}명 동기화",
          enabled = !isRefreshing,
          trailing = if (isRefreshing) {
            {
              CircularProgressIndicator(
                modifier = Modifier.size(18.dp),
                strokeWidth = 2.dp,
                color = palette.primaryText,
              )
            }
          } else {
            null
          },
          onClick = onRefresh,
        )
      }
    }
  }
}

@Composable
private fun MoreActionCard(
  icon: ImageVector,
  title: String,
  subtitle: String,
  onClick: () -> Unit,
  enabled: Boolean = true,
  trailing: (@Composable () -> Unit)? = null,
) {
  val palette = rememberHomePalette()
  Surface(
    onClick = onClick,
    enabled = enabled,
    modifier = Modifier
      .fillMaxWidth()
      .heightIn(min = 68.dp),
    shape = RoundedCornerShape(18.dp),
    color = palette.floatingSurface,
    border = BorderStroke(1.dp, palette.hairline),
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 16.dp, vertical = 14.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Box(
        modifier = Modifier
          .size(40.dp)
          .clip(RoundedCornerShape(12.dp))
          .background(palette.subtleSurface),
        contentAlignment = Alignment.Center,
      ) {
        Icon(
          imageVector = icon,
          contentDescription = null,
          tint = palette.primaryText,
          modifier = Modifier.size(20.dp),
        )
      }
      Spacer(modifier = Modifier.width(14.dp))
      Column(modifier = Modifier.weight(1f)) {
        Text(
          text = title,
          style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
          color = palette.primaryText,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        Spacer(modifier = Modifier.height(2.dp))
        Text(
          text = subtitle,
          style = MaterialTheme.typography.bodySmall,
          color = palette.mutedText,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
      }
      Spacer(modifier = Modifier.width(8.dp))
      if (trailing != null) {
        trailing()
      } else {
        Icon(
          imageVector = Icons.Rounded.ChevronRight,
          contentDescription = null,
          tint = palette.mutedText,
          modifier = Modifier.size(20.dp),
        )
      }
    }
  }
}

internal fun selectRecentActivityCommodores(
  commodores: List<CommodoreItem>,
): List<CommodoreItem> =
  commodores
    .filter { (it.lastAt ?: 0L) > 0L }
    .sortedByDescending { it.lastAt } // Stable for ties: keep the roster order.
    .take(8)

@Composable
internal fun HomeSplitOverviewPane(
  consoleLabel: String,
  connectionStatus: HomeConnectionStatus,
  commodores: List<CommodoreItem>,
  isLoading: Boolean,
  errorMessage: String?,
  activeObjectivesState: HomeActiveObjectivesState,
  listState: LazyListState,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  onOpenDrawer: () -> Unit,
  onSelectCommodore: (CommodoreItem) -> Unit,
  onRetry: () -> Unit,
  onRetryObjectives: () -> Unit,
  onOpenObjectives: (() -> Unit)? = null,
  onOpenObjective: ((commodoreId: String, objectiveId: String) -> Unit)? = null,
  taskForces: List<TaskForceSummary> = emptyList(),
  selectedTaskForceId: String? = null,
  avatarLooks: Map<String, AvatarLook> = emptyMap(),
  onSelectTaskForce: ((TaskForceSummary) -> Unit)? = null,
  modifier: Modifier = Modifier,
) {
  val palette = rememberHomePalette()
  val attention = LocalAttentionUiBridge.current
  val tfStrings = remember { TaskForceStrings.forLocale() }
  val memberNameById = remember(commodores) { commodores.associate { it.id to it.name } }
  val memberName: (String) -> String = { id -> memberNameById[id] ?: tfStrings.commodoreFallback }
  val workingItems = remember(commodores) {
    commodores.filter { it.status == CommodoreStatus.WORKING }
  }
  val recentMixed = remember(commodores, taskForces) {
    val all = buildList<TaskForceHomeMixedItem<CommodoreItem>> {
      commodores.forEach { c ->
        val at = c.lastAt ?: 0L
        if (at > 0L) add(TaskForceHomeMixedItem.Commodore(c.id, at, c))
      }
      taskForces.forEach { tf ->
        add(TaskForceHomeMixedItem.TaskForce(tf))
      }
    }
    selectRecentMixedActivity(all, limit = 8)
  }

  LazyColumn(
    state = listState,
    modifier = modifier
      .fillMaxSize()
      .statusBarsPadding()
      .navigationBarsPadding(),
    contentPadding = PaddingValues(horizontal = 24.dp, vertical = 12.dp),
    verticalArrangement = Arrangement.spacedBy(22.dp),
  ) {
    item(key = "__split_header__") {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        HomeFloatingMenuButton(
          onClick = onOpenDrawer,
          contentDescriptionText = "탐색 서랍 열기",
        )
        Spacer(modifier = Modifier.width(14.dp))
        Column(modifier = Modifier.weight(1f)) {
          Text(
            text = consoleLabel.ifBlank { "Fleet Console" },
            style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold),
            color = palette.primaryText,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
          Spacer(modifier = Modifier.height(2.dp))
          Text(
            text = "${connectionStatus.labelKo} · 사령관 ${commodores.size}명",
            style = MaterialTheme.typography.bodySmall,
            color = palette.mutedText,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
    }

    if (isLoading && commodores.isEmpty()) {
      item(key = "__split_loading__") {
        HomeLoadingState()
      }
    } else if (errorMessage != null && commodores.isEmpty()) {
      item(key = "__split_error_only__") {
        HomeErrorBanner(
          message = errorMessage,
          onRetry = onRetry,
          modifier = Modifier.padding(horizontal = 0.dp),
        )
      }
    } else if (commodores.isEmpty()) {
      item(key = "__split_empty__") {
        HomeEmptyState(onRefresh = onRetry)
      }
    } else {
      if (errorMessage != null) {
        item(key = "__split_error__") {
          HomeErrorBanner(
            message = errorMessage,
            onRetry = onRetry,
            modifier = Modifier.padding(horizontal = 0.dp),
          )
        }
      }

      item(key = "__split_attention__") {
        if (attention != null) {
          AttentionSplitSummarySection(
            rows = attention.rows,
            onOpenRow = attention.openRow,
            onSeeAll = { attention.openFullList(AttentionReturnOrigin.HOME) },
            clock = attention.clock,
          )
        }
      }

      item(key = "__split_active_objectives__") {
        SplitActiveObjectivesSection(
          state = activeObjectivesState,
          onRetry = onRetryObjectives,
          onOpenObjectives = onOpenObjectives,
          onOpenObjective = onOpenObjective,
        )
      }

      if (workingItems.isNotEmpty()) {
        item(key = "__split_working__") {
          SplitOverviewSection(
            title = "작업 중인 사령관",
            dotColor = palette.statusLive,
            emptyMessage = "",
            items = workingItems,
            commodoreAvatar = commodoreAvatar,
            onSelectCommodore = onSelectCommodore,
          )
        }
      }

      item(key = "__split_recent__") {
        SplitMixedRecentSection(
          title = "최근 활동",
          emptyMessage = "아직 최근 대화가 없습니다.",
          items = recentMixed,
          selectedTaskForceId = selectedTaskForceId,
          avatarLooks = avatarLooks,
          memberName = memberName,
          tfStrings = tfStrings,
          commodoreAvatar = commodoreAvatar,
          onSelectCommodore = onSelectCommodore,
          onSelectTaskForce = onSelectTaskForce,
        )
      }
    }
  }
}

@Composable
private fun SplitOverviewSection(
  title: String,
  dotColor: androidx.compose.ui.graphics.Color?,
  emptyMessage: String,
  items: List<CommodoreItem>,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  onSelectCommodore: (CommodoreItem) -> Unit,
) {
  val palette = rememberHomePalette()
  Column(modifier = Modifier.fillMaxWidth()) {
    Row(
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      if (dotColor != null) {
        Box(
          modifier = Modifier
            .size(7.dp)
            .clip(CircleShape)
            .background(dotColor),
        )
      }
      Text(
        text = title,
        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
        color = palette.primaryText,
        modifier = Modifier.semantics { heading() },
      )
    }

    Spacer(modifier = Modifier.height(10.dp))
    Box(
      modifier = Modifier
        .fillMaxWidth()
        .height(0.5.dp)
        .background(palette.hairline),
    )
    Spacer(modifier = Modifier.height(10.dp))

    if (items.isEmpty()) {
      Text(
        text = emptyMessage,
        style = MaterialTheme.typography.bodyMedium,
        color = palette.mutedText,
      )
    } else {
      Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        items.forEach { item ->
          HomeCommodoreRow(
            commodore = item,
            isSelected = false,
            commodoreAvatar = commodoreAvatar,
            onClick = { onSelectCommodore(item) },
            compact = true,
          )
        }
      }
    }
  }
}

@Composable
private fun SplitActiveObjectivesSection(
  state: HomeActiveObjectivesState,
  onRetry: () -> Unit,
  onOpenObjectives: (() -> Unit)? = null,
  onOpenObjective: ((commodoreId: String, objectiveId: String) -> Unit)? = null,
) {
  val palette = rememberHomePalette()
  val itemCount = (state as? HomeActiveObjectivesState.Ready)?.items?.size ?: 0

  Column(modifier = Modifier.fillMaxWidth()) {
    Row(
      modifier = Modifier.fillMaxWidth(),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Text(
        text = "진행 중인 목표",
        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
        color = palette.primaryText,
        modifier = Modifier.semantics { heading() },
      )
      if (itemCount > 0) {
        Text(
          text = itemCount.toString(),
          style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
          color = palette.mutedText,
        )
      }
      Spacer(modifier = Modifier.weight(1f))
      if (onOpenObjectives != null && state != HomeActiveObjectivesState.Unavailable) {
        val isKorean = (LocalConfiguration.current.locales[0] ?: Locale.getDefault())
          .language.equals("ko", ignoreCase = true)
        val allLabel = if (isKorean) "전체 목표" else "All objectives"
        TextButton(
          onClick = onOpenObjectives,
          modifier = Modifier.semantics { contentDescription = allLabel },
        ) {
          Text(
            text = allLabel,
            style = MaterialTheme.typography.labelLarge,
          )
        }
      }
    }

    Spacer(modifier = Modifier.height(10.dp))
    Box(
      modifier = Modifier
        .fillMaxWidth()
        .height(0.5.dp)
        .background(palette.hairline),
    )
    Spacer(modifier = Modifier.height(10.dp))

    when (state) {
      HomeActiveObjectivesState.Unavailable -> {
        Text(
          text = "읽기 전용 세션에서는 진행 목표를 조회할 수 없습니다.",
          style = MaterialTheme.typography.bodyMedium,
          color = palette.mutedText,
        )
      }
      HomeActiveObjectivesState.Loading -> {
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(10.dp),
          modifier = Modifier.padding(vertical = 4.dp),
        ) {
          CircularProgressIndicator(
            modifier = Modifier.size(16.dp),
            strokeWidth = 2.dp,
            color = palette.primaryText,
          )
          Text(
            text = "진행 중인 목표를 불러오는 중...",
            style = MaterialTheme.typography.bodyMedium,
            color = palette.mutedText,
          )
        }
      }
      is HomeActiveObjectivesState.Error -> {
        HomeErrorBanner(
          message = state.message,
          onRetry = onRetry,
          modifier = Modifier.padding(horizontal = 0.dp),
        )
      }
      is HomeActiveObjectivesState.Ready -> {
        if (state.errorMessage != null) {
          HomeErrorBanner(
            message = state.errorMessage,
            onRetry = onRetry,
            modifier = Modifier.padding(horizontal = 0.dp),
          )
          Spacer(modifier = Modifier.height(8.dp))
        }
        if (state.items.isEmpty()) {
          Text(
            text = "진행 중인 목표가 없습니다.",
            style = MaterialTheme.typography.bodyMedium,
            color = palette.mutedText,
          )
        } else {
          Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            state.items.forEach { item ->
              SplitActiveObjectiveRow(
                item = item,
                onClick = onOpenObjective?.let { open -> { open(item.commodoreId, item.id) } },
              )
            }
          }
        }
      }
    }
  }
}

@Composable
private fun SplitActiveObjectiveRow(
  item: HomeActiveObjectiveItem,
  onClick: (() -> Unit)? = null,
) {
  val palette = rememberHomePalette()
  val dotColor = when (item.tone) {
    HomeObjectiveTone.AWAITING -> palette.statusWaiting
    HomeObjectiveTone.RUNNING -> palette.statusLive
    HomeObjectiveTone.IDLE -> palette.statusOffline
  }
  val meta = buildString {
    append(item.commodoreName)
    append(" · ")
    append(item.tone.labelKo)
    if (!item.progressLabel.isNullOrBlank()) {
      append(" · ")
      append(item.progressLabel)
    }
  }

  val rowContent: @Composable () -> Unit = {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 14.dp, vertical = 12.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Box(
        modifier = Modifier
          .size(8.dp)
          .clip(CircleShape)
          .background(dotColor),
      )
      Column(modifier = Modifier.weight(1f)) {
        Text(
          text = item.title,
          style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.SemiBold),
          color = palette.primaryText,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
        Spacer(modifier = Modifier.height(2.dp))
        Text(
          text = meta,
          style = MaterialTheme.typography.bodySmall,
          color = palette.mutedText,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
      if (onClick != null) {
        Icon(
          imageVector = Icons.Rounded.ChevronRight,
          contentDescription = null,
          tint = palette.mutedText,
          modifier = Modifier.size(18.dp),
        )
      }
    }
  }

  if (onClick != null) {
    Surface(
      onClick = onClick,
      modifier = Modifier.fillMaxWidth(),
      shape = RoundedCornerShape(14.dp),
      color = palette.subtleSurface,
      border = BorderStroke(0.5.dp, palette.hairline),
      content = rowContent,
    )
  } else {
    Surface(
      modifier = Modifier.fillMaxWidth(),
      shape = RoundedCornerShape(14.dp),
      color = palette.subtleSurface,
      border = BorderStroke(0.5.dp, palette.hairline),
      content = rowContent,
    )
  }
}

internal fun formatHomeTaskForceTime(epochMs: Long): String =
  if (epochMs <= 0L) "" else DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(epochMs))

@Composable
private fun SplitMixedRecentSection(
  title: String,
  emptyMessage: String,
  items: List<TaskForceHomeMixedItem<CommodoreItem>>,
  selectedTaskForceId: String?,
  avatarLooks: Map<String, AvatarLook>,
  memberName: (String) -> String,
  tfStrings: TaskForceStrings,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  onSelectCommodore: (CommodoreItem) -> Unit,
  onSelectTaskForce: ((TaskForceSummary) -> Unit)?,
) {
  val palette = rememberHomePalette()
  Column(modifier = Modifier.fillMaxWidth()) {
    Text(
      text = title,
      style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
      color = palette.primaryText,
      modifier = Modifier.semantics { heading() },
    )
    Spacer(modifier = Modifier.height(10.dp))
    if (items.isEmpty()) {
      Text(
        text = emptyMessage,
        style = MaterialTheme.typography.bodySmall,
        color = palette.mutedText,
      )
    } else {
      Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        items.forEach { item ->
          when (item) {
            is TaskForceHomeMixedItem.Commodore -> {
              HomeCommodoreRow(
                commodore = item.value,
                isSelected = false,
                commodoreAvatar = commodoreAvatar,
                onClick = { onSelectCommodore(item.value) },
                compact = true,
              )
            }
            is TaskForceHomeMixedItem.TaskForce -> {
              if (onSelectTaskForce != null) {
                TaskForceHomeRow(
                  summary = item.summary,
                  avatarLooks = avatarLooks,
                  memberName = memberName,
                  timeLabel = formatHomeTaskForceTime(taskForceRowTimestamp(item.summary)),
                  onClick = { onSelectTaskForce(item.summary) },
                  selected = item.summary.id == selectedTaskForceId,
                  showSelectedDot = true,
                  strings = tfStrings,
                )
              }
            }
          }
        }
      }
    }
  }
}
