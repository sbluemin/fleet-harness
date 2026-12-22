import Foundation
import Combine
import SwiftUI

/// Lightweight bridge allowing `MobileHomeRootView` to supply its live tab/surface/selection
/// origin and real split menu action without coupling Settings to home internals.
@MainActor
final class SettingsHomeBridge: ObservableObject {
  @Published var isSplit: Bool = false
  var captureOrigin: ((_ generation: UInt64) -> SettingsReturnOrigin)?
  var returnToSplitMenu: (() -> Void)?

  func clear() {
    captureOrigin = nil
    returnToSplitMenu = nil
  }
}

/// `DisplaySettingsTransportPort` backed by the pinned `ConsoleSessionHandle`.
/// Validates console ID, accountKey, sessionKey, full access, and live validity before and after
/// delegating to `ConsoleSessionHandle.readDisplaySettings()` / `writeDisplaySetting(_:)`.
final class ConsoleDisplaySettingsPort: DisplaySettingsTransportPort, @unchecked Sendable {
  private let resolveHandle: @MainActor (SettingsSessionIdentity) -> ConsoleSessionHandle?

  init(resolveHandle: @escaping @MainActor (SettingsSessionIdentity) -> ConsoleSessionHandle?) {
    self.resolveHandle = resolveHandle
  }

  func fetchGlobalSettings(session: SettingsBoundSession) async throws -> SettingsHTTPResponse {
    try await perform(session: session) { handle in
      try await handle.readDisplaySettings()
    }
  }

  func updateGlobalSettings(
    session: SettingsBoundSession,
    payload: DisplaySettingsMutationPayload
  ) async throws -> SettingsHTTPResponse {
    try await perform(session: session) { handle in
      try await handle.writeDisplaySetting(payload)
    }
  }

  @MainActor
  private func perform(
    session: SettingsBoundSession,
    operation: @MainActor (ConsoleSessionHandle) async throws -> ConsoleJSONResponse
  ) async throws -> SettingsHTTPResponse {
    guard !Task.isCancelled,
          session.canAccessDisplaySettings,
          let handle = resolveHandle(session.identity),
          handle.isValid,
          handle.accessGrade == .full,
          handle.activeConsoleId == session.identity.consoleId,
          handle.accountKey == session.identity.accountKey,
          handle.sessionKey == session.identity.sessionKey else {
      throw CancellationError()
    }
    let response = try await operation(handle)
    guard !Task.isCancelled,
          handle.isValid,
          handle.accessGrade == .full,
          resolveHandle(session.identity) === handle,
          session.canAccessDisplaySettings else {
      throw CancellationError()
    }
    return SettingsHTTPResponse(status: response.status, body: response.body)
  }
}

/// App-scoped Settings environment owned by `ConsoleSessionViewModel`.
/// Reuses `DeviceAppearanceStore`, `DisplaySettingsStore`, separate `.phone` / `.split`
/// `SettingsCoordinator`s, and `SettingsMoreProvider`.
@MainActor
final class SettingsSessionEnvironment: ObservableObject {
  let appearanceStore: DeviceAppearanceStore
  let displayStore: DisplaySettingsStore
  let extrasStore: ConsoleExtrasStore
  let rootCoordinator: SettingsCoordinator
  let splitCoordinator: SettingsCoordinator
  let moreProvider: SettingsMoreProvider
  let homeBridge = SettingsHomeBridge()

  @Published private(set) var registeredSections: [SettingsRegisteredSection] = []
  @Published private(set) var registeredSectionMeta: [SettingsMoreSectionMeta] = []

  private let deviceLocaleIdentifier: () -> String
  private var externalSections: [SettingsRegisteredSection] = []
  private var externalSectionMeta: [SettingsMoreSectionMeta] = []
  private var sessionGenerationCounter: UInt64 = 0
  private var boundHandles: [SettingsSessionIdentity: ConsoleSessionHandle] = [:]
  private var currentActiveSessionKey: String?
  private var currentAccessGrade: ConsoleAccessGrade?
  private var currentHomeRegistration: HomeRegistrationState = .undetermined
  private var currentHomeSessionKey: String?
  private var unregisterInvalidations: [@Sendable () -> Void] = []
  private var autoLoadTask: Task<Void, Never>?
  private var extrasLoadTask: Task<Void, Never>?
  private var stopExperimentsWatch: (() -> Void)?
  private var stopQuotaModelWatch: (() -> Void)?
  private var cancellables: Set<AnyCancellable> = []

