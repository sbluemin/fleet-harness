import Foundation

struct SettingsStrings: Equatable, Sendable {
  let language: ResolvedSettingsLanguage

  var isKorean: Bool { language == .ko }

  init(language: ResolvedSettingsLanguage) {
    self.language = language
  }

  // MARK: - Navigation & Chrome

  var settingsTitle: String { isKorean ? "설정" : "Settings" }
  var backToSettings: String { isKorean ? "설정으로 돌아가기" : "Back to settings" }
  var back: String { isKorean ? "뒤로" : "Back" }
  var close: String { isKorean ? "닫기" : "Close" }
  var saving: String { isKorean ? "저장 중…" : "Saving…" }
  var retry: String { isKorean ? "다시 시도" : "Retry" }

  // MARK: - Search

  var searchPlaceholder: String { isKorean ? "설정 검색" : "Search settings" }
  var searchAccessibilityLabel: String { isKorean ? "모든 설정 검색" : "Search every setting" }
  var searchClear: String { isKorean ? "지우기" : "Clear" }
  var searchEmpty: String {
    isKorean
      ? "맞는 설정이 없어요. 페어링처럼 기능 이름으로 찾아보세요."
      : "No setting matches that. Try a feature name, for example pairing."
  }

  // MARK: - Console Card

  var consoleSwitcherHint: String { isKorean ? "콘솔 연결 관리 열기" : "Open console manager" }

  func consoleStatusLabel(_ status: SettingsConsoleStatus) -> String {
    switch status {
    case .connected:
      return isKorean ? "연결됨" : "Connected"
    case .reconnecting:
      return isKorean ? "다시 연결 중" : "Reconnecting"
    case .offline:
      return isKorean ? "오프라인" : "Offline"
    case .unpaired:
      return isKorean ? "다시 페어링 필요" : "Re-pair needed"
    case .custom(let label):
      return label
    }
  }

  // MARK: - Device Appearance

  var colorModeTitle: String { isKorean ? "색상 모드" : "Color mode" }
  var colorModeNote: String {
    isKorean
      ? "이 기기에서만 바뀌어요. 데스크톱 Console의 테마는 그대로예요."
      : "Changes only on this device. The desktop Console theme stays the same."
  }

  func colorModeLabel(_ mode: SettingsColorMode) -> String {
    switch mode {
    case .system: return isKorean ? "시스템" : "System"
    case .light: return isKorean ? "라이트" : "Light"
    case .dark: return isKorean ? "다크" : "Dark"
    }
  }

  var colorModeSystemSubtitle: String {
    isKorean ? "기기 설정을 따라가요" : "Follows this device"
  }

  var fontScaleTitle: String { isKorean ? "글자 크기" : "Text size" }

  func fontScaleLabel(_ scale: SettingsFontScale) -> String {
    switch scale {
    case .small: return isKorean ? "작게" : "Small"
    case .default: return isKorean ? "기본" : "Default"
    case .large: return isKorean ? "크게" : "Large"
    }
  }

  // MARK: - Display Server Settings

  var languageTitle: String { isKorean ? "언어" : "Language" }
  var languageAutoTitle: String { isKorean ? "자동" : "Auto" }
  var languageAutoSubtitlePrefix: String {
    isKorean ? "기기 언어를 따라가요" : "Follows this device's language"
  }
  var languageKoreanName: String { "한국어" }
  var languageEnglishName: String { "English" }

  func languageOptionLabel(_ preference: SettingsLanguagePreference) -> String {
    switch preference {
    case .auto: return languageAutoTitle
    case .ko: return languageKoreanName
    case .en: return languageEnglishName
    }
  }

  func languageAutoSubtitle(deviceLocaleIdentifier: String) -> String {
    let resolved = ResolvedSettingsLanguage.resolveDeviceLocale(deviceLocaleIdentifier)
    let resolvedName = resolved == .ko ? languageKoreanName : languageEnglishName
    return "\(languageAutoSubtitlePrefix) · \(resolvedName)"
  }

