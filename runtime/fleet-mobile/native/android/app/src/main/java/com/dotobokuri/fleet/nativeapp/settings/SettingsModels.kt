package com.dotobokuri.fleet.nativeapp.settings

import androidx.compose.runtime.Composable
import java.nio.charset.StandardCharsets
import java.util.Locale
import org.json.JSONException
import org.json.JSONObject

enum class DeviceColorMode(val wireValue: String) {
  SYSTEM("system"),
  LIGHT("light"),
  DARK("dark"),
  ;

  fun isDark(systemDark: Boolean): Boolean = when (this) {
    SYSTEM -> systemDark
    LIGHT -> false
    DARK -> true
  }

  companion object {
    fun fromWireValue(raw: String?): DeviceColorMode =
      entries.firstOrNull { it.wireValue == raw } ?: SYSTEM
  }
}

/** Multipliers match `theme.css` (0.9 / 1.0 / 1.15) and multiply the OS accessibility font scale. */
enum class DeviceFontScale(
  val wireValue: String,
  val multiplier: Float,
  val previewSp: Float,
) {
  SMALL("small", 0.9f, 15f),
  DEFAULT("default", 1.0f, 17f),
  LARGE("large", 1.15f, 19.5f),
  ;

  companion object {
    fun fromWireValue(raw: String?): DeviceFontScale =
      entries.firstOrNull { it.wireValue == raw } ?: DEFAULT
  }
}

data class DeviceAppearancePreferences(
  val colorMode: DeviceColorMode = DeviceColorMode.SYSTEM,
  val fontScale: DeviceFontScale = DeviceFontScale.DEFAULT,
)

/**
 * Storage boundary persisting device-local appearance (`colorMode`, `fontScale`)
 * and the last server-confirmed display language preference locally on the device.
 */
interface DeviceAppearanceStore {
  fun load(): DeviceAppearancePreferences
  fun save(preferences: DeviceAppearancePreferences)
  fun loadConfirmedLanguage(): DisplayLanguagePreference? = null
  fun saveConfirmedLanguage(preference: DisplayLanguagePreference) {}
}

enum class ResolvedLanguage(val code: String) {
  KO("ko"),
  EN("en"),
  ;

  val isKorean: Boolean get() = this == KO
  fun toLocale(): java.util.Locale = if (this == KO) java.util.Locale.KOREAN else java.util.Locale.ENGLISH
}

enum class DisplayLanguagePreference(val wireValue: String) {
  AUTO("auto"),
  KO("ko"),
  EN("en"),
  ;

  companion object {
    fun fromWireValue(raw: Any?): DisplayLanguagePreference? {
      if (raw !is String) return null
      return entries.firstOrNull { it.wireValue == raw }
    }
  }
}

/** `auto` (or `null`) resolves to Korean only for `ko` / `ko-*`; all other locales resolve to English. */
fun resolveDisplayLanguage(
  preference: DisplayLanguagePreference?,
  deviceLocaleTag: String,
): ResolvedLanguage = when (preference) {
  DisplayLanguagePreference.KO -> ResolvedLanguage.KO
  DisplayLanguagePreference.EN -> ResolvedLanguage.EN
  DisplayLanguagePreference.AUTO, null -> {
    val normalized = deviceLocaleTag.trim().replace('_', '-').lowercase(Locale.ROOT)
    if (normalized == "ko" || normalized.startsWith("ko-")) {
      ResolvedLanguage.KO
    } else {
      ResolvedLanguage.EN
    }
  }
}

enum class DisplaySettingsField(val wireKey: String) {
  LANGUAGE("language"),
  LIGHT_MOTION("lightMotion"),
  ADMIRAL_EXPERIMENT("admiral"),
}

data class ServerDisplaySettings(
  val language: DisplayLanguagePreference,
  val lightMotion: Boolean?,
  val admiralExperiment: Boolean? = null,
)

data class ParsedDisplaySettings(
  val state: ServerDisplaySettings,
  val languageWritable: Boolean,
  val lightMotionWritable: Boolean,
  val usedLegacyMotionFallback: Boolean,
  val admiralExperimentWritable: Boolean = false,
)