  init(
    appearanceStorage: any DeviceAppearanceStorage = UserDefaultsDeviceAppearanceStorage(defaults: .standard),
    transportOverride: (any DisplaySettingsTransportPort)? = nil,
    extrasTransportOverride: (any SettingsConsoleExtrasTransportPort)? = nil,
    deviceLocaleIdentifier: @escaping () -> String = {
      Locale.preferredLanguages.first ?? Locale.autoupdatingCurrent.identifier
    }
  ) {
    self.deviceLocaleIdentifier = deviceLocaleIdentifier
    self.appearanceStore = DeviceAppearanceStore(storage: appearanceStorage)
    self.rootCoordinator = SettingsCoordinator(layoutMode: .phone, sessionGeneration: 0, accessGrade: nil)
    self.splitCoordinator = SettingsCoordinator(layoutMode: .split, sessionGeneration: 0, accessGrade: nil)

    var handleLookup: (@MainActor (SettingsSessionIdentity) -> ConsoleSessionHandle?)?
    let port: any DisplaySettingsTransportPort = transportOverride ?? ConsoleDisplaySettingsPort { identity in
      handleLookup?(identity)
    }
    let extrasPort: any SettingsConsoleExtrasTransportPort = extrasTransportOverride ?? ConsoleSessionExtrasTransport { identity in
      handleLookup?(identity)
    }
    self.displayStore = DisplaySettingsStore(transport: port)
    self.extrasStore = ConsoleExtrasStore(transport: extrasPort)
    self.moreProvider = SettingsMoreProvider(
      coordinator: rootCoordinator,
      splitCoordinator: splitCoordinator,
      appearanceStore: appearanceStore,
      displayStore: displayStore,
      deviceLocaleIdentifier: deviceLocaleIdentifier
    )

    handleLookup = { [weak self] identity in
      self?.boundHandles[identity]
    }

    Publishers.Merge(
      displayStore.$state.map { _ in () }.eraseToAnyPublisher(),
      extrasStore.objectWillChange.eraseToAnyPublisher()
    )
    .receive(on: DispatchQueue.main)
    .sink { [weak self] in
      self?.refreshBuiltInSectionMetadata()
    }
    .store(in: &cancellables)
  }

  deinit {
    autoLoadTask?.cancel()
    extrasLoadTask?.cancel()
    for unregister in unregisterInvalidations { unregister() }
  }

