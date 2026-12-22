package com.dotobokuri.fleet.nativeapp.more

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** A split Settings section returns to its owning More rail. */
internal val LocalMoreSplitBack = compositionLocalOf<(() -> Unit)?> { null }

@Composable
private fun MoreCardItem.withLiveSubtitle(
  session: MoreSessionSnapshot,
  registrations: MoreRegistrations,
  isSplit: Boolean,
): MoreCardItem {
  if (kind != MoreItemKind.SETTINGS_ROW) return this
  val entry = MoreProjection.resolveSettingsSection(targetId, session, registrations, isSplit)
  val live = entry?.liveSubtitle ?: return this
  return copy(subtitle = live())
}

/**
 * Single-pane (phone) More screen: 2-column card grid + floating bottom search pill +
 * top menu/settings chrome + phone tool sheet overlay with detail-first back and full close.
 * [reducedMotion] is the app's lightMotion request. False or null never overrides the system.
 */
@Composable
fun MorePhoneScreen(
  session: MoreSessionSnapshot,
  registrations: MoreRegistrations,
  counts: MoreLiveCounts,
  controller: MoreNavigationController,
  onOpenDrawer: () -> Unit,
  modifier: Modifier = Modifier,
  topBarCenter: (@Composable () -> Unit)? = null,
  strings: MoreStrings = MoreStrings.forLocale(),
  reducedMotion: Boolean? = null,
  onOpenLocalSearch: (() -> Unit)? = null,
) {
  var stateVersion by remember(controller) { mutableIntStateOf(0) }
  val liveSession by rememberUpdatedState(session)
  val liveRegistrations by rememberUpdatedState(registrations)
  val liveCounts by rememberUpdatedState(counts)
  val liveStrings by rememberUpdatedState(strings)

  LaunchedEffect(session, registrations) {
    controller.reconcile(session, registrations)
    stateVersion += 1
  }

  val isReducedMotion = rememberMoreReducedMotion(appRequest = reducedMotion)
  val localSearch = onOpenLocalSearch.takeIf {
    session.accessLevel == MoreAccessLevel.READ_ONLY && session.hasValidSession
  }
  val projection = remember(session, registrations, counts, strings) {
    MoreProjection.projectMoreSurface(
      session = session,
      registrations = registrations,
      counts = counts,
      strings = strings,
      isSplit = false,
    )
  }

  // Read stateVersion to capture the reconciled epoch and live-validated tool sheet at display time.
  val displayEpoch = remember(stateVersion, controller.currentStateEpoch) { controller.currentStateEpoch }
  val openSheet = remember(stateVersion, session, registrations) {
    controller.visibleToolSheet(session, registrations)
  }
  val settingsDisplayStamp = remember(session, displayEpoch) {
    controller.snapshotStamp(session, MoreKeys.SETTINGS_RAIL_ENTRY_ID, displayEpoch)
  }
  val searchDisplayStamp = remember(session, displayEpoch) {
    controller.snapshotStamp(session, MoreKeys.CORE_SEARCH, displayEpoch)
  }

  BoxWithConstraints(
    modifier = modifier
      .fillMaxSize()
      .background(MaterialTheme.colorScheme.background)
      .semantics { contentDescription = strings.moreTitle },
  ) {
    val compactLandscape = maxWidth > maxHeight && maxHeight < 520.dp

    Column(modifier = Modifier.fillMaxSize().semantics { if (openSheet != null) hideFromAccessibility() }) {
      MorePhoneTopBar(
        strings = strings,
        showSettingsButton = projection.showSettingsButton,
        topBarCenter = topBarCenter,
        onOpenDrawer = onOpenDrawer,
        onOpenSettings = {
          controller.executeSettingsRootTap(settingsDisplayStamp, liveSession, liveRegistrations)
        },
      )

      Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
        if (projection.cards.isEmpty()) {
          Box(
            modifier = Modifier
              .fillMaxSize()
              .padding(horizontal = 24.dp),
            contentAlignment = Alignment.Center,
          ) {
            Text(
              text = strings.emptyTools,
              style = MaterialTheme.typography.bodyLarge,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              textAlign = TextAlign.Center,
            )
          }
        } else {
          LazyVerticalGrid(
            columns = if (compactLandscape) GridCells.Adaptive(minSize = 164.dp) else GridCells.Fixed(2),
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(
              start = 16.dp,
              end = 16.dp,
              top = 12.dp,
              bottom = if (projection.showBottomSearchPill || localSearch != null) (if (compactLandscape) 80.dp else 92.dp) else 24.dp,
            ),
            horizontalArrangement = Arrangement.spacedBy(if (compactLandscape) 10.dp else 12.dp),
            verticalArrangement = Arrangement.spacedBy(if (compactLandscape) 10.dp else 12.dp),
          ) {
            items(items = projection.cards, key = { it.key }) { card ->
              val attentionBadgeSlot = if (card.kind == MoreItemKind.ATTENTION && card.badgeCount > 0) {
                registrations.attention?.badgeContent
              } else {
                null
              }
              val cardDisplayStamp = remember(session, displayEpoch, card.key) {
                controller.snapshotStamp(session, card.key, displayEpoch)
              }
              MoreToolCard(
                card = card.withLiveSubtitle(session, registrations, isSplit = false),
                strings = strings,
                compact = compactLandscape,
                customBadge = attentionBadgeSlot?.let { slot -> { slot(card.badgeCount) } },
                onClick = {
                  if (controller.executePhoneCardTap(cardDisplayStamp, liveSession, liveRegistrations, liveCounts, liveStrings)) {
                    stateVersion += 1
                  }
                },
              )
            }
          }
        }

        if (projection.showBottomSearchPill || localSearch != null) {
          MoreBottomSearchDock(
            strings = strings,
            compact = compactLandscape,
            modifier = Modifier.align(Alignment.BottomCenter),
            onClick = {
              if (localSearch != null) localSearch()
              else controller.executePhoneCardTap(searchDisplayStamp, liveSession, liveRegistrations, liveCounts, liveStrings)
            },
          )
        }
      }
    }

    AnimatedVisibility(
      visible = openSheet != null,
      enter = if (isReducedMotion) EnterTransition.None else fadeIn(),
      exit = if (isReducedMotion) ExitTransition.None else fadeOut(),
    ) {
      val sheet = openSheet
      val tool = if (sheet != null) {
        MoreProjection.resolveRailTool(sheet.entryId, session, registrations, isSplit = false)
      } else {
        null
      }
      if (sheet != null && tool?.sheetContent != null) {
        val stamp = controller.snapshotStamp(session, MoreKeys.rail(sheet.entryId), displayEpoch)
        MoreToolSheet(
          title = sheet.title,
          strings = liveStrings,
          onBack = {
            controller.dismissTool(stamp, sheet, liveSession, liveRegistrations, back = true)
            stateVersion += 1
          },
          onClose = {
            controller.dismissTool(stamp, sheet, liveSession, liveRegistrations, back = false)
            stateVersion += 1
          },
          content = {
            tool.sheetContent.invoke()
          },
        )
      }
    }
  }
}