  /// Displays `"자동(한국어)"` or `"Auto(English)"` when preference is `.auto`.
  func languageRowValue(
    preference: SettingsLanguagePreference,
    deviceLocaleIdentifier: String
  ) -> String {
    switch preference {
    case .auto:
      let resolved = ResolvedSettingsLanguage.resolveDeviceLocale(deviceLocaleIdentifier)
      let resolvedName = resolved == .ko ? languageKoreanName : languageEnglishName
      return "\(languageAutoTitle)(\(resolvedName))"
    case .ko:
      return languageKoreanName
    case .en:
      return languageEnglishName
    }
  }

  var lightMotionTitle: String { isKorean ? "가벼운 모션" : "Light motion" }
  var lightMotionHelp: String {
    isKorean
      ? "작업 중이거나 사람을 부르는 아바타는 부드럽게 움직이고, 나머지 반복 모션은 쉬어서 GPU를 아껴요."
      : "Avatars that are working or calling for you keep moving smoothly, and the other looping motion rests to save GPU."
  }

  var legacyMotionReadOnlyHint: String {
    isKorean
      ? "이전 버전 서버에서는 읽기만 지원해요."
      : "Older server versions support reading this setting only."
  }

  // MARK: - Status & Errors

  var loadFailedFallback: String {
    isKorean ? "설정을 불러오지 못했어요." : "Couldn't load settings."
  }
  var saveFailedFallback: String {
    isKorean ? "설정을 저장하지 못했어요." : "Couldn't save setting."
  }
  var readOnlyHint: String {
    isKorean ? "읽기 전용 세션에서는 변경할 수 없어요." : "Cannot change settings in a read-only session."
  }
  var ownerUnavailableHint: String {
    isKorean ? "표시 설정 서버에 연결할 수 없어요." : "Display settings server is unavailable."
  }

  // MARK: - Search Keywords (bilingual, matching mobile-settings-page.tsx)

  static let consoleCardKeywords: [String] = [
    "console", "콘솔", "server", "서버", "switch", "전환",
  ]

  static let colorModeKeywords: [String] = [
    "theme", "dark", "light", "system", "color", "mode",
    "테마", "다크", "라이트", "시스템", "색상", "모드",
  ]

  static let fontScaleKeywords: [String] = [
    "font", "text", "size", "scale", "small", "default", "large",
    "글꼴", "글자", "크기", "배율", "작게", "기본", "크게",
  ]

  static let languageKeywords: [String] = [
    "language", "locale", "korean", "english", "auto",
    "언어", "한국어", "영어", "자동",
  ]

  static let lightMotionKeywords: [String] = [
    "motion", "light", "reduce", "animation", "gpu", "avatar",
    "모션", "동작", "가벼운", "줄이기", "애니메이션", "아바타",
  ]

  // MARK: - Usage / Quota

  var usageTitle: String { isKorean ? "사용량" : "Usage" }
  var usageSubtitle: String { isKorean ? "구독 한도 요약" : "Subscription usage summary" }
  var usageLoading: String { isKorean ? "사용량을 불러오는 중…" : "Loading usage…" }
  var usageRefresh: String { isKorean ? "새로고침" : "Refresh" }
  var usageRefreshing: String { isKorean ? "새로고침 중…" : "Refreshing…" }
  var usageLoadFailed: String { isKorean ? "사용량을 불러오지 못했어요." : "Couldn't load usage." }
  var usageSessionWindow: String { isKorean ? "5시간 한도" : "5-hour limit" }
  var usageWeeklyWindow: String { isKorean ? "주간 한도" : "Weekly limit" }
  var usageDailyWindow: String { isKorean ? "일간 한도" : "Daily limit" }
  var usageMonthlyWindow: String { isKorean ? "월간 한도" : "Monthly limit" }
  var usageCycleWindow: String { isKorean ? "주기 한도" : "Cycle limit" }
  var usageAntigravityRefresh: String { isKorean ? "Antigravity 새로고침" : "Refresh Antigravity" }
  var usageAntigravityUnqueried: String { isKorean ? "아직 조회하지 않았어요." : "Not queried yet." }
  var usageSignedOut: String { isKorean ? "로그인되어 있지 않아요." : "Not signed in." }
  var usageExpired: String { isKorean ? "로그인이 만료되었어요." : "Sign-in expired." }
  var usageNoSubscription: String { isKorean ? "구독 정보가 없어요." : "No active subscription." }
  var usageStale: String { isKorean ? "이전 조회 결과예요." : "Showing cached data." }
  var usageUnavailable: String { isKorean ? "사용량을 확인할 수 없어요." : "Usage unavailable." }
  var usageUsingBadge: String { isKorean ? "사용 중" : "Active" }
  var usageSelectAccount: String { isKorean ? "선택" : "Select" }
  var usageCodexAccountsChanged: String {
    isKorean ? "계정이 변경되었어요. 다시 선택해 주세요." : "Accounts changed. Select again."
  }
  var usageCodexSelectFailed: String {
    isKorean ? "계정을 선택하지 못했어요." : "Couldn’t select account."
  }
  var usageUnlimitedCredits: String { isKorean ? "크레딧 무제한" : "Unlimited credits" }
  var usageOverageReached: String { isKorean ? "초과 한도 도달" : "Overage limit reached" }

