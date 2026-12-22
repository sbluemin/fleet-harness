package com.dotobokuri.fleet.nativeapp.more

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable

/**
 * Access level of the active console session.
 * Protected screens and badges are only exposed in [FULL] active sessions.
 */
enum class MoreAccessLevel {
  FULL,
  READ_ONLY,
  NONE,
}

/**
 * Session identity tuple used to invalidate selections, badges, open tool sheets,
 * and delayed tap/drawer-close callbacks whenever console, account, or session generation changes.
 */
@Immutable
data class MoreSessionIdentity(
  val consoleId: String?,
  val accountId: String?,
  val sessionGeneration: Long,
)

/**
 * Live session and authority snapshot supplied by the host session coordinator and single event hub.
 */
@Immutable
data class MoreSessionSnapshot(
  val consoleId: String?,
  val accountId: String? = null,
  val sessionGeneration: Long = 0L,
  val sessionActive: Boolean = false,
  val accessLevel: MoreAccessLevel = MoreAccessLevel.NONE,
  val commodoreId: String? = null,
  val theaterId: String? = null,
  val grantedPermissions: Set<String> = emptySet(),
) {
  val identity: MoreSessionIdentity
    get() = MoreSessionIdentity(
      consoleId = consoleId,
      accountId = accountId,
      sessionGeneration = sessionGeneration,
    )

  val hasValidSession: Boolean
    get() = sessionActive &&
      !consoleId.isNullOrBlank() &&
      !accountId.isNullOrBlank() &&
      sessionGeneration > 0L &&
      accessLevel != MoreAccessLevel.NONE

  val isFullSession: Boolean
    get() = hasValidSession && accessLevel == MoreAccessLevel.FULL

  fun isAuthorized(
    requiresFullSession: Boolean = true,
    requiredPermission: String? = null,
  ): Boolean {
    if (!hasValidSession) return false
    if (requiresFullSession && accessLevel != MoreAccessLevel.FULL) return false
    if (requiredPermission != null) {
      if (accessLevel != MoreAccessLevel.FULL) return false
      if (requiredPermission !in grantedPermissions) return false
    }
    return true
  }
}

enum class MoreToolScope {
  THEATER,
  FLEET,
}

enum class MoreTone {
  AMBER,
  AWAITING,
  CERULEAN,
  TEAL,
  PLUM,
  INDIGO,
  NEUTRAL,
}

enum class MoreBadgeTone {
  NEUTRAL,
  AWAITING,
  DANGER,
}

@Immutable
data class MoreBadge(
  val text: String,
  val tone: MoreBadgeTone = MoreBadgeTone.NEUTRAL,
)

enum class MoreTrailingTone {
  NEUTRAL,
  DANGER,
}

@Immutable
data class MoreTrailingValue(
  val text: String,
  val tone: MoreTrailingTone = MoreTrailingTone.NEUTRAL,
)

enum class MoreIconKey {
  SPARK,
  ARCHIVE,
  COMMAND_BOARD,
  CHART,
  GATE,
  SEARCH,
  SETTINGS,
  GRID,
  EXTENSION,
  FOLDER,
  TERMINAL,
  INFO,
  MENU,
  BACK,
  CLOSE,
}

/**
 * Return destination reserved when opening Attention, Archive, or Search from More on phones.
 * Opening from Drawer or opening Command Board leaves this `null` so Back returns to Home;
 * navigating to a result clears it.
 */
enum class MoreReturnTarget {
  MORE,
}

/**
 * Single host return contract so More integrates directly with the host's return state
 * without introducing a separate router.
 */
interface MoreReturnContract {
  fun current(): MoreReturnTarget?
  fun reserveMore()
  fun clear()
  fun consume(): MoreReturnTarget?
}

/**
 * Live metrics supplied by each feature owner (no approval store/fetch/lock or row-ID parsing here).
 *
 * [attentionCount] is the size of the home-shared console-wide attention array (no owner restriction).
 * [pluginAttentionCounts] holds valid per-entryId counts already deduplicated by itemId by the owner.
 */
