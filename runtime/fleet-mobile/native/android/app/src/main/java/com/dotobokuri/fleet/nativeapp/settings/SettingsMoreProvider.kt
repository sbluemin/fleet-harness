package com.dotobokuri.fleet.nativeapp.settings

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import com.dotobokuri.fleet.nativeapp.more.LocalMoreSplitBack
import com.dotobokuri.fleet.nativeapp.more.MoreDisplayPort
import com.dotobokuri.fleet.nativeapp.more.MoreHomePorts
import com.dotobokuri.fleet.nativeapp.more.MoreIconKey
import com.dotobokuri.fleet.nativeapp.more.MoreSettingsPort
import com.dotobokuri.fleet.nativeapp.more.MoreSettingsSectionEntry
import java.util.Locale

/**
 * Settings supplier for More's [MoreHomePorts] (`display` and `settings` slots).
 *
 * Ownership boundaries:
 * - More owns gear/drawer validation, single-fire execution after drawer dismissal,
 *   left-pane split selection, and split menu return. Settings never re-schedules drawer open.
 * - Settings owns internal phone/split navigation, first valid [SettingsReturnOrigin] capture
 *   (strictly separate from Search/Archive return reservations), and display settings state.
 * - Unregistered or inaccessible sections, or sections without real content for the target layout,
 *   are omitted rather than replaced with dummy screens or console manager fallbacks.
 */
class SettingsMoreProvider(
  val coordinator: SettingsCoordinator,
  private val captureReturnOrigin: () -> SettingsReturnOrigin?,
  private val onReturnToSplitMenu: () -> Unit,
) {
  /**
   * Projects resolved UI language and app-level `lightMotion` request for [MoreDisplayPort].
   * Leaves `lightMotion` as `null` while loading/unavailable so More combines with OS motion itself.
   */
  fun buildDisplayPort(
    uiState: SettingsUiState = coordinator.state.value,
  ): MoreDisplayPort = MoreDisplayPort(
    locale = when (uiState.resolvedLanguage) {
      ResolvedLanguage.KO -> Locale.KOREAN
      ResolvedLanguage.EN -> Locale.ENGLISH
    },
    lightMotion = uiState.appLightMotionRequest,
  )

  /**
   * Projects [MoreSettingsPort] from the current [SettingsRegistry].
   * Returns `null` when root registration is disabled so More hides both toolbar and drawer gears.
   */
  fun buildSettingsPort(
    uiState: SettingsUiState = coordinator.state.value,
    activeSession: SettingsSessionBinding? = null,
  ): MoreSettingsPort? {
    val registry = uiState.registry
    if (!registry.rootEnabled) return null
    if (activeSession != null && !activeSession.isValid()) return null

    val regVersion = registry.registrationVersion
    val visitEpoch = uiState.visitEpoch
    val lang = uiState.resolvedLanguage

    val sections = registry.sections
      .asSequence()
      .filter { section ->
        (section.id == SECTION_USAGE_ID || section.id == SECTION_MODELS_ID) &&
          (section.hasPhoneContent || section.hasSplitContent) &&
          section.isAccessible(activeSession)
      }
      .distinctBy { it.id }
      .sortedBy { if (it.id == SECTION_USAGE_ID) 0 else 1 }
      .map { section ->
        val isUsage = section.id == SECTION_USAGE_ID
        val isModels = section.id == SECTION_MODELS_ID
        val extras = coordinator.extrasController
        val strings = SettingsStrings.forLanguage(lang)
        MoreSettingsSectionEntry(
          sectionId = section.id,
          title = section.title(lang),
          subtitle = section.summary?.invoke(lang) ?: strings.usageSubtitle.takeIf { isUsage },
          liveSubtitle = if (isUsage && extras != null) {
            {
              val live by extras.state.collectAsState()
              if (live.quotaSummary != null && activeSession?.isReadableNow() == true &&
                coordinator.state.value.visitEpoch == visitEpoch) {
                extras.quotaSummaryLine(strings) ?: strings.usageSubtitle
              } else strings.usageSubtitle
            }
          } else null,
          icon = when {
            isUsage -> MoreIconKey.CHART
            isModels -> MoreIconKey.GATE
            else -> MoreIconKey.SETTINGS
          },
          isPluginRow = isUsage,
          isModelsSection = isModels,
          requiresFullSession = true,
          onOpen = if (section.hasPhoneContent) {
            { requestedId ->
              if (requestedId == section.id) {
                openPhoneSectionIfCurrent(
                  sectionId = section.id,
                  expectedRegistrationVersion = regVersion,
                  expectedVisitEpoch = visitEpoch,
                )
              }
            }
          } else {
            null
          },
          splitContent = if (section.hasSplitContent) {
            {
              val returnToMore = LocalMoreSplitBack.current
              SettingsSplitSectionSlot(
                provider = this,
                sectionId = section.id,
                registrationVersion = regVersion,
                visitEpoch = visitEpoch,
                onReturnToSplitMenu = {
                  invokeSplitMenuReturnIfCurrent(regVersion, visitEpoch, returnToMore ?: onReturnToSplitMenu)
                },
              )
            }
          } else {
            null
          },
        )
      }
      .toList()

    return MoreSettingsPort(
      openRoot = {
        openRootIfCurrent(
          expectedRegistrationVersion = regVersion,
          expectedVisitEpoch = visitEpoch,
        )
      },
      sections = sections,
      requiresFullSession = false,
    )
  }

  /**
   * Injects current [MoreDisplayPort] and [MoreSettingsPort] into an existing [MoreHomePorts].
   */
  fun applyTo(
    base: MoreHomePorts,
    activeSession: SettingsSessionBinding? = null,
    uiState: SettingsUiState = coordinator.state.value,
  ): MoreHomePorts = base.copy(
    display = buildDisplayPort(uiState),
    settings = buildSettingsPort(uiState = uiState, activeSession = activeSession),
  )

  /**
   * Upstream session-scoped factory for `CommodoresScreen(..., morePortsForSession = ...)`.
   * Returns `null` when session key, session generation (`sessionId`), session validity,
   * or live connection state do not match the current login. Monitoring sessions still receive
   * display preferences and the root Settings entry (for device appearance and Help) without
   * exposing full-access-only sections.
   */
  fun buildPortsForSession(
    expectedSessionKey: String,
    expectedSessionId: Long,
    requestedSessionKey: String,
    requestedSessionId: Long,
    activeSession: SettingsSessionBinding,
    uiState: SettingsUiState = coordinator.state.value,
  ): MoreHomePorts? {
    val allowedGrade = activeSession.hasFullAccess || activeSession.accessGrade == "monitoring"
    if (
      requestedSessionKey != expectedSessionKey ||
      activeSession.sessionGeneration != requestedSessionKey ||
      requestedSessionId != expectedSessionId ||
      requestedSessionId <= 0L ||
      !activeSession.isConnected ||
      !activeSession.isValid() ||
      !allowedGrade
    ) {
      return null
    }
    return applyTo(
      base = MoreHomePorts(sessionGeneration = requestedSessionId),
      activeSession = activeSession,
      uiState = uiState,
    )
  }

  /**
   * Opens the split section at most once per selection change so simple recompositions
   * (e.g. language or lightMotion updates) do not clear active split sub-screens.
   */
  fun syncSplitSelection(
    sectionId: String,
    expectedRegistrationVersion: Long? = null,
    expectedVisitEpoch: Long? = null,
  ): Boolean {
    val current = coordinator.state.value
    if (expectedRegistrationVersion != null && expectedRegistrationVersion != current.registry.registrationVersion) {
      return false
    }
    if (expectedVisitEpoch != null && expectedVisitEpoch != current.visitEpoch) {
      return false
    }
    if (current.splitActiveSectionId == sectionId) {
      return true
    }
    return coordinator.openSplitSection(sectionId)
  }

  private fun openRootIfCurrent(
    expectedRegistrationVersion: Long,
    expectedVisitEpoch: Long,
  ): Boolean {
    val current = coordinator.state.value
    if (!current.registry.rootEnabled) return false
    if (expectedRegistrationVersion != current.registry.registrationVersion) return false
    if (expectedVisitEpoch != current.visitEpoch) return false
    val origin = if (current.isPhoneOpen) null else captureReturnOrigin()
    return coordinator.openSettingsRoot(origin = origin)
  }

  private fun openPhoneSectionIfCurrent(
    sectionId: String,
    expectedRegistrationVersion: Long,
    expectedVisitEpoch: Long,
  ): Boolean {
    val current = coordinator.state.value
    if (!current.registry.rootEnabled) return false
    if (expectedRegistrationVersion != current.registry.registrationVersion) return false
    if (expectedVisitEpoch != current.visitEpoch) return false
    val origin = if (current.isPhoneOpen) null else captureReturnOrigin()
    return coordinator.openSettingsSection(
      sectionId = sectionId,
      origin = origin,
      openedFromList = false,
      expectedRegistrationVersion = expectedRegistrationVersion,
      expectedVisitEpoch = expectedVisitEpoch,
    )
  }

  private fun invokeSplitMenuReturnIfCurrent(
    expectedRegistrationVersion: Long,
    expectedVisitEpoch: Long,
    returnToMenu: () -> Unit,
  ) {
    val current = coordinator.state.value
    if (expectedRegistrationVersion != current.registry.registrationVersion) return
    if (expectedVisitEpoch != current.visitEpoch) return
    returnToMenu()
  }

  companion object {
    const val SECTION_USAGE_ID = "quota:usage"
    const val SECTION_MODELS_ID = "commodore:models"
  }
}

