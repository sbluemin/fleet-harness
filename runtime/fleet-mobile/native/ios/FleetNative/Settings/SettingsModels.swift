import Foundation
import CoreGraphics

enum SettingsColorMode: String, Codable, CaseIterable, Equatable, Hashable, Sendable {
  case system
  case light
  case dark
}

enum SettingsFontScale: String, Codable, CaseIterable, Equatable, Hashable, Sendable {
  case small
  case `default`
  case large

  /// `theme.css` (`--m-font-scale`): multiplied on top of system Dynamic Type.
  var multiplier: CGFloat {
    switch self {
    case .small: return 0.9
    case .default: return 1.0
    case .large: return 1.15
    }
  }

  var previewBasePointSize: CGFloat {
    switch self {
    case .small: return 15.0
    case .default: return 17.0
    case .large: return 19.5
    }
  }
}

struct DeviceAppearanceSnapshot: Equatable, Sendable {
  var colorMode: SettingsColorMode
  var fontScale: SettingsFontScale

  static let `default` = DeviceAppearanceSnapshot(colorMode: .system, fontScale: .default)
}

enum SettingsLanguagePreference: String, Codable, CaseIterable, Equatable, Hashable, Sendable {
  case auto
  case en
  case ko
}

enum ResolvedSettingsLanguage: String, Equatable, Hashable, Sendable {
  case ko
  case en

  static func resolve(
    preference: SettingsLanguagePreference,
    deviceLocaleIdentifier: String
  ) -> ResolvedSettingsLanguage {
    switch preference {
    case .ko: return .ko
    case .en: return .en
    case .auto: return resolveDeviceLocale(deviceLocaleIdentifier)
    }
  }

  /// Only `ko` or `ko-*` resolves to Korean; all other locales resolve to English.
  static func resolveDeviceLocale(_ identifier: String) -> ResolvedSettingsLanguage {
    let normalized = identifier
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: "_", with: "-")
      .lowercased()
    return (normalized == "ko" || normalized.hasPrefix("ko-")) ? .ko : .en
  }
}

/// Single source of truth for the active app UI language across strings, errors, and API requests.
/// Only confirmed server preferences are persisted to `UserDefaults`; optimistic in-flight edits
/// are never persisted, and `.auto` always resolves live against the current device locale.
enum FleetAppLanguage {
  private static let lock = NSLock()
  private static let defaultsKey = "fleet.mobile.display.confirmedLanguagePreference"
  private static var sessionConfirmedPreference: SettingsLanguagePreference?

  static var persistedConfirmedPreference: SettingsLanguagePreference {
    lock.lock()
    defer { lock.unlock() }
    guard let raw = UserDefaults.standard.string(forKey: defaultsKey),
          let pref = SettingsLanguagePreference(rawValue: raw) else {
      return .auto
    }
    return pref
  }

  static func recordConfirmedPreference(_ preference: SettingsLanguagePreference) {
    lock.lock()
    defer { lock.unlock() }
    sessionConfirmedPreference = preference
    UserDefaults.standard.set(preference.rawValue, forKey: defaultsKey)
  }

  static func clearSessionPreference() {
    lock.lock()
    defer { lock.unlock() }
    sessionConfirmedPreference = nil
  }

  static func resetForTesting() {
    lock.lock()
    defer { lock.unlock() }
    sessionConfirmedPreference = nil
    UserDefaults.standard.removeObject(forKey: defaultsKey)
  }

  static var effectivePreference: SettingsLanguagePreference {
    lock.lock()
    let session = sessionConfirmedPreference
    lock.unlock()
    return session ?? persistedConfirmedPreference
  }

  static var resolved: ResolvedSettingsLanguage {
    let device = Locale.preferredLanguages.first ?? Locale.autoupdatingCurrent.identifier
    return ResolvedSettingsLanguage.resolve(preference: effectivePreference, deviceLocaleIdentifier: device)
  }

  static var resolvedLocaleIdentifier: String {
    resolved == .ko ? "ko" : "en"
  }

  static var isKorean: Bool {
    resolved == .ko
  }
}

enum DisplaySettingsField: String, CaseIterable, Equatable, Hashable, Sendable {
  case language
  case lightMotion
  case admiralExperiment
}

