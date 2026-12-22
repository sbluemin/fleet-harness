import Foundation
import Combine

// MARK: - Console Status, Usage/Quota, Model Roster, Release Notes DTOs

struct SettingsConsoleStatusInfo: Equatable, Sendable {
  let name: String
  let workspaces: Int
  let version: String
  let channel: String
  let updateAvailable: Bool
  let latestVersion: String?
  let shellUpdateRequired: Bool
  let port: Int
  let portMode: String
  let requestedPort: Int?
  let effectivePort: Int
  let portHonored: Bool
}

struct SettingsUpdateCheckResult: Equatable, Sendable {
  let updateAvailable: Bool
  let latestVersion: String?
  let shellUpdateRequired: Bool
}

struct SettingsQuotaWindow: Identifiable, Equatable, Sendable {
  let id: String
  let windowId: String
  let scope: String?
  let label: String?
  let usedPercent: Double?
  let resetsAt: Double?
  let pressure: String?
  /// Restates the other windows, so it must not count as a limit of its own.
  var isAggregate = false
}

struct SettingsQuotaSpend: Equatable, Sendable {
  let currency: String
  let spent: String
  let budget: String?
  let usedPercent: Double?
}

struct SettingsQuotaCreditBalance: Equatable, Sendable {
  let unlimited: Bool
  let balance: String?
  let overageLimitReached: Bool
}

struct SettingsQuotaProvider: Identifiable, Equatable, Sendable {
  let id: String
  let status: String
  let plan: String?
  let windows: [SettingsQuotaWindow]
  let spend: SettingsQuotaSpend?
  let creditBalance: SettingsQuotaCreditBalance?
  let fetchedAt: Double?
  let message: String?

  var hasReadableWindows: Bool {
    (status == "ok" || status == "stale") && (!windows.isEmpty || spend != nil || creditBalance != nil)
  }
}

struct SettingsCodexAccountRow: Identifiable, Equatable, Sendable {
  let id: String
  let primary: Bool
  let shortTag: String
  let email: String?
  let workspace: String?
  let quota: SettingsQuotaProvider
  let refreshing: Bool

  var needsLogin: Bool {
    quota.status == "expired" || quota.status == "signed_out" || quota.status == "not_connected"
  }
}

struct SettingsQuotaSummary: Equatable, Sendable {
  let providers: [SettingsQuotaProvider]
  let codexSelectedId: String?
  let codexAccounts: [SettingsCodexAccountRow]
}

struct SettingsCodexAccountSelectResult: Equatable, Sendable {
  let summary: SettingsQuotaSummary
  let revalidating: Bool
}

enum SettingsCodexAccountSelectError: Equatable, Sendable {
  case accountsChanged
  case failed
}

struct SettingsModelRow: Identifiable, Equatable, Sendable {
  let id: String
  let label: String
  let launchModel: String?
  let contextWindow: Int?
  let efforts: [String]
}

struct SettingsModelGroup: Identifiable, Equatable, Sendable {
  let id: String
  let label: String
  let rows: [SettingsModelRow]
}

enum SettingsModelSpeed: String, Equatable, Sendable, CaseIterable {
  case standard = "standard"
  case fast = "fast"
  case ultrafast = "ultrafast"

  var wireTier: String? {
    switch self {
    case .standard: return nil
    case .fast: return "fast"
    case .ultrafast: return "ultrafast"
    }
  }
}

struct SettingsModelPoolEntry: Identifiable, Equatable, Sendable {
  let id: String
  /// `nil` means all supported effort levels in the model's ladder are enabled.
  let efforts: [String]?
  /// `nil` means standard speed.
  let speed: SettingsModelSpeed?

  var effectiveSpeed: SettingsModelSpeed {
    speed ?? .standard
  }
}

struct SettingsModelCatalogModel: Identifiable, Equatable, Sendable {
  let id: String
  let name: String
  let contextWindow: Int?
  let fast: Bool
  let ultrafast: Bool
  let description: String?
  let effortLevels: [String]
  /// Published score per effort. An effort without a score has no key.
  var intelligence: [String: Double] = [:]

  var supportedSpeeds: [SettingsModelSpeed] {
    var result: [SettingsModelSpeed] = [.standard]
    if fast { result.append(.fast) }
    if ultrafast { result.append(.ultrafast) }
    return result
  }
}

struct SettingsModelCatalogProvider: Identifiable, Equatable, Sendable {
  let id: String
  let models: [SettingsModelCatalogModel]
}

struct SettingsModelPoolState: Equatable, Sendable {
  let models: [SettingsModelPoolEntry]
  let providerPriority: [String]

  static let empty = SettingsModelPoolState(models: [], providerPriority: [])
}

struct SettingsAgentSettings: Equatable, Sendable {
  let modelPool: SettingsModelPoolState
  let catalogProviders: [SettingsModelCatalogProvider]
  let modelLogin: [String: String?]
  /// Recommended score per role. Older servers do not send it.
  var roleThresholds: [String: Double] = [:]

  var catalogModelMap: [String: SettingsModelCatalogModel] {
    var map: [String: SettingsModelCatalogModel] = [:]
    for provider in catalogProviders {
      for model in provider.models {
        map[model.id] = model
      }
    }
    return map
  }

  var catalogProviderByModelId: [String: String] {
    var map: [String: String] = [:]
    for provider in catalogProviders {
      for model in provider.models {
        map[model.id] = provider.id
      }
    }
    return map
  }
}

enum SettingsRoutingPoolRules {
  static let providerOrder: [String] = ["claude", "codex", "antigravity", "anthropic"]
  static let baseEfforts: Set<String> = ["low", "medium"]
  static let optInEfforts: [String] = ["high", "xhigh", "max", "persistent"]

  static func providerRank(_ providerId: String) -> Int {
    providerOrder.firstIndex(of: providerId) ?? providerOrder.count
  }

  /// Matches `isProviderCatalogVisible` in `fleet-protocol/features/models/runtime/src/model-family.ts`.
  static func isProviderVisible(status: String?, provider: String) -> Bool {
    if provider == "claude" && status == "not_connected" { return true }
    return status != "signed_out" && status != "not_connected"
  }