@Immutable
data class MoreLiveCounts(
  val attentionCount: Int = 0,
  val archiveTotal: Int = 0,
  val commandBoardReviewCount: Int = 0,
  val pluginAttentionCounts: Map<String, Int> = emptyMap(),
)

data class MoreAttentionRegistration(
  val requiresFullSession: Boolean = true,
  val requiredPermission: String? = null,
  val onOpen: (() -> Unit)? = null,
  /** Injectable badge slot (e.g. `AttentionCountBadge(count)`). Rendered only when active, authorized, and count > 0. */
  val badgeContent: (@Composable (count: Int) -> Unit)? = null,
  /** Injectable phone full-list body slot. */
  val phoneContent: (@Composable (onBack: () -> Unit, onResultNavigated: () -> Unit) -> Unit)? = null,
  /** Injectable split right-pane body slot (`embedded = true`). */
  val splitContent: (@Composable (onOpenMenu: () -> Unit) -> Unit)? = null,
)

data class MoreArchiveRegistration(
  val requiresFullSession: Boolean = true,
  val requiredPermission: String? = null,
  val onOpen: (() -> Unit)? = null,
  val splitContent: (@Composable (onOpenArchiveSearch: () -> Unit) -> Unit)? = null,
)

data class MoreCommandBoardRegistration(
  val requiresFullSession: Boolean = true,
  val requiredPermission: String? = null,
  val onOpen: (() -> Unit)? = null,
  val onOpenObjective: ((commodoreId: String, objectiveId: String) -> Unit)? = null,
  val splitContent: (@Composable (onOpenObjective: (commodoreId: String, objectiveId: String) -> Unit) -> Unit)? = null,
)

data class MoreSearchRegistration(
  val requiresFullSession: Boolean = true,
  val requiredPermission: String? = null,
  val supportsArchiveScope: Boolean = true,
  val onOpenGlobal: (() -> Unit)? = null,
  val splitGlobalContent: (@Composable (onBack: () -> Unit) -> Unit)? = null,
  val splitArchiveContent: (@Composable (onBack: () -> Unit) -> Unit)? = null,
)

data class MoreSettingsRootRegistration(
  val requiresFullSession: Boolean = true,
  val requiredPermission: String? = null,
  val onOpenRoot: () -> Unit,
)

data class MoreSettingsSectionEntry(
  val sectionId: String,
  val title: String,
  val subtitle: String? = null,
  val icon: MoreIconKey? = null,
  /** Collected only by an authorized, visible card. The owner controls refresh and fallback. */
  val liveSubtitle: (@Composable () -> String?)? = null,
  val isPluginRow: Boolean = false,
  val isModelsSection: Boolean = false,
  val requiresFullSession: Boolean = true,
  val requiredPermission: String? = null,
  val onOpen: ((sectionId: String) -> Unit)? = null,
  val splitContent: (@Composable () -> Unit)? = null,
)

/**
 * Registered plugin destination (`RailEntryDescriptor.mobile.destination`).
 * The first visible & shown chip destination with `hasTrailingProvider == true` is the featured
 * destination and is excluded from both More and Drawer shortcuts even if [trailingValue] is empty.
 */
data class MoreDestinationEntry(
  val entryId: String,
  val title: String,
  val subtitle: String? = null,
  val icon: MoreIconKey = MoreIconKey.EXTENSION,
  val order: Int,
  val visible: Boolean = true,
  val shown: Boolean = true,
  val chip: Boolean = true,
  val hasTrailingProvider: Boolean = false,
  val trailingValue: MoreTrailingValue? = null,
  val requiresFullSession: Boolean = true,
  val requiredPermission: String? = null,
  val onOpen: ((entryId: String, theaterId: String?, commodoreId: String?) -> Unit)? = null,
  val splitContent: (@Composable (embedded: Boolean) -> Unit)? = null,
)

