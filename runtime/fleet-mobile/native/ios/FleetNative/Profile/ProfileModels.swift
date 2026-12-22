import Foundation

enum ProfileConstants {
  static let maxDescriptionLength = 8_000
  static let defaultEfforts: [String] = ["low", "medium", "high", "xhigh", "max"]
}

struct ProfileCommodoreView: Sendable, Equatable {
  let commodoreId: String
  let theaterIds: [String]
  let state: ProfileCommodoreState
  let boardReady: Bool
  let enabled: Bool
  let active: Bool
  let defaults: ProfileCoordinateDefaults
  let run: ProfileRunStatus
}

struct ProfileCommodoreState: Sendable, Equatable {
  let alias: String?
  let descriptionText: String
  let descriptionRev: Int
  let descriptionUpdatedAt: Double?
  let model: String?
  let effort: String?
  let speed: String?
  let commanderModel: String?
  let commanderEffort: String?
  let commanderSpeed: String?
  let language: String?
}

struct ProfileCoordinateDefaults: Sendable, Equatable {
  let model: String
  let effort: String
}

struct ProfileRunStatus: Sendable, Equatable {
  let phase: String
  let step: String?
  let reason: String?
  let nextWakeAt: Double?
  let sessionCount: Int
  let costUsd: Double
  let actions: Int
  /// The current session's context window. Nil until its first turn ends.
  let context: ProfileContextUsage?
}

struct ProfileTheaterSummary: Sendable, Equatable, Identifiable {
  let theaterId: String
  let label: String
  let status: String

  var id: String { theaterId }
  var isMissing: Bool { status == "missing" }
}

struct ProfileCommodoreListItem: Sendable, Equatable {
  let commodoreId: String
  let alias: String?
  let label: String
  let theaters: [ProfileTheaterSummary]
}

struct ProfileModelChip: Sendable, Equatable, Identifiable {
  let id: String
  let label: String
  let effort: String
  let intelligence: Double?
}

struct ProfileModelRow: Sendable, Equatable, Identifiable {
  let id: String
  let label: String
  let modelId: String
  let defaultEffort: String?
  let chips: [ProfileModelChip]
  let fastSupported: Bool
  let ultrafastSupported: Bool
  let quotaScopes: [String]

  func recommendedEffort(threshold: Double) -> String? {
    chips.first { ($0.intelligence ?? -.infinity) >= threshold }?.effort
  }
}

struct ProfileModelGroup: Sendable, Equatable, Identifiable {
  let id: String
  let label: String
  let rows: [ProfileModelRow]
}

struct ProfileFolderEntry: Sendable, Equatable, Identifiable {
  let name: String
  let path: String
  let accessible: Bool

  var id: String { path }
}

struct ProfileFolderListing: Sendable, Equatable {
  let path: String
  let parentPath: String?
  let roots: [String]
  let entries: [ProfileFolderEntry]
  let truncated: Bool

  /// Every folder on the way to this one, with the absolute path a tap opens (Console `buildBreadcrumb`).
  var breadcrumbs: [(label: String, path: String)] {
    let drive = #"^[A-Za-z]:\\"#
    guard roots.contains(where: { $0.range(of: drive + "$", options: .regularExpression) != nil })
      || path.range(of: drive, options: .regularExpression) != nil else {
      return path.split(separator: "/").reduce(into: [("/", "/")]) { crumbs, part in
        crumbs.append((String(part), (crumbs.count == 1 ? "" : crumbs[crumbs.count - 1].1) + "/\(part)"))
      }
    }
    let root = path.range(of: drive, options: .regularExpression).map { String(path[$0]) } ?? roots[0]
    return path.dropFirst(root.count).split(separator: "\\").reduce(into: [(root, root)]) { crumbs, part in
      let parent = crumbs[crumbs.count - 1].1
      crumbs.append((String(part), parent + (parent.hasSuffix("\\") ? "" : "\\") + part))
    }
  }
}

