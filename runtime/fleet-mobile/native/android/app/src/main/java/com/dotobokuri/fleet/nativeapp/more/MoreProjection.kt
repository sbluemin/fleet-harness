package com.dotobokuri.fleet.nativeapp.more

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.setValue

/**
 * Pure, deterministic projection and selection rules for the More surface and Drawer shortcuts.
 * Mirrors `mobile-tools.tsx`, `mobile-destinations.ts`, and `mobile-shortcut-sheet.tsx`.
 */
object MoreProjection {

  /** Formats attention count for badge display: 0 hidden, >99 capped at "99+". */
  fun formatAttentionBadgeText(count: Int): String? = when {
    count <= 0 -> null
    count > 99 -> "99+"
    else -> count.toString()
  }

  /**
   * Computes visible, shown, authorized plugin destinations sorted by `order` ascending
   * with registration order as stable tie-breaker.
   */
  fun shownDestinations(
    destinations: List<MoreDestinationEntry>,
    session: MoreSessionSnapshot,
  ): List<MoreDestinationEntry> {
    if (!session.hasValidSession) return emptyList()
    return destinations
      .withIndex()
      .filter { (_, entry) ->
        entry.visible &&
          entry.shown &&
          session.isAuthorized(entry.requiresFullSession, entry.requiredPermission)
      }
      .sortedWith(compareBy<IndexedValue<MoreDestinationEntry>> { it.value.order }.thenBy { it.index })
      .map { it.value }
  }

  /**
   * Returns the featured destination: the first shown destination with `chip != false`
   * that declares a trailing provider (`hasTrailingProvider == true`), even if its
   * current `trailingValue` is null or blank.
   */
  fun featuredDestination(shown: List<MoreDestinationEntry>): MoreDestinationEntry? =
    shown.firstOrNull { it.hasTrailingProvider && it.chip }

  /**
   * Filters shown destinations for More cards and Drawer shortcuts:
   * excludes the featured destination and any `chip == false` destination.
   */
  fun chipShortcutDestinations(shown: List<MoreDestinationEntry>): List<MoreDestinationEntry> {
    val featured = featuredDestination(shown)
    return shown.filter { it !== featured && it.chip }
  }