/**
 * 2-pane (tablet / unfolded) More screen: left functional rail + right owner-injected content pane.
 * Auto-selection is pure projection and never executes navigation or write side-effects.
 */
@Composable
fun MoreSplitScreen(
  session: MoreSessionSnapshot,
  registrations: MoreRegistrations,
  counts: MoreLiveCounts,
  controller: MoreNavigationController,
  onOpenDrawer: () -> Unit,
  modifier: Modifier = Modifier,
  railWidthDp: Dp? = null,
  railHeader: (@Composable () -> Unit)? = null,
  railFooter: (@Composable () -> Unit)? = null,
  rightPaneModifier: Modifier = Modifier,
  rightPaneOverride: (@Composable () -> Unit)? = null,
  searchVisitVisible: Boolean = false,
  onSplitItemSelected: ((previousKey: String?, nextKey: String) -> Unit)? = null,
  strings: MoreStrings = MoreStrings.forLocale(),
) {
  var stateVersion by remember(controller) { mutableIntStateOf(0) }
  val liveSession by rememberUpdatedState(session)
  val liveRegistrations by rememberUpdatedState(registrations)
  val liveCounts by rememberUpdatedState(counts)
  val liveStrings by rememberUpdatedState(strings)

  // Pin initial auto-selection (and fallback on disappearance) at display time (`mobile-tools.tsx:349-354`).
  LaunchedEffect(session, registrations, counts, strings) {
    controller.syncSplitSelection(session, registrations, counts, strings)
    stateVersion += 1
  }

  val projection = remember(session, registrations, counts, strings) {
    MoreProjection.projectMoreSurface(
      session = session,
      registrations = registrations,
      counts = counts,
      strings = strings,
      isSplit = true,
    )
  }

  val displayEpoch = remember(stateVersion, controller.currentStateEpoch) { controller.currentStateEpoch }
  val effectiveKey = remember(stateVersion, session, registrations, counts, strings) {
    controller.effectiveSplitSelection(session, registrations, counts, strings)
  }
  // Home owns the actual visit. A nested archive search keeps it visible. Only reset a
  // closed base pane, never a new rail selection made while the old visit was closing.
  val isSearchPane = effectiveKey == MoreKeys.CORE_ARCHIVE || effectiveKey == MoreKeys.CORE_SEARCH
  var wasVisible by remember(controller, session.identity, effectiveKey) { mutableStateOf(false) }
  LaunchedEffect(searchVisitVisible, effectiveKey) {
    if (wasVisible && !searchVisitVisible && isSearchPane && controller.currentSplitSelection == effectiveKey &&
      liveRegistrations.hasArchiveVisit?.invoke() != true) {
      controller.handleSplitGlobalSearchBack(liveSession, liveRegistrations, liveCounts, liveStrings)
      stateVersion += 1
    }
    wasVisible = searchVisitVisible
  }
  val highlightedKey = MoreProjection.highlightedSplitKey(effectiveKey)
  val settingsDisplayStamp = remember(session, displayEpoch) {
    controller.snapshotStamp(session, MoreKeys.SETTINGS_RAIL_ENTRY_ID, displayEpoch)
  }

  Row(
    modifier = modifier
      .fillMaxSize()
      .background(MaterialTheme.colorScheme.background),
  ) {
    val railModifier = if (railWidthDp != null) {
      Modifier
        .width(railWidthDp)
        .fillMaxHeight()
    } else {
      Modifier
        .fillMaxHeight()
        .widthIn(min = 248.dp, max = 320.dp)
        .weight(0.32f, fill = false)
    }
    MoreSplitRail(
      cards = projection.cards.map { it.withLiveSubtitle(session, registrations, isSplit = true) },
      highlightedKey = highlightedKey,
      showSettingsButton = projection.showSettingsButton,
      attentionBadgeSlot = registrations.attention?.badgeContent,
      strings = strings,
      railHeader = railHeader,
      railFooter = railFooter,
      onOpenSettings = {
        controller.executeSettingsRootTap(settingsDisplayStamp, liveSession, liveRegistrations)
      },
      onSelectCard = { card ->
        val cardDisplayStamp = controller.snapshotStamp(session, card.key, displayEpoch)
        val previousKey = controller.currentSplitSelection
        if (controller.selectSplitItem(cardDisplayStamp, liveSession, liveRegistrations, liveCounts, liveStrings)) {
          if (previousKey != card.key) onSplitItemSelected?.invoke(previousKey, card.key)
          stateVersion += 1
        }
      },
      modifier = railModifier,
    )

    VerticalDivider(color = MaterialTheme.colorScheme.outlineVariant)

    Box(
      modifier = Modifier
        .weight(1f)
        .fillMaxHeight()
        .background(MaterialTheme.colorScheme.background)
        .then(rightPaneModifier),
    ) {
      if (!session.hasValidSession) return@Box
      if (rightPaneOverride != null) {
        rightPaneOverride()
      } else if (effectiveKey == null) {
        MoreSplitEmptyState(strings = strings)
      } else {
        key(
          session.identity,
          session.commodoreId,
          session.theaterId,
          session.accessLevel,
          session.grantedPermissions,
          effectiveKey,
        ) {
          MoreSplitDetailPane(
            effectiveKey = effectiveKey,
            displayEpoch = displayEpoch,
            session = session,
            liveSessionProvider = { liveSession },
            liveRegistrationsProvider = { liveRegistrations },
            liveCountsProvider = { liveCounts },
            liveStringsProvider = { liveStrings },
            registrations = registrations,
            controller = controller,
            strings = strings,
            onOpenDrawer = onOpenDrawer,
            onSelectionChanged = { stateVersion += 1 },
          )
        }
      }
    }
  }
}

