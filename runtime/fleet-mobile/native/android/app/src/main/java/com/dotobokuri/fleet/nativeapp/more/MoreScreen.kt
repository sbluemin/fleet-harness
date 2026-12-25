package com.dotobokuri.fleet.nativeapp.more

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.Icon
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.ui.FleetIconButton
import com.dotobokuri.fleet.nativeapp.ui.FleetMenuButton
import com.dotobokuri.fleet.nativeapp.ui.FleetMenuItem
import com.dotobokuri.fleet.nativeapp.ui.FleetMotion
import com.dotobokuri.fleet.nativeapp.ui.FleetRow
import com.dotobokuri.fleet.nativeapp.ui.FleetSpace
import com.dotobokuri.fleet.nativeapp.ui.FleetTitle
import com.dotobokuri.fleet.nativeapp.ui.FleetTopBar
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens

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
 * Single-pane (phone) More screen: a plain list + bottom search + menu and settings in the bar +
 * phone tool sheet overlay with detail-first back and full close.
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
  /** Not shown. Home still passes it; the console name lives in Home and Settings now. */
  @Suppress("UNUSED_PARAMETER") topBarCenter: (@Composable () -> Unit)? = null,
  strings: MoreStrings = MoreStrings.forLocale(),
  reducedMotion: Boolean? = null,
  onOpenLocalSearch: (() -> Unit)? = null,
  isRefreshing: Boolean = false,
  onRefresh: (() -> Unit)? = null,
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

  Box(
    modifier = modifier
      .fillMaxSize()
      .background(MaterialTheme.colorScheme.background)
      .semantics { contentDescription = strings.moreTitle },
  ) {
    Column(modifier = Modifier.fillMaxSize().semantics { if (openSheet != null) hideFromAccessibility() }) {
      MorePhoneTopBar(
        strings = strings,
        showSettingsButton = projection.showSettingsButton,
        isRefreshing = isRefreshing,
        onRefresh = onRefresh,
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
          LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(
              top = 8.dp,
              bottom = if (projection.showBottomSearchPill || localSearch != null) 96.dp else 24.dp,
            ),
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
              MoreToolRow(
                card = card.withLiveSubtitle(session, registrations, isSplit = false),
                strings = strings,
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
      enter = if (isReducedMotion) EnterTransition.None else fadeIn(tween(FleetMotion.APPEAR_MS, easing = FleetMotion.Ease)),
      exit = if (isReducedMotion) ExitTransition.None else fadeOut(tween(FleetMotion.APPEAR_MS, easing = FleetMotion.Ease)),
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
  isRefreshing: Boolean = false,
  onRefresh: (() -> Unit)? = null,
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
      isRefreshing = isRefreshing,
      onRefresh = onRefresh,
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
          MoreBadgeText(row.badge)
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

  val tokens = LocalFleetTokens.current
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
  isRefreshing: Boolean,
  onRefresh: (() -> Unit)?,
  onOpenDrawer: () -> Unit,
  onOpenSettings: () -> Unit,
) {
  FleetTopBar(
    modifier = Modifier.statusBarsPadding(),
    leading = { FleetIconButton(MoreIconKey.MENU.toImageVector(), strings.openDrawerAria, onOpenDrawer) },
    trailing = {
      if (onRefresh != null) MoreRefreshMenu(strings, isRefreshing, onRefresh)
      if (showSettingsButton) FleetIconButton(MoreIconKey.SETTINGS.toImageVector(), strings.settingsAria, onOpenSettings)
      if (onRefresh == null && !showSettingsButton) Spacer(Modifier.width(48.dp))
    },
  ) {
    FleetTitle(strings.moreTitle, Modifier.semantics { heading() })
  }
}

@Composable
private fun MoreRefreshMenu(strings: MoreStrings, isRefreshing: Boolean, onRefresh: () -> Unit) {
  FleetMenuButton(strings.moreActions) { dismiss ->
    FleetMenuItem(Icons.Rounded.Refresh, strings.refresh, enabled = !isRefreshing) {
      dismiss()
      onRefresh()
    }
  }
}

/** The phone list and the split rail show the same row. */
@Composable
private fun MoreToolRow(
  card: MoreCardItem,
  strings: MoreStrings,
  customBadge: (@Composable () -> Unit)?,
  onClick: () -> Unit,
  isSelected: Boolean = false,
) {
  val tokens = LocalFleetTokens.current
  FleetRow(
    title = card.title,
    subtitle = MoreProjection.formatCardSubtitle(card, strings),
    isSelected = isSelected,
    onClick = { if (!card.disabled) onClick() },
    modifier = Modifier
      .alpha(if (card.disabled || card.desktopOnly) 0.5f else 1f)
      .semantics {
        if (card.disabled) {
          disabled()
          card.disabledReason?.let { stateDescription = it }
        }
      },
    leading = { Icon(card.icon.toImageVector(), null, Modifier.size(24.dp), tint = tokens.textPrimary) },
    trailing = customBadge ?: card.badge?.let { badge -> { MoreBadgeText(badge) } },
  )
}

@Composable
private fun MoreBottomSearchDock(
  strings: MoreStrings,
  onClick: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val tokens = LocalFleetTokens.current
  val bg = tokens.canvas
  Box(
    modifier = modifier
      .fillMaxWidth()
      .background(Brush.verticalGradient(listOf(bg.copy(alpha = 0f), bg.copy(alpha = 0.92f), bg)))
      .navigationBarsPadding()
      .padding(start = FleetSpace.Page, end = FleetSpace.Page, top = 16.dp, bottom = 12.dp),
  ) {
    Surface(
      onClick = onClick,
      modifier = Modifier.fillMaxWidth().semantics { contentDescription = strings.searchAria },
      shape = CircleShape,
      color = tokens.surfaceCapsule,
      border = BorderStroke(1.dp, tokens.surfaceCapsuleRim),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        Icon(MoreIconKey.SEARCH.toImageVector(), null, Modifier.size(20.dp), tint = tokens.textSecondary)
        Text(
          strings.searchTitle, style = MaterialTheme.typography.bodyLarge, color = tokens.textSecondary,
          maxLines = 1, overflow = TextOverflow.Ellipsis,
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
  isRefreshing: Boolean,
  onRefresh: (() -> Unit)?,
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
        .heightIn(min = 56.dp)
        .padding(start = 16.dp, end = 4.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Box(modifier = Modifier.weight(1f)) {
        if (railHeader != null) {
          railHeader()
        } else {
          Text(
            text = strings.moreTitle,
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.onBackground,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
              .padding(horizontal = 4.dp)
              .semantics { heading() },
          )
        }
      }
      if (onRefresh != null) MoreRefreshMenu(strings, isRefreshing, onRefresh)
      if (showSettingsButton) FleetIconButton(MoreIconKey.SETTINGS.toImageVector(), strings.settingsAria, onOpenSettings)
    }

    LazyColumn(
      modifier = Modifier.weight(1f).fillMaxWidth(),
      contentPadding = PaddingValues(vertical = 8.dp),
    ) {
      items(items = cards, key = { it.key }) { card ->
        MoreToolRow(
          card = card,
          strings = strings,
          isSelected = highlightedKey == card.key,
          customBadge = attentionBadgeSlot?.takeIf { card.kind == MoreItemKind.ATTENTION && card.badgeCount > 0 }
            ?.let { slot -> { slot(card.badgeCount) } },
          onClick = { onSelectCard(card) },
        )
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
    FleetTopBar(
      modifier = Modifier.statusBarsPadding(),
      leading = { FleetIconButton(MoreIconKey.BACK.toImageVector(), strings.back, onBack) },
      trailing = { FleetIconButton(MoreIconKey.CLOSE.toImageVector(), strings.closeTool, onClose) },
    ) {
      FleetTitle(title, Modifier.semantics { heading() })
    }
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
private fun MoreBadgeText(badge: MoreBadge) {
  Text(
    badge.text, style = MaterialTheme.typography.bodySmall, color = moreBadgeColor(badge.tone),
    maxLines = 1, softWrap = false,
  )
}