struct ProfileDeletePreview: Sendable, Equatable {
  let confirmationAlias: String
  let theaterLabels: [String]
  let objectivesTotal: Int
  let objectivesActive: Int
  let objectivesArchived: Int
  let runningSessions: Int
  let activeTurn: Bool
  let memoryEntries: Int
  let diskBytes: Int64
  let diskBytesTruncated: Bool
  let legacyWarning: Bool

  /// The Console's rule: surrounding space and the Unicode form are forgiven, nothing else is.
  func isConfirmed(by typed: String) -> Bool {
    func normalize(_ text: String) -> String {
      text.trimmingCharacters(in: .whitespacesAndNewlines).precomposedStringWithCanonicalMapping
    }
    let wanted = normalize(confirmationAlias)
    return !wanted.isEmpty && normalize(typed) == wanted
  }
}

struct ProfileDeleteResult: Sendable, Equatable {
  let deleted: String
  let removedObjectives: Int
  let warnings: [String]
}

enum ProfileAPIError: Error, Equatable {
  case httpError(status: Int, code: String)
  case invalidResponse

  var serverCode: String? {
    if case let .httpError(_, code) = self { return code }
    return nil
  }
}

enum ProfileJSONParser {
  static func parseErrorCode(from data: Data) -> String {
    guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let code = object["error"] as? String, !code.isEmpty else {
      return "request_failed"
    }
    return code
  }

  static func parseCommodoreView(from data: Data) throws -> ProfileCommodoreView {
    guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          let commodoreId = root["commodoreId"] as? String,
          let stateObj = root["state"] as? [String: Any] else {
      throw ProfileAPIError.invalidResponse
    }
    let descObj = stateObj["description"] as? [String: Any]
    let speed = (stateObj["speed"] as? String) ?? ((stateObj["fast"] as? Bool) == true ? "fast" : nil)
    let commanderSpeed = (stateObj["commanderSpeed"] as? String) ?? ((stateObj["commanderFast"] as? Bool) == true ? "fast" : nil)
    let state = ProfileCommodoreState(
      alias: nonEmptyString(stateObj["alias"]),
      descriptionText: descObj?["text"] as? String ?? "",
      descriptionRev: intValue(descObj?["rev"]) ?? 0,
      descriptionUpdatedAt: doubleValue(descObj?["updatedAt"]),
      model: nonEmptyString(stateObj["model"]),
      effort: nonEmptyString(stateObj["effort"]),
      speed: nonEmptyString(speed),
      commanderModel: nonEmptyString(stateObj["commanderModel"]),
      commanderEffort: nonEmptyString(stateObj["commanderEffort"]),
      commanderSpeed: nonEmptyString(commanderSpeed),
      language: nonEmptyString(stateObj["language"])
    )
    let defaultsObj = root["defaults"] as? [String: Any]
    let defaults = ProfileCoordinateDefaults(
      model: nonEmptyString(defaultsObj?["model"]) ?? "opus[1m]",
      effort: nonEmptyString(defaultsObj?["effort"]) ?? "high"
    )
    let runObj = root["run"] as? [String: Any]
    let totalsObj = (runObj?["totals"] as? [String: Any]) ?? (stateObj["run"] as? [String: Any])
    let run = ProfileRunStatus(
      phase: nonEmptyString(runObj?["phase"]) ?? "off",
      step: nonEmptyString(runObj?["step"]),
      reason: nonEmptyString(runObj?["reason"]),
      nextWakeAt: doubleValue(runObj?["nextWakeAt"]),
      sessionCount: intValue(totalsObj?["session"]) ?? 0,
      costUsd: doubleValue(totalsObj?["costUsd"]) ?? 0,
      actions: intValue(totalsObj?["actions"]) ?? 0,
      context: ProfileContextUsage(json: runObj?["context"] as? [String: Any])
    )
    let theaterIds = (root["theaterIds"] as? [String]) ?? []
    return ProfileCommodoreView(
      commodoreId: commodoreId,
      theaterIds: theaterIds,
      state: state,
      boardReady: (root["boardReady"] as? Bool) ?? true,
      enabled: (root["enabled"] as? Bool) ?? true,
      active: (root["active"] as? Bool) ?? false,
      defaults: defaults,
      run: run
    )
  }

