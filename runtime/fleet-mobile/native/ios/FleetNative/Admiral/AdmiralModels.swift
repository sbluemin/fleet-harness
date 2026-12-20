import Foundation
import SwiftUI

// MARK: - Style & Tone

enum AdmiralIdentityTone: String, Codable, CaseIterable, Equatable, Hashable, Sendable {
  case crimson, amber, moss, teal, cerulean, indigo, plum, rose

  var accentPair: (dark: Int, light: Int) {
    switch self {
    case .crimson: return (0xC97D78, 0xA84C48)
    case .amber: return (0xD4AF72, 0x9B6E24)
    case .moss: return (0x83B086, 0x457444)
    case .teal: return (0x6EB3B3, 0x247A76)
    case .cerulean: return (0x72A4C4, 0x2F7096)
    case .indigo: return (0x8C95C9, 0x565D9A)
    case .plum: return (0xAF92BF, 0x7A538C)
    case .rose: return (0xC28CA8, 0x944F72)
    }
  }

  func color(for scheme: ColorScheme) -> Color {
    let hex = scheme == .dark ? accentPair.dark : accentPair.light
    return Color(
      .sRGB,
      red: Double((hex >> 16) & 0xFF) / 255.0,
      green: Double((hex >> 8) & 0xFF) / 255.0,
      blue: Double(hex & 0xFF) / 255.0
    )
  }

  var adaptiveColor: Color {
    Color(uiColor: UIColor { traits in
      let hex = traits.userInterfaceStyle == .dark ? accentPair.dark : accentPair.light
      return UIColor(
        red: CGFloat((hex >> 16) & 0xFF) / 255.0,
        green: CGFloat((hex >> 8) & 0xFF) / 255.0,
        blue: CGFloat(hex & 0xFF) / 255.0,
        alpha: 1.0
      )
    })
  }
}

enum AdmiralHat: String, Codable, CaseIterable, Equatable, Hashable, Sendable {
  case admiral
  case crown
  case explorer
  case flowerCrown = "flower_crown"
  case none
}

enum AdmiralCape: String, Codable, CaseIterable, Equatable, Hashable, Sendable {
  case starlight
  case hero
  case forest
  case aurora
  case none
}

enum AdmiralTrail: String, Codable, CaseIterable, Equatable, Hashable, Sendable {
  case stardust
  case sakura
  case rainbow
  case none
}

struct AdmiralStyle: Equatable, Sendable {
  let tone: AdmiralIdentityTone
  let hat: String
  let cape: String
  let trail: String

  var hatKind: AdmiralHat { AdmiralHat(rawValue: hat) ?? .admiral }
  var capeKind: AdmiralCape { AdmiralCape(rawValue: cape) ?? .starlight }
  var trailKind: AdmiralTrail { AdmiralTrail(rawValue: trail) ?? .stardust }

  init(tone: AdmiralIdentityTone, hat: String, cape: String, trail: String) {
    self.tone = tone
    self.hat = (AdmiralHat(rawValue: hat) ?? .admiral).rawValue
    self.cape = (AdmiralCape(rawValue: cape) ?? .starlight).rawValue
    self.trail = (AdmiralTrail(rawValue: trail) ?? .stardust).rawValue
  }

  init(tone: AdmiralIdentityTone, hat: AdmiralHat, cape: AdmiralCape, trail: AdmiralTrail) {
    self.tone = tone
    self.hat = hat.rawValue
    self.cape = cape.rawValue
    self.trail = trail.rawValue
  }

  var wirePayload: [String: Any] {
    [
      "tone": tone.rawValue,
      "hat": hat,
      "cape": cape,
      "trail": trail,
    ]
  }

  static let `default` = AdmiralStyle(tone: .amber, hat: .admiral, cape: .starlight, trail: .stardust)
}

// MARK: - Star, Run, Report Level, Coordinates

enum AdmiralStarState: String, Equatable, Hashable, Sendable {
  case idle
  case working
  case complete
  case attention
}

struct AdmiralStarStatus: Equatable, Sendable {
  let state: AdmiralStarState
  let reason: String?
  let activeTasks: Int
  let attentionCount: Int
  let updatedAt: Int64

  static let initial = AdmiralStarStatus(state: .idle, reason: nil, activeTasks: 0, attentionCount: 0, updatedAt: 0)
}