sealed interface PutFieldAck {
  data class Language(val value: DisplayLanguagePreference) : PutFieldAck
  data class LightMotion(val value: Boolean) : PutFieldAck
  data class AdmiralExperiment(val value: Boolean) : PutFieldAck
}

class DisplaySettingsProtocolException(
  val statusCode: Int,
  message: String,
) : Exception(message)

/** Strict JSON codec for `/api/v1/settings/global` GET and single-key PUT contracts. */
object DisplaySettingsJsonCodec {
  fun encodeLanguagePatch(language: DisplayLanguagePreference): ByteArray =
    JSONObject().put(DisplaySettingsField.LANGUAGE.wireKey, language.wireValue)
      .toString()
      .toByteArray(StandardCharsets.UTF_8)

  fun encodeLightMotionPatch(lightMotion: Boolean): ByteArray =
    JSONObject().put(DisplaySettingsField.LIGHT_MOTION.wireKey, lightMotion)
      .toString()
      .toByteArray(StandardCharsets.UTF_8)

  fun encodeAdmiralExperimentPatch(enabled: Boolean): ByteArray =
    JSONObject()
      .put("experiments", JSONObject().put(DisplaySettingsField.ADMIRAL_EXPERIMENT.wireKey, enabled))
      .toString()
      .toByteArray(StandardCharsets.UTF_8)

  fun decodeGetResponse(status: Int, body: ByteArray): ParsedDisplaySettings {
    if (status !in 200..299) {
      throw DisplaySettingsProtocolException(status, "GET /api/v1/settings/global failed with HTTP $status")
    }
    val json = parseJsonObject(status, body)

    val parsedLanguage = DisplayLanguagePreference.fromWireValue(json.opt(DisplaySettingsField.LANGUAGE.wireKey))
    val language = parsedLanguage ?: DisplayLanguagePreference.AUTO
    val languageWritable = parsedLanguage != null

    val hasLightMotion = json.has(DisplaySettingsField.LIGHT_MOTION.wireKey) &&
      !json.isNull(DisplaySettingsField.LIGHT_MOTION.wireKey)
    val rawLightMotion = if (hasLightMotion) json.opt(DisplaySettingsField.LIGHT_MOTION.wireKey) else null

    val lightMotion: Boolean?
    val lightMotionWritable: Boolean
    val usedLegacyMotionFallback: Boolean

    if (rawLightMotion is Boolean) {
      lightMotion = rawLightMotion
      lightMotionWritable = true
      usedLegacyMotionFallback = false
    } else if (!hasLightMotion) {
      // Legacy `reduceMotion`/`calmAvatars` provide read-only compatibility when `lightMotion` is absent.
      val legacyReduce = json.opt("reduceMotion") as? Boolean
      val legacyCalm = json.opt("calmAvatars") as? Boolean
      if (legacyReduce != null || legacyCalm != null) {
        lightMotion = (legacyReduce == true) || (legacyCalm == true)
        lightMotionWritable = false
        usedLegacyMotionFallback = true
      } else {
        lightMotion = null
        lightMotionWritable = false
        usedLegacyMotionFallback = false
      }
    } else {
      // Present with non-boolean type: unreadable and not writable, without blocking valid `language`.
      lightMotion = null
      lightMotionWritable = false
      usedLegacyMotionFallback = false
    }

    val experimentsObj = json.optJSONObject("experiments")
    val hasAdmiral = experimentsObj != null &&
      experimentsObj.has(DisplaySettingsField.ADMIRAL_EXPERIMENT.wireKey) &&
      !experimentsObj.isNull(DisplaySettingsField.ADMIRAL_EXPERIMENT.wireKey)
    val rawAdmiral = if (hasAdmiral) experimentsObj?.opt(DisplaySettingsField.ADMIRAL_EXPERIMENT.wireKey) else null
    val admiralExperiment = rawAdmiral as? Boolean
    val admiralExperimentWritable = rawAdmiral is Boolean

    return ParsedDisplaySettings(
      state = ServerDisplaySettings(
        language = language,
        lightMotion = lightMotion,
        admiralExperiment = admiralExperiment,
      ),
      languageWritable = languageWritable,
      lightMotionWritable = lightMotionWritable,
      usedLegacyMotionFallback = usedLegacyMotionFallback,
      admiralExperimentWritable = admiralExperimentWritable,
    )
  }