  static func parseCommodoreList(from data: Data) throws -> [ProfileCommodoreListItem] {
    guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          let items = root["commodores"] as? [[String: Any]] else {
      throw ProfileAPIError.invalidResponse
    }
    return items.compactMap { parseCommodoreSummary($0) }
  }

  static func parseCommodoreTheaterResponse(from data: Data) throws -> ProfileCommodoreListItem {
    guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          let summaryObj = root["commodore"] as? [String: Any],
          let summary = parseCommodoreSummary(summaryObj) else {
      throw ProfileAPIError.invalidResponse
    }
    return summary
  }

  private static func parseCommodoreSummary(_ obj: [String: Any]) -> ProfileCommodoreListItem? {
    guard let id = nonEmptyString(obj["commodoreId"]) else { return nil }
    let label = nonEmptyString(obj["label"]) ?? nonEmptyString(obj["alias"]) ?? id
    let rawTheaters = (obj["theaters"] as? [[String: Any]]) ?? []
    let theaters = rawTheaters.compactMap { item -> ProfileTheaterSummary? in
      guard let theaterId = nonEmptyString(item["theaterId"]) else { return nil }
      let theaterLabel = nonEmptyString(item["label"]) ?? theaterId
      let status = nonEmptyString(item["status"]) ?? "available"
      return ProfileTheaterSummary(theaterId: theaterId, label: theaterLabel, status: status)
    }
    return ProfileCommodoreListItem(
      commodoreId: id,
      alias: nonEmptyString(obj["alias"]),
      label: label,
      theaters: theaters
    )
  }

  static func parseModelRoster(from data: Data) throws -> [ProfileModelGroup] {
    guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          let groups = root["roster"] as? [[String: Any]] else {
      throw ProfileAPIError.invalidResponse
    }
    return groups.compactMap { groupObj -> ProfileModelGroup? in
      guard let groupId = nonEmptyString(groupObj["id"]) else { return nil }
      let groupLabel = nonEmptyString(groupObj["label"]) ?? groupId
      let rawRows = (groupObj["rows"] as? [[String: Any]]) ?? []
      let rows = rawRows.compactMap { rowObj -> ProfileModelRow? in
        guard let rowId = nonEmptyString(rowObj["id"]) else { return nil }
        let rowLabel = nonEmptyString(rowObj["label"]) ?? rowId
        let launch = rowObj["launch"] as? [String: Any]
        let modelId = nonEmptyString(launch?["model"]) ?? rowId
        let defaultEffort = nonEmptyString(launch?["effort"])
        let rawChips = (rowObj["chips"] as? [[String: Any]]) ?? []
        let chips = rawChips.compactMap { chipObj -> ProfileModelChip? in
          guard let chipId = nonEmptyString(chipObj["id"]) else { return nil }
          let chipLabel = nonEmptyString(chipObj["label"]) ?? chipId
          let chipLaunch = chipObj["launch"] as? [String: Any]
          let effort = nonEmptyString(chipLaunch?["effort"]) ?? chipId
          return ProfileModelChip(id: chipId, label: chipLabel, effort: effort, intelligence: doubleValue(chipObj["intelligence"]))
        }
        return ProfileModelRow(
          id: rowId,
          label: rowLabel,
          modelId: modelId,
          defaultEffort: defaultEffort,
          chips: chips,
          fastSupported: (rowObj["fastSupported"] as? Bool) ?? false,
          ultrafastSupported: (rowObj["ultrafastSupported"] as? Bool) ?? false,
          quotaScopes: (rowObj["quotaScopes"] as? [String]) ?? []
        )
      }
      guard !rows.isEmpty else { return nil }
      return ProfileModelGroup(id: groupId, label: groupLabel, rows: rows)
    }
  }

