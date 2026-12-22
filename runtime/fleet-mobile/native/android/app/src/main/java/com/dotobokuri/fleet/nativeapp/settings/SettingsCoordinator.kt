package com.dotobokuri.fleet.nativeapp.settings

import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * Row model projected for the Settings list screen after applying localization,
 * registration visibility, and bottom search filtering.
 */
sealed interface ProjectedSettingsRow {
  val id: String
  val title: String
  val icon: SettingsRowIcon

  data class ChoiceRow(
    override val id: String,
    override val title: String,
    override val icon: SettingsRowIcon,
    val popupKind: SettingsChoicePopupKind,
    val valueText: String?,
    val enabled: Boolean,
    val busy: Boolean,
    val errorText: String? = null,
    val canRetry: Boolean = false,
  ) : ProjectedSettingsRow

  data class ToggleRow(
    override val id: String,
    override val title: String,
    override val icon: SettingsRowIcon,
    val hint: String,
    val checked: Boolean,
    val enabled: Boolean,
    val busy: Boolean,
    val errorText: String? = null,
    val canRetry: Boolean = false,
  ) : ProjectedSettingsRow

  data class SectionRow(
    override val id: String,
    override val title: String,
    override val icon: SettingsRowIcon,
    val summaryText: String?,
    val valueInline: Boolean,
    val trailingText: String? = null,
    val trailingFailed: Boolean = false,
    val showDot: Boolean = false,
    val destination: SettingsSectionDestination,
  ) : ProjectedSettingsRow

  data class ActionRow(
    override val id: String,
    override val title: String,
    override val icon: SettingsRowIcon,
    val valueText: String?,
    val valueInline: Boolean,
    val trailingText: String?,
    val trailingFailed: Boolean,
    val showDot: Boolean,
    val registration: SettingsActionRowRegistration,
  ) : ProjectedSettingsRow
}

data class ProjectedSettingsGroup(
  val key: String,
  val rows: List<ProjectedSettingsRow>,
  val note: String? = null,
)

data class ProjectedConsoleCard(
  val summary: SettingsConsoleCardSummary,
  val statusText: String,
  val canOpenManager: Boolean,
)

data class ProjectedSettingsList(
  val strings: SettingsStrings,
  val consoleCard: ProjectedConsoleCard?,
  val groups: List<ProjectedSettingsGroup>,
  val hasAnyResult: Boolean,
  val isFiltering: Boolean,
)

/**
 * Snapshot of all Settings state owned by `SettingsCoordinator`.
 */
data class SettingsUiState(
  val deviceAppearance: DeviceAppearancePreferences = DeviceAppearancePreferences(),
  val cachedConfirmedLanguage: DisplayLanguagePreference? = null,
  val deviceLocaleTag: String = Locale.getDefault().toLanguageTag(),
  val ownerResolution: DisplayOwnerResolution =
    DisplayOwnerResolution.Unavailable(DisplayOwnerUnavailableReason.NO_ACTIVE_CONSOLE),
  val serverDisplaySettings: ServerDisplaySettings? = null,
  val serverLanguageProvided: Boolean = false,
  val isLoading: Boolean = false,
  val loadError: String? = null,
  val savingFields: Set<DisplaySettingsField> = emptySet(),
  val fieldErrors: Map<DisplaySettingsField, String> = emptyMap(),
  val retryableFields: Set<DisplaySettingsField> = emptySet(),
  val canWriteLanguage: Boolean = false,
  val canWriteLightMotion: Boolean = false,
  val canWriteAdmiralExperiment: Boolean = false,
  val usedLegacyMotionFallback: Boolean = false,
  val ownerEpoch: Long = 0L,
  val visitEpoch: Long = 0L,
  val isPhoneOpen: Boolean = false,
  val phoneActiveSectionId: String? = null,
  val phoneOpenedDirectDetail: Boolean = false,
  val phoneSubScreens: List<SettingsSubScreenEntry> = emptyList(),
  val phoneDetailScrollTop: Int = 0,
  val listViewState: SettingsListViewState = SettingsListViewState(),
  val splitActiveSectionId: String? = null,
  val splitSubScreens: List<SettingsSubScreenEntry> = emptyList(),
  val activeChoicePopup: SettingsChoicePopupKind? = null,
  val consoleCard: SettingsConsoleCardSummary? = null,
  val registry: SettingsRegistry = SettingsRegistry(),
) {
  /**
   * Effective UI language derived from server `language` preference (or the last server-confirmed
   * local cache before the server responds) and current device locale.
   * Updates live within the active Settings visit without recreating navigation state.
   */
  val resolvedLanguage: ResolvedLanguage
    get() = resolveDisplayLanguage(
      preference = if (serverDisplaySettings != null && serverLanguageProvided) {
        serverDisplaySettings.language
      } else {
        cachedConfirmedLanguage
      },
      deviceLocaleTag = deviceLocaleTag,
    )

  /**
   * App-level `lightMotion` request to inject into `MorePhoneScreen(reducedMotion = ...)`.
   * Returns `null` while loading or unavailable so More never treats unset as an override of system motion.
   */
  val appLightMotionRequest: Boolean?
    get() = serverDisplaySettings?.lightMotion

  val isSavingAny: Boolean
    get() = savingFields.isNotEmpty()
}

private data class OwnerIdentity(
  val consoleId: String?,
  val accountKey: String?,
  val sessionGeneration: String?,
  val accessGrade: String?,
  val isReadOnly: Boolean,
  val isRegisteredHome: Boolean,
  val unavailableReason: DisplayOwnerUnavailableReason?,
)

private data class ActiveSessionIdentity(
  val consoleId: String?,
  val accountKey: String?,
  val sessionGeneration: String?,
  val accessGrade: String?,
  val isValid: Boolean,
  val isConnected: Boolean,
  val isReadOnly: Boolean,
)

private data class PendingDrawerOpen(
  val capturedSessionGeneration: String?,
  val capturedRegistrationVersion: Long,
  val origin: SettingsReturnOrigin?,
)

/**
 * Pure Kotlin state machine owning:
 * 1. Device-local appearance (`colorMode`, `fontScale`) persisted via `DeviceAppearanceStore`.
 * 2. Server-owned display settings (`language`, `lightMotion`) via injected `DisplaySettingsPort`
 *    with strict owner resolution, monotonic generation invalidation, single-field PUTs,
 *    per-field duplicate blocking, partial-field commit, and per-field rollback/retry.
 * 3. Phone & split Settings navigation, drawer-deferred single-fire opening, search/scroll/focus
 *    preservation, and follow-up section/action registration visibility.
 */