  /**
   * Projects the More surface (phone single-pane or 2-pane split).
   *
   * Items without a real entry for the active layout (`onOpen` on phone, `splitContent` in split)
   * are omitted, except metadata-backed `desktopOnly` rail tools which render dimmed/disabled.
   */
  fun projectMoreSurface(
    session: MoreSessionSnapshot,
    registrations: MoreRegistrations,
    counts: MoreLiveCounts,
    strings: MoreStrings,
    isSplit: Boolean,
  ): MoreSurfaceProjection {
    if (!session.hasValidSession) {
      return MoreSurfaceProjection(
        cards = emptyList(),
        showSettingsButton = false,
        showBottomSearchPill = false,
        attentionCount = 0,
      )
    }

    val seenKeys = LinkedHashSet<String>()
    val primaryCards = ArrayList<MoreCardItem>()

    val attentionReg = registrations.attention
    val attentionRegistered = attentionReg != null &&
      if (isSplit) attentionReg.splitContent != null else attentionReg.onOpen != null
    val attentionAuthorized = attentionRegistered &&
      session.isAuthorized(attentionReg!!.requiresFullSession, attentionReg.requiredPermission)
    val safeAttentionCount = if (attentionAuthorized) counts.attentionCount.coerceAtLeast(0) else 0

    if (attentionAuthorized && seenKeys.add(MoreKeys.CORE_ATTENTION)) {
      val badgeText = formatAttentionBadgeText(safeAttentionCount)
      primaryCards += MoreCardItem(
        key = MoreKeys.CORE_ATTENTION,
        kind = MoreItemKind.ATTENTION,
        targetId = MoreKeys.CORE_ATTENTION,
        icon = MoreIconKey.SPARK,
        tone = if (safeAttentionCount > 0) MoreTone.AWAITING else MoreTone.AMBER,
        title = strings.attentionTitle,
        badge = badgeText?.let { MoreBadge(text = it, tone = MoreBadgeTone.AWAITING) },
        badgeCount = safeAttentionCount,
      )
    }

    val archiveReg = registrations.archive
    val archiveRegistered = archiveReg != null &&
      if (isSplit) archiveReg.splitContent != null else archiveReg.onOpen != null
    if (archiveRegistered &&
      session.isAuthorized(archiveReg!!.requiresFullSession, archiveReg.requiredPermission) &&
      seenKeys.add(MoreKeys.CORE_ARCHIVE)
    ) {
      val safeArchiveTotal = counts.archiveTotal.coerceAtLeast(0)
      primaryCards += MoreCardItem(
        key = MoreKeys.CORE_ARCHIVE,
        kind = MoreItemKind.ARCHIVE,
        targetId = MoreKeys.CORE_ARCHIVE,
        icon = MoreIconKey.ARCHIVE,
        tone = MoreTone.CERULEAN,
        title = strings.archiveTitle,
        badge = if (safeArchiveTotal > 0) {
          MoreBadge(text = safeArchiveTotal.toString(), tone = MoreBadgeTone.NEUTRAL)
        } else {
          null
        },
        badgeCount = safeArchiveTotal,
      )
    }

    val boardReg = registrations.commandBoard
    val boardRegistered = boardReg != null &&
      if (isSplit) boardReg.splitContent != null else boardReg.onOpen != null
    if (boardRegistered &&
      session.isAuthorized(boardReg!!.requiresFullSession, boardReg.requiredPermission) &&
      seenKeys.add(MoreKeys.CORE_COMMAND_BOARD)
    ) {
      val safeReviewCount = counts.commandBoardReviewCount.coerceAtLeast(0)
      primaryCards += MoreCardItem(
        key = MoreKeys.CORE_COMMAND_BOARD,
        kind = MoreItemKind.COMMAND_BOARD,
        targetId = MoreKeys.CORE_COMMAND_BOARD,
        icon = MoreIconKey.COMMAND_BOARD,
        tone = MoreTone.INDIGO,
        title = strings.commandBoardTitle,
        badge = if (safeReviewCount > 0) {
          MoreBadge(text = safeReviewCount.toString(), tone = MoreBadgeTone.AWAITING)
        } else {
          null
        },
        badgeCount = safeReviewCount,
      )
    }

    val authorizedSettings = registrations.settingsSections.filter { section ->
      val hasTarget = if (isSplit) section.splitContent != null else section.onOpen != null
      hasTarget && session.isAuthorized(section.requiresFullSession, section.requiredPermission)
    }

    for (section in authorizedSettings) {
      if (!section.isPluginRow) continue
      val key = MoreKeys.settings(section.sectionId)
      if (!seenKeys.add(key)) continue
      primaryCards += MoreCardItem(
        key = key,
        kind = MoreItemKind.SETTINGS_ROW,
        targetId = section.sectionId,
        icon = section.icon ?: MoreIconKey.CHART,
        tone = MoreTone.TEAL,
        title = section.title,
        subtitle = section.subtitle,
      )
    }

    val modelsSection = authorizedSettings.firstOrNull { it.isModelsSection && !it.isPluginRow }
    if (modelsSection != null) {
      val key = MoreKeys.settings(modelsSection.sectionId)
      if (seenKeys.add(key)) {
        primaryCards += MoreCardItem(
          key = key,
          kind = MoreItemKind.MODELS_SECTION,
          targetId = modelsSection.sectionId,
          icon = modelsSection.icon ?: MoreIconKey.GATE,
          tone = MoreTone.NEUTRAL,
          title = modelsSection.title,
          subtitle = null,
        )
      }
    }

    val shownDests = shownDestinations(registrations.destinations, session)
    for (dest in chipShortcutDestinations(shownDests)) {
      val hasTarget = if (isSplit) dest.splitContent != null else dest.onOpen != null
      if (!hasTarget) continue
      val key = MoreKeys.destination(dest.entryId)
      if (!seenKeys.add(key)) continue
      primaryCards += MoreCardItem(
        key = key,
        kind = MoreItemKind.DESTINATION,
        targetId = dest.entryId,
        icon = dest.icon,
        tone = MoreTone.INDIGO,
        title = dest.title,
        subtitle = dest.subtitle,
        badge = resolveDestinationBadge(dest, counts),
      )
    }

    val searchReg = registrations.search
    val searchAuthorized = searchReg != null &&
      session.isAuthorized(searchReg.requiresFullSession, searchReg.requiredPermission)
    val searchPhoneRegistered = searchAuthorized && searchReg!!.onOpenGlobal != null
    val searchSplitRegistered = searchAuthorized && searchReg!!.splitGlobalContent != null
    if (isSplit && searchSplitRegistered && seenKeys.add(MoreKeys.CORE_SEARCH)) {
      primaryCards += MoreCardItem(
        key = MoreKeys.CORE_SEARCH,
        kind = MoreItemKind.SEARCH,
        targetId = MoreKeys.CORE_SEARCH,
        icon = MoreIconKey.SEARCH,
        tone = MoreTone.NEUTRAL,
        title = strings.searchTitle,
      )
    }

    // Any declared destination ID (even hidden, chip=false, or featured) must never re-appear as a general rail tool.
    val declaredDestinationIds = registrations.destinations.mapTo(HashSet()) { it.entryId }
    val railCards = ArrayList<MoreCardItem>()
    for (tool in registrations.railTools) {
      if (!tool.visible) continue
      if (tool.entryId == MoreKeys.SETTINGS_RAIL_ENTRY_ID) continue
      if (tool.entryId in declaredDestinationIds) continue
      if (!session.isAuthorized(tool.requiresFullSession, tool.requiredPermission)) continue

      val desktopOnly = !tool.mobileAvailable
      if (!desktopOnly) {
        val hasTarget = if (isSplit) tool.splitContent != null else (tool.onOpen != null || tool.sheetContent != null)
        if (!hasTarget) continue
      }

      val key = MoreKeys.rail(tool.entryId)
      if (!seenKeys.add(key)) continue

      val requiresTheater = tool.scope != MoreToolScope.FLEET
      val missingTheater = requiresTheater && session.theaterId.isNullOrBlank()
      val disabled = desktopOnly || missingTheater
      val disabledReason = when {
        desktopOnly -> strings.desktopOnly
        missingTheater -> strings.noTheaterReason
        else -> null
      }

      railCards += MoreCardItem(
        key = key,
        kind = MoreItemKind.RAIL_TOOL,
        targetId = tool.entryId,
        icon = tool.icon,
        tone = MoreTone.NEUTRAL,
        title = tool.title,
        subtitle = tool.subtitle,
        desktopOnly = desktopOnly,
        disabled = disabled,
        disabledReason = disabledReason,
        requiresTheater = requiresTheater,
      )
    }

    val orderedCards = (primaryCards + railCards).sortedBy { if (it.desktopOnly) 1 else 0 }

    val settingsRootReg = registrations.settingsRoot
    val showSettingsButton = settingsRootReg != null &&
      session.isAuthorized(settingsRootReg.requiresFullSession, settingsRootReg.requiredPermission)

    return MoreSurfaceProjection(
      cards = orderedCards,
      showSettingsButton = showSettingsButton,
      showBottomSearchPill = !isSplit && searchPhoneRegistered,
      attentionCount = safeAttentionCount,
    )
  }

