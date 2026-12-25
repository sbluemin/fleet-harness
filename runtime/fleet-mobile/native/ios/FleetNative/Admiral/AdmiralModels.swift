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

// MARK: - Star, Run, Report Level, Coordinates, Command Mode

enum AdmiralCommandMode: String, Equatable, Hashable, Sendable {
  case ask
  case full
}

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

// MARK: - #3737 Operations, Approvals, Waves, Hold, Planning, Recall

struct AdmiralDelegationFields: Equatable, Hashable, Sendable {
  let goal: String?
  let context: String?
  let personWords: String?
  let constraints: String?

  init(
    goal: String? = nil,
    context: String? = nil,
    personWords: String? = nil,
    constraints: String? = nil
  ) {
    self.goal = goal
    self.context = context
    self.personWords = personWords
    self.constraints = constraints
  }

  func value(for key: AdmiralDelegationFieldKey) -> String? {
    let raw: String?
    switch key {
    case .goal: raw = goal
    case .context: raw = context
    case .personWords: raw = personWords
    case .constraints: raw = constraints
    }
    guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
      return nil
    }
    return trimmed
  }

  var nonEmptySections: [(key: AdmiralDelegationFieldKey, value: String)] {
    AdmiralDelegationFieldKey.allCases.compactMap { key in
      guard let value = value(for: key) else { return nil }
      return (key: key, value: value)
    }
  }
}

enum AdmiralDelegationFieldKey: String, CaseIterable, Equatable, Hashable, Sendable {
  case goal
  case context
  case personWords
  case constraints
}

struct AdmiralPlanShip: Identifiable, Equatable, Hashable, Sendable {
  let id: String
  let commodoreId: String?
  let taskforceId: String?
  let theaterId: String?
  let goal: String
  let items: [String]
  let personWords: String?
  let constraints: String?
  let why: String
  let wave: Int
  let fallback: String?

  init(
    id: String,
    commodoreId: String?,
    taskforceId: String?,
    theaterId: String?,
    goal: String,
    items: [String],
    personWords: String? = nil,
    constraints: String? = nil,
    why: String,
    wave: Int,
    fallback: String?
  ) {
    self.id = id
    self.commodoreId = commodoreId
    self.taskforceId = taskforceId
    self.theaterId = theaterId
    self.goal = goal
    self.items = items
    self.personWords = personWords
    self.constraints = constraints
    self.why = why
    self.wave = wave
    self.fallback = fallback
  }

  var isTaskForce: Bool { taskforceId?.isEmpty == false }
}

struct AdmiralTaskHold: Equatable, Hashable, Sendable {
  let reason: String
  let at: Int64
}

enum AdmiralPlanMoveActor: String, Equatable, Hashable, Sendable {
  case person
  case admiral
}

struct AdmiralPlanMove: Identifiable, Equatable, Hashable, Sendable {
  let id: String
  let at: Int64
  let by: AdmiralPlanMoveActor
  let text: String
}

struct AdmiralPlanOption: Identifiable, Equatable, Hashable, Sendable {
  let id: String
  let label: String
  let detail: String?
  let ships: [AdmiralPlanShip]?
}

struct AdmiralPlanProposal: Identifiable, Equatable, Hashable, Sendable {
  let id: String
  let options: [AdmiralPlanOption]
}

enum AdmiralPlanConsultStatus: String, Equatable, Hashable, Sendable {
  case pending
  case answered
  case failed
}

struct AdmiralPlanConsult: Identifiable, Equatable, Hashable, Sendable {
  let id: String
  let commodoreId: String
  let question: String
  let status: AdmiralPlanConsultStatus
  let at: Int64
  let approach: String?
  let fallback: String?
  let check: String?
}

struct AdmiralPlan: Identifiable, Equatable, Sendable {
  let id: String
  let rev: Int
  let name: String
  let aim: String
  let due: String?
  let win: String?
  let ships: [AdmiralPlanShip]
  let aside: [AdmiralPlanShip]
  let moves: [AdmiralPlanMove]
  let proposal: AdmiralPlanProposal?
  let consults: [AdmiralPlanConsult]
  let createdAt: Int64
  let updatedAt: Int64

  init(
    id: String,
    rev: Int,
    name: String,
    aim: String,
    due: String? = nil,
    win: String? = nil,
    ships: [AdmiralPlanShip] = [],
    aside: [AdmiralPlanShip] = [],
    moves: [AdmiralPlanMove] = [],
    proposal: AdmiralPlanProposal? = nil,
    consults: [AdmiralPlanConsult] = [],
    createdAt: Int64 = 0,
    updatedAt: Int64 = 0
  ) {
    self.id = id
    self.rev = rev
    self.name = name
    self.aim = aim
    self.due = due
    self.win = win
    self.ships = ships
    self.aside = aside
    self.moves = moves
    self.proposal = proposal
    self.consults = consults
    self.createdAt = createdAt
    self.updatedAt = updatedAt
  }
}

enum AdmiralPlanEdit: Equatable, Sendable {
  case drop(shipId: String)
  case hold(shipId: String)
  case recall(shipId: String)
  case wave(shipId: String, wave: Int)
  case assign(shipId: String, commodoreId: String?, taskforceId: String?)
  case option(proposalId: String, optionId: String)

  var wirePayload: [String: Any] {
    switch self {
    case .drop(let shipId):
      return ["op": "drop", "shipId": shipId]
    case .hold(let shipId):
      return ["op": "hold", "shipId": shipId]
    case .recall(let shipId):
      return ["op": "recall", "shipId": shipId]
    case .wave(let shipId, let wave):
      return ["op": "wave", "shipId": shipId, "wave": max(1, min(99, wave))]
    case .assign(let shipId, let commodoreId, let taskforceId):
      var payload: [String: Any] = ["op": "assign", "shipId": shipId]
      if let taskforceId, !taskforceId.isEmpty {
        payload["taskforceId"] = taskforceId
      } else if let commodoreId, !commodoreId.isEmpty {
        payload["commodoreId"] = commodoreId
      }
      return payload
    case .option(let proposalId, let optionId):
      return ["op": "option", "proposalId": proposalId, "optionId": optionId]
    }
  }
}

