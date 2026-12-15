package com.dotobokuri.fleet.nativeapp.settings

/**
 * Localized Korean and English UI strings and accessibility labels for native Settings.
 * Copy follows `6272638ac` `runtime/fleet-screen/core/client/src/i18n/messages/pages.ts`.
 */
data class SettingsStrings(
  val language: ResolvedLanguage,
  val settingsTitle: String,
  val backToSettings: String,
  val backLabel: String,
  val menuLabel: String,
  val infoActionLabel: String,
  val connected: String,
  val reconnecting: String,
  val consoleCardContentDescription: String,
  val colorModeTitle: String,
  val colorSystem: String,
  val colorSystemSub: String,
  val colorLight: String,
  val colorDark: String,
  val deviceAppearanceNote: String,
  val fontScaleTitle: String,
  val fontSmall: String,
  val fontDefault: String,
  val fontLarge: String,
  val languageTitle: String,
  val languageAuto: String,
  val languageAutoSub: String,
  val languageKorean: String,
  val languageEnglish: String,
  val lightMotionTitle: String,
  val lightMotionHelp: String,
  val searchPlaceholder: String,
  val searchContentDescription: String,
  val searchClearLabel: String,
  val searchEmpty: String,
  val savingStatus: String,
  val loadingStatus: String,
  val retryAction: String,
  val cancelAction: String,
  val selectedState: String,
  val toggleOn: String,
  val toggleOff: String,
  val readOnlyHint: String,
  val legacyMotionReadOnlyHint: String,
  val registeredHomeUnavailable: String,
  val homeRegistrationUnresolved: String,
  val insufficientAccess: String,
  val noActiveConsole: String,
  val loadFailed: String,
  val saveLanguageFailed: String,
  val saveLightMotionFailed: String,
) {
  fun colorModeLabel(mode: DeviceColorMode): String = when (mode) {
    DeviceColorMode.SYSTEM -> colorSystem
    DeviceColorMode.LIGHT -> colorLight
    DeviceColorMode.DARK -> colorDark
  }

  fun fontScaleLabel(scale: DeviceFontScale): String = when (scale) {
    DeviceFontScale.SMALL -> fontSmall
    DeviceFontScale.DEFAULT -> fontDefault
    DeviceFontScale.LARGE -> fontLarge
  }

  fun resolvedLanguageName(resolved: ResolvedLanguage): String = when (resolved) {
    ResolvedLanguage.KO -> languageKorean
    ResolvedLanguage.EN -> languageEnglish
  }

  /**
   * Formats the inline value for the Language row.
   * For `auto`, appends the currently resolved language in parentheses, e.g. `자동(한국어)` / `Auto(English)`.
   */
  fun languagePreferenceLabel(
    preference: DisplayLanguagePreference,
    resolved: ResolvedLanguage,
  ): String = when (preference) {
    DisplayLanguagePreference.AUTO -> "$languageAuto(${resolvedLanguageName(resolved)})"
    DisplayLanguagePreference.KO -> languageKorean
    DisplayLanguagePreference.EN -> languageEnglish
  }

  fun autoOptionSubtitle(resolved: ResolvedLanguage): String =
    "$languageAutoSub · ${resolvedLanguageName(resolved)}"

  fun unavailableReasonMessage(reason: DisplayOwnerUnavailableReason): String = when (reason) {
    DisplayOwnerUnavailableReason.HOME_REGISTRATION_UNRESOLVED -> homeRegistrationUnresolved
    DisplayOwnerUnavailableReason.REGISTERED_HOME_UNAVAILABLE,
    DisplayOwnerUnavailableReason.REGISTERED_HOME_OFFLINE -> registeredHomeUnavailable
    DisplayOwnerUnavailableReason.NO_ACTIVE_CONSOLE,
    DisplayOwnerUnavailableReason.ACTIVE_CONSOLE_OFFLINE,
    DisplayOwnerUnavailableReason.SESSION_INVALID -> noActiveConsole
    DisplayOwnerUnavailableReason.INSUFFICIENT_ACCESS -> insufficientAccess
  }

  companion object {
    fun forLanguage(language: ResolvedLanguage): SettingsStrings = when (language) {
      ResolvedLanguage.KO -> KOREAN
      ResolvedLanguage.EN -> ENGLISH
    }

    val KOREAN = SettingsStrings(
      language = ResolvedLanguage.KO,
      settingsTitle = "설정",
      backToSettings = "설정으로 돌아가기",
      backLabel = "뒤로",
      menuLabel = "메뉴",
      infoActionLabel = "정보",
      connected = "연결됨",
      reconnecting = "다시 연결 중",
      consoleCardContentDescription = "콘솔 전환 및 관리",
      colorModeTitle = "색상 모드",
      colorSystem = "시스템",
      colorSystemSub = "기기 설정을 따라가요",
      colorLight = "라이트",
      colorDark = "다크",
      deviceAppearanceNote = "이 기기에서만 바뀌어요. 데스크톱 Console의 테마는 그대로예요.",
      fontScaleTitle = "글자 크기",
      fontSmall = "작게",
      fontDefault = "기본",
      fontLarge = "크게",
      languageTitle = "언어",
      languageAuto = "자동",
      languageAutoSub = "기기 언어를 따라가요",
      languageKorean = "한국어",
      languageEnglish = "English",
      lightMotionTitle = "가벼운 모션",
      lightMotionHelp = "작업 중이거나 사람을 부르는 아바타는 부드럽게 움직이고, 나머지 반복 모션은 쉬어서 GPU를 아껴요.",
      searchPlaceholder = "설정 검색",
      searchContentDescription = "모든 설정 검색",
      searchClearLabel = "지우기",
      searchEmpty = "맞는 설정이 없어요. 페어링처럼 기능 이름으로 찾아보세요.",
      savingStatus = "저장 중…",
      loadingStatus = "불러오는 중…",
      retryAction = "다시 시도",
      cancelAction = "취소",
      selectedState = "선택됨",
      toggleOn = "켜짐",
      toggleOff = "꺼짐",
      readOnlyHint = "읽기 전용 세션에서는 변경할 수 없어요.",
      legacyMotionReadOnlyHint = "이전 버전 서버에서는 읽기만 지원해요.",
      registeredHomeUnavailable = "등록된 홈 콘솔에 연결할 수 없어 표시 설정을 바꿀 수 없어요.",
      homeRegistrationUnresolved = "홈 콘솔 등록 상태를 확인하는 중이에요.",
      insufficientAccess = "전체 제어 권한이 있는 세션에서만 표시 설정을 읽고 바꿀 수 있어요.",
      noActiveConsole = "연결된 콘솔이 없어요.",
      loadFailed = "표시 설정을 불러오지 못했어요.",
      saveLanguageFailed = "언어 설정을 저장하지 못했어요.",
      saveLightMotionFailed = "가벼운 모션 설정을 저장하지 못했어요.",
    )

    val ENGLISH = SettingsStrings(
      language = ResolvedLanguage.EN,
      settingsTitle = "Settings",
      backToSettings = "Back to settings",
      backLabel = "Back",
      menuLabel = "Menu",
      infoActionLabel = "Info",
      connected = "Connected",
      reconnecting = "Reconnecting",
      consoleCardContentDescription = "Switch and manage Console",
      colorModeTitle = "Color mode",
      colorSystem = "System",
      colorSystemSub = "Follows this device",
      colorLight = "Light",
      colorDark = "Dark",
      deviceAppearanceNote = "Changes only on this device. The desktop Console theme stays the same.",
      fontScaleTitle = "Text size",
      fontSmall = "Small",
      fontDefault = "Default",
      fontLarge = "Large",
      languageTitle = "Language",
      languageAuto = "Auto",
      languageAutoSub = "Follows this device's language",
      languageKorean = "한국어",
      languageEnglish = "English",
      lightMotionTitle = "Light motion",
      lightMotionHelp = "Avatars that are working or calling for you keep moving smoothly, and the other looping motion rests to save GPU.",
      searchPlaceholder = "Search settings",
      searchContentDescription = "Search every setting",
      searchClearLabel = "Clear",
      searchEmpty = "No setting matches that. Try a feature name, for example pairing.",
      savingStatus = "Saving…",
      loadingStatus = "Loading…",
      retryAction = "Retry",
      cancelAction = "Cancel",
      selectedState = "Selected",
      toggleOn = "On",
      toggleOff = "Off",
      readOnlyHint = "Cannot change display settings in a read-only session.",
      legacyMotionReadOnlyHint = "Older server versions support reading this setting only.",
      registeredHomeUnavailable = "Registered home Console is unavailable; display settings cannot be changed.",
      homeRegistrationUnresolved = "Checking home Console registration…",
      insufficientAccess = "Full access is required to read or change display settings.",
      noActiveConsole = "No active Console connection.",
      loadFailed = "Could not load display settings.",
      saveLanguageFailed = "Could not save language setting.",
      saveLightMotionFailed = "Could not save light motion setting.",
    )
  }
}
