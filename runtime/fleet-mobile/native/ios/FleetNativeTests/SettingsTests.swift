import SwiftUI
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
}
