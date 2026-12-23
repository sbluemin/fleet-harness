import Foundation
import Combine

// MARK: - Device-local appearance storage & store

protocol DeviceAppearanceStorage: AnyObject, Sendable {
  func string(forKey key: String) -> String?
  func set(_ value: String?, forKey key: String)
}

enum DeviceAppearanceStorageKey {
  static let colorMode = "fleet.mobile.appearance.colorMode"
  static let fontScale = "fleet.mobile.appearance.fontScale"
}

final class UserDefaultsDeviceAppearanceStorage: DeviceAppearanceStorage, @unchecked Sendable {
  private let defaults: UserDefaults

  init(defaults: UserDefaults) {
    self.defaults = defaults
  }

  func string(forKey key: String) -> String? { defaults.string(forKey: key) }

  func set(_ value: String?, forKey key: String) {
    if let value { defaults.set(value, forKey: key) }
    else { defaults.removeObject(forKey: key) }
  }
}

@MainActor
final class DeviceAppearanceStore: ObservableObject {
  @Published private(set) var snapshot: DeviceAppearanceSnapshot
  private let storage: any DeviceAppearanceStorage

  init(storage: any DeviceAppearanceStorage) {
    self.storage = storage
    let storedColor = storage.string(forKey: DeviceAppearanceStorageKey.colorMode)
      .flatMap(SettingsColorMode.init(rawValue:)) ?? .system
    let storedFont = storage.string(forKey: DeviceAppearanceStorageKey.fontScale)
      .flatMap(SettingsFontScale.init(rawValue:)) ?? .default
    self.snapshot = DeviceAppearanceSnapshot(colorMode: storedColor, fontScale: storedFont)
  }

  var colorMode: SettingsColorMode { snapshot.colorMode }
  var fontScale: SettingsFontScale { snapshot.fontScale }

  func setColorMode(_ mode: SettingsColorMode) {
    guard snapshot.colorMode != mode else { return }
    snapshot = DeviceAppearanceSnapshot(colorMode: mode, fontScale: snapshot.fontScale)
    storage.set(mode.rawValue, forKey: DeviceAppearanceStorageKey.colorMode)
  }

  func setFontScale(_ scale: SettingsFontScale) {
    guard snapshot.fontScale != scale else { return }
    snapshot = DeviceAppearanceSnapshot(colorMode: snapshot.colorMode, fontScale: scale)
    storage.set(scale.rawValue, forKey: DeviceAppearanceStorageKey.fontScale)
  }
}

// MARK: - Display server transport & store

struct SettingsHTTPResponse: Equatable, Sendable {
  let status: Int
  let body: Data
}

/// Injected transport port bound to a pinned session for `GET` / `PUT /api/v1/settings/global`.
protocol DisplaySettingsTransportPort: Sendable {
  func fetchGlobalSettings(session: SettingsBoundSession) async throws -> SettingsHTTPResponse
  func updateGlobalSettings(
    session: SettingsBoundSession,
    payload: DisplaySettingsMutationPayload
  ) async throws -> SettingsHTTPResponse
}

enum DisplaySettingsLoadStatus: Equatable, Sendable {
  case idle
  case loading
  case ready
  case failed
  case unavailable
}

@MainActor
final class DisplaySettingsStore: ObservableObject {
  @Published private(set) var ownerResolution: DisplaySettingsOwnerResolution = .unavailable(reason: .homeRegistrationUndetermined)
  @Published private(set) var loadStatus: DisplaySettingsLoadStatus = .unavailable
  @Published private(set) var state: DisplaySettingsValue?
  @Published private(set) var languageProvided: Bool = false
  @Published private(set) var lightMotionProvided: Bool = false
  @Published private(set) var admiralExperiment: Bool?
  @Published private(set) var savingFields: Set<DisplaySettingsField> = []
  @Published private(set) var fieldErrors: [DisplaySettingsField: String] = [:]
  @Published private(set) var retryablePayloads: [DisplaySettingsField: DisplaySettingsMutationPayload] = [:]
  @Published private(set) var loadError: String?

  private let transport: any DisplaySettingsTransportPort
  @Published private(set) var ownerEpoch: UInt64 = 0
  private var boundSession: SettingsBoundSession?
  private var loadSequence: UInt64 = 0
  private var admiralRevision: UInt64 = 0
  private var loadTask: Task<Void, Never>?
  private var admiralRefreshTask: Task<Void, Never>?
  private var saveTasks: [DisplaySettingsField: Task<Void, Never>] = [:]