  func usageUsedPercent(_ percent: Int) -> String {
    isKorean ? "\(percent)% 사용" : "\(percent)% used"
  }

  func usageResetIn(_ countdown: String) -> String {
    isKorean ? "\(countdown) 후 초기화" : "Resets in \(countdown)"
  }

  func usageSpendLine(spent: String, budget: String?) -> String {
    if let budget, !budget.isEmpty {
      return isKorean ? "누적 지출 $\(spent) / 예산 $\(budget)" : "Spent $\(spent) / $\(budget) budget"
    }
    return isKorean ? "누적 지출 $\(spent)" : "Spent $\(spent)"
  }

  func usageCreditBalance(_ balance: String) -> String {
    isKorean ? "크레딧 잔액 \(balance)" : "Credit balance \(balance)"
  }

  func usageCountdownText(remainingMs: Double) -> String {
    let totalMinutes = max(0, Int(floor(remainingMs / 60_000.0)))
    let days = totalMinutes / 1440
    let hours = (totalMinutes % 1440) / 60
    let minutes = totalMinutes % 60
    if isKorean {
      if days > 0 { return "\(days)일 \(hours)시간" }
      if hours > 0 { return "\(hours)시간 \(minutes)분" }
      return "\(minutes)분"
    } else {
      if days > 0 { return "\(days)d \(hours)h" }
      if hours > 0 { return "\(hours)h \(minutes)m" }
      return "\(minutes)m"
    }
  }

  func providerDisplayName(_ id: String) -> String {
    switch id.lowercased() {
    case "claude": return "Claude"
    case "codex": return "Codex"
    case "antigravity": return "Antigravity"
    case "anthropic": return "Anthropic API"
    default: return id
    }
  }

  // MARK: - Models

  var modelsTitle: String { isKorean ? "모델" : "Models" }
  var modelsSubtitle: String { isKorean ? "사용 가능한 모델 로스터" : "Available model roster" }
  var modelsLoading: String { isKorean ? "모델 목록을 불러오는 중…" : "Loading models…" }
  var modelsEmpty: String {
    isKorean ? "연결된 공급자 모델이 없어요." : "No provider models are available."
  }
  var modelsLoadFailed: String { isKorean ? "모델 목록을 불러오지 못했어요." : "Couldn't load models." }
  var modelsUnavailable: String {
    isKorean ? "모델 설정을 불러올 수 없어요." : "Model settings are unavailable."
  }
  var modelsCountFormat: String { isKorean ? "모델" : "models" }
  var modelsPoolLede: String {
    isKorean
      ? "지휘관이 위임에 쓰는 라우팅 풀이에요. 모든 사령관이 함께 써요."
      : "The routing pool commanders delegate from. Shared by every Commodore."
  }
  var modelsPoolHead: String { isKorean ? "풀에 담긴 모델" : "Models in the pool" }
  var modelsPoolEmptyTitle: String {
    isKorean ? "아직 담긴 모델이 없어요" : "No models in the pool yet"
  }
  var modelsPoolEmptyHint: String {
    isKorean ? "아래 목록에서 모델을 눌러 추가하세요." : "Tap a model below to add it."
  }
  var modelsPoolAddHead: String { isKorean ? "모델 담기" : "Add models" }
  var modelsPoolAddButton: String { isKorean ? "＋ 담기" : "+ Add" }
  var modelsPoolAddedButton: String { isKorean ? "✓ 담김" : "✓ Added" }
  var modelsPoolPin: String { isKorean ? "먼저 쓰기" : "Prefer first" }
  var modelsPoolEffortsLabel: String { isKorean ? "강도" : "Efforts" }
  var modelsPoolSpeedLabel: String { isKorean ? "속도" : "Speed" }
  var modelsPoolStateWaiting: String { isKorean ? "로그인 대기" : "Waiting for sign-in" }
  var modelsPoolStateResting: String { isKorean ? "쉬는 중" : "Resting" }
  var modelsPoolEffortHint: String {
    isKorean
      ? "LOW·MEDIUM은 지원하는 모델에 늘 포함돼요. HIGH·XHIGH·MAX는 켜거나 끌 수 있어요."
      : "LOW and MEDIUM are always included when supported. Toggle HIGH, XHIGH, and MAX as needed."
  }
  var modelsPoolMoveUp: String { isKorean ? "위로 이동" : "Move up" }
  var modelsPoolMoveDown: String { isKorean ? "아래로 이동" : "Move down" }
  var modelsPoolRemove: String { isKorean ? "제거" : "Remove" }