  static func providerId(forModelId modelId: String, catalog: [String: String]) -> String? {
    if let found = catalog[modelId] { return found }
    guard let range = modelId.range(of: "--") else { return nil }
    let prefix = String(modelId[..<range.lowerBound])
    return prefix.isEmpty ? nil : prefix
  }

  /// Matches `canonicalEffortSelection` in `model-family.ts`.
  /// Returns `nil` when `ladder` is empty, or when the canonical selection is empty or equals the full ladder.
  static func canonicalEffortSelection(ladder: [String], selected: [String]?) -> [String]? {
    guard !ladder.isEmpty else { return nil }
    let chosen = selected ?? ladder
    let opted = Set(optInEfforts.filter { chosen.contains($0) })
    let next = ladder.filter { baseEfforts.contains($0) || opted.contains($0) }
    if next.isEmpty || next.count == ladder.count { return nil }
    return next
  }

  /// Default when adding a model: include up through `high` (omitting `efforts` if that equals the full ladder).
  static func defaultEffortSelection(ladder: [String]) -> [String]? {
    canonicalEffortSelection(ladder: ladder, selected: ["high"])
  }

  static func addModel(
    _ pool: SettingsModelPoolState,
    model: SettingsModelCatalogModel
  ) -> SettingsModelPoolState {
    if pool.models.contains(where: { $0.id == model.id }) { return pool }
    let entry = SettingsModelPoolEntry(
      id: model.id,
      efforts: defaultEffortSelection(ladder: model.effortLevels),
      speed: nil
    )
    return SettingsModelPoolState(
      models: pool.models + [entry],
      providerPriority: pool.providerPriority
    )
  }

  static func removeModel(
    _ pool: SettingsModelPoolState,
    modelId: String,
    catalogProviders: [String: String]
  ) -> SettingsModelPoolState {
    guard pool.models.contains(where: { $0.id == modelId }) else { return pool }
    let remaining = pool.models.filter { $0.id != modelId }
    let removedProvider = providerId(forModelId: modelId, catalog: catalogProviders)
    let stillHasProvider = removedProvider.map { target in
      remaining.contains { providerId(forModelId: $0.id, catalog: catalogProviders) == target }
    } ?? false
    let nextPriority: [String]
    if let removedProvider, !stillHasProvider {
      nextPriority = pool.providerPriority.filter { $0 != removedProvider }
    } else {
      nextPriority = pool.providerPriority
    }
    return SettingsModelPoolState(models: remaining, providerPriority: nextPriority)
  }

  static func toggleEffort(
    _ pool: SettingsModelPoolState,
    modelId: String,
    level: String,
    ladder: [String]
  ) -> SettingsModelPoolState {
    guard optInEfforts.contains(level), ladder.contains(level), !ladder.isEmpty else { return pool }
    guard let index = pool.models.firstIndex(where: { $0.id == modelId }) else { return pool }
    let current = pool.models[index]
    let exposed = current.efforts ?? ladder
    let turnOn = !exposed.contains(level)
    let opted = optInEfforts.filter { $0 == level ? turnOn : exposed.contains($0) }
    let base = ladder.filter { !optInEfforts.contains($0) }
    let nextEfforts = canonicalEffortSelection(ladder: ladder, selected: base + opted)
    var nextModels = pool.models
    nextModels[index] = SettingsModelPoolEntry(
      id: current.id,
      efforts: nextEfforts,
      speed: current.speed
    )
    return SettingsModelPoolState(models: nextModels, providerPriority: pool.providerPriority)
  }

  static func setSpeed(
    _ pool: SettingsModelPoolState,
    modelId: String,
    speed: SettingsModelSpeed,
    model: SettingsModelCatalogModel?
  ) -> SettingsModelPoolState {
    guard let index = pool.models.firstIndex(where: { $0.id == modelId }) else { return pool }
    switch speed {
    case .standard:
      break
    case .fast:
      guard model?.fast == true else { return pool }
    case .ultrafast:
      guard model?.ultrafast == true else { return pool }
    }
    let current = pool.models[index]
    let nextSpeed: SettingsModelSpeed? = (speed == .standard) ? nil : speed
    guard current.speed != nextSpeed else { return pool }
    var nextModels = pool.models
    nextModels[index] = SettingsModelPoolEntry(
      id: current.id,
      efforts: current.efforts,
      speed: nextSpeed
    )
    return SettingsModelPoolState(models: nextModels, providerPriority: pool.providerPriority)
  }

  static func toggleProviderPriority(
    _ pool: SettingsModelPoolState,
    providerId: String
  ) -> SettingsModelPoolState {
    let nextPriority: [String]
    if pool.providerPriority.contains(providerId) {
      nextPriority = pool.providerPriority.filter { $0 != providerId }
    } else {
      nextPriority = pool.providerPriority + [providerId]
    }
    return SettingsModelPoolState(models: pool.models, providerPriority: nextPriority)
  }

  /// Swaps a model with the previous (`direction < 0`) or next (`direction > 0`) entry belonging to the same provider,
  /// leaving all other providers' entries in their original indices.
  static func moveModelWithinProvider(
    _ pool: SettingsModelPoolState,
    modelId: String,
    direction: Int,
    catalogProviders: [String: String]
  ) -> SettingsModelPoolState {
    guard direction != 0,
          let provider = providerId(forModelId: modelId, catalog: catalogProviders) else {
      return pool
    }
    let indices = pool.models.indices.filter {
      providerId(forModelId: pool.models[$0].id, catalog: catalogProviders) == provider
    }
    guard let pos = indices.firstIndex(where: { pool.models[$0].id == modelId }) else { return pool }
    let targetPos = pos + (direction < 0 ? -1 : 1)
    guard indices.indices.contains(targetPos) else { return pool }
    var nextModels = pool.models
    nextModels.swapAt(indices[pos], indices[targetPos])
    return SettingsModelPoolState(models: nextModels, providerPriority: pool.providerPriority)
  }
}

struct SettingsReleaseNoteSection: Identifiable, Equatable, Sendable {
  let id: String
  let heading: String
  let items: [String]
}

struct SettingsReleaseNote: Identifiable, Equatable, Sendable {
  let id: String
  let version: String
  let date: String?
  let sections: [SettingsReleaseNoteSection]
}

// MARK: - Strict JSON Codecs

enum SettingsConsoleExtrasCodecError: Error, Equatable, Sendable {
  case httpStatus(Int, message: String?)
  case invalidJSON
  case invalidPayload
}