/**
 * Reusable host frame for a plugin destination screen with title, detail-first Back (including
 * system BackHandler), and full Close (`×`).
 */
@Composable
fun MorePluginScreenHost(
  title: String,
  hasDetail: Boolean,
  onCloseDetail: () -> Unit,
  onCloseScreen: () -> Unit,
  modifier: Modifier = Modifier,
  strings: MoreStrings = MoreStrings.forLocale(),
  content: @Composable () -> Unit,
) {
  val handleBack = {
    if (hasDetail) onCloseDetail() else onCloseScreen()
  }
  MoreToolSheet(
    title = title,
    strings = strings,
    onBack = handleBack,
    onClose = onCloseScreen,
    modifier = modifier,
    content = content,
  )
}

/**
 * Fragment embedded inside the existing host navigation drawer (after Home/Conversation/More and
 * Commodore roster). Does NOT create a separate drawer.
 * Queues a single post-close navigation action in [controller] and asks the host to close its drawer.
 */
@Composable
fun MoreDrawerShortcutFragment(
  session: MoreSessionSnapshot,
  registrations: MoreRegistrations,
  counts: MoreLiveCounts,
  controller: MoreNavigationController,
  onRequestCloseDrawer: () -> Unit,
  modifier: Modifier = Modifier,
  strings: MoreStrings = MoreStrings.forLocale(),
) {
  val liveSession by rememberUpdatedState(session)
  val liveRegistrations by rememberUpdatedState(registrations)
  LaunchedEffect(controller, session, registrations) {
    controller.reconcile(session, registrations)
  }
  val displayEpoch = controller.currentStateEpoch
  val drawerProjection = remember(session, registrations, counts, strings) {
    MoreProjection.projectDrawerShortcuts(session, registrations, counts, strings)
  }
  if (drawerProjection.rows.isEmpty()) return

  Column(modifier = modifier.fillMaxWidth()) {
    Text(
      text = strings.navigationHeading,
      style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier
        .padding(horizontal = 16.dp, vertical = 8.dp)
        .semantics { heading() },
    )
    for (row in drawerProjection.rows) {
      val rowDisplayStamp = remember(controller, session, displayEpoch, row.key) {
        controller.snapshotStamp(session, row.key, displayEpoch)
      }
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .heightIn(min = 48.dp)
          .clip(RoundedCornerShape(14.dp))
          .clickable(role = Role.Button) {
            if (controller.queueDrawerShortcutTap(rowDisplayStamp, liveSession, liveRegistrations)) {
              onRequestCloseDrawer()
            }
          }
          .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Icon(
          imageVector = row.icon.toImageVector(),
          contentDescription = null,
          tint = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.size(20.dp),
        )
        Spacer(modifier = Modifier.width(12.dp))
        Text(
          text = row.label,
          style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
          color = MaterialTheme.colorScheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
        if (row.badge != null) {
          Spacer(modifier = Modifier.width(8.dp))
          MoreBadgePill(badge = row.badge)
        }
      }
    }
  }
}