  func modelsSpeedLabel(_ speed: SettingsModelSpeed) -> String {
    switch speed {
    case .standard: return isKorean ? "일반" : "Standard"
    case .fast: return "Fast"
    case .ultrafast: return "Ultrafast"
    }
  }

  func modelsPoolWaitingBanner(count: Int, providers: [String]) -> String {
    let joined = providers.joined(separator: ", ")
    return isKorean
      ? "로그인 대기 모델 \(count)개 · \(joined)"
      : "\(count) waiting for sign-in · \(joined)"
  }

  func modelsCountLabel(_ count: Int) -> String {
    isKorean ? "\(count)개" : "\(count)"
  }

  // MARK: - Console Connectivity & Status

  var connectivityTitle: String { isKorean ? "연결" : "Connectivity" }
  var consoleStatusLoading: String { isKorean ? "콘솔 상태를 불러오는 중…" : "Loading Console status…" }
  var consoleStatusLoadFailed: String { isKorean ? "콘솔 상태를 불러오지 못했어요." : "Couldn't load Console status." }
  var consoleNameLabel: String { isKorean ? "콘솔 이름" : "Console name" }
  var consoleChannelLabel: String { isKorean ? "채널" : "Channel" }
  var consoleWorkspacesLabel: String { isKorean ? "작업 공간" : "Workspaces" }
  var consolePortModeLabel: String { isKorean ? "포트 모드" : "Port mode" }
  var consoleEffectivePortLabel: String { isKorean ? "활성 포트" : "Effective port" }
  var consolePortDynamic: String { isKorean ? "자동(동적)" : "Dynamic" }
  var consolePortStatic: String { isKorean ? "고정" : "Static" }
  var consolePortFallbackNote: String {
    isKorean ? "요청한 포트가 사용 중이어서 대체 포트로 열렸어요." : "Requested port was busy, so a fallback port is in use."
  }

  // MARK: - What's New / Release Notes

  var whatsNewTitle: String { isKorean ? "새로운 기능" : "What's new" }
  var whatsNewLoading: String { isKorean ? "릴리스 노트를 불러오는 중…" : "Loading release notes…" }
  var whatsNewEmpty: String { isKorean ? "표시할 릴리스 노트가 없어요." : "No release notes available." }
  var whatsNewLoadFailed: String { isKorean ? "릴리스 노트를 불러오지 못했어요." : "Couldn't load release notes." }

  func releaseNoteHeading(_ raw: String) -> String {
    guard isKorean else { return raw }
    switch raw {
    case "Added": return "추가됨"
    case "Changed": return "변경됨"
    case "Fixed": return "수정됨"
    case "Removed": return "제거됨"
    case "Breaking Changes": return "주요 변경"
    default: return raw
    }
  }

  // MARK: - Help