  /// Synchronizes the active and optional home `ConsoleSessionHandle`s.
  /// Callers must explicitly pass `homeRegistration` (never defaulted to `.unregistered`):
  /// - Mobile without a home slot passes `.unregistered` explicitly.
  /// - `.undetermined` and `.registered(homeConsoleId:)` never fall back to `activeHandle`.
  func syncSession(
    activeHandle: ConsoleSessionHandle?,
    homeRegistration: HomeRegistrationState,
    homeHandle: ConsoleSessionHandle? = nil,
    updates: ConsoleUpdateTransport? = nil
  ) {
    let activeValid = (activeHandle?.isValid == true) ? activeHandle : nil
    let homeValid = (homeHandle?.isValid == true) ? homeHandle : nil

    let unchanged = (activeValid?.sessionKey == currentActiveSessionKey)
      && (activeValid?.accessGrade == currentAccessGrade)
      && (homeRegistration == currentHomeRegistration)
      && (homeValid?.sessionKey == currentHomeSessionKey)
    if unchanged { return }

    for unregister in unregisterInvalidations { unregister() }
    unregisterInvalidations.removeAll()
    stopExperimentsWatch?()
    stopExperimentsWatch = nil
    stopQuotaModelWatch?()
    stopQuotaModelWatch = nil
    autoLoadTask?.cancel()
    autoLoadTask = nil
    extrasLoadTask?.cancel()
    extrasLoadTask = nil
    boundHandles.removeAll()

    sessionGenerationCounter &+= 1
    let gen = sessionGenerationCounter
    currentActiveSessionKey = activeValid?.sessionKey
    currentAccessGrade = activeValid?.accessGrade
    currentHomeRegistration = homeRegistration
    currentHomeSessionKey = homeValid?.sessionKey

    let activeBound = activeValid.map { bindHandle($0, generation: gen) }
    let homeBound = homeValid.map { bindHandle($0, generation: gen) }

    displayStore.syncOwner(
      homeRegistration: homeRegistration,
      homeSession: homeBound,
      activeSession: activeBound
    )
    extrasStore.syncSession(activeBound, updates: updates)

    let mappedGrade = activeValid.map { Self.mapGrade($0.accessGrade) }
    let rootRegistered = activeValid != nil
    let merged = buildEffectiveSections(
      isAuthorizedFull: activeValid?.accessGrade == .full
    )
    registeredSections = merged.sections
    registeredSectionMeta = merged.meta

    rootCoordinator.syncRegistration(
      rootRegistered: rootRegistered,
      sections: merged.sections,
      sessionGeneration: gen,
      accessGrade: mappedGrade,
      layoutMode: .phone
    )
    splitCoordinator.syncRegistration(
      rootRegistered: rootRegistered,
      sections: merged.sections,
      sessionGeneration: gen,
      accessGrade: mappedGrade,
      layoutMode: .split
    )

    if displayStore.loadStatus == .idle {
      autoLoadTask = Task { [weak self] in
        await self?.displayStore.loadIfNeeded()
      }
    }
    if let activeValid, activeValid.accessGrade == .full {
      stopExperimentsWatch = activeValid.conversationEvents.watchExperiments { [weak self] enabled in
        self?.displayStore.applyRemoteAdmiralExperiment(enabled)
      }
      stopQuotaModelWatch = activeValid.conversationEvents.watchQuotaAndModelEvents { [weak self] channel in
        self?.extrasStore.handleLiveServerEvent(channel)
      }
      extrasLoadTask = Task { [weak self] in
        guard let self else { return }
        async let statusLoad: Void = self.extrasStore.loadConsoleStatus(force: false)
        async let quotaLoad: Void = self.extrasStore.loadQuotaSummary(force: false)
        _ = await (statusLoad, quotaLoad)
      }
    }
  }

  /// Registers real follow-up section bodies/actions without creating fake placeholders.
  func updateRegisteredSections(
    sections: [SettingsRegisteredSection],
    moreMeta: [SettingsMoreSectionMeta]
  ) {
    externalSections = sections
    externalSectionMeta = moreMeta
    let merged = buildEffectiveSections(
      isAuthorizedFull: currentAccessGrade == .full
    )
    registeredSections = merged.sections
    registeredSectionMeta = merged.meta
    let gen = sessionGenerationCounter
    let mappedGrade = currentAccessGrade.map(Self.mapGrade)
    let rootRegistered = currentActiveSessionKey != nil
    rootCoordinator.syncRegistration(
      rootRegistered: rootRegistered,
      sections: merged.sections,
      sessionGeneration: gen,
      accessGrade: mappedGrade,
      layoutMode: .phone
    )
    splitCoordinator.syncRegistration(
      rootRegistered: rootRegistered,
      sections: merged.sections,
      sessionGeneration: gen,
      accessGrade: mappedGrade,
      layoutMode: .split
    )
  }

  private func refreshBuiltInSectionMetadata() {
    guard currentActiveSessionKey != nil else { return }
    let merged = buildEffectiveSections(isAuthorizedFull: currentAccessGrade == .full)
    registeredSections = merged.sections
    registeredSectionMeta = merged.meta
    rootCoordinator.updateLocalizedMetadata(sections: merged.sections)
    splitCoordinator.updateLocalizedMetadata(sections: merged.sections)
  }