  /**
   * Projects the drawer shortcut fragment (to be embedded inside the existing host drawer).
   * Includes registered chip shortcut destinations (excluding featured and `chip == false`),
   * followed by Archive (ONLY if registered & authorized, and explicitly with NO badge).
   * Footer Search and Settings icon buttons are exposed ONLY when registered & authorized.
   */
  fun projectDrawerShortcuts(
    session: MoreSessionSnapshot,
    registrations: MoreRegistrations,
    counts: MoreLiveCounts,
    strings: MoreStrings,
  ): MoreDrawerProjection {
    if (!session.hasValidSession) {
      return MoreDrawerProjection(
        rows = emptyList(),
        showSearchButton = false,
        showSettingsButton = false,
      )
    }

    val seenKeys = LinkedHashSet<String>()
    val rows = ArrayList<MoreDrawerShortcutRow>()

    val shownDests = shownDestinations(registrations.destinations, session)
    for (dest in chipShortcutDestinations(shownDests)) {
      if (dest.onOpen == null) continue
      val key = MoreKeys.destination(dest.entryId)
      if (!seenKeys.add(key)) continue
      rows += MoreDrawerShortcutRow(
        key = key,
        kind = MoreItemKind.DESTINATION,
        targetId = dest.entryId,
        icon = dest.icon,
        label = dest.title,
        badge = resolveDestinationBadge(dest, counts),
      )
    }

    val archiveReg = registrations.archive
    if (archiveReg != null &&
      archiveReg.onOpen != null &&
      session.isAuthorized(archiveReg.requiresFullSession, archiveReg.requiredPermission) &&
      seenKeys.add(MoreKeys.CORE_ARCHIVE)
    ) {
      rows += MoreDrawerShortcutRow(
        key = MoreKeys.CORE_ARCHIVE,
        kind = MoreItemKind.ARCHIVE,
        targetId = MoreKeys.CORE_ARCHIVE,
        icon = MoreIconKey.ARCHIVE,
        label = strings.archiveTitle,
        badge = null,
      )
    }

    val searchReg = registrations.search
    val showSearchButton = searchReg != null &&
      searchReg.onOpenGlobal != null &&
      session.isAuthorized(searchReg.requiresFullSession, searchReg.requiredPermission)

    val settingsRootReg = registrations.settingsRoot
    val showSettingsButton = settingsRootReg != null &&
      session.isAuthorized(settingsRootReg.requiresFullSession, settingsRootReg.requiredPermission)

    return MoreDrawerProjection(
      rows = rows,
      showSearchButton = showSearchButton,
      showSettingsButton = showSettingsButton,
    )
  }

  /**
   * Resolves the default split selection when no valid selection is active:
   * 1. `core:attention` if `attentionCount > 0` and enabled
   * 2. `core:command-board` if enabled
   * 3. First enabled card
   * 4. `null` (empty guidance)
   */
  fun resolveDefaultSelection(
    cards: List<MoreCardItem>,
    attentionCount: Int,
  ): String? {
    if (attentionCount > 0 && cards.any { it.key == MoreKeys.CORE_ATTENTION && !it.disabled }) {
      return MoreKeys.CORE_ATTENTION
    }
    if (cards.any { it.key == MoreKeys.CORE_COMMAND_BOARD && !it.disabled }) {
      return MoreKeys.CORE_COMMAND_BOARD
    }
    return cards.firstOrNull { !it.disabled }?.key
  }

  /**
   * Resolves the effective split selection without performing any navigation or write side-effects.
   * Preserves a valid existing selection across badge changes; falls back to [resolveDefaultSelection]
   * when the selection is null, disabled, unauthorized, or unregistered.
   */
  fun resolveEffectiveSelection(
    selection: String?,
    cards: List<MoreCardItem>,
    attentionCount: Int,
    archiveSearchAvailable: Boolean,
  ): String? {
    if (selection == MoreKeys.CORE_SEARCH_ARCHIVE) {
      val archiveAvailable = cards.any { it.key == MoreKeys.CORE_ARCHIVE && !it.disabled }
      if (archiveAvailable && archiveSearchAvailable) return MoreKeys.CORE_SEARCH_ARCHIVE
      return resolveDefaultSelection(cards, attentionCount)
    }
    if (selection != null && cards.any { it.key == selection && !it.disabled }) {
      return selection
    }
    return resolveDefaultSelection(cards, attentionCount)
  }

  fun highlightedSplitKey(effectiveKey: String?): String? =
    if (effectiveKey == MoreKeys.CORE_SEARCH_ARCHIVE) MoreKeys.CORE_ARCHIVE else effectiveKey

  internal fun resolveSettingsSection(
    sectionId: String,
    session: MoreSessionSnapshot,
    registrations: MoreRegistrations,
    isSplit: Boolean,
  ): MoreSettingsSectionEntry? {
    if (!session.hasValidSession) return null
    val authorized = registrations.settingsSections.filter { section ->
      val hasTarget = if (isSplit) section.splitContent != null else section.onOpen != null
      hasTarget && session.isAuthorized(section.requiresFullSession, section.requiredPermission)
    }
    authorized.firstOrNull { it.isPluginRow && it.sectionId == sectionId }?.let { return it }
    val models = authorized.firstOrNull { it.isModelsSection && !it.isPluginRow }
    return if (models?.sectionId == sectionId) models else null
  }

  internal fun resolveDestination(
    entryId: String,
    session: MoreSessionSnapshot,
    registrations: MoreRegistrations,
    isSplit: Boolean,
  ): MoreDestinationEntry? {
    if (!session.hasValidSession) return null
    val shown = shownDestinations(registrations.destinations, session)
    return chipShortcutDestinations(shown).firstOrNull { dest ->
      val hasTarget = if (isSplit) dest.splitContent != null else dest.onOpen != null
      hasTarget && dest.entryId == entryId
    }
  }