  init(transport: any DisplaySettingsTransportPort) {
    self.transport = transport
  }

  deinit {
    loadTask?.cancel()
    admiralRefreshTask?.cancel()
    for task in saveTasks.values { task.cancel() }
  }

  var isSaving: Bool { !savingFields.isEmpty }

  var latestError: String? {
    fieldErrors[.language] ?? fieldErrors[.lightMotion] ?? loadError
  }

  var isReadOnlyOwner: Bool {
    switch ownerResolution {
    case .unavailable(.registeredHomeInsufficientAccess),
         .unavailable(.activeConsoleInsufficientAccess):
      return true
    default:
      return false
    }
  }

  /// The server answered but does not expose a writable `lightMotion`.
  /// Never true for monitoring sessions, whose settings are not loaded.
  var isLightMotionUnsupportedByServer: Bool {
    loadStatus == .ready && !lightMotionProvided
  }

  var appLightMotion: Bool? {
    guard loadStatus == .ready, let state else { return nil }
    return state.lightMotion
  }

  var admiralEnabled: Bool {
    admiralExperiment == true
  }

  /// Applies a real-time `settings:experiments` WebSocket update for pre-promotion servers.
  func applyRemoteAdmiralExperiment(_ enabled: Bool) {
    guard let session = boundSession, session.canAccessDisplaySettings else { return }
    admiralRevision &+= 1
    admiralRefreshTask?.cancel()
    admiralRefreshTask = nil
    if admiralExperiment != enabled {
      admiralExperiment = enabled
    }
    if var current = state, current.admiralExperiment != enabled {
      current.admiralExperiment = enabled
      state = current
    }
  }

