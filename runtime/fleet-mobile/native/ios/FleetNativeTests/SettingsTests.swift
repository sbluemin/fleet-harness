import SwiftUI
import UIKit
import XCTest
@testable import FleetNative

private final class InMemoryAppearanceStorage: DeviceAppearanceStorage, @unchecked Sendable {
  private let lock = NSLock()
  private var values: [String: String] = [:]

  func string(forKey key: String) -> String? { lock.withLock { values[key] } }
  func set(_ value: String?, forKey key: String) {
    lock.withLock {
      if let value { values[key] = value } else { values.removeValue(forKey: key) }
    }
  }
  var keys: Set<String> { lock.withLock { Set(values.keys) } }
}

private final class StubDisplayTransport: DisplaySettingsTransportPort, @unchecked Sendable {
  private let lock = NSLock()
  private var getCount = 0
  private var putLog: [(consoleId: String, payload: DisplaySettingsMutationPayload)] = []
  private var getHandler: (@Sendable (SettingsBoundSession) async throws -> SettingsHTTPResponse)?
  private var putHandler: (@Sendable (SettingsBoundSession, DisplaySettingsMutationPayload) async throws -> SettingsHTTPResponse)?

  func setHandlers(
    get: (@Sendable (SettingsBoundSession) async throws -> SettingsHTTPResponse)? = nil,
    put: (@Sendable (SettingsBoundSession, DisplaySettingsMutationPayload) async throws -> SettingsHTTPResponse)? = nil
  ) {
    lock.withLock {
      if let get { self.getHandler = get }
      if let put { self.putHandler = put }
    }
  }

  var recordedGetCount: Int { lock.withLock { getCount } }
  var recordedPuts: [(consoleId: String, payload: DisplaySettingsMutationPayload)] { lock.withLock { putLog } }

  func fetchGlobalSettings(session: SettingsBoundSession) async throws -> SettingsHTTPResponse {
    let handler = lock.withLock { () -> (@Sendable (SettingsBoundSession) async throws -> SettingsHTTPResponse)? in
      getCount += 1
      return getHandler
    }
    guard let handler else {
      return SettingsHTTPResponse(status: 200, body: Data("{\"language\":\"ko\",\"lightMotion\":false}".utf8))
    }
    return try await handler(session)
  }

  func updateGlobalSettings(
    session: SettingsBoundSession,
    payload: DisplaySettingsMutationPayload
  ) async throws -> SettingsHTTPResponse {
    let handler = lock.withLock { () -> (@Sendable (SettingsBoundSession, DisplaySettingsMutationPayload) async throws -> SettingsHTTPResponse)? in
      putLog.append((session.identity.consoleId, payload))
      return putHandler
    }
    guard let handler else {
      return SettingsHTTPResponse(status: 200, body: Data("{\"state\":{\"language\":\"en\",\"lightMotion\":false}}".utf8))
    }
    return try await handler(session, payload)
  }
}

private final class OneShotGate: @unchecked Sendable {
  private let lock = NSLock()
  private var entered = false
  private let stream: AsyncStream<Void>
  private let continuation: AsyncStream<Void>.Continuation

  init() {
    let pair = AsyncStream<Void>.makeStream()
    self.stream = pair.stream
    self.continuation = pair.continuation
  }

  func waitFirstOnly() async {
    let shouldWait = lock.withLock { () -> Bool in
      if entered { return false }
      entered = true
      return true
    }
    guard shouldWait else { return }
    for await _ in stream { break }
  }

  func release() {
    continuation.finish()
  }
}

private final class StubExtrasTransport: SettingsConsoleExtrasTransportPort, @unchecked Sendable {
  private let lock = NSLock()
  private var summaryCalls: [Bool] = []
  private var antigravityCalls = 0
  private var selectCalls: [String] = []
  private var claudeSelectCalls: [String] = []
  private var connectCalls: [(provider: String, connected: Bool, accountId: String)] = []
  private var budgetCalls: [String?] = []
  private var agentSettingsGetCalls = 0
  private var agentSettingsPutBodies: [Data] = []
  private var rosterCalls: [String] = []
  private var anthropicPutCalls = 0
  private var anthropicDeleteCalls = 0
  private var summaryBody: Data = Data("{\"providers\":{}}".utf8)
  private var summaryHandler: (@Sendable (SettingsBoundSession, Bool) async throws -> SettingsHTTPResponse)?
  private var antigravityHandler: (@Sendable (SettingsBoundSession) async throws -> SettingsHTTPResponse)?
  private var connectHandler: (@Sendable (SettingsBoundSession, String, Bool, String) async throws -> SettingsHTTPResponse)?
  private var budgetHandler: (@Sendable (SettingsBoundSession, String?) async throws -> SettingsHTTPResponse)?
  private var selectHandler: (@Sendable (SettingsBoundSession, String) async throws -> SettingsHTTPResponse)?
  private var claudeSelectHandler: (@Sendable (SettingsBoundSession, String) async throws -> SettingsHTTPResponse)?
  private var codexLogoutHandler: (@Sendable (SettingsBoundSession, String) async throws -> SettingsHTTPResponse)?
  private var oauthStartHandler: (@Sendable (SettingsBoundSession, SettingsOAuthProvider, SettingsOAuthIntent?) async throws -> SettingsHTTPResponse)?
  private var oauthStatusHandler: (@Sendable (SettingsBoundSession, SettingsOAuthProvider, String) async throws -> SettingsHTTPResponse)?
  private var oauthCancelHandler: (@Sendable (SettingsBoundSession, SettingsOAuthProvider, String) async throws -> SettingsHTTPResponse)?
  private var claudePasteHandler: (@Sendable (SettingsBoundSession, String, String) async throws -> SettingsHTTPResponse)?
  private var modelAuthGetHandler: (@Sendable (SettingsBoundSession) async throws -> SettingsHTTPResponse)?
  private var anthropicPutHandler: (@Sendable (SettingsBoundSession, String) async throws -> SettingsHTTPResponse)?
  private var anthropicDeleteHandler: (@Sendable (SettingsBoundSession) async throws -> SettingsHTTPResponse)?
  private var cliRuntimesHandler: (@Sendable (SettingsBoundSession, Bool) async throws -> SettingsHTTPResponse)?
  private var rosterHandler: (@Sendable (SettingsBoundSession, String) async throws -> SettingsHTTPResponse)?
  private var agentSettingsGetHandler: (@Sendable (SettingsBoundSession) async throws -> SettingsHTTPResponse)?
  private var agentSettingsPutHandler: (@Sendable (SettingsBoundSession, Data) async throws -> SettingsHTTPResponse)?

  func setSummaryBody(_ body: Data) {
    lock.withLock {
      self.summaryBody = body
      self.summaryHandler = nil
    }
  }

  func setHandlers(
    summary: (@Sendable (SettingsBoundSession, Bool) async throws -> SettingsHTTPResponse)? = nil,
    antigravity: (@Sendable (SettingsBoundSession) async throws -> SettingsHTTPResponse)? = nil,
    connect: (@Sendable (SettingsBoundSession, String, Bool, String) async throws -> SettingsHTTPResponse)? = nil,
    budget: (@Sendable (SettingsBoundSession, String?) async throws -> SettingsHTTPResponse)? = nil,
    select: (@Sendable (SettingsBoundSession, String) async throws -> SettingsHTTPResponse)? = nil,
    claudeSelect: (@Sendable (SettingsBoundSession, String) async throws -> SettingsHTTPResponse)? = nil,
    codexLogout: (@Sendable (SettingsBoundSession, String) async throws -> SettingsHTTPResponse)? = nil,
    oauthStart: (@Sendable (SettingsBoundSession, SettingsOAuthProvider, SettingsOAuthIntent?) async throws -> SettingsHTTPResponse)? = nil,
    oauthStatus: (@Sendable (SettingsBoundSession, SettingsOAuthProvider, String) async throws -> SettingsHTTPResponse)? = nil,
    oauthCancel: (@Sendable (SettingsBoundSession, SettingsOAuthProvider, String) async throws -> SettingsHTTPResponse)? = nil,
    claudePaste: (@Sendable (SettingsBoundSession, String, String) async throws -> SettingsHTTPResponse)? = nil,
    modelAuthGet: (@Sendable (SettingsBoundSession) async throws -> SettingsHTTPResponse)? = nil,
    anthropicPut: (@Sendable (SettingsBoundSession, String) async throws -> SettingsHTTPResponse)? = nil,
    anthropicDelete: (@Sendable (SettingsBoundSession) async throws -> SettingsHTTPResponse)? = nil,
    cliRuntimes: (@Sendable (SettingsBoundSession, Bool) async throws -> SettingsHTTPResponse)? = nil,
    roster: (@Sendable (SettingsBoundSession, String) async throws -> SettingsHTTPResponse)? = nil,
    agentSettingsGet: (@Sendable (SettingsBoundSession) async throws -> SettingsHTTPResponse)? = nil,
    agentSettingsPut: (@Sendable (SettingsBoundSession, Data) async throws -> SettingsHTTPResponse)? = nil
  ) {
    lock.withLock {
      if let summary { self.summaryHandler = summary }
      if let antigravity { self.antigravityHandler = antigravity }
      if let connect { self.connectHandler = connect }
      if let budget { self.budgetHandler = budget }
      if let select { self.selectHandler = select }
      if let claudeSelect { self.claudeSelectHandler = claudeSelect }
      if let codexLogout { self.codexLogoutHandler = codexLogout }
      if let oauthStart { self.oauthStartHandler = oauthStart }
      if let oauthStatus { self.oauthStatusHandler = oauthStatus }
      if let oauthCancel { self.oauthCancelHandler = oauthCancel }
      if let claudePaste { self.claudePasteHandler = claudePaste }
      if let modelAuthGet { self.modelAuthGetHandler = modelAuthGet }
      if let anthropicPut { self.anthropicPutHandler = anthropicPut }
      if let anthropicDelete { self.anthropicDeleteHandler = anthropicDelete }
      if let cliRuntimes { self.cliRuntimesHandler = cliRuntimes }
      if let roster { self.rosterHandler = roster }
      if let agentSettingsGet { self.agentSettingsGetHandler = agentSettingsGet }
      if let agentSettingsPut { self.agentSettingsPutHandler = agentSettingsPut }
    }
  }

  var recordedSummaryCalls: [Bool] { lock.withLock { summaryCalls } }
  var recordedAntigravityCalls: Int { lock.withLock { antigravityCalls } }
  var recordedSelectCalls: [String] { lock.withLock { selectCalls } }
  var recordedClaudeSelectCalls: [String] { lock.withLock { claudeSelectCalls } }
  var recordedConnectCalls: [(provider: String, connected: Bool, accountId: String)] { lock.withLock { connectCalls } }
  var recordedBudgetCalls: [String?] { lock.withLock { budgetCalls } }
  var recordedAgentSettingsGetCalls: Int { lock.withLock { agentSettingsGetCalls } }
  var recordedAgentSettingsPutBodies: [Data] { lock.withLock { agentSettingsPutBodies } }
  var recordedRosterCalls: [String] { lock.withLock { rosterCalls } }
  var recordedAnthropicPutCalls: Int { lock.withLock { anthropicPutCalls } }
  var recordedAnthropicDeleteCalls: Int { lock.withLock { anthropicDeleteCalls } }