  internal fun resolveRailTool(
    entryId: String,
    session: MoreSessionSnapshot,
    registrations: MoreRegistrations,
    isSplit: Boolean,
  ): MoreRailToolEntry? {
    if (!session.hasValidSession) return null
    if (entryId == MoreKeys.SETTINGS_RAIL_ENTRY_ID) return null
    val declaredDestinationIds = registrations.destinations.mapTo(HashSet()) { it.entryId }
    if (entryId in declaredDestinationIds) return null
    return registrations.railTools.firstOrNull { tool ->
      tool.entryId == entryId &&
        tool.visible &&
        tool.mobileAvailable &&
        session.isAuthorized(tool.requiresFullSession, tool.requiredPermission) &&
        (tool.scope == MoreToolScope.FLEET || !session.theaterId.isNullOrBlank()) &&
        if (isSplit) tool.splitContent != null else (tool.onOpen != null || tool.sheetContent != null)
    }
  }

  internal fun formatCardSubtitle(card: MoreCardItem, strings: MoreStrings): String? {
    val parts = buildList {
      if (!card.subtitle.isNullOrBlank()) add(card.subtitle)
      if (card.desktopOnly) add(strings.desktopOnly)
    }
    return if (parts.isEmpty()) null else parts.joinToString(" — ")
  }

  private fun resolveDestinationBadge(
    dest: MoreDestinationEntry,
    counts: MoreLiveCounts,
  ): MoreBadge? {
    val trailing = dest.trailingValue
    if (trailing != null && trailing.text.isNotBlank()) {
      return MoreBadge(
        text = trailing.text,
        tone = if (trailing.tone == MoreTrailingTone.DANGER) MoreBadgeTone.DANGER else MoreBadgeTone.NEUTRAL,
      )
    }
    val pluginCount = (counts.pluginAttentionCounts[dest.entryId] ?: 0).coerceAtLeast(0)
    val badgeText = formatAttentionBadgeText(pluginCount) ?: return null
    return MoreBadge(text = badgeText, tone = MoreBadgeTone.AWAITING)
  }
}

private class InMemoryMoreReturnContract : MoreReturnContract {
  private var target: MoreReturnTarget? = null
  override fun current(): MoreReturnTarget? = target
  override fun reserveMore() { target = MoreReturnTarget.MORE }
  override fun clear() { target = null }
  override fun consume(): MoreReturnTarget? {
    val value = target
    target = null
    return value
  }
}

/**
 * Pure, testable controller for More interaction state:
 * - Split selection (auto-selection is rendering only, never invokes callbacks)
 * - Phone return-destination reservation via a single [MoreReturnContract]
 * - Phone active tool sheet with detail-first back and full close
 * - Post-drawer-close single-shot action coordinator
 * - Monotonic state epoch so stale taps/callbacks are invalidated even after revoke-and-recover
 */