  private func buildEffectiveSections(
    isAuthorizedFull: Bool
  ) -> (sections: [SettingsRegisteredSection], meta: [SettingsMoreSectionMeta]) {
    var sections = externalSections
    var meta = externalSectionMeta
    guard currentActiveSessionKey != nil else {
      return (sections, meta)
    }

    let existingIds = Set(sections.map(\.id))
    let existingMetaIds = Set(meta.map(\.id))
    let builtIn = makeBuiltInSections(isAuthorizedFull: isAuthorizedFull)
    for section in builtIn.sections where !existingIds.contains(section.id) {
      sections.append(section)
    }
    for item in builtIn.meta where !existingMetaIds.contains(item.id) {
      meta.append(item)
    }
    return (sections, meta)
  }

  private func makeBuiltInSections(
    isAuthorizedFull: Bool
  ) -> (sections: [SettingsRegisteredSection], meta: [SettingsMoreSectionMeta]) {
    let localeId = deviceLocaleIdentifier()
    let resolved = displayStore.resolvedLanguage(deviceLocaleIdentifier: localeId)
    let strings = SettingsStrings(language: resolved)

    let consoleVersionText: String? = {
      let consolePart = extrasStore.consoleStatus.map { "Console v\($0.version)" }
      let appPart = extrasStore.mobileAppVersion.map { "\(strings.appVersionLabel) \($0)" }
      let parts = [consolePart, appPart].compactMap { $0 }
      return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }()
    let versionTrailing: String = {
      if !isAuthorizedFull { return strings.isKorean ? "읽기 전용" : "Read-only" }
      if extrasStore.updateInFlight { return strings.isKorean ? "업데이트 중…" : "Updating…" }
      if extrasStore.effectiveUpdateAvailable, let latest = extrasStore.effectiveLatestVersion {
        return "v\(latest) ↑"
      }
      return strings.checkNow
    }()

    let modelsBody: SettingsSectionBodyProvider = { [weak self] _ in
      #if os(iOS)
      guard let self else { return AnyView(EmptyView()) }
      return AnyView(
        SettingsModelsDetailView(
          extrasStore: self.extrasStore,
          appearanceStore: self.appearanceStore,
          displayStore: self.displayStore,
          deviceLocaleIdentifier: self.deviceLocaleIdentifier()
        )
      )
      #else
      return AnyView(EmptyView())
      #endif
    }

    let usageBody: SettingsSectionBodyProvider = { [weak self] _ in
      #if os(iOS)
      guard let self else { return AnyView(EmptyView()) }
      return AnyView(
        SettingsUsageDetailView(
          extrasStore: self.extrasStore,
          appearanceStore: self.appearanceStore,
          displayStore: self.displayStore,
          deviceLocaleIdentifier: self.deviceLocaleIdentifier()
        )
      )
      #else
      return AnyView(EmptyView())
      #endif
    }

    let connectivityBody: SettingsSectionBodyProvider = { [weak self] _ in
      #if os(iOS)
      guard let self else { return AnyView(EmptyView()) }
      return AnyView(
        SettingsConnectivityDetailView(
          extrasStore: self.extrasStore,
          appearanceStore: self.appearanceStore,
          displayStore: self.displayStore,
          deviceLocaleIdentifier: self.deviceLocaleIdentifier()
        )
      )
      #else
      return AnyView(EmptyView())
      #endif
    }

    let whatsNewBody: SettingsSectionBodyProvider = { [weak self] _ in
      #if os(iOS)
      guard let self else { return AnyView(EmptyView()) }
      return AnyView(
        SettingsWhatsNewDetailView(
          extrasStore: self.extrasStore,
          appearanceStore: self.appearanceStore,
          displayStore: self.displayStore,
          deviceLocaleIdentifier: self.deviceLocaleIdentifier()
        )
      )
      #else
      return AnyView(EmptyView())
      #endif
    }

    let helpBody: SettingsSectionBodyProvider = { [weak self] _ in
      #if os(iOS)
      guard let self else { return AnyView(EmptyView()) }
      return AnyView(
        SettingsHelpDetailView(
          appearanceStore: self.appearanceStore,
          displayStore: self.displayStore,
          deviceLocaleIdentifier: self.deviceLocaleIdentifier()
        )
      )
      #else
      return AnyView(EmptyView())
      #endif
    }

    let versionBody: SettingsSectionBodyProvider = { [weak self] _ in
      #if os(iOS)
      guard let self else { return AnyView(EmptyView()) }
      return AnyView(
        SettingsVersionDetailView(
          extrasStore: self.extrasStore,
          appearanceStore: self.appearanceStore,
          displayStore: self.displayStore,
          deviceLocaleIdentifier: self.deviceLocaleIdentifier()
        )
      )
      #else
      return AnyView(EmptyView())
      #endif
    }

    let experimentsBody: SettingsSectionBodyProvider = { [weak self] _ in
      #if os(iOS)
      guard let self else { return AnyView(EmptyView()) }
      return AnyView(
        SettingsExperimentsDetailView(
          appearanceStore: self.appearanceStore,
          displayStore: self.displayStore,
          deviceLocaleIdentifier: self.deviceLocaleIdentifier()
        )
      )
      #else
      return AnyView(EmptyView())
      #endif
    }

    let usageSummary = extrasStore.quotaSummaryLine(strings: strings)
    let usageSubtitle = usageSummary.map(MoreLocalizedText.init)
      ?? MoreLocalizedText(ko: "구독 한도 요약", en: "Subscription usage summary")
    let sections: [SettingsRegisteredSection] = [
      SettingsRegisteredSection(
        id: "commodore:models",
        group: .featured,
        order: -10,
        title: strings.modelsTitle,
        value: nil,
        icon: .models,
        keywords: SettingsStrings.modelsKeywords,
        isAuthorized: isAuthorizedFull,
        handler: .detail(phoneBody: modelsBody, splitBody: modelsBody)
      ),
      SettingsRegisteredSection(
        id: "quota:usage",
        group: .use,
        order: -1,
        title: strings.usageTitle,
        value: usageSummary,
        icon: .chart,
        keywords: SettingsStrings.usageKeywords,
        isAuthorized: isAuthorizedFull,
        handler: .detail(phoneBody: usageBody, splitBody: usageBody)
      ),
      SettingsRegisteredSection(
        id: "connectivity",
        group: .use,
        order: 10,
        title: strings.connectivityTitle,
        value: extrasStore.consoleStatus.map { ":\($0.effectivePort)" },
        valueInline: true,
        icon: .remote,
        keywords: SettingsStrings.connectivityKeywords,
        isAuthorized: isAuthorizedFull,
        handler: .detail(phoneBody: connectivityBody, splitBody: connectivityBody)
      ),
      SettingsRegisteredSection(
        id: "experiments",
        group: .use,
        order: 20,
        title: strings.experimentsTitle,
        value: displayStore.admiralExperimentProvided
          ? (displayStore.admiralEnabled ? strings.experimentsAdmiralTitle : strings.experimentsOff)
          : nil,
        valueInline: true,
        icon: .flask,
        keywords: SettingsStrings.experimentsKeywords,
        isAuthorized: isAuthorizedFull,
        handler: .detail(phoneBody: experimentsBody, splitBody: experimentsBody)
      ),
      SettingsRegisteredSection(
        id: "whatsnew",
        group: .about,
        order: 0,
        title: strings.whatsNewTitle,
        value: extrasStore.consoleStatus?.version,
        valueInline: true,
        icon: .spark,
        keywords: SettingsStrings.whatsNewKeywords,
        isAuthorized: isAuthorizedFull,
        handler: .detail(phoneBody: whatsNewBody, splitBody: whatsNewBody)
      ),
      SettingsRegisteredSection(
        id: "help",
        group: .about,
        order: 1,
        title: strings.helpTitle,
        icon: .help,
        keywords: SettingsStrings.helpKeywords,
        isAuthorized: true,
        handler: .detail(phoneBody: helpBody, splitBody: helpBody)
      ),
      SettingsRegisteredSection(
        id: "version",
        group: .about,
        order: 2,
        title: strings.versionTitle,
        value: consoleVersionText,
        trailingText: versionTrailing,
        trailingFailed: extrasStore.updateCheckError != nil,
        hasBadgeDot: extrasStore.effectiveUpdateAvailable,
        icon: .info,
        keywords: SettingsStrings.versionKeywords,
        // Monitoring can see the app version and permission guidance. The store never binds a write port.
        isAuthorized: true,
        handler: .detail(phoneBody: versionBody, splitBody: versionBody)
      ),
    ]

    let meta: [SettingsMoreSectionMeta] = [
      SettingsMoreSectionMeta(
        id: "quota:usage",
        title: MoreLocalizedText(ko: "사용량", en: "Usage"),
        subtitle: usageSubtitle,
        iconName: "chart.bar",
        hasMobilePluginRow: true,
        isModelsSection: false,
        requiresFullAccess: true
      ),
      SettingsMoreSectionMeta(
        id: "commodore:models",
        title: MoreLocalizedText(ko: "모델", en: "Models"),
        subtitle: MoreLocalizedText(ko: "사용 가능한 모델 로스터", en: "Available model roster"),
        iconName: "cpu",
        hasMobilePluginRow: false,
        isModelsSection: true,
        requiresFullAccess: true
      ),
    ]
    return (sections, meta)
  }

