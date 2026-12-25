package com.dotobokuri.fleet.nativeapp.settings

/**
 * Copy for the usage and model detail screens and their sub-screens. The wording is shared with the
 * iOS app's `SettingsStrings`, which follows Console's `quota` and `models` messages.
 */
internal class SettingsDetailStrings private constructor(language: ResolvedLanguage) {
  private val isKo = language == ResolvedLanguage.KO
  private fun pick(ko: String, en: String) = if (isKo) ko else en

  // ── Screen menus ──
  val menuLabel = pick("화면 메뉴", "Screen actions")
  val preferTitle = pick("먼저 쓸 공급자", "Preferred providers")
  val preferNone = pick("없음", "None")
  val preferNote = pick("고른 차례대로 먼저 써요.", "Used first, in the order you pick them.")
  val addState = pick("담지 않음", "Not in the pool")
  val addedState = pick("담김", "In the pool")
  val orderLabel = pick("순서", "Order")

  // ── Usage ──
  val legendAction = pick("막대 읽는 법", "How to read these bars")
  val legendFill = pick("채움은 지금까지 쓴 양이에요.", "Filled — spent so far.")
  val legendElapsed = pick(
    "세로선은 회차가 지난 정도예요. 채움이 이보다 앞서면 과소비예요.",
    "Tick — how far the window's clock has run. Fill past it means overspending.",
  )
  val legendProjection = pick(
    "빗금은 이 속도로 리셋 전에 없어질 몫이에요.",
    "Hatched — what this pace consumes before the reset.",
  )
  val privacyNote = pick(
    "이 Console의 격리된 CLI 계정으로 사용량을 조회해요. 요청은 각 공급자에게만 가고, 그 외에는 이 기기 밖으로 나가지 않아요.",
    "Reads usage with the isolated CLI accounts in this Console. Requests go only to each provider; nothing else leaves this machine.",
  )
  val claudeUsageLabel = pick("선택한 Claude 계정의 사용량 조회 허용", "Allow Fleet to check usage for the selected Claude account")
  val claudeUsageOff = pick("사용량 조회를 허용하면 한도가 여기에 보여요.", "Allow usage checks to see limits here.")
  val accountsNone = pick("사용할 계정을 선택하세요.", "Select an account to use.")
  val accountsRefreshing = pick("사용량 갱신 중…", "Refreshing usage…")
  val accountsShow = pick("계정 목록 펼치기", "Show accounts")
  val accountsHide = pick("계정 목록 접기", "Hide accounts")
  val accountsScope = pick(
    "진행 중인 턴은 기존 계정으로 마치고 다음 턴부터 선택한 계정으로 새 CLI 세션을 시작해요.",
    "Agents finish the current turn on the current account. The next turn starts a new CLI session on the selected account.",
  )
  val budgetSet = pick("예산 설정", "Set budget")
  val budgetLabel = pick("예산 (USD)", "Budget (USD)")
  val budgetResetNote = pick("저장하거나 지우면 누적 지출을 0부터 다시 세요.", "Saving or removing the budget restarts the spend count from zero.")
  val budgetSave = pick("저장", "Save")
  val budgetRemove = pick("지우기", "Remove")
  val antigravityUnqueried = pick(
    "아직 조회하지 않았어요. 15분마다 자동으로 확인하며, 새로고침을 누르면 바로 확인해요.",
    "Not checked yet. Usage is checked every 15 minutes, or tap Refresh to check now.",
  )
  val antigravityLoading = pick("Antigravity 사용량을 조회하는 중…", "Reading Antigravity usage…")
  val anthropicSignedOut = pick("Anthropic API 키가 아직 없어요. 공급자 연결에서 추가해 주세요.", "No Anthropic API key yet. Add one in Provider connections.")

  fun updatedAgo(minutes: Long): String = when {
    minutes < 1 -> pick("방금 갱신", "Updated just now")
    else -> pick("${minutes}분 전", "${minutes}m ago")
  }

  fun checkedAgo(minutes: Long): String = when {
    minutes < 1 -> pick("방금 확인", "Checked just now")
    else -> pick("${minutes}분 전", "${minutes}m ago")
  }