enum SettingsConsoleExtrasCodec {
  private static let defaultProviderOrder: [String] = [
    "claude", "codex", "antigravity", "anthropic",
  ]

  static func decodeConsoleStatus(status: Int, body: Data) throws -> SettingsConsoleStatusInfo {
    try assertSuccess(status: status, body: body)
    guard let obj = try parseObject(body),
          let name = obj["name"] as? String,
          let version = obj["version"] as? String else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }
    return SettingsConsoleStatusInfo(
      name: name,
      workspaces: (obj["workspaces"] as? NSNumber)?.intValue ?? 0,
      version: version,
      channel: (obj["channel"] as? String) ?? "unknown",
      updateAvailable: (obj["updateAvailable"] as? Bool) ?? false,
      latestVersion: obj["latestVersion"] as? String,
      shellUpdateRequired: (obj["shellUpdateRequired"] as? Bool) ?? false,
      port: (obj["port"] as? NSNumber)?.intValue ?? 0,
      portMode: (obj["portMode"] as? String) ?? "dynamic",
      requestedPort: (obj["requestedPort"] as? NSNumber)?.intValue,
      effectivePort: (obj["effectivePort"] as? NSNumber)?.intValue
        ?? (obj["port"] as? NSNumber)?.intValue ?? 0,
      portHonored: (obj["portHonored"] as? Bool) ?? true
    )
  }

  static func decodeUpdateCheck(status: Int, body: Data) throws -> SettingsUpdateCheckResult {
    try assertSuccess(status: status, body: body)
    guard let obj = try parseObject(body),
          let updateAvailable = obj["updateAvailable"] as? Bool else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }
    return SettingsUpdateCheckResult(
      updateAvailable: updateAvailable,
      latestVersion: obj["latestVersion"] as? String,
      shellUpdateRequired: (obj["shellUpdateRequired"] as? Bool) ?? false
    )
  }

  static func decodeQuotaSummary(status: Int, body: Data) throws -> SettingsQuotaSummary {
    try assertSuccess(status: status, body: body)
    guard let obj = try parseObject(body) else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }
    return try decodeQuotaSummaryObject(obj)
  }

  static func decodeCodexAccountSelect(status: Int, body: Data) throws -> SettingsCodexAccountSelectResult {
    try assertSuccess(status: status, body: body)
    guard let obj = try parseObject(body),
          let providersObj = obj["providers"] as? [String: Any],
          providersObj["codex"] as? [String: Any] != nil,
          obj["codexAccounts"] as? [String: Any] != nil else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }
    let summary = try decodeQuotaSummaryObject(obj)
    let revalidating = (obj["revalidating"] as? Bool) ?? false
    return SettingsCodexAccountSelectResult(summary: summary, revalidating: revalidating)
  }

  private static func decodeQuotaSummaryObject(_ obj: [String: Any]) throws -> SettingsQuotaSummary {
    guard let providersObj = obj["providers"] as? [String: Any] else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }

    var providers: [SettingsQuotaProvider] = []
    for id in defaultProviderOrder {
      if let raw = providersObj[id] as? [String: Any] {
        providers.append(decodeProvider(id: id, object: raw))
      } else if id == "antigravity" {
        providers.append(
          SettingsQuotaProvider(
            id: id,
            status: "not_connected",
            plan: nil,
            windows: [],
            spend: nil,
            creditBalance: nil,
            fetchedAt: nil,
            message: nil
          )
        )
      }
    }

    var codexSelectedId: String? = nil
    var codexAccounts: [SettingsCodexAccountRow] = []
    if let accountsObj = obj["codexAccounts"] as? [String: Any] {
      codexSelectedId = accountsObj["selectedId"] as? String
      if let rows = accountsObj["rows"] as? [[String: Any]] {
        for row in rows {
          guard let id = row["id"] as? String,
                let quotaObj = row["quota"] as? [String: Any] else { continue }
          codexAccounts.append(
            SettingsCodexAccountRow(
              id: id,
              primary: (row["primary"] as? Bool) ?? false,
              shortTag: (row["shortTag"] as? String) ?? id,
              email: row["email"] as? String,
              workspace: row["workspace"] as? String,
              quota: decodeProvider(id: "codex", object: quotaObj),
              refreshing: (row["refreshing"] as? Bool) ?? false
            )
          )
        }
      }
    }

    return SettingsQuotaSummary(
      providers: providers,
      codexSelectedId: codexSelectedId,
      codexAccounts: codexAccounts
    )
  }

  static func decodeModelRoster(status: Int, body: Data) throws -> [SettingsModelGroup] {
    try assertSuccess(status: status, body: body)
    guard let obj = try parseObject(body),
          let rosterArray = obj["roster"] as? [[String: Any]] else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }
    var groups: [SettingsModelGroup] = []
    for groupObj in rosterArray {
      guard let id = groupObj["id"] as? String,
            let rawRows = groupObj["rows"] as? [[String: Any]] else { continue }
      let label = (groupObj["label"] as? String)
        ?? (groupObj["title"] as? String)
        ?? id
      var rows: [SettingsModelRow] = []
      for rowObj in rawRows {
        guard let rowId = rowObj["id"] as? String else { continue }
        let rowLabel = (rowObj["label"] as? String) ?? rowId
        let launchObj = rowObj["launch"] as? [String: Any]
        let launchModel = launchObj?["model"] as? String
        let contextWindow = (rowObj["contextWindow"] as? NSNumber)?.intValue
        var efforts: [String] = []
        if let chips = rowObj["chips"] as? [[String: Any]] {
          efforts = chips.compactMap { $0["id"] as? String }
        }
        rows.append(
          SettingsModelRow(
            id: rowId,
            label: rowLabel,
            launchModel: launchModel,
            contextWindow: contextWindow,
            efforts: efforts
          )
        )
      }
      if !rows.isEmpty {
        groups.append(SettingsModelGroup(id: id, label: label, rows: rows))
      }
    }
    return groups
  }

  static func decodeAgentSettings(status: Int, body: Data) throws -> SettingsAgentSettings {
    try assertSuccess(status: status, body: body)
    guard let obj = try parseObject(body),
          let catalogObj = obj["modelCatalog"] as? [String: Any],
          let rawProviders = catalogObj["providers"] as? [[String: Any]] else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }

    var indexedProviders: [(index: Int, provider: SettingsModelCatalogProvider)] = []
    for (idx, providerObj) in rawProviders.enumerated() {
      guard let providerId = providerObj["id"] as? String, !providerId.isEmpty else { continue }
      let rawModels = (providerObj["models"] as? [[String: Any]]) ?? []
      var models: [SettingsModelCatalogModel] = []
      for modelObj in rawModels {
        guard let modelId = modelObj["id"] as? String, !modelId.isEmpty else { continue }
        let name = (modelObj["name"] as? String) ?? modelId
        let contextWindow = (modelObj["contextWindow"] as? NSNumber)?.intValue
        let fast = (modelObj["fast"] as? Bool) ?? false
        let ultrafast = (modelObj["ultrafast"] as? Bool) ?? false
        let description = modelObj["description"] as? String
        var effortLevels: [String] = []
        if let effortObj = modelObj["effort"] as? [String: Any],
           let levels = effortObj["levels"] as? [String] {
          effortLevels = levels.filter { !$0.isEmpty }
        }
        models.append(
          SettingsModelCatalogModel(
            id: modelId,
            name: name,
            contextWindow: contextWindow,
            fast: fast,
            ultrafast: ultrafast,
            description: description,
            effortLevels: effortLevels,
            intelligence: ((modelObj["intelligence"] as? [String: Any]) ?? [:]).compactMapValues { ($0 as? NSNumber)?.doubleValue }
          )
        )
      }
      indexedProviders.append((idx, SettingsModelCatalogProvider(id: providerId, models: models)))
    }
    let catalogProviders = indexedProviders
      .sorted { lhs, rhs in
        let lRank = SettingsRoutingPoolRules.providerRank(lhs.provider.id)
        let rRank = SettingsRoutingPoolRules.providerRank(rhs.provider.id)
        if lRank != rRank { return lRank < rRank }
        return lhs.index < rhs.index
      }
      .map(\.provider)

    var poolModels: [SettingsModelPoolEntry] = []
    var providerPriority: [String] = []
    if let poolObj = obj["modelPool"] as? [String: Any] {
      if let rawModels = poolObj["models"] as? [[String: Any]] {
        for entryObj in rawModels {
          guard let id = entryObj["id"] as? String, !id.isEmpty else { continue }
          var efforts: [String]? = nil
          if let rawEfforts = entryObj["efforts"] as? [String] {
            let cleaned = rawEfforts.filter { !$0.isEmpty }
            if !cleaned.isEmpty { efforts = cleaned }
          }
          let speed: SettingsModelSpeed?
          if let rawSpeed = entryObj["speed"] as? String {
            switch rawSpeed {
            case "fast": speed = .fast
            case "ultrafast": speed = .ultrafast
            default: speed = nil
            }
          } else if (entryObj["fast"] as? Bool) == true {
            speed = .fast
          } else {
            speed = nil
          }
          poolModels.append(SettingsModelPoolEntry(id: id, efforts: efforts, speed: speed))
        }
      }
      if let rawPriority = poolObj["providerPriority"] as? [String] {
        var seen: Set<String> = []
        for id in rawPriority where !id.isEmpty && seen.insert(id).inserted {
          providerPriority.append(id)
        }
      }
    }

    var modelLogin: [String: String?] = [:]
    if let loginObj = obj["modelLogin"] as? [String: Any] {
      for (providerId, rawStatus) in loginObj {
        if let statusString = rawStatus as? String {
          modelLogin[providerId] = statusString
        } else {
          modelLogin[providerId] = nil
        }
      }
    }

    return SettingsAgentSettings(
      modelPool: SettingsModelPoolState(models: poolModels, providerPriority: providerPriority),
      catalogProviders: catalogProviders,
      modelLogin: modelLogin,
      roleThresholds: ((catalogObj["roleThresholds"] as? [String: Any]) ?? [:]).compactMapValues { ($0 as? NSNumber)?.doubleValue }
    )
  }

  /// Encodes a single-key `PUT /api/v1/agent/settings` payload:
  /// `{"modelPool": {"models": [...], "providerPriority": [...]}}`.
  /// Never emits `modelPool: null` or the legacy `fast` key.
  static func encodeModelPoolUpdate(
    _ pool: SettingsModelPoolState,
    catalog: [String: SettingsModelCatalogModel] = [:]
  ) throws -> Data {
    var encodedModels: [[String: Any]] = []
    for entry in pool.models {
      var dict: [String: Any] = ["id": entry.id]
      if let catalogModel = catalog[entry.id] {
        if !catalogModel.effortLevels.isEmpty,
           let canonical = SettingsRoutingPoolRules.canonicalEffortSelection(
             ladder: catalogModel.effortLevels,
             selected: entry.efforts
           ) {
          dict["efforts"] = canonical
        }
        if let speed = entry.speed, let tier = speed.wireTier {
          let supported = (speed == .fast && catalogModel.fast) || (speed == .ultrafast && catalogModel.ultrafast)
          if supported {
            dict["speed"] = tier
          }
        }
      } else {
        if let efforts = entry.efforts, !efforts.isEmpty {
          dict["efforts"] = efforts
        }
        if let tier = entry.speed?.wireTier {
          dict["speed"] = tier
        }
      }
      encodedModels.append(dict)
    }

    let payload: [String: Any] = [
      "modelPool": [
        "models": encodedModels,
        "providerPriority": pool.providerPriority,
      ],
    ]
    return try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
  }

  static func decodeReleaseNotes(status: Int, body: Data) throws -> [SettingsReleaseNote] {
    try assertSuccess(status: status, body: body)
    guard let obj = try parseObject(body),
          let notesArray = obj["notes"] as? [[String: Any]] else {
      throw SettingsConsoleExtrasCodecError.invalidPayload
    }
    var notes: [SettingsReleaseNote] = []
    for (idx, noteObj) in notesArray.enumerated() {
      guard let version = noteObj["version"] as? String else { continue }
      let date = noteObj["date"] as? String
      var sections: [SettingsReleaseNoteSection] = []
      if let rawSections = noteObj["sections"] as? [[String: Any]] {
        for (sIdx, secObj) in rawSections.enumerated() {
          guard let heading = secObj["heading"] as? String else { continue }
          let rawItems = secObj["items"] as? [Any] ?? []
          let items: [String] = rawItems.compactMap { item in
            if let text = item as? String { return text }
            if let dict = item as? [String: Any], let text = dict["text"] as? String { return text }
            return nil
          }
          if !items.isEmpty {
            sections.append(
              SettingsReleaseNoteSection(
                id: "\(version)-\(heading)-\(sIdx)",
                heading: heading,
                items: items
              )
            )
          }
        }
      }
      notes.append(
        SettingsReleaseNote(
          id: "\(version)-\(idx)",
          version: version,
          date: date,
          sections: sections
        )
      )
    }
    return notes
  }

  private static func decodeProvider(id: String, object: [String: Any]) -> SettingsQuotaProvider {
    let status = (object["status"] as? String) ?? "error"
    let plan = object["plan"] as? String
    let fetchedAt = (object["fetchedAt"] as? NSNumber)?.doubleValue
    let message = object["message"] as? String

    var windows: [SettingsQuotaWindow] = []
    if let rawWindows = object["windows"] as? [[String: Any]] {
      for (index, win) in rawWindows.enumerated() {
        let winId = (win["id"] as? String) ?? "window"
        let scope = win["scope"] as? String
        let label = win["label"] as? String
        let usedPercent = (win["usedPercent"] as? NSNumber)?.doubleValue
        let resetsAt = (win["resetsAt"] as? NSNumber)?.doubleValue
        let risk = win["risk"] as? [String: Any]
        let pressure = risk?["pressure"] as? String
        windows.append(
          SettingsQuotaWindow(
            id: "\(id)-\(winId)-\(scope ?? label ?? String(index))-\(index)",
            windowId: winId,
            scope: scope,
            label: label,
            usedPercent: usedPercent,
            resetsAt: resetsAt,
            pressure: pressure,
            isAggregate: (win["isAggregate"] as? Bool) ?? false
          )
        )
      }
    }

    var spend: SettingsQuotaSpend? = nil
    if let spendObj = object["spend"] as? [String: Any],
       let spent = spendObj["spent"] as? String {
      spend = SettingsQuotaSpend(
        currency: (spendObj["currency"] as? String) ?? "USD",
        spent: spent,
        budget: spendObj["budget"] as? String,
        usedPercent: (spendObj["usedPercent"] as? NSNumber)?.doubleValue
      )
    }

    var creditBalance: SettingsQuotaCreditBalance? = nil
    if let cbObj = object["creditBalance"] as? [String: Any] {
      creditBalance = SettingsQuotaCreditBalance(
        unlimited: (cbObj["unlimited"] as? Bool) ?? false,
        balance: cbObj["balance"] as? String,
        overageLimitReached: (cbObj["overageLimitReached"] as? Bool) ?? false
      )
    }

    return SettingsQuotaProvider(
      id: id,
      status: status,
      plan: plan,
      windows: windows,
      spend: spend,
      creditBalance: creditBalance,
      fetchedAt: fetchedAt,
      message: message
    )
  }

  private static func assertSuccess(status: Int, body: Data) throws {
    guard (200..<300).contains(status) else {
      let message = (try? parseObject(body))?["error"] as? String
      throw SettingsConsoleExtrasCodecError.httpStatus(status, message: message)
    }
  }

  private static func parseObject(_ data: Data) throws -> [String: Any]? {
    let raw: Any
    do {
      raw = try JSONSerialization.jsonObject(with: data, options: [])
    } catch {
      throw SettingsConsoleExtrasCodecError.invalidJSON
    }
    return raw as? [String: Any]
  }
}