enum AdmiralRunPhase: String, Equatable, Sendable {
  case off
  case idle
  case turn
  case error
}

struct AdmiralContextMeasure: Equatable, Sendable {
  let window: Int
  let inputTokens: Int
  let compactAt: Int?

  var usedFraction: Double {
    guard window > 0 else { return 0 }
    return min(1.0, max(0.0, Double(inputTokens) / Double(window)))
  }

  var usedPercent: Int {
    Int((usedFraction * 100.0).rounded())
  }

  var compactPercent: Int? {
    guard window > 0, let compactAt, compactAt > 0 else { return nil }
    return Int((Double(compactAt) / Double(window) * 100.0).rounded())
  }
}

struct AdmiralRunTotals: Equatable, Sendable {
  let sessions: Int
  let costUsd: Double
  let actions: Int
  let delegations: Int

  static let empty = AdmiralRunTotals(sessions: 0, costUsd: 0, actions: 0, delegations: 0)
}

struct AdmiralRunStatus: Equatable, Sendable {
  let phase: AdmiralRunPhase
  let step: String?
  let error: String?
  let detail: String?
  let routineTimeZone: String?
  let routineNextRuns: [String: Int64]
  let context: AdmiralContextMeasure?
  let sessionModel: String?
  let sessionEffort: String?
  let totals: AdmiralRunTotals

  static let initial = AdmiralRunStatus(
    phase: .idle,
    step: nil,
    error: nil,
    detail: nil,
    routineTimeZone: nil,
    routineNextRuns: [:],
    context: nil,
    sessionModel: nil,
    sessionEffort: nil,
    totals: .empty
  )
}

enum AdmiralReportLevel: String, CaseIterable, Equatable, Hashable, Sendable {
  case attentionOnly = "attention_only"
  case outcomes = "outcomes"
  case milestones = "milestones"
  case detailed = "detailed"
}

enum AdmiralSpeedChoice: String, CaseIterable, Equatable, Hashable, Sendable {
  case standard
  case fast
  case ultrafast
}

struct AdmiralCoordinates: Equatable, Sendable {
  let model: String
  let effort: String
  let speed: AdmiralSpeedChoice?

  static let defaultFallback = AdmiralCoordinates(model: "opus[1m]", effort: "high", speed: nil)
}

// MARK: - Tasks, Delegations, Open Asks, Activity

enum AdmiralDelegationStatus: String, Equatable, Hashable, Sendable {
  case queued
  case working
  case waitingInput = "waiting_input"
  case completed
  case failed
  case cancelled
}

struct AdmiralObjectiveSummary: Identifiable, Equatable, Hashable, Sendable {
  let objectiveId: String
  let commodoreId: String?
  let title: String
  let status: String // "open" | "done" | "archived"
  let archived: Bool
  let commenced: Bool
  let missionsDone: Int
  let missionsTotal: Int
  let updatedAt: Int64

  var id: String { objectiveId }
  var isArchived: Bool { archived || status == "archived" }
}

struct AdmiralAskOption: Identifiable, Equatable, Hashable, Sendable {
  let id: String
  let label: String
  let description: String?
}

struct AdmiralAskQuestion: Identifiable, Equatable, Hashable, Sendable {
  let id: String
  let header: String?
  let text: String
  let multiSelect: Bool
  let options: [AdmiralAskOption]
}

struct AdmiralOpenAsk: Identifiable, Equatable, Hashable, Sendable {
  let id: String
  let reason: String
  let objectiveId: String?
  let commodoreId: String?
  let commodoreAlias: String?
  let taskforceId: String?
  let questions: [AdmiralAskQuestion]
}

struct AdmiralAskAnswerEntry: Equatable, Sendable {
  let questionId: String
  let selectedOptionIds: [String]
  let text: String
}

struct AdmiralAskItem: Identifiable, Equatable, Hashable, Sendable {
  let key: String
  let delegation: AdmiralDelegation
  let ask: AdmiralOpenAsk
  let objectiveId: String?
  let objectiveTitle: String?

  var id: String { key }

  /// Quick inline single-select answers are shown when there is exactly 1 single-select question with 2-3 options.
  var quickSingleQuestion: AdmiralAskQuestion? {
    guard ask.questions.count == 1,
          let q = ask.questions.first,
          !q.multiSelect,
          (2...3).contains(q.options.count) else { return nil }
    return q
  }

