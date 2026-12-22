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
  var usageUpdatedNow: String { isKorean ? "방금 갱신" : "Updated just now" }
  var usageCheckedNow: String { isKorean ? "방금 확인" : "Checked just now" }
  var usageLegendAction: String { isKorean ? "막대 읽는 법" : "How to read these bars" }
  var usageLegendFill: String { isKorean ? "채움은 지금까지 쓴 양이에요." : "Filled — spent so far." }
  var usageLegendElapsed: String {
    isKorean
      ? "세로선은 회차가 지난 정도예요. 채움이 이보다 앞서면 과소비예요."
      : "Tick — how far the window's clock has run. Fill past it means overspending."
  }
  var usageLegendProjection: String {
    isKorean
      ? "빗금은 이 속도로 리셋 전에 없어질 몫이에요."
      : "Hatched — what this pace consumes before the reset."
  }
  var usagePrivacyNote: String {
    isKorean
      ? "이 Console의 격리된 CLI 계정으로 사용량을 조회해요. 요청은 각 공급자에게만 가고, 그 외에는 이 기기 밖으로 나가지 않아요."
      : "Reads usage with the isolated CLI accounts in this Console. Requests go only to each provider; nothing else leaves this machine."
  }
  var usageClaudeConsentLabel: String {
    isKorean ? "선택한 Claude 계정의 사용량 조회 허용" : "Allow Fleet to check usage for the selected Claude account"
  }
  var usageClaudeMigrationPending: String {
    isKorean
      ? "이전 사용량 연결 설정을 옮기지 못했어요. 해당 설정을 복구하고 Console을 다시 시작한 뒤 연결해 주세요."
      : "Your previous usage connection settings could not be migrated. Repair those settings and restart Console before connecting."
  }
  var usageClaudeConsentFailed: String {
    isKorean ? "Claude 사용량 조회 설정을 저장하지 못했어요. 다시 시도하세요." : "Could not save the Claude usage preference. Try again."
  }
  var usageAccountsNone: String { isKorean ? "사용할 계정을 선택하세요." : "Select an account to use." }
  var usageBudgetSet: String { isKorean ? "예산 설정" : "Set budget" }
  var usageBudgetLabel: String { isKorean ? "예산 (USD)" : "Budget (USD)" }
  var usageBudgetSave: String { isKorean ? "저장" : "Save" }
  var usageBudgetCancel: String { isKorean ? "취소" : "Cancel" }
  var usageBudgetRemove: String { isKorean ? "지우기" : "Remove" }
  var usageBudgetInvalid: String {
    isKorean ? "0보다 큰 예산을 넣어 주세요. 예: 20, 20.50" : "Enter a budget greater than 0, like 20 or 20.50."
  }
  var usageBudgetResetNote: String {
    isKorean ? "저장하거나 지우면 누적 지출을 0부터 다시 세요." : "Saving or removing the budget restarts the spend count from zero."
  }
  var usageBudgetFailed: String {
    isKorean ? "예산을 저장하지 못했어요. 다시 해 주세요." : "Couldn't save the budget. Try again."
  }
  var usageBlockBalance: String {
    isKorean
      ? "Anthropic이 마지막 요청을 거절했어요: API 크레딧이 소진됐어요. Claude Console에서 크레딧을 충전해 주세요."
      : "Anthropic rejected the last request: the API credit is used up. Add credits in the Claude Console."
  }
  var usageBlockSpendLimit: String {
    isKorean
      ? "Anthropic이 마지막 요청을 거절했어요: 이 키의 지출 한도에 닿았어요."
      : "Anthropic rejected the last request: this key reached its spend limit."
  }
  var usageBlockRateLimit: String {
    isKorean
      ? "Anthropic이 마지막 요청을 거절했어요: 속도 한도에 닿았어요."
      : "Anthropic rejected the last request: a rate limit was reached."
  }
  var usageAntigravityAutoNote: String {
    isKorean
      ? "아직 조회하지 않았어요. 15분마다 자동으로 확인하며, 새로고침을 누르면 바로 확인해요."
      : "Not checked yet. Usage is checked every 15 minutes, or tap Refresh to check now."
  }

  func usageUpdatedMinutesAgo(_ minutes: Int) -> String {
    isKorean ? "\(minutes)분 전" : "\(minutes)m ago"
  }

  func usageAccountsCount(_ count: Int) -> String {
    if count == 1 { return isKorean ? "계정 1개" : "1 account" }
    return isKorean ? "계정 \(count)개" : "\(count) accounts"
  }

  func usageAccountFallback(_ tag: String) -> String {
    isKorean ? "계정 · \(tag)" : "Account \(tag)"
  }

  func usageExhaustsIn(_ countdown: String) -> String {
    isKorean ? "\(countdown) 후 소진" : "Out in \(countdown)"
  }

  func usagePace(_ pace: String) -> String {
    isKorean ? "회복 속도의 \(pace)배로 소진 중" : "\(pace)× the pace this window refills"
  }

  func usageResetCredits(_ count: Int) -> String {
    isKorean ? "리셋 크레딧 \(count)" : "Reset credits \(count)"
  }

  func usageResetCreditsExpiry(_ countdown: String) -> String {
    isKorean ? "다음 만료까지 \(countdown)" : "Next expires in \(countdown)"
  }

  func usageBudgetLeft(_ amount: String) -> String {
    isKorean ? "예산 잔액 \(amount)" : "\(amount) left in budget"
  }

  func usageBudgetOver(_ amount: String) -> String {
    isKorean ? "예산 초과 \(amount)" : "\(amount) over budget"
  }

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
  var modelsPoolUndo: String { isKorean ? "되돌리기" : "Undo" }
  var modelsFilterAll: String { isKorean ? "전체" : "All" }
  var modelsSearchPlaceholder: String { isKorean ? "모델·공급자 찾기" : "Search models and providers" }
  var modelsSearchEmpty: String { isKorean ? "조건에 맞는 모델이 없어요." : "No matching models." }
  var modelsRosterFallbackNotice: String {
    isKorean
      ? "라우팅 풀 설정을 불러오지 못해 사용 가능한 모델 목록만 읽기 전용으로 표시해요."
      : "Couldn't load routing pool settings. Showing available launch models read-only."
  }
  var modelsReadOnlyBanner: String {
    isKorean
      ? "읽기 전용 세션이에요. 모델 풀과 공급자 연결은 변경할 수 없어요."
      : "Read-only session. Routing pool and provider connections cannot be changed."
  }

  func modelsHeaderSummary(pool: Int, usable: Int) -> String {
    isKorean ? "풀 \(pool) · 사용 가능 \(usable)" : "Pool \(pool) · Usable \(usable)"
  }

  func modelsPoolRemovedToast(_ name: String) -> String {
    isKorean ? "\(name) 모델을 풀에서 뺐어요." : "Removed \(name) from the pool."
  }

  // MARK: - Models Sub-Screens (Provider Connections, CLI Runtimes, Compact Timing)

  var modelsProvidersTitle: String { isKorean ? "공급자 연결" : "Provider connections" }
  var modelsProvidersNote: String {
    isKorean
      ? "로그인한 공급자의 모델만 풀에 담을 수 있어요. 계정이나 공급자를 바꾸면 다음 턴부터 새 CLI 세션을 시작해요."
      : "Only models from signed-in providers can go into the pool. Changing accounts starts a new CLI session on the next turn."
  }
  var modelsProvidersSignedIn: String { isKorean ? "연결됨" : "Connected" }
  var modelsProvidersSignedOut: String { isKorean ? "연결 안 됨" : "Not connected" }
  var modelsProvidersSignIn: String { isKorean ? "로그인" : "Sign in" }
  var modelsProvidersSignInAgain: String { isKorean ? "다시 로그인" : "Sign in again" }
  var modelsProvidersAddAccount: String { isKorean ? "계정 추가" : "Add account" }
  var modelsProvidersSignOut: String { isKorean ? "연결 해제" : "Sign out" }
  var modelsProvidersWorking: String { isKorean ? "처리 중…" : "Working…" }
  var modelsProvidersVerifying: String { isKorean ? "확인 중…" : "Verifying…" }
  var modelsProvidersApiKeyPlaceholder: String { isKorean ? "Anthropic API 키" : "Anthropic API key" }
  var modelsProvidersApiKeyHint: String {
    isKorean
      ? "API 키는 기기에 저장하지 않고 콘솔로만 안전하게 전송해요."
      : "Your API key is sent directly to Console and never stored on this device."
  }
  var modelsProvidersApiKeySignOutTitle: String {
    isKorean ? "Anthropic API 키를 삭제할까요?" : "Remove Anthropic API key?"
  }
  var modelsProvidersApiKeySignOutMessage: String {
    isKorean
      ? "삭제하면 Anthropic API 모델을 사용할 수 없어요."
      : "Anthropic API models will become unavailable until you add a key again."
  }
  var modelsProvidersCodexLogoutTitle: String {
    isKorean ? "Codex 계정 연결을 해제할까요?" : "Disconnect Codex account?"
  }
  var modelsProvidersCodexLogoutMessage: String {
    isKorean
      ? "다른 계정으로 자동 전환되지 않아요."
      : "No other account will be selected automatically."
  }
  var modelsProvidersLocalOnly: String {
    isKorean
      ? "이 작업은 콘솔이 실행 중인 컴퓨터의 로컬 콘솔에서만 관리할 수 있어요."
      : "Manage this locally in the Console running on the host computer."
  }
  var modelsProvidersClaudeLogoutLocalOnly: String {
    isKorean
      ? "Claude 로그아웃은 로컬 콘솔에서만 할 수 있어요."
      : "Claude sign-out is available only in the local Console."
  }
  var modelsProvidersLoginStarting: String { isKorean ? "로그인을 준비하는 중…" : "Preparing sign-in…" }
  var modelsProvidersLoginOpenPage: String { isKorean ? "로그인 페이지 열기" : "Open sign-in page" }
  var modelsProvidersLoginCancel: String { isKorean ? "취소" : "Cancel" }
  var modelsProvidersLoginRetry: String { isKorean ? "다시 시도" : "Try again" }
  var modelsProvidersLoginCodeLabel: String { isKorean ? "확인 코드" : "Code" }
  var modelsProvidersLoginPendingConfirm: String {
    isKorean ? "시스템 브라우저에서 로그인 페이지를 열고 이 코드가 보이는지 확인한 뒤 승인해 주세요." : "Open the sign-in page in your browser, confirm this code, then approve."
  }
  var modelsProvidersLoginPendingEnter: String {
    isKorean ? "시스템 브라우저에서 로그인 페이지를 열고 이 코드를 입력한 뒤 승인해 주세요." : "Open the sign-in page in your browser, enter this code, then approve."
  }
  var modelsProvidersLoginPendingApprove: String {
    isKorean ? "시스템 브라우저에서 로그인 페이지를 열고 승인해 주세요." : "Open the sign-in page in your browser and approve."
  }
  var modelsProvidersLoginPasteHint: String {
    isKorean ? "승인 후 브라우저에 표시된 코드를 여기에 붙여 넣으세요." : "After approving, paste the code shown in the browser here."
  }
  var modelsProvidersLoginPastePlaceholder: String { isKorean ? "인증 코드 붙여넣기" : "Paste verification code" }
  var modelsProvidersLoginPasteSubmit: String { isKorean ? "확인" : "Confirm" }
  var modelsProvidersLoginPasteInvalid: String {
    isKorean ? "코드를 다시 확인해 주세요. 가운데 #까지 모두 붙여 넣어야 해요." : "Check the code again. Paste all of it, including the # in the middle."
  }
  var modelsProvidersLoginPasteFailed: String {
    isKorean ? "코드를 전송하지 못했어요. 다시 시도해 주세요." : "Could not submit the code. Try again."
  }
  var modelsProvidersLoginSignedIn: String { isKorean ? "로그인했어요." : "Signed in." }

  func modelsProvidersLoginWait(_ countdown: String) -> String {
    isKorean ? "승인을 기다리는 중 · \(countdown) 뒤 만료" : "Waiting for approval · expires in \(countdown)"
  }

  func modelsProvidersLoginFailure(_ reason: SettingsOAuthFailure) -> String {
    switch reason {
    case .denied:
      return isKorean ? "로그인이 거절됐어요. 다시 시도할 수 있어요." : "Sign-in was declined. You can try again."
    case .expired:
      return isKorean ? "승인하기 전에 로그인 시간이 만료됐어요. 다시 시작해 주세요." : "The sign-in expired before it was approved. Start again."
    case .duplicateAccount:
      return isKorean ? "이미 연결된 계정이에요. 목록에서 선택해 주세요." : "This account is already connected. Select it from the list."
    case .accountMismatch:
      return isKorean ? "기존 계정과 같은 업무 공간으로 다시 로그인해 주세요." : "Sign in with the original account and workspace."
    case .failed:
      return isKorean ? "로그인하지 못했어요. 잠시 뒤 다시 시도해 주세요." : "Couldn't sign in. Try again in a moment."
    }
  }

  func modelsProvidersConnectedCount(connected: Int, total: Int) -> String {
    isKorean ? "\(connected)/\(total) 연결" : "\(connected)/\(total) connected"
  }

  // CLI Runtimes
  var modelsRuntimesTitle: String { isKorean ? "CLI 런타임" : "CLI runtimes" }
  var modelsRuntimesNote: String {
    isKorean
      ? "Fleet은 공급자 모델을 각 공급자의 공식 CLI로 실행해요."
      : "Fleet runs each provider's models through its official CLI."
  }
  var modelsRuntimesRemoteNote: String {
    isKorean
      ? "설치와 업데이트는 이 서버의 로컬 콘솔에서 할 수 있어요. 아래 수동 명령을 복사해 터미널에서 실행할 수도 있어요."
      : "Install and update from this server's local Console. You can also copy the manual commands below."
  }
  var modelsRuntimesRecheck: String { isKorean ? "다시 확인" : "Check again" }
  var modelsRuntimesRechecking: String { isKorean ? "확인 중…" : "Checking…" }
  var modelsRuntimesLoading: String { isKorean ? "설치된 CLI를 확인하는 중…" : "Checking installed CLIs…" }
  var modelsRuntimesUnavailable: String {
    isKorean ? "이 서버의 CLI 런타임 정보를 읽지 못했어요." : "Couldn't read CLI runtimes from this server."
  }
  var modelsRuntimesCommands: String { isKorean ? "수동 명령" : "Manual commands" }
  var modelsRuntimesCommandInstall: String { isKorean ? "설치" : "Install" }
  var modelsRuntimesCommandUpdate: String { isKorean ? "업데이트" : "Update" }
  var modelsRuntimesCommandAltInstall: String { isKorean ? "다른 방법" : "Alternative" }
  var modelsRuntimesCopy: String { isKorean ? "복사" : "Copy" }
  var modelsRuntimesCopied: String { isKorean ? "복사됨" : "Copied" }

  func modelsRuntimesCheckedAt(_ formattedTime: String) -> String {
    isKorean ? "\(formattedTime) 확인" : "Checked \(formattedTime)"
  }

  func modelsRuntimesStatusLabel(_ status: String, hasLatest: Bool) -> String {
    switch status {
    case "installed":
      if !hasLatest { return isKorean ? "설치됨" : "Installed" }
      return isKorean ? "최신" : "Up to date"
    case "update_available":
      return isKorean ? "업데이트 가능" : "Update available"
    case "unsupported":
      return isKorean ? "최소 버전 미달" : "Below minimum version"
    case "missing":
      return isKorean ? "설치 안 됨" : "Not installed"
    default:
      return isKorean ? "확인 필요" : "Needs attention"
    }
  }

  func modelsRuntimeDisplayName(_ id: String) -> String {
    switch id {
    case "claude": return "Claude Code"
    case "codex": return "Codex CLI"
    case "antigravity": return "Antigravity CLI"
    default: return id
    }
  }

  // Compact Timing
  var modelsCompactTitle: String { isKorean ? "압축 시점" : "Compact timing" }
  var modelsCompactHelp: String {
    isKorean
      ? "자동 압축 시점이에요. 자동은 16K 토큰을 남기고, 나머지는 모델별 컨텍스트 창의 비율을 써요."
      : "Auto-compaction threshold: Auto reserves 16K tokens; other modes use a percentage of each model's context window."
  }
  var modelsCompactAuto: String { isKorean ? "자동" : "Auto" }
  var modelsCompactAutoDetail: String { isKorean ? "창 - 16K" : "Window - 16K" }
  var modelsCompactEarly: String { isKorean ? "일찍 (88%)" : "Early (88%)" }
  var modelsCompactLate: String { isKorean ? "늦게 (97%)" : "Late (97%)" }
  var modelsCompactCustom: String { isKorean ? "직접" : "Custom" }
  var modelsCompactPreviewModel: String { isKorean ? "미리보기 모델" : "Preview model" }
  var modelsCompactDefaultPreview: String { isKorean ? "기본 창 (500K)" : "Default window (500K)" }
  var modelsCompactAtLabel: String { isKorean ? "압축 시점" : "Compact at" }
  var modelsCompactRatioLabel: String { isKorean ? "이 창 대비" : "Of this window" }
  var modelsCompactWindowLabel: String { isKorean ? "카탈로그 창" : "Catalog window" }
  var modelsCompactCrowdWarning: String {
    isKorean
      ? "이 창에 거의 찼어요. 번역 경로 공급자는 Claude Code가 압축하기 전에 413을 낼 수 있어요."
      : "Crowding this window. Translated providers may return 413 before Claude Code compacts."
  }

  func modelsCompactLateBeforeAutoWarning(late: String, auto: String) -> String {
    isKorean
      ? "늦게는 창의 97%(\(late))에서 압축해요. 자동은 이 모델에서 \(auto)까지 기다려요."
      : "Late compacts at 97% of the window (\(late)). Auto would wait until \(auto) on this model."
  }

  func modelsCompactSummaryLabel(_ ceiling: SettingsCompactCeiling) -> String {
    switch ceiling {
    case .auto: return isKorean ? "자동" : "Auto"
    case .early: return isKorean ? "일찍 (88%)" : "Early (88%)"
    case .late: return isKorean ? "늦게 (97%)" : "Late (97%)"
    case .custom(let pct): return "\(pct)%"
    }
  }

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

  func releaseTab(_ tab: ReleaseTab, summary: Bool = false) -> String {
    switch tab {
    case .overview: return isKorean ? "개요" : "Overview"
    case .cli: return "Fleet CLI"
    case .console: return "Fleet Console"
    case .desktop: return "Fleet Desktop"
    case .mobile: return "Fleet Mobile"
    case .other: return isKorean ? "기타 업데이트" : "Other updates"
    case .all:
      if summary { return isKorean ? "제품 분류 이전 업데이트" : "Pre-product-grouping updates" }
      return isKorean ? "전체 업데이트" : "All updates"
    }
  }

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
        "PC에서 원격 연결을 켠 뒤 콘솔 관리에서 QR 코드를 스캔하거나 페어링 링크를 붙여넣으세요.",
        "읽기 전용 연결에서는 모니터링만 가능해요. 요청을 보내거나 업데이트하려면 전체 제어 링크로 연결하세요.",
        "기기 등록을 해제하려면 PC의 원격 연결 설정에서 기기를 삭제하세요.",
      ]
    }
    return [
      "Check your Commodore chats and active Objectives right from Home.",
      "Send a request to a Commodore to plan and run work.",
      "Respond to approvals and questions directly from the attention banner.",
      "Enable remote access on your PC, then scan the QR code or paste the pairing link in Console manager.",
      "Read-only access allows monitoring. Connect with a full control link to send requests or update the Console.",
      "To revoke device access, remove the device in remote access settings on the PC.",
    ]
  }
  var helpNote: String {
    isKorean
      ? "더 자세한 설정은 데스크톱 Console에서 함께 관리할 수 있어요."
      : "Additional Console preferences can also be managed from desktop Console."
  }

  // MARK: - Version & Updates

  var updateApply: String { isKorean ? "업데이트하고 다시 시작" : "Update and restart" }

  func updateConfirmation(wsl: Bool) -> String {
    let prompt = isKorean ? "이 Console을 업데이트하고 다시 시작할까요? 실행 중인 모든 세션이 종료돼요." : "Restart this Console to update it? All running sessions on it will end."
    let extra = isKorean ? "Windows Desktop이 Node도 함께 업데이트할 수 있어요." : "Windows Desktop may also update Node."
    return wsl ? prompt + " " + extra : prompt
  }

  func updateDetail(_ code: String) -> String {
    switch code {
    case "preparing", "awaiting-manager", "claimed":
      return isKorean ? "업데이트 준비 중" : "Preparing the update"
    case "downloading":
      return isKorean ? "업데이트 다운로드 중" : "Downloading the update"
    case "stopping":
      return isKorean ? "Console 정지" : "Stopping the console"
    case "installing", "starting":
      return isKorean ? "새 버전 설치·기동" : "Installing and starting the new version"
    case "verifying":
      return isKorean ? "실행 버전 확인 중" : "Verifying the running version"
    case "waiting":
      return isKorean ? "이 Console에 다시 연결하고 있어요." : "Waiting for this Console to reconnect."
    case "local_channel":
      return isKorean ? "로컬 개발 빌드는 Console에서 업데이트할 수 없어요." : "Local development builds are not updated from the console."
    case "monitoring_read_only":
      return isKorean ? "모니터링 전용이에요. 업데이트하려면 전체 접근이 필요해요." : "Monitoring only. Full access is required to update."
    case "unauthorized":
      return isKorean ? "다시 연결하거나 페어링한 뒤 확인하세요." : "Reconnect or pair again to check for updates."
    case "manager_unavailable":
      return isKorean ? "관리 Desktop에 연결할 수 없어요. 잠시 후 다시 확인하세요." : "Can’t reach the managing Desktop. Check again in a moment."
    case "manager_timeout":
      return isKorean ? "관리 Desktop이 시간 내에 요청을 수락하지 않았어요." : "The managing Desktop did not accept the update in time."
    case "manager_busy":
      return isKorean ? "관리 Desktop이 다른 작업 중이에요. 잠시 뒤 확인하세요." : "The managing Desktop is busy. Check again later."
    case "manager_lost":
      return isKorean ? "관리 Desktop과 연결이 끊겼어요. 해당 기기에서 상태를 확인하세요." : "Lost contact with the managing Desktop. Check the Console there."
    case "unverified_installation":
      return isKorean ? "설치 정보를 검증하지 못했어요. 관리 주체를 확인하세요." : "Could not verify this installation. Check its manager."
    case "shell_update_required", "managed_runtime_update_requires_relaunch":
      return isKorean ? "이 Console을 관리하는 Desktop을 먼저 업데이트하세요." : "Update the Desktop that manages this Console first."
    case "target_changed":
      return isKorean ? "대상 Console이나 업데이트 후보가 바뀌었어요. 다시 확인하세요." : "The Console or update offer changed. Check again before continuing."
    case "registry_unreachable":
      return isKorean ? "최신 릴리스를 조회하지 못했어요. 네트워크를 확인하고 다시 시도하세요." : "Could not check the latest release. Check the network and try again."
    case "update_already_in_progress":
      return isKorean ? "다른 업데이트가 이미 진행 중이에요." : "Another update is already in progress."
    case "invalid_update_response":
      return isKorean ? "업데이트 정보가 올바르지 않아요. 연결을 확인하고 다시 시도하세요." : "Invalid update information. Check the connection and try again."
    case "update_worker_unavailable":
      return isKorean ? "업데이트 실행기를 사용할 수 없어요. 호스트의 설치 상태를 확인하세요." : "The updater is unavailable. Check the installation on the host."
    case "network_error":
      return isKorean ? "Console에 닿지 못했어요. 연결을 확인하세요." : "Could not reach this Console. Check the connection."
    case "console_not_ready":
      return isKorean ? "Console이 아직 업데이트를 시작할 준비가 안 됐어요. 잠시 뒤 다시 시도해 주세요." : "The console is not ready to start an update. Try again shortly."
    case "download_failed":
      return isKorean ? "업데이트를 내려받지 못했어요. Console은 그대로 실행 중이니 다시 시도해 주세요." : "The update could not be downloaded. The console kept running. Please try again."
    case "checksum_mismatch":
      return isKorean ? "내려받은 파일이 게시된 체크섬과 달라서 설치하지 않았어요. 다시 시도해 주세요." : "The downloaded update did not match its published checksum, so nothing was installed. Try again."
    case "version_mismatch":
      return isKorean ? "실행 중인 버전이 요청한 버전과 달라요." : "The running version differs from the requested version."
    case "result_unconfirmed":
      return isKorean ? "결과를 확인하지 못했어요. 아직 설치 중일 수 있어요." : "The result is not confirmed. Installation may still be in progress."
    case "install_failed", "install-failed":
      return isKorean ? "설치에 실패했어요. 호스트에서 Console 상태를 확인하세요." : "Installation failed. Check the Console on its host."
    case "restart_failed", "new-console-not-started", "new-console-unhealthy":
      return isKorean ? "업데이트 후 Console이 정상적으로 시작되지 않았어요." : "The updated Console did not start normally."
    case "handoff_aborted", "handoff-aborted":
      return isKorean ? "업데이트 인계를 마치지 못했어요. 호스트에서 Console 상태를 확인하세요." : "The updater did not finish taking over. Check the Console on its host."
    case "preflight-failed":
      return isKorean ? "설치 전 검사에서 실패해 Console을 중단하지 않았어요." : "The installation check failed before this Console was asked to stop."
    case "preflight-timeout":
      return isKorean ? "Console 중지 요청 전에 설치 전 검사 시간이 초과됐어요." : "The installation check timed out before the Console was asked to stop."
    case "lifecycle-runtime-mismatch":
      return isKorean ? "업데이트 실행 환경을 검증하지 못해 새 버전을 설치하지 않았어요." : "The updater could not verify its runtime and did not install the release."
    case "worker-lost":
      return isKorean ? "업데이트 실행기가 결과를 남기지 않고 종료됐어요." : "The updater ended without recording the result."
    case "old-console-unverified":
      return isKorean ? "이전 Console 프로세스를 확인할 수 없어 설치하지 않았어요." : "The updater could not verify the old Console process and installed nothing."
    case "old-console-replaced":
      return isKorean ? "다른 프로세스가 Console 잠금을 사용하고 있어 설치하지 않았어요." : "Another process holds the Console lock. Nothing was installed."
    case "old-console-still-running", "old-console-kill-failed":
      return isKorean ? "이전 Console이 계속 실행 중이라 설치하지 않았어요." : "The previous Console was still running. Nothing was installed."
    case "unknown", "failed":
      return isKorean ? "업데이트에 실패했어요. 다시 확인하세요." : "The update failed. Check again."
    case "update_not_available": return upToDate
    default: return isKorean ? "업데이트 상태를 확인하지 못했어요. 다시 확인하세요." : "Could not verify the update. Check again."
    }
  }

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
    "models", "model", "roster", "provider", "claude", "codex", "antigravity", "anthropic",
    "pool", "routing", "priority", "effort", "speed", "cli", "runtime", "compact", "ceiling", "api key", "oauth",
    "모델", "로스터", "공급자", "연결", "풀", "라우팅", "우선순위", "강도", "속도", "런타임", "압축", "압축 시점",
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
      ? "사령관과 함께 제독을 켜요. 제독에게 요청을 보내 각 사령관에게 라우팅하고 작전 패널에서 진행과 확인을 모아 볼 수 있으며, 사령관과 직접 대화할 수도 있어요."
      : "Turns on Admiral alongside your Commodores. Message Admiral to route requests across Commodores and track progress in the operations panel, or message any Commodore directly."
  }

  static let experimentsKeywords: [String] = [
    "experiments", "experiment", "admiral", "beta", "preview", "labs",
    "실험", "실험 기능", "제독", "베타",
  ]
}