/**
 * Conditional Search and Settings icon buttons for the existing host drawer footer.
 * Rendered ONLY when actually registered and authorized in the current session.
 */
@Composable
fun MoreDrawerFooterActions(
  session: MoreSessionSnapshot,
  registrations: MoreRegistrations,
  counts: MoreLiveCounts,
  controller: MoreNavigationController,
  onRequestCloseDrawer: () -> Unit,
  modifier: Modifier = Modifier,
  strings: MoreStrings = MoreStrings.forLocale(),
) {
  val liveSession by rememberUpdatedState(session)
  val liveRegistrations by rememberUpdatedState(registrations)
  LaunchedEffect(controller, session, registrations) {
    controller.reconcile(session, registrations)
  }
  val displayEpoch = controller.currentStateEpoch
  val drawerProjection = remember(session, registrations, counts, strings) {
    MoreProjection.projectDrawerShortcuts(session, registrations, counts, strings)
  }
  if (!drawerProjection.showSearchButton && !drawerProjection.showSettingsButton) return

  val searchDisplayStamp = remember(controller, session, displayEpoch) {
    controller.snapshotStamp(session, MoreKeys.CORE_SEARCH, displayEpoch)
  }
  val settingsDisplayStamp = remember(controller, session, displayEpoch) {
    controller.snapshotStamp(session, MoreKeys.SETTINGS_RAIL_ENTRY_ID, displayEpoch)
  }

  val tokens = com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens.current
  Row(
    modifier = modifier,
    horizontalArrangement = Arrangement.spacedBy(10.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    if (drawerProjection.showSearchButton) {
      Surface(
        onClick = {
          if (controller.queueDrawerSearchTap(searchDisplayStamp, liveSession, liveRegistrations)) {
            onRequestCloseDrawer()
          }
        },
        modifier = Modifier
          .size(44.dp)
          .semantics { contentDescription = strings.searchTitle },
        shape = CircleShape,
        color = tokens.surfaceCapsule,
        border = BorderStroke(1.dp, tokens.hairline),
      ) {
        Box(contentAlignment = Alignment.Center) {
          Icon(
            imageVector = MoreIconKey.SEARCH.toImageVector(),
            contentDescription = null,
            tint = tokens.textPrimary,
            modifier = Modifier.size(19.dp),
          )
        }
      }
    }
    if (drawerProjection.showSettingsButton) {
      Surface(
        onClick = {
          if (controller.queueDrawerSettingsTap(settingsDisplayStamp, liveSession, liveRegistrations)) {
            onRequestCloseDrawer()
          }
        },
        modifier = Modifier
          .size(44.dp)
          .semantics { contentDescription = strings.settingsAria },
        shape = CircleShape,
        color = tokens.surfaceCapsule,
        border = BorderStroke(1.dp, tokens.hairline),
      ) {
        Box(contentAlignment = Alignment.Center) {
          Icon(
            imageVector = MoreIconKey.SETTINGS.toImageVector(),
            contentDescription = null,
            tint = tokens.textPrimary,
            modifier = Modifier.size(19.dp),
          )
        }
      }
    }
  }
}

@Composable
private fun MorePhoneTopBar(
  strings: MoreStrings,
  showSettingsButton: Boolean,
  topBarCenter: (@Composable () -> Unit)?,
  onOpenDrawer: () -> Unit,
  onOpenSettings: () -> Unit,
) {
  val tokens = com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens.current
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .statusBarsPadding()
      .padding(horizontal = 16.dp, vertical = 10.dp),
    horizontalArrangement = Arrangement.spacedBy(8.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Surface(
      onClick = onOpenDrawer,
      modifier = Modifier
        .size(44.dp)
        .semantics { contentDescription = strings.openDrawerAria },
      shape = CircleShape,
      color = tokens.surfaceCapsule,
      border = BorderStroke(1.dp, tokens.hairline),
    ) {
      Box(contentAlignment = Alignment.Center) {
        Canvas(modifier = Modifier.size(18.dp)) {
          val stroke = 1.9.dp.toPx()
          val y1 = size.height * 0.34f
          val y2 = size.height * 0.66f
          drawLine(
            color = tokens.textPrimary,
            start = Offset(size.width * 0.12f, y1),
            end = Offset(size.width * 0.88f, y1),
            strokeWidth = stroke,
            cap = StrokeCap.Round,
          )
          drawLine(
            color = tokens.textPrimary,
            start = Offset(size.width * 0.12f, y2),
            end = Offset(size.width * 0.68f, y2),
            strokeWidth = stroke,
            cap = StrokeCap.Round,
          )
        }
      }
    }

    Box(
      modifier = Modifier.weight(1f),
      contentAlignment = Alignment.Center,
    ) {
      topBarCenter?.invoke()
    }

    if (showSettingsButton) {
      Surface(
        onClick = onOpenSettings,
        modifier = Modifier
          .size(44.dp)
          .semantics { contentDescription = strings.settingsAria },
        shape = CircleShape,
        color = tokens.surfaceCapsule,
        border = BorderStroke(1.dp, tokens.hairline),
      ) {
        Box(contentAlignment = Alignment.Center) {
          Icon(
            imageVector = MoreIconKey.SETTINGS.toImageVector(),
            contentDescription = null,
            tint = tokens.textPrimary,
            modifier = Modifier.size(20.dp),
          )
        }
      }
    }
  }
}

@Composable
private fun MoreToolCard(
  card: MoreCardItem,
  strings: MoreStrings,
  compact: Boolean,
  customBadge: (@Composable () -> Unit)?,
  onClick: () -> Unit,
) {
  val shape = RoundedCornerShape(if (compact) 20.dp else 24.dp)
  val iconColors = moreToneColors(card.tone)
  val subText = MoreProjection.formatCardSubtitle(card, strings)

  Surface(
    modifier = Modifier
      .fillMaxWidth()
      .heightIn(min = if (compact) 98.dp else 132.dp)
      .alpha(if (card.disabled || card.desktopOnly) 0.5f else 1f)
      .clip(shape)
      .semantics {
        if (card.disabled) {
          disabled()
          card.disabledReason?.let { stateDescription = it }
        }
      }
      .clickable(
        enabled = !card.disabled,
        role = Role.Button,
        onClick = onClick,
      ),
    shape = shape,
    color = MaterialTheme.colorScheme.surface,
    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .padding(
          start = if (compact) 14.dp else 16.dp,
          end = if (compact) 14.dp else 16.dp,
          top = if (compact) 14.dp else 18.dp,
          bottom = if (compact) 12.dp else 16.dp,
        ),
      verticalArrangement = Arrangement.SpaceBetween,
    ) {
      Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.Top,
        ) {
          Text(
            text = card.title,
            style = MaterialTheme.typography.titleSmall.copy(
              fontWeight = FontWeight.SemiBold,
              lineHeight = 20.sp,
            ),
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
          )
          if (customBadge != null) {
            Spacer(modifier = Modifier.width(8.dp))
            customBadge()
          } else if (card.badge != null) {
            Spacer(modifier = Modifier.width(8.dp))
            MoreBadgePill(badge = card.badge)
          }
        }
        if (subText != null) {
          Text(
            text = subText,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }

      Spacer(modifier = Modifier.height(12.dp))

      Box(
        modifier = Modifier
          .size(38.dp)
          .clip(RoundedCornerShape(12.dp))
          .background(iconColors.container),
        contentAlignment = Alignment.Center,
      ) {
        Icon(
          imageVector = card.icon.toImageVector(),
          contentDescription = null,
          tint = iconColors.content,
          modifier = Modifier.size(22.dp),
        )
      }
    }
  }
}