  /// Supplies `MoreHomePorts` for `CommodoreListView.morePortsForSession` only when `handle`
  /// is the exact current valid login (`currentSession === handle`) bound in this environment.
  /// Monitoring logins get the Settings entry too; full-only sections stay unregistered for them.
  func moreHomePorts(
    for handle: ConsoleSessionHandle,
    currentSession: ConsoleSessionHandle?
  ) -> MoreHomePorts? {
    guard currentSession === handle,
          handle.isValid,
          currentActiveSessionKey == handle.sessionKey,
          currentAccessGrade == handle.accessGrade,
          boundHandles.values.contains(where: { $0 === handle }) else {
      return nil
    }
    let activeConsoleId = handle.activeConsoleId
    return makeMoreHomePorts(
      base: nil,
      isSplit: homeBridge.isSplit,
      captureReturnOrigin: { [weak self] in
        guard let self else { return nil }
        return self.homeBridge.captureOrigin?(self.rootCoordinator.sessionGeneration)
          ?? SettingsReturnOrigin(
            id: "home:\(activeConsoleId)",
            visitGeneration: self.rootCoordinator.sessionGeneration
          )
      },
      onReturnToSplitMenu: { [weak self] in
        self?.homeBridge.returnToSplitMenu?()
      }
    )
  }

