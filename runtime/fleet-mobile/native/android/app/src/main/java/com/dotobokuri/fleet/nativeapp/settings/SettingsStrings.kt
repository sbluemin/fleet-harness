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
  val saveAdmiralExperimentFailed: String,
  val experimentsTitle: String,
  val experimentsIntro: String,
  val experimentsAdmiralTitle: String,
  val experimentsAdmiralHelp: String,
  val usageTitle: String,
  val usageSubtitle: String,
  val usageLoading: String,
  val usageRefresh: String,
  val usageRefreshing: String,
  val usageLoadFailed: String,
  val usageSessionWindow: String,
  val usageWeeklyWindow: String,
  val usageDailyWindow: String,
  val usageMonthlyWindow: String,
  val usageCycleWindow: String,
  val usageAntigravityRefresh: String,
  val usageAntigravityUnqueried: String,
  val usageSignedOut: String,
  val usageExpired: String,
  val usageNoSubscription: String,
  val usageStale: String,
  val usageUnavailable: String,
  val usageUsingBadge: String,
  val usageSelectAccount: String,
  val usageAccountsChanged: String,
  val usageSelectAccountFailed: String,
  val usageUnlimitedCredits: String,
  val usageOverageReached: String,
  val modelsTitle: String,
  val modelsSubtitle: String,
  val modelsLoading: String,
  val modelsEmpty: String,
  val modelsLoadFailed: String,
  val routingPoolTitle: String,
  val routingPoolLede: String,
  val routingPoolHead: String,
  val routingPoolAddHead: String,
  val routingPoolEmptyTitle: String,
  val routingPoolEmptyBody: String,
  val routingPoolLoading: String,
  val routingPoolSaveFailed: String,
  val routingPoolWaitingLogin: String,
  val routingPoolPreferFirst: String,
  val routingPoolAddButton: String,
  val routingPoolAddedButton: String,
  val routingPoolRemoveLabel: String,
  val routingPoolMoveUpLabel: String,
  val routingPoolMoveDownLabel: String,
  val routingPoolEffortsLabel: String,
  val routingPoolEffortsBaseHint: String,
  val routingPoolSpeedLabel: String,
  val routingPoolSpeedStandard: String,
  val routingPoolSpeedFast: String,
  val routingPoolSpeedUltrafast: String,
  val routingPoolReadOnlyHint: String,
  val routingPoolCatalogEmpty: String,
  val connectivityTitle: String,
  val consoleStatusLoading: String,
  val consoleStatusLoadFailed: String,
  val consoleNameLabel: String,
  val consoleChannelLabel: String,
  val consoleWorkspacesLabel: String,
  val consolePortModeLabel: String,
  val consoleEffectivePortLabel: String,
  val consolePortDynamic: String,
  val consolePortStatic: String,
  val consolePortFallbackNote: String,
  val whatsNewTitle: String,
  val whatsNewLoading: String,
  val whatsNewEmpty: String,
  val whatsNewLoadFailed: String,
  val helpTitle: String,
  val helpTopics: List<String>,
  val helpNote: String,
  val versionTitle: String,
  val appVersionLabel: String,
  val consoleVersionLabel: String,
  val mobileAppVersionLabel: String,
  val checkNow: String,
  val checkingUpdate: String,
  val upToDate: String,
  val updateCheckFailed: String,
) {
  fun codexSelectErrorMessage(error: CodexAccountSelectError): String = when (error) {
    CodexAccountSelectError.ACCOUNTS_CHANGED -> usageAccountsChanged
    CodexAccountSelectError.FAILED -> usageSelectAccountFailed
  }

  fun usageUsedPercent(percent: Int): String =
    if (language == ResolvedLanguage.KO) "$percent% 사용" else "$percent% used"

  fun usageResetIn(countdown: String): String =
    if (language == ResolvedLanguage.KO) "$countdown 후 초기화" else "Resets in $countdown"

  fun usageSpendLine(spent: String, budget: String?): String =
    if (!budget.isNullOrBlank()) {
      if (language == ResolvedLanguage.KO) "누적 지출 \$$spent / 예산 \$$budget" else "Spent \$$spent / \$$budget budget"
    } else {
      if (language == ResolvedLanguage.KO) "누적 지출 \$$spent" else "Spent \$$spent"
    }

  fun usageCreditBalance(balance: String): String =
    if (language == ResolvedLanguage.KO) "크레딧 잔액 $balance" else "Credit balance $balance"

  fun usageCountdownText(remainingMs: Long): String {
    val totalMinutes = maxOf(0L, remainingMs / 60_000L)
    val days = totalMinutes / 1440L
    val hours = (totalMinutes % 1440L) / 60L
    val minutes = totalMinutes % 60L
    return if (language == ResolvedLanguage.KO) {
      when {
        days > 0L -> "${days}일 ${hours}시간"
        hours > 0L -> "${hours}시간 ${minutes}분"
        else -> "${minutes}분"
      }
    } else {
      when {
        days > 0L -> "${days}d ${hours}h"
        hours > 0L -> "${hours}h ${minutes}m"
        else -> "${minutes}m"
      }
    }
  }

  fun providerDisplayName(id: String): String = when (id.lowercase()) {
    "claude" -> "Claude"
    "codex" -> "Codex"
    "antigravity" -> "Antigravity"
    "anthropic" -> "Anthropic API"
    else -> id
  }

  fun modelsCountLabel(count: Int): String =
    if (language == ResolvedLanguage.KO) "${count}개" else "$count"

  fun routingPoolSummary(total: Int, usable: Int): String =
    if (language == ResolvedLanguage.KO) "풀 $total · 사용 가능 $usable" else "Pool $total · Usable $usable"

  fun routingPoolSpeedText(speed: RoutingPoolSpeed): String = when (speed) {
    RoutingPoolSpeed.STANDARD -> routingPoolSpeedStandard
    RoutingPoolSpeed.FAST -> routingPoolSpeedFast
    RoutingPoolSpeed.ULTRAFAST -> routingPoolSpeedUltrafast
  }

  fun releaseNoteHeading(raw: String): String {
    if (language != ResolvedLanguage.KO) return raw
    return when (raw) {
      "Added" -> "추가됨"
      "Changed" -> "변경됨"
      "Fixed" -> "수정됨"
      "Removed" -> "제거됨"
      "Breaking Changes" -> "주요 변경"
      else -> raw
    }
  }

  fun updateAvailableLabel(latest: String): String =
    if (language == ResolvedLanguage.KO) "v$latest 업데이트 가능" else "v$latest available"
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
      saveAdmiralExperimentFailed = "제독 설정을 저장하지 못했어요.",
      experimentsTitle = "실험 기능",
      experimentsIntro = "골라서 켜는 시험 기능이에요. 바뀌거나 없어질 수 있어요.",
      experimentsAdmiralTitle = "제독",
      experimentsAdmiralHelp = "사령관과 함께 제독을 켜요. 제독에게 요청을 보내 각 사령관에게 라우팅하고 우측 활동 패널에서 진행과 확인을 모아 볼 수 있으며, 사령관과 직접 대화할 수도 있어요.",
      usageTitle = "사용량",
      usageSubtitle = "구독 한도 요약",
      usageLoading = "사용량을 불러오는 중…",
      usageRefresh = "새로고침",
      usageRefreshing = "새로고침 중…",
      usageLoadFailed = "사용량을 불러오지 못했어요.",
      usageSessionWindow = "5시간 한도",
      usageWeeklyWindow = "주간 한도",
      usageDailyWindow = "일간 한도",
      usageMonthlyWindow = "월간 한도",
      usageCycleWindow = "주기 한도",
      usageAntigravityRefresh = "Antigravity 새로고침",
      usageAntigravityUnqueried = "아직 조회하지 않았어요.",
      usageSignedOut = "로그인되어 있지 않아요.",
      usageExpired = "로그인이 만료되었어요.",
      usageNoSubscription = "구독 정보가 없어요.",
      usageStale = "이전 조회 결과예요.",
      usageUnavailable = "사용량을 확인할 수 없어요.",
      usageUsingBadge = "사용 중",
      usageSelectAccount = "선택",
      usageAccountsChanged = "계정이 변경되었어요. 다시 선택해 주세요.",
      usageSelectAccountFailed = "계정을 선택하지 못했어요.",
      usageUnlimitedCredits = "크레딧 무제한",
      usageOverageReached = "초과 한도 도달",
      modelsTitle = "모델",
      modelsSubtitle = "라우팅 풀 및 모델",
      modelsLoading = "모델 목록을 불러오는 중…",
      modelsEmpty = "연결된 공급자 모델이 없어요.",
      modelsLoadFailed = "모델 목록을 불러오지 못했어요.",
      routingPoolTitle = "라우팅 풀",
      routingPoolLede = "지휘관이 위임에 쓰는 라우팅 풀이에요. 모든 사령관이 함께 써요.",
      routingPoolHead = "풀에 담긴 모델",
      routingPoolAddHead = "모델 담기",
      routingPoolEmptyTitle = "아직 담긴 모델이 없어요",
      routingPoolEmptyBody = "아래에서 모델을 담으면 라우팅이 그중에서 골라요.",
      routingPoolLoading = "모델 카탈로그를 불러오는 중…",
      routingPoolSaveFailed = "라우팅 풀을 저장하지 못했어요.",
      routingPoolWaitingLogin = "로그인 대기",
      routingPoolPreferFirst = "먼저 쓰기",
      routingPoolAddButton = "＋ 담기",
      routingPoolAddedButton = "✓ 담김",
      routingPoolRemoveLabel = "빼기",
      routingPoolMoveUpLabel = "위로 이동",
      routingPoolMoveDownLabel = "아래로 이동",
      routingPoolEffortsLabel = "허용 강도",
      routingPoolEffortsBaseHint = "LOW와 MEDIUM은 지원하는 모델에 항상 포함돼요.",
      routingPoolSpeedLabel = "속도",
      routingPoolSpeedStandard = "일반",
      routingPoolSpeedFast = "Fast",
      routingPoolSpeedUltrafast = "Ultrafast",
      routingPoolReadOnlyHint = "읽기 전용 세션에서는 라우팅 풀을 조회만 할 수 있어요.",
      routingPoolCatalogEmpty = "담을 수 있는 공급자 모델이 없어요.",
      connectivityTitle = "연결",
      consoleStatusLoading = "콘솔 상태를 불러오는 중…",
      consoleStatusLoadFailed = "콘솔 상태를 불러오지 못했어요.",
      consoleNameLabel = "콘솔 이름",
      consoleChannelLabel = "채널",
      consoleWorkspacesLabel = "작업 공간",
      consolePortModeLabel = "포트 모드",
      consoleEffectivePortLabel = "활성 포트",
      consolePortDynamic = "자동(동적)",
      consolePortStatic = "고정",
      consolePortFallbackNote = "요청한 포트가 사용 중이어서 대체 포트로 열렸어요.",
      whatsNewTitle = "새로운 기능",
      whatsNewLoading = "릴리스 노트를 불러오는 중…",
      whatsNewEmpty = "표시할 릴리스 노트가 없어요.",
      whatsNewLoadFailed = "릴리스 노트를 불러오지 못했어요.",
      helpTitle = "도움말",
      helpTopics = listOf(
        "홈에서 사령관 대화와 진행 중인 목표를 바로 확인할 수 있어요.",
        "사령관에게 요청을 보내면 작업 계획을 세우고 실행을 이어가요.",
        "승인이나 질문이 필요한 작업은 알림 배너에서 바로 응답할 수 있어요.",
        "새 콘솔을 연결하려면 콘솔 관리에서 페어링 링크를 입력해 주세요.",
      ),
      helpNote = "더 자세한 설정은 데스크톱 Console에서 함께 관리할 수 있어요.",
      versionTitle = "버전",
      appVersionLabel = "앱",
      consoleVersionLabel = "Console 버전",
      mobileAppVersionLabel = "모바일 앱 버전",
      checkNow = "지금 확인",
      checkingUpdate = "확인 중…",
      upToDate = "최신 버전이에요.",
      updateCheckFailed = "업데이트를 확인하지 못했어요.",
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
      readOnlyHint = "Cannot change in a read-only session.",
      legacyMotionReadOnlyHint = "Older server versions support reading this setting only.",
      registeredHomeUnavailable = "Registered home Console is unavailable; display settings cannot be changed.",
      homeRegistrationUnresolved = "Checking home Console registration…",
      insufficientAccess = "Full access is required to read or change display settings.",
      noActiveConsole = "No active Console connection.",
      loadFailed = "Could not load display settings.",
      saveLanguageFailed = "Could not save language setting.",
      saveLightMotionFailed = "Could not save light motion setting.",
      saveAdmiralExperimentFailed = "Could not save Admiral setting.",
      experimentsTitle = "Experiments",
      experimentsIntro = "Optional features that may change or be removed.",
      experimentsAdmiralTitle = "Admiral",
      experimentsAdmiralHelp = "Turns on Admiral alongside your Commodores. Message Admiral to route requests across Commodores and track progress in the activity panel, or message any Commodore directly.",
      usageTitle = "Usage",
      usageSubtitle = "Subscription usage summary",
      usageLoading = "Loading usage…",
      usageRefresh = "Refresh",
      usageRefreshing = "Refreshing…",
      usageLoadFailed = "Couldn't load usage.",
      usageSessionWindow = "5-hour limit",
      usageWeeklyWindow = "Weekly limit",
      usageDailyWindow = "Daily limit",
      usageMonthlyWindow = "Monthly limit",
      usageCycleWindow = "Cycle limit",
      usageAntigravityRefresh = "Refresh Antigravity",
      usageAntigravityUnqueried = "Not queried yet.",
      usageSignedOut = "Not signed in.",
      usageExpired = "Sign-in expired.",
      usageNoSubscription = "No active subscription.",
      usageStale = "Showing cached data.",
      usageUnavailable = "Usage unavailable.",
      usageUsingBadge = "Active",
      usageSelectAccount = "Select",
      usageAccountsChanged = "Accounts changed. Select again.",
      usageSelectAccountFailed = "Couldn\u2019t select account.",
      usageUnlimitedCredits = "Unlimited credits",
      usageOverageReached = "Overage limit reached",
      modelsTitle = "Models",
      modelsSubtitle = "Routing pool and models",
      modelsLoading = "Loading models…",
      modelsEmpty = "No provider models are available.",
      modelsLoadFailed = "Couldn't load models.",
      routingPoolTitle = "Routing pool",
      routingPoolLede = "The routing pool commanders delegate from. Shared by every Commodore.",
      routingPoolHead = "Models in the pool",
      routingPoolAddHead = "Add models",
      routingPoolEmptyTitle = "No models in the pool yet",
      routingPoolEmptyBody = "Add models below so routing can choose among them.",
      routingPoolLoading = "Loading model catalog…",
      routingPoolSaveFailed = "Couldn't save routing pool.",
      routingPoolWaitingLogin = "Waiting for sign-in",
      routingPoolPreferFirst = "Prefer first",
      routingPoolAddButton = "+ Add",
      routingPoolAddedButton = "✓ Added",
      routingPoolRemoveLabel = "Remove",
      routingPoolMoveUpLabel = "Move up",
      routingPoolMoveDownLabel = "Move down",
      routingPoolEffortsLabel = "Allowed efforts",
      routingPoolEffortsBaseHint = "LOW and MEDIUM are always included when supported.",
      routingPoolSpeedLabel = "Speed",
      routingPoolSpeedStandard = "Standard",
      routingPoolSpeedFast = "Fast",
      routingPoolSpeedUltrafast = "Ultrafast",
      routingPoolReadOnlyHint = "Read-only sessions can view the routing pool but cannot edit it.",
      routingPoolCatalogEmpty = "No provider models are available to add.",
      connectivityTitle = "Connectivity",
      consoleStatusLoading = "Loading Console status…",
      consoleStatusLoadFailed = "Couldn't load Console status.",
      consoleNameLabel = "Console name",
      consoleChannelLabel = "Channel",
      consoleWorkspacesLabel = "Workspaces",
      consolePortModeLabel = "Port mode",
      consoleEffectivePortLabel = "Effective port",
      consolePortDynamic = "Dynamic",
      consolePortStatic = "Static",
      consolePortFallbackNote = "Requested port was busy, so a fallback port is in use.",
      whatsNewTitle = "What's new",
      whatsNewLoading = "Loading release notes…",
      whatsNewEmpty = "No release notes available.",
      whatsNewLoadFailed = "Couldn't load release notes.",
      helpTitle = "Help",
      helpTopics = listOf(
        "Check your Commodore chats and active Objectives right from Home.",
        "Send a request to a Commodore to plan and run work.",
        "Respond to approvals and questions directly from the attention banner.",
        "Open Console manager and paste a pairing link to connect another Console.",
      ),
      helpNote = "Additional Console preferences can also be managed from desktop Console.",
      versionTitle = "Version",
      appVersionLabel = "App",
      consoleVersionLabel = "Console version",
      mobileAppVersionLabel = "Mobile app version",
      checkNow = "Check now",
      checkingUpdate = "Checking…",
      upToDate = "You're up to date.",
      updateCheckFailed = "Couldn't check for updates.",
    )
  }
}