  var helpTitle: String { isKorean ? "도움말" : "Help" }
  var helpTopics: [String] {
    if isKorean {
      return [
        "홈에서 사령관 대화와 진행 중인 목표를 바로 확인할 수 있어요.",
        "사령관에게 요청을 보내면 작업 계획을 세우고 실행을 이어가요.",
        "승인이나 질문이 필요한 작업은 알림 배너에서 바로 응답할 수 있어요.",
        "새 콘솔을 연결하려면 콘솔 관리에서 페어링 링크를 입력해 주세요.",
      ]
    }
    return [
      "Check your Commodore chats and active Objectives right from Home.",
      "Send a request to a Commodore to plan and run work.",
      "Respond to approvals and questions directly from the attention banner.",
      "Open Console manager and paste a pairing link to connect another Console.",
    ]
  }
  var helpNote: String {
    isKorean
      ? "더 자세한 설정은 데스크톱 Console에서 함께 관리할 수 있어요."
      : "Additional Console preferences can also be managed from desktop Console."
  }

  // MARK: - Version & Updates

  var versionTitle: String { isKorean ? "버전" : "Version" }
  var appVersionLabel: String { isKorean ? "앱" : "App" }
  var consoleVersionLabel: String { isKorean ? "Console 버전" : "Console version" }
  var mobileAppVersionLabel: String { isKorean ? "모바일 앱 버전" : "Mobile app version" }
  var checkNow: String { isKorean ? "지금 확인" : "Check now" }
  var checkingUpdate: String { isKorean ? "확인 중…" : "Checking…" }
  var upToDate: String { isKorean ? "최신 버전이에요." : "You're up to date." }
  var updateCheckFailed: String { isKorean ? "업데이트를 확인하지 못했어요." : "Couldn't check for updates." }

  func updateAvailableLabel(_ latest: String) -> String {
    isKorean ? "v\(latest) 업데이트 가능" : "v\(latest) available"
  }

  // MARK: - Extra Search Keywords

  static let usageKeywords: [String] = [
    "usage", "quota", "limit", "claude", "codex", "antigravity", "anthropic", "credit",
    "사용량", "한도", "구독", "크레딧", "지출",
  ]

  static let modelsKeywords: [String] = [
    "models", "model", "roster", "provider", "claude", "codex", "antigravity",
    "pool", "routing", "priority", "effort", "speed",
    "모델", "로스터", "공급자", "풀", "라우팅", "우선순위", "강도", "속도",
  ]

  static let connectivityKeywords: [String] = [
    "connectivity", "console", "port", "remote", "status", "server",
    "연결", "콘솔", "포트", "원격", "상태", "서버",
  ]

  static let whatsNewKeywords: [String] = [
    "whatsnew", "release", "notes", "changelog", "update",
    "새 기능", "새로운 기능", "릴리스", "업데이트",
  ]

  static let helpKeywords: [String] = [
    "help", "guide", "pairing", "support",
    "도움말", "가이드", "페어링", "안내",
  ]

  static let versionKeywords: [String] = [
    "version", "update", "about", "console", "app",
    "버전", "업데이트", "정보", "콘솔", "앱",
  ]

  // MARK: - Experiments

  var experimentsTitle: String { isKorean ? "실험 기능" : "Experiments" }
  var experimentsOn: String { isKorean ? "켜짐" : "On" }
  var experimentsOff: String { isKorean ? "꺼짐" : "Off" }
  var experimentsIntro: String {
    isKorean
      ? "골라서 켜는 시험 기능이에요. 바뀌거나 없어질 수 있어요."
      : "Optional features that may change or be removed."
  }
  var experimentsAdmiralTitle: String { isKorean ? "제독" : "Admiral" }
  var experimentsAdmiralDetail: String {
    isKorean
      ? "사령관과 함께 제독을 켜요. 제독에게 요청을 보내 각 사령관에게 라우팅하고 우측 활동 패널에서 진행과 확인을 모아 볼 수 있으며, 사령관과 직접 대화할 수도 있어요."
      : "Turns on Admiral alongside your Commodores. Message Admiral to route requests across Commodores and track progress in the activity panel, or message any Commodore directly."
  }

  static let experimentsKeywords: [String] = [
    "experiments", "experiment", "admiral", "beta", "preview", "labs",
    "실험", "실험 기능", "제독", "베타",
  ]
}