/**
 * Registered general rail tool (`mobilePluginRows`).
 * Unsupported items with real metadata (`mobileAvailable == false`) are shown dimmed and disabled
 * with the "Desktop only" reason and stably sorted to the end.
 */
data class MoreRailToolEntry(
  val entryId: String,
  val title: String,
  val subtitle: String? = null,
  val icon: MoreIconKey = MoreIconKey.EXTENSION,
  val visible: Boolean = true,
  val mobileAvailable: Boolean = true,
  val scope: MoreToolScope = MoreToolScope.THEATER,
  val requiresFullSession: Boolean = true,
  val requiredPermission: String? = null,
  val onOpen: ((entryId: String, theaterId: String?, commodoreId: String?) -> Unit)? = null,
  val hasDetail: Boolean = false,
  val onCloseDetail: (() -> Unit)? = null,
  val onCloseTool: (() -> Unit)? = null,
  val sheetContent: (@Composable () -> Unit)? = null,
  val splitContent: (@Composable () -> Unit)? = null,
)

data class MoreRegistrations(
  val attention: MoreAttentionRegistration? = null,
  val archive: MoreArchiveRegistration? = null,
  val commandBoard: MoreCommandBoardRegistration? = null,
  val search: MoreSearchRegistration? = null,
  val settingsRoot: MoreSettingsRootRegistration? = null,
  val settingsSections: List<MoreSettingsSectionEntry> = emptyList(),
  val destinations: List<MoreDestinationEntry> = emptyList(),
  val railTools: List<MoreRailToolEntry> = emptyList(),
  // A scoped entry can be replaced without a change to the visible registration keys.
  val archiveBinding: Any? = null,
  val hasArchiveVisit: (() -> Boolean)? = null,
)

enum class MoreItemKind {
  ATTENTION,
  ARCHIVE,
  COMMAND_BOARD,
  SETTINGS_ROW,
  MODELS_SECTION,
  DESTINATION,
  SEARCH,
  RAIL_TOOL,
}

@Immutable
data class MoreCardItem(
  val key: String,
  val kind: MoreItemKind,
  val targetId: String,
  val icon: MoreIconKey,
  val tone: MoreTone,
  val title: String,
  val subtitle: String? = null,
  val badge: MoreBadge? = null,
  val badgeCount: Int = 0,
  val desktopOnly: Boolean = false,
  val disabled: Boolean = false,
  val disabledReason: String? = null,
  val requiresTheater: Boolean = false,
)

@Immutable
data class MoreDrawerShortcutRow(
  val key: String,
  val kind: MoreItemKind,
  val targetId: String,
  val icon: MoreIconKey,
  val label: String,
  val badge: MoreBadge? = null,
)

@Immutable
data class MoreDrawerProjection(
  val rows: List<MoreDrawerShortcutRow>,
  val showSearchButton: Boolean,
  val showSettingsButton: Boolean,
)

@Immutable
data class MoreSurfaceProjection(
  val cards: List<MoreCardItem>,
  val showSettingsButton: Boolean,
  val showBottomSearchPill: Boolean,
  val attentionCount: Int,
)

@Immutable
data class MoreActiveToolSheet(
  val visitId: Long,
  val entryId: String,
  val title: String,
  val hasDetail: Boolean,
)

@Immutable
data class MoreActionStamp(
  val sessionIdentity: MoreSessionIdentity,
  val stateEpoch: Long,
  val commodoreId: String?,
  val theaterId: String?,
  val itemKey: String,
)

object MoreKeys {
  const val CORE_ATTENTION = "core:attention"
  const val CORE_ARCHIVE = "core:archive"
  const val CORE_COMMAND_BOARD = "core:command-board"
  const val CORE_SEARCH = "core:search"
  const val CORE_SEARCH_ARCHIVE = "core:search:archive"
  const val SETTINGS_RAIL_ENTRY_ID = "settings"

  fun settings(sectionId: String): String = "settings:$sectionId"
  fun destination(entryId: String): String = "dest:$entryId"
  fun rail(entryId: String): String = "rail:$entryId"
}