@Composable
private fun SettingsSplitSectionSlot(
  provider: SettingsMoreProvider,
  sectionId: String,
  registrationVersion: Long,
  visitEpoch: Long,
  onReturnToSplitMenu: () -> Unit,
) {
  val coordinator = provider.coordinator
  val uiState by coordinator.state.collectAsState()
  LaunchedEffect(sectionId, registrationVersion, visitEpoch) {
    provider.syncSplitSelection(
      sectionId = sectionId,
      expectedRegistrationVersion = registrationVersion,
      expectedVisitEpoch = visitEpoch,
    )
  }
  val isVerifiedCurrent = uiState.registry.registrationVersion == registrationVersion &&
    uiState.visitEpoch == visitEpoch &&
    uiState.splitActiveSectionId == sectionId &&
    coordinator.currentSplitSection()?.id == sectionId
  if (!isVerifiedCurrent) return
  SettingsSplitPaneScreen(
    coordinator = coordinator,
    onReturnToMenu = onReturnToSplitMenu,
  )
}

/**
 * Full-screen phone host rendering [SettingsPhoneScreen] only while Settings is open and registered.
 */
@Composable
fun SettingsPhoneHost(
  coordinator: SettingsCoordinator,
  onLeaveSettings: (SettingsReturnOrigin?) -> Unit,
  modifier: Modifier = Modifier,
) {
  val uiState by coordinator.state.collectAsState()
  if (!uiState.isPhoneOpen || !uiState.registry.rootEnabled) return
  SettingsPhoneScreen(
    coordinator = coordinator,
    onLeaveSettings = onLeaveSettings,
    modifier = modifier,
  )
}