enum AdmiralPlanWaitingState: Equatable, Sendable {
  case consulting(names: [String])
  case thinking
  case briefing
  case slow(consultingNames: [String])
}

enum AdmiralPlanShipDiffKind: Equatable, Sendable {
  case dropped
  case moved(fromWave: Int, toWave: Int)
  case changed
  case joined
  case unchanged
}

struct AdmiralPlanShipDiffItem: Identifiable, Equatable, Sendable {
  let id: String
  let ship: AdmiralPlanShip
  let kind: AdmiralPlanShipDiffKind
}

struct AdmiralPlanDialogSummary: Equatable, Sendable {
  let lastUserText: String?
  let admiralSpeech: String?
  let isStreamingSpeech: Bool
  let turnError: String?
}

/// Guards the irreversible operation launch confirmation against concurrent revision changes
/// (SSE `op: "plan"` updates or `409 plan_changed`) and enforces a 500ms double-tap lock
/// after showing the updated fleet. Never auto-retries with a newer revision.
struct AdmiralLaunchRevisionGuard: Equatable, Sendable {
  static let lockDurationMs: Int64 = 500

  private(set) var seenRev: Int
  private(set) var warningCode: String?
  private(set) var lockedUntilMs: Int64?

  init(seenRev: Int) {
    self.seenRev = seenRev
    self.warningCode = nil
    self.lockedUntilMs = nil
  }

  /// Observes a live plan update while the confirmation sheet is open.
  /// Returns `false` when the plan has been closed or launched elsewhere and the sheet should dismiss.
  mutating func observePlan(_ plan: AdmiralPlan?, nowMs: Int64) -> Bool {
    guard let plan else { return false }
    if plan.rev != seenRev {
      seenRev = plan.rev
      warningCode = plan.ships.isEmpty ? "plan_empty" : "plan_changed"
      lockedUntilMs = nowMs + Self.lockDurationMs
    } else if plan.ships.isEmpty {
      warningCode = "plan_empty"
    }
    return true
  }

  /// Handles a launch failure (`409 plan_changed`, `plan_empty`, etc.) without auto-retrying.
  mutating func recordLaunchFailure(errorCode: String, latestPlan: AdmiralPlan?, nowMs: Int64) {
    if let latestPlan {
      seenRev = latestPlan.rev
      warningCode = latestPlan.ships.isEmpty ? "plan_empty" : errorCode
    } else {
      warningCode = errorCode
    }
    lockedUntilMs = nowMs + Self.lockDurationMs
  }

  func isLocked(nowMs: Int64) -> Bool {
    guard let lockedUntilMs else { return false }
    return nowMs < lockedUntilMs
  }

  func canConfirmLaunch(plan: AdmiralPlan?, nowMs: Int64) -> Bool {
    guard let plan, !plan.ships.isEmpty else { return false }
    guard plan.rev == seenRev else { return false }
    return !isLocked(nowMs: nowMs)
  }
}

struct AdmiralApprovalItem: Identifiable, Equatable, Hashable, Sendable {
  let index: Int
  let commodoreId: String?
  let taskforceId: String?
  let alias: String
  let request: String
  let fields: AdmiralDelegationFields?

  init(
    index: Int,
    commodoreId: String?,
    taskforceId: String?,
    alias: String,
    request: String,
    fields: AdmiralDelegationFields? = nil
  ) {
    self.index = index
    self.commodoreId = commodoreId
    self.taskforceId = taskforceId
    self.alias = alias
    self.request = request
    self.fields = fields
  }

  var id: String { "\(index):\(commodoreId ?? taskforceId ?? alias)" }
  var isTaskForce: Bool { taskforceId?.isEmpty == false }
}

struct AdmiralApproval: Identifiable, Equatable, Hashable, Sendable {
  let id: String
  let at: Int64
  let title: String
  let description: String
  let emoji: String
  let taskId: String?
  let items: [AdmiralApprovalItem]
}

struct AdmiralRecallResult: Equatable, Sendable {
  let taskTitle: String
  let cancelled: Int
  let stopped: Int
  let posted: [String]
  let objectives: [AdmiralObjectiveSummary]
}

struct AdmiralErrorPayload: Error, Equatable, Sendable {
  let code: String
  let retriedBy: String?
  let rev: Int?

  init(code: String, retriedBy: String? = nil, rev: Int? = nil) {
    self.code = code
    self.retriedBy = retriedBy
    self.rev = rev
  }
}

// MARK: - Tasks (Operations), Delegations, Open Asks, Activity

enum AdmiralDelegationStatus: String, Equatable, Hashable, Sendable {
  case queued
  case working
  case waitingInput = "waiting_input"
  case completed
  case failed
  case cancelled
}

enum AdmiralDelegationRecovery: Equatable, Hashable, Sendable {
  case recovered
  case superseded
}

enum AdmiralDelegationDisplayState: Equatable, Hashable, Sendable {
  case queued
  case working
  case waitingInput
  case completed
  case failed
  case cancelled
  case excluded
  case recovered
  case superseded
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
  var executionMode: String? = nil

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
  var objectiveExecutionMode: String? = nil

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
  var objectiveExecutionMode: String? = nil
  let request: String
  let fields: AdmiralDelegationFields?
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

  init(
    id: String,
    taskId: String,
    targetKind: String,
    taskforceId: String?,
    taskforceName: String?,
    commodoreId: String,
    commodoreAlias: String,
    theaterLabel: String?,
    objectiveId: String?,
    objectiveTitle: String?,
    objectiveExecutionMode: String? = nil,
    request: String,
    fields: AdmiralDelegationFields? = nil,
    status: AdmiralDelegationStatus,
    needsAttention: Bool,
    attentionReason: String?,
    summary: String?,
    latestReply: String?,
    objectives: [AdmiralObjectiveSummary],
    openAsks: [AdmiralOpenAsk],
    retryOf: String?,
    recoveredBy: String?,
    excludedAt: Int64?,
    createdAt: Int64,
    updatedAt: Int64,
    completedAt: Int64?
  ) {
    self.id = id
    self.taskId = taskId
    self.targetKind = targetKind
    self.taskforceId = taskforceId
    self.taskforceName = taskforceName
    self.commodoreId = commodoreId
    self.commodoreAlias = commodoreAlias
    self.theaterLabel = theaterLabel
    self.objectiveId = objectiveId
    self.objectiveTitle = objectiveTitle
    self.objectiveExecutionMode = objectiveExecutionMode
    self.request = request
    self.fields = fields
    self.status = status
    self.needsAttention = needsAttention
    self.attentionReason = attentionReason
    self.summary = summary
    self.latestReply = latestReply
    self.objectives = objectives
    self.openAsks = openAsks
    self.retryOf = retryOf
    self.recoveredBy = recoveredBy
    self.excludedAt = excludedAt
    self.createdAt = createdAt
    self.updatedAt = updatedAt
    self.completedAt = completedAt
  }