  static func parseFolderListing(from data: Data) throws -> ProfileFolderListing {
    guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          let path = root["path"] as? String else {
      throw ProfileAPIError.invalidResponse
    }
    let parentPath = nonEmptyString(root["parentPath"])
    let roots = (root["roots"] as? [String]) ?? []
    let rawEntries = (root["entries"] as? [[String: Any]]) ?? []
    let entries = rawEntries.compactMap { item -> ProfileFolderEntry? in
      guard let name = item["name"] as? String, let entryPath = item["path"] as? String else { return nil }
      let accessible = (item["accessible"] as? Bool) ?? true
      return ProfileFolderEntry(name: name, path: entryPath, accessible: accessible)
    }
    return ProfileFolderListing(
      path: path,
      parentPath: parentPath,
      roots: roots,
      entries: entries,
      truncated: (root["truncated"] as? Bool) ?? false
    )
  }

  static func parseFolderGrantId(from data: Data) throws -> String {
    guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          let grantId = nonEmptyString(root["folderGrantId"]) else {
      throw ProfileAPIError.invalidResponse
    }
    return grantId
  }

  static func parseDeletePreview(from data: Data) throws -> ProfileDeletePreview {
    guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          let confirmationAlias = root["confirmationAlias"] as? String else {
      throw ProfileAPIError.invalidResponse
    }
    let objectives = root["objectives"] as? [String: Any]
    return ProfileDeletePreview(
      confirmationAlias: confirmationAlias,
      theaterLabels: (((root["commodore"] as? [String: Any])?["theaters"] as? [[String: Any]]) ?? []).compactMap { nonEmptyString($0["label"]) },
      objectivesTotal: intValue(objectives?["total"]) ?? 0,
      objectivesActive: intValue(objectives?["active"]) ?? 0,
      objectivesArchived: intValue(objectives?["archived"]) ?? 0,
      runningSessions: intValue(root["runningSessions"]) ?? 0,
      activeTurn: (root["activeTurn"] as? Bool) ?? false,
      memoryEntries: intValue(root["memoryEntries"]) ?? 0,
      diskBytes: int64Value(root["diskBytes"]) ?? 0,
      diskBytesTruncated: (root["diskBytesTruncated"] as? Bool) ?? false,
      legacyWarning: (root["legacyWarning"] as? Bool) ?? false
    )
  }

  static func parseDeleteResult(from data: Data) throws -> ProfileDeleteResult {
    guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          let deleted = root["deleted"] as? String else {
      throw ProfileAPIError.invalidResponse
    }
    return ProfileDeleteResult(
      deleted: deleted,
      removedObjectives: intValue(root["removedObjectives"]) ?? 0,
      warnings: (root["warnings"] as? [String]) ?? []
    )
  }

  private static func nonEmptyString(_ raw: Any?) -> String? {
    guard let str = raw as? String else { return nil }
    let trimmed = str.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : trimmed
  }

  private static func intValue(_ raw: Any?) -> Int? {
    if let intVal = raw as? Int { return intVal }
    if let num = raw as? NSNumber { return num.intValue }
    return nil
  }

  private static func int64Value(_ raw: Any?) -> Int64? {
    if let intVal = raw as? Int64 { return intVal }
    if let intVal = raw as? Int { return Int64(intVal) }
    if let num = raw as? NSNumber { return num.int64Value }
    return nil
  }

  private static func doubleValue(_ raw: Any?) -> Double? {
    if let dbl = raw as? Double { return dbl }
    if let num = raw as? NSNumber { return num.doubleValue }
    return nil
  }
}