struct DisplaySettingsValue: Equatable, Sendable {
  var language: SettingsLanguagePreference
  var lightMotion: Bool
  var admiralExperiment: Bool

  init(
    language: SettingsLanguagePreference,
    lightMotion: Bool,
    admiralExperiment: Bool = false
  ) {
    self.language = language
    self.lightMotion = lightMotion
    self.admiralExperiment = admiralExperiment
  }
}

enum DisplaySettingsMutationPayload: Equatable, Sendable {
  case language(SettingsLanguagePreference)
  case lightMotion(Bool)
  case admiralExperiment(Bool)

  var field: DisplaySettingsField {
    switch self {
    case .language: return .language
    case .lightMotion: return .lightMotion
    case .admiralExperiment: return .admiralExperiment
    }
  }

  func encodeSingleFieldJSON() throws -> Data {
    let object: [String: Any]
    switch self {
    case .language(let preference):
      object = ["language": preference.rawValue]
    case .lightMotion(let enabled):
      object = ["lightMotion": enabled]
    case .admiralExperiment(let enabled):
      object = ["experiments": ["admiral": enabled]]
    }
    return try JSONSerialization.data(withJSONObject: object, options: [])
  }
}

enum DisplaySettingsConfirmedField: Equatable, Sendable {
  case language(SettingsLanguagePreference)
  case lightMotion(Bool)
  case admiralExperiment(Bool)
}

struct DecodedDisplaySettingsGet: Equatable, Sendable {
  let value: DisplaySettingsValue
  let languageProvided: Bool
  let lightMotionProvided: Bool
  let admiralExperimentProvided: Bool

  init(
    value: DisplaySettingsValue,
    languageProvided: Bool,
    lightMotionProvided: Bool,
    admiralExperimentProvided: Bool = false
  ) {
    self.value = value
    self.languageProvided = languageProvided
    self.lightMotionProvided = lightMotionProvided
    self.admiralExperimentProvided = admiralExperimentProvided
  }
}

enum DisplaySettingsCodecError: Error, Equatable, Sendable {
  case httpStatus(Int, message: String?)
  case invalidJSON
  case missingStateWrapper
  case invalidFieldType(DisplaySettingsField)
  case invalidLanguageValue(String)
}

enum DisplaySettingsCodec {
  static func decodeGetResponse(status: Int, body: Data) throws -> DecodedDisplaySettingsGet {
    try assertSuccess(status: status, body: body)
    guard let object = try parseJSONObject(body) else {
      throw DisplaySettingsCodecError.invalidJSON
    }

    let language: SettingsLanguagePreference
    let languageProvided: Bool
    if let raw = object["language"] as? String,
       let parsed = SettingsLanguagePreference(rawValue: raw) {
      language = parsed
      languageProvided = true
    } else {
      language = .auto
      languageProvided = false
    }

    let lightMotion: Bool
    let lightMotionProvided: Bool
    if let rawLightMotion = object["lightMotion"] {
      if let parsed = strictBool(rawLightMotion) {
        lightMotion = parsed
        lightMotionProvided = true
      } else {
        lightMotion = false
        lightMotionProvided = false
      }
    } else {
      // Legacy read-only fallback; never enables writes (`lightMotionProvided == false`).
      let legacyReduce = strictBool(object["reduceMotion"]) == true
      let legacyCalm = strictBool(object["calmAvatars"]) == true
      lightMotion = legacyReduce || legacyCalm
      lightMotionProvided = false
    }

    let admiralExperiment: Bool
    let admiralExperimentProvided: Bool
    if let experimentsObj = object["experiments"] as? [String: Any],
       let rawAdmiral = experimentsObj["admiral"],
       let parsed = strictBool(rawAdmiral) {
      admiralExperiment = parsed
      admiralExperimentProvided = true
    } else {
      admiralExperiment = false
      admiralExperimentProvided = false
    }

    return DecodedDisplaySettingsGet(
      value: DisplaySettingsValue(
        language: language,
        lightMotion: lightMotion,
        admiralExperiment: admiralExperiment
      ),
      languageProvided: languageProvided,
      lightMotionProvided: lightMotionProvided,
      admiralExperimentProvided: admiralExperimentProvided
    )
  }