  var isTaskForce: Bool { targetKind == "taskforce" || (taskforceId?.isEmpty == false) }
  var isExcluded: Bool { excludedAt != nil }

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
        updatedAt: updatedAt,
        executionMode: objectiveExecutionMode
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
  let upcoming: [AdmiralPlanShip]
  let hold: AdmiralTaskHold?

  init(
    id: String,
    title: String,
    description: String,
    emoji: String,
    delegationIds: [String],
    status: AdmiralTaskStatus,
    createdAt: Int64,
    updatedAt: Int64,
    completedAt: Int64?,
    archivedAt: Int64?,
    upcoming: [AdmiralPlanShip] = [],
    hold: AdmiralTaskHold? = nil
  ) {
    self.id = id
    self.title = title
    self.description = description
    self.emoji = emoji
    self.delegationIds = delegationIds
    self.status = status
    self.createdAt = createdAt
    self.updatedAt = updatedAt
    self.completedAt = completedAt
    self.archivedAt = archivedAt
    self.upcoming = upcoming
    self.hold = hold
  }

  /// Never treat an operation as completed while upcoming waves remain.
  var effectiveStatus: AdmiralTaskStatus {
    if hold != nil { return .attention }
    if !upcoming.isEmpty && status == .completed { return .active }
    return status
  }

  var isRecallable: Bool {
    archivedAt == nil && (effectiveStatus == .active || effectiveStatus == .attention || !upcoming.isEmpty)
  }

  func isVisibleByDefault(nowMs: Int64) -> Bool {
    if archivedAt != nil { return false }
    if effectiveStatus == .active || effectiveStatus == .attention || !upcoming.isEmpty || hold != nil { return true }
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
  let theaters: [String]
  let objectives: [AdmiralObjectiveSummary]

  init(
    commodoreId: String,
    label: String,
    alias: String?,
    phase: String,
    openAsks: Int,
    activeDelegationCount: Int,
    needsAttention: Bool,
    theaters: [String] = [],
    objectives: [AdmiralObjectiveSummary] = []
  ) {
    self.commodoreId = commodoreId
    self.label = label
    self.alias = alias
    self.phase = phase
    self.openAsks = openAsks
    self.activeDelegationCount = activeDelegationCount
    self.needsAttention = needsAttention
    self.theaters = theaters
    self.objectives = objectives
  }

  var id: String { commodoreId }
  var displayName: String {
    if let alias, !alias.isEmpty { return alias }
    return label.isEmpty ? commodoreId : label
  }
}

struct AdmiralTaskforceInfo: Identifiable, Equatable, Sendable {
  let taskforceId: String
  let name: String
  let topic: String
  let openAsks: Int
  let activeDelegationCount: Int
  let memberCommodoreIds: [String]

  init(
    taskforceId: String,
    name: String,
    topic: String,
    openAsks: Int,
    activeDelegationCount: Int,
    memberCommodoreIds: [String] = []
  ) {
    self.taskforceId = taskforceId
    self.name = name
    self.topic = topic
    self.openAsks = openAsks
    self.activeDelegationCount = activeDelegationCount
    self.memberCommodoreIds = memberCommodoreIds
  }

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
  let planId: String?
  let kind: AdmiralTranscriptEntryKind

  init(seq: Int, at: Int64, turnId: String?, planId: String? = nil, kind: AdmiralTranscriptEntryKind) {
    self.seq = seq
    self.at = at
    self.turnId = turnId
    self.planId = planId
    self.kind = kind
  }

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
  var command: AdmiralCommandMode
  var planning: AdmiralPlan?
  var approvals: [AdmiralApproval]
  var clearedThrough: Int
  var updatedAt: Int64
}

// MARK: - Activity Filtering, Recovery & Ask Projections

enum AdmiralActivityFilter: String, CaseIterable, Equatable, Hashable, Sendable {
  case all
  case attention
  case active
  case recent
}

enum AdmiralActivitySectionKey: String, CaseIterable, Hashable, Sendable {
  case attention
  case active
  case recent
}

enum AdmiralDecisionFocus: Equatable, Sendable {
  case approvals
  case asks
}

enum AdmiralProjections {
  static let chromeDisconnectedCode = "chrome_disconnected"

  static let endedAskCodes: Set<String> = [
    "ask_withdrawn",
    "ask_already_answered",
    "unknown_ask",
    "unknown_delegation",
  ]

  static let targetUnavailableCodes: Set<String> = [
    "unknown_commodore",
    "commodore_unavailable",
    "unknown_taskforce",
    "taskforce_unavailable",
  ]

  static func collectOpenAsks(from delegations: [AdmiralDelegation]) -> [AdmiralAskItem] {
    var result: [AdmiralAskItem] = []
    var seen = Set<String>()
    for delegation in delegations {
      if delegation.excludedAt != nil { continue }
      for ask in delegation.openAsks {
        let key = "\(delegation.id):\(ask.id)"
        guard seen.insert(key).inserted else { continue }
        let objectiveId = ask.objectiveId ?? delegation.objectiveId
        let matchedObj = objectiveId.flatMap { oid in
          delegation.allObjectives.first(where: { $0.objectiveId == oid })
        }
        let objectiveTitle = matchedObj?.title ?? delegation.objectiveTitle
        let objectiveExecutionMode = matchedObj?.executionMode ?? delegation.objectiveExecutionMode
        result.append(
          AdmiralAskItem(
            key: key,
            delegation: delegation,
            ask: ask,
            objectiveId: objectiveId,
            objectiveTitle: objectiveTitle,
            objectiveExecutionMode: objectiveExecutionMode
          )
        )
      }
    }
    return result
  }