  /// Quietly resyncs only `admiralExperiment` after a socket reconnect without disturbing
  /// `loadStatus`, `loadError`, or other settings. Preserves the last confirmed value on failure
  /// and ignores stale responses superseded by a newer socket update.
  func refreshAdmiralExperimentQuietly() async {
    guard let session = boundSession, session.canAccessDisplaySettings else { return }
    admiralRefreshTask?.cancel()
    let expectedEpoch = ownerEpoch
    let expectedIdentity = session.identity
    let expectedAdmiralRevision = admiralRevision
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        guard !Task.isCancelled, session.canAccessDisplaySettings else { return }
        let response = try await self.transport.fetchGlobalSettings(session: session)
        guard !Task.isCancelled,
              self.isStillActiveSession(expectedIdentity, expectedEpoch: expectedEpoch),
              self.admiralRevision == expectedAdmiralRevision else {
          return
        }
        let decoded = try DisplaySettingsCodec.decodeGetResponse(
          status: response.status,
          body: response.body
        )
        guard !Task.isCancelled,
              self.isStillActiveSession(expectedIdentity, expectedEpoch: expectedEpoch),
              self.admiralRevision == expectedAdmiralRevision else {
          return
        }
        let enabled = decoded.value.admiralExperiment
        if self.admiralExperiment != enabled {
          self.admiralExperiment = enabled
        }
        if var current = self.state, current.admiralExperiment != enabled {
          current.admiralExperiment = enabled
          self.state = current
        }
      } catch {
        // Keep the last confirmed Admiral availability across transient reconnect read failures.
      }
    }
    admiralRefreshTask = task
    await task.value
  }

  var moreSnapshotLightMotion: Bool { appLightMotion ?? false }

  func motionState(systemReduceMotion: Bool) -> SettingsMotionState {
    SettingsMotionState(appLightMotion: appLightMotion, systemReduceMotion: systemReduceMotion)
  }

  func resolvedLanguage(deviceLocaleIdentifier: String) -> ResolvedSettingsLanguage {
    let preference = (loadStatus == .ready && languageProvided)
      ? (state?.language ?? .auto)
      : FleetAppLanguage.persistedConfirmedPreference
    return ResolvedSettingsLanguage.resolve(
      preference: preference,
      deviceLocaleIdentifier: deviceLocaleIdentifier
    )
  }

  func canWrite(_ field: DisplaySettingsField) -> Bool {
    guard loadStatus == .ready, state != nil else { return false }
    guard let session = boundSession, session.canAccessDisplaySettings else { return false }
    guard !savingFields.contains(field) else { return false }
    switch field {
    case .language: return languageProvided
    case .lightMotion: return lightMotionProvided
    }
  }

  func syncOwner(
    homeRegistration: HomeRegistrationState,
    homeSession: SettingsBoundSession?,
    activeSession: SettingsBoundSession?
  ) {
    let resolved = DisplaySettingsOwnerResolver.resolve(
      homeRegistration: homeRegistration,
      homeSession: homeSession,
      activeSession: activeSession
    )
    if resolved.resolution == ownerResolution {
      // Re-check live validity even when metadata matches.
      if let current = boundSession, !current.canAccessDisplaySettings {
        invalidateCurrentOwner(nextResolution: .unavailable(reason: .registeredHomeOfflineOrInvalid), nextSession: nil)
      }
      return
    }
    invalidateCurrentOwner(nextResolution: resolved.resolution, nextSession: resolved.boundSession)
  }

  func revokeCurrentOwner(reason: DisplayOwnerUnavailableReason = .registeredHomeOfflineOrInvalid) {
    invalidateCurrentOwner(nextResolution: .unavailable(reason: reason), nextSession: nil)
  }

  func loadIfNeeded() async {
    guard loadStatus == .idle || loadStatus == .failed else { return }
    await load()
  }

  func load(expectedEpoch: UInt64? = nil) async {
    if let expectedEpoch, expectedEpoch != ownerEpoch { return }
    guard let session = boundSession, session.canAccessDisplaySettings else {
      if boundSession != nil {
        invalidateCurrentOwner(nextResolution: .unavailable(reason: .registeredHomeOfflineOrInvalid), nextSession: nil)
      } else {
        loadStatus = .unavailable
      }
      return
    }
    guard savingFields.isEmpty else { return }

    loadTask?.cancel()
    let expectedEpoch = ownerEpoch
    let expectedIdentity = session.identity
    loadSequence &+= 1
    let expectedLoadSequence = loadSequence
    let expectedAdmiralRevision = admiralRevision
    loadStatus = .loading
    loadError = nil

    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        guard !Task.isCancelled, session.canAccessDisplaySettings else { return }
        let response = try await self.transport.fetchGlobalSettings(session: session)
        guard !Task.isCancelled,
              self.isStillActiveSession(expectedIdentity, expectedEpoch: expectedEpoch),
              self.loadSequence == expectedLoadSequence,
              self.savingFields.isEmpty else {
          return
        }
        let decoded = try DisplaySettingsCodec.decodeGetResponse(
          status: response.status,
          body: response.body
        )
        guard !Task.isCancelled,
              self.isStillActiveSession(expectedIdentity, expectedEpoch: expectedEpoch),
              self.loadSequence == expectedLoadSequence,
              self.savingFields.isEmpty else {
          return
        }
        var resolvedValue = decoded.value
        if self.admiralRevision == expectedAdmiralRevision {
          self.admiralExperiment = decoded.value.admiralExperiment
        } else if let latestAdmiral = self.admiralExperiment {
          resolvedValue.admiralExperiment = latestAdmiral
        }
        self.state = resolvedValue
        self.languageProvided = decoded.languageProvided
        self.lightMotionProvided = decoded.lightMotionProvided
        if decoded.languageProvided {
          FleetAppLanguage.recordConfirmedPreference(decoded.value.language)
        }
        self.fieldErrors = [:]
        self.retryablePayloads = [:]
        self.loadError = nil
        self.loadStatus = .ready
      } catch is CancellationError {
        return
      } catch {
        guard !Task.isCancelled,
              self.isStillActiveSession(expectedIdentity, expectedEpoch: expectedEpoch),
              self.loadSequence == expectedLoadSequence else {
          return
        }
        self.loadError = Self.formatError(error)
        self.loadStatus = .failed
      }
    }

    loadTask = task
    await task.value
  }

  @discardableResult
  func setLanguage(
    _ preference: SettingsLanguagePreference,
    expectedEpoch: UInt64? = nil
  ) async -> Bool {
    await saveField(.language(preference), expectedEpoch: expectedEpoch)
  }

  @discardableResult
  func setLightMotion(
    _ enabled: Bool,
    expectedEpoch: UInt64? = nil
  ) async -> Bool {
    await saveField(.lightMotion(enabled), expectedEpoch: expectedEpoch)
  }

  @discardableResult
  func retry(
    _ field: DisplaySettingsField,
    expectedEpoch: UInt64? = nil
  ) async -> Bool {
    if let expectedEpoch, expectedEpoch != ownerEpoch { return false }
    guard let payload = retryablePayloads[field] else { return false }
    return await saveField(payload, expectedEpoch: expectedEpoch)
  }

  @discardableResult
  func saveField(
    _ payload: DisplaySettingsMutationPayload,
    expectedEpoch: UInt64? = nil
  ) async -> Bool {
    if let expectedEpoch, expectedEpoch != ownerEpoch { return false }
    let field = payload.field
    guard canWrite(field),
          let session = boundSession,
          session.canAccessDisplaySettings,
          let currentState = state else {
      return false
    }

    let expectedEpoch = ownerEpoch
    let expectedIdentity = session.identity
    loadSequence &+= 1
    loadTask?.cancel()
    loadTask = nil

    let previousLanguage = currentState.language
    let previousLightMotion = currentState.lightMotion

    var optimistic = currentState
    switch payload {
    case .language(let nextLanguage): optimistic.language = nextLanguage
    case .lightMotion(let nextLightMotion): optimistic.lightMotion = nextLightMotion
    }
    state = optimistic
    savingFields.insert(field)
    fieldErrors.removeValue(forKey: field)
    retryablePayloads.removeValue(forKey: field)

    var didSucceed = false
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        guard !Task.isCancelled, session.canAccessDisplaySettings else { return }
        let response = try await self.transport.updateGlobalSettings(session: session, payload: payload)
        guard !Task.isCancelled,
              self.isStillActiveSession(expectedIdentity, expectedEpoch: expectedEpoch) else {
          return
        }
        let confirmed = try DisplaySettingsCodec.decodePutResponse(
          status: response.status,
          body: response.body,
          expectedField: field
        )
        guard !Task.isCancelled,
              self.isStillActiveSession(expectedIdentity, expectedEpoch: expectedEpoch) else {
          return
        }
        self.savingFields.remove(field)
        self.saveTasks.removeValue(forKey: field)
        if var merged = self.state {
          switch confirmed {
          case .language(let confirmedLanguage):
            merged.language = confirmedLanguage
            FleetAppLanguage.recordConfirmedPreference(confirmedLanguage)
          case .lightMotion(let confirmedLightMotion): merged.lightMotion = confirmedLightMotion
          }
          self.state = merged
        }
        self.fieldErrors.removeValue(forKey: field)
        self.retryablePayloads.removeValue(forKey: field)
        didSucceed = true
      } catch is CancellationError {
        return
      } catch {
        guard !Task.isCancelled,
              self.isStillActiveSession(expectedIdentity, expectedEpoch: expectedEpoch) else {
          return
        }
        self.savingFields.remove(field)
        self.saveTasks.removeValue(forKey: field)
        if var reverted = self.state {
          switch field {
          case .language: reverted.language = previousLanguage
          case .lightMotion: reverted.lightMotion = previousLightMotion
          }
          self.state = reverted
        }
        self.fieldErrors[field] = Self.formatError(error)
        self.retryablePayloads[field] = payload
        didSucceed = false
      }
    }

    saveTasks[field] = task
    await task.value
    return didSucceed
  }

  private func invalidateCurrentOwner(
    nextResolution: DisplaySettingsOwnerResolution,
    nextSession: SettingsBoundSession?
  ) {
    ownerEpoch &+= 1
    loadSequence &+= 1
    admiralRevision &+= 1
    loadTask?.cancel()
    loadTask = nil
    admiralRefreshTask?.cancel()
    admiralRefreshTask = nil
    for task in saveTasks.values { task.cancel() }
    saveTasks.removeAll()

    ownerResolution = nextResolution
    boundSession = nextSession
    state = nil
    languageProvided = false
    lightMotionProvided = false
    admiralExperiment = nil
    FleetAppLanguage.clearSessionPreference()
    savingFields = []
    fieldErrors = [:]
    retryablePayloads = [:]
    loadError = nil
    loadStatus = (nextSession != nil) ? .idle : .unavailable
  }

  private func isStillActiveSession(
    _ expectedIdentity: SettingsSessionIdentity,
    expectedEpoch: UInt64
  ) -> Bool {
    guard ownerEpoch == expectedEpoch,
          let current = boundSession,
          current.identity == expectedIdentity,
          current.canAccessDisplaySettings else {
      return false
    }
    return true
  }

  private static func formatError(_ error: Error) -> String {
    if let codecError = error as? DisplaySettingsCodecError {
      switch codecError {
      case .httpStatus(let status, let message):
        return (message?.isEmpty == false) ? message! : "HTTP \(status)"
      case .invalidJSON: return "Invalid settings response"
      case .missingStateWrapper: return "Invalid settings mutation response"
      case .invalidFieldType(let field): return "Invalid value for \(field.rawValue)"
      case .invalidLanguageValue(let raw): return "Unsupported language: \(raw)"
      }
    }
    return error.localizedDescription
  }
}
