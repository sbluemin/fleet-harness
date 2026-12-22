package com.dotobokuri.fleet.nativeapp.more

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import com.dotobokuri.fleet.nativeapp.archivesearch.SearchReturnTarget
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import java.util.Locale

/**
 * Display preferences supplied by the host display owner.
 * Updating [locale] or [lightMotion] never rotates session generation, visit, or split selection.
 */
@Immutable
data class MoreDisplayPort(
  val locale: Locale? = null,
  val lightMotion: Boolean? = null,
)

/**
 * Narrow Attention entry port for More (mapped by the host from upstream `AttentionPorts`).
 * More consumes ONLY [count] and [openList] (plus optional badge/split slots) and never
 * subscribes, queries, renders lists directly, or handles approval selections/responses.
 */
data class MoreAttentionEntry(
  val count: Int,
  val openList: () -> Unit,
  val badgeContent: (@Composable (count: Int) -> Unit)? = null,
  val splitContent: (@Composable (onOpenMenu: () -> Unit) -> Unit)? = null,
)

/**
 * Search & Archive port supplied by the host (`ArchiveSearchHomeEntry` -> `ArchiveSearchDestinationHost`).
 * Home supplies archiveBadgeCount from its existing receipt listener. Opening is delegated to
 * [openUnifiedSearch], [openArchive], [openArchiveSearch], or the corresponding split slots.
 * More never calls `beginVisit` or `bindVisitCallbacks` directly.
 */
data class MoreArchiveSearchPort(
  val binding: Any = Any(),
  val hasVisit: (() -> Boolean)? = null,
  val openUnifiedSearch: ((returnTarget: SearchReturnTarget) -> Unit)? = null,
  val openArchive: ((returnTarget: SearchReturnTarget) -> Unit)? = null,
  val openArchiveSearch: ((archiveReturnTarget: SearchReturnTarget) -> Unit)? = null,
  val splitArchiveContent: (@Composable (onOpenArchiveSearch: () -> Unit) -> Unit)? = null,
  val splitGlobalSearchContent: (@Composable (onBack: () -> Unit) -> Unit)? = null,
  val splitArchiveSearchContent: (@Composable (onBack: () -> Unit) -> Unit)? = null,
)

/**
 * Settings root and section registrations supplied by the settings owner.
 * Sections carry raw section IDs (e.g. `quota:usage`, `commodore:models`).
 * When absent, the settings gear and drawer settings button are hidden (never replaced with console manager).
 */
data class MoreSettingsPort(
  val openRoot: () -> Unit,
  val sections: List<MoreSettingsSectionEntry> = emptyList(),
  val requiresFullSession: Boolean = false,
)

/**
 * Top-level host injection unit for `FleetHomeScreen(..., morePorts = ...)`.
 * Unregistered optional features remain hidden without dummy screens or fallbacks.
 */
data class MoreHomePorts(
  val sessionGeneration: Long,
  val isForeground: Boolean = true,
  val hasWindowFocus: Boolean = true,
  val theaterId: String? = null,
  val grantedPermissions: Set<String> = emptySet(),
  val display: MoreDisplayPort = MoreDisplayPort(),
  val attention: MoreAttentionEntry? = null,
  val archiveSearch: MoreArchiveSearchPort? = null,
  val commandBoard: MoreCommandBoardRegistration? = null,
  val settings: MoreSettingsPort? = null,
  val destinations: List<MoreDestinationEntry> = emptyList(),
  val railTools: List<MoreRailToolEntry> = emptyList(),
)

/**
 * Pure translation helpers bridging host Home state + [MoreHomePorts] into
 * [MoreSessionSnapshot], [MoreRegistrations], and [MoreLiveCounts].
 */
object MoreHomePortsBridge {