// MARK: - Transport Port

protocol SettingsConsoleExtrasTransportPort: Sendable {
  func fetchConsoleStatus(session: SettingsBoundSession) async throws -> SettingsHTTPResponse
  func checkConsoleUpdates(session: SettingsBoundSession) async throws -> SettingsHTTPResponse
  func fetchQuotaSummary(session: SettingsBoundSession, force: Bool) async throws -> SettingsHTTPResponse
  func refreshAntigravityQuota(session: SettingsBoundSession) async throws -> SettingsHTTPResponse
  func selectCodexAccount(session: SettingsBoundSession, accountId: String) async throws -> SettingsHTTPResponse
  func fetchModelRoster(session: SettingsBoundSession, target: String) async throws -> SettingsHTTPResponse
  func fetchAgentSettings(session: SettingsBoundSession) async throws -> SettingsHTTPResponse
  func updateAgentSettings(session: SettingsBoundSession, body: Data) async throws -> SettingsHTTPResponse
  func fetchReleaseNotes(session: SettingsBoundSession, locale: String) async throws -> SettingsHTTPResponse
}

final class ConsoleSessionExtrasTransport: SettingsConsoleExtrasTransportPort, @unchecked Sendable {
  private let resolveHandle: @MainActor (SettingsSessionIdentity) -> ConsoleSessionHandle?