  /** Validates ONLY the requested field in `state` so single-field acks like `{state:{lightMotion:true}}` succeed. */
  fun decodePutResponse(
    status: Int,
    body: ByteArray,
    expectedField: DisplaySettingsField,
  ): PutFieldAck {
    if (status !in 200..299) {
      throw DisplaySettingsProtocolException(status, "PUT /api/v1/settings/global failed with HTTP $status")
    }
    val root = parseJsonObject(status, body)
    val stateObj = root.opt("state") as? JSONObject
      ?: throw DisplaySettingsProtocolException(status, "PUT response missing object 'state'")
    return when (expectedField) {
      DisplaySettingsField.LANGUAGE -> {
        val lang = DisplayLanguagePreference.fromWireValue(stateObj.opt(DisplaySettingsField.LANGUAGE.wireKey))
          ?: throw DisplaySettingsProtocolException(status, "PUT response missing valid 'state.language'")
        PutFieldAck.Language(lang)
      }
      DisplaySettingsField.LIGHT_MOTION -> {
        val motion = stateObj.opt(DisplaySettingsField.LIGHT_MOTION.wireKey) as? Boolean
          ?: throw DisplaySettingsProtocolException(status, "PUT response missing boolean 'state.lightMotion'")
        PutFieldAck.LightMotion(motion)
      }
      DisplaySettingsField.ADMIRAL_EXPERIMENT -> {
        val experimentsObj = stateObj.opt("experiments") as? JSONObject
          ?: throw DisplaySettingsProtocolException(status, "PUT response missing object 'state.experiments'")
        val enabled = experimentsObj.opt(DisplaySettingsField.ADMIRAL_EXPERIMENT.wireKey) as? Boolean
          ?: throw DisplaySettingsProtocolException(status, "PUT response missing boolean 'state.experiments.admiral'")
        PutFieldAck.AdmiralExperiment(enabled)
      }
    }
  }

  private fun parseJsonObject(status: Int, body: ByteArray): JSONObject {
    val text = body.toString(StandardCharsets.UTF_8).trim()
    if (!text.startsWith("{")) {
      throw DisplaySettingsProtocolException(status, "Expected JSON object response")
    }
    return try {
      JSONObject(text)
    } catch (e: JSONException) {
      throw DisplaySettingsProtocolException(status, "Malformed JSON response: ${e.message}")
    }
  }
}

sealed interface HomeRegistrationState {
  data object Unresolved : HomeRegistrationState
  data object NoHomeRegistered : HomeRegistrationState
  data class RegisteredHome(val consoleId: String) : HomeRegistrationState
}

data class SettingsSessionBinding(
  val consoleId: String,
  val accountKey: String,
  val sessionGeneration: String,
  val accessGrade: String,
  val isConnected: Boolean = true,
  val isReadOnly: Boolean = false,
  val isValid: () -> Boolean = { true },
) {
  val hasFullAccess: Boolean get() = accessGrade == "full"
  fun isReadableNow(): Boolean = isConnected && hasFullAccess && isValid()
  fun isWritableNow(): Boolean = isReadableNow() && !isReadOnly
}

/**
 * Display owner selection input. Defaults fail-closed to `Unresolved`; callers must explicitly pass
 * `NoHomeRegistered` to permit active-server fallback.
 */