  private let statusBody: Data

  init(statusBody: Data = Data("{}".utf8)) {
    self.statusBody = statusBody
  }

  func fetchConsoleStatus(session: SettingsBoundSession) async throws -> SettingsHTTPResponse {
    SettingsHTTPResponse(status: 200, body: statusBody)
  }

  func checkConsoleUpdates(session: SettingsBoundSession) async throws -> SettingsHTTPResponse {
    SettingsHTTPResponse(status: 200, body: Data("{}".utf8))
  }

  func fetchQuotaSummary(session: SettingsBoundSession, force: Bool) async throws -> SettingsHTTPResponse {
    let (handler, body) = lock.withLock { () -> ((@Sendable (SettingsBoundSession, Bool) async throws -> SettingsHTTPResponse)?, Data) in
      summaryCalls.append(force)
      return (summaryHandler, summaryBody)
    }
    guard let handler else {
      return SettingsHTTPResponse(status: 200, body: body)
    }
    return try await handler(session, force)
  }

  func refreshAntigravityQuota(session: SettingsBoundSession) async throws -> SettingsHTTPResponse {
    let handler = lock.withLock { () -> (@Sendable (SettingsBoundSession) async throws -> SettingsHTTPResponse)? in
      antigravityCalls += 1
      return antigravityHandler
    }
    guard let handler else {
      return SettingsHTTPResponse(status: 200, body: Data("{}".utf8))
    }
    return try await handler(session)
  }

  func connectQuota(
    session: SettingsBoundSession,
    provider: String,
    connected: Bool,
    accountId: String
  ) async throws -> SettingsHTTPResponse {
    let handler = lock.withLock { () -> (@Sendable (SettingsBoundSession, String, Bool, String) async throws -> SettingsHTTPResponse)? in
      connectCalls.append((provider, connected, accountId))
      return connectHandler
    }
    guard let handler else {
      return SettingsHTTPResponse(status: 200, body: Data("{\"providers\":{\"claude\":{\"status\":\"ok\",\"windows\":[]}}}".utf8))
    }
    return try await handler(session, provider, connected, accountId)
  }

  func saveAnthropicBudget(session: SettingsBoundSession, usd: String?) async throws -> SettingsHTTPResponse {
    let handler = lock.withLock { () -> (@Sendable (SettingsBoundSession, String?) async throws -> SettingsHTTPResponse)? in
      budgetCalls.append(usd)
      return budgetHandler
    }
    guard let handler else {
      return SettingsHTTPResponse(status: 200, body: Data("{\"providers\":{}}".utf8))
    }
    return try await handler(session, usd)
  }

  func selectCodexAccount(session: SettingsBoundSession, accountId: String) async throws -> SettingsHTTPResponse {
    let handler = lock.withLock { () -> (@Sendable (SettingsBoundSession, String) async throws -> SettingsHTTPResponse)? in
      selectCalls.append(accountId)
      return selectHandler
    }
    guard let handler else {
      return SettingsHTTPResponse(status: 500, body: Data("{\"error\":\"unconfigured\"}".utf8))
    }
    return try await handler(session, accountId)
  }

  func selectClaudeAccount(session: SettingsBoundSession, accountId: String) async throws -> SettingsHTTPResponse {
    let handler = lock.withLock { () -> (@Sendable (SettingsBoundSession, String) async throws -> SettingsHTTPResponse)? in
      claudeSelectCalls.append(accountId)
      return claudeSelectHandler
    }
    guard let handler else {
      return SettingsHTTPResponse(status: 500, body: Data("{\"error\":\"unconfigured\"}".utf8))
    }
    return try await handler(session, accountId)
  }

  func logoutCodexAccount(session: SettingsBoundSession, accountId: String) async throws -> SettingsHTTPResponse {
    let handler = lock.withLock { codexLogoutHandler }
    guard let handler else {
      return SettingsHTTPResponse(status: 500, body: Data("{\"error\":\"unconfigured\"}".utf8))
    }
    return try await handler(session, accountId)
  }

  func startOAuthLogin(
    session: SettingsBoundSession,
    provider: SettingsOAuthProvider,
    intent: SettingsOAuthIntent?
  ) async throws -> SettingsHTTPResponse {
    let handler = lock.withLock { oauthStartHandler }
    guard let handler else {
      return SettingsHTTPResponse(status: 500, body: Data("{\"error\":\"unconfigured\"}".utf8))
    }
    return try await handler(session, provider, intent)
  }

  func pollOAuthLoginStatus(
    session: SettingsBoundSession,
    provider: SettingsOAuthProvider,
    loginId: String
  ) async throws -> SettingsHTTPResponse {
    let handler = lock.withLock { oauthStatusHandler }
    guard let handler else {
      return SettingsHTTPResponse(status: 200, body: Data("{\"state\":\"pending\"}".utf8))
    }
    return try await handler(session, provider, loginId)
  }

  func cancelOAuthLogin(
    session: SettingsBoundSession,
    provider: SettingsOAuthProvider,
    loginId: String
  ) async throws -> SettingsHTTPResponse {
    let handler = lock.withLock { oauthCancelHandler }
    guard let handler else {
      return SettingsHTTPResponse(status: 200, body: Data("{}".utf8))
    }
    return try await handler(session, provider, loginId)
  }

  func pasteClaudeLoginCode(
    session: SettingsBoundSession,
    loginId: String,
    code: String
  ) async throws -> SettingsHTTPResponse {
    let handler = lock.withLock { claudePasteHandler }
    guard let handler else {
      return SettingsHTTPResponse(status: 200, body: Data("{}".utf8))
    }
    return try await handler(session, loginId, code)
  }

  func fetchModelAuthState(session: SettingsBoundSession) async throws -> SettingsHTTPResponse {
    let handler = lock.withLock { modelAuthGetHandler }
    guard let handler else {
      return SettingsHTTPResponse(status: 200, body: Data("{\"providers\":[{\"provider\":\"anthropic\",\"displayName\":\"Anthropic\",\"signedIn\":false}]}".utf8))
    }
    return try await handler(session)
  }

  func putAnthropicApiKey(session: SettingsBoundSession, apiKey: String) async throws -> SettingsHTTPResponse {
    let handler = lock.withLock { () -> (@Sendable (SettingsBoundSession, String) async throws -> SettingsHTTPResponse)? in
      anthropicPutCalls += 1
      return anthropicPutHandler
    }
    guard let handler else {
      return SettingsHTTPResponse(status: 200, body: Data("{\"state\":{\"providers\":[{\"provider\":\"anthropic\",\"displayName\":\"Anthropic\",\"signedIn\":true}]}}".utf8))
    }
    return try await handler(session, apiKey)
  }

  func deleteAnthropicApiKey(session: SettingsBoundSession) async throws -> SettingsHTTPResponse {
    let handler = lock.withLock { () -> (@Sendable (SettingsBoundSession) async throws -> SettingsHTTPResponse)? in
      anthropicDeleteCalls += 1
      return anthropicDeleteHandler
    }
    guard let handler else {
      return SettingsHTTPResponse(status: 200, body: Data("{\"state\":{\"providers\":[{\"provider\":\"anthropic\",\"displayName\":\"Anthropic\",\"signedIn\":false}]}}".utf8))
    }
    return try await handler(session)
  }

  func fetchCliRuntimes(session: SettingsBoundSession, refresh: Bool) async throws -> SettingsHTTPResponse {
    let handler = lock.withLock { cliRuntimesHandler }
    guard let handler else {
      return SettingsHTTPResponse(status: 200, body: Data("{\"platform\":\"darwin\",\"canManage\":false,\"checkedAt\":1700000000000,\"runtimes\":[]}".utf8))
    }
    return try await handler(session, refresh)
  }

  func fetchModelRoster(session: SettingsBoundSession, target: String) async throws -> SettingsHTTPResponse {
    let handler = lock.withLock { () -> (@Sendable (SettingsBoundSession, String) async throws -> SettingsHTTPResponse)? in
      rosterCalls.append(target)
      return rosterHandler
    }
    guard let handler else {
      return SettingsHTTPResponse(status: 200, body: Data("{\"roster\":[]}".utf8))
    }
    return try await handler(session, target)
  }

  func fetchAgentSettings(session: SettingsBoundSession) async throws -> SettingsHTTPResponse {
    let handler = lock.withLock { () -> (@Sendable (SettingsBoundSession) async throws -> SettingsHTTPResponse)? in
      agentSettingsGetCalls += 1
      return agentSettingsGetHandler
    }
    guard let handler else {
      return SettingsHTTPResponse(status: 200, body: Data("{\"modelPool\":null,\"modelCatalog\":{\"providers\":[]},\"modelLogin\":{}}".utf8))
    }
    return try await handler(session)
  }

  func updateAgentSettings(session: SettingsBoundSession, body: Data) async throws -> SettingsHTTPResponse {
    let handler = lock.withLock { () -> (@Sendable (SettingsBoundSession, Data) async throws -> SettingsHTTPResponse)? in
      agentSettingsPutBodies.append(body)
      return agentSettingsPutHandler
    }
    guard let handler else {
      return SettingsHTTPResponse(status: 500, body: Data("{\"error\":\"unconfigured\"}".utf8))
    }
    return try await handler(session, body)
  }

  func fetchReleaseNotes(session: SettingsBoundSession, locale: String) async throws -> SettingsHTTPResponse {
    SettingsHTTPResponse(status: 200, body: Data("{\"notes\":[]}".utf8))
  }
}

@MainActor
final class SettingsTests: XCTestCase {
  private func makeSession(
    consoleId: String,
    account: String = "red",
    session: String = "s1",
    generation: UInt64 = 1,
    access: SettingsAccessGrade = .full,
    valid: Bool = true
  ) -> SettingsBoundSession {
    SettingsBoundSession(
      identity: SettingsSessionIdentity(
        consoleId: consoleId,
        accountKey: account,
        sessionKey: session,
        generation: generation,
        accessGrade: access
      ),
      isValid: { valid }
    )
  }