  /// Mirrors `delegationRecoveryStatus` from Console: walks `retryOf` chain from `recoveredBy`.
  static func recoveryStatus(
    for delegation: AdmiralDelegation,
    lookup: (String) -> AdmiralDelegation?
  ) -> AdmiralDelegationRecovery? {
    guard let recoveredBy = delegation.recoveredBy, !recoveredBy.isEmpty else { return nil }
    var seen = Set<String>([recoveredBy])
    var cursor = lookup(recoveredBy)?.retryOf
    while let next = cursor, !next.isEmpty {
      if next == delegation.id { return .recovered }
      guard seen.insert(next).inserted else { break }
      cursor = lookup(next)?.retryOf
    }
    return .superseded
  }

  static func displayState(
    for delegation: AdmiralDelegation,
    lookup: (String) -> AdmiralDelegation?
  ) -> AdmiralDelegationDisplayState {
    if delegation.excludedAt != nil { return .excluded }
    if let recovery = recoveryStatus(for: delegation, lookup: lookup) {
      return recovery == .recovered ? .recovered : .superseded
    }
    switch delegation.status {
    case .queued: return .queued
    case .working: return .working
    case .waitingInput: return .waitingInput
    case .completed: return .completed
    case .failed: return .failed
    case .cancelled: return .cancelled
    }
  }

  /// True when an operation belongs in the Attention section (status, hold, or any active branch needs attention / openAsks).
  static func isTaskAttention(
    _ task: AdmiralTask,
    delegationsById: [String: AdmiralDelegation]
  ) -> Bool {
    if task.effectiveStatus == .attention || task.hold != nil { return true }
    for id in task.delegationIds {
      guard let del = delegationsById[id] else { continue }
      if del.isExcluded || del.recoveredBy != nil { continue }
      if del.needsAttention || !del.openAsks.isEmpty || del.status == .failed {
        return true
      }
    }
    return false
  }

  static func classifyTaskSection(
    _ task: AdmiralTask,
    delegationsById: [String: AdmiralDelegation]
  ) -> AdmiralActivitySectionKey {
    if isTaskAttention(task, delegationsById: delegationsById) {
      return .attention
    }
    if task.effectiveStatus == .active || !task.upcoming.isEmpty {
      return .active
    }
    return .recent
  }

  static func matchesFilter(
    _ task: AdmiralTask,
    filter: AdmiralActivityFilter,
    delegationsById: [String: AdmiralDelegation]
  ) -> Bool {
    switch filter {
    case .all: return true
    case .attention: return classifyTaskSection(task, delegationsById: delegationsById) == .attention
    case .active: return classifyTaskSection(task, delegationsById: delegationsById) == .active
    case .recent: return classifyTaskSection(task, delegationsById: delegationsById) == .recent
    }
  }

  /// Mirrors Console `hasUnacknowledgedTasks`: completed operations settled after `lastAcknowledgedAt`.
  static func hasUnacknowledgedTasks(_ state: AdmiralStateView) -> Bool {
    state.tasks.contains { task in
      task.effectiveStatus == .completed
        && (task.completedAt ?? task.updatedAt) > state.lastAcknowledgedAt
    }
  }

  /// C-A01: Hide regular thinking, regular tool, auto-report (`reportDelegationIds`), and planning (`planId`) entries
  /// from the main chat transcript. Keep Fleet Chrome disconnect recovery note at most once per turn.
  static func visibleChatEntries(
    from entries: [AdmiralTranscriptEntry],
    clearedThrough: Int
  ) -> [AdmiralTranscriptEntry] {
    var result: [AdmiralTranscriptEntry] = []
    var chromeNoteTurns = Set<String>()
    var delegations = Set<String>()
    for entry in entries {
      guard entry.seq > clearedThrough else { continue }
      if let planId = entry.planId, !planId.isEmpty { continue }
      switch entry.kind {
      case .clear, .thinking:
        continue
      case .delegation(let id, _, _, _, _, _, _):
        // One line per delegation: later entries only report its progress.
        if delegations.insert(id).inserted { result.append(entry) }
      case .text(_, let reportIds):
        if !reportIds.isEmpty { continue }
        result.append(entry)
      case .tool(_, _, let ok, let error, _):
        if ok == false && error == chromeDisconnectedCode {
          let key = entry.turnId ?? "seq:\(entry.seq)"
          if chromeNoteTurns.insert(key).inserted {
            result.append(entry)
          }
        }
      case .message, .result:
        result.append(entry)
      }
    }
    return result
  }

  /// C-A07: Resolve objective owner across `commodores` + `delegations` union.
  static func resolveObjectiveOwner(_ objectiveId: String, state: AdmiralStateView?) -> String? {
    guard let state, !objectiveId.isEmpty else { return nil }
    for commodore in state.commodores {
      if commodore.objectives.contains(where: { $0.objectiveId == objectiveId }) {
        return commodore.commodoreId
      }
    }
    for delegation in state.delegations {
      if let obj = delegation.allObjectives.first(where: { $0.objectiveId == objectiveId }) {
        return obj.commodoreId ?? (delegation.commodoreId.isEmpty ? nil : delegation.commodoreId)
      }
    }
    return nil
  }

  static func resolveObjectiveSummary(_ objectiveId: String, state: AdmiralStateView?) -> AdmiralObjectiveSummary? {
    guard let state, !objectiveId.isEmpty else { return nil }
    for commodore in state.commodores {
      if let match = commodore.objectives.first(where: { $0.objectiveId == objectiveId }) {
        return match
      }
    }
    for delegation in state.delegations {
      if let match = delegation.allObjectives.first(where: { $0.objectiveId == objectiveId }) {
        return match
      }
    }
    return nil
  }