data class DisplaySettingsOwnerContext(
  val homeRegistration: HomeRegistrationState = HomeRegistrationState.Unresolved,
  val activeSession: SettingsSessionBinding? = null,
  val registeredHomeSession: SettingsSessionBinding? = null,
) {
  fun resolveOwner(): DisplayOwnerResolution = when (homeRegistration) {
    HomeRegistrationState.Unresolved ->
      DisplayOwnerResolution.Unavailable(DisplayOwnerUnavailableReason.HOME_REGISTRATION_UNRESOLVED)

    is HomeRegistrationState.RegisteredHome -> {
      val home = registeredHomeSession
      when {
        home == null || home.consoleId != homeRegistration.consoleId ->
          DisplayOwnerResolution.Unavailable(DisplayOwnerUnavailableReason.REGISTERED_HOME_UNAVAILABLE)
        !home.isValid() ->
          DisplayOwnerResolution.Unavailable(DisplayOwnerUnavailableReason.SESSION_INVALID)
        !home.isConnected ->
          DisplayOwnerResolution.Unavailable(DisplayOwnerUnavailableReason.REGISTERED_HOME_OFFLINE)
        !home.hasFullAccess ->
          DisplayOwnerResolution.Unavailable(DisplayOwnerUnavailableReason.INSUFFICIENT_ACCESS)
        else -> DisplayOwnerResolution.Resolved(session = home, isRegisteredHome = true)
      }
    }

    HomeRegistrationState.NoHomeRegistered -> {
      val active = activeSession
      when {
        active == null ->
          DisplayOwnerResolution.Unavailable(DisplayOwnerUnavailableReason.NO_ACTIVE_CONSOLE)
        !active.isValid() ->
          DisplayOwnerResolution.Unavailable(DisplayOwnerUnavailableReason.SESSION_INVALID)
        !active.isConnected ->
          DisplayOwnerResolution.Unavailable(DisplayOwnerUnavailableReason.ACTIVE_CONSOLE_OFFLINE)
        !active.hasFullAccess ->
          DisplayOwnerResolution.Unavailable(DisplayOwnerUnavailableReason.INSUFFICIENT_ACCESS)
        else -> DisplayOwnerResolution.Resolved(session = active, isRegisteredHome = false)
      }
    }
  }
}

enum class DisplayOwnerUnavailableReason {
  HOME_REGISTRATION_UNRESOLVED,
  REGISTERED_HOME_UNAVAILABLE,
  REGISTERED_HOME_OFFLINE,
  NO_ACTIVE_CONSOLE,
  ACTIVE_CONSOLE_OFFLINE,
  SESSION_INVALID,
  INSUFFICIENT_ACCESS,
}

sealed interface DisplayOwnerResolution {
  data class Resolved(val session: SettingsSessionBinding, val isRegisteredHome: Boolean) : DisplayOwnerResolution
  data class Unavailable(val reason: DisplayOwnerUnavailableReason) : DisplayOwnerResolution
}

data class DisplaySettingsHttpResponse(
  val status: Int,
  val body: ByteArray,
)

/** Injected GET/PUT transport port bound to a fixed `SettingsSessionBinding`. */
interface DisplaySettingsPort {
  suspend fun getGlobalSettings(session: SettingsSessionBinding): DisplaySettingsHttpResponse
  suspend fun putGlobalSettings(session: SettingsSessionBinding, body: ByteArray): DisplaySettingsHttpResponse
}

data class SettingsConsoleCardSummary(
  val consoleId: String?,
  val name: String,
  val detail: String? = null,
  val isConnected: Boolean = true,
  val statusOverride: String? = null,
  val monogram: String = name.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "F",
)

enum class SettingsGroupPlacement { DISPLAY, AGENT, USE, ABOUT }

enum class SettingsRowIcon {
  MOON, TEXT, GLOBE, SPARK, GATE, CHAT, CHART, HARNESS, REMOTE, FLASK, INFO, HELP, PLUGINS, MODELS
}

interface SettingsSectionHostScope {
  val sectionId: String
  val resolvedLanguage: ResolvedLanguage
  val effectiveReducedMotion: Boolean
  fun pushSubScreen(entry: SettingsSubScreenEntry)
  fun popSubScreen(): Boolean
}

data class SettingsSubScreenEntry(
  val id: String,
  val title: (ResolvedLanguage) -> String,
  val content: (@Composable () -> Unit)? = null,
)