  init(resolveHandle: @escaping @MainActor (SettingsSessionIdentity) -> ConsoleSessionHandle?) {
    self.resolveHandle = resolveHandle
  }

  func fetchConsoleStatus(session: SettingsBoundSession) async throws -> SettingsHTTPResponse {
    try await perform(session: session) { handle in
      try await handle.readConsoleStatus()
    }
  }

  func checkConsoleUpdates(session: SettingsBoundSession) async throws -> SettingsHTTPResponse {
    try await perform(session: session) { handle in
      try await handle.post(.updatesCheck, body: Data("{}".utf8))
    }
  }

  func fetchQuotaSummary(session: SettingsBoundSession, force: Bool) async throws -> SettingsHTTPResponse {
    try await perform(session: session) { handle in
      try await handle.readQuotaSummary(force: force)
    }
  }

  func refreshAntigravityQuota(session: SettingsBoundSession) async throws -> SettingsHTTPResponse {
    try await perform(session: session) { handle in
      try await handle.post(.quotaAntigravityRefresh, body: Data("{}".utf8))
    }
  }

  func selectCodexAccount(session: SettingsBoundSession, accountId: String) async throws -> SettingsHTTPResponse {
    let body = try JSONSerialization.data(withJSONObject: ["id": accountId], options: [])
    return try await perform(session: session) { handle in
      try await handle.post(.quotaCodexSelect, body: body)
    }
  }