  /// Builds `MoreHomePorts` carrying live display settings and the registered Settings entry port.
  func makeMoreHomePorts(
    base: MoreHomePorts? = nil,
    isSplit: Bool,
    captureReturnOrigin: @escaping @MainActor () -> SettingsReturnOrigin?,
    onReturnToSplitMenu: @escaping @MainActor () -> Void
  ) -> MoreHomePorts {
    var ports = base ?? MoreHomePorts()
    ports.display = moreProvider.makeDisplaySettings()
    ports.settings = moreProvider.makeSettingsPort(
      isSplit: isSplit,
      sectionMeta: registeredSectionMeta,
      captureReturnOrigin: captureReturnOrigin,
      onReturnToSplitMenu: onReturnToSplitMenu
    )
    return ports
  }

  private func bindHandle(
    _ handle: ConsoleSessionHandle,
    generation: UInt64
  ) -> SettingsBoundSession {
    let identity = SettingsSessionIdentity(
      consoleId: handle.activeConsoleId,
      accountKey: handle.accountKey,
      sessionKey: handle.sessionKey,
      generation: generation,
      accessGrade: Self.mapGrade(handle.accessGrade)
    )
    boundHandles[identity] = handle
    let key = handle.sessionKey
    let unregister = handle.onInvalidate { [weak self] in
      Task { @MainActor [weak self] in
        self?.handleInvalidated(sessionKey: key)
      }
    }
    unregisterInvalidations.append(unregister)
    return SettingsBoundSession(identity: identity) { [weak handle] in
      handle?.isValid == true
    }
  }