  var speakerLabel: String {
    if let alias = ask.commodoreAlias, !alias.isEmpty { return alias }
    if delegation.isTaskForce, let name = delegation.taskforceName, !name.isEmpty { return name }
    return delegation.commodoreAlias
  }
}

struct AdmiralDelegation: Identifiable, Equatable, Hashable, Sendable {
  let id: String
  let taskId: String
  let targetKind: String // "commodore" | "taskforce"
  let taskforceId: String?
  let taskforceName: String?
  let commodoreId: String
  let commodoreAlias: String
  let theaterLabel: String?
  let objectiveId: String?
  let objectiveTitle: String?
  let request: String
  let status: AdmiralDelegationStatus
  let needsAttention: Bool
  let attentionReason: String?
  let summary: String?
  let latestReply: String?
  let objectives: [AdmiralObjectiveSummary]
  let openAsks: [AdmiralOpenAsk]
  let retryOf: String?
  let recoveredBy: String?
  let excludedAt: Int64?
  let createdAt: Int64
  let updatedAt: Int64
  let completedAt: Int64?

  var isTaskForce: Bool { targetKind == "taskforce" || (taskforceId?.isEmpty == false) }

  var displayTargetName: String {
    if isTaskForce, let name = taskforceName, !name.isEmpty { return name }
    return commodoreAlias.isEmpty ? commodoreId : commodoreAlias
  }

  var allObjectives: [AdmiralObjectiveSummary] {
    if !objectives.isEmpty { return objectives }
    guard let oid = objectiveId, !oid.isEmpty else { return [] }
    return [
      AdmiralObjectiveSummary(
        objectiveId: oid,
        commodoreId: commodoreId,
        title: objectiveTitle ?? oid,
        status: status == .completed ? "done" : "open",
        archived: false,
        commenced: status == .working,
        missionsDone: 0,
        missionsTotal: 0,
        updatedAt: updatedAt
      ),
    ]
  }
}

enum AdmiralTaskStatus: String, Equatable, Hashable, Sendable {
  case active
  case attention
  case completed
  case cancelled
  case closed
}

struct AdmiralTask: Identifiable, Equatable, Hashable, Sendable {
  static let recentWindowMs: Int64 = 24 * 60 * 60 * 1000

  let id: String
  let title: String
  let description: String
  let emoji: String
  let delegationIds: [String]
  let status: AdmiralTaskStatus
  let createdAt: Int64
  let updatedAt: Int64
  let completedAt: Int64?
  let archivedAt: Int64?

  func isVisibleByDefault(nowMs: Int64) -> Bool {
    if archivedAt != nil { return false }
    if status == .active || status == .attention { return true }
    guard let completedAt else { return true }
    return nowMs < completedAt + Self.recentWindowMs
  }
}

struct AdmiralCommodoreInfo: Identifiable, Equatable, Sendable {
  let commodoreId: String
  let label: String
  let alias: String?
  let phase: String
  let openAsks: Int
  let activeDelegationCount: Int
  let needsAttention: Bool

  var id: String { commodoreId }
}

struct AdmiralTaskforceInfo: Identifiable, Equatable, Sendable {
  let taskforceId: String
  let name: String
  let topic: String
  let openAsks: Int
  let activeDelegationCount: Int

  var id: String { taskforceId }
}

// MARK: - Transcript & Live Stream

struct AdmiralMessageImages: Equatable, Hashable, Sendable {
  let messageId: String
  let attachmentIds: [String]
  let preview: Bool
}

enum AdmiralTranscriptEntryKind: Equatable, Sendable {
  case message(text: String, images: AdmiralMessageImages?)
  case text(text: String, reportDelegationIds: [String])
  case thinking(text: String)
  case tool(name: String, detail: String?, ok: Bool?, error: String?, toolUseId: String?)
  case delegation(
    delegationId: String,
    commodoreId: String,
    commodoreAlias: String,
    taskforceId: String?,
    status: AdmiralDelegationStatus,
    summary: String,
    objectiveId: String?
  )
  case result(outcome: String, error: String?, detail: String?)
  case clear
}

struct AdmiralTranscriptEntry: Identifiable, Equatable, Sendable {
  let seq: Int
  let at: Int64
  let turnId: String?
  let kind: AdmiralTranscriptEntryKind

  var id: Int { seq }
}