  func fetchModelRoster(session: SettingsBoundSession, target: String) async throws -> SettingsHTTPResponse {
    let safeTarget = (target == "agent") ? "agent" : "launch"
    return try await perform(session: session) { handle in
      try await handle.readModelRoster(target: safeTarget)
    }
  }

  func fetchAgentSettings(session: SettingsBoundSession) async throws -> SettingsHTTPResponse {
    try await perform(session: session) { handle in
      try await handle.readAgentSettings()
    }
  }

  func updateAgentSettings(session: SettingsBoundSession, body: Data) async throws -> SettingsHTTPResponse {
    try await perform(session: session) { handle in
      try await handle.writeAgentSettings(body)
    }
  }

  func fetchReleaseNotes(session: SettingsBoundSession, locale: String) async throws -> SettingsHTTPResponse {
    let safeLocale = (locale == "ko") ? "ko" : "en"
    return try await perform(session: session) { handle in
      try await handle.readReleaseNotes(locale: safeLocale)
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

// MARK: - Store

@MainActor
final class ConsoleExtrasStore: ObservableObject {
  @Published private(set) var consoleStatus: SettingsConsoleStatusInfo?
  @Published private(set) var statusLoading: Bool = false
  @Published private(set) var statusError: String?

  @Published private(set) var updateChecking: Bool = false
  @Published private(set) var updateCheckResult: SettingsUpdateCheckResult?
  @Published private(set) var updateCheckError: String?

  @Published private(set) var quotaSummary: SettingsQuotaSummary?
  @Published private(set) var quotaLoading: Bool = false
  @Published private(set) var quotaError: String?
  @Published private(set) var antigravityRefreshing: Bool = false
  @Published private(set) var codexSelectingAccountId: String?
  @Published private(set) var codexSelectError: SettingsCodexAccountSelectError?

  @Published private(set) var modelGroups: [SettingsModelGroup] = []
  @Published private(set) var modelsLoaded: Bool = false
  @Published private(set) var modelsLoading: Bool = false
  @Published private(set) var modelsError: String?

  @Published private(set) var agentSettings: SettingsAgentSettings?
  @Published private(set) var agentSettingsLoading: Bool = false
  @Published private(set) var agentSettingsSaving: Bool = false
  @Published private(set) var agentSettingsError: String?

  @Published private(set) var releaseNotes: [SettingsReleaseNote] = []
  @Published private(set) var releaseNotesLocale: String?
  @Published private(set) var releaseNotesLoading: Bool = false
  @Published private(set) var releaseNotesError: String?

  @Published private(set) var sessionEpoch: UInt64 = 0

  private let transport: any SettingsConsoleExtrasTransportPort
  private var boundSession: SettingsBoundSession?
  private var tasks: [String: Task<Void, Never>] = [:]
  private var agentSettingsRequestToken: UInt64 = 0

  init(transport: any SettingsConsoleExtrasTransportPort) {
    self.transport = transport
  }

  deinit {
    for task in tasks.values { task.cancel() }
  }

  var isQuotaBusy: Bool {
    quotaLoading || antigravityRefreshing || codexSelectingAccountId != nil
  }

  var effectiveUpdateAvailable: Bool {
    updateCheckResult?.updateAvailable ?? consoleStatus?.updateAvailable ?? false
  }

  var effectiveLatestVersion: String? {
    updateCheckResult?.latestVersion ?? consoleStatus?.latestVersion
  }

  var mobileAppVersion: String? {
    let short = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    return (short?.isEmpty == false) ? short : nil
  }

  func syncSession(_ session: SettingsBoundSession?) {
    if session?.identity == boundSession?.identity,
       (session?.canAccessDisplaySettings ?? false) == (boundSession?.canAccessDisplaySettings ?? false) {
      return
    }
    for task in tasks.values { task.cancel() }
    tasks.removeAll()
    sessionEpoch &+= 1
    boundSession = (session?.canAccessDisplaySettings == true) ? session : nil
    consoleStatus = nil
    statusLoading = false
    statusError = nil
    updateChecking = false
    updateCheckResult = nil
    updateCheckError = nil
    quotaSummary = nil
    quotaLoading = false
    quotaError = nil
    antigravityRefreshing = false
    codexSelectingAccountId = nil
    codexSelectError = nil
    modelGroups = []
    modelsLoaded = false
    modelsLoading = false
    modelsError = nil
    agentSettings = nil
    agentSettingsLoading = false
    agentSettingsSaving = false
    agentSettingsError = nil
    agentSettingsRequestToken &+= 1
    releaseNotes = []
    releaseNotesLocale = nil
    releaseNotesLoading = false
    releaseNotesError = nil
  }

  func quotaSummaryLine(strings: SettingsStrings) -> String? {
    guard let summary = quotaSummary else { return nil }
    for provider in summary.providers where provider.hasReadableWindows {
      if let window = provider.windows.first(where: { $0.usedPercent != nil }),
         let pct = window.usedPercent {
        let label = Self.windowTitle(window, strings: strings)
        let rounded = Int(max(0, min(100, pct)).rounded())
        return "\(label) \(strings.usageUsedPercent(rounded))"
      }
    }
    return nil
  }

  static func windowTitle(_ window: SettingsQuotaWindow, strings: SettingsStrings) -> String {
    if let label = window.label, !label.isEmpty { return label }
    switch window.windowId {
    case "session": return strings.usageSessionWindow
    case "weekly": return strings.usageWeeklyWindow
    case "daily": return strings.usageDailyWindow
    case "monthly": return strings.usageMonthlyWindow
    case "cycle": return strings.usageCycleWindow
    default: return window.scope ?? window.windowId
    }
  }

  func loadConsoleStatus(force: Bool = false) async {
    if !force && (consoleStatus != nil || statusLoading) { return }
    guard let session = boundSession, session.canAccessDisplaySettings else { return }
    let epoch = sessionEpoch
    let identity = session.identity
    tasks["status"]?.cancel()
    statusLoading = true
    statusError = nil
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.fetchConsoleStatus(session: session)
        let decoded = try SettingsConsoleExtrasCodec.decodeConsoleStatus(status: response.status, body: response.body)
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.consoleStatus = decoded
        self.statusError = nil
        self.statusLoading = false
      } catch is CancellationError {
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.statusError = Self.formatError(error)
        self.statusLoading = false
      }
    }
    tasks["status"] = task
    await task.value
  }

  func checkForUpdates() async {
    guard !updateChecking, let session = boundSession, session.canAccessDisplaySettings else { return }
    let epoch = sessionEpoch
    let identity = session.identity
    tasks["updateCheck"]?.cancel()
    updateChecking = true
    updateCheckError = nil
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.checkConsoleUpdates(session: session)
        let decoded = try SettingsConsoleExtrasCodec.decodeUpdateCheck(status: response.status, body: response.body)
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.updateCheckResult = decoded
        self.updateCheckError = nil
        self.updateChecking = false
      } catch is CancellationError {
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.updateCheckError = Self.formatError(error)
        self.updateChecking = false
      }
    }
    tasks["updateCheck"] = task
    await task.value
  }

  func loadQuotaSummary(force: Bool = false) async {
    if !force && (quotaSummary != nil || quotaLoading) { return }
    guard codexSelectingAccountId == nil,
          !antigravityRefreshing,
          let session = boundSession,
          session.canAccessDisplaySettings else { return }
    let epoch = sessionEpoch
    let identity = session.identity
    tasks["quota"]?.cancel()
    tasks["codexRevalidate"]?.cancel()
    quotaLoading = true
    quotaError = nil
    if force {
      codexSelectError = nil
    }
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.fetchQuotaSummary(session: session, force: force)
        let decoded = try SettingsConsoleExtrasCodec.decodeQuotaSummary(status: response.status, body: response.body)
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.quotaSummary = decoded
        self.quotaError = nil
        self.quotaLoading = false
      } catch is CancellationError {
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.quotaError = Self.formatError(error)
        self.quotaLoading = false
      }
    }
    tasks["quota"] = task
    await task.value
  }

  func refreshAntigravityQuota() async {
    guard !antigravityRefreshing,
          !quotaLoading,
          codexSelectingAccountId == nil,
          let session = boundSession,
          session.canAccessDisplaySettings else { return }
    let epoch = sessionEpoch
    let identity = session.identity
    tasks["codexRevalidate"]?.cancel()
    tasks["antigravityRefresh"]?.cancel()
    antigravityRefreshing = true
    quotaError = nil
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.refreshAntigravityQuota(session: session)
        guard (200..<300).contains(response.status) else {
          throw SettingsConsoleExtrasCodecError.httpStatus(response.status, message: nil)
        }
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        let summaryResponse = try await self.transport.fetchQuotaSummary(session: session, force: false)
        let decoded = try SettingsConsoleExtrasCodec.decodeQuotaSummary(
          status: summaryResponse.status,
          body: summaryResponse.body
        )
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.quotaSummary = decoded
        self.antigravityRefreshing = false
      } catch is CancellationError {
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.quotaError = Self.formatError(error)
        self.antigravityRefreshing = false
      }
    }
    tasks["antigravityRefresh"] = task
    await task.value
  }

  func selectCodexAccount(id: String) async {
    guard codexSelectingAccountId == nil,
          !quotaLoading,
          !antigravityRefreshing,
          let session = boundSession,
          session.canAccessDisplaySettings,
          let summary = quotaSummary,
          let target = summary.codexAccounts.first(where: { $0.id == id }),
          target.id != summary.codexSelectedId,
          !target.needsLogin else {
      return
    }
    let epoch = sessionEpoch
    let identity = session.identity
    tasks["codexRevalidate"]?.cancel()
    tasks["codexSelect"]?.cancel()
    codexSelectingAccountId = id
    codexSelectError = nil
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.selectCodexAccount(session: session, accountId: id)
        let result = try SettingsConsoleExtrasCodec.decodeCodexAccountSelect(
          status: response.status,
          body: response.body
        )
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.quotaSummary = result.summary
        self.codexSelectError = nil
        self.codexSelectingAccountId = nil
        if result.revalidating {
          await self.revalidateQuotaSummary(session: session, identity: identity, epoch: epoch)
        }
      } catch is CancellationError {
        if self.isCurrent(identity, epoch: epoch) && self.codexSelectingAccountId == id {
          self.codexSelectingAccountId = nil
        }
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.codexSelectError = Self.classifyCodexSelectError(error)
        self.codexSelectingAccountId = nil
        await self.revalidateQuotaSummary(session: session, identity: identity, epoch: epoch)
      }
    }
    tasks["codexSelect"] = task
    await task.value
  }

  private func revalidateQuotaSummary(
    session: SettingsBoundSession,
    identity: SettingsSessionIdentity,
    epoch: UInt64
  ) async {
    tasks["codexRevalidate"]?.cancel()
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.fetchQuotaSummary(session: session, force: false)
        let decoded = try SettingsConsoleExtrasCodec.decodeQuotaSummary(
          status: response.status,
          body: response.body
        )
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.quotaSummary = decoded
      } catch {
        // Keep the latest summary and any selection error if the follow-up read fails.
      }
    }
    tasks["codexRevalidate"] = task
    await task.value
  }

  private static func classifyCodexSelectError(_ error: Error) -> SettingsCodexAccountSelectError {
    if case .httpStatus(_, let code) = error as? SettingsConsoleExtrasCodecError,
       code == "account_conflict" || code == "account_not_found" {
      return .accountsChanged
    }
    return .failed
  }

  func loadModelRoster(force: Bool = false) async {
    if !force && (modelsLoaded || modelsLoading) { return }
    guard let session = boundSession, session.canAccessDisplaySettings else { return }
    let epoch = sessionEpoch
    let identity = session.identity
    tasks["models"]?.cancel()
    modelsLoading = true
    modelsError = nil
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.fetchModelRoster(session: session, target: "launch")
        let decoded = try SettingsConsoleExtrasCodec.decodeModelRoster(status: response.status, body: response.body)
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.modelGroups = decoded
        self.modelsLoaded = true
        self.modelsError = nil
        self.modelsLoading = false
      } catch is CancellationError {
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.modelsError = Self.formatError(error)
        self.modelsLoading = false
      }
    }
    tasks["models"] = task
    await task.value
  }

  func loadAgentSettings(force: Bool = false) async {
    if !force && (agentSettings != nil || agentSettingsLoading) { return }
    guard !agentSettingsSaving,
          let session = boundSession,
          session.canAccessDisplaySettings else { return }
    let epoch = sessionEpoch
    let identity = session.identity
    agentSettingsRequestToken &+= 1
    let token = agentSettingsRequestToken
    tasks["agentSettings"]?.cancel()
    agentSettingsLoading = true
    agentSettingsError = nil
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.fetchAgentSettings(session: session)
        let decoded = try SettingsConsoleExtrasCodec.decodeAgentSettings(status: response.status, body: response.body)
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch), self.agentSettingsRequestToken == token else { return }
        self.agentSettings = decoded
        self.agentSettingsError = nil
        self.agentSettingsLoading = false
      } catch is CancellationError {
        if self.isCurrent(identity, epoch: epoch), self.agentSettingsRequestToken == token {
          self.agentSettingsLoading = false
        }
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch), self.agentSettingsRequestToken == token else { return }
        self.agentSettingsError = Self.formatError(error)
        self.agentSettingsLoading = false
      }
    }
    tasks["agentSettings"] = task
    await task.value
  }

  func addModelToPool(_ model: SettingsModelCatalogModel) async {
    guard let current = agentSettings else { return }
    let next = SettingsRoutingPoolRules.addModel(current.modelPool, model: model)
    await saveModelPool(next)
  }

  func removeModelFromPool(modelId: String) async {
    guard let current = agentSettings else { return }
    let next = SettingsRoutingPoolRules.removeModel(
      current.modelPool,
      modelId: modelId,
      catalogProviders: current.catalogProviderByModelId
    )
    await saveModelPool(next)
  }

  func toggleModelEffort(modelId: String, level: String) async {
    guard let current = agentSettings,
          let ladder = current.catalogModelMap[modelId]?.effortLevels else { return }
    let next = SettingsRoutingPoolRules.toggleEffort(
      current.modelPool,
      modelId: modelId,
      level: level,
      ladder: ladder
    )
    await saveModelPool(next)
  }

  func setModelSpeed(modelId: String, speed: SettingsModelSpeed) async {
    guard let current = agentSettings else { return }
    let next = SettingsRoutingPoolRules.setSpeed(
      current.modelPool,
      modelId: modelId,
      speed: speed,
      model: current.catalogModelMap[modelId]
    )
    await saveModelPool(next)
  }

  func toggleProviderPriority(providerId: String) async {
    guard let current = agentSettings else { return }
    let next = SettingsRoutingPoolRules.toggleProviderPriority(current.modelPool, providerId: providerId)
    await saveModelPool(next)
  }

  func moveModelInPool(modelId: String, direction: Int) async {
    guard let current = agentSettings else { return }
    let next = SettingsRoutingPoolRules.moveModelWithinProvider(
      current.modelPool,
      modelId: modelId,
      direction: direction,
      catalogProviders: current.catalogProviderByModelId
    )
    await saveModelPool(next)
  }

  func saveModelPool(_ nextPool: SettingsModelPoolState) async {
    guard !agentSettingsSaving,
          let session = boundSession,
          session.canAccessDisplaySettings,
          let current = agentSettings,
          nextPool != current.modelPool else { return }
    let epoch = sessionEpoch
    let identity = session.identity
    let body: Data
    do {
      body = try SettingsConsoleExtrasCodec.encodeModelPoolUpdate(nextPool, catalog: current.catalogModelMap)
    } catch {
      agentSettingsError = Self.formatError(error)
      return
    }
    agentSettingsRequestToken &+= 1
    let token = agentSettingsRequestToken
    tasks["agentSettings"]?.cancel()
    agentSettingsLoading = false
    agentSettingsSaving = true
    agentSettingsError = nil
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.updateAgentSettings(session: session, body: body)
        let decoded = try SettingsConsoleExtrasCodec.decodeAgentSettings(status: response.status, body: response.body)
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch), self.agentSettingsRequestToken == token else { return }
        self.agentSettings = decoded
        self.agentSettingsError = nil
        self.agentSettingsSaving = false
      } catch is CancellationError {
        if self.isCurrent(identity, epoch: epoch), self.agentSettingsRequestToken == token {
          self.agentSettingsSaving = false
        }
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch), self.agentSettingsRequestToken == token else { return }
        self.agentSettingsError = Self.formatError(error)
        self.agentSettingsSaving = false
      }
    }
    tasks["agentSettings"] = task
    await task.value
  }

  func loadReleaseNotes(locale: ResolvedSettingsLanguage, force: Bool = false) async {
    let targetLocale = (locale == .ko) ? "ko" : "en"
    if !force && releaseNotesLocale == targetLocale && (!releaseNotes.isEmpty || releaseNotesLoading) { return }
    guard let session = boundSession, session.canAccessDisplaySettings else { return }
    let epoch = sessionEpoch
    let identity = session.identity
    tasks["releaseNotes"]?.cancel()
    releaseNotesLoading = true
    releaseNotesError = nil
    let task = Task<Void, Never> { [weak self] in
      guard let self else { return }
      do {
        let response = try await self.transport.fetchReleaseNotes(session: session, locale: targetLocale)
        let decoded = try SettingsConsoleExtrasCodec.decodeReleaseNotes(status: response.status, body: response.body)
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.releaseNotes = decoded
        self.releaseNotesLocale = targetLocale
        self.releaseNotesError = nil
        self.releaseNotesLoading = false
      } catch is CancellationError {
        return
      } catch {
        guard !Task.isCancelled, self.isCurrent(identity, epoch: epoch) else { return }
        self.releaseNotesError = Self.formatError(error)
        self.releaseNotesLoading = false
      }
    }
    tasks["releaseNotes"] = task
    await task.value
  }

  private func isCurrent(_ identity: SettingsSessionIdentity, epoch: UInt64) -> Bool {
    sessionEpoch == epoch && boundSession?.identity == identity && boundSession?.canAccessDisplaySettings == true
  }

  private static func formatError(_ error: Error) -> String {
    if let codecError = error as? SettingsConsoleExtrasCodecError {
      switch codecError {
      case .httpStatus(let status, let message):
        return (message?.isEmpty == false) ? message! : "HTTP \(status)"
      case .invalidJSON:
        return "Invalid JSON response"
      case .invalidPayload:
        return "Unexpected response format"
      }
    }
    return error.localizedDescription
  }
}