  /// Resolves a deterministic Mongle avatar key for a Commodore or TaskForce (never falls back to gray person icon).
  static func avatarSubjectId(
    commodoreId: String?,
    taskforceId: String?,
    taskforces: [AdmiralTaskforceInfo]
  ) -> String {
    if let cid = commodoreId, !cid.isEmpty { return cid }
    if let tfId = taskforceId, !tfId.isEmpty {
      if let tf = taskforces.first(where: { $0.taskforceId == tfId }),
         let firstMember = tf.memberCommodoreIds.first, !firstMember.isEmpty {
        return firstMember
      }
      return tfId
    }
    return "admiral-fleet"
  }

  static func mongleInput(
    commodoreId: String?,
    taskforceId: String?,
    taskforces: [AdmiralTaskforceInfo],
    avatarBook: [String: MongleLook],
    state: String = "idle",
    size: CGFloat = 28
  ) -> MongleAvatarInput {
    let key = avatarSubjectId(commodoreId: commodoreId, taskforceId: taskforceId, taskforces: taskforces)
    let look = MongleSpec.shared?.resolveLook(forCommodoreId: key, in: avatarBook)
    return MongleAvatarInput(
      baseId: look?.base ?? 1,
      tone: look?.tone,
      role: "commodore",
      state: state,
      activity: nil,
      size: size
    )
  }

  static func groupUpcomingWaves(_ ships: [AdmiralPlanShip]) -> [(wave: Int, ships: [AdmiralPlanShip])] {
    var grouped: [Int: [AdmiralPlanShip]] = [:]
    for ship in ships {
      grouped[ship.wave, default: []].append(ship)
    }
    return grouped.keys.sorted().map { wave in
      (wave: wave, ships: grouped[wave] ?? [])
    }
  }

  /// Resolves a human-readable Commodore or TaskForce display name from current Admiral state.
  static func resolveCrewName(
    commodoreId: String?,
    taskforceId: String?,
    state: AdmiralStateView?
  ) -> String {
    if let tfId = taskforceId, !tfId.isEmpty {
      if let tf = state?.taskforces.first(where: { $0.taskforceId == tfId }), !tf.name.isEmpty {
        return tf.name
      }
      return tfId
    }
    if let cid = commodoreId, !cid.isEmpty {
      if let c = state?.commodores.first(where: { $0.commodoreId == cid }) {
        return c.displayName
      }
      if let alias = state?.delegations.first(where: { $0.commodoreId == cid })?.commodoreAlias, !alias.isEmpty {
        return alias
      }
      return cid
    }
    return "?"
  }

  static func canDropShip(in plan: AdmiralPlan) -> Bool {
    plan.ships.count >= 2
  }

  /// E1/E2 safety guard: never allow tapping an inline pinned Launch button while the keyboard
  /// covers the fleet roster or while compact landscape height (`verticalSizeClass == .compact`
  /// or `< 440pt`, including 393pt iPhone 16 landscape) obscures the roster.
  static func canShowPinnedLaunchButton(
    shipCount: Int,
    isKeyboardOpen: Bool,
    availableHeight: CGFloat,
    isCompactVertical: Bool = false
  ) -> Bool {
    guard shipCount > 0, !isKeyboardOpen, !isCompactVertical else { return false }
    if availableHeight > 0 && availableHeight < 440 { return false }
    return true
  }

  static func canMoveShipEarlier(_ ship: AdmiralPlanShip) -> Bool {
    ship.wave > 1
  }

  static func canMoveShipLater(_ ship: AdmiralPlanShip, in plan: AdmiralPlan) -> Bool {
    let maxWave = plan.ships.map(\.wave).max() ?? 1
    let sameWaveCount = plan.ships.filter { $0.wave == ship.wave }.count
    return !(ship.wave >= maxWave && sameWaveCount <= 1)
  }

  /// Mirrors Console `admiral-stage.tsx`: keeps latest consult per Commodore in newest-first order.
  static func latestConsultsByCommodore(_ consults: [AdmiralPlanConsult]) -> [AdmiralPlanConsult] {
    var seen = Set<String>()
    var out: [AdmiralPlanConsult] = []
    for consult in consults.reversed() {
      if seen.insert(consult.commodoreId).inserted {
        out.append(consult)
      }
    }
    return out
  }

  /// Computes proposal preview diff matching Console `previewDiff` (`admiral-stage.tsx`).
  static func computeProposalDiff(
    current: [AdmiralPlanShip],
    proposed: [AdmiralPlanShip]
  ) -> [AdmiralPlanShipDiffItem] {
    let currentById = Dictionary(uniqueKeysWithValues: current.map { ($0.id, $0) })
    let proposedById = Dictionary(uniqueKeysWithValues: proposed.map { ($0.id, $0) })
    var result: [AdmiralPlanShipDiffItem] = []

    for cur in current {
      guard let next = proposedById[cur.id] else {
        result.append(AdmiralPlanShipDiffItem(id: "drop-\(cur.id)", ship: cur, kind: .dropped))
        continue
      }
      if next.wave != cur.wave {
        result.append(AdmiralPlanShipDiffItem(id: "move-\(cur.id)", ship: next, kind: .moved(fromWave: cur.wave, toWave: next.wave)))
      } else if next.goal != cur.goal
        || next.commodoreId != cur.commodoreId
        || next.taskforceId != cur.taskforceId
        || next.items != cur.items
        || next.personWords != cur.personWords
        || next.constraints != cur.constraints
        || next.fallback != cur.fallback {
        result.append(AdmiralPlanShipDiffItem(id: "chg-\(cur.id)", ship: next, kind: .changed))
      } else {
        result.append(AdmiralPlanShipDiffItem(id: "keep-\(cur.id)", ship: next, kind: .unchanged))
      }
    }

    for next in proposed where currentById[next.id] == nil {
      result.append(AdmiralPlanShipDiffItem(id: "add-\(next.id)", ship: next, kind: .joined))
    }

    return result
  }