@Composable
private fun MoreBottomSearchDock(
  strings: MoreStrings,
  compact: Boolean,
  onClick: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val bg = MaterialTheme.colorScheme.background
  Box(
    modifier = modifier
      .fillMaxWidth()
      .background(
        Brush.verticalGradient(
          colors = listOf(Color.Transparent, bg.copy(alpha = 0.92f), bg),
        ),
      )
      .navigationBarsPadding()
      .padding(
        start = 16.dp,
        end = 16.dp,
        top = if (compact) 10.dp else 16.dp,
        bottom = if (compact) 8.dp else 12.dp,
      ),
  ) {
    Surface(
      modifier = Modifier
        .fillMaxWidth()
        .heightIn(min = if (compact) 48.dp else 50.dp)
        .clip(CircleShape)
        .semantics { contentDescription = strings.searchAria }
        .clickable(role = Role.Button, onClick = onClick),
      shape = CircleShape,
      color = MaterialTheme.colorScheme.surface,
      border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 18.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Icon(
          imageVector = MoreIconKey.SEARCH.toImageVector(),
          contentDescription = null,
          tint = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.size(20.dp),
        )
        Text(
          text = strings.searchTitle,
          style = MaterialTheme.typography.bodyLarge,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          textAlign = TextAlign.Center,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier
            .weight(1f)
            .padding(end = 20.dp),
        )
      }
    }
  }
}

