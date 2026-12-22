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
  private var agentSettingsGetCalls = 0
  private var agentSettingsPutBodies: [Data] = []
  private var summaryBody: Data = Data("{\"providers\":{}}".utf8)
  private var summaryHandler: (@Sendable (SettingsBoundSession, Bool) async throws -> SettingsHTTPResponse)?
  private var antigravityHandler: (@Sendable (SettingsBoundSession) async throws -> SettingsHTTPResponse)?
  private var selectHandler: (@Sendable (SettingsBoundSession, String) async throws -> SettingsHTTPResponse)?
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
    select: (@Sendable (SettingsBoundSession, String) async throws -> SettingsHTTPResponse)? = nil,
    agentSettingsGet: (@Sendable (SettingsBoundSession) async throws -> SettingsHTTPResponse)? = nil,
    agentSettingsPut: (@Sendable (SettingsBoundSession, Data) async throws -> SettingsHTTPResponse)? = nil
  ) {
    lock.withLock {
      if let summary { self.summaryHandler = summary }
      if let antigravity { self.antigravityHandler = antigravity }
      if let select { self.selectHandler = select }
      if let agentSettingsGet { self.agentSettingsGetHandler = agentSettingsGet }
      if let agentSettingsPut { self.agentSettingsPutHandler = agentSettingsPut }
    }
  }

  var recordedSummaryCalls: [Bool] { lock.withLock { summaryCalls } }
  var recordedAntigravityCalls: Int { lock.withLock { antigravityCalls } }
  var recordedSelectCalls: [String] { lock.withLock { selectCalls } }
  var recordedAgentSettingsGetCalls: Int { lock.withLock { agentSettingsGetCalls } }
  var recordedAgentSettingsPutBodies: [Data] { lock.withLock { agentSettingsPutBodies } }

  func fetchConsoleStatus(session: SettingsBoundSession) async throws -> SettingsHTTPResponse {
    SettingsHTTPResponse(status: 200, body: Data("{}".utf8))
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

  func fetchModelRoster(session: SettingsBoundSession, target: String) async throws -> SettingsHTTPResponse {
    SettingsHTTPResponse(status: 200, body: Data("{\"roster\":[]}".utf8))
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
  }
}