  /// Computes 4-stage planning waiting state matching Console `admiral-conversation.tsx`.
  static func computePlanWaitingState(
    plan: AdmiralPlan,
    state: AdmiralStateView?,
    isTurning: Bool,
    isSending: Bool,
    hasLiveForPlan: Bool,
    hasError: Bool,
    waitingSinceMs: Int64?,
    nowMs: Int64
  ) -> AdmiralPlanWaitingState? {
    guard !hasError else { return nil }
    let pendingConsults = plan.consults.filter { $0.status == .pending }
    let slow: Bool = {
      guard let waitingSinceMs, waitingSinceMs > 0 else { return false }
      return nowMs - waitingSinceMs >= 60_000
    }()

    if !pendingConsults.isEmpty {
      var seen = Set<String>()
      let names: [String] = pendingConsults.compactMap { consult in
        guard seen.insert(consult.commodoreId).inserted else { return nil }
        return resolveCrewName(commodoreId: consult.commodoreId, taskforceId: nil, state: state)
      }
      return slow ? .slow(consultingNames: names) : .consulting(names: names)
    }

    if !hasLiveForPlan && (isTurning || isSending || waitingSinceMs != nil) {
      if slow { return .slow(consultingNames: []) }
      return plan.ships.isEmpty ? .thinking : .briefing
    }

    return nil
  }

  private static let goalHeadingOnlyPattern = try! NSRegularExpression(
    pattern: #"^(?:#{1,6}\s*)?(?:goal|목표)\s*:?\s*$"#,
    options: [.caseInsensitive]
  )

  private static let goalHeadingInlinePattern = try! NSRegularExpression(
    pattern: #"^(?:#{1,6}\s*)?(?:goal|목표)\s*:\s*(.+)$"#,
    options: [.caseInsensitive]
  )

  /// Mirrors `delegationHeadline` from `fleet-protocol`: picks the first body line of the task
  /// without surfacing a `Goal` or `목표` heading.
  static func delegationHeadline(request: String, fields: AdmiralDelegationFields? = nil) -> String {
    if let goal = fields?.value(for: .goal) {
      let firstLine = goal
        .components(separatedBy: CharacterSet.newlines)
        .first?
        .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      if !firstLine.isEmpty { return firstLine }
    }
    let lines = request
      .components(separatedBy: CharacterSet.newlines)
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }
    guard let first = lines.first else { return "" }
    let fullRange = NSRange(first.startIndex..<first.endIndex, in: first)
    if let match = goalHeadingInlinePattern.firstMatch(in: first, options: [], range: fullRange),
       match.numberOfRanges > 1,
       let captureRange = Range(match.range(at: 1), in: first) {
      let inlineText = String(first[captureRange]).trimmingCharacters(in: .whitespacesAndNewlines)
      if !inlineText.isEmpty { return inlineText }
    }
    if goalHeadingOnlyPattern.firstMatch(in: first, options: [], range: fullRange) != nil {
      return lines.count > 1 ? lines[1] : ""
    }
    return first
  }

  /// Extracts planning-scoped speech, last user text, and turn error from transcript + live stream.
  static func planDialogSummary(
    planId: String,
    transcript: [AdmiralTranscriptEntry],
    liveText: String,
    livePlanId: String?,
    liveReportDelegationIds: [String],
    isTurning: Bool,
    isSending: Bool,
    waitingSinceMs: Int64?
  ) -> AdmiralPlanDialogSummary {
    var lastMsg: (seq: Int, text: String)?
    var lastText: (seq: Int, text: String)?
    var lastErr: (seq: Int, error: String?)?

    for entry in transcript {
      switch entry.kind {
      case .message(let text, _) where entry.planId == planId:
        lastMsg = (entry.seq, text)
      case .text(let text, let reportIds) where entry.planId == planId && reportIds.isEmpty:
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
          lastText = (entry.seq, text)
        }
      case .result(let outcome, let err, let detail) where outcome == "error":
        lastErr = (entry.seq, err ?? detail)
      default:
        break
      }
    }

    let liveForPlan = !liveText.isEmpty && livePlanId == planId && liveReportDelegationIds.isEmpty
    let admiralSpeech: String?
    let isStreamingSpeech: Bool
    if liveForPlan {
      admiralSpeech = liveText
      isStreamingSpeech = true
    } else if let lastText,
              lastMsg == nil || lastText.seq > (lastMsg?.seq ?? 0) || (!isTurning && !isSending && waitingSinceMs == nil) {
      admiralSpeech = lastText.text
      isStreamingSpeech = false
    } else {
      admiralSpeech = nil
      isStreamingSpeech = false
    }

    var turnError: String? = nil
    if !liveForPlan, !isTurning, let lastErr, let lastMsg, lastErr.seq > lastMsg.seq {
      if lastText == nil || lastErr.seq > (lastText?.seq ?? 0) {
        turnError = lastErr.error ?? "admiral_failed"
      }
    }

    return AdmiralPlanDialogSummary(
      lastUserText: lastMsg?.text,
      admiralSpeech: admiralSpeech,
      isStreamingSpeech: isStreamingSpeech,
      turnError: turnError
    )
  }
}

// MARK: - Strict Wire Decoders

enum AdmiralWireError: Error, Equatable, Sendable {
  case invalidPayload
  case httpError(status: Int, code: String?)
}

enum AdmiralWire {
  static func decodeErrorPayload(from data: Data) -> AdmiralErrorPayload? {
    guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let code = obj["error"] as? String, !code.isEmpty else { return nil }
    let retriedBy = obj["retriedBy"] as? String
    let rev = intVal(obj["rev"])
    return AdmiralErrorPayload(code: code, retriedBy: retriedBy, rev: rev)
  }