@Composable
private fun MoreSplitRail(
  cards: List<MoreCardItem>,
  highlightedKey: String?,
  showSettingsButton: Boolean,
  attentionBadgeSlot: (@Composable (count: Int) -> Unit)?,
  strings: MoreStrings,
  railHeader: (@Composable () -> Unit)?,
  railFooter: (@Composable () -> Unit)?,
  onOpenSettings: () -> Unit,
  onSelectCard: (MoreCardItem) -> Unit,
  modifier: Modifier = Modifier,
) {
  Column(
    modifier = modifier
      .background(MaterialTheme.colorScheme.background)
      .statusBarsPadding()
      .semantics { contentDescription = strings.moreTitle },
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 12.dp, vertical = 10.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.SpaceBetween,
    ) {
      Box(modifier = Modifier.weight(1f)) {
        if (railHeader != null) {
          railHeader()
        } else {
          Text(
            text = strings.moreTitle,
            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
            color = MaterialTheme.colorScheme.onBackground,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
              .padding(horizontal = 4.dp)
              .semantics { heading() },
          )
        }
      }
      if (showSettingsButton) {
        IconButton(
          onClick = onOpenSettings,
          modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp),
        ) {
          Icon(
            imageVector = MoreIconKey.SETTINGS.toImageVector(),
            contentDescription = strings.settingsAria,
            tint = MaterialTheme.colorScheme.onSurface,
          )
        }
      }
    }

    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

    LazyColumn(
      modifier = Modifier.weight(1f).fillMaxWidth(),
      contentPadding = PaddingValues(horizontal = 10.dp, vertical = 8.dp),
      verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
      items(items = cards, key = { it.key }) { card ->
        val isSelected = highlightedKey == card.key
        val iconColors = moreToneColors(card.tone)
        val subText = MoreProjection.formatCardSubtitle(card, strings)
        val customBadge: (@Composable () -> Unit)? =
          if (card.kind == MoreItemKind.ATTENTION && card.badgeCount > 0 && attentionBadgeSlot != null) {
            { attentionBadgeSlot(card.badgeCount) }
          } else {
            null
          }
        Surface(
          modifier = Modifier
            .fillMaxWidth()
            .alpha(if (card.disabled || card.desktopOnly) 0.5f else 1f)
            .clip(RoundedCornerShape(14.dp))
            .semantics {
              selected = isSelected
              if (card.disabled) {
                disabled()
                card.disabledReason?.let { stateDescription = it }
              }
            }
            .clickable(
              enabled = !card.disabled,
              role = Role.Tab,
              onClick = { onSelectCard(card) },
            ),
          shape = RoundedCornerShape(14.dp),
          color = if (isSelected) MaterialTheme.colorScheme.secondaryContainer else Color.Transparent,
        ) {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .heightIn(min = 48.dp)
              .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Box(
              modifier = Modifier
                .size(32.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(iconColors.container),
              contentAlignment = Alignment.Center,
            ) {
              Icon(
                imageVector = card.icon.toImageVector(),
                contentDescription = null,
                tint = iconColors.content,
                modifier = Modifier.size(18.dp),
              )
            }
            Spacer(modifier = Modifier.width(12.dp))
            Column(modifier = Modifier.weight(1f)) {
              Text(
                text = card.title,
                style = MaterialTheme.typography.bodyMedium.copy(
                  fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                ),
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
              if (subText != null) {
                Text(
                  text = subText,
                  style = MaterialTheme.typography.labelSmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  maxLines = 2,
                  overflow = TextOverflow.Ellipsis,
                )
              }
            }
            if (customBadge != null) {
              Spacer(modifier = Modifier.width(8.dp))
              customBadge()
            } else if (card.badge != null) {
              Spacer(modifier = Modifier.width(8.dp))
              MoreBadgePill(badge = card.badge)
            }
          }
        }
      }
    }

    railFooter?.invoke()
  }
}

