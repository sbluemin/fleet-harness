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
    func composer(_ size: DynamicTypeSize) -> some View {
      ConversationComposerView(
        text: .constant(draft), canSend: true, isSending: false, accent: .init(tone: nil, dark: false),
        placeholder: "", accessibilityLabel: "입력", sendLabel: "보내기", readOnlyHint: "",
        sendError: nil, canSubmit: true, failedOriginal: nil, strings: ConversationStrings(),
        retryPrompt: nil, onRetryChoice: { _, _ in }, onDiscard: { _ in }, onSend: { _ in }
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
    coordinator.pushSubScreen(SettingsSubScreen(id: "sub", title: "Sub"))
    XCTAssertEqual(coordinator.handleBack(), .poppedSubScreen(restoredScrollAnchorId: nil))
    XCTAssertEqual(
      coordinator.handleBack(),
      .returnedToList(restoredSearchQuery: "", restoredScrollAnchorId: nil, restoredFocusId: nil)
    )
    XCTAssertEqual(coordinator.handleBack(), .exitedToOrigin(origin))
    XCTAssertEqual(coordinator.handleBack(), .noop)
  }

  /// F2: Only confirmed server language preferences persist; failed optimistic writes
  /// never leak into UserDefaults, and `ConnectionStrings.current` / `MobileHomeTab` follow
  /// the unified `FleetAppLanguage` source of truth.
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
    XCTAssertEqual(MobileHomeTab.home.koreanTitle, "홈")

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
    XCTAssertEqual(MobileHomeTab.home.koreanTitle, "Home")
  }
}