  static func decodeErrorCode(from data: Data) -> String? {
    decodeErrorPayload(from: data)?.code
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
    let command = (obj["command"] as? String).flatMap(AdmiralCommandMode.init(rawValue:)) ?? .ask
    let planning = (obj["planning"] as? [String: Any]).flatMap(decodePlan)
    let approvals = ((obj["approvals"] as? [[String: Any]]) ?? []).compactMap(decodeApproval)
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
      command: command,
      planning: planning,
      approvals: approvals,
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

  static func decodeRecallResult(from data: Data, taskTitle: String) throws -> AdmiralRecallResult {
    guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      throw AdmiralWireError.invalidPayload
    }
    let cancelled = intVal(obj["cancelled"]) ?? 0
    let stopped = intVal(obj["stopped"]) ?? 0
    let posted = (obj["posted"] as? [String]) ?? []
    let objectives = ((obj["objectives"] as? [[String: Any]]) ?? []).compactMap(decodeObjectiveSummary)
    return AdmiralRecallResult(
      taskTitle: taskTitle,
      cancelled: cancelled,
      stopped: stopped,
      posted: posted,
      objectives: objectives
    )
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

  static func decodeDelegationFields(_ raw: Any?) -> AdmiralDelegationFields? {
    guard let obj = raw as? [String: Any] else { return nil }
    let goal = trimmedOptionalString(obj["goal"])
    let context = trimmedOptionalString(obj["context"])
    let personWords = trimmedOptionalString(obj["personWords"])
    let constraints = trimmedOptionalString(obj["constraints"])
    guard goal != nil || context != nil || personWords != nil || constraints != nil else { return nil }
    return AdmiralDelegationFields(
      goal: goal,
      context: context,
      personWords: personWords,
      constraints: constraints
    )
  }

  static func trimmedOptionalString(_ raw: Any?) -> String? {
    guard let text = raw as? String else { return nil }
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : trimmed
  }

  static func decodePlanShip(_ obj: [String: Any]) -> AdmiralPlanShip? {
    guard let id = obj["id"] as? String, !id.isEmpty else { return nil }
    return AdmiralPlanShip(
      id: id,
      commodoreId: obj["commodoreId"] as? String,
      taskforceId: obj["taskforceId"] as? String,
      theaterId: obj["theaterId"] as? String,
      goal: (obj["goal"] as? String) ?? "",
      items: (obj["items"] as? [String]) ?? [],
      personWords: trimmedOptionalString(obj["personWords"]),
      constraints: trimmedOptionalString(obj["constraints"]),
      why: (obj["why"] as? String) ?? "",
      wave: intVal(obj["wave"]) ?? 1,
      fallback: obj["fallback"] as? String
    )
  }

  static func decodeTaskHold(_ obj: [String: Any]?) -> AdmiralTaskHold? {
    guard let obj, let reason = obj["reason"] as? String, !reason.isEmpty else { return nil }
    return AdmiralTaskHold(reason: reason, at: int64(obj["at"]) ?? 0)
  }

  static func decodePlanMove(_ obj: [String: Any]) -> AdmiralPlanMove? {
    guard let id = obj["id"] as? String, !id.isEmpty else { return nil }
    let by = (obj["by"] as? String).flatMap(AdmiralPlanMoveActor.init(rawValue:)) ?? .admiral
    return AdmiralPlanMove(
      id: id,
      at: int64(obj["at"]) ?? 0,
      by: by,
      text: (obj["text"] as? String) ?? ""
    )
  }

  static func decodePlanOption(_ obj: [String: Any]) -> AdmiralPlanOption? {
    guard let id = obj["id"] as? String, !id.isEmpty,
          let label = obj["label"] as? String else { return nil }
    let detail = obj["detail"] as? String
    let ships: [AdmiralPlanShip]? = (obj["ships"] as? [[String: Any]]).map { $0.compactMap(decodePlanShip) }
    return AdmiralPlanOption(id: id, label: label, detail: detail, ships: ships)
  }

  static func decodePlanProposal(_ obj: [String: Any]?) -> AdmiralPlanProposal? {
    guard let obj, let id = obj["id"] as? String, !id.isEmpty else { return nil }
    let options = ((obj["options"] as? [[String: Any]]) ?? []).compactMap(decodePlanOption)
    guard !options.isEmpty else { return nil }
    return AdmiralPlanProposal(id: id, options: options)
  }

  static func decodePlanConsult(_ obj: [String: Any]) -> AdmiralPlanConsult? {
    guard let id = obj["id"] as? String, !id.isEmpty,
          let commodoreId = obj["commodoreId"] as? String, !commodoreId.isEmpty else { return nil }
    let status = (obj["status"] as? String).flatMap(AdmiralPlanConsultStatus.init(rawValue:)) ?? .pending
    return AdmiralPlanConsult(
      id: id,
      commodoreId: commodoreId,
      question: (obj["question"] as? String) ?? "",
      status: status,
      at: int64(obj["at"]) ?? 0,
      approach: obj["approach"] as? String,
      fallback: obj["fallback"] as? String,
      check: obj["check"] as? String
    )
  }

  static func decodePlan(_ obj: [String: Any]) -> AdmiralPlan? {
    guard let id = obj["id"] as? String, !id.isEmpty else { return nil }
    let ships = ((obj["ships"] as? [[String: Any]]) ?? []).compactMap(decodePlanShip)
    let aside = ((obj["aside"] as? [[String: Any]]) ?? []).compactMap(decodePlanShip)
    let moves = ((obj["moves"] as? [[String: Any]]) ?? []).compactMap(decodePlanMove)
    let proposal = decodePlanProposal(obj["proposal"] as? [String: Any])
    let consults = ((obj["consults"] as? [[String: Any]]) ?? []).compactMap(decodePlanConsult)
    return AdmiralPlan(
      id: id,
      rev: intVal(obj["rev"]) ?? 0,
      name: (obj["name"] as? String) ?? "",
      aim: (obj["aim"] as? String) ?? "",
      due: obj["due"] as? String,
      win: obj["win"] as? String,
      ships: ships,
      aside: aside,
      moves: moves,
      proposal: proposal,
      consults: consults,
      createdAt: int64(obj["createdAt"]) ?? 0,
      updatedAt: int64(obj["updatedAt"]) ?? 0
    )
  }

  static func decodePlanLaunchResponse(from data: Data) throws -> (taskId: String, state: AdmiralStateView?) {
    guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          let taskId = obj["taskId"] as? String, !taskId.isEmpty else {
      throw AdmiralWireError.invalidPayload
    }
    let state = (obj["state"] as? [String: Any]).map(decodeStateViewObject)
    return (taskId, state)
  }

  static func decodeApproval(_ obj: [String: Any]) -> AdmiralApproval? {
    guard let id = obj["id"] as? String, !id.isEmpty else { return nil }
    let rawItems = (obj["items"] as? [[String: Any]]) ?? []
    let items: [AdmiralApprovalItem] = rawItems.enumerated().compactMap { idx, item in
      let alias = (item["alias"] as? String) ?? ""
      let request = (item["request"] as? String) ?? ""
      let fields = decodeDelegationFields(item["fields"])
      guard !alias.isEmpty || !request.isEmpty || fields != nil else { return nil }
      return AdmiralApprovalItem(
        index: idx,
        commodoreId: item["commodoreId"] as? String,
        taskforceId: item["taskforceId"] as? String,
        alias: alias,
        request: request,
        fields: fields
      )
    }
    return AdmiralApproval(
      id: id,
      at: int64(obj["at"]) ?? 0,
      title: (obj["title"] as? String) ?? "",
      description: (obj["description"] as? String) ?? "",
      emoji: (obj["emoji"] as? String) ?? "",
      taskId: obj["taskId"] as? String,
      items: items
    )
  }

  static func decodeTask(_ obj: [String: Any]) -> AdmiralTask? {
    guard let id = obj["id"] as? String, !id.isEmpty else { return nil }
    let title = (obj["title"] as? String) ?? ""
    let description = (obj["description"] as? String) ?? ""
    let emoji = (obj["emoji"] as? String) ?? "✦"
    let delegationIds = (obj["delegationIds"] as? [String]) ?? []
    let status = (obj["status"] as? String).flatMap(AdmiralTaskStatus.init(rawValue:)) ?? .active
    let upcoming = ((obj["upcoming"] as? [[String: Any]]) ?? []).compactMap(decodePlanShip)
    let hold = decodeTaskHold(obj["hold"] as? [String: Any])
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
      archivedAt: int64(obj["archivedAt"]),
      upcoming: upcoming,
      hold: hold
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
      objectiveExecutionMode: obj["objectiveExecutionMode"] as? String,
      request: (obj["request"] as? String) ?? "",
      fields: decodeDelegationFields(obj["fields"]),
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
      updatedAt: int64(obj["updatedAt"]) ?? 0,
      executionMode: obj["executionMode"] as? String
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

  /// Substitutes inline `U+FFFC` reference marks in decoded human messages with readable `@title` labels.
  /// Unmatched marks are dropped, matching Console and Android transcript rendering.
  static func resolveMessageReferences(_ text: String, rawReferences: [[String: Any]]?) -> String {
    let mark = "\u{FFFC}"
    guard text.contains(mark) else { return text }
    let titles = (rawReferences ?? []).map { ref -> String in
      let title = (ref["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      if !title.isEmpty { return title }
      return (ref["id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }
    let parts = text.components(separatedBy: mark)
    var out = ""
    for (index, part) in parts.enumerated() {
      out += part
      if index < parts.count - 1, index < titles.count, !titles[index].isEmpty {
        out += "@\(titles[index])"
      }
    }
    return out
  }

  static func decodeTranscriptEntry(_ obj: [String: Any]) -> AdmiralTranscriptEntry? {
    guard let seq = intVal(obj["seq"]),
          let kind = obj["kind"] as? String else { return nil }
    let at = int64(obj["at"]) ?? 0
    let turnId = obj["turnId"] as? String
    let planId = obj["planId"] as? String
    switch kind {
    case "message":
      let rawText = (obj["text"] as? String) ?? ""
      let text = resolveMessageReferences(rawText, rawReferences: obj["references"] as? [[String: Any]])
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
      return AdmiralTranscriptEntry(seq: seq, at: at, turnId: turnId, planId: planId, kind: .message(text: text, images: images))
    case "text":
      let text = (obj["text"] as? String) ?? ""
      let reportIds = (obj["reportDelegationIds"] as? [String]) ?? []
      return AdmiralTranscriptEntry(seq: seq, at: at, turnId: turnId, planId: planId, kind: .text(text: text, reportDelegationIds: reportIds))
    case "thinking":
      let text = (obj["text"] as? String) ?? ""
      return AdmiralTranscriptEntry(seq: seq, at: at, turnId: turnId, planId: planId, kind: .thinking(text: text))
    case "tool":
      let name = (obj["name"] as? String) ?? "tool"
      return AdmiralTranscriptEntry(
        seq: seq,
        at: at,
        turnId: turnId,
        planId: planId,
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
        planId: planId,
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
        planId: planId,
        kind: .result(outcome: outcome, error: obj["error"] as? String, detail: obj["detail"] as? String)
      )
    case "clear":
      return AdmiralTranscriptEntry(seq: seq, at: at, turnId: turnId, planId: planId, kind: .clear)
    default:
      return nil
    }
  }

  private static func decodeCommodoreInfo(_ obj: [String: Any]) -> AdmiralCommodoreInfo? {
    guard let id = obj["commodoreId"] as? String, !id.isEmpty else { return nil }
    let theaters = ((obj["theaters"] as? [[String: Any]]) ?? []).compactMap { $0["label"] as? String }
    let objectives = ((obj["objectives"] as? [[String: Any]]) ?? []).compactMap(decodeObjectiveSummary)
    return AdmiralCommodoreInfo(
      commodoreId: id,
      label: (obj["label"] as? String) ?? id,
      alias: obj["alias"] as? String,
      phase: (obj["phase"] as? String) ?? "idle",
      openAsks: intVal(obj["openAsks"]) ?? 0,
      activeDelegationCount: intVal(obj["activeDelegationCount"]) ?? 0,
      needsAttention: boolVal(obj["needsAttention"]) ?? false,
      theaters: theaters,
      objectives: objectives
    )
  }

  private static func decodeTaskforceInfo(_ obj: [String: Any]) -> AdmiralTaskforceInfo? {
    guard let id = obj["taskforceId"] as? String, !id.isEmpty else { return nil }
    let members = ((obj["members"] as? [[String: Any]]) ?? []).compactMap { $0["commodoreId"] as? String }
    return AdmiralTaskforceInfo(
      taskforceId: id,
      name: (obj["name"] as? String) ?? id,
      topic: (obj["topic"] as? String) ?? "",
      openAsks: intVal(obj["openAsks"]) ?? 0,
      activeDelegationCount: intVal(obj["activeDelegationCount"]) ?? 0,
      memberCommodoreIds: members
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