struct AdmiralTranscriptPage: Equatable, Sendable {
  let entries: [AdmiralTranscriptEntry]
  let hasMore: Bool
  let clearedThrough: Int
}

struct AdmiralTaskHistoryPage: Equatable, Sendable {
  let tasks: [AdmiralTask]
  let delegations: [AdmiralDelegation]
  let nextOffset: Int?
}

struct AdmiralLiveTool: Identifiable, Equatable, Sendable {
  let id: String
  let name: String
  let detail: String?
  var ok: Bool?
}

struct AdmiralStateView: Equatable, Sendable {
  var reportLevel: AdmiralReportLevel
  var lastAcknowledgedAt: Int64
  var historyCount: Int
  var enabled: Bool
  var language: String
  var coordinates: AdmiralCoordinates?
  var defaults: AdmiralCoordinates
  var style: AdmiralStyle
  var star: AdmiralStarStatus
  var run: AdmiralRunStatus
  var routines: [CommodoreRoutine]
  var tasks: [AdmiralTask]
  var delegations: [AdmiralDelegation]
  var commodores: [AdmiralCommodoreInfo]
  var taskforces: [AdmiralTaskforceInfo]
  var clearedThrough: Int
  var updatedAt: Int64
}

// MARK: - Activity Filtering & Ask Collection

enum AdmiralActivityFilter: String, CaseIterable, Equatable, Hashable, Sendable {
  case all
  case attention
  case active
  case recent
}

enum AdmiralProjections {
  static func collectOpenAsks(from delegations: [AdmiralDelegation]) -> [AdmiralAskItem] {
    var result: [AdmiralAskItem] = []
    var seen = Set<String>()
    for delegation in delegations {
      if delegation.excludedAt != nil { continue }
      for ask in delegation.openAsks {
        let key = "\(delegation.id):\(ask.id)"
        guard seen.insert(key).inserted else { continue }
        let objectiveId = ask.objectiveId ?? delegation.objectiveId
        let objectiveTitle = objectiveId.flatMap { oid in
          delegation.allObjectives.first(where: { $0.objectiveId == oid })?.title
        } ?? delegation.objectiveTitle
        result.append(
          AdmiralAskItem(
            key: key,
            delegation: delegation,
            ask: ask,
            objectiveId: objectiveId,
            objectiveTitle: objectiveTitle
          )
        )
      }
    }
    return result
  }

  static let endedAskCodes: Set<String> = [
    "ask_withdrawn",
    "ask_already_answered",
    "unknown_ask",
    "unknown_delegation",
  ]
}

// MARK: - Strict Wire Decoders

enum AdmiralWireError: Error, Equatable, Sendable {
  case invalidPayload
  case httpError(status: Int, code: String?)
}

enum AdmiralWire {
  static func decodeErrorCode(from data: Data) -> String? {
    guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let code = obj["error"] as? String, !code.isEmpty else { return nil }
    return code
  }