  fun accountsCount(count: Int) = pick("계정 ${count}개", if (count == 1) "1 account" else "$count accounts")
  fun accountFallback(tag: String) = pick("계정 · $tag", "Account $tag")
  fun exhaustsIn(countdown: String) = pick("$countdown 후 소진", "Out in $countdown")
  fun pace(ratio: String) = pick("회복 속도의 ${ratio}배로 소진 중", "$ratio× the pace this window refills")
  fun resetCredits(count: Int) = pick("리셋 크레딧 $count", "Reset credits $count")
  fun resetCreditsExpiry(countdown: String) = pick("다음 만료까지 $countdown", "Next expires in $countdown")
  fun budgetLeft(amount: String) = pick("예산 잔액 $amount", "$amount left in budget")
  fun budgetOver(amount: String) = pick("예산 초과 $amount", "$amount over budget")
  fun spend(spent: String, budget: String?) = if (budget != null) "$spent / $budget" else pick("$spent 사용", "$spent used")
  fun tlsFailed(provider: String, code: String) = pick(
    "$provider 인증서를 확인하지 못했어요 ($code). TLS 검사 프록시가 원인인 경우가 많아요.",
    "Certificate verification failed for $provider ($code). A TLS-inspecting proxy is the usual cause.",
  )

  fun claudeUsageError(error: ClaudeUsageError, accountsChanged: String): String = when (error) {
    ClaudeUsageError.MIGRATION_PENDING -> pick(
      "이전 사용량 연결 설정을 옮기지 못했어요. 해당 설정을 복구하고 Console을 다시 시작한 뒤 연결해 주세요.",
      "Your previous usage connection settings could not be migrated. Repair those settings and restart Console before connecting.",
    )
    ClaudeUsageError.ACCOUNTS_CHANGED -> accountsChanged
    ClaudeUsageError.FAILED ->
      pick("Claude 사용량 조회 설정을 저장하지 못했어요. 다시 시도하세요.", "Could not save the Claude usage preference. Try again.")
  }

  fun budgetError(error: BudgetError): String = when (error) {
    BudgetError.INVALID -> pick("0보다 큰 예산을 넣어 주세요. 예: 20, 20.50", "Enter a budget greater than 0, like 20 or 20.50.")
    BudgetError.FAILED -> pick("예산을 저장하지 못했어요. 다시 해 주세요.", "Couldn't save the budget. Try again.")
  }

  fun block(reason: String): String? = when (reason) {
    "balance_depleted" -> pick(
      "Anthropic이 마지막 요청을 거절했어요: API 크레딧이 소진됐어요. Claude Console에서 크레딧을 충전해 주세요.",
      "Anthropic rejected the last request: the API credit is used up. Add credits in the Claude Console.",
    )
    "spend_limit" -> pick(
      "Anthropic이 마지막 요청을 거절했어요: 이 키의 지출 한도에 닿았어요.",
      "Anthropic rejected the last request: this key reached its spend limit.",
    )
    "rate_limited" -> pick(
      "Anthropic이 마지막 요청을 거절했어요: 속도 한도에 닿았어요.",
      "Anthropic rejected the last request: a rate limit was reached.",
    )
    else -> null
  }

  // ── Routing pool and catalog ──
  val undo = pick("되돌리기", "Undo")
  val filterAll = pick("전체", "All")
  val searchPlaceholder = pick("모델·공급자 찾기", "Search models and providers")
  val searchEmpty = pick("조건에 맞는 모델이 없어요.", "No matching models.")
  val rosterFallback = pick(
    "라우팅 풀 설정을 불러오지 못해 사용 가능한 모델 목록만 읽기 전용으로 표시해요.",
    "Couldn't load routing pool settings. Showing available launch models read-only.",
  )
  val readOnlyBanner = pick(
    "읽기 전용 세션이에요. 모델 풀과 공급자 연결은 변경할 수 없어요.",
    "Read-only session. Routing pool and provider connections cannot be changed.",
  )
  val openProviders = pick("공급자 연결 열기", "Open provider connections")
  val routingPoolResting = pick("쉬는 중", "Resting")

  fun removed(name: String) = pick("$name 모델을 풀에서 뺐어요.", "Removed $name from the pool.")
  fun waiting(count: Int, providers: String) = pick("로그인 대기 모델 ${count}개 · $providers", "$count waiting for sign-in · $providers")