@Composable
private fun MoreSplitDetailPane(
  effectiveKey: String,
  displayEpoch: Long,
  session: MoreSessionSnapshot,
  liveSessionProvider: () -> MoreSessionSnapshot,
  liveRegistrationsProvider: () -> MoreRegistrations,
  liveCountsProvider: () -> MoreLiveCounts,
  liveStringsProvider: () -> MoreStrings,
  registrations: MoreRegistrations,
  controller: MoreNavigationController,
  strings: MoreStrings,
  onOpenDrawer: () -> Unit,
  onSelectionChanged: () -> Unit,
) {
  val stamp = controller.snapshotStamp(session, effectiveKey, displayEpoch)
  fun isCurrent() = controller.isCurrentSplitAction(stamp, liveSessionProvider(), liveRegistrationsProvider())
  fun returnToMenu() {
    if (controller.returnToSplitMenu(stamp, liveSessionProvider(), liveRegistrationsProvider())) {
      onSelectionChanged()
    }
  }
  when {
    effectiveKey == MoreKeys.CORE_ATTENTION -> {
      registrations.attention?.splitContent?.invoke(onOpenDrawer) ?: MoreSplitEmptyState(strings)
    }
    effectiveKey == MoreKeys.CORE_ARCHIVE -> {
      val archiveSearchStamp = remember(session, displayEpoch) {
        controller.snapshotStamp(session, MoreKeys.CORE_SEARCH_ARCHIVE, displayEpoch)
      }
      registrations.archive?.splitContent?.invoke {
        if (controller.selectSplitItem(
            archiveSearchStamp,
            liveSessionProvider(),
            liveRegistrationsProvider(),
            liveCountsProvider(),
            liveStringsProvider(),
          )
        ) {
          onSelectionChanged()
        }
      } ?: MoreSplitEmptyState(strings)
    }
    effectiveKey == MoreKeys.CORE_SEARCH_ARCHIVE -> {
      registrations.search?.splitArchiveContent?.invoke back@{
        if (!isCurrent()) return@back
        controller.handleSplitArchiveSearchBack(
          liveSessionProvider(),
          liveRegistrationsProvider(),
          liveCountsProvider(),
          liveStringsProvider(),
        )
        onSelectionChanged()
      } ?: MoreSplitEmptyState(strings)
    }
    effectiveKey == MoreKeys.CORE_COMMAND_BOARD -> {
      val boardStamp = remember(session, displayEpoch) {
        controller.snapshotStamp(session, MoreKeys.CORE_COMMAND_BOARD, displayEpoch)
      }
      registrations.commandBoard?.splitContent?.invoke { commodoreId, objectiveId ->
        controller.executeCommandBoardOpenObjective(
          stamp = boardStamp,
          commodoreId = commodoreId,
          objectiveId = objectiveId,
          liveSession = liveSessionProvider(),
          liveRegistrations = liveRegistrationsProvider(),
        )
      } ?: MoreSplitEmptyState(strings)
    }
    effectiveKey == MoreKeys.CORE_SEARCH -> {
      registrations.search?.splitGlobalContent?.invoke back@{
        if (!isCurrent()) return@back
        controller.handleSplitGlobalSearchBack(
          liveSessionProvider(),
          liveRegistrationsProvider(),
          liveCountsProvider(),
          liveStringsProvider(),
        )
        onSelectionChanged()
      } ?: MoreSplitEmptyState(strings)
    }
    effectiveKey.startsWith("settings:") -> {
      val sectionId = effectiveKey.removePrefix("settings:")
      CompositionLocalProvider(LocalMoreSplitBack provides ::returnToMenu) {
        MoreProjection.resolveSettingsSection(sectionId, session, registrations, isSplit = true)
          ?.splitContent?.invoke() ?: MoreSplitEmptyState(strings)
      }
    }
    effectiveKey.startsWith("dest:") -> {
      val entryId = effectiveKey.removePrefix("dest:")
      MoreProjection.resolveDestination(entryId, session, registrations, isSplit = true)
        ?.splitContent
        ?.invoke(true)
        ?: MoreSplitEmptyState(strings)
    }
    effectiveKey.startsWith("rail:") -> {
      val entryId = effectiveKey.removePrefix("rail:")
      val tool = MoreProjection.resolveRailTool(entryId, session, registrations, isSplit = true)
      BackHandler(enabled = tool != null) {
        if (!isCurrent()) return@BackHandler
        val live = MoreProjection.resolveRailTool(entryId, liveSessionProvider(), liveRegistrationsProvider(), isSplit = true)
          ?: return@BackHandler
        if (live.hasDetail && live.onCloseDetail != null) live.onCloseDetail.invoke()
        else {
          returnToMenu()
          live.onCloseTool?.invoke()
        }
      }
      tool?.splitContent?.invoke() ?: MoreSplitEmptyState(strings)
    }
    else -> MoreSplitEmptyState(strings)
  }
}