  static func decodeStyleResponse(from data: Data) throws -> AdmiralStyle {
    guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      throw AdmiralWireError.invalidPayload
    }
    if let styleObj = obj["style"] as? [String: Any] {
      return decodeStyle(styleObj)
    }
    return decodeStyle(obj)
  }

  static func decodeStyle(_ obj: [String: Any]?) -> AdmiralStyle {
    guard let obj else { return .default }
    let tone = (obj["tone"] as? String).flatMap(AdmiralIdentityTone.init(rawValue:)) ?? .amber
    let hat = (obj["hat"] as? String).flatMap(AdmiralHat.init(rawValue:)) ?? .admiral
    let cape = (obj["cape"] as? String).flatMap(AdmiralCape.init(rawValue:)) ?? .starlight
    let trail = (obj["trail"] as? String).flatMap(AdmiralTrail.init(rawValue:)) ?? .stardust
    return AdmiralStyle(tone: tone, hat: hat, cape: cape, trail: trail)
  }

  static func decodeStateView(from data: Data) throws -> AdmiralStateView {
    guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      throw AdmiralWireError.invalidPayload
    }
    return decodeStateViewObject(obj)
  }

  static func decodeStateViewObject(_ obj: [String: Any]) -> AdmiralStateView {
    let reportLevel = (obj["reportLevel"] as? String).flatMap(AdmiralReportLevel.init(rawValue:)) ?? .milestones
    let lastAcknowledgedAt = int64(obj["lastAcknowledgedAt"]) ?? 0
    let historyCount = intVal(obj["historyCount"]) ?? 0
    let enabled = boolVal(obj["enabled"]) ?? true
    let language = (obj["language"] as? String) ?? "ko"
    let coordinates = (obj["coordinates"] as? [String: Any]).flatMap(decodeCoordinates)
    let defaults = (obj["defaults"] as? [String: Any]).flatMap(decodeCoordinates) ?? .defaultFallback
    let style = decodeStyle(obj["style"] as? [String: Any])
    let star = decodeStarStatus(obj["star"] as? [String: Any])
    let run = decodeRunStatus(obj["run"] as? [String: Any])
    let routines = ((obj["routines"] as? [[String: Any]]) ?? []).compactMap(decodeRoutine)
    let tasks = ((obj["tasks"] as? [[String: Any]]) ?? []).compactMap(decodeTask)
    let delegations = ((obj["delegations"] as? [[String: Any]]) ?? []).compactMap(decodeDelegation)
    let commodores = ((obj["commodores"] as? [[String: Any]]) ?? []).compactMap(decodeCommodoreInfo)
    let taskforces = ((obj["taskforces"] as? [[String: Any]]) ?? []).compactMap(decodeTaskforceInfo)
    let clearedThrough = intVal(obj["clearedThrough"]) ?? 0
    let updatedAt = int64(obj["updatedAt"]) ?? 0
    return AdmiralStateView(
      reportLevel: reportLevel,
      lastAcknowledgedAt: lastAcknowledgedAt,
      historyCount: historyCount,
      enabled: enabled,
      language: language,
      coordinates: coordinates,
      defaults: defaults,
      style: style,
      star: star,
      run: run,
      routines: routines,
      tasks: tasks,
      delegations: delegations,
      commodores: commodores,
      taskforces: taskforces,
      clearedThrough: clearedThrough,
      updatedAt: updatedAt
    )
  }

  static func decodeTranscriptPage(from data: Data) throws -> AdmiralTranscriptPage {
    guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      throw AdmiralWireError.invalidPayload
    }
    let rawEntries = (obj["entries"] as? [[String: Any]]) ?? []
    let entries = rawEntries.compactMap(decodeTranscriptEntry)
    let hasMore = boolVal(obj["hasMore"]) ?? false
    let clearedThrough = intVal(obj["clearedThrough"]) ?? 0
    return AdmiralTranscriptPage(entries: entries, hasMore: hasMore, clearedThrough: clearedThrough)
  }

  static func decodeTaskHistoryPage(from data: Data) throws -> AdmiralTaskHistoryPage {
    guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      throw AdmiralWireError.invalidPayload
    }
    let tasks = ((obj["tasks"] as? [[String: Any]]) ?? []).compactMap(decodeTask)
    let delegations = ((obj["delegations"] as? [[String: Any]]) ?? []).compactMap(decodeDelegation)
    let nextOffset = intVal(obj["nextOffset"])
    return AdmiralTaskHistoryPage(tasks: tasks, delegations: delegations, nextOffset: nextOffset)
  }

  static func decodeStarStatus(_ obj: [String: Any]?) -> AdmiralStarStatus {
    guard let obj else { return .initial }
    let state = (obj["state"] as? String).flatMap(AdmiralStarState.init(rawValue:)) ?? .idle
    return AdmiralStarStatus(
      state: state,
      reason: obj["reason"] as? String,
      activeTasks: intVal(obj["activeTasks"]) ?? 0,
      attentionCount: intVal(obj["attentionCount"]) ?? 0,
      updatedAt: int64(obj["updatedAt"]) ?? 0
    )
  }

  static func decodeRunStatus(_ obj: [String: Any]?) -> AdmiralRunStatus {
    guard let obj else { return .initial }
    let phase = (obj["phase"] as? String).flatMap(AdmiralRunPhase.init(rawValue:)) ?? .idle
    let step = obj["step"] as? String
    let error = obj["error"] as? String
    let detail = obj["detail"] as? String
    let routineTimeZone = obj["routineTimeZone"] as? String
    var nextRuns: [String: Int64] = [:]
    if let raw = obj["routineNextRuns"] as? [String: Any] {
      for (k, v) in raw {
        if let ms = int64(v) { nextRuns[k] = ms }
      }
    }
    var context: AdmiralContextMeasure? = nil
    if let ctx = obj["context"] as? [String: Any],
       let window = intVal(ctx["window"]),
       let inputTokens = intVal(ctx["inputTokens"]) {
      context = AdmiralContextMeasure(
        window: window,
        inputTokens: inputTokens,
        compactAt: intVal(ctx["compactAt"])
      )
    }
    let sessionObj = obj["session"] as? [String: Any]
    let totalsObj = obj["totals"] as? [String: Any]
    let totals = AdmiralRunTotals(
      sessions: intVal(totalsObj?["sessions"]) ?? 0,
      costUsd: (totalsObj?["costUsd"] as? NSNumber)?.doubleValue ?? 0,
      actions: intVal(totalsObj?["actions"]) ?? 0,
      delegations: intVal(totalsObj?["delegations"]) ?? 0
    )
    return AdmiralRunStatus(
      phase: phase,
      step: step,
      error: error,
      detail: detail,
      routineTimeZone: routineTimeZone,
      routineNextRuns: nextRuns,
      context: context,
      sessionModel: sessionObj?["model"] as? String,
      sessionEffort: sessionObj?["effort"] as? String,
      totals: totals
    )
  }

  static func decodeCoordinates(_ obj: [String: Any]) -> AdmiralCoordinates? {
    guard let model = obj["model"] as? String, !model.isEmpty,
          let effort = obj["effort"] as? String, !effort.isEmpty else { return nil }
    let speed = (obj["speed"] as? String).flatMap(AdmiralSpeedChoice.init(rawValue:))
    return AdmiralCoordinates(model: model, effort: effort, speed: speed)
  }

  static func decodeTask(_ obj: [String: Any]) -> AdmiralTask? {
    guard let id = obj["id"] as? String, !id.isEmpty else { return nil }
    let title = (obj["title"] as? String) ?? ""
    let description = (obj["description"] as? String) ?? ""
    let emoji = (obj["emoji"] as? String) ?? "✦"
    let delegationIds = (obj["delegationIds"] as? [String]) ?? []
    let status = (obj["status"] as? String).flatMap(AdmiralTaskStatus.init(rawValue:)) ?? .active
    return AdmiralTask(
      id: id,
      title: title,
      description: description,
      emoji: emoji,
      delegationIds: delegationIds,
      status: status,
      createdAt: int64(obj["createdAt"]) ?? 0,
      updatedAt: int64(obj["updatedAt"]) ?? 0,
      completedAt: int64(obj["completedAt"]),
      archivedAt: int64(obj["archivedAt"])
    )
  }

  static func decodeDelegation(_ obj: [String: Any]) -> AdmiralDelegation? {
    guard let id = obj["id"] as? String, !id.isEmpty else { return nil }
    let taskId = (obj["taskId"] as? String) ?? id
    let targetKind = (obj["targetKind"] as? String) ?? "commodore"
    let commodoreId = (obj["commodoreId"] as? String) ?? ""
    let commodoreAlias = (obj["commodoreAlias"] as? String) ?? commodoreId
    let status = (obj["status"] as? String).flatMap(AdmiralDelegationStatus.init(rawValue:)) ?? .queued
    let objectives = ((obj["objectives"] as? [[String: Any]]) ?? []).compactMap(decodeObjectiveSummary)
    let openAsks = ((obj["openAsks"] as? [[String: Any]]) ?? []).compactMap(decodeOpenAsk)
    return AdmiralDelegation(
      id: id,
      taskId: taskId,
      targetKind: targetKind,
      taskforceId: obj["taskforceId"] as? String,
      taskforceName: obj["taskforceName"] as? String,
      commodoreId: commodoreId,
      commodoreAlias: commodoreAlias,
      theaterLabel: obj["theaterLabel"] as? String,
      objectiveId: obj["objectiveId"] as? String,
      objectiveTitle: obj["objectiveTitle"] as? String,
      request: (obj["request"] as? String) ?? "",
      status: status,
      needsAttention: boolVal(obj["needsAttention"]) ?? false,
      attentionReason: obj["attentionReason"] as? String,
      summary: obj["summary"] as? String,
      latestReply: obj["latestReply"] as? String,
      objectives: objectives,
      openAsks: openAsks,
      retryOf: obj["retryOf"] as? String,
      recoveredBy: obj["recoveredBy"] as? String,
      excludedAt: int64(obj["excludedAt"]),
      createdAt: int64(obj["createdAt"]) ?? 0,
      updatedAt: int64(obj["updatedAt"]) ?? 0,
      completedAt: int64(obj["completedAt"])
    )
  }

  static func decodeObjectiveSummary(_ obj: [String: Any]) -> AdmiralObjectiveSummary? {
    guard let oid = obj["objectiveId"] as? String, !oid.isEmpty else { return nil }
    return AdmiralObjectiveSummary(
      objectiveId: oid,
      commodoreId: obj["commodoreId"] as? String,
      title: (obj["title"] as? String) ?? oid,
      status: (obj["status"] as? String) ?? "open",
      archived: boolVal(obj["archived"]) ?? false,
      commenced: boolVal(obj["commenced"]) ?? false,
      missionsDone: intVal(obj["missionsDone"]) ?? 0,
      missionsTotal: intVal(obj["missionsTotal"]) ?? 0,
      updatedAt: int64(obj["updatedAt"]) ?? 0
    )
  }

  static func decodeOpenAsk(_ obj: [String: Any]) -> AdmiralOpenAsk? {
    guard let id = obj["id"] as? String, !id.isEmpty else { return nil }
    let reason = (obj["reason"] as? String) ?? ""
    let rawQuestions = (obj["questions"] as? [[String: Any]]) ?? []
    let questions: [AdmiralAskQuestion] = rawQuestions.compactMap { q in
      guard let qid = q["id"] as? String, !qid.isEmpty,
            let text = q["text"] as? String else { return nil }
      let rawOpts = (q["options"] as? [[String: Any]]) ?? []
      let options: [AdmiralAskOption] = rawOpts.compactMap { o in
        guard let oid = o["id"] as? String, !oid.isEmpty,
              let label = o["label"] as? String else { return nil }
        return AdmiralAskOption(id: oid, label: label, description: o["description"] as? String)
      }
      return AdmiralAskQuestion(
        id: qid,
        header: q["header"] as? String,
        text: text,
        multiSelect: boolVal(q["multiSelect"]) ?? false,
        options: options
      )
    }
    return AdmiralOpenAsk(
      id: id,
      reason: reason,
      objectiveId: obj["objectiveId"] as? String,
      commodoreId: obj["commodoreId"] as? String,
      commodoreAlias: obj["commodoreAlias"] as? String,
      taskforceId: obj["taskforceId"] as? String,
      questions: questions
    )
  }

  static func decodeTranscriptEntry(_ obj: [String: Any]) -> AdmiralTranscriptEntry? {
    guard let seq = intVal(obj["seq"]),
          let kind = obj["kind"] as? String else { return nil }
    let at = int64(obj["at"]) ?? 0
    let turnId = obj["turnId"] as? String
    switch kind {
    case "message":
      let text = (obj["text"] as? String) ?? ""
      var images: AdmiralMessageImages? = nil
      if let imgObj = obj["images"] as? [String: Any],
         let messageId = imgObj["messageId"] as? String, !messageId.isEmpty,
         let ids = imgObj["attachmentIds"] as? [String], !ids.isEmpty {
        images = AdmiralMessageImages(
          messageId: messageId,
          attachmentIds: ids,
          preview: boolVal(imgObj["preview"]) ?? true
        )
      }
      return AdmiralTranscriptEntry(seq: seq, at: at, turnId: turnId, kind: .message(text: text, images: images))
    case "text":
      let text = (obj["text"] as? String) ?? ""
      let reportIds = (obj["reportDelegationIds"] as? [String]) ?? []
      return AdmiralTranscriptEntry(seq: seq, at: at, turnId: turnId, kind: .text(text: text, reportDelegationIds: reportIds))
    case "thinking":
      let text = (obj["text"] as? String) ?? ""
      return AdmiralTranscriptEntry(seq: seq, at: at, turnId: turnId, kind: .thinking(text: text))
    case "tool":
      let name = (obj["name"] as? String) ?? "tool"
      return AdmiralTranscriptEntry(
        seq: seq,
        at: at,
        turnId: turnId,
        kind: .tool(
          name: name,
          detail: obj["detail"] as? String,
          ok: boolVal(obj["ok"]),
          error: obj["error"] as? String,
          toolUseId: obj["toolUseId"] as? String
        )
      )
    case "delegation":
      let delegationId = (obj["delegationId"] as? String) ?? ""
      let commodoreId = (obj["commodoreId"] as? String) ?? ""
      let commodoreAlias = (obj["commodoreAlias"] as? String) ?? commodoreId
      let status = (obj["status"] as? String).flatMap(AdmiralDelegationStatus.init(rawValue:)) ?? .queued
      let summary = (obj["summary"] as? String) ?? ""
      return AdmiralTranscriptEntry(
        seq: seq,
        at: at,
        turnId: turnId,
        kind: .delegation(
          delegationId: delegationId,
          commodoreId: commodoreId,
          commodoreAlias: commodoreAlias,
          taskforceId: obj["taskforceId"] as? String,
          status: status,
          summary: summary,
          objectiveId: obj["objectiveId"] as? String
        )
      )
    case "result":
      let outcome = (obj["outcome"] as? String) ?? "ok"
      return AdmiralTranscriptEntry(
        seq: seq,
        at: at,
        turnId: turnId,
        kind: .result(outcome: outcome, error: obj["error"] as? String, detail: obj["detail"] as? String)
      )
    case "clear":
      return AdmiralTranscriptEntry(seq: seq, at: at, turnId: turnId, kind: .clear)
    default:
      return nil
    }
  }

  private static func decodeCommodoreInfo(_ obj: [String: Any]) -> AdmiralCommodoreInfo? {
    guard let id = obj["commodoreId"] as? String, !id.isEmpty else { return nil }
    return AdmiralCommodoreInfo(
      commodoreId: id,
      label: (obj["label"] as? String) ?? id,
      alias: obj["alias"] as? String,
      phase: (obj["phase"] as? String) ?? "idle",
      openAsks: intVal(obj["openAsks"]) ?? 0,
      activeDelegationCount: intVal(obj["activeDelegationCount"]) ?? 0,
      needsAttention: boolVal(obj["needsAttention"]) ?? false
    )
  }

  private static func decodeTaskforceInfo(_ obj: [String: Any]) -> AdmiralTaskforceInfo? {
    guard let id = obj["taskforceId"] as? String, !id.isEmpty else { return nil }
    return AdmiralTaskforceInfo(
      taskforceId: id,
      name: (obj["name"] as? String) ?? id,
      topic: (obj["topic"] as? String) ?? "",
      openAsks: intVal(obj["openAsks"]) ?? 0,
      activeDelegationCount: intVal(obj["activeDelegationCount"]) ?? 0
    )
  }

  private static func decodeRoutine(_ obj: [String: Any]) -> CommodoreRoutine? {
    guard let id = obj["id"] as? String, !id.isEmpty,
          let name = obj["name"] as? String,
          let task = obj["task"] as? String,
          let scheduleObj = obj["schedule"] as? [String: Any],
          let schedule = decodeRoutineSchedule(scheduleObj) else { return nil }
    return CommodoreRoutine(
      id: id,
      name: name,
      task: task,
      schedule: schedule,
      enabled: boolVal(obj["enabled"]) ?? false,
      pausedBy: obj["pausedBy"] as? String,
      createdAtMs: int64(obj["createdAt"]) ?? 0,
      updatedAtMs: int64(obj["updatedAt"]) ?? 0,
      lastRunAtMs: int64(obj["lastRunAt"])
    )
  }

  private static func decodeRoutineSchedule(_ obj: [String: Any]) -> CommodoreRoutineSchedule? {
    guard let kind = obj["kind"] as? String else { return nil }
    switch kind {
    case "daily":
      guard let time = obj["time"] as? String else { return nil }
      let days = (obj["days"] as? [NSNumber])?.map(\.intValue) ?? []
      return .daily(time: time, days: days)
    case "every":
      guard let minutes = intVal(obj["minutes"]) else { return nil }
      return .every(minutes: minutes)
    case "once":
      guard let atMs = int64(obj["at"]) else { return nil }
      return .once(atMs: atMs)
    default:
      return nil
    }
  }

  static func boolVal(_ raw: Any?) -> Bool? {
    guard let num = raw as? NSNumber, CFGetTypeID(num) == CFBooleanGetTypeID() else { return nil }
    return num.boolValue
  }

  static func intVal(_ raw: Any?) -> Int? {
    guard let num = raw as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() else { return nil }
    return num.intValue
  }

  static func int64(_ raw: Any?) -> Int64? {
    guard let num = raw as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() else { return nil }
    return num.int64Value
  }
}