  func testDisplayOwnerNeverFallsBackToActiveWhenHomeRegisteredOrUndetermined() async {
    let transport = StubDisplayTransport()
    let store = DisplaySettingsStore(transport: transport)
    let activeB = makeSession(consoleId: "B", access: .full, valid: true)
    let homeAMonitoring = makeSession(consoleId: "A", access: .monitoring, valid: true)
    let homeAOffline = makeSession(consoleId: "A", access: .full, valid: false)

    // Undetermined home registration -> blocked before port
    store.syncOwner(homeRegistration: .undetermined, homeSession: nil, activeSession: activeB)
    await store.load()
    let w1 = await store.setLanguage(.en)
    XCTAssertFalse(w1)

    // Registered home handle missing -> blocked before port
    store.syncOwner(homeRegistration: .registered(homeConsoleId: "A"), homeSession: nil, activeSession: activeB)
    await store.load()
    let w2 = await store.setLanguage(.en)
    XCTAssertFalse(w2)

    // Registered home offline -> blocked before port
    store.syncOwner(homeRegistration: .registered(homeConsoleId: "A"), homeSession: homeAOffline, activeSession: activeB)
    await store.load()
    let w3 = await store.setLanguage(.en)
    XCTAssertFalse(w3)

    // Registered home monitoring -> BOTH GET and PUT blocked before port
    store.syncOwner(homeRegistration: .registered(homeConsoleId: "A"), homeSession: homeAMonitoring, activeSession: activeB)
    await store.load()
    let w4 = await store.setLanguage(.en)
    XCTAssertFalse(w4)

    XCTAssertEqual(transport.recordedGetCount, 0)
    XCTAssertTrue(transport.recordedPuts.isEmpty)

    // Unregistered home -> falls back to active B
    store.syncOwner(homeRegistration: .unregistered, homeSession: nil, activeSession: activeB)
    await store.load()
    let w5 = await store.setLanguage(.en)
    XCTAssertTrue(w5)
    XCTAssertEqual(transport.recordedGetCount, 1)
    XCTAssertEqual(transport.recordedPuts.map(\.consoleId), ["B"])
  }

  func testDeviceAppearancePersistsOnlyColorAndFontWithoutServerWrites() {
    let storage = InMemoryAppearanceStorage()
    let store = DeviceAppearanceStore(storage: storage)
    XCTAssertEqual(store.snapshot, .default)

    store.setColorMode(.dark)
    store.setFontScale(.large)

    XCTAssertEqual(storage.keys, [DeviceAppearanceStorageKey.colorMode, DeviceAppearanceStorageKey.fontScale])
    let reloaded = DeviceAppearanceStore(storage: storage)
    XCTAssertEqual(reloaded.colorMode, .dark)
    XCTAssertEqual(reloaded.fontScale, .large)
  }

  func testHomeRowFollowsStoredPreferenceAndSystemTextSize() {
    let storage = InMemoryAppearanceStorage()
    let settings = SettingsSessionEnvironment(appearanceStorage: storage)
    let room = TaskForceSummary(id: "room", name: "진행 상황을 공유하는 대화방", topic: "최근 대화",
                                members: [], createdAt: 0, lastSeq: 0, judging: [], preview: nil)
    func intrinsicWidth(_ size: DynamicTypeSize) -> CGFloat {
      let row = TaskForceHomeRow(room: room, avatarBook: [:], now: Date(timeIntervalSince1970: 1)) { _ in }
        .fixedSize()
        .fleetDisplayEnvironment(SettingsSessionEnvironment(appearanceStorage: storage))
        .dynamicTypeSize(size)
      return UIHostingController(rootView: row).sizeThatFits(in: CGSize(width: 2000, height: 1000)).width
    }

    let standard = intrinsicWidth(.large)
    settings.appearanceStore.setFontScale(.small)
    XCTAssertLessThan(intrinsicWidth(.large), standard)
    settings.appearanceStore.setFontScale(.large)
    let enlarged = intrinsicWidth(.large)
    XCTAssertGreaterThan(enlarged, standard)
    XCTAssertGreaterThan(intrinsicWidth(.accessibility5), enlarged)
  }

  func testComposerUpdatesTextSizeOnceAndPreservesDraftSelection() async throws {
    let settings = SettingsSessionEnvironment(appearanceStorage: InMemoryAppearanceStorage())
    let draft = String(repeating: "안녕하세요, 작업 중인 초안입니다.\n", count: 20)
    let session = ConsoleSessionHandle(
      activeConsoleId: "test", accountKey: "account", sessionKey: "login", accessGrade: .full,
      endpoint: ConsoleEndpoint(origin: "https://test.invalid", hostname: "test.invalid", port: 443,
                                label: "test", fingerprint: ""),
      client: PinnedHTTPClient(), onUnauthorized: { _ in })
    let model = CommodoreConversationViewModel(
      scopeKey: .init(consoleKey: "test", accountKey: "account", commodoreId: "a"), sessionKey: "login",
      commodoreName: "a", canSend: true, isActive: false,
      transcript: { _, _ in throw CancellationError() }, sendMessage: { _, _ in throw CancellationError() },
      eventHub: session.conversationEvents, store: ConversationMemoryStore())
    model.draftText = draft
    let context = ConversationHostContext(session: session, commodoreId: "a")
    let attachments = AttachmentComposerStore()
    let state = ReferenceEditorState()
    func composer(_ size: DynamicTypeSize) -> some View {
      ConversationComposerView(
        viewModel: model, host: context, attachments: attachments, editor: state,
        accent: .init(tone: nil, dark: false), showHistory: true,
        catalog: .init(ownerId: "a", roster: [], objectives: [:]), avatarBook: [:],
        onRetryChoice: { _, _ in }
      )
      .fleetDisplayEnvironment(settings)
      .dynamicTypeSize(size)
      .frame(width: 320)
      .fixedSize(horizontal: false, vertical: true)
    }
    func editor(in view: UIView) -> UITextView? {
      if let input = view as? UITextView { return input }
      for child in view.subviews {
        if let input = editor(in: child) { return input }
      }
      return nil
    }
    func drainMainQueueTurn() async {
      await withCheckedContinuation { continuation in
        DispatchQueue.main.async { continuation.resume() }
      }
    }
    func waitForLayoutSettlement(
      in host: UIViewController,
      input: UITextView,
      expectedPointSize: CGFloat,
      label: String,
      maxTurns: Int = 8,
      file: StaticString = #filePath,
      line: UInt = #line
    ) async {
      var previousHeight: CGFloat?
      var stableTurns = 0
      for _ in 0..<maxTurns {
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        await drainMainQueueTurn()
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        let fontReady = input.font.map { abs($0.pointSize - expectedPointSize) <= 0.01 } ?? false
        let currentHeight = input.bounds.height
        if fontReady && currentHeight > 0 {
          if let previousHeight, abs(currentHeight - previousHeight) <= 0.5 {
            stableTurns += 1
            if stableTurns >= 1 { return }
          } else {
            stableTurns = 0
          }
          previousHeight = currentHeight
        } else {
          previousHeight = nil
          stableTurns = 0
        }
      }
      XCTFail(
        "Composer layout did not settle for \(label) within \(maxTurns) main-queue turns (font=\(input.font?.pointSize ?? -1), expected=\(expectedPointSize), boundsHeight=\(input.bounds.height))",
        file: file,
        line: line
      )
    }

    let host = UIHostingController(rootView: composer(.large))
    let window: UIWindow
    if let scene = UIApplication.shared.connectedScenes.first(where: { $0 is UIWindowScene }) as? UIWindowScene {
      window = UIWindow(windowScene: scene)
    } else {
      window = UIWindow(frame: CGRect(x: 0, y: 0, width: 320, height: 240))
    }
    window.windowLevel = .normal - 1
    window.rootViewController = host
    window.isHidden = false
    defer {
      window.isHidden = true
      window.rootViewController = nil
    }
    host.view.setNeedsLayout()
    host.view.layoutIfNeeded()
    let input = try XCTUnwrap(editor(in: host.view))
    let initialTraits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(DynamicTypeSize.large))
    let initialSystem = UIFont.preferredFont(forTextStyle: .body, compatibleWith: initialTraits)
    await waitForLayoutSettlement(
      in: host, input: input,
      expectedPointSize: initialSystem.pointSize,
      label: "initial"
    )