@Composable
private fun MoreSplitEmptyState(strings: MoreStrings) {
  Box(
    modifier = Modifier
      .fillMaxSize()
      .padding(24.dp),
    contentAlignment = Alignment.Center,
  ) {
    Text(
      text = strings.splitSelectTool,
      style = MaterialTheme.typography.bodyLarge,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      textAlign = TextAlign.Center,
    )
  }
}

@Composable
private fun MoreToolSheet(
  title: String,
  strings: MoreStrings,
  onBack: () -> Unit,
  onClose: () -> Unit,
  modifier: Modifier = Modifier,
  content: @Composable () -> Unit,
) {
  BackHandler(enabled = true, onBack = onBack)
  Column(
    modifier = modifier
      .fillMaxSize()
      .background(MaterialTheme.colorScheme.background)
      .pointerInput(Unit) {
        awaitPointerEventScope { while (true) awaitPointerEvent() }
      }
      .semantics { contentDescription = title },
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .statusBarsPadding()
        .padding(horizontal = 8.dp, vertical = 6.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      IconButton(
        onClick = onBack,
        modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp),
      ) {
        Icon(
          imageVector = MoreIconKey.BACK.toImageVector(),
          contentDescription = strings.back,
          tint = MaterialTheme.colorScheme.onSurface,
        )
      }
      Text(
        text = title,
        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
        color = MaterialTheme.colorScheme.onSurface,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        textAlign = TextAlign.Center,
        modifier = Modifier
          .weight(1f)
          .semantics { heading() },
      )
      IconButton(
        onClick = onClose,
        modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp),
      ) {
        Icon(
          imageVector = MoreIconKey.CLOSE.toImageVector(),
          contentDescription = strings.closeTool,
          tint = MaterialTheme.colorScheme.onSurface,
        )
      }
    }
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    Box(
      modifier = Modifier
        .weight(1f)
        .fillMaxWidth()
        .navigationBarsPadding(),
    ) {
      content()
    }
  }
}

@Composable
private fun MoreBadgePill(badge: MoreBadge) {
  val colors = moreBadgeColors(badge.tone)
  Box(
    modifier = Modifier
      .defaultMinSize(minWidth = 22.dp, minHeight = 22.dp)
      .clip(CircleShape)
      .background(colors.container)
      .padding(horizontal = 7.dp, vertical = 2.dp),
    contentAlignment = Alignment.Center,
  ) {
    Text(
      text = badge.text,
      style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
      color = colors.content,
      maxLines = 1,
      softWrap = false,
    )
  }
}