  fun buildSessionSnapshot(
    activeConsoleId: String,
    accountKey: String,
    sessionValid: Boolean,
    accessGrade: String,
    isLiveConnection: Boolean,
    selectedCommodoreId: String?,
    ports: MoreHomePorts?,
  ): MoreSessionSnapshot {
    val accessLevel = when {
      !sessionValid -> MoreAccessLevel.NONE
      accessGrade == ConsoleEntry.ACCESS_FULL -> MoreAccessLevel.FULL
      accessGrade == ConsoleEntry.ACCESS_MONITORING -> MoreAccessLevel.READ_ONLY
      else -> MoreAccessLevel.NONE
    }
    val sessionActive = ports != null &&
      sessionValid &&
      isLiveConnection &&
      ports.isForeground &&
      ports.hasWindowFocus &&
      ports.sessionGeneration > 0L

    return MoreSessionSnapshot(
      consoleId = activeConsoleId,
      accountId = accountKey,
      sessionGeneration = ports?.sessionGeneration ?: 0L,
      sessionActive = sessionActive,
      accessLevel = accessLevel,
      commodoreId = selectedCommodoreId,
      theaterId = ports?.theaterId,
      grantedPermissions = ports?.grantedPermissions.orEmpty(),
    )
  }

  fun buildRegistrations(
    ports: MoreHomePorts?,
    controller: MoreNavigationController,
  ): MoreRegistrations {
    if (ports == null) return MoreRegistrations()

    val attentionReg = ports.attention?.let { entry ->
      MoreAttentionRegistration(
        requiresFullSession = true,
        onOpen = entry.openList,
        badgeContent = entry.badgeContent,
        splitContent = entry.splitContent,
      )
    }

    val archiveSearch = ports.archiveSearch
    val archiveReg = archiveSearch?.takeIf {
      it.openArchive != null || it.splitArchiveContent != null
    }?.let { port ->
      MoreArchiveRegistration(
        requiresFullSession = true,
        onOpen = port.openArchive?.let { open ->
          {
            val target = if (controller.currentReturnTarget == MoreReturnTarget.MORE) {
              SearchReturnTarget.MORE
            } else {
              SearchReturnTarget.HOME
            }
            open(target)
          }
        },
        splitContent = port.splitArchiveContent,
      )
    }

    val searchReg = archiveSearch?.takeIf {
      it.openUnifiedSearch != null ||
        it.splitGlobalSearchContent != null ||
        it.splitArchiveSearchContent != null
    }?.let { port ->
      MoreSearchRegistration(
        requiresFullSession = true,
        supportsArchiveScope = port.splitArchiveSearchContent != null || port.openArchiveSearch != null,
        onOpenGlobal = port.openUnifiedSearch?.let { open ->
          {
            val target = if (controller.currentReturnTarget == MoreReturnTarget.MORE) {
              SearchReturnTarget.MORE
            } else {
              SearchReturnTarget.HOME
            }
            open(target)
          }
        },
        splitGlobalContent = port.splitGlobalSearchContent,
        splitArchiveContent = port.splitArchiveSearchContent,
      )
    }

    val settingsRootReg = ports.settings?.let { settings ->
      MoreSettingsRootRegistration(
        requiresFullSession = settings.requiresFullSession,
        onOpenRoot = settings.openRoot,
      )
    }

    return MoreRegistrations(
      attention = attentionReg,
      archive = archiveReg,
      archiveBinding = archiveSearch?.binding,
      hasArchiveVisit = archiveSearch?.hasVisit,
      commandBoard = ports.commandBoard,
      search = searchReg,
      settingsRoot = settingsRootReg,
      settingsSections = ports.settings?.sections.orEmpty(),
      destinations = ports.destinations,
      railTools = ports.railTools,
    )
  }

  fun buildLiveCounts(
    ports: MoreHomePorts?,
    observedArchiveBadgeCount: Int,
  ): MoreLiveCounts = MoreLiveCounts(
    attentionCount = ports?.attention?.count?.coerceAtLeast(0) ?: 0,
    archiveTotal = if (ports?.archiveSearch != null) observedArchiveBadgeCount.coerceAtLeast(0) else 0,
  )
}