  // ── Provider connections ──
  val providersTitle = pick("공급자 연결", "Provider connections")
  val providersNote = pick(
    "로그인한 공급자의 모델만 풀에 담을 수 있어요. 계정이나 공급자를 바꾸면 다음 턴부터 새 CLI 세션을 시작해요.",
    "Only models from signed-in providers can go into the pool. Changing accounts starts a new CLI session on the next turn.",
  )
  val connected = pick("연결됨", "Connected")
  val disconnected = pick("연결 안 됨", "Not connected")
  val expired = pick("로그인 만료", "Sign-in expired")
  val checking = pick("확인 중", "Checking")
  val statusUnknown = pick("상태를 확인할 수 없어요", "Status unavailable")
  val signIn = pick("로그인", "Sign in")
  val signInAgain = pick("다시 로그인", "Sign in again")
  val addAccount = pick("계정 추가", "Add account")
  val signOut = pick("연결 해제", "Sign out")
  val verifying = pick("확인 중…", "Verifying…")
  val working = pick("처리 중…", "Working…")
  val apiKeyLabel = pick("Anthropic API 키", "Anthropic API key")
  val apiKeyHint = pick(
    "API 키는 기기에 저장하지 않고 콘솔로만 안전하게 전송해요.",
    "Your API key is sent directly to Console and never stored on this device.",
  )
  val apiKeyDelete = pick("키 삭제", "Remove key")
  val apiKeyDeleteTitle = pick("Anthropic API 키를 삭제할까요?", "Remove Anthropic API key?")
  val apiKeyDeleteBody = pick(
    "삭제하면 Anthropic API 모델을 사용할 수 없어요.",
    "Anthropic API models will become unavailable until you add a key again.",
  )
  val apiKeyStateFailed = pick("API 키 상태를 확인하지 못했어요.", "Couldn't check the API key status.")
  val codexLogoutTitle = pick("Codex 계정 연결을 해제할까요?", "Disconnect Codex account?")
  val codexLogoutBody = pick("다른 계정으로 자동 전환되지 않아요.", "No other account will be selected automatically.")
  val localOnly = pick(
    "이 작업은 콘솔이 실행 중인 컴퓨터의 로컬 콘솔에서만 관리할 수 있어요.",
    "Manage this locally in the Console running on the host computer.",
  )
  val claudeLogoutLocalOnly = pick("Claude 로그아웃은 로컬 콘솔에서만 할 수 있어요.", "Claude sign-out is available only in the local Console.")
  val loginStarting = pick("로그인을 준비하는 중…", "Preparing sign-in…")
  val loginOpenPage = pick("로그인 페이지 열기", "Open sign-in page")
  val loginRetry = pick("다시 시도", "Try again")
  val loginCode = pick("확인 코드", "Code")
  val loginPasteHint = pick("승인 후 브라우저에 표시된 코드를 여기에 붙여 넣으세요.", "After approving, paste the code shown in the browser here.")
  val loginPasteLabel = pick("인증 코드 붙여넣기", "Paste verification code")
  val loginPasteSubmit = pick("확인", "Confirm")
  val loginPasteAccepted = pick("코드를 보냈어요. 승인을 확인하고 있어요.", "Code sent. Checking the approval.")
  val loginSignedIn = pick("로그인했어요.", "Signed in.")
  val browserUnavailable = pick("브라우저를 열지 못했어요.", "Couldn't open a browser.")
  val close = pick("닫기", "Close")

  fun loginPrompt(login: SettingsLoginState.Pending): String = when {
    login.userCode.isBlank() ->
      pick("시스템 브라우저에서 로그인 페이지를 열고 승인해 주세요.", "Open the sign-in page in your browser and approve.")
    login.codeInUrl -> pick(
      "시스템 브라우저에서 로그인 페이지를 열고 이 코드가 보이는지 확인한 뒤 승인해 주세요.",
      "Open the sign-in page in your browser, confirm this code, then approve.",
    )
    else -> pick(
      "시스템 브라우저에서 로그인 페이지를 열고 이 코드를 입력한 뒤 승인해 주세요.",
      "Open the sign-in page in your browser, enter this code, then approve.",
    )
  }

  fun loginWait(countdown: String) = pick("승인을 기다리는 중 · $countdown 뒤 만료", "Waiting for approval · expires in $countdown")