class SettingsCoordinator(
  private val scope: CoroutineScope,
  private val appearanceStore: DeviceAppearanceStore,
  private val displaySettingsPort: DisplaySettingsPort,
  initialDeviceLocaleTag: String = Locale.getDefault().toLanguageTag(),
  initialOwnerContext: DisplaySettingsOwnerContext = DisplaySettingsOwnerContext(),
  initialRegistry: SettingsRegistry = SettingsRegistry(),
  initialConsoleCard: SettingsConsoleCardSummary? = null,
  mobileAppVersion: String? = null,
  private val onAdmiralExperimentConfirmed: ((Boolean) -> Unit)? = null,
) {
  private var ownerContext: DisplaySettingsOwnerContext = initialOwnerContext
  private var currentOwnerIdentity: OwnerIdentity = computeOwnerIdentity(initialOwnerContext.resolveOwner())
  private var currentActiveIdentity: ActiveSessionIdentity = computeActiveIdentity(initialOwnerContext.activeSession)

  val extrasController: SettingsConsoleExtrasController? =
    (displaySettingsPort as? SettingsConsoleExtrasPort)?.let { SettingsConsoleExtrasController(scope, it) }

  private var loadJob: Job? = null
  private var admiralRefreshJob: Job? = null
  private var loadSeq: Long = 0L
  private val saveJobs: MutableMap<DisplaySettingsField, Job> = mutableMapOf()
  private var retryLanguageTarget: DisplayLanguagePreference? = null
  private var retryLightMotionTarget: Boolean? = null
  private var retryAdmiralExperimentTarget: Boolean? = null

  private var returnOrigin: SettingsReturnOrigin? = null
  private var pendingDrawerOpen: PendingDrawerOpen? = null
  private val phoneDetailSavedScrolls: MutableList<Int> = mutableListOf()

  private val builtInConsoleSections: List<SettingsSectionDestination> =
    extrasController?.let {
      buildBuiltInConsoleSections(
        extrasController = it,
        coordinator = this,
        mobileAppVersion = mobileAppVersion,
      )
    } ?: emptyList()

  private val _state = MutableStateFlow(
    SettingsUiState(
      deviceAppearance = appearanceStore.load(),
      cachedConfirmedLanguage = appearanceStore.loadConfirmedLanguage(),
      deviceLocaleTag = initialDeviceLocaleTag,
      ownerResolution = initialOwnerContext.resolveOwner(),
      consoleCard = initialConsoleCard,
      registry = mergeBuiltInSections(initialRegistry),
    ),
  )
  val state: StateFlow<SettingsUiState> = _state.asStateFlow()

  private fun mergeBuiltInSections(registry: SettingsRegistry): SettingsRegistry {
    if (builtInConsoleSections.isEmpty() || !registry.rootEnabled) return registry
    val existingIds = registry.sections.mapTo(mutableSetOf()) { it.id }
    val extras = builtInConsoleSections.filter { it.id !in existingIds }
    return if (extras.isEmpty()) registry else registry.copy(sections = registry.sections + extras)
  }

  // ── Device-local appearance (never touches server or session generation) ──

  fun setColorMode(mode: DeviceColorMode, expectedVisitEpoch: Long? = null): Boolean {
    if (expectedVisitEpoch != null && expectedVisitEpoch != _state.value.visitEpoch) return false
    val current = _state.value.deviceAppearance
    if (current.colorMode == mode) {
      dismissChoicePopup()
      return true
    }
    val next = current.copy(colorMode = mode)
    appearanceStore.save(next)
    _state.value = _state.value.copy(
      deviceAppearance = next,
      activeChoicePopup = null,
    )
    return true
  }

  fun setFontScale(scale: DeviceFontScale, expectedVisitEpoch: Long? = null): Boolean {
    if (expectedVisitEpoch != null && expectedVisitEpoch != _state.value.visitEpoch) return false
    val current = _state.value.deviceAppearance
    if (current.fontScale == scale) {
      dismissChoicePopup()
      return true
    }
    val next = current.copy(fontScale = scale)
    appearanceStore.save(next)
    _state.value = _state.value.copy(
      deviceAppearance = next,
      activeChoicePopup = null,
    )
    return true
  }

  fun updateDeviceLocaleTag(deviceLocaleTag: String) {
    if (_state.value.deviceLocaleTag == deviceLocaleTag) return
    _state.value = _state.value.copy(deviceLocaleTag = deviceLocaleTag)
  }

  fun updateConsoleCard(consoleCard: SettingsConsoleCardSummary?) {
    if (_state.value.consoleCard == consoleCard) return
    _state.value = _state.value.copy(consoleCard = consoleCard)
  }

  // ── Owner / Session / Registry synchronization & invalidation ──

  fun syncOwnerContext(
    newContext: DisplaySettingsOwnerContext,
    autoLoad: Boolean = false,
  ) {
    ownerContext = newContext
    val newResolution = newContext.resolveOwner()
    val newOwnerIdentity = computeOwnerIdentity(newResolution)
    val newActiveIdentity = computeActiveIdentity(newContext.activeSession)

    val ownerChanged = newOwnerIdentity != currentOwnerIdentity
    val activeChanged = newActiveIdentity != currentActiveIdentity

    currentOwnerIdentity = newOwnerIdentity
    currentActiveIdentity = newActiveIdentity

    if (ownerChanged) {
      cancelServerWork()
    }
    if (activeChanged) {
      pendingDrawerOpen = null
      invalidateReturnOriginIfStale(newContext.activeSession)
    }

    val current = _state.value
    val nextEpoch = if (ownerChanged) current.ownerEpoch + 1L else current.ownerEpoch
    val nextVisitEpoch = if (activeChanged) current.visitEpoch + 1L else current.visitEpoch

    extrasController?.syncSession(newContext.activeSession)

    val activeSession = newContext.activeSession
    val phoneSectionStillValid = !activeChanged && (current.phoneActiveSectionId?.let { id ->
      current.registry.findPhoneSection(id, activeSession) != null
    } ?: true)
    val splitSectionStillValid = !activeChanged && (current.splitActiveSectionId?.let { id ->
      current.registry.findSplitSection(id, activeSession) != null
    } ?: true)

    if (!phoneSectionStillValid || activeChanged) {
      phoneDetailSavedScrolls.clear()
    }

    val nextPopup = when {
      activeChanged -> null
      ownerChanged && current.activeChoicePopup == SettingsChoicePopupKind.LANGUAGE -> null
      else -> current.activeChoicePopup
    }

    _state.value = current.copy(
      ownerResolution = newResolution,
      ownerEpoch = nextEpoch,
      visitEpoch = nextVisitEpoch,
      serverDisplaySettings = if (ownerChanged) null else current.serverDisplaySettings,
      serverLanguageProvided = if (ownerChanged) false else current.serverLanguageProvided,
      isLoading = if (ownerChanged) false else current.isLoading,
      loadError = if (ownerChanged) null else current.loadError,
      savingFields = if (ownerChanged) emptySet() else current.savingFields,
      fieldErrors = if (ownerChanged) emptyMap() else current.fieldErrors,
      retryableFields = if (ownerChanged) emptySet() else current.retryableFields,
      canWriteLanguage = if (ownerChanged) false else current.canWriteLanguage,
      canWriteLightMotion = if (ownerChanged) false else current.canWriteLightMotion,
      canWriteAdmiralExperiment = if (ownerChanged) false else current.canWriteAdmiralExperiment,
      usedLegacyMotionFallback = if (ownerChanged) false else current.usedLegacyMotionFallback,
      phoneActiveSectionId = if (phoneSectionStillValid) current.phoneActiveSectionId else null,
      phoneOpenedDirectDetail = if (phoneSectionStillValid) current.phoneOpenedDirectDetail else false,
      phoneSubScreens = if (phoneSectionStillValid) current.phoneSubScreens else emptyList(),
      phoneDetailScrollTop = if (phoneSectionStillValid) current.phoneDetailScrollTop else 0,
      listViewState = if (activeChanged) SettingsListViewState() else current.listViewState,
      splitActiveSectionId = if (splitSectionStillValid) current.splitActiveSectionId else null,
      splitSubScreens = if (splitSectionStillValid) current.splitSubScreens else emptyList(),
      activeChoicePopup = nextPopup,
    )

    if (autoLoad && ownerChanged && newResolution is DisplayOwnerResolution.Resolved) {
      loadDisplaySettings()
    }
  }

  fun syncRegistry(newRegistry: SettingsRegistry) {
    val effectiveRegistry = mergeBuiltInSections(newRegistry)
    val current = _state.value
    val versionChanged = effectiveRegistry.registrationVersion != current.registry.registrationVersion
    if (versionChanged) {
      pendingDrawerOpen = null
    }

    val activeSession = ownerContext.activeSession
    val phoneSectionValid = current.phoneActiveSectionId?.let { id ->
      effectiveRegistry.findPhoneSection(id, activeSession) != null
    } ?: true
    val splitSectionValid = current.splitActiveSectionId?.let { id ->
      effectiveRegistry.findSplitSection(id, activeSession) != null
    } ?: true

    if (!phoneSectionValid) {
      phoneDetailSavedScrolls.clear()
    }

    val shouldClosePhone = current.isPhoneOpen && !effectiveRegistry.rootEnabled
    if (shouldClosePhone) {
      returnOrigin = null
      phoneDetailSavedScrolls.clear()
    }

    _state.value = current.copy(
      registry = effectiveRegistry,
      visitEpoch = if (versionChanged) current.visitEpoch + 1L else current.visitEpoch,
      isPhoneOpen = if (shouldClosePhone) false else current.isPhoneOpen,
      phoneActiveSectionId = if (!shouldClosePhone && phoneSectionValid) current.phoneActiveSectionId else null,
      phoneOpenedDirectDetail = if (!shouldClosePhone && phoneSectionValid) current.phoneOpenedDirectDetail else false,
      phoneSubScreens = if (!shouldClosePhone && phoneSectionValid) current.phoneSubScreens else emptyList(),
      phoneDetailScrollTop = if (!shouldClosePhone && phoneSectionValid) current.phoneDetailScrollTop else 0,
      splitActiveSectionId = if (splitSectionValid) current.splitActiveSectionId else null,
      splitSubScreens = if (splitSectionValid) current.splitSubScreens else emptyList(),
      activeChoicePopup = if (versionChanged) null else current.activeChoicePopup,
    )
  }

  // ── Server display settings GET / single-field PUT ──

  fun loadDisplaySettings(): Job? {
    if (_state.value.savingFields.isNotEmpty()) return null
    val resolved = ownerContext.resolveOwner() as? DisplayOwnerResolution.Resolved ?: return null
    val session = resolved.session
    if (!session.isReadableNow()) return null

    val capturedEpoch = _state.value.ownerEpoch
    val capturedIsRegisteredHome = resolved.isRegisteredHome
    val capturedLoadSeq = ++loadSeq

    loadJob?.cancel()
    _state.value = _state.value.copy(
      isLoading = true,
      loadError = null,
    )

    val job = scope.launch {
      try {
        val response = displaySettingsPort.getGlobalSettings(session)
        val parsed = DisplaySettingsJsonCodec.decodeGetResponse(response.status, response.body)
        if (
          capturedLoadSeq != loadSeq ||
          _state.value.savingFields.isNotEmpty() ||
          !isStillCurrentOwner(capturedEpoch, session, capturedIsRegisteredHome, requireWritable = false)
        ) {
          return@launch
        }
        val current = _state.value
        val confirmedLanguage = if (parsed.languageWritable) {
          appearanceStore.saveConfirmedLanguage(parsed.state.language)
          parsed.state.language
        } else {
          current.cachedConfirmedLanguage
        }
        _state.value = current.copy(
          serverDisplaySettings = parsed.state,
          cachedConfirmedLanguage = confirmedLanguage,
          serverLanguageProvided = parsed.languageWritable,
          isLoading = false,
          loadError = null,
          canWriteLanguage = parsed.languageWritable && !session.isReadOnly,
          canWriteLightMotion = parsed.lightMotionWritable && !session.isReadOnly,
          canWriteAdmiralExperiment = parsed.admiralExperimentWritable && !session.isReadOnly,
          usedLegacyMotionFallback = parsed.usedLegacyMotionFallback,
        )
        parsed.state.admiralExperiment?.let { onAdmiralExperimentConfirmed?.invoke(it) }
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Throwable) {
        if (
          capturedLoadSeq != loadSeq ||
          _state.value.savingFields.isNotEmpty() ||
          !isStillCurrentOwner(capturedEpoch, session, capturedIsRegisteredHome, requireWritable = false)
        ) {
          return@launch
        }
        _state.value = _state.value.copy(
          serverDisplaySettings = null,
          serverLanguageProvided = false,
          isLoading = false,
          loadError = error.message ?: "load_failed",
          canWriteLanguage = false,
          canWriteLightMotion = false,
          canWriteAdmiralExperiment = false,
          usedLegacyMotionFallback = false,
        )
      }
    }
    loadJob = job
    return job
  }

  fun setLanguage(
    next: DisplayLanguagePreference,
    expectedVisitEpoch: Long? = null,
  ): Boolean {
    val current = _state.value
    if (expectedVisitEpoch != null && expectedVisitEpoch != current.visitEpoch) return false
    val resolved = ownerContext.resolveOwner() as? DisplayOwnerResolution.Resolved ?: return false
    val session = resolved.session
    if (!session.isWritableNow()) return false
    if (current.isLoading || current.loadError != null || !current.canWriteLanguage) return false
    val display = current.serverDisplaySettings ?: return false
    if (DisplaySettingsField.LANGUAGE in current.savingFields) return false
    if (display.language == next && DisplaySettingsField.LANGUAGE !in current.fieldErrors) {
      dismissChoicePopup()
      return false
    }

    val capturedEpoch = current.ownerEpoch
    val capturedIsRegisteredHome = resolved.isRegisteredHome
    val previousValue = display.language

    retryLanguageTarget = null
    _state.value = current.copy(
      serverDisplaySettings = display.copy(language = next),
      savingFields = current.savingFields + DisplaySettingsField.LANGUAGE,
      fieldErrors = current.fieldErrors - DisplaySettingsField.LANGUAGE,
      retryableFields = current.retryableFields - DisplaySettingsField.LANGUAGE,
      activeChoicePopup = null,
    )

    val body = DisplaySettingsJsonCodec.encodeLanguagePatch(next)
    val job = scope.launch {
      try {
        val response = displaySettingsPort.putGlobalSettings(session, body)
        val ack = DisplaySettingsJsonCodec.decodePutResponse(
          status = response.status,
          body = response.body,
          expectedField = DisplaySettingsField.LANGUAGE,
        ) as PutFieldAck.Language
        if (!isStillCurrentOwner(capturedEpoch, session, capturedIsRegisteredHome, requireWritable = true)) {
          return@launch
        }
        val latest = _state.value
        val latestDisplay = latest.serverDisplaySettings ?: return@launch
        appearanceStore.saveConfirmedLanguage(ack.value)
        // Commit ONLY the saved field (`language`); never overwrite `lightMotion` or `admiralExperiment`.
        _state.value = latest.copy(
          serverDisplaySettings = latestDisplay.copy(language = ack.value),
          cachedConfirmedLanguage = ack.value,
          serverLanguageProvided = true,
          savingFields = latest.savingFields - DisplaySettingsField.LANGUAGE,
          fieldErrors = latest.fieldErrors - DisplaySettingsField.LANGUAGE,
          retryableFields = latest.retryableFields - DisplaySettingsField.LANGUAGE,
        )
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Throwable) {
        if (!isStillCurrentOwner(capturedEpoch, session, capturedIsRegisteredHome, requireWritable = false)) {
          return@launch
        }
        val latest = _state.value
        val latestDisplay = latest.serverDisplaySettings ?: return@launch
        retryLanguageTarget = next
        // Roll back ONLY `language`; preserve `lightMotion`.
        _state.value = latest.copy(
          serverDisplaySettings = latestDisplay.copy(language = previousValue),
          savingFields = latest.savingFields - DisplaySettingsField.LANGUAGE,
          fieldErrors = latest.fieldErrors + (DisplaySettingsField.LANGUAGE to (error.message ?: "save_failed")),
          retryableFields = latest.retryableFields + DisplaySettingsField.LANGUAGE,
        )
      } finally {
        saveJobs.remove(DisplaySettingsField.LANGUAGE)
      }
    }
    saveJobs[DisplaySettingsField.LANGUAGE] = job
    return true
  }

  fun setLightMotion(
    next: Boolean,
    expectedVisitEpoch: Long? = null,
  ): Boolean {
    val current = _state.value
    if (expectedVisitEpoch != null && expectedVisitEpoch != current.visitEpoch) return false
    val resolved = ownerContext.resolveOwner() as? DisplayOwnerResolution.Resolved ?: return false
    val session = resolved.session
    if (!session.isWritableNow()) return false
    if (current.isLoading || current.loadError != null || !current.canWriteLightMotion) return false
    val display = current.serverDisplaySettings ?: return false
    if (DisplaySettingsField.LIGHT_MOTION in current.savingFields) return false
    if (display.lightMotion == next && DisplaySettingsField.LIGHT_MOTION !in current.fieldErrors) {
      return false
    }

    val capturedEpoch = current.ownerEpoch
    val capturedIsRegisteredHome = resolved.isRegisteredHome
    val previousValue = display.lightMotion

    retryLightMotionTarget = null
    _state.value = current.copy(
      serverDisplaySettings = display.copy(lightMotion = next),
      savingFields = current.savingFields + DisplaySettingsField.LIGHT_MOTION,
      fieldErrors = current.fieldErrors - DisplaySettingsField.LIGHT_MOTION,
      retryableFields = current.retryableFields - DisplaySettingsField.LIGHT_MOTION,
    )

    val body = DisplaySettingsJsonCodec.encodeLightMotionPatch(next)
    val job = scope.launch {
      try {
        val response = displaySettingsPort.putGlobalSettings(session, body)
        val ack = DisplaySettingsJsonCodec.decodePutResponse(
          status = response.status,
          body = response.body,
          expectedField = DisplaySettingsField.LIGHT_MOTION,
        ) as PutFieldAck.LightMotion
        if (!isStillCurrentOwner(capturedEpoch, session, capturedIsRegisteredHome, requireWritable = true)) {
          return@launch
        }
        val latest = _state.value
        val latestDisplay = latest.serverDisplaySettings ?: return@launch
        // Commit ONLY the saved field (`lightMotion`); never overwrite `language`.
        _state.value = latest.copy(
          serverDisplaySettings = latestDisplay.copy(lightMotion = ack.value),
          savingFields = latest.savingFields - DisplaySettingsField.LIGHT_MOTION,
          fieldErrors = latest.fieldErrors - DisplaySettingsField.LIGHT_MOTION,
          retryableFields = latest.retryableFields - DisplaySettingsField.LIGHT_MOTION,
        )
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Throwable) {
        if (!isStillCurrentOwner(capturedEpoch, session, capturedIsRegisteredHome, requireWritable = false)) {
          return@launch
        }
        val latest = _state.value
        val latestDisplay = latest.serverDisplaySettings ?: return@launch
        retryLightMotionTarget = next
        // Roll back ONLY `lightMotion`; preserve `language`.
        _state.value = latest.copy(
          serverDisplaySettings = latestDisplay.copy(lightMotion = previousValue),
          savingFields = latest.savingFields - DisplaySettingsField.LIGHT_MOTION,
          fieldErrors = latest.fieldErrors + (DisplaySettingsField.LIGHT_MOTION to (error.message ?: "save_failed")),
          retryableFields = latest.retryableFields + DisplaySettingsField.LIGHT_MOTION,
        )
      } finally {
        saveJobs.remove(DisplaySettingsField.LIGHT_MOTION)
      }
    }
    saveJobs[DisplaySettingsField.LIGHT_MOTION] = job
    return true
  }

  fun setAdmiralExperiment(
    next: Boolean,
    expectedVisitEpoch: Long? = null,
  ): Boolean {
    val current = _state.value
    if (expectedVisitEpoch != null && expectedVisitEpoch != current.visitEpoch) return false
    val resolved = ownerContext.resolveOwner() as? DisplayOwnerResolution.Resolved ?: return false
    val session = resolved.session
    if (!session.isWritableNow()) return false
    if (current.isLoading || current.loadError != null || !current.canWriteAdmiralExperiment) return false
    val display = current.serverDisplaySettings ?: return false
    if (DisplaySettingsField.ADMIRAL_EXPERIMENT in current.savingFields) return false
    if (display.admiralExperiment == next && DisplaySettingsField.ADMIRAL_EXPERIMENT !in current.fieldErrors) {
      return false
    }

    val capturedEpoch = current.ownerEpoch
    val capturedIsRegisteredHome = resolved.isRegisteredHome
    val previousValue = display.admiralExperiment

    retryAdmiralExperimentTarget = null
    _state.value = current.copy(
      serverDisplaySettings = display.copy(admiralExperiment = next),
      savingFields = current.savingFields + DisplaySettingsField.ADMIRAL_EXPERIMENT,
      fieldErrors = current.fieldErrors - DisplaySettingsField.ADMIRAL_EXPERIMENT,
      retryableFields = current.retryableFields - DisplaySettingsField.ADMIRAL_EXPERIMENT,
    )

    val body = DisplaySettingsJsonCodec.encodeAdmiralExperimentPatch(next)
    val job = scope.launch {
      try {
        val response = displaySettingsPort.putGlobalSettings(session, body)
        val ack = DisplaySettingsJsonCodec.decodePutResponse(
          status = response.status,
          body = response.body,
          expectedField = DisplaySettingsField.ADMIRAL_EXPERIMENT,
        ) as PutFieldAck.AdmiralExperiment
        if (!isStillCurrentOwner(capturedEpoch, session, capturedIsRegisteredHome, requireWritable = true)) {
          return@launch
        }
        val latest = _state.value
        val latestDisplay = latest.serverDisplaySettings ?: return@launch
        // Commit ONLY the saved field (`admiralExperiment`); never overwrite `language` or `lightMotion`.
        _state.value = latest.copy(
          serverDisplaySettings = latestDisplay.copy(admiralExperiment = ack.value),
          savingFields = latest.savingFields - DisplaySettingsField.ADMIRAL_EXPERIMENT,
          fieldErrors = latest.fieldErrors - DisplaySettingsField.ADMIRAL_EXPERIMENT,
          retryableFields = latest.retryableFields - DisplaySettingsField.ADMIRAL_EXPERIMENT,
        )
        onAdmiralExperimentConfirmed?.invoke(ack.value)
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (error: Throwable) {
        if (!isStillCurrentOwner(capturedEpoch, session, capturedIsRegisteredHome, requireWritable = false)) {
          return@launch
        }
        val latest = _state.value
        val latestDisplay = latest.serverDisplaySettings ?: return@launch
        retryAdmiralExperimentTarget = next
        // Roll back ONLY `admiralExperiment`; preserve `language` and `lightMotion`.
        _state.value = latest.copy(
          serverDisplaySettings = latestDisplay.copy(admiralExperiment = previousValue),
          savingFields = latest.savingFields - DisplaySettingsField.ADMIRAL_EXPERIMENT,
          fieldErrors = latest.fieldErrors + (DisplaySettingsField.ADMIRAL_EXPERIMENT to (error.message ?: "save_failed")),
          retryableFields = latest.retryableFields + DisplaySettingsField.ADMIRAL_EXPERIMENT,
        )
      } finally {
        saveJobs.remove(DisplaySettingsField.ADMIRAL_EXPERIMENT)
      }
    }
    saveJobs[DisplaySettingsField.ADMIRAL_EXPERIMENT] = job
    return true
  }

  /** Applies a real-time `settings:experiments` update without clobbering an in-flight save. */
  fun applyRemoteAdmiralExperiment(enabled: Boolean) {
    val current = _state.value
    if (DisplaySettingsField.ADMIRAL_EXPERIMENT in current.savingFields) return
    val display = current.serverDisplaySettings ?: return
    val writable = (ownerContext.resolveOwner() as? DisplayOwnerResolution.Resolved)?.session?.isWritableNow() == true
    if (display.admiralExperiment == enabled && current.canWriteAdmiralExperiment == writable) return
    _state.value = current.copy(
      serverDisplaySettings = display.copy(admiralExperiment = enabled),
      canWriteAdmiralExperiment = writable,
    )
  }

  /**
   * Quietly resyncs only `admiralExperiment` after a socket reconnect (`watchAdmiral` `frame == null`).
   * Never touches other settings, never sets `loadError`, and never clobbers an in-flight save.
   */
  fun refreshAdmiralExperimentQuietly(): Job? {
    val current = _state.value
    if (DisplaySettingsField.ADMIRAL_EXPERIMENT in current.savingFields) return null
    val resolved = ownerContext.resolveOwner() as? DisplayOwnerResolution.Resolved ?: return null
    val session = resolved.session
    if (!session.isReadableNow()) return null

    val capturedEpoch = current.ownerEpoch
    val capturedIsRegisteredHome = resolved.isRegisteredHome
    admiralRefreshJob?.cancel()
    val job = scope.launch {
      try {
        val response = displaySettingsPort.getGlobalSettings(session)
        val parsed = DisplaySettingsJsonCodec.decodeGetResponse(response.status, response.body)
        if (!isStillCurrentOwner(capturedEpoch, session, capturedIsRegisteredHome, requireWritable = false)) {
          return@launch
        }
        val latest = _state.value
        if (DisplaySettingsField.ADMIRAL_EXPERIMENT in latest.savingFields) return@launch
        val latestDisplay = latest.serverDisplaySettings ?: return@launch
        val nextAdmiral = parsed.state.admiralExperiment ?: return@launch
        val nextWritable = parsed.admiralExperimentWritable && !session.isReadOnly
        if (latestDisplay.admiralExperiment == nextAdmiral && latest.canWriteAdmiralExperiment == nextWritable) {
          return@launch
        }
        _state.value = latest.copy(
          serverDisplaySettings = latestDisplay.copy(admiralExperiment = nextAdmiral),
          canWriteAdmiralExperiment = nextWritable,
        )
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Throwable) {
        // Preserve current settings without surfacing a load error banner on reconnect sync.
      }
    }
    admiralRefreshJob = job
    return job
  }

  fun retryField(
    field: DisplaySettingsField,
    expectedVisitEpoch: Long? = null,
  ): Boolean = when (field) {
    DisplaySettingsField.LANGUAGE -> retryLanguageTarget?.let { setLanguage(it, expectedVisitEpoch) } ?: false
    DisplaySettingsField.LIGHT_MOTION -> retryLightMotionTarget?.let { setLightMotion(it, expectedVisitEpoch) } ?: false
    DisplaySettingsField.ADMIRAL_EXPERIMENT -> retryAdmiralExperimentTarget?.let { setAdmiralExperiment(it, expectedVisitEpoch) } ?: false
  }

  // ── Choice popup control ──

  fun openChoicePopup(
    kind: SettingsChoicePopupKind,
    expectedVisitEpoch: Long? = null,
  ): Boolean {
    val current = _state.value
    if (expectedVisitEpoch != null && expectedVisitEpoch != current.visitEpoch) return false
    if (kind == SettingsChoicePopupKind.LANGUAGE) {
      val resolved = ownerContext.resolveOwner() as? DisplayOwnerResolution.Resolved ?: return false
      if (
        !resolved.session.isWritableNow() ||
        current.isLoading ||
        current.loadError != null ||
        !current.canWriteLanguage ||
        current.serverDisplaySettings == null
      ) {
        return false
      }
    }
    _state.value = current.copy(activeChoicePopup = kind)
    return true
  }

  fun dismissChoicePopup() {
    if (_state.value.activeChoicePopup == null) return
    _state.value = _state.value.copy(activeChoicePopup = null)
  }

  // ── Live-verified callback dispatchers (never invoke stale captured closures) ──

  fun currentPhoneSection(): SettingsSectionDestination? {
    val current = _state.value
    val id = current.phoneActiveSectionId ?: return null
    return current.registry.findPhoneSection(id, ownerContext.activeSession)
  }

  fun currentSplitSection(): SettingsSectionDestination? {
    val current = _state.value
    val id = current.splitActiveSectionId ?: return null
    return current.registry.findSplitSection(id, ownerContext.activeSession)
  }

  fun openConsoleManager(
    expectedRegistrationVersion: Long? = null,
    expectedVisitEpoch: Long? = null,
  ): Boolean {
    val current = _state.value
    if (expectedRegistrationVersion != null && expectedRegistrationVersion != current.registry.registrationVersion) {
      return false
    }
    if (expectedVisitEpoch != null && expectedVisitEpoch != current.visitEpoch) return false
    val callback = current.registry.onOpenConsoleManager ?: return false
    callback()
    return true
  }

  fun triggerActionRow(
    actionId: String,
    expectedRegistrationVersion: Long? = null,
    expectedVisitEpoch: Long? = null,
  ): Boolean {
    val current = _state.value
    if (expectedRegistrationVersion != null && expectedRegistrationVersion != current.registry.registrationVersion) {
      return false
    }
    if (expectedVisitEpoch != null && expectedVisitEpoch != current.visitEpoch) return false
    val latest = current.registry
      .visibleActionRows(ownerContext.activeSession)
      .firstOrNull { it.id == actionId }
      ?: return false
    latest.onTrigger()
    return true
  }

  // ── Phone navigation, drawer deferred open, scroll/search/focus preservation ──

  /**
   * Queues a single Settings root open from the drawer footer gear.
   * The drawer itself is never recorded as a return origin; pass the screen open before the drawer.
   */
  fun scheduleOpenFromDrawer(originBeforeDrawer: SettingsReturnOrigin?) {
    pendingDrawerOpen = PendingDrawerOpen(
      capturedSessionGeneration = ownerContext.activeSession?.sessionGeneration,
      capturedRegistrationVersion = _state.value.registry.registrationVersion,
      origin = originBeforeDrawer,
    )
  }

  /**
   * Fires the queued drawer-triggered Settings open at most once AFTER drawer dismissal completes,
   * and only if session generation, registration version, and root registration remain current.
   */
  fun onDrawerDismissed(): Boolean {
    val pending = pendingDrawerOpen ?: return false
    pendingDrawerOpen = null
    val current = _state.value
    if (!current.registry.rootEnabled) return false
    if (pending.capturedRegistrationVersion != current.registry.registrationVersion) return false
    val active = ownerContext.activeSession
    if (pending.capturedSessionGeneration != active?.sessionGeneration) return false
    if (active != null && !active.isValid()) return false
    return openSettingsRoot(pending.origin)
  }

  fun openSettingsRoot(origin: SettingsReturnOrigin? = null): Boolean {
    val current = _state.value
    if (!current.registry.rootEnabled) return false
    if (!current.isPhoneOpen) {
      returnOrigin = origin
    }
    phoneDetailSavedScrolls.clear()
    _state.value = current.copy(
      isPhoneOpen = true,
      phoneActiveSectionId = null,
      phoneOpenedDirectDetail = false,
      phoneSubScreens = emptyList(),
      phoneDetailScrollTop = 0,
      activeChoicePopup = null,
    )
    return true
  }

  fun openSettingsSection(
    sectionId: String,
    origin: SettingsReturnOrigin? = null,
    openedFromList: Boolean = false,
    expectedRegistrationVersion: Long? = null,
    expectedVisitEpoch: Long? = null,
  ): Boolean {
    val current = _state.value
    if (!current.registry.rootEnabled) return false
    if (expectedRegistrationVersion != null && expectedRegistrationVersion != current.registry.registrationVersion) {
      return false
    }
    if (expectedVisitEpoch != null && expectedVisitEpoch != current.visitEpoch) return false
    val found = current.registry.findPhoneSection(sectionId, ownerContext.activeSession) ?: return false
    if (!current.isPhoneOpen) {
      returnOrigin = origin
    }
    phoneDetailSavedScrolls.clear()
    val updatedListView = if (openedFromList) {
      current.listViewState.copy(focusedRowId = found.id)
    } else {
      current.listViewState
    }
    _state.value = current.copy(
      isPhoneOpen = true,
      phoneActiveSectionId = found.id,
      phoneOpenedDirectDetail = !openedFromList,
      phoneSubScreens = emptyList(),
      phoneDetailScrollTop = 0,
      listViewState = updatedListView,
      activeChoicePopup = null,
    )
    return true
  }

  fun pushPhoneSubScreen(
    entry: SettingsSubScreenEntry,
    currentDetailScrollTop: Int = 0,
    expectedSectionId: String? = null,
    expectedRegistrationVersion: Long? = null,
    expectedVisitEpoch: Long? = null,
  ): Boolean {
    val current = _state.value
    if (!current.isPhoneOpen || current.phoneActiveSectionId == null) return false
    if (expectedSectionId != null && current.phoneActiveSectionId != expectedSectionId) return false
    if (expectedRegistrationVersion != null && expectedRegistrationVersion != current.registry.registrationVersion) return false
    if (expectedVisitEpoch != null && expectedVisitEpoch != current.visitEpoch) return false
    if (current.registry.findPhoneSection(current.phoneActiveSectionId, ownerContext.activeSession) == null) return false
    phoneDetailSavedScrolls.add(currentDetailScrollTop)
    _state.value = current.copy(
      phoneSubScreens = current.phoneSubScreens + entry,
      phoneDetailScrollTop = 0,
      activeChoicePopup = null,
    )
    return true
  }

  fun popPhoneSubScreen(
    expectedSectionId: String? = null,
    expectedRegistrationVersion: Long? = null,
    expectedVisitEpoch: Long? = null,
  ): Boolean {
    val current = _state.value
    if (current.phoneSubScreens.isEmpty()) return false
    if (expectedSectionId != null && current.phoneActiveSectionId != expectedSectionId) return false
    if (expectedRegistrationVersion != null && expectedRegistrationVersion != current.registry.registrationVersion) return false
    if (expectedVisitEpoch != null && expectedVisitEpoch != current.visitEpoch) return false
    val restoredScroll = if (phoneDetailSavedScrolls.isNotEmpty()) {
      phoneDetailSavedScrolls.removeAt(phoneDetailSavedScrolls.lastIndex)
    } else {
      0
    }
    _state.value = current.copy(
      phoneSubScreens = current.phoneSubScreens.dropLast(1),
      phoneDetailScrollTop = restoredScroll,
      activeChoicePopup = null,
    )
    return true
  }

  /**
   * Phone back chain:
   * choice popup -> sub-screen -> section detail -> settings list (only for list entry) -> first valid return origin (once).
   */
  fun navigateBackPhone(expectedVisitEpoch: Long? = null): SettingsBackOutcome {
    val current = _state.value
    if (expectedVisitEpoch != null && expectedVisitEpoch != current.visitEpoch) {
      return SettingsBackOutcome.Ignored
    }
    if (current.activeChoicePopup != null) {
      dismissChoicePopup()
      return SettingsBackOutcome.ConsumedByPopup
    }
    if (current.phoneSubScreens.isNotEmpty()) {
      popPhoneSubScreen()
      return SettingsBackOutcome.PoppedSubScreen
    }
    if (current.phoneActiveSectionId != null && !current.phoneOpenedDirectDetail) {
      phoneDetailSavedScrolls.clear()
      _state.value = current.copy(
        phoneActiveSectionId = null,
        phoneOpenedDirectDetail = false,
        phoneSubScreens = emptyList(),
        phoneDetailScrollTop = 0,
      )
      return SettingsBackOutcome.ReturnedToList
    }
    return leavePhoneSettings()
  }

  internal fun leavePhoneSettings(): SettingsBackOutcome {
    val current = _state.value
    if (!current.isPhoneOpen) return SettingsBackOutcome.Ignored
    val consumed = consumeValidReturnOrigin()
    phoneDetailSavedScrolls.clear()
    _state.value = current.copy(
      isPhoneOpen = false,
      phoneActiveSectionId = null,
      phoneOpenedDirectDetail = false,
      phoneSubScreens = emptyList(),
      phoneDetailScrollTop = 0,
      listViewState = SettingsListViewState(),
      activeChoicePopup = null,
    )
    return SettingsBackOutcome.LeftSettings(consumed)
  }

  fun updateSearchQuery(query: String) {
    val current = _state.value
    if (current.listViewState.searchQuery == query) return
    _state.value = current.copy(
      listViewState = current.listViewState.copy(searchQuery = query),
    )
  }

  fun clearSearchQuery() {
    updateSearchQuery("")
  }

  fun updateListScrollPosition(firstVisibleItemIndex: Int, firstVisibleItemScrollOffset: Int) {
    val current = _state.value
    if (
      current.listViewState.firstVisibleItemIndex == firstVisibleItemIndex &&
      current.listViewState.firstVisibleItemScrollOffset == firstVisibleItemScrollOffset
    ) {
      return
    }
    _state.value = current.copy(
      listViewState = current.listViewState.copy(
        firstVisibleItemIndex = firstVisibleItemIndex,
        firstVisibleItemScrollOffset = firstVisibleItemScrollOffset,
      ),
    )
  }

  fun updateFocusedRowId(rowId: String?) {
    val current = _state.value
    if (current.listViewState.focusedRowId == rowId) return
    _state.value = current.copy(
      listViewState = current.listViewState.copy(focusedRowId = rowId),
    )
  }

  // ── Split-pane right-side navigation (never invokes phone open or alters left selection) ──

  fun openSplitSection(sectionId: String): Boolean {
    val current = _state.value
    val found = current.registry.findSplitSection(sectionId, ownerContext.activeSession) ?: return false
    _state.value = current.copy(
      splitActiveSectionId = found.id,
      splitSubScreens = emptyList(),
      activeChoicePopup = null,
    )
    return true
  }

  fun pushSplitSubScreen(
    entry: SettingsSubScreenEntry,
    expectedSectionId: String? = null,
    expectedRegistrationVersion: Long? = null,
    expectedVisitEpoch: Long? = null,
  ): Boolean {
    val current = _state.value
    if (current.splitActiveSectionId == null) return false
    if (expectedSectionId != null && current.splitActiveSectionId != expectedSectionId) return false
    if (expectedRegistrationVersion != null && expectedRegistrationVersion != current.registry.registrationVersion) return false
    if (expectedVisitEpoch != null && expectedVisitEpoch != current.visitEpoch) return false
    if (current.registry.findSplitSection(current.splitActiveSectionId, ownerContext.activeSession) == null) return false
    _state.value = current.copy(
      splitSubScreens = current.splitSubScreens + entry,
      activeChoicePopup = null,
    )
    return true
  }

  fun popSplitSubScreen(
    expectedSectionId: String? = null,
    expectedRegistrationVersion: Long? = null,
    expectedVisitEpoch: Long? = null,
  ): Boolean {
    val current = _state.value
    if (current.splitSubScreens.isEmpty()) return false
    if (expectedSectionId != null && current.splitActiveSectionId != expectedSectionId) return false
    if (expectedRegistrationVersion != null && expectedRegistrationVersion != current.registry.registrationVersion) return false
    if (expectedVisitEpoch != null && expectedVisitEpoch != current.visitEpoch) return false
    _state.value = current.copy(
      splitSubScreens = current.splitSubScreens.dropLast(1),
      activeChoicePopup = null,
    )
    return true
  }

  fun navigateBackSplit(expectedVisitEpoch: Long? = null): SettingsBackOutcome {
    val current = _state.value
    if (expectedVisitEpoch != null && expectedVisitEpoch != current.visitEpoch) {
      return SettingsBackOutcome.Ignored
    }
    if (current.activeChoicePopup != null) {
      dismissChoicePopup()
      return SettingsBackOutcome.ConsumedByPopup
    }
    if (current.splitSubScreens.isNotEmpty()) {
      popSplitSubScreen()
      return SettingsBackOutcome.PoppedSubScreen
    }
    if (current.splitActiveSectionId != null) {
      _state.value = current.copy(
        splitActiveSectionId = null,
        splitSubScreens = emptyList(),
      )
      return SettingsBackOutcome.ReturnedToSplitMenu
    }
    return SettingsBackOutcome.Ignored
  }

  // ── Search & List Projection ──

  fun projectList(uiState: SettingsUiState = _state.value): ProjectedSettingsList {
    val lang = uiState.resolvedLanguage
    val strings = SettingsStrings.forLanguage(lang)
    val tokens = tokenizeSearchQuery(uiState.listViewState.searchQuery)
    val filtering = tokens.isNotEmpty()
    val activeSession = ownerContext.activeSession

    val consoleCardProjected = uiState.consoleCard?.let { card ->
      val statusText = card.statusOverride
        ?: if (card.isConnected) strings.connected else strings.reconnecting
      val matches = matchesSearchTokens(
        tokens = tokens,
        parts = listOf(
          card.name,
          card.detail,
          statusText,
          "console",
          "콘솔",
          "server",
          "서버",
          "switch",
          "전환",
        ),
      )
      if (matches) {
        ProjectedConsoleCard(
          summary = card,
          statusText = statusText,
          canOpenManager = uiState.registry.onOpenConsoleManager != null,
        )
      } else {
        null
      }
    }

    val ownerResolved = uiState.ownerResolution as? DisplayOwnerResolution.Resolved
    val canWriteServer = ownerResolved?.session?.isWritableNow() == true && !uiState.isLoading
    val display = uiState.serverDisplaySettings

    val groups = mutableListOf<ProjectedSettingsGroup>()

    // 1. Optional promoted top group (e.g. registered Models / Global Plugins rows without duplicating below)
    val visibleSections = uiState.registry.visiblePhoneSections(activeSession)
    val visibleActions = uiState.registry.visibleActionRows(activeSession)

    val promotedRows = mutableListOf<ProjectedSettingsRow>()
    visibleSections
      .filter { it.isPromotedTopCard }
      .sortedBy { it.order }
      .forEach { section ->
        val title = section.title(lang)
        val summary = section.summary?.invoke(lang)
        val trailing = section.trailingText?.invoke(lang)
        if (matchesSearchTokens(tokens, listOf(title, summary, trailing) + section.keywords)) {
          promotedRows.add(
            ProjectedSettingsRow.SectionRow(
              id = section.id,
              title = title,
              icon = section.icon,
              summaryText = summary,
              valueInline = section.valueInline,
              trailingText = trailing,
              trailingFailed = section.trailingFailed(),
              showDot = section.showDot(),
              destination = section,
            ),
          )
        }
      }
    visibleActions
      .filter { it.isPromotedTopCard }
      .sortedBy { it.order }
      .forEach { action ->
        val title = action.title(lang)
        val value = action.value?.invoke(lang)
        val trailing = action.trailingText?.invoke(lang)
        if (matchesSearchTokens(tokens, listOf(title, value, trailing) + action.keywords)) {
          promotedRows.add(
            ProjectedSettingsRow.ActionRow(
              id = action.id,
              title = title,
              icon = action.icon,
              valueText = value,
              valueInline = action.valueInline,
              trailingText = trailing,
              trailingFailed = action.trailingFailed,
              showDot = action.showDot,
              registration = action,
            ),
          )
        }
      }
    if (promotedRows.isNotEmpty()) {
      groups.add(ProjectedSettingsGroup(key = "promoted", rows = promotedRows))
    }

    // 2. Device-local appearance group
    val colorModeLabel = strings.colorModeLabel(uiState.deviceAppearance.colorMode)
    val fontScaleLabel = strings.fontScaleLabel(uiState.deviceAppearance.fontScale)
    val deviceNote = strings.deviceAppearanceNote
    val deviceRows = mutableListOf<ProjectedSettingsRow>()
    if (
      matchesSearchTokens(
        tokens,
        listOf(
          strings.colorModeTitle,
          colorModeLabel,
          deviceNote,
          "theme", "dark", "light", "system", "color", "mode",
          "테마", "다크", "라이트", "시스템", "색상", "모드",
        ),
      )
    ) {
      deviceRows.add(
        ProjectedSettingsRow.ChoiceRow(
          id = ROW_ID_COLOR_MODE,
          title = strings.colorModeTitle,
          icon = SettingsRowIcon.MOON,
          popupKind = SettingsChoicePopupKind.COLOR_MODE,
          valueText = colorModeLabel,
          enabled = true,
          busy = false,
        ),
      )
    }
    if (
      matchesSearchTokens(
        tokens,
        listOf(
          strings.fontScaleTitle,
          fontScaleLabel,
          deviceNote,
          "font", "text", "size", "scale",
          "글꼴", "글자", "크기", "배율",
        ),
      )
    ) {
      deviceRows.add(
        ProjectedSettingsRow.ChoiceRow(
          id = ROW_ID_FONT_SCALE,
          title = strings.fontScaleTitle,
          icon = SettingsRowIcon.TEXT,
          popupKind = SettingsChoicePopupKind.FONT_SCALE,
          valueText = fontScaleLabel,
          enabled = true,
          busy = false,
        ),
      )
    }
    if (deviceRows.isNotEmpty()) {
      groups.add(
        ProjectedSettingsGroup(
          key = "device-display",
          rows = deviceRows,
          note = deviceNote,
        ),
      )
    }

    // 3. Server display group (Language + registered DISPLAY sections + Light Motion toggle)
    val displayRows = mutableListOf<ProjectedSettingsRow>()
    val languageValueText = display?.let { strings.languagePreferenceLabel(it.language, lang) }
    val languageEnabled = canWriteServer && uiState.canWriteLanguage && display != null
    val languageError = uiState.fieldErrors[DisplaySettingsField.LANGUAGE]?.let { strings.saveLanguageFailed }
    if (
      matchesSearchTokens(
        tokens,
        listOf(
          strings.languageTitle,
          languageValueText,
          "language", "locale", "korean", "english", "auto",
          "언어", "한국어", "영어", "자동",
        ),
      )
    ) {
      displayRows.add(
        ProjectedSettingsRow.ChoiceRow(
          id = ROW_ID_LANGUAGE,
          title = strings.languageTitle,
          icon = SettingsRowIcon.GLOBE,
          popupKind = SettingsChoicePopupKind.LANGUAGE,
          valueText = languageValueText,
          enabled = languageEnabled,
          busy = DisplaySettingsField.LANGUAGE in uiState.savingFields,
          errorText = languageError,
          canRetry = DisplaySettingsField.LANGUAGE in uiState.retryableFields,
        ),
      )
    }

    appendGroupRegistrations(
      target = displayRows,
      placement = SettingsGroupPlacement.DISPLAY,
      sections = visibleSections,
      actions = visibleActions,
      lang = lang,
      tokens = tokens,
    )

    val motionEnabled = canWriteServer && uiState.canWriteLightMotion && display != null
    val motionError = uiState.fieldErrors[DisplaySettingsField.LIGHT_MOTION]?.let { strings.saveLightMotionFailed }
    val motionHint = if (uiState.usedLegacyMotionFallback && !uiState.canWriteLightMotion) {
      "${strings.lightMotionHelp} ${strings.legacyMotionReadOnlyHint}"
    } else {
      strings.lightMotionHelp
    }
    if (
      matchesSearchTokens(
        tokens,
        listOf(
          strings.lightMotionTitle,
          motionHint,
          "motion", "light", "reduce", "animation", "gpu", "avatar",
          "모션", "가벼운", "동작", "줄이기", "애니메이션", "아바타",
        ),
      )
    ) {
      displayRows.add(
        ProjectedSettingsRow.ToggleRow(
          id = ROW_ID_LIGHT_MOTION,
          title = strings.lightMotionTitle,
          icon = SettingsRowIcon.SPARK,
          hint = motionHint,
          checked = display?.lightMotion == true,
          enabled = motionEnabled,
          busy = DisplaySettingsField.LIGHT_MOTION in uiState.savingFields,
          errorText = motionError,
          canRetry = DisplaySettingsField.LIGHT_MOTION in uiState.retryableFields,
        ),
      )
    }

    val isReadOnlyDisplay = (uiState.ownerResolution as? DisplayOwnerResolution.Unavailable)?.reason ==
      DisplayOwnerUnavailableReason.INSUFFICIENT_ACCESS ||
      ownerResolved?.session?.isReadOnly == true
    if (displayRows.isNotEmpty()) {
      groups.add(
        ProjectedSettingsGroup(
          key = "display",
          rows = displayRows,
          note = if (isReadOnlyDisplay) strings.readOnlyHint else null,
        ),
      )
    }

    // 4. Follow-up groups (AGENT, USE, ABOUT) — ONLY rendered when real registered entries match
    for ((key, placement) in listOf(
      "agent" to SettingsGroupPlacement.AGENT,
      "use" to SettingsGroupPlacement.USE,
      "about" to SettingsGroupPlacement.ABOUT,
    )) {
      val rows = mutableListOf<ProjectedSettingsRow>()
      appendGroupRegistrations(
        target = rows,
        placement = placement,
        sections = visibleSections,
        actions = visibleActions,
        lang = lang,
        tokens = tokens,
      )
      if (rows.isNotEmpty()) {
        groups.add(ProjectedSettingsGroup(key = key, rows = rows))
      }
    }

    val hasAnyResult = consoleCardProjected != null || groups.isNotEmpty()
    return ProjectedSettingsList(
      strings = strings,
      consoleCard = consoleCardProjected,
      groups = groups,
      hasAnyResult = hasAnyResult,
      isFiltering = filtering,
    )
  }

  // ── Internal helpers ──

  private fun appendGroupRegistrations(
    target: MutableList<ProjectedSettingsRow>,
    placement: SettingsGroupPlacement,
    sections: List<SettingsSectionDestination>,
    actions: List<SettingsActionRowRegistration>,
    lang: ResolvedLanguage,
    tokens: List<String>,
  ) {
    val combined = mutableListOf<Pair<Int, ProjectedSettingsRow>>()
    sections
      .filter { !it.isPromotedTopCard && it.group == placement }
      .forEach { section ->
        val title = section.title(lang)
        val summary = section.summary?.invoke(lang)
        val trailing = section.trailingText?.invoke(lang)
        if (matchesSearchTokens(tokens, listOf(title, summary, trailing) + section.keywords)) {
          combined.add(
            section.order to ProjectedSettingsRow.SectionRow(
              id = section.id,
              title = title,
              icon = section.icon,
              summaryText = summary,
              valueInline = section.valueInline,
              trailingText = trailing,
              trailingFailed = section.trailingFailed(),
              showDot = section.showDot(),
              destination = section,
            ),
          )
        }
      }
    actions
      .filter { !it.isPromotedTopCard && it.group == placement }
      .forEach { action ->
        val title = action.title(lang)
        val value = action.value?.invoke(lang)
        val trailing = action.trailingText?.invoke(lang)
        if (matchesSearchTokens(tokens, listOf(title, value, trailing) + action.keywords)) {
          combined.add(
            action.order to ProjectedSettingsRow.ActionRow(
              id = action.id,
              title = title,
              icon = action.icon,
              valueText = value,
              valueInline = action.valueInline,
              trailingText = trailing,
              trailingFailed = action.trailingFailed,
              showDot = action.showDot,
              registration = action,
            ),
          )
        }
      }
    combined.sortBy { it.first }
    target.addAll(combined.map { it.second })
  }

  private fun cancelServerWork() {
    loadSeq += 1L
    loadJob?.cancel()
    loadJob = null
    admiralRefreshJob?.cancel()
    admiralRefreshJob = null
    saveJobs.values.forEach { it.cancel() }
    saveJobs.clear()
    retryLanguageTarget = null
    retryLightMotionTarget = null
    retryAdmiralExperimentTarget = null
  }

  private fun isStillCurrentOwner(
    capturedEpoch: Long,
    capturedSession: SettingsSessionBinding,
    capturedIsRegisteredHome: Boolean,
    requireWritable: Boolean,
  ): Boolean {
    if (_state.value.ownerEpoch != capturedEpoch) return false
    if (!capturedSession.isValid()) return false
    val currentResolution = ownerContext.resolveOwner() as? DisplayOwnerResolution.Resolved ?: return false
    if (currentResolution.isRegisteredHome != capturedIsRegisteredHome) return false
    val currentSession = currentResolution.session
    if (
      currentSession.consoleId != capturedSession.consoleId ||
      currentSession.accountKey != capturedSession.accountKey ||
      currentSession.sessionGeneration != capturedSession.sessionGeneration ||
      currentSession.accessGrade != capturedSession.accessGrade
    ) {
      return false
    }
    return if (requireWritable) currentSession.isWritableNow() else currentSession.isReadableNow()
  }

  private fun invalidateReturnOriginIfStale(activeSession: SettingsSessionBinding?) {
    val origin = returnOrigin ?: return
    val consoleMismatch = origin.consoleId != null && origin.consoleId != activeSession?.consoleId
    val accountMismatch = origin.accountKey != null && origin.accountKey != activeSession?.accountKey
    val generationMismatch = origin.sessionGeneration != null && origin.sessionGeneration != activeSession?.sessionGeneration
    if (consoleMismatch || accountMismatch || generationMismatch || !origin.isStillValid()) {
      returnOrigin = null
    }
  }

  private fun consumeValidReturnOrigin(): SettingsReturnOrigin? {
    val origin = returnOrigin ?: return null
    returnOrigin = null
    val active = ownerContext.activeSession
    if (origin.consoleId != null && origin.consoleId != active?.consoleId) return null
    if (origin.accountKey != null && origin.accountKey != active?.accountKey) return null
    if (origin.sessionGeneration != null && origin.sessionGeneration != active?.sessionGeneration) return null
    if (!origin.isStillValid()) return null
    return origin
  }

  private fun computeOwnerIdentity(resolution: DisplayOwnerResolution): OwnerIdentity = when (resolution) {
    is DisplayOwnerResolution.Resolved -> OwnerIdentity(
      consoleId = resolution.session.consoleId,
      accountKey = resolution.session.accountKey,
      sessionGeneration = resolution.session.sessionGeneration,
      accessGrade = resolution.session.accessGrade,
      isReadOnly = resolution.session.isReadOnly,
      isRegisteredHome = resolution.isRegisteredHome,
      unavailableReason = null,
    )
    is DisplayOwnerResolution.Unavailable -> OwnerIdentity(
      consoleId = null,
      accountKey = null,
      sessionGeneration = null,
      accessGrade = null,
      isReadOnly = true,
      isRegisteredHome = false,
      unavailableReason = resolution.reason,
    )
  }

  private fun computeActiveIdentity(session: SettingsSessionBinding?): ActiveSessionIdentity =
    ActiveSessionIdentity(
      consoleId = session?.consoleId,
      accountKey = session?.accountKey,
      sessionGeneration = session?.sessionGeneration,
      accessGrade = session?.accessGrade,
      isValid = session?.isValid() ?: false,
      isConnected = session?.isConnected ?: false,
      isReadOnly = session?.isReadOnly ?: false,
    )

  companion object {
    const val ROW_ID_COLOR_MODE = "color-mode"
    const val ROW_ID_FONT_SCALE = "font-scale"
    const val ROW_ID_LANGUAGE = "language"
    const val ROW_ID_LIGHT_MOTION = "reduce-motion"

    fun tokenizeSearchQuery(query: String): List<String> =
      query.trim()
        .lowercase(Locale.ROOT)
        .split(Regex("\\s+"))
        .filter { it.isNotEmpty() }

    fun matchesSearchTokens(tokens: List<String>, parts: List<String?>): Boolean {
      if (tokens.isEmpty()) return true
      val haystack = parts
        .asSequence()
        .filterNotNull()
        .filter { it.isNotEmpty() }
        .joinToString(separator = " ")
        .lowercase(Locale.ROOT)
      return tokens.all { token -> haystack.contains(token) }
    }
  }
}