    let selection = NSRange(location: 42, length: 3)
    input.selectedRange = selection
    input.layoutIfNeeded()
    input.setContentOffset(CGPoint(x: 0, y: 24), animated: false)
    let initialOffset = input.contentOffset.y
    XCTAssertGreaterThan(initialOffset, 0)
    func check(_ scale: SettingsFontScale, _ size: DynamicTypeSize, factor: CGFloat) async throws {
      settings.appearanceStore.setFontScale(scale)
      host.rootView = composer(size)
      let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(size))
      let system = UIFont.preferredFont(forTextStyle: .body, compatibleWith: traits)
      let expectedPointSize = system.pointSize * factor
      await waitForLayoutSettlement(
        in: host, input: input,
        expectedPointSize: expectedPointSize,
        label: "\(scale)/\(size)"
      )
      XCTAssertTrue(editor(in: host.view) === input)
      XCTAssertEqual(try XCTUnwrap(input.font).pointSize, expectedPointSize, accuracy: 0.01)
      XCTAssertEqual(input.text, draft)
      XCTAssertEqual(input.selectedRange, selection)
      XCTAssertTrue(input.isScrollEnabled)
      XCTAssertGreaterThanOrEqual(input.contentSize.height - input.bounds.height, 24)
      XCTAssertEqual(input.contentOffset.y, initialOffset, accuracy: 1)
    }
    try await check(.large, .large, factor: 1.15)
    try await check(.small, .large, factor: 0.9)
    try await check(.large, .accessibility5, factor: 1.15)
    try await check(.default, .large, factor: 1)
  }

  func testLegacyMotionReadOnlyAndPartialRollbackRetry() async {
    let transport = StubDisplayTransport()
    transport.setHandlers(
      get: { _ in
        SettingsHTTPResponse(status: 200, body: Data("{\"language\":\"ko\",\"reduceMotion\":false,\"calmAvatars\":true}".utf8))
      },
      put: { _, payload in
        if case .language = payload {
          return SettingsHTTPResponse(status: 503, body: Data("{\"error\":\"busy\"}".utf8))
        }
        return SettingsHTTPResponse(status: 200, body: Data("{\"state\":{\"language\":\"ko\",\"lightMotion\":false}}".utf8))
      }
    )

    let store = DisplaySettingsStore(transport: transport)
    store.syncOwner(homeRegistration: .unregistered, homeSession: nil, activeSession: makeSession(consoleId: "A"))
    await store.load()

    XCTAssertEqual(store.appLightMotion, true)
    XCTAssertFalse(store.canWrite(.lightMotion))
    XCTAssertTrue(store.isLightMotionUnsupportedByServer)
    let motionWrite = await store.setLightMotion(false)
    XCTAssertFalse(motionWrite)

    let langFail = await store.setLanguage(.en)
    XCTAssertFalse(langFail)
    XCTAssertEqual(store.state?.language, .ko)
    XCTAssertNotNil(store.fieldErrors[.language])

    transport.setHandlers(put: { _, _ in
      SettingsHTTPResponse(status: 200, body: Data("{\"state\":{\"language\":\"en\",\"lightMotion\":false}}".utf8))
    })
    let retryOk = await store.retry(.language)
    XCTAssertTrue(retryOk)
    XCTAssertEqual(store.state?.language, .en)
    XCTAssertNil(store.fieldErrors[.language])
  }

  func testNavigationRegistrationAndBackStackBoundaries() {
    let coordinator = SettingsCoordinator(layoutMode: .phone, sessionGeneration: 1, accessGrade: .full)
    let usage = SettingsRegisteredSection(
      id: "quota:usage",
      group: .use,
      title: "Usage",
      handler: .detail(phoneBody: { _ in SettingsSectionBodyView(EmptyView()) })
    )
    let hiddenNoBody = SettingsRegisteredSection(
      id: "commodore:models",
      group: .featured,
      title: "Models",
      handler: .detail(phoneBody: nil, splitBody: nil)
    )
    coordinator.syncRegistration(
      rootRegistered: true,
      sections: [usage, hiddenNoBody],
      sessionGeneration: 1,
      accessGrade: .full
    )

    XCTAssertTrue(coordinator.isSectionAvailable("quota:usage"))
    XCTAssertFalse(coordinator.isSectionAvailable("commodore:models"))
    XCTAssertFalse(coordinator.openSection("commodore:models", expectedGeneration: 1))

    let origin = SettingsReturnOrigin(id: "more", tabId: "more", visitGeneration: 1)
    XCTAssertTrue(coordinator.openSection("quota:usage", from: origin, expectedGeneration: 1))
    XCTAssertTrue(coordinator.openedDirectDetail)
    coordinator.pushSubScreen(SettingsSubScreen(id: "sub", title: "Sub"))
    XCTAssertEqual(coordinator.handleBack(), .poppedSubScreen(restoredScrollAnchorId: nil))
    XCTAssertTrue(coordinator.openedDirectDetail)
    XCTAssertEqual(coordinator.handleBack(), .exitedToOrigin(origin))
    XCTAssertFalse(coordinator.isOpen)
    XCTAssertFalse(coordinator.openedDirectDetail)
    XCTAssertNil(coordinator.activeSectionId)
    XCTAssertEqual(coordinator.handleBack(), .noop)

    // Opening from the Settings list returns to the list before exiting to origin.
    XCTAssertTrue(coordinator.openRoot(from: origin, expectedGeneration: 1))
    XCTAssertFalse(coordinator.openedDirectDetail)
    XCTAssertTrue(coordinator.openSection("quota:usage", expectedGeneration: 1))
    XCTAssertFalse(coordinator.openedDirectDetail)
    XCTAssertEqual(
      coordinator.handleBack(),
      .returnedToList(restoredSearchQuery: "", restoredScrollAnchorId: nil, restoredFocusId: nil)
    )
    XCTAssertTrue(coordinator.isOpen)
    XCTAssertEqual(coordinator.handleBack(), .exitedToOrigin(origin))
    XCTAssertEqual(coordinator.handleBack(), .noop)

    // Root navigation and session changes clear the direct-entry flag.
    XCTAssertTrue(coordinator.openSection("quota:usage", from: origin, expectedGeneration: 1))
    XCTAssertTrue(coordinator.openRoot(expectedGeneration: 1))
    XCTAssertFalse(coordinator.openedDirectDetail)
    XCTAssertEqual(coordinator.handleBack(), .exitedToOrigin(origin))
    XCTAssertTrue(coordinator.openSection("quota:usage", from: origin, expectedGeneration: 1))
    coordinator.syncRegistration(
      rootRegistered: true,
      sections: [usage],
      sessionGeneration: 2,
      accessGrade: .full
    )
    XCTAssertFalse(coordinator.openedDirectDetail)
    XCTAssertNil(coordinator.activeSectionId)
  }

  /// Only confirmed server choices persist. A rejected optimistic write must not change the next launch.
  func testUnifiedAppLanguagePersistsOnlyConfirmedPreference() async {
    FleetAppLanguage.resetForTesting()
    defer { FleetAppLanguage.resetForTesting() }

    let transport = StubDisplayTransport()
    transport.setHandlers(
      get: { _ in
        SettingsHTTPResponse(status: 200, body: Data("{\"language\":\"ko\",\"lightMotion\":false}".utf8))
      },
      put: { _, _ in
        SettingsHTTPResponse(status: 500, body: Data("{\"error\":\"server_error\"}".utf8))
      }
    )

    let store = DisplaySettingsStore(transport: transport)
    store.syncOwner(homeRegistration: .unregistered, homeSession: nil, activeSession: makeSession(consoleId: "c1"))
    await store.load()

    XCTAssertEqual(FleetAppLanguage.persistedConfirmedPreference, .ko)
    XCTAssertTrue(ConnectionStrings.current.isKorean)

    // Failed optimistic save to .en must NOT persist .en.
    let failed = await store.setLanguage(.en)
    XCTAssertFalse(failed)
    XCTAssertEqual(FleetAppLanguage.persistedConfirmedPreference, .ko)
    XCTAssertTrue(ConnectionStrings.current.isKorean)

    // Confirmed save to .en updates persisted preference and unified strings.
    transport.setHandlers(put: { _, _ in
      SettingsHTTPResponse(status: 200, body: Data("{\"state\":{\"language\":\"en\",\"lightMotion\":false}}".utf8))
    })
    let ok = await store.setLanguage(.en)
    XCTAssertTrue(ok)
    XCTAssertEqual(FleetAppLanguage.persistedConfirmedPreference, .en)
    XCTAssertFalse(ConnectionStrings.current.isKorean)
  }

  private func codexSummaryData(
    selectedId: String?,
    rows: [(id: String, status: String, pct: Int?)] = [("a", "ok", 10), ("b", "ok", 25)],
    revalidating: Bool = false
  ) -> Data {
    let selectedJSON = selectedId.map { "\"\($0)\"" } ?? "null"
    let rowsJSON = rows.map { row in
      let windows = row.pct.map { "[{\"id\":\"session\",\"usedPercent\":\($0)}]" } ?? "[]"
      return "{\"id\":\"\(row.id)\",\"shortTag\":\"\(row.id)\",\"quota\":{\"status\":\"\(row.status)\",\"windows\":\(windows)}}"
    }.joined(separator: ",")
    let extra = revalidating ? ",\"revalidating\":true" : ""
    return Data(
      "{\"providers\":{\"codex\":{\"status\":\"ok\",\"windows\":[]}},\"codexAccounts\":{\"selectedId\":\(selectedJSON),\"rows\":[\(rowsJSON)]}\(extra)}"
        .utf8
    )
  }

  private func waitUntil(_ condition: () -> Bool) async -> Bool {
    for _ in 0..<200 {
      if condition() { return true }
      try? await Task.sleep(nanoseconds: 1_000_000)
    }
    return condition()
  }

  func testCodexAccountSelectionRevalidatesAndEnforcesGuards() async {
    let transport = StubExtrasTransport()
    let rows: [(String, String, Int?)] = [
      ("a", "ok", 10), ("b", "ok", 25),
      ("c1", "expired", nil), ("c2", "signed_out", nil), ("c3", "not_connected", nil),
    ]
    let revalidatedBody = codexSummaryData(selectedId: "b", rows: [("a", "ok", 10), ("b", "ok", 42)])
    transport.setSummaryBody(codexSummaryData(selectedId: "a", rows: rows))

    let store = ConsoleExtrasStore(transport: transport)
    store.syncSession(makeSession(consoleId: "c1"))
    await store.loadQuotaSummary()
    XCTAssertEqual(store.quotaSummary?.codexSelectedId, "a")

    // Already selected and all 3 login-required statuses are blocked before transport.
    for blockedId in ["a", "c1", "c2", "c3"] {
      await store.selectCodexAccount(id: blockedId)
    }
    XCTAssertTrue(transport.recordedSelectCalls.isEmpty)

    // Hold POST open on first entry only so duplicate regressions never deadlock.
    let selectGate = OneShotGate()
    defer { selectGate.release() }
    let selectBody = codexSummaryData(selectedId: "b", revalidating: true)
    transport.setHandlers(select: { _, _ in
      await selectGate.waitFirstOnly()
      return SettingsHTTPResponse(status: 200, body: selectBody)
    })

    transport.setSummaryBody(revalidatedBody)
    let selectTask = Task { await store.selectCodexAccount(id: "b") }
    guard await waitUntil({ transport.recordedSelectCalls == ["b"] }) else {
      XCTFail("selectCodexAccount did not reach transport")
      selectGate.release()
      await selectTask.value
      return
    }
    XCTAssertEqual(store.codexSelectingAccountId, "b")

    await store.selectCodexAccount(id: "b")
    await store.loadQuotaSummary(force: true)
    await store.refreshAntigravityQuota()
    XCTAssertEqual(transport.recordedSelectCalls, ["b"])
    XCTAssertEqual(transport.recordedSummaryCalls, [false])
    XCTAssertEqual(transport.recordedAntigravityCalls, 0)

    selectGate.release()
    await selectTask.value

    XCTAssertNil(store.codexSelectingAccountId)
    XCTAssertNil(store.codexSelectError)
    XCTAssertEqual(store.quotaSummary?.codexSelectedId, "b")
    XCTAssertEqual(transport.recordedSummaryCalls, [false, false])
    XCTAssertEqual(store.quotaSummary?.codexAccounts.first(where: { $0.id == "b" })?.quota.windows.first?.usedPercent, 42)

    // Selection is blocked while Antigravity refresh or manual summary refresh is in flight.
    let agyGate = OneShotGate()
    defer { agyGate.release() }
    transport.setHandlers(antigravity: { _ in
      await agyGate.waitFirstOnly()
      return SettingsHTTPResponse(status: 200, body: Data("{}".utf8))
    })
    let agyTask = Task { await store.refreshAntigravityQuota() }
    guard await waitUntil({ transport.recordedAntigravityCalls == 1 }) else {
      XCTFail("refreshAntigravityQuota did not reach transport")
      agyGate.release()
      await agyTask.value
      return
    }
    XCTAssertTrue(store.antigravityRefreshing)
    await store.selectCodexAccount(id: "a")
    XCTAssertEqual(transport.recordedSelectCalls, ["b"])
    agyGate.release()
    await agyTask.value

    let refreshGate = OneShotGate()
    defer { refreshGate.release() }
    transport.setHandlers(summary: { _, _ in
      await refreshGate.waitFirstOnly()
      return SettingsHTTPResponse(status: 200, body: revalidatedBody)
    })
    let refreshTask = Task { await store.loadQuotaSummary(force: true) }
    guard await waitUntil({ transport.recordedSummaryCalls.count == 4 }) else {
      XCTFail("loadQuotaSummary did not reach transport")
      refreshGate.release()
      await refreshTask.value
      return
    }
    XCTAssertTrue(store.quotaLoading)
    await store.selectCodexAccount(id: "a")
    XCTAssertEqual(transport.recordedSelectCalls, ["b"])
    refreshGate.release()
    await refreshTask.value
  }

  func testCodexAccountSelectionFailureClassifiesErrorsAndKeepsErrorWhenAccountsDisappear() async {
    let transport = StubExtrasTransport()
    let initialBody = codexSummaryData(selectedId: "a")
    let emptyAccountsBody = codexSummaryData(selectedId: nil, rows: [])
    transport.setSummaryBody(initialBody)

    let store = ConsoleExtrasStore(transport: transport)
    store.syncSession(makeSession(consoleId: "c1"))
    await store.loadQuotaSummary()

    transport.setHandlers(select: { _, _ in
      SettingsHTTPResponse(status: 409, body: Data("{\"error\":\"account_conflict\"}".utf8))
    })
    await store.selectCodexAccount(id: "b")
    XCTAssertEqual(store.codexSelectError, .accountsChanged)
    XCTAssertEqual(transport.recordedSummaryCalls.count, 2)

    transport.setSummaryBody(emptyAccountsBody)
    transport.setHandlers(select: { _, _ in
      SettingsHTTPResponse(status: 404, body: Data("{\"error\":\"account_not_found\"}".utf8))
    })
    await store.selectCodexAccount(id: "b")
    XCTAssertEqual(store.codexSelectError, .accountsChanged)
    XCTAssertTrue(store.quotaSummary?.codexAccounts.isEmpty == true)
    XCTAssertEqual(transport.recordedSummaryCalls.count, 3)

    transport.setSummaryBody(initialBody)
    await store.loadQuotaSummary(force: true)
    XCTAssertNil(store.codexSelectError)

    transport.setHandlers(select: { _, _ in
      SettingsHTTPResponse(status: 500, body: Data("{\"error\":\"server_error\"}".utf8))
    })
    await store.selectCodexAccount(id: "b")
    XCTAssertEqual(store.codexSelectError, .failed)
    XCTAssertEqual(transport.recordedSummaryCalls.count, 5)
  }

  func testAgentSettingsCodecDecodesAndEncodesSingleKeyModelPool() throws {
    let rawJSON = """
    {
      "modelPool": {
        "models": [
          {"id": "claude--opus-1m", "efforts": ["low", "medium", "high"], "fast": true},
          {"id": "codex--gpt-6.2-sol", "speed": "ultrafast"}
        ],
        "providerPriority": ["codex", "claude", "codex"]
      },
      "modelCatalog": {
        "providers": [
          {
            "id": "codex",
            "models": [
              {"id": "codex--gpt-6.2-sol", "name": "GPT-6.2 Sol", "fast": true, "ultrafast": true, "effort": {"levels": ["low", "medium", "high"]}}
            ]
          },
          {
            "id": "claude",
            "models": [
              {"id": "claude--opus-1m", "name": "Opus 1M", "contextWindow": 1000000, "fast": true, "ultrafast": false, "effort": {"levels": ["low", "medium", "high", "xhigh", "max"]}}
            ]
          }
        ]
      },
      "modelLogin": {"claude": "ok", "codex": "signed_out", "antigravity": null}
    }
    """
    let decoded = try SettingsConsoleExtrasCodec.decodeAgentSettings(status: 200, body: Data(rawJSON.utf8))
    XCTAssertEqual(decoded.catalogProviders.map(\.id), ["claude", "codex"])
    XCTAssertEqual(decoded.modelPool.providerPriority, ["codex", "claude"])
    XCTAssertEqual(decoded.modelPool.models.count, 2)
    XCTAssertEqual(decoded.modelPool.models[0].speed, .fast)
    XCTAssertEqual(decoded.modelPool.models[0].efforts, ["low", "medium", "high"])
    XCTAssertEqual(decoded.modelPool.models[1].speed, .ultrafast)
    XCTAssertNil(decoded.modelPool.models[1].efforts)
    XCTAssertEqual(decoded.modelLogin["codex"] ?? nil, "signed_out")
    XCTAssertNil(decoded.modelLogin["antigravity"] ?? nil)

    let catalog = decoded.catalogModelMap
    let pool = SettingsModelPoolState(
      models: [
        SettingsModelPoolEntry(id: "claude--opus-1m", efforts: ["low", "medium", "high", "xhigh", "max"], speed: .ultrafast),
        SettingsModelPoolEntry(id: "codex--gpt-6.2-sol", efforts: [], speed: .standard),
      ],
      providerPriority: ["claude"]
    )
    let encoded = try SettingsConsoleExtrasCodec.encodeModelPoolUpdate(pool, catalog: catalog)
    let root = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
    XCTAssertEqual(Set(root.keys), ["modelPool"])
    let poolObj = try XCTUnwrap(root["modelPool"] as? [String: Any])
    XCTAssertEqual(poolObj["providerPriority"] as? [String], ["claude"])
    let models = try XCTUnwrap(poolObj["models"] as? [[String: Any]])
    XCTAssertEqual(models.count, 2)
    // Full ladder efforts omitted, unsupported ultrafast omitted, legacy `fast` never emitted.
    XCTAssertEqual(models[0]["id"] as? String, "claude--opus-1m")
    XCTAssertNil(models[0]["efforts"])
    XCTAssertNil(models[0]["speed"])
    XCTAssertNil(models[0]["fast"])
    // Empty selection preserves base efforts (no opt-ins); standard speed omitted.
    XCTAssertEqual(models[1]["id"] as? String, "codex--gpt-6.2-sol")
    XCTAssertEqual(models[1]["efforts"] as? [String], ["low", "medium"])
    XCTAssertNil(models[1]["speed"])
    XCTAssertNil(models[1]["fast"])

    // Model with no effort ladder omits `efforts` even when `efforts` is empty.
    let noEffortCatalog: [String: SettingsModelCatalogModel] = [
      "antigravity--gemini": SettingsModelCatalogModel(
        id: "antigravity--gemini", name: "Gemini", contextWindow: nil,
        fast: false, ultrafast: false, description: nil, effortLevels: []
      ),
    ]
    let noEffortData = try SettingsConsoleExtrasCodec.encodeModelPoolUpdate(
      SettingsModelPoolState(models: [SettingsModelPoolEntry(id: "antigravity--gemini", efforts: [], speed: nil)], providerPriority: []),
      catalog: noEffortCatalog
    )
    let noEffortRoot = try XCTUnwrap(JSONSerialization.jsonObject(with: noEffortData) as? [String: Any])
    let noEffortModels = try XCTUnwrap((noEffortRoot["modelPool"] as? [String: Any])?["models"] as? [[String: Any]])
    XCTAssertNil(noEffortModels[0]["efforts"])

    // Empty pool encodes `models: []`, never `modelPool: null`.
    let emptyData = try SettingsConsoleExtrasCodec.encodeModelPoolUpdate(.empty, catalog: catalog)
    let emptyRoot = try XCTUnwrap(JSONSerialization.jsonObject(with: emptyData) as? [String: Any])
    let emptyPool = try XCTUnwrap(emptyRoot["modelPool"] as? [String: Any])
    XCTAssertEqual((emptyPool["models"] as? [Any])?.count, 0)
    XCTAssertEqual(emptyPool["providerPriority"] as? [String], [])

    // `modelPool: null` in GET decodes as empty pool.
    let nullPoolJSON = #"{"modelPool":null,"modelCatalog":{"providers":[]},"modelLogin":{}}"#
    let nullDecoded = try SettingsConsoleExtrasCodec.decodeAgentSettings(status: 200, body: Data(nullPoolJSON.utf8))
    XCTAssertEqual(nullDecoded.modelPool, .empty)
  }

  func testRoutingPoolMutationsEnforceEffortSpeedPriorityOrderAndVisibility() {
    XCTAssertTrue(SettingsRoutingPoolRules.isProviderVisible(status: nil, provider: "codex"))
    XCTAssertTrue(SettingsRoutingPoolRules.isProviderVisible(status: "ok", provider: "codex"))
    XCTAssertFalse(SettingsRoutingPoolRules.isProviderVisible(status: "signed_out", provider: "claude"))
    XCTAssertFalse(SettingsRoutingPoolRules.isProviderVisible(status: "not_connected", provider: "codex"))
    XCTAssertTrue(SettingsRoutingPoolRules.isProviderVisible(status: "not_connected", provider: "claude"))

    let opus = SettingsModelCatalogModel(
      id: "claude--opus-1m", name: "Opus", contextWindow: 1_000_000, fast: true, ultrafast: false,
      description: nil, effortLevels: ["low", "medium", "high", "xhigh", "max"]
    )
    let sonnet = SettingsModelCatalogModel(
      id: "claude--sonnet-1m", name: "Sonnet", contextWindow: 1_000_000, fast: false, ultrafast: false,
      description: nil, effortLevels: ["low", "medium", "high"]
    )
    let sol = SettingsModelCatalogModel(
      id: "codex--gpt-6.2-sol", name: "Sol", contextWindow: nil, fast: true, ultrafast: true,
      description: nil, effortLevels: ["low", "medium", "high"]
    )
    let providers = [
      opus.id: "claude",
      sonnet.id: "claude",
      sol.id: "codex",
    ]

    var pool = SettingsModelPoolState.empty
    pool = SettingsRoutingPoolRules.addModel(pool, model: opus)
    // Duplicate add is a no-op.
    XCTAssertEqual(SettingsRoutingPoolRules.addModel(pool, model: opus), pool)
    // Defaults to up through high (omitted when ladder ends at high).
    XCTAssertEqual(pool.models[0].efforts, ["low", "medium", "high"])
    pool = SettingsRoutingPoolRules.addModel(pool, model: sol)
    pool = SettingsRoutingPoolRules.addModel(pool, model: sonnet)
    XCTAssertNil(pool.models[2].efforts)

    // Toggle opt-in efforts; base effort cannot be toggled off; full ladder collapses to nil.
    XCTAssertEqual(SettingsRoutingPoolRules.toggleEffort(pool, modelId: opus.id, level: "low", ladder: opus.effortLevels), pool)
    pool = SettingsRoutingPoolRules.toggleEffort(pool, modelId: opus.id, level: "xhigh", ladder: opus.effortLevels)
    XCTAssertEqual(pool.models[0].efforts, ["low", "medium", "high", "xhigh"])
    pool = SettingsRoutingPoolRules.toggleEffort(pool, modelId: opus.id, level: "max", ladder: opus.effortLevels)
    XCTAssertNil(pool.models[0].efforts)
    pool = SettingsRoutingPoolRules.toggleEffort(pool, modelId: opus.id, level: "max", ladder: opus.effortLevels)
    XCTAssertEqual(pool.models[0].efforts, ["low", "medium", "high", "xhigh"])

    // Speed respects model capabilities.
    XCTAssertEqual(SettingsRoutingPoolRules.setSpeed(pool, modelId: opus.id, speed: .ultrafast, model: opus), pool)
    pool = SettingsRoutingPoolRules.setSpeed(pool, modelId: opus.id, speed: .fast, model: opus)
    XCTAssertEqual(pool.models[0].speed, .fast)
    pool = SettingsRoutingPoolRules.setSpeed(pool, modelId: opus.id, speed: .standard, model: opus)
    XCTAssertNil(pool.models[0].speed)
    pool = SettingsRoutingPoolRules.setSpeed(pool, modelId: sol.id, speed: .ultrafast, model: sol)
    XCTAssertEqual(pool.models[1].speed, .ultrafast)

    // Move within provider swaps interleaved same-provider entries without moving codex.
    XCTAssertEqual(pool.models.map(\.id), [opus.id, sol.id, sonnet.id])
    pool = SettingsRoutingPoolRules.moveModelWithinProvider(pool, modelId: sonnet.id, direction: -1, catalogProviders: providers)
    XCTAssertEqual(pool.models.map(\.id), [sonnet.id, sol.id, opus.id])
    // Boundary move is a no-op.
    XCTAssertEqual(SettingsRoutingPoolRules.moveModelWithinProvider(pool, modelId: sonnet.id, direction: -1, catalogProviders: providers), pool)

    // Priority toggle and auto-removal when last model of provider is removed.
    pool = SettingsRoutingPoolRules.toggleProviderPriority(pool, providerId: "claude")
    pool = SettingsRoutingPoolRules.toggleProviderPriority(pool, providerId: "codex")
    XCTAssertEqual(pool.providerPriority, ["claude", "codex"])
    pool = SettingsRoutingPoolRules.removeModel(pool, modelId: sonnet.id, catalogProviders: providers)
    XCTAssertEqual(pool.providerPriority, ["claude", "codex"])
    pool = SettingsRoutingPoolRules.removeModel(pool, modelId: opus.id, catalogProviders: providers)
    XCTAssertEqual(pool.providerPriority, ["codex"])
    pool = SettingsRoutingPoolRules.toggleProviderPriority(pool, providerId: "codex")
    XCTAssertEqual(pool.providerPriority, [])
  }

  func testConsoleUpdateRequiresCurrentConsentAndVerifiesTheRestartAfterJoining() async throws {
    let server = UUID(), offer = UUID(), operation = UUID(), generation = UUID(), restarted = UUID()
    let policy = """
      {"installation":"desktop-wsl","manager":"ready","requiresHostRestartAck":true,
       "offerId":"\(offer)","operationId":null,"block":null}
      """
    let before = """
      {"name":"PC","version":"1.0.0","channel":"stable","updateAvailable":true,
       "latestVersion":"1.1.0","updatePolicy":\(policy)}
      """
    let identity = """
      "operationId":"\(operation)","generation":"\(generation)","serverId":"\(server)",
      "executor":"manager","fromVersion":"1.0.0","targetVersion":"1.1.0"
      """
    var posts = 0
    var polls = 0
    let send: ConsoleUpdateTransport = { call in
      switch call {
      case .contract:
        let version = polls == 0 ? "1.0.0" : "1.1.0"
        return SettingsHTTPResponse(status: 200, body: Data("""
          {"contract":{"major":2,"minor":2},"capabilities":["console-update-v1"],
           "server":{"id":"\(server)","version":"\(version)"}}
          """.utf8))
      case .apply:
        posts += 1
        let body = try XCTUnwrap(call.body())
        let fields = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        XCTAssertEqual(fields["offerId"] as? String, offer.uuidString.lowercased())
        XCTAssertNotNil(UUID(uuidString: fields["requestId"] as? String ?? ""))
        XCTAssertEqual(fields["acknowledgeHostRestart"] as? Bool, true)
        return SettingsHTTPResponse(status: 409, body: Data("""
          {"error":"update_already_in_progress","operation":{\(identity),"step":"stopping","revision":2,"stop":"requested"}}
          """.utf8))
      case .progress(let id):
        XCTAssertEqual(id, operation)
        polls += 1
        if polls == 1 { throw ConsoleClientError.unreachable }
        return SettingsHTTPResponse(status: 200, body: Data("""
          {"state":"completed","operation":{\(identity),"step":"completed","revision":3,"stop":"confirmed",
           "observedVersion":"1.1.0","observedGeneration":"\(restarted)"}}
          """.utf8))
      case .status:
        return SettingsHTTPResponse(status: 200, body: Data("""
          {"name":"PC","version":"1.1.0","channel":"stable","updateAvailable":false,"updatePolicy":\(policy)}
          """.utf8))
      default: throw ConsoleClientError.invalidRequest
      }
    }
    let store = ConsoleExtrasStore(transport: StubExtrasTransport(statusBody: Data(before.utf8)))
    store.syncSession(makeSession(consoleId: "pc"), updates: send)
    await store.loadConsoleStatus()
    let expired = try XCTUnwrap(store.updateOffer)
    store.syncSession(makeSession(consoleId: "pc", session: "new", generation: 2), updates: send)
    await store.loadConsoleStatus()
    store.applyUpdate(expired)
    XCTAssertEqual(store.updateState, .idle)
    let confirmed = try XCTUnwrap(store.updateOffer)
    store.applyUpdate(confirmed)
    store.applyUpdate(confirmed)
    guard await waitUntil({ store.updateState == .waiting }) else { return XCTFail("Expected reconnect wait") }
    XCTAssertNil(store.updateCheckError)
    for _ in 0..<60 where store.updateInFlight { try await Task.sleep(for: .milliseconds(50)) }
    XCTAssertEqual(posts, 1)
    XCTAssertEqual(store.updateState, .completed("1.1.0"))
    XCTAssertEqual(store.consoleStatus?.version, "1.1.0")
    XCTAssertFalse(store.effectiveUpdateAvailable)
  }

  func testUpdateCheckRevokesAnOfferBeforeRestartAndMonitoringCannotIssueRequests() async throws {
    let offer = UUID()
    let initial = """
      {"name":"PC","version":"1.0.0","channel":"stable","updateAvailable":true,"latestVersion":"1.1.0",
       "updatePolicy":{"installation":"desktop-home","manager":"ready","requiresHostRestartAck":true,
       "offerId":"\(offer)","operationId":null,"block":null}}
      """
    let store = ConsoleExtrasStore(transport: StubExtrasTransport(statusBody: Data(initial.utf8)))
    let send: ConsoleUpdateTransport = { call in
      guard case .check = call else {
        XCTFail("A blocked update must never start")
        throw ConsoleClientError.invalidRequest
      }
      return SettingsHTTPResponse(status: 200, body: Data("""
        {"updateAvailable":true,"latestVersion":"1.1.0","updatePolicy":{"installation":"desktop-home",
         "manager":"unavailable","requiresHostRestartAck":true,"offerId":"\(offer)",
         "operationId":null,"block":"manager_unavailable"}}
        """.utf8))
    }
    store.syncSession(makeSession(consoleId: "pc"), updates: send)
    await store.loadConsoleStatus()
    let expired = try XCTUnwrap(store.updateOffer)
    await store.checkForUpdates()
    XCTAssertEqual(store.updateBlock, "manager_unavailable")
    XCTAssertNil(store.updateOffer)
    store.applyUpdate(expired)
    XCTAssertEqual(store.updateState, .idle)
    store.syncSession(makeSession(consoleId: "pc", access: .monitoring)) { _ in
      XCTFail("Monitoring must not issue an update request")
      throw ConsoleClientError.monitoringAccessDenied
    }
    await store.checkForUpdates()
    store.applyUpdate(expired)
    XCTAssertNil(store.consoleStatus)
    XCTAssertEqual(store.updateBlock, "monitoring_read_only")
    XCTAssertEqual(store.updateState, .idle)
  }

  func testLostApplyResponseRecoversByRequestWithoutTrustingAnUnverifiedCompletion() async throws {
    let server = UUID(), offer = UUID(), generation = UUID()
    let policy = ConsoleUpdatePolicy(offerId: offer, requiresHostRestartAck: true, block: nil,
                                     operationId: nil, installation: "standalone", manager: "not-required")
    let confirmed = ConsoleUpdateOffer(id: offer, epoch: 1, from: "1.0.0", target: "1.1.0", policy: policy)
    var pending: UUID?
    let watch = ConsoleUpdateWatch(send: { call in
      switch call {
      case .contract:
        return SettingsHTTPResponse(status: 200, body: Data("""
          {"contract":{"major":2,"minor":2},"capabilities":["console-update-v1"],
           "server":{"id":"\(server)","version":"1.0.0"}}
          """.utf8))
      case .apply(_, let request):
        XCTAssertNil(pending)
        pending = request
        throw ConsoleClientError.unreachable
      case .recover(let request):
        XCTAssertEqual(request, pending)
        return SettingsHTTPResponse(status: 200, body: Data("""
          {"state":"completed","operation":{"operationId":"\(UUID())","serverId":"\(server)","generation":"\(generation)",
           "executor":"worker","fromVersion":"1.0.0","targetVersion":"1.1.0","step":"completed","revision":4,
           "stop":"confirmed","observedVersion":"1.1.0","observedGeneration":"\(UUID())"}}
          """.utf8))
      case .status: return SettingsHTTPResponse(status: 200, body: Data(#"{"name":"PC","version":"1.0.0"}"#.utf8))
      default: throw ConsoleClientError.invalidRequest
      }
    }, offer: confirmed)
    let state = try await watch.start()
    XCTAssertEqual(state, .waiting)
    let (outcome, _) = try await watch.poll()
    XCTAssertEqual(outcome, .unconfirmed("version_mismatch"))
  }

  func testConsoleExtrasStoreLoadsSavesAndPreservesStateOnModelPoolError() async throws {
    let initialJSON = """
    {
      "modelPool": null,
      "modelCatalog": {
        "providers": [
          {"id": "claude", "models": [{"id": "claude--sonnet-1m", "name": "Sonnet", "fast": false, "ultrafast": false, "effort": {"levels": ["low", "medium", "high"]}}]}
        ]
      },
      "modelLogin": {"claude": "ok"}
    }
    """
    let updatedJSON = """
    {
      "modelPool": {"models": [{"id": "claude--sonnet-1m"}]},
      "modelCatalog": {
        "providers": [
          {"id": "claude", "models": [{"id": "claude--sonnet-1m", "name": "Sonnet", "fast": false, "ultrafast": false, "effort": {"levels": ["low", "medium", "high"]}}]}
        ]
      },
      "modelLogin": {"claude": "ok"}
    }
    """
    let transport = StubExtrasTransport()
    transport.setHandlers(
      agentSettingsGet: { _ in SettingsHTTPResponse(status: 200, body: Data(initialJSON.utf8)) },
      agentSettingsPut: { _, _ in SettingsHTTPResponse(status: 200, body: Data(updatedJSON.utf8)) }
    )
    let store = ConsoleExtrasStore(transport: transport)
    store.syncSession(makeSession(consoleId: "c1"))
    await store.loadAgentSettings()
    XCTAssertEqual(store.agentSettings?.modelPool, .empty)
    XCTAssertEqual(transport.recordedAgentSettingsGetCalls, 1)

    let sonnet = try XCTUnwrap(store.agentSettings?.catalogModelMap["claude--sonnet-1m"])
    await store.addModelToPool(sonnet)
    XCTAssertEqual(store.agentSettings?.modelPool.models.map(\.id), ["claude--sonnet-1m"])
    XCTAssertNil(store.agentSettingsError)
    XCTAssertEqual(transport.recordedAgentSettingsPutBodies.count, 1)
    let sentRoot = try XCTUnwrap(JSONSerialization.jsonObject(with: transport.recordedAgentSettingsPutBodies[0]) as? [String: Any])
    XCTAssertEqual(Set(sentRoot.keys), ["modelPool"])

    // Failed PUT keeps previous persisted state and records error.
    transport.setHandlers(agentSettingsPut: { _, _ in
      SettingsHTTPResponse(status: 400, body: Data("{\"error\":\"invalid_terminal_settings\"}".utf8))
    })
    await store.removeModelFromPool(modelId: sonnet.id)
    XCTAssertEqual(store.agentSettings?.modelPool.models.map(\.id), ["claude--sonnet-1m"])
    XCTAssertEqual(store.agentSettingsError, "invalid_terminal_settings")
    XCTAssertNil(store.pendingPoolUndo)
  }

  func testQuotaFilteringRiskReconciliationAndClaudeConsent() async throws {
    // 1. Antigravity hidden window filtering + quotaSummaryLine
    let agyJSON = """
    {
      "providers": {
        "antigravity": {
          "status": "ok",
          "windows": [
            {"id": "session", "scope": "pool:claude-and-gpt-models", "label": "Hidden Scope", "usedPercent": 99},
            {"id": "session", "label": "Claude and GPT models - Pro", "usedPercent": 88},
            {"id": "session", "scope": "pool:gemini-pro", "label": "Gemini Pro", "usedPercent": 72, "risk": {"elapsedFraction": 0.4, "paceRatio": 1.5, "pressure": "elevated"}}
          ]
        }
      },
      "claudeAccounts": {
        "revision": 3,
        "snapshotSeq": 2,
        "selectedId": "a1b2c3d4e5f6",
        "rows": [
          {"id": "a1b2c3d4e5f6", "primary": true, "shortTag": "main", "email": "u@example.com", "quota": {"status": "not_connected", "windows": []}}
        ]
      }
    }
    """
    let decoded = try SettingsConsoleExtrasCodec.decodeQuotaSummary(status: 200, body: Data(agyJSON.utf8))
    let rawAgy = try XCTUnwrap(decoded.providers.first(where: { $0.id == "antigravity" }))
    let filteredAgy = SettingsQuotaRules.filteredProvider(rawAgy)
    XCTAssertEqual(filteredAgy.windows.map(\.label), ["Gemini Pro"])
    XCTAssertEqual(SettingsQuotaRules.severity(for: filteredAgy.windows[0]), .warning)
    XCTAssertEqual(SettingsQuotaRules.localPercentSeverity(70), .warning)
    XCTAssertEqual(SettingsQuotaRules.localPercentSeverity(69.9), .normal)
    XCTAssertEqual(SettingsQuotaRules.localPercentSeverity(90), .critical)
    XCTAssertEqual(SettingsQuotaRules.elapsedMarkPercent(for: filteredAgy.windows[0]), 40)
    XCTAssertEqual(SettingsQuotaRules.parseBudgetInput("$20.50"), "20.50")
    XCTAssertNil(SettingsQuotaRules.parseBudgetInput("0"))
    XCTAssertNil(SettingsQuotaRules.parseBudgetInput("-5"))
    XCTAssertEqual(decoded.claudeAccounts?.selectedId, "a1b2c3d4e5f6")
    XCTAssertFalse(SettingsQuotaRules.needsAccountLogin(provider: "claude", row: decoded.claudeAccounts!.rows[0]))

    // 2. Unified refreshAllQuota: late summary must NOT overwrite fresher Antigravity refresh
    let transport = StubExtrasTransport()
    let summaryGate = OneShotGate()
    defer { summaryGate.release() }
    let staleSummary = Data("""
    {"providers":{"antigravity":{"status":"ok","fetchedAt":1000,"windows":[{"id":"session","label":"Gemini","usedPercent":10}]}}}
    """.utf8)
    let freshAgy = Data("""
    {"status":"ok","fetchedAt":2000,"windows":[{"id":"session","label":"Gemini","usedPercent":55}]}
    """.utf8)
    transport.setHandlers(
      summary: { _, _ in
        await summaryGate.waitFirstOnly()
        return SettingsHTTPResponse(status: 200, body: staleSummary)
      },
      antigravity: { _ in
        SettingsHTTPResponse(status: 200, body: freshAgy)
      },
      connect: { _, _, _, _ in
        SettingsHTTPResponse(status: 409, body: Data("{\"error\":\"quota_migration_pending\"}".utf8))
      }
    )

    let store = ConsoleExtrasStore(transport: transport)
    store.syncSession(makeSession(consoleId: "c1"))
    let refreshTask = Task { await store.refreshAllQuota() }
    guard await waitUntil({ transport.recordedAntigravityCalls == 1 && transport.recordedSummaryCalls == [true] }) else {
      XCTFail("refreshAllQuota did not invoke both summary and antigravity endpoints")
      summaryGate.release()
      await refreshTask.value
      return
    }
    // Wait briefly for Antigravity response to land before releasing the slower summary response.
    try? await Task.sleep(nanoseconds: 20_000_000)
    summaryGate.release()
    await refreshTask.value

    let finalAgy = store.quotaSummary?.providers.first(where: { $0.id == "antigravity" })
    XCTAssertEqual(finalAgy?.windows.first?.usedPercent, 55)
    XCTAssertEqual(
      store.quotaSummaryLine(strings: SettingsStrings(language: .en)),
      "Gemini 55% used"
    )

    // 3. Claude quota/connect 409 quota_migration_pending maps to migrationPending
    let connected = await store.setClaudeUsageConnected(true, accountId: "a1b2c3d4e5f6")
    XCTAssertFalse(connected)
    XCTAssertEqual(store.claudeConnectError, .migrationPending)
  }

  func testCompactCeilingSingleKeyCodecUndoAndLaunchRosterFallback() async throws {
    let encodedAuto = try SettingsConsoleExtrasCodec.encodeCompactCeilingUpdate(.auto)
    let autoRoot = try XCTUnwrap(JSONSerialization.jsonObject(with: encodedAuto) as? [String: Any])
    XCTAssertEqual(Set(autoRoot.keys), ["compactCeiling"])
    XCTAssertTrue(autoRoot["compactCeiling"] is NSNull)

    let encodedCustom = try SettingsConsoleExtrasCodec.encodeCompactCeilingUpdate(.custom(85))
    let customRoot = try XCTUnwrap(JSONSerialization.jsonObject(with: encodedCustom) as? [String: Any])
    XCTAssertEqual(Set(customRoot.keys), ["compactCeiling"])
    XCTAssertEqual(customRoot["compactCeiling"] as? Int, 85)

    XCTAssertEqual(SettingsCompactTimingRules.compactAtTokens(window: 200_000, ceiling: .auto), 184_000)
    XCTAssertEqual(SettingsCompactTimingRules.compactAtTokens(window: 200_000, ceiling: .early), 176_000)
    XCTAssertTrue(SettingsCompactTimingRules.isCrowded(window: 200_000, ceiling: .custom(99)))

    // Agent settings GET failure falls back to launch roster read-only
    let transport = StubExtrasTransport()
    transport.setHandlers(
      roster: { _, _ in
        SettingsHTTPResponse(
          status: 200,
          body: Data("""
          {"roster":[{"id":"claude","label":"Claude","rows":[{"id":"claude--sonnet","label":"Sonnet","contextWindow":200000}]}]}
          """.utf8)
        )
      },
      agentSettingsGet: { _ in
        SettingsHTTPResponse(status: 500, body: Data("{\"error\":\"unavailable\"}".utf8))
      }
    )
    let store = ConsoleExtrasStore(transport: transport)
    store.syncSession(makeSession(consoleId: "c1"))
    await store.loadAgentSettings()
    XCTAssertNil(store.agentSettings)
    XCTAssertEqual(transport.recordedRosterCalls, ["launch"])
    XCTAssertEqual(store.modelGroups.first?.rows.first?.id, "claude--sonnet")
  }

  func testProviderAuthOAuthSecurityBoundariesAndReadOnlyGuards() async throws {
    // 1. OAuth external URL validation strictly enforces https://
    XCTAssertNotNil(SettingsOAuthRules.safeExternalURL("https://auth.openai.com/activate?code=ABCD"))
    XCTAssertNil(SettingsOAuthRules.safeExternalURL("http://auth.openai.com/activate"))
    XCTAssertNil(SettingsOAuthRules.safeExternalURL("javascript:alert(1)"))
    XCTAssertNil(SettingsOAuthRules.safeExternalURL("file:///etc/passwd"))
    XCTAssertNil(SettingsOAuthRules.safeExternalURL("https:///no-host"))

    // 2. Monitoring / read-only session blocks writes before transport
    let transport = StubExtrasTransport()
    let store = ConsoleExtrasStore(transport: transport)
    store.syncSession(makeSession(consoleId: "c1", access: .monitoring))
    XCTAssertFalse(store.canWrite)
    XCTAssertTrue(store.isReadOnlySession)
    let monitorSignIn = await store.signInAnthropic(apiKey: "sk-ant-secret-12345")
    XCTAssertFalse(monitorSignIn)
    XCTAssertEqual(transport.recordedAnthropicPutCalls, 0)

    // 3. Error messages never leak API key material
    let secret = "sk-ant-test-sensitive-key-999"
    store.syncSession(makeSession(consoleId: "c1", access: .full))
    transport.setHandlers(anthropicPut: { _, _ in
      SettingsHTTPResponse(status: 400, body: Data("{\"error\":\"invalid key \(secret)\"}".utf8))
    })
    let failed = await store.signInAnthropic(apiKey: secret)
    XCTAssertFalse(failed)
    XCTAssertFalse(store.modelAuthError?.contains(secret) ?? false)

    // 4. CLI runtimes codec decodes canManage=false snapshot and manual commands
    let runtimesJSON = """
    {
      "platform": "darwin",
      "canManage": false,
      "checkedAt": 1700000000000,
      "runtimes": [
        {
          "id": "claude",
          "command": "claude",
          "status": "update_available",
          "installedVersion": "1.0.0",
          "latestVersion": "1.1.0",
          "manualCommands": {"install": "curl -fsSL https://claude.ai/install.sh | bash", "update": "claude update"}
        }
      ]
    }
    """
    let snapshot = try SettingsConsoleExtrasCodec.decodeCliRuntimes(status: 200, body: Data(runtimesJSON.utf8))
    XCTAssertFalse(snapshot.canManage)
    XCTAssertEqual(snapshot.runtimes.count, 1)
    XCTAssertEqual(snapshot.runtimes[0].manualCommands?.update, "claude update")
  }

  func testModelQuotaRestingMatchesConsoleModelScopeRules() throws {
    let rosterJSON = """
    {
      "roster": [
        {
          "id": "antigravity",
          "label": "Antigravity",
          "rows": [
            {"id": "agy-pro", "label": "Gemini 3 Pro", "launch": {"model": "antigravity--gemini-3-pro"}, "quotaScopes": ["pool:gemini-3-pro"]},
            {"id": "agy-flash", "label": "Gemini 3 Flash", "launch": {"model": "antigravity--gemini-3-flash"}, "quotaScopes": ["pool:gemini-3-flash"]}
          ]
        }
      ]
    }
    """
    let groups = try SettingsConsoleExtrasCodec.decodeModelRoster(status: 200, body: Data(rosterJSON.utf8))
    let proScopes = SettingsQuotaRules.quotaScopes(forModelId: "antigravity--gemini-3-pro", in: groups)
    let flashScopes = SettingsQuotaRules.quotaScopes(forModelId: "antigravity--gemini-3-flash", in: groups)
    XCTAssertEqual(proScopes, ["pool:gemini-3-pro"])
    XCTAssertEqual(flashScopes, ["pool:gemini-3-flash"])

    func makeProvider(id: String, status: String, windows: [SettingsQuotaWindow]) -> SettingsQuotaProvider {
      SettingsQuotaProvider(
        id: id,
        status: status,
        plan: nil,
        windows: windows,
        spend: nil,
        creditBalance: nil,
        fetchedAt: nil,
        message: nil
      )
    }

    // 1. Unscoped critical window (e.g., Claude 64% critical) rests the model
    let claudeCritical = makeProvider(
      id: "claude",
      status: "ok",
      windows: [
        SettingsQuotaWindow(
          id: "w1", windowId: "session", scope: nil, label: "5h",
          usedPercent: 64, resetsAt: nil, pressure: "critical", isAggregate: false,
          risk: SettingsQuotaWindowRisk(cadence: nil, elapsedFraction: 0.2, paceRatio: 3.0, projectedExhaustionAt: nil, pressure: "critical")
        )
      ]
    )
    XCTAssertTrue(SettingsQuotaRules.isModelResting(provider: claudeCritical, quotaScopes: nil))

    // 2. Scoped critical window rests only matching models; aggregate & unmeasured windows do not bind
    let agyScoped = makeProvider(
      id: "antigravity",
      status: "ok",
      windows: [
        SettingsQuotaWindow(id: "agg", windowId: "agg", scope: nil, label: "All", usedPercent: 99, resetsAt: nil, pressure: "critical", isAggregate: true),
        SettingsQuotaWindow(id: "unmeasured", windowId: "u", scope: "pool:gemini-3-flash", label: "Flash", usedPercent: nil, resetsAt: nil, pressure: "critical", isAggregate: false),
        SettingsQuotaWindow(id: "pro", windowId: "pro", scope: "pool:gemini-3-pro", label: "Pro", usedPercent: 76, resetsAt: nil, pressure: "critical", isAggregate: false),
        SettingsQuotaWindow(id: "flash", windowId: "flash", scope: "pool:gemini-3-flash", label: "Flash", usedPercent: 40, resetsAt: nil, pressure: "ok", isAggregate: false)
      ]
    )
    XCTAssertTrue(SettingsQuotaRules.isModelResting(provider: agyScoped, quotaScopes: proScopes))
    XCTAssertFalse(SettingsQuotaRules.isModelResting(provider: agyScoped, quotaScopes: flashScopes))
    XCTAssertFalse(SettingsQuotaRules.isModelResting(provider: agyScoped, quotaScopes: nil))

    // 3. Console pressure "ok" wins even at 95% (no 95% override); missing pressure uses 90% critical threshold
    let okAt95 = makeProvider(
      id: "codex",
      status: "stale",
      windows: [SettingsQuotaWindow(id: "w", windowId: "w", scope: nil, label: "Weekly", usedPercent: 95, resetsAt: nil, pressure: "ok")]
    )
    XCTAssertFalse(SettingsQuotaRules.isModelResting(provider: okAt95, quotaScopes: nil))

    let nilAt90 = makeProvider(
      id: "codex",
      status: "ok",
      windows: [SettingsQuotaWindow(id: "w", windowId: "w", scope: nil, label: "Weekly", usedPercent: 90, resetsAt: nil, pressure: nil)]
    )
    XCTAssertTrue(SettingsQuotaRules.isModelResting(provider: nilAt90, quotaScopes: nil))

    let nilAt89 = makeProvider(
      id: "codex",
      status: "ok",
      windows: [SettingsQuotaWindow(id: "w", windowId: "w", scope: nil, label: "Weekly", usedPercent: 89, resetsAt: nil, pressure: nil)]
    )
    XCTAssertFalse(SettingsQuotaRules.isModelResting(provider: nilAt89, quotaScopes: nil))

    // 4. Non-ok/stale provider status never rests
    let errored = makeProvider(
      id: "claude",
      status: "error",
      windows: [SettingsQuotaWindow(id: "w", windowId: "w", scope: nil, label: "5h", usedPercent: 100, resetsAt: nil, pressure: "critical")]
    )
    XCTAssertFalse(SettingsQuotaRules.isModelResting(provider: errored, quotaScopes: nil))
  }

  func testUndoQueuedAndScopedRestoreReconnectBaselineAndRuntimeChangeBypass() async throws {
    final class LockedValue<T>: @unchecked Sendable {
      private let lock = NSLock()
      private var storage: T
      init(_ initial: T) { storage = initial }
      func withValue<R>(_ body: (inout T) -> R) -> R { lock.withLock { body(&storage) } }
      var value: T { lock.withLock { storage } }
    }

    // 1. Undo while removal is in flight waits for removal, then restores only removed entry
    let transport = StubExtrasTransport()
    let removeGate = OneShotGate()
    defer { removeGate.release() }
    let putModels = LockedValue<[[String]]>([])
    let baseCatalog = """
    {"providers":[{"id":"claude","models":[{"id":"sonnet[1m]","name":"Sonnet","effort":{"levels":["low","medium","high"]}},{"id":"opus[1m]","name":"Opus","effort":{"levels":["low","medium","high"]}},{"id":"haiku[1m]","name":"Haiku","effort":{"levels":["low","medium","high"]}}]}]}
    """
    let initialSettings = Data("""
    {"modelPool":{"models":[{"id":"sonnet[1m]"},{"id":"opus[1m]"}],"providerPriority":["claude"]},"modelCatalog":\(baseCatalog),"modelLogin":{"claude":"signed_in"}}
    """.utf8)
    transport.setHandlers(
      agentSettingsGet: { _ in SettingsHTTPResponse(status: 200, body: initialSettings) },
      agentSettingsPut: { _, body in
        let obj = (try? JSONSerialization.jsonObject(with: body) as? [String: Any]) ?? [:]
        let pool = (obj["modelPool"] as? [String: Any]) ?? [:]
        let models = ((pool["models"] as? [[String: Any]]) ?? []).compactMap { $0["id"] as? String }
        let count = putModels.withValue { list -> Int in
          list.append(models)
          return list.count
        }
        if count == 1 {
          await removeGate.waitFirstOnly()
        }
        let encodedModels = models.map { "{\"id\":\"\($0)\"}" }.joined(separator: ",")
        let resp = """
        {"modelPool":{"models":[\(encodedModels)],"providerPriority":["claude"]},"modelCatalog":\(baseCatalog),"modelLogin":{"claude":"signed_in"}}
        """
        return SettingsHTTPResponse(status: 200, body: Data(resp.utf8))
      }
    )

    let store = ConsoleExtrasStore(transport: transport)
    store.syncSession(makeSession(consoleId: "c1"))
    await store.loadAgentSettings()

    // Start removal (in-flight), tap Undo immediately before removal completes -> Undo waits & restores!
    let removeTask = Task { await store.removeModelFromPool(modelId: "opus[1m]") }
    guard await waitUntil({ store.agentSettingsSaving && store.pendingPoolUndo != nil }) else {
      XCTFail("Expected in-flight removal with pending undo")
      removeGate.release()
      await removeTask.value
      return
    }
    let undoTask = Task { await store.undoRemoveModelFromPool() }
    try? await Task.sleep(nanoseconds: 20_000_000)
    removeGate.release()
    await removeTask.value
    await undoTask.value
    XCTAssertEqual(store.agentSettings?.modelPool.models.map(\.id), ["sonnet[1m]", "opus[1m]"])

    // Remove opus, add haiku in between, then tap Undo -> preserves haiku and restores opus!
    await store.removeModelFromPool(modelId: "opus[1m]")
    let haiku = try XCTUnwrap(store.agentSettings?.catalogModelMap["haiku[1m]"])
    await store.addModelToPool(haiku)
    await store.undoRemoveModelFromPool()
    XCTAssertEqual(store.agentSettings?.modelPool.models.map(\.id), ["sonnet[1m]", "opus[1m]", "haiku[1m]"])

    // 2. Reconnect resets account snapshotSeq baseline (Console restart resets snapshotSeq to 1)
    let highSeq = Data("""
    {"providers":{"codex":{"status":"ok","windows":[{"id":"w","label":"5h","usedPercent":80}]}},"codexAccounts":{"revision":5,"snapshotSeq":10,"selectedId":"acc1","rows":[{"id":"acc1","primary":true,"shortTag":"a","quota":{"status":"ok","windows":[{"id":"w","label":"5h","usedPercent":80}]}}]}}
    """.utf8)
    let restartedSeq = Data("""
    {"providers":{"codex":{"status":"ok","windows":[{"id":"w","label":"5h","usedPercent":25}]}},"codexAccounts":{"revision":5,"snapshotSeq":1,"selectedId":"acc1","rows":[{"id":"acc1","primary":true,"shortTag":"a","quota":{"status":"ok","windows":[{"id":"w","label":"5h","usedPercent":25}]}}]}}
    """.utf8)
    let summaryCall = LockedValue<Int>(0)
    transport.setHandlers(summary: { _, _ in
      let n = summaryCall.withValue { c -> Int in
        c += 1
        return c
      }
      return SettingsHTTPResponse(status: 200, body: n == 1 ? highSeq : restartedSeq)
    })
    await store.loadQuotaSummary(force: true)
    XCTAssertEqual(store.quotaSummary?.codexAccountsMeta?.snapshotSeq, 10)
    store.handleLiveServerEvent("reconnected")
    await store.loadQuotaSummary(force: true)
    XCTAssertEqual(store.quotaSummary?.codexAccountsMeta?.snapshotSeq, 1)
    XCTAssertEqual(store.quotaSummary?.providers.first(where: { $0.id == "codex" })?.windows.first?.usedPercent, 25)

    // 3. models:cli-runtimes:changed bypasses loaded cache without requesting provider refresh
    let runtimeRefreshFlags = LockedValue<[Bool]>([])
    transport.setHandlers(cliRuntimes: { _, refresh in
      let count = runtimeRefreshFlags.withValue { list -> Int in
        list.append(refresh)
        return list.count
      }
      let version = count == 1 ? "1.0.0" : "1.1.0"
      return SettingsHTTPResponse(
        status: 200,
        body: Data("""
        {"platform":"darwin","canManage":false,"checkedAt":1700000000000,"runtimes":[{"id":"claude","command":"claude","status":"ok","installedVersion":"\(version)"}]}
        """.utf8)
      )
    })
    store.setModelsScreenActive(true)
    await store.loadCliRuntimes(refresh: false)
    XCTAssertEqual(store.cliRuntimes?.runtimes.first?.installedVersion, "1.0.0")
    store.handleLiveServerEvent("models:cli-runtimes:changed")
    guard await waitUntil({ store.cliRuntimes?.runtimes.first?.installedVersion == "1.1.0" }) else {
      XCTFail("Expected cli-runtimes change event to bypass cache and reread snapshot")
      return
    }
    XCTAssertEqual(runtimeRefreshFlags.value, [false, false])
    store.setModelsScreenActive(false)
  }
}