  fun loginFailure(reason: SettingsLoginFailure, provider: String): String = when (reason) {
    SettingsLoginFailure.DENIED -> pick("로그인이 거절됐어요. 다시 시도할 수 있어요.", "Sign-in was declined. You can try again.")
    SettingsLoginFailure.EXPIRED ->
      pick("승인하기 전에 로그인 시간이 만료됐어요. 다시 시작해 주세요.", "The sign-in expired before it was approved. Start again.")
    SettingsLoginFailure.DUPLICATE_ACCOUNT ->
      pick("이미 연결된 계정이에요. 목록에서 선택해 주세요.", "This account is already connected. Select it from the list.")
    SettingsLoginFailure.ACCOUNT_MISMATCH ->
      pick("기존 계정과 같은 업무 공간으로 다시 로그인해 주세요.", "Sign in with the original account and workspace.")
    SettingsLoginFailure.ACCOUNTS_CHANGED ->
      pick("계정이 변경됐어요. 목록을 확인하고 다시 시도해 주세요.", "The account changed. Check the list and try again.")
    SettingsLoginFailure.CLI_MISSING ->
      pick("로그인하려면 콘솔 컴퓨터에 $provider CLI를 설치하세요.", "Install the $provider CLI on the Console computer to sign in.")
    SettingsLoginFailure.CLI_UNSUPPORTED ->
      pick("로그인하려면 콘솔 컴퓨터의 $provider CLI를 업데이트하세요.", "Update the $provider CLI on the Console computer to sign in.")
    SettingsLoginFailure.FAILED -> pick("로그인하지 못했어요. 잠시 뒤 다시 시도해 주세요.", "Couldn't sign in. Try again in a moment.")
  }

  fun pasteError(error: SettingsPasteError): String = when (error) {
    SettingsPasteError.INVALID ->
      pick("코드를 다시 확인해 주세요. 가운데 #까지 모두 붙여 넣어야 해요.", "Check the code again. Paste all of it, including the # in the middle.")
    SettingsPasteError.FAILED -> pick("코드를 전송하지 못했어요. 다시 시도해 주세요.", "Could not submit the code. Try again.")
  }

  fun apiKeyError(error: SettingsApiKeyError): String = when (error) {
    SettingsApiKeyError.REJECTED ->
      pick("Anthropic이 이 API 키를 거절했어요. 키를 확인하고 다시 시도해 주세요.", "Anthropic rejected the API key. Check the key and try again.")
    SettingsApiKeyError.FORBIDDEN -> pick("이 API 키에는 권한이 없어요. 키의 권한을 확인해 주세요.", "This API key is not allowed. Check its permissions.")
    SettingsApiKeyError.TIMEOUT -> pick("API 키 확인 시간이 초과됐어요. 다시 시도해 주세요.", "Checking the API key timed out. Try again.")
    SettingsApiKeyError.NETWORK ->
      pick("콘솔이 Anthropic에 연결하지 못했어요. 다시 시도해 주세요.", "Console could not reach Anthropic. Try again.")
    SettingsApiKeyError.PROVIDER ->
      pick("Anthropic이 오류를 돌려줬어요. 잠시 뒤 다시 시도해 주세요.", "Anthropic returned an error. Try again in a moment.")
    SettingsApiKeyError.FAILED -> pick("API 키를 저장하지 못했어요. 다시 시도해 주세요.", "Couldn't save the API key. Try again.")
    SettingsApiKeyError.DELETE_FAILED -> pick("API 키를 삭제하지 못했어요. 다시 시도해 주세요.", "Couldn't remove the API key. Try again.")
  }

  fun connectedCount(connected: Int, total: Int) = pick("$connected/$total 연결", "$connected/$total connected")

  // ── CLI runtimes ──
  val runtimesTitle = pick("CLI 런타임", "CLI runtimes")
  val runtimesNote = pick("Fleet은 공급자 모델을 각 공급자의 공식 CLI로 실행해요.", "Fleet runs each provider's models through its official CLI.")
  val runtimesRemote = pick(
    "설치와 업데이트는 이 서버의 로컬 콘솔에서 할 수 있어요. 아래 수동 명령을 복사해 터미널에서 실행할 수도 있어요.",
    "Install and update from this server's local Console. You can also copy the manual commands below.",
  )
  val runtimesRecheck = pick("다시 확인", "Check again")
  val runtimesRechecking = pick("확인 중…", "Checking…")
  val runtimesLoading = pick("설치된 CLI를 확인하는 중…", "Checking installed CLIs…")
  val runtimesUnavailable = pick("이 서버의 CLI 런타임 정보를 읽지 못했어요.", "Couldn't read CLI runtimes from this server.")
  val runtimesCommands = pick("수동 명령", "Manual commands")
  val copy = pick("복사", "Copy")
  val copied = pick("복사됨", "Copied")