  static func decodePutResponse(
    status: Int,
    body: Data,
    expectedField: DisplaySettingsField
  ) throws -> DisplaySettingsConfirmedField {
    try assertSuccess(status: status, body: body)
    guard let root = try parseJSONObject(body) else {
      throw DisplaySettingsCodecError.invalidJSON
    }
    guard let stateObject = root["state"] as? [String: Any] else {
      throw DisplaySettingsCodecError.missingStateWrapper
    }
    switch expectedField {
    case .language:
      guard let raw = stateObject["language"] as? String else {
        throw DisplaySettingsCodecError.invalidFieldType(.language)
      }
      guard let parsed = SettingsLanguagePreference(rawValue: raw) else {
        throw DisplaySettingsCodecError.invalidLanguageValue(raw)
      }
      return .language(parsed)
    case .lightMotion:
      guard let parsed = strictBool(stateObject["lightMotion"]) else {
        throw DisplaySettingsCodecError.invalidFieldType(.lightMotion)
      }
      return .lightMotion(parsed)
    case .admiralExperiment:
      guard let experimentsObj = stateObject["experiments"] as? [String: Any],
            let parsed = strictBool(experimentsObj["admiral"]) else {
        throw DisplaySettingsCodecError.invalidFieldType(.admiralExperiment)
      }
      return .admiralExperiment(parsed)
    }
  }

  private static func assertSuccess(status: Int, body: Data) throws {
    guard (200..<300).contains(status) else {
      let message = (try? parseJSONObject(body))?["error"] as? String
      throw DisplaySettingsCodecError.httpStatus(status, message: message)
    }
  }

  private static func parseJSONObject(_ data: Data) throws -> [String: Any]? {
    let raw: Any
    do {
      raw = try JSONSerialization.jsonObject(with: data, options: [])
    } catch {
      throw DisplaySettingsCodecError.invalidJSON
    }
    return raw as? [String: Any]
  }

  private static func strictBool(_ value: Any?) -> Bool? {
    guard let number = value as? NSNumber else { return nil }
    guard CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
    return number.boolValue
  }
}

enum SettingsAccessGrade: String, Equatable, Hashable, Sendable {
  case full
  case monitoring
}

struct SettingsSessionIdentity: Equatable, Hashable, Sendable {
  let consoleId: String
  let accountKey: String
  let sessionKey: String
  let generation: UInt64
  let accessGrade: SettingsAccessGrade
}

/// Pinned session handle with a live validity probe (never relies on a stale boolean snapshot alone).
struct SettingsBoundSession: Sendable {
  let identity: SettingsSessionIdentity
  private let liveValidity: @Sendable () -> Bool

  init(
    identity: SettingsSessionIdentity,
    isValid: @escaping @Sendable () -> Bool
  ) {
    self.identity = identity
    self.liveValidity = isValid
  }

  var isValidNow: Bool { liveValidity() }
  var canAccessDisplaySettings: Bool { isValidNow && identity.accessGrade == .full }
}

enum HomeRegistrationState: Equatable, Sendable {
  case undetermined
  case unregistered
  case registered(homeConsoleId: String)
}

enum DisplayOwnerUnavailableReason: Equatable, Sendable {
  case homeRegistrationUndetermined
  case registeredHomeMissingHandle
  case registeredHomeOfflineOrInvalid
  case registeredHomeInsufficientAccess
  case noActiveConsole
  case activeConsoleInvalid
  case activeConsoleInsufficientAccess
}

enum DisplaySettingsOwnerResolution: Equatable, Sendable {
  case resolved(ownerConsoleId: String, identity: SettingsSessionIdentity)
  case unavailable(reason: DisplayOwnerUnavailableReason)

  var identity: SettingsSessionIdentity? {
    if case .resolved(_, let identity) = self { return identity }
    return nil
  }

  var ownerConsoleId: String? {
    if case .resolved(let ownerConsoleId, _) = self { return ownerConsoleId }
    return nil
  }
}