class MoreNavigationController(
  private val returnContract: MoreReturnContract = InMemoryMoreReturnContract(),
) {

  private data class EnvironmentFingerprint(
    val identity: MoreSessionIdentity,
    val sessionActive: Boolean,
    val accessLevel: MoreAccessLevel,
    val commodoreId: String?,
    val theaterId: String?,
    val grantedPermissions: Set<String>,
    val registrationKeys: Set<String>,
    val archiveBinding: Any?,
  )

  private data class PendingDrawerAction(
    val stamp: MoreActionStamp,
    val kind: PendingDrawerKind,
  )

  private enum class PendingDrawerKind {
    SHORTCUT_ROW,
    FOOTER_SEARCH,
    FOOTER_SETTINGS,
  }

  private var lastFingerprint: EnvironmentFingerprint? = null
  private var stateEpoch: Long by mutableLongStateOf(0L)
  private var explicitSplitSelection: String? = null
  private var showingSplitMenu = false
  private var nextToolVisit = 0L
  private var lastReportedDetail = false
  private var activeToolSheet: MoreActiveToolSheet? = null
  private var pendingDrawerAction: PendingDrawerAction? = null

  val currentStateEpoch: Long
    get() = stateEpoch

  val currentSplitSelection: String?
    get() = explicitSplitSelection

  val currentReturnTarget: MoreReturnTarget?
    get() = returnContract.current()

  val currentToolSheet: MoreActiveToolSheet?
    get() = activeToolSheet

  /**
   * Returns the active phone tool sheet ONLY if it belongs to the live session's exact authority
   * context and its tool registration is still valid. Prevents rendering a previous account's
   * tool sheet before `LaunchedEffect(reconcile)` executes.
   */
  fun visibleToolSheet(
    liveSession: MoreSessionSnapshot,
    liveRegistrations: MoreRegistrations,
  ): MoreActiveToolSheet? {
    val sheet = activeToolSheet ?: return null
    if (!liveSession.hasValidSession) return null
    val fp = lastFingerprint ?: return null
    val sameContext = fp.identity == liveSession.identity &&
      fp.sessionActive == liveSession.sessionActive &&
      fp.accessLevel == liveSession.accessLevel &&
      fp.commodoreId == liveSession.commodoreId &&
      fp.theaterId == liveSession.theaterId &&
      fp.grantedPermissions == liveSession.grantedPermissions
    if (!sameContext) return null
    val tool = MoreProjection.resolveRailTool(sheet.entryId, liveSession, liveRegistrations, isSplit = false)
      ?: return null
    if (tool.sheetContent == null) return null
    return sheet.copy(title = tool.title)
  }

  val hasPendingDrawerAction: Boolean
    get() = pendingDrawerAction != null

  val pendingDrawerItemKey: String?
    get() = pendingDrawerAction?.stamp?.itemKey

  /**
   * Reconciles controller state against the latest session snapshot and registrations.
   * Any change in session identity, active state, access level, commodore, theater, permissions,
   * or registered targets advances [stateEpoch] so any earlier tap/callback is invalidated even
   * if the prior state is later restored.
   *
   * Any session identity, active state, access level, commodore, theater, or permission change
   * also clears previous split selection, return reservation, open tool sheet, and queued drawer actions.
   */
  fun reconcile(
    session: MoreSessionSnapshot,
    registrations: MoreRegistrations,
  ) {
    val nextFingerprint = computeFingerprint(session, registrations)
    val prevFingerprint = lastFingerprint
    val authorityContextChanged = prevFingerprint == null ||
      prevFingerprint.identity != nextFingerprint.identity ||
      prevFingerprint.sessionActive != nextFingerprint.sessionActive ||
      prevFingerprint.accessLevel != nextFingerprint.accessLevel ||
      prevFingerprint.commodoreId != nextFingerprint.commodoreId ||
      prevFingerprint.theaterId != nextFingerprint.theaterId ||
      prevFingerprint.grantedPermissions != nextFingerprint.grantedPermissions

    if (prevFingerprint != nextFingerprint) {
      stateEpoch += 1L
      lastFingerprint = nextFingerprint
      pendingDrawerAction = null
    }

    if (!session.hasValidSession || authorityContextChanged) {
      explicitSplitSelection = null
      showingSplitMenu = false
      returnContract.clear()
      activeToolSheet = null
      pendingDrawerAction = null
      return
    }

    val openSheet = activeToolSheet
    if (openSheet != null) {
      val tool = MoreProjection.resolveRailTool(openSheet.entryId, session, registrations, isSplit = false)
      activeToolSheet = if (tool?.sheetContent == null) null else {
        // A second Back may arrive before the owner has published its detail dismissal.
        val changed = lastReportedDetail != tool.hasDetail
        lastReportedDetail = tool.hasDetail
        openSheet.copy(title = tool.title, hasDetail = if (changed) tool.hasDetail else openSheet.hasDetail)
      }
    }
  }

  /**
   * Resolves AND pins the effective split selection at display time (`mobile-tools.tsx:349-354`).
   * Pinning prevents later badge transitions (e.g. attention 0 -> >0) from overriding an already
   * displayed default selection (e.g. command-board). When the pinned selection disappears or
   * becomes disabled, pins the next default (or null).
   * Pure state update: NEVER invokes any `onOpen` or write callbacks.
   */
  fun syncSplitSelection(
    session: MoreSessionSnapshot,
    registrations: MoreRegistrations,
    counts: MoreLiveCounts,
    strings: MoreStrings,
  ): String? {
    reconcile(session, registrations)
    val resolved = effectiveSplitSelection(session, registrations, counts, strings)
    if (explicitSplitSelection != resolved) {
      explicitSplitSelection = resolved
    }
    return resolved
  }

  /**
   * Resolves effective split selection for rendering without mutating state or invoking callbacks.
   */
  fun effectiveSplitSelection(
    session: MoreSessionSnapshot,
    registrations: MoreRegistrations,
    counts: MoreLiveCounts,
    strings: MoreStrings,
  ): String? {
    if (!session.hasValidSession) return null
    val projection = MoreProjection.projectMoreSurface(
      session = session,
      registrations = registrations,
      counts = counts,
      strings = strings,
      isSplit = true,
    )
    val archiveSearchAvailable = registrations.search != null &&
      registrations.search.supportsArchiveScope &&
      registrations.search.splitArchiveContent != null &&
      session.isAuthorized(registrations.search.requiresFullSession, registrations.search.requiredPermission)
    val sameContext = lastFingerprint != null &&
      lastFingerprint!!.identity == session.identity &&
      lastFingerprint!!.commodoreId == session.commodoreId &&
      lastFingerprint!!.theaterId == session.theaterId &&
      lastFingerprint!!.accessLevel == session.accessLevel &&
      lastFingerprint!!.grantedPermissions == session.grantedPermissions
    if (sameContext && showingSplitMenu) return null
    val baseSelection = if (sameContext) explicitSplitSelection else null
    return MoreProjection.resolveEffectiveSelection(
      selection = baseSelection,
      cards = projection.cards,
      attentionCount = projection.attentionCount,
      archiveSearchAvailable = archiveSearchAvailable,
    )
  }

  /**
   * Pure read-only stamp snapshot for display-time binding in Compose.
   * Does NOT call [reconcile], so an old composition cannot overwrite newer controller state.
   */
  fun snapshotStamp(
    session: MoreSessionSnapshot,
    itemKey: String,
    epoch: Long = stateEpoch,
  ): MoreActionStamp = MoreActionStamp(
    sessionIdentity = session.identity,
    stateEpoch = epoch,
    commodoreId = session.commodoreId,
    theaterId = session.theaterId,
    itemKey = itemKey,
  )

  /**
   * Reconciles and captures a fresh stamp for programmatic callers / tests.
   */
  fun captureStamp(
    session: MoreSessionSnapshot,
    registrations: MoreRegistrations,
    itemKey: String,
  ): MoreActionStamp {
    reconcile(session, registrations)
    return snapshotStamp(session, itemKey, stateEpoch)
  }

  fun selectSplitItem(
    stamp: MoreActionStamp,
    liveSession: MoreSessionSnapshot,
    liveRegistrations: MoreRegistrations,
    liveCounts: MoreLiveCounts,
    strings: MoreStrings,
  ): Boolean {
    reconcile(liveSession, liveRegistrations)
    if (!isStampFresh(stamp, liveSession)) return false

    val projection = MoreProjection.projectMoreSurface(
      session = liveSession,
      registrations = liveRegistrations,
      counts = liveCounts,
      strings = strings,
      isSplit = true,
    )
    if (stamp.itemKey == MoreKeys.CORE_SEARCH_ARCHIVE) {
      val archiveEnabled = projection.cards.any { it.key == MoreKeys.CORE_ARCHIVE && !it.disabled }
      val archiveSearchAuthorized = liveRegistrations.search != null &&
        liveRegistrations.search.supportsArchiveScope &&
        liveRegistrations.search.splitArchiveContent != null &&
        liveSession.isAuthorized(
          liveRegistrations.search.requiresFullSession,
          liveRegistrations.search.requiredPermission,
        )
      if (!archiveEnabled || !archiveSearchAuthorized) return false
      activeToolSheet = null
      showingSplitMenu = false
      explicitSplitSelection = MoreKeys.CORE_SEARCH_ARCHIVE
      return true
    }

    val card = projection.cards.firstOrNull { it.key == stamp.itemKey && !it.disabled } ?: return false
    if (card.requiresTheater && liveSession.theaterId != stamp.theaterId) return false
    activeToolSheet = null
    showingSplitMenu = false
    explicitSplitSelection = card.key
    return true
  }

  internal fun isCurrentSplitAction(
    stamp: MoreActionStamp,
    liveSession: MoreSessionSnapshot,
    liveRegistrations: MoreRegistrations,
  ): Boolean {
    reconcile(liveSession, liveRegistrations)
    return isStampFresh(stamp, liveSession) && explicitSplitSelection == stamp.itemKey
  }

  internal fun returnToSplitMenu(
    stamp: MoreActionStamp,
    liveSession: MoreSessionSnapshot,
    liveRegistrations: MoreRegistrations,
  ): Boolean {
    if (!isCurrentSplitAction(stamp, liveSession, liveRegistrations)) return false
    showingSplitMenu = true
    explicitSplitSelection = null
    return true
  }

  fun handleSplitArchiveSearchBack(
    liveSession: MoreSessionSnapshot,
    liveRegistrations: MoreRegistrations,
    liveCounts: MoreLiveCounts,
    strings: MoreStrings,
  ): String? {
    reconcile(liveSession, liveRegistrations)
    val projection = MoreProjection.projectMoreSurface(
      session = liveSession,
      registrations = liveRegistrations,
      counts = liveCounts,
      strings = strings,
      isSplit = true,
    )
    val next = if (projection.cards.any { it.key == MoreKeys.CORE_ARCHIVE && !it.disabled }) {
      MoreKeys.CORE_ARCHIVE
    } else {
      MoreProjection.resolveDefaultSelection(projection.cards, projection.attentionCount)
    }
    explicitSplitSelection = next
    return next
  }

  fun handleSplitGlobalSearchBack(
    liveSession: MoreSessionSnapshot,
    liveRegistrations: MoreRegistrations,
    liveCounts: MoreLiveCounts,
    strings: MoreStrings,
  ): String? {
    reconcile(liveSession, liveRegistrations)
    val projection = MoreProjection.projectMoreSurface(
      session = liveSession,
      registrations = liveRegistrations,
      counts = liveCounts,
      strings = strings,
      isSplit = true,
    )
    val next = MoreProjection.resolveDefaultSelection(projection.cards, projection.attentionCount)
    // A closed embedded visit must not immediately remount itself as the default card.
    showingSplitMenu = next == MoreKeys.CORE_ARCHIVE || next == MoreKeys.CORE_SEARCH
    explicitSplitSelection = next.takeUnless { showingSplitMenu }
    return explicitSplitSelection
  }

  fun executePhoneCardTap(
    stamp: MoreActionStamp,
    liveSession: MoreSessionSnapshot,
    liveRegistrations: MoreRegistrations,
    liveCounts: MoreLiveCounts,
    strings: MoreStrings,
  ): Boolean {
    reconcile(liveSession, liveRegistrations)
    if (!isStampFresh(stamp, liveSession)) return false

    if (stamp.itemKey == MoreKeys.CORE_SEARCH) {
      val searchReg = liveRegistrations.search ?: return false
      val handler = searchReg.onOpenGlobal ?: return false
      if (!liveSession.isAuthorized(searchReg.requiresFullSession, searchReg.requiredPermission)) return false
      returnContract.reserveMore()
      handler()
      return true
    }

    val projection = MoreProjection.projectMoreSurface(
      session = liveSession,
      registrations = liveRegistrations,
      counts = liveCounts,
      strings = strings,
      isSplit = false,
    )
    val card = projection.cards.firstOrNull { it.key == stamp.itemKey && !it.disabled } ?: return false

    return when (card.kind) {
      MoreItemKind.ATTENTION -> {
        val reg = liveRegistrations.attention ?: return false
        val handler = reg.onOpen ?: return false
        returnContract.reserveMore()
        handler()
        true
      }
      MoreItemKind.ARCHIVE -> {
        val reg = liveRegistrations.archive ?: return false
        val handler = reg.onOpen ?: return false
        returnContract.reserveMore()
        handler()
        true
      }
      MoreItemKind.COMMAND_BOARD -> {
        val reg = liveRegistrations.commandBoard ?: return false
        val handler = reg.onOpen ?: return false
        // Command Board Back returns to Home (`mobile-shell.tsx:623`).
        returnContract.clear()
        handler()
        true
      }
      MoreItemKind.SETTINGS_ROW, MoreItemKind.MODELS_SECTION -> {
        val section = MoreProjection.resolveSettingsSection(
          card.targetId,
          liveSession,
          liveRegistrations,
          isSplit = false,
        ) ?: return false
        val handler = section.onOpen ?: return false
        handler(section.sectionId)
        true
      }
      MoreItemKind.DESTINATION -> {
        val dest = MoreProjection.resolveDestination(
          card.targetId,
          liveSession,
          liveRegistrations,
          isSplit = false,
        ) ?: return false
        val handler = dest.onOpen ?: return false
        if (liveSession.commodoreId != stamp.commodoreId) return false
        handler(dest.entryId, liveSession.theaterId, liveSession.commodoreId)
        true
      }
      MoreItemKind.RAIL_TOOL -> {
        val tool = MoreProjection.resolveRailTool(
          card.targetId,
          liveSession,
          liveRegistrations,
          isSplit = false,
        ) ?: return false
        if (tool.scope != MoreToolScope.FLEET &&
          (liveSession.theaterId.isNullOrBlank() || liveSession.theaterId != stamp.theaterId)
        ) {
          return false
        }
        if (tool.sheetContent == null && tool.onOpen == null) return false
        if (tool.sheetContent != null) {
          lastReportedDetail = tool.hasDetail
          activeToolSheet = MoreActiveToolSheet(
            visitId = ++nextToolVisit,
            entryId = tool.entryId,
            title = tool.title,
            hasDetail = tool.hasDetail,
          )
        }
        tool.onOpen?.invoke(tool.entryId, liveSession.theaterId, liveSession.commodoreId)
        true
      }
      MoreItemKind.SEARCH -> {
        val reg = liveRegistrations.search ?: return false
        val handler = reg.onOpenGlobal ?: return false
        returnContract.reserveMore()
        handler()
        true
      }
    }
  }

  fun executeSettingsRootTap(
    stamp: MoreActionStamp,
    liveSession: MoreSessionSnapshot,
    liveRegistrations: MoreRegistrations,
  ): Boolean {
    reconcile(liveSession, liveRegistrations)
    if (!isStampFresh(stamp, liveSession)) return false
    val settingsRoot = liveRegistrations.settingsRoot ?: return false
    if (!liveSession.isAuthorized(settingsRoot.requiresFullSession, settingsRoot.requiredPermission)) return false
    settingsRoot.onOpenRoot()
    return true
  }

  fun executeCommandBoardOpenObjective(
    stamp: MoreActionStamp,
    commodoreId: String,
    objectiveId: String,
    liveSession: MoreSessionSnapshot,
    liveRegistrations: MoreRegistrations,
  ): Boolean {
    reconcile(liveSession, liveRegistrations)
    if (!isStampFresh(stamp, liveSession)) return false
    val boardReg = liveRegistrations.commandBoard ?: return false
    if (!liveSession.isAuthorized(boardReg.requiresFullSession, boardReg.requiredPermission)) return false
    val handler = boardReg.onOpenObjective ?: return false
    if (commodoreId.isBlank() || objectiveId.isBlank()) return false
    returnContract.reserveMore()
    handler(commodoreId, objectiveId)
    return true
  }

  internal fun dismissTool(
    stamp: MoreActionStamp,
    displayed: MoreActiveToolSheet,
    liveSession: MoreSessionSnapshot,
    liveRegistrations: MoreRegistrations,
    back: Boolean,
  ): Boolean {
    reconcile(liveSession, liveRegistrations)
    if (!isStampFresh(stamp, liveSession) || stamp.itemKey != MoreKeys.rail(displayed.entryId)) return false
    val sheet = visibleToolSheet(liveSession, liveRegistrations) ?: return false
    if (sheet.visitId != displayed.visitId) return false
    val tool = MoreProjection.resolveRailTool(sheet.entryId, liveSession, liveRegistrations, isSplit = false)
      ?: return false
    if (back && sheet.hasDetail && tool.onCloseDetail != null) {
      activeToolSheet = sheet.copy(hasDetail = false)
      tool.onCloseDetail.invoke()
    } else {
      activeToolSheet = null
      tool.onCloseTool?.invoke()
    }
    return true
  }

  fun consumeReturnTarget(): MoreReturnTarget? = returnContract.consume()

  fun clearReturnTargetOnResultNavigation() {
    returnContract.clear()
  }

  fun queueDrawerShortcutTap(
    stamp: MoreActionStamp,
    liveSession: MoreSessionSnapshot,
    liveRegistrations: MoreRegistrations,
  ): Boolean {
    reconcile(liveSession, liveRegistrations)
    if (!isStampFresh(stamp, liveSession)) return false
    pendingDrawerAction = PendingDrawerAction(
      stamp = stamp,
      kind = PendingDrawerKind.SHORTCUT_ROW,
    )
    return true
  }

  fun queueDrawerShortcutTap(
    session: MoreSessionSnapshot,
    registrations: MoreRegistrations,
    rowKey: String,
  ) {
    val stamp = captureStamp(session, registrations, rowKey)
    pendingDrawerAction = PendingDrawerAction(
      stamp = stamp,
      kind = PendingDrawerKind.SHORTCUT_ROW,
    )
  }

  fun queueDrawerSearchTap(
    stamp: MoreActionStamp,
    liveSession: MoreSessionSnapshot,
    liveRegistrations: MoreRegistrations,
  ): Boolean {
    reconcile(liveSession, liveRegistrations)
    if (!isStampFresh(stamp, liveSession)) return false
    pendingDrawerAction = PendingDrawerAction(
      stamp = stamp,
      kind = PendingDrawerKind.FOOTER_SEARCH,
    )
    return true
  }

  fun queueDrawerSearchTap(
    session: MoreSessionSnapshot,
    registrations: MoreRegistrations,
  ) {
    val stamp = captureStamp(session, registrations, MoreKeys.CORE_SEARCH)
    pendingDrawerAction = PendingDrawerAction(
      stamp = stamp,
      kind = PendingDrawerKind.FOOTER_SEARCH,
    )
  }

  fun queueDrawerSettingsTap(
    stamp: MoreActionStamp,
    liveSession: MoreSessionSnapshot,
    liveRegistrations: MoreRegistrations,
  ): Boolean {
    reconcile(liveSession, liveRegistrations)
    if (!isStampFresh(stamp, liveSession)) return false
    pendingDrawerAction = PendingDrawerAction(
      stamp = stamp,
      kind = PendingDrawerKind.FOOTER_SETTINGS,
    )
    return true
  }

  fun queueDrawerSettingsTap(
    session: MoreSessionSnapshot,
    registrations: MoreRegistrations,
  ) {
    val stamp = captureStamp(session, registrations, MoreKeys.SETTINGS_RAIL_ENTRY_ID)
    pendingDrawerAction = PendingDrawerAction(
      stamp = stamp,
      kind = PendingDrawerKind.FOOTER_SETTINGS,
    )
  }

  fun cancelPendingDrawerAction() {
    pendingDrawerAction = null
  }

  fun onDrawerClosed(
    liveSession: MoreSessionSnapshot,
    liveRegistrations: MoreRegistrations,
    liveCounts: MoreLiveCounts,
    strings: MoreStrings,
    beforeNavigate: () -> Unit = {},
  ): Boolean {
    val pending = pendingDrawerAction ?: return false
    pendingDrawerAction = null

    reconcile(liveSession, liveRegistrations)
    if (!isStampFresh(pending.stamp, liveSession)) return false

    // Settings covers the visit. Only displace it after validating a different destination.
    fun leaveCurrentVisit() {
      returnContract.clear()
      beforeNavigate()
    }

    return when (pending.kind) {
      PendingDrawerKind.FOOTER_SEARCH -> {
        val searchReg = liveRegistrations.search ?: return false
        val handler = searchReg.onOpenGlobal ?: return false
        if (!liveSession.isAuthorized(searchReg.requiresFullSession, searchReg.requiredPermission)) return false
        leaveCurrentVisit()
        handler()
        true
      }
      PendingDrawerKind.FOOTER_SETTINGS -> {
        val settingsRoot = liveRegistrations.settingsRoot ?: return false
        if (!liveSession.isAuthorized(settingsRoot.requiresFullSession, settingsRoot.requiredPermission)) return false
        settingsRoot.onOpenRoot()
        true
      }
      PendingDrawerKind.SHORTCUT_ROW -> {
        val drawerProjection = MoreProjection.projectDrawerShortcuts(
          session = liveSession,
          registrations = liveRegistrations,
          counts = liveCounts,
          strings = strings,
        )
        val row = drawerProjection.rows.firstOrNull { it.key == pending.stamp.itemKey } ?: return false
        when (row.kind) {
          MoreItemKind.ARCHIVE -> {
            val handler = liveRegistrations.archive?.onOpen ?: return false
            leaveCurrentVisit()
            handler()
            true
          }
          MoreItemKind.DESTINATION -> {
            val dest = MoreProjection.resolveDestination(
              row.targetId,
              liveSession,
              liveRegistrations,
              isSplit = false,
            ) ?: return false
            val handler = dest.onOpen ?: return false
            if (liveSession.commodoreId != pending.stamp.commodoreId) return false
            leaveCurrentVisit()
            handler(dest.entryId, liveSession.theaterId, liveSession.commodoreId)
            true
          }
          else -> false
        }
      }
    }
  }

  private fun isStampFresh(stamp: MoreActionStamp, liveSession: MoreSessionSnapshot): Boolean {
    if (!liveSession.hasValidSession) return false
    return liveSession.identity == stamp.sessionIdentity && stamp.stateEpoch == stateEpoch
  }

  private fun computeFingerprint(
    session: MoreSessionSnapshot,
    registrations: MoreRegistrations,
  ): EnvironmentFingerprint {
    val keys = buildSet {
      registrations.attention?.let {
        add("att:${it.onOpen != null}:${it.phoneContent != null}:${it.splitContent != null}:${it.requiresFullSession}:${it.requiredPermission}")
      }
      registrations.archive?.let {
        add("arc:${it.onOpen != null}:${it.splitContent != null}:${it.requiresFullSession}:${it.requiredPermission}")
      }
      registrations.commandBoard?.let {
        add("cb:${it.onOpen != null}:${it.splitContent != null}:${it.requiresFullSession}:${it.requiredPermission}")
      }
      registrations.search?.let {
        add("srch:${it.onOpenGlobal != null}:${it.splitGlobalContent != null}:${it.splitArchiveContent != null}:${it.supportsArchiveScope}:${it.requiresFullSession}:${it.requiredPermission}")
      }
      registrations.settingsRoot?.let {
        add("setroot:${it.requiresFullSession}:${it.requiredPermission}")
      }
      for (section in registrations.settingsSections) {
        add("set:${section.sectionId}:${section.isPluginRow}:${section.isModelsSection}:${section.onOpen != null}:${section.splitContent != null}:${section.requiresFullSession}:${section.requiredPermission}")
      }
      for (dest in registrations.destinations) {
        add("dest:${dest.entryId}:${dest.visible}:${dest.shown}:${dest.chip}:${dest.hasTrailingProvider}:${dest.order}:${dest.onOpen != null}:${dest.splitContent != null}:${dest.requiresFullSession}:${dest.requiredPermission}")
      }
      for (tool in registrations.railTools) {
        add("rail:${tool.entryId}:${tool.visible}:${tool.mobileAvailable}:${tool.scope}:${tool.onOpen != null}:${tool.sheetContent != null}:${tool.splitContent != null}:${tool.requiresFullSession}:${tool.requiredPermission}")
      }
    }
    return EnvironmentFingerprint(
      identity = session.identity,
      sessionActive = session.sessionActive,
      accessLevel = session.accessLevel,
      commodoreId = session.commodoreId,
      theaterId = session.theaterId,
      grantedPermissions = session.grantedPermissions,
      registrationKeys = keys,
      archiveBinding = registrations.archiveBinding,
    )
  }
}