/** Follow-up section destination using exact IDs (e.g. `quota:usage`, `commodore:models`) without `settings:` prefix. */
data class SettingsSectionDestination(
  val id: String,
  val group: SettingsGroupPlacement,
  val order: Int = 0,
  val icon: SettingsRowIcon = SettingsRowIcon.HARNESS,
  val title: (ResolvedLanguage) -> String,
  val summary: ((ResolvedLanguage) -> String?)? = null,
  val valueInline: Boolean = false,
  val trailingText: ((ResolvedLanguage) -> String?)? = null,
  val trailingFailed: () -> Boolean = { false },
  val showDot: () -> Boolean = { false },
  val keywords: List<String> = emptyList(),
  val isPromotedTopCard: Boolean = false,
  val isAccessible: (SettingsSessionBinding?) -> Boolean = { true },
  val phoneContent: (@Composable (SettingsSectionHostScope) -> Unit)? = null,
  val splitContent: (@Composable (SettingsSectionHostScope) -> Unit)? = null,
) {
  val hasPhoneContent: Boolean get() = phoneContent != null
  val hasSplitContent: Boolean get() = splitContent != null
}

/** Follow-up sheet/action row without a detail screen (e.g. What's new, Version, Global plugins). */
data class SettingsActionRowRegistration(
  val id: String,
  val group: SettingsGroupPlacement,
  val order: Int = 0,
  val icon: SettingsRowIcon = SettingsRowIcon.INFO,
  val title: (ResolvedLanguage) -> String,
  val value: ((ResolvedLanguage) -> String?)? = null,
  val valueInline: Boolean = false,
  val trailingText: ((ResolvedLanguage) -> String?)? = null,
  val trailingFailed: Boolean = false,
  val showDot: Boolean = false,
  val keywords: List<String> = emptyList(),
  val isPromotedTopCard: Boolean = false,
  val isAccessible: (SettingsSessionBinding?) -> Boolean = { true },
  val onTrigger: () -> Unit,
)

data class SettingsRegistry(
  val registrationVersion: Long = 0L,
  val rootEnabled: Boolean = true,
  val sections: List<SettingsSectionDestination> = emptyList(),
  val actionRows: List<SettingsActionRowRegistration> = emptyList(),
  val onOpenConsoleManager: (() -> Unit)? = null,
) {
  fun findPhoneSection(sectionId: String, activeSession: SettingsSessionBinding?): SettingsSectionDestination? {
    if (sectionId.isBlank() || (activeSession != null && !activeSession.isValid())) return null
    return sections.firstOrNull { it.id == sectionId && it.hasPhoneContent && it.isAccessible(activeSession) }
  }

  fun findSplitSection(sectionId: String, activeSession: SettingsSessionBinding?): SettingsSectionDestination? {
    if (sectionId.isBlank() || (activeSession != null && !activeSession.isValid())) return null
    return sections.firstOrNull { it.id == sectionId && it.hasSplitContent && it.isAccessible(activeSession) }
  }

  fun visiblePhoneSections(activeSession: SettingsSessionBinding?): List<SettingsSectionDestination> {
    if (activeSession != null && !activeSession.isValid()) return emptyList()
    return sections.filter { it.hasPhoneContent && it.isAccessible(activeSession) }
  }

  fun visibleActionRows(activeSession: SettingsSessionBinding?): List<SettingsActionRowRegistration> {
    if (activeSession != null && !activeSession.isValid()) return emptyList()
    return actionRows.filter { it.isAccessible(activeSession) }
  }
}

/** First valid return origin recorded once on phone Settings entry, separate from Search/Archive return reservations. */
data class SettingsReturnOrigin(
  val originId: String,
  val consoleId: String? = null,
  val accountKey: String? = null,
  val sessionGeneration: String? = null,
  val isStillValid: () -> Boolean = { true },
)

data class SettingsListViewState(
  val searchQuery: String = "",
  val firstVisibleItemIndex: Int = 0,
  val firstVisibleItemScrollOffset: Int = 0,
  val focusedRowId: String? = null,
)

enum class SettingsChoicePopupKind { COLOR_MODE, FONT_SCALE, LANGUAGE }

sealed interface SettingsBackOutcome {
  data object ConsumedByPopup : SettingsBackOutcome
  data object PoppedSubScreen : SettingsBackOutcome
  data object ReturnedToList : SettingsBackOutcome
  data class LeftSettings(val returnOrigin: SettingsReturnOrigin?) : SettingsBackOutcome
  data object ReturnedToSplitMenu : SettingsBackOutcome
  data object Ignored : SettingsBackOutcome
}