enum DisplaySettingsOwnerResolver {
  static func resolve(
    homeRegistration: HomeRegistrationState,
    homeSession: SettingsBoundSession?,
    activeSession: SettingsBoundSession?
  ) -> (resolution: DisplaySettingsOwnerResolution, boundSession: SettingsBoundSession?) {
    switch homeRegistration {
    case .undetermined:
      return (.unavailable(reason: .homeRegistrationUndetermined), nil)

    case .registered(let homeConsoleId):
      guard let homeSession, homeSession.identity.consoleId == homeConsoleId else {
        return (.unavailable(reason: .registeredHomeMissingHandle), nil)
      }
      guard homeSession.isValidNow else {
        return (.unavailable(reason: .registeredHomeOfflineOrInvalid), nil)
      }
      guard homeSession.identity.accessGrade == .full else {
        return (.unavailable(reason: .registeredHomeInsufficientAccess), nil)
      }
      return (.resolved(ownerConsoleId: homeConsoleId, identity: homeSession.identity), homeSession)

    case .unregistered:
      guard let activeSession else {
        return (.unavailable(reason: .noActiveConsole), nil)
      }
      guard activeSession.isValidNow else {
        return (.unavailable(reason: .activeConsoleInvalid), nil)
      }
      guard activeSession.identity.accessGrade == .full else {
        return (.unavailable(reason: .activeConsoleInsufficientAccess), nil)
      }
      return (.resolved(ownerConsoleId: activeSession.identity.consoleId, identity: activeSession.identity), activeSession)
    }
  }
}

struct SettingsMotionState: Equatable, Sendable {
  let appLightMotion: Bool?
  let systemReduceMotion: Bool

  var isReducedMotion: Bool { (appLightMotion ?? false) || systemReduceMotion }
  /// Value injected into `MoreInputSnapshot.lightMotion` (undetermined -> `false`).
  var moreSnapshotLightMotion: Bool { appLightMotion ?? false }
}

enum SettingsConsoleStatus: Equatable, Sendable {
  case connected
  case reconnecting
  case offline
  case unpaired
  case custom(String)
}

struct SettingsConsoleSummary: Equatable, Sendable {
  let id: String
  let name: String
  let detail: String?
  let monogram: String
  let toneIndex: Int
  let status: SettingsConsoleStatus
  let accessGrade: SettingsAccessGrade?

  init(
    id: String,
    name: String,
    detail: String? = nil,
    monogram: String? = nil,
    toneIndex: Int = 0,
    status: SettingsConsoleStatus = .connected,
    accessGrade: SettingsAccessGrade? = nil
  ) {
    self.id = id
    self.name = name
    self.detail = detail
    self.monogram = monogram ?? ConsoleMonogram.letters(for: name)
    self.toneIndex = toneIndex
    self.status = status
    self.accessGrade = accessGrade
  }
}

enum SettingsSectionGroup: String, CaseIterable, Equatable, Hashable, Sendable {
  case featured
  case display
  case agent
  case use
  case about
}

enum SettingsRowIcon: String, Equatable, Hashable, Sendable {
  case globe, moon, sun, monitor, text, spark, gate, chat, chart, harness, remote, flask, info, help, models, plugins, console
}

struct SettingsSubScreen: Identifiable, Equatable, Sendable {
  let id: String
  let title: String
}

enum SettingsLayoutMode: Equatable, Sendable {
  case phone
  case split
}

struct SettingsReturnOrigin: Equatable, Sendable {
  let id: String
  let tabId: String?
  let destinationId: String?
  let splitSelectionId: String?
  let focusId: String?
  let visitGeneration: UInt64

  init(
    id: String,
    tabId: String? = nil,
    destinationId: String? = nil,
    splitSelectionId: String? = nil,
    focusId: String? = nil,
    visitGeneration: UInt64
  ) {
    self.id = id
    self.tabId = tabId
    self.destinationId = destinationId
    self.splitSelectionId = splitSelectionId
    self.focusId = focusId
    self.visitGeneration = visitGeneration
  }
}

enum SettingsChoicePopup: String, Identifiable, Equatable, Sendable {
  case colorMode
  case fontScale
  case language

  var id: String { rawValue }
}

enum SettingsSearchEngine {
  static func tokenize(_ query: String) -> [String] {
    query
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .lowercased()
      .components(separatedBy: .whitespacesAndNewlines)
      .filter { !$0.isEmpty }
  }

  static func matches(tokens: [String], parts: [String?]) -> Bool {
    guard !tokens.isEmpty else { return true }
    let haystack = parts
      .compactMap { part -> String? in
        guard let part, !part.isEmpty else { return nil }
        return part
      }
      .joined(separator: " ")
      .lowercased()
    return tokens.allSatisfy { haystack.contains($0) }
  }
}