  fun runtimesCheckedAt(time: String) = pick("$time 확인", "Checked $time")

  fun runtimeCommand(key: String): String = when (key) {
    "install" -> pick("설치", "Install")
    "update" -> pick("업데이트", "Update")
    else -> pick("다른 방법", "Alternative")
  }

  fun runtimeName(id: String): String = when (id) {
    "claude" -> "Claude Code"
    "codex" -> "Codex CLI"
    "antigravity" -> "Antigravity CLI"
    else -> id
  }

  fun runtimeStatus(runtime: SettingsCliRuntime): String = when (runtime.activePhase) {
    "starting" -> pick("준비 중", "Preparing")
    "downloading" -> pick("다운로드 중", "Downloading")
    "installing" -> pick("설치 중", "Installing")
    "verifying" -> pick("확인 중", "Verifying")
    else -> when (runtime.status) {
      "installed" -> if (runtime.latestVersion == null) pick("설치됨", "Installed") else pick("최신", "Up to date")
      "update_available" -> pick("업데이트 가능", "Update available")
      "unsupported" -> pick("최소 버전 미달", "Below minimum version")
      "missing" -> pick("설치 안 됨", "Not installed")
      else -> pick("상태 알 수 없음", "Unknown status")
    }
  }

  // ── Compact timing ──
  val compactTitle = pick("압축 시점", "Compact timing")
  val compactHelp = pick(
    "자동 압축 시점이에요. 자동은 16K 토큰을 남기고, 나머지는 모델별 컨텍스트 창의 비율을 써요.",
    "Auto-compaction threshold: Auto reserves 16K tokens; other modes use a percentage of each model's context window.",
  )
  val compactAuto = pick("자동", "Auto")
  val compactAutoDetail = pick("창 - 16K", "Window - 16K")
  val compactEarly = pick("일찍 (88%)", "Early (88%)")
  val compactLate = pick("늦게 (97%)", "Late (97%)")
  val compactCustom = pick("직접", "Custom")
  val compactPreviewModel = pick("미리보기 모델", "Preview model")
  val compactDefaultPreview = pick("기본 창 (500K)", "Default window (500K)")
  val compactAt = pick("압축 시점", "Compact at")
  val compactRatio = pick("이 창 대비", "Of this window")
  val compactWindow = pick("카탈로그 창", "Catalog window")
  val compactCrowded = pick(
    "이 창에 거의 찼어요. 번역 경로 공급자는 Claude Code가 압축하기 전에 413을 낼 수 있어요.",
    "Crowding this window. Translated providers may return 413 before Claude Code compacts.",
  )
  val compactSaveFailed = pick("압축 시점을 저장하지 못했어요. 다시 시도해 주세요.", "Couldn't save compact timing. Try again.")

  fun compactLateBeforeAuto(late: String, auto: String) = pick(
    "늦게는 창의 97%($late)에서 압축해요. 자동은 이 모델에서 ${auto}까지 기다려요.",
    "Late compacts at 97% of the window ($late). Auto would wait until $auto on this model.",
  )

  fun compactSummary(ceiling: CompactCeiling): String = when (ceiling) {
    CompactCeiling.Auto -> compactAuto
    CompactCeiling.Early -> compactEarly
    CompactCeiling.Late -> compactLate
    is CompactCeiling.Percent -> "${ceiling.value}%"
  }

  companion object {
    private val KOREAN = SettingsDetailStrings(ResolvedLanguage.KO)
    private val ENGLISH = SettingsDetailStrings(ResolvedLanguage.EN)

    fun forLanguage(language: ResolvedLanguage) = if (language == ResolvedLanguage.KO) KOREAN else ENGLISH
  }
}

internal val SettingsStrings.detail: SettingsDetailStrings
  get() = SettingsDetailStrings.forLanguage(language)