  private func handleInvalidated(sessionKey: String) {
    guard currentActiveSessionKey == sessionKey || currentHomeSessionKey == sessionKey else { return }
    let remainingActive = (currentActiveSessionKey == sessionKey)
      ? nil
      : boundHandles.values.first(where: { $0.sessionKey == currentActiveSessionKey && $0.isValid })
    let remainingHome = (currentHomeSessionKey == sessionKey)
      ? nil
      : boundHandles.values.first(where: { $0.sessionKey == currentHomeSessionKey && $0.isValid })
    syncSession(
      activeHandle: remainingActive,
      homeRegistration: currentHomeRegistration,
      homeHandle: remainingHome
    )
  }

  private static func mapGrade(_ grade: ConsoleAccessGrade) -> SettingsAccessGrade {
    switch grade {
    case .full: return .full
    case .monitoring: return .monitoring
    }
  }
}

// MARK: - App-wide SwiftUI environment (colorMode, fontScale, resolved locale, app lightMotion)

private struct FleetFontScaleEnvironmentKey: EnvironmentKey {
  static let defaultValue: SettingsFontScale = .default
}

private struct FleetAppLightMotionEnvironmentKey: EnvironmentKey {
  static let defaultValue: Bool = false
}

extension EnvironmentValues {
  /// Relative device font scale (`0.9 / 1.0 / 1.15`), always multiplied on top of system Dynamic Type.
  var fleetFontScale: SettingsFontScale {
    get { self[FleetFontScaleEnvironmentKey.self] }
    set { self[FleetFontScaleEnvironmentKey.self] = newValue }
  }

  /// App-level `lightMotion` request (`false` when undetermined). Consumers OR this with `accessibilityReduceMotion`.
  var fleetAppLightMotion: Bool {
    get { self[FleetAppLightMotionEnvironmentKey.self] }
    set { self[FleetAppLightMotionEnvironmentKey.self] = newValue }
  }
}

/// Applies device colorMode, relative fontScale, resolved locale (auto stays device-locale-based),
/// and app lightMotion at the app root without overriding system Dynamic Type.
struct FleetDisplayEnvironmentModifier: ViewModifier {
  @ObservedObject var appearanceStore: DeviceAppearanceStore
  @ObservedObject var displayStore: DisplaySettingsStore
  let deviceLocaleIdentifier: () -> String

  init(
    environment: SettingsSessionEnvironment,
    deviceLocaleIdentifier: @escaping () -> String = {
      Locale.preferredLanguages.first ?? Locale.autoupdatingCurrent.identifier
    }
  ) {
    self._appearanceStore = ObservedObject(wrappedValue: environment.appearanceStore)
    self._displayStore = ObservedObject(wrappedValue: environment.displayStore)
    self.deviceLocaleIdentifier = deviceLocaleIdentifier
  }

  private var preferredScheme: ColorScheme? {
    switch appearanceStore.colorMode {
    case .system: return nil
    case .light: return .light
    case .dark: return .dark
    }
  }

  func body(content: Content) -> some View {
    let resolved = displayStore.resolvedLanguage(deviceLocaleIdentifier: deviceLocaleIdentifier())
    content
      .preferredColorScheme(preferredScheme)
      .environment(\.locale, Locale(identifier: resolved == .ko ? "ko" : "en"))
      .environment(\.fleetFontScale, appearanceStore.fontScale)
      .environment(\.fleetAppLightMotion, displayStore.moreSnapshotLightMotion)
  }
}

extension View {
  func fleetDisplayEnvironment(_ environment: SettingsSessionEnvironment) -> some View {
    modifier(FleetDisplayEnvironmentModifier(environment: environment))
  }
}
