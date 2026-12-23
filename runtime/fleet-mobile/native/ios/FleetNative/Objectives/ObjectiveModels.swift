import Foundation

// MARK: - POST /api/v1/objectives/state Wire Contract

struct ObjectiveStateRequest: Encodable, Equatable, Sendable {
  let commodoreId: String
  let language: String

  init(commodoreId: String, language: String) {
    self.commodoreId = commodoreId
    self.language = language.lowercased().hasPrefix("ko") ? "ko" : "en"
  }

  func encodeBody() throws -> Data {
    try JSONEncoder().encode(self)
  }
}

struct ObjectiveLaunchAvailability: Decodable, Equatable, Sendable {
  let available: Bool
}

struct ObjectiveBoardResponse: Decodable, Equatable, Sendable {
  let objectives: [ObjectiveItem]
  let launch: ObjectiveLaunchAvailability?
}

// MARK: - Objective Domain Models

struct ObjectiveCoordinatesFailureCause: Decodable, Equatable, Sendable {
  let message: String
  let name: String?
  let code: String?
  let errorClass: String?
  let exitCode: Int?
  let signal: String?

  var metadataSummary: String? {
    var parts: [String] = []
    if let errorClass, !errorClass.isEmpty { parts.append(errorClass) }
    if let code, !code.isEmpty { parts.append(code) }
    if let exitCode { parts.append("exit \(exitCode)") }
    if let signal, !signal.isEmpty { parts.append(signal) }
    return parts.isEmpty ? nil : parts.joined(separator: " · ")
  }
}

struct ObjectiveLaunchNext: Decodable, Equatable, Sendable {
  let model: String
  let effort: String?
  let failed: String?
  let cause: ObjectiveCoordinatesFailureCause?

  private enum CodingKeys: String, CodingKey {
    case model, effort, failed, cause
  }

  init(
    model: String,
    effort: String? = nil,
    failed: String? = nil,
    cause: ObjectiveCoordinatesFailureCause? = nil
  ) {
    self.model = model
    self.effort = effort
    self.failed = failed
    self.cause = cause
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    model = try container.decode(String.self, forKey: .model)
    effort = try container.decodeIfPresent(String.self, forKey: .effort)
    failed = try container.decodeIfPresent(String.self, forKey: .failed)
    cause = try container.decodeIfPresent(ObjectiveCoordinatesFailureCause.self, forKey: .cause)
  }

  var isReserved: Bool { failed == nil || failed?.isEmpty == true }
  var isFailed: Bool { !(failed?.isEmpty ?? true) }
}

struct ObjectiveMemberFailure: Decodable, Equatable, Sendable {
  let error: String
  let errorDetails: String?
  let lastAssistantMessage: String?
  let apiError: String?
  let consecutiveFailures: Int

  private enum CodingKeys: String, CodingKey {
    case error
    case errorDetails = "error_details"
    case lastAssistantMessage = "last_assistant_message"
    case apiError = "api_error"
    case consecutiveFailures
  }

  init(
    error: String,
    errorDetails: String? = nil,
    lastAssistantMessage: String? = nil,
    apiError: String? = nil,
    consecutiveFailures: Int = 1
  ) {
    self.error = error
    self.errorDetails = errorDetails
    self.lastAssistantMessage = lastAssistantMessage
    self.apiError = apiError
    self.consecutiveFailures = consecutiveFailures
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    error = try container.decodeIfPresent(String.self, forKey: .error) ?? ""
    errorDetails = try container.decodeIfPresent(String.self, forKey: .errorDetails)
    lastAssistantMessage = try container.decodeIfPresent(String.self, forKey: .lastAssistantMessage)
    apiError = try container.decodeIfPresent(String.self, forKey: .apiError)
    consecutiveFailures = try container.decodeIfPresent(Int.self, forKey: .consecutiveFailures) ?? 1
  }

  var rawDiagnosticText: String {
    [error, errorDetails, lastAssistantMessage]
      .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }
      .joined(separator: "\n")
  }
}

struct ObjectiveMemberLaunch: Codable, Equatable, Sendable {
  let mode: String
  let model: String
  let effort: String?

  init(model: String, effort: String? = nil) {
    self.mode = "model"
    self.model = model
    let trimmedEffort = effort?.trimmingCharacters(in: .whitespacesAndNewlines)
    self.effort = (trimmedEffort?.isEmpty == false) ? trimmedEffort : nil
  }
}

struct ObjectiveCommanderLaunch: Encodable, Equatable, Sendable {
  let model: String?
  let effort: String?

  init(model: String? = nil, effort: String? = nil) {
    let trimmedModel = model?.trimmingCharacters(in: .whitespacesAndNewlines)
    self.model = (trimmedModel?.isEmpty == false) ? trimmedModel : nil
    self.effort = effort
  }
}

struct ObjectiveCommanderInfo: Decodable, Equatable, Sendable {
  let sessionName: String?
  let model: String?
  let effort: String?
  let started: Bool
  let outcome: String?
  let next: ObjectiveLaunchNext?

  private enum CodingKeys: String, CodingKey {
    case sessionName, model, effort, started, outcome, next
  }

  init(sessionName: String? = nil, model: String? = nil, effort: String? = nil,
       started: Bool = false, outcome: String? = nil, next: ObjectiveLaunchNext? = nil) {
    self.sessionName = sessionName
    self.model = model
    self.effort = effort
    self.started = started
    self.outcome = outcome
    self.next = next
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    sessionName = try container.decodeIfPresent(String.self, forKey: .sessionName)
    model = try container.decodeIfPresent(String.self, forKey: .model)
    effort = try container.decodeIfPresent(String.self, forKey: .effort)
    started = try container.decodeIfPresent(Bool.self, forKey: .started) ?? false
    outcome = try container.decodeIfPresent(String.self, forKey: .outcome)
    next = try container.decodeIfPresent(ObjectiveLaunchNext.self, forKey: .next)
  }
}

struct ObjectiveCompletion: Decodable, Equatable, Sendable {
  let at: Double
}

struct ObjectiveRemoved: Decodable, Equatable, Sendable {
  let at: Double
  let reason: String?
}

struct ObjectiveRetrospectivePair: Decodable, Equatable, Sendable {
  let point: String
  let detail: String

  private enum CodingKeys: String, CodingKey {
    case point, because, ifOnly
  }

  init(point: String, detail: String) {
    self.point = point
    self.detail = detail
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    point = try container.decode(String.self, forKey: .point)
    if let because = try container.decodeIfPresent(String.self, forKey: .because) {
      detail = because
    } else if let ifOnly = try container.decodeIfPresent(String.self, forKey: .ifOnly) {
      detail = ifOnly
    } else {
      detail = ""
    }
  }
}

struct ObjectiveRetrospective: Decodable, Equatable, Sendable {
  let wentWell: [ObjectiveRetrospectivePair]
  let fellShort: [ObjectiveRetrospectivePair]

  private enum CodingKeys: String, CodingKey {
    case wentWell, fellShort
  }

  init(wentWell: [ObjectiveRetrospectivePair] = [], fellShort: [ObjectiveRetrospectivePair] = []) {
    self.wentWell = wentWell
    self.fellShort = fellShort
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    wentWell = try container.decodeIfPresent([ObjectiveRetrospectivePair].self, forKey: .wentWell) ?? []
    fellShort = try container.decodeIfPresent([ObjectiveRetrospectivePair].self, forKey: .fellShort) ?? []
  }

  var isEmpty: Bool { wentWell.isEmpty && fellShort.isEmpty }
}

struct ObjectiveHandoff: Decodable, Equatable, Sendable {
  let at: Double
  let by: ObjectiveActor?
  let retrospective: ObjectiveRetrospective?

  private enum CodingKeys: String, CodingKey {
    case at, by, retrospective
  }

  init(at: Double, by: ObjectiveActor? = nil, retrospective: ObjectiveRetrospective? = nil) {
    self.at = at
    self.by = by
    self.retrospective = retrospective
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    at = try container.decode(Double.self, forKey: .at)
    by = try container.decodeIfPresent(ObjectiveActor.self, forKey: .by)
    retrospective = try container.decodeIfPresent(ObjectiveRetrospective.self, forKey: .retrospective)
  }

  /// Mirrors `retrospective.tsx`: older records omit `by` when handed off by the commander.
  var isByCommander: Bool {
    guard let by else { return true }
    if case .commander = by { return true }
    return false
  }
}

struct ObjectiveAttachment: Decodable, Equatable, Sendable, Identifiable {
  let id: String
  let n: Int
  let name: String
  let type: String
  let bytes: Int
  let width: Int?
  let height: Int?
  let at: Double

  private enum CodingKeys: String, CodingKey {
    case id, n, name, type, bytes, width, height, at
  }

  init(
    id: String,
    n: Int,
    name: String,
    type: String = "image/png",
    bytes: Int = 0,
    width: Int? = nil,
    height: Int? = nil,
    at: Double = 0
  ) {
    self.id = id
    self.n = n
    self.name = name
    self.type = type
    self.bytes = bytes
    self.width = width
    self.height = height
    self.at = at
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    n = try container.decodeIfPresent(Int.self, forKey: .n) ?? 0
    name = try container.decodeIfPresent(String.self, forKey: .name) ?? ""
    type = try container.decodeIfPresent(String.self, forKey: .type) ?? "image/png"
    bytes = try container.decodeIfPresent(Int.self, forKey: .bytes) ?? 0
    width = try container.decodeIfPresent(Int.self, forKey: .width)
    height = try container.decodeIfPresent(Int.self, forKey: .height)
    at = try container.decodeIfPresent(Double.self, forKey: .at) ?? 0
  }
}

struct ObjectiveRetrospectiveRef: Decodable, Equatable, Hashable, Sendable {
  let sourceObjectiveId: String
  let handoffAt: Double
  let index: Int
}

struct ObjectiveExtension: Decodable, Equatable, Sendable {
  let n: Int
  let at: Double
  let previousHandoff: ObjectiveHandoff?

  private enum CodingKeys: String, CodingKey {
    case n, at, previousHandoff
  }

  init(n: Int, at: Double = 0, previousHandoff: ObjectiveHandoff? = nil) {
    self.n = n
    self.at = at
    self.previousHandoff = previousHandoff
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    n = try container.decodeIfPresent(Int.self, forKey: .n) ?? 0
    at = try container.decodeIfPresent(Double.self, forKey: .at) ?? 0
    previousHandoff = try container.decodeIfPresent(ObjectiveHandoff.self, forKey: .previousHandoff)
  }
}

enum ObjectiveActor: Decodable, Equatable, Sendable {
  case human
  case commander
  case commodore(commodoreId: String, why: String?)
  case objectiveRecord(objectiveId: String, title: String?)

  private enum CodingKeys: String, CodingKey {
    case kind, commodoreId, why, objectiveId, title
  }

  init(from decoder: Decoder) throws {
    if let single = try? decoder.singleValueContainer(),
       let raw = try? single.decode(String.self) {
      self = raw == "commander" ? .commander : .human
      return
    }
    let container = try decoder.container(keyedBy: CodingKeys.self)
    let kind = try container.decodeIfPresent(String.self, forKey: .kind)
    switch kind {
    case "commodore":
      let id = try container.decodeIfPresent(String.self, forKey: .commodoreId) ?? ""
      let why = try container.decodeIfPresent(String.self, forKey: .why)
      self = .commodore(commodoreId: id, why: why)
    case "objectiveRecord":
      let id = try container.decodeIfPresent(String.self, forKey: .objectiveId) ?? ""
      let title = try container.decodeIfPresent(String.self, forKey: .title)
      self = .objectiveRecord(objectiveId: id, title: title)
    default:
      self = .human
    }
  }

  var isHuman: Bool {
    if case .human = self { return true }
    return false
  }
}

struct ObjectiveCriterion: Decodable, Equatable, Sendable, Identifiable {
  let id: String
  let text: String
  let by: ObjectiveActor?
  let met: String?

  private enum CodingKeys: String, CodingKey {
    case id, text, by, met
  }

  init(id: String, text: String, by: ObjectiveActor? = nil, met: String? = nil) {
    self.id = id
    self.text = text
    self.by = by
    self.met = met
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    text = try container.decode(String.self, forKey: .text)
    by = try container.decodeIfPresent(ObjectiveActor.self, forKey: .by)
    met = try container.decodeIfPresent(String.self, forKey: .met)
  }

  var isMet: Bool { met != nil }
  var trimmedEvidence: String? {
    guard let value = met?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else {
      return nil
    }
    return value
  }
}

struct ObjectiveCriterionProposal: Decodable, Equatable, Sendable, Identifiable {
  let id: String
  let kind: String
  let target: String?
  let text: String?
  let reason: String?
  let annotation: String?
  let annotationBy: ObjectiveActor?

  private enum CodingKeys: String, CodingKey {
    case id, kind, target, text, reason, annotation, annotationBy
  }

  init(
    id: String,
    kind: String,
    target: String? = nil,
    text: String? = nil,
    reason: String? = nil,
    annotation: String? = nil,
    annotationBy: ObjectiveActor? = nil
  ) {
    self.id = id
    self.kind = kind
    self.target = target
    self.text = text
    self.reason = reason
    self.annotation = annotation
    self.annotationBy = annotationBy
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    kind = try container.decode(String.self, forKey: .kind)
    target = try container.decodeIfPresent(String.self, forKey: .target)
    text = try container.decodeIfPresent(String.self, forKey: .text)
    reason = try container.decodeIfPresent(String.self, forKey: .reason)
    annotation = try container.decodeIfPresent(String.self, forKey: .annotation)
    annotationBy = try container.decodeIfPresent(ObjectiveActor.self, forKey: .annotationBy)
  }

  var trimmedAnnotation: String? {
    guard let value = annotation?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else {
      return nil
    }
    return value
  }
}

struct ObjectiveActionRecord: Decodable, Equatable, Sendable, Identifiable {
  let id: String
  let at: Double
  let by: ObjectiveActor
  let kind: String
  let targetId: String?
  let proposal: ObjectiveCriterionProposal?
  let handoff: ObjectiveHandoff?

  private enum CodingKeys: String, CodingKey {
    case id, at, by, kind, targetId, proposal, handoff
  }

  init(
    id: String,
    at: Double = 0,
    by: ObjectiveActor = .human,
    kind: String,
    targetId: String? = nil,
    proposal: ObjectiveCriterionProposal? = nil,
    handoff: ObjectiveHandoff? = nil
  ) {
    self.id = id
    self.at = at
    self.by = by
    self.kind = kind
    self.targetId = targetId
    self.proposal = proposal
    self.handoff = handoff
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    at = try container.decodeIfPresent(Double.self, forKey: .at) ?? 0
    by = try container.decodeIfPresent(ObjectiveActor.self, forKey: .by) ?? .human
    kind = try container.decode(String.self, forKey: .kind)
    targetId = try container.decodeIfPresent(String.self, forKey: .targetId)
    proposal = try container.decodeIfPresent(ObjectiveCriterionProposal.self, forKey: .proposal)
    handoff = try container.decodeIfPresent(ObjectiveHandoff.self, forKey: .handoff)
  }
}

struct ObjectiveMember: Decodable, Equatable, Sendable, Identifiable {
  let id: String
  let role: String
  let brief: String?
  let sessionName: String?
  let model: String?
  let effort: String?
  let outcome: String?
  let launch: ObjectiveMemberLaunch?
  let next: ObjectiveLaunchNext?
  let failure: ObjectiveMemberFailure?
  let noReportTool: Bool?
  let by: ObjectiveActor?

  private enum CodingKeys: String, CodingKey {
    case id, role, brief, sessionName, model, effort, outcome, launch, next, failure, noReportTool, by
  }

  init(
    id: String,
    role: String,
    brief: String? = nil,
    sessionName: String? = nil,
    model: String? = nil,
    effort: String? = nil,
    outcome: String? = nil,
    launch: ObjectiveMemberLaunch? = nil,
    next: ObjectiveLaunchNext? = nil,
    failure: ObjectiveMemberFailure? = nil,
    noReportTool: Bool? = nil,
    by: ObjectiveActor? = nil
  ) {
    self.id = id
    self.role = role
    self.brief = brief
    self.sessionName = sessionName
    self.model = model
    self.effort = effort
    self.outcome = outcome
    self.launch = launch
    self.next = next
    self.failure = failure
    self.noReportTool = noReportTool
    self.by = by
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    role = try container.decode(String.self, forKey: .role)
    brief = try container.decodeIfPresent(String.self, forKey: .brief)
    sessionName = try container.decodeIfPresent(String.self, forKey: .sessionName)
    model = try container.decodeIfPresent(String.self, forKey: .model)
    effort = try container.decodeIfPresent(String.self, forKey: .effort)
    outcome = try container.decodeIfPresent(String.self, forKey: .outcome)
    launch = try container.decodeIfPresent(ObjectiveMemberLaunch.self, forKey: .launch)
    next = try container.decodeIfPresent(ObjectiveLaunchNext.self, forKey: .next)
    failure = try container.decodeIfPresent(ObjectiveMemberFailure.self, forKey: .failure)
    noReportTool = try container.decodeIfPresent(Bool.self, forKey: .noReportTool)
    by = try container.decodeIfPresent(ObjectiveActor.self, forKey: .by)
  }

  var hasDiagnosticWarning: Bool {
    outcome == "failed" || failure != nil || next?.isFailed == true || noReportTool == true
  }
}

struct ObjectiveMissionRecord: Decodable, Equatable, Sendable, Identifiable {
  let id: String
  let at: Double
  let lines: [String]
}

struct ObjectiveMission: Decodable, Equatable, Sendable, Identifiable {
  let id: String
  let title: String?
  let text: String
  let done: Bool
  let prerequisites: [String]
  let why: [String: String]
  let objectiveId: String?
  let member: String?
  let unplaced: Bool?
  let records: [ObjectiveMissionRecord]
  let seen: Int

  private enum CodingKeys: String, CodingKey {
    case id, title, text, done, prerequisites, why, objectiveId, member, unplaced, records, seen
  }

  init(id: String, title: String? = nil, text: String, done: Bool = false,
       prerequisites: [String] = [], why: [String: String] = [:], objectiveId: String? = nil, member: String? = nil, unplaced: Bool? = nil,
       records: [ObjectiveMissionRecord] = [], seen: Int = 0) {
    self.id = id
    self.title = title
    self.text = text
    self.done = done
    self.prerequisites = prerequisites
    self.why = why
    self.objectiveId = objectiveId
    self.member = member
    self.unplaced = unplaced
    self.records = records
    self.seen = seen
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    title = try container.decodeIfPresent(String.self, forKey: .title)
    text = try container.decodeIfPresent(String.self, forKey: .text) ?? ""
    done = try container.decodeIfPresent(Bool.self, forKey: .done) ?? false
    prerequisites = try container.decodeIfPresent([String].self, forKey: .prerequisites) ?? []
    why = try container.decodeIfPresent([String: String].self, forKey: .why) ?? [:]
    objectiveId = try container.decodeIfPresent(String.self, forKey: .objectiveId)
    member = try container.decodeIfPresent(String.self, forKey: .member)
    unplaced = try container.decodeIfPresent(Bool.self, forKey: .unplaced)
    records = try container.decodeIfPresent([ObjectiveMissionRecord].self, forKey: .records) ?? []
    seen = try container.decodeIfPresent(Int.self, forKey: .seen) ?? 0
  }

  /// Mirrors `missionTitle` in `runtime/fleet-protocol/features/objectives/shared/types.ts`.
  var displayTitle: String {
    if let title = title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty {
      return title
    }
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.count > 30 {
      return "\(trimmed.prefix(30).trimmingCharacters(in: .whitespacesAndNewlines))…"
    }
    return trimmed
  }

  var hasSeparateBody: Bool {
    guard let title = title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty else {
      return false
    }
    return !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  var latestRecordLine: String? {
    guard let line = records.last?.lines.first?.trimmingCharacters(in: .whitespacesAndNewlines),
          !line.isEmpty else {
      return nil
    }
    return line
  }

  var unseenRecordCount: Int {
    max(0, records.count - seen)
  }
}

struct ObjectiveDecisionOption: Decodable, Equatable, Sendable, Identifiable {
  let id: String
  let label: String
  let description: String?
}

struct ObjectiveDecisionQuestion: Decodable, Equatable, Sendable {
  let header: String?
  let text: String
  let options: [ObjectiveDecisionOption]
  let multiSelect: Bool

  private enum CodingKeys: String, CodingKey {
    case header, text, options, multiSelect
  }

  init(header: String? = nil, text: String, options: [ObjectiveDecisionOption] = [], multiSelect: Bool = false) {
    self.header = header
    self.text = text
    self.options = options
    self.multiSelect = multiSelect
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    header = try container.decodeIfPresent(String.self, forKey: .header)
    text = try container.decode(String.self, forKey: .text)
    options = try container.decodeIfPresent([ObjectiveDecisionOption].self, forKey: .options) ?? []
    multiSelect = try container.decodeIfPresent(Bool.self, forKey: .multiSelect) ?? false
  }
}

struct ObjectiveDecisionAnswer: Decodable, Equatable, Sendable {
  let selectedOptionIds: [String]
  let text: String

  private enum CodingKeys: String, CodingKey {
    case selectedOptionIds, text
  }

  init(selectedOptionIds: [String] = [], text: String = "") {
    self.selectedOptionIds = selectedOptionIds
    self.text = text
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    selectedOptionIds = try container.decodeIfPresent([String].self, forKey: .selectedOptionIds) ?? []
    text = try container.decodeIfPresent(String.self, forKey: .text) ?? ""
  }
}

struct ObjectiveDecision: Decodable, Equatable, Sendable, Identifiable {
  let id: String
  let question: ObjectiveDecisionQuestion
  let answer: ObjectiveDecisionAnswer
  let declined: Bool?
  let requestId: String?
  let at: Double
  let updatedAt: Double?
  let missionId: String?
  let memberId: String?
  var by: ObjectiveActor? = nil

  func formattedAnswer(declinedLabel: String) -> String {
    if declined == true {
      return declinedLabel
    }
    let selectedSet = Set(answer.selectedOptionIds)
    let picked = question.options.filter { selectedSet.contains($0.id) }.map(\.label)
    let custom = answer.text.trimmingCharacters(in: .whitespacesAndNewlines)
    var parts: [String] = []
    if !picked.isEmpty {
      parts.append(picked.joined(separator: " · "))
    }
    if !custom.isEmpty {
      parts.append(custom)
    }
    return parts.joined(separator: "\n")
  }
}

struct ObjectivePersonHoldSettled: Decodable, Equatable, Sendable {
  let at: Double
  let outcome: String
}

struct ObjectivePersonHold: Decodable, Equatable, Sendable {
  let target: String
  let requestId: String?
  let reason: String
  let at: Double
  let settled: ObjectivePersonHoldSettled?

  var isUnsettled: Bool { settled == nil }
}

struct ObjectiveFollowupEvidence: Decodable, Equatable, Sendable {
  let kind: String
  let path: String?
  let line: Int?
  let text: String?
  let note: String?

  private enum CodingKeys: String, CodingKey {
    case kind, path, line, text, note
  }

  init(kind: String, path: String? = nil, line: Int? = nil, text: String? = nil, note: String? = nil) {
    self.kind = kind
    self.path = path
    self.line = line
    self.text = text
    self.note = note
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    kind = try container.decode(String.self, forKey: .kind)
    path = try container.decodeIfPresent(String.self, forKey: .path)
    line = try container.decodeIfPresent(Int.self, forKey: .line)
    text = try container.decodeIfPresent(String.self, forKey: .text)
    note = try container.decodeIfPresent(String.self, forKey: .note)
  }

  /// Mirrors `asEvidence` in console `followups.ts`: reject absolute paths, home, backslashes, and `..` segments.
  var isSafeToDisplay: Bool {
    switch kind {
    case "file", "artifact":
      guard let path, !path.isEmpty else { return false }
      if path.hasPrefix("/") || path.hasPrefix("~") || path.hasPrefix("\\") || path.contains("\\") {
        return false
      }
      if path.count >= 2 {
        let chars = Array(path)
        if chars[0].isASCII && chars[0].isLetter && chars[1] == ":" {
          return false
        }
      }
      if path.split(separator: "/").contains("..") {
        return false
      }
      return true
    case "command":
      return !(text?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
    default:
      return false
    }
  }

  var displayCode: String {
    switch kind {
    case "file":
      let base = path ?? ""
      if let line { return "\(base):\(line)" }
      return base
    case "command":
      return text ?? ""
    default:
      return path ?? ""
    }
  }
}

struct ObjectiveFollowupOrigin: Decodable, Equatable, Sendable {
  let objectiveId: String
  let title: String?
  let candidateId: String?
  let userImpact: String?

  private enum CodingKeys: String, CodingKey {
    case objectiveId, title, candidateId, userImpact
  }

  init(objectiveId: String, title: String? = nil, candidateId: String? = nil, userImpact: String? = nil) {
    self.objectiveId = objectiveId
    self.title = title
    self.candidateId = candidateId
    self.userImpact = userImpact
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    objectiveId = try container.decode(String.self, forKey: .objectiveId)
    title = try container.decodeIfPresent(String.self, forKey: .title)
    candidateId = try container.decodeIfPresent(String.self, forKey: .candidateId)
    userImpact = try container.decodeIfPresent(String.self, forKey: .userImpact)
  }

  var trimmedTitle: String? {
    guard let value = title?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
    return value
  }

  var trimmedUserImpact: String? {
    guard let value = userImpact?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
    return value
  }
}

struct ObjectiveFollowupSummary: Decodable, Equatable, Sendable {
  let id: String?
  let state: String
  let title: String?
  let summary: String?
  let rev: Int?
  let userImpact: String?
  let brief: String?
  let evidence: [ObjectiveFollowupEvidence]

  private enum CodingKeys: String, CodingKey {
    case id, state, title, summary, rev, userImpact, brief, evidence
  }

  init(
    id: String? = nil,
    state: String,
    title: String? = nil,
    summary: String? = nil,
    rev: Int? = nil,
    userImpact: String? = nil,
    brief: String? = nil,
    evidence: [ObjectiveFollowupEvidence] = []
  ) {
    self.id = id
    self.state = state
    self.title = title
    self.summary = summary
    self.rev = rev
    self.userImpact = userImpact
    self.brief = brief
    self.evidence = evidence.filter(\.isSafeToDisplay)
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decodeIfPresent(String.self, forKey: .id)
    state = try container.decode(String.self, forKey: .state)
    title = try container.decodeIfPresent(String.self, forKey: .title)
    summary = try container.decodeIfPresent(String.self, forKey: .summary)
    rev = try container.decodeIfPresent(Int.self, forKey: .rev)
    userImpact = state == "discarded" ? nil : try container.decodeIfPresent(String.self, forKey: .userImpact)
    brief = state == "discarded" ? nil : try container.decodeIfPresent(String.self, forKey: .brief)
    if state == "discarded" {
      evidence = []
    } else {
      let rawEvidence = try container.decodeIfPresent([ObjectiveFollowupEvidence].self, forKey: .evidence) ?? []
      evidence = rawEvidence.filter(\.isSafeToDisplay)
    }
  }

  var trimmedBrief: String? {
    guard let value = brief?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
    return value
  }

  var trimmedSummary: String? {
    guard let value = summary?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
    return value
  }

  var trimmedUserImpact: String? {
    guard let value = userImpact?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
    return value
  }
}

struct ObjectiveFollowupBatchItem: Decodable, Equatable, Sendable, Identifiable {
  struct Snapshot: Decodable, Equatable, Sendable {
    let title: String?
  }

  let candidateId: String
  let title: String
  let state: String
  let objectiveId: String?
  let error: String?

  var id: String { candidateId }

  private enum CodingKeys: String, CodingKey {
    case candidateId, title, snapshot, state, objectiveId, error
  }

  init(
    candidateId: String,
    title: String,
    state: String,
    objectiveId: String? = nil,
    error: String? = nil
  ) {
    self.candidateId = candidateId
    self.title = title
    self.state = state
    self.objectiveId = objectiveId
    self.error = error
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    candidateId = try container.decode(String.self, forKey: .candidateId)
    let snapshot = try container.decodeIfPresent(Snapshot.self, forKey: .snapshot)
    let flatTitle = try container.decodeIfPresent(String.self, forKey: .title)
    let resolved = (snapshot?.title ?? flatTitle)?.trimmingCharacters(in: .whitespacesAndNewlines)
    title = (resolved?.isEmpty == false ? resolved! : candidateId)
    state = try container.decode(String.self, forKey: .state)
    objectiveId = try container.decodeIfPresent(String.self, forKey: .objectiveId)
    error = try container.decodeIfPresent(String.self, forKey: .error)
  }

  var isRetryable: Bool {
    state == "failed" || state == "confirming"
  }

  var isSettled: Bool {
    state == "created" || state == "deleted" || state == "abandoned"
  }
}

struct ObjectiveFollowupBatch: Decodable, Equatable, Sendable, Identifiable {
  let id: String
  let at: Double
  let items: [ObjectiveFollowupBatchItem]

  private enum CodingKeys: String, CodingKey {
    case id, at, items
  }

  init(id: String, at: Double = 0, items: [ObjectiveFollowupBatchItem] = []) {
    self.id = id
    self.at = at
    self.items = items
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    at = try container.decodeIfPresent(Double.self, forKey: .at) ?? 0
    items = try container.decodeIfPresent([ObjectiveFollowupBatchItem].self, forKey: .items) ?? []
  }
}

struct ObjectiveEditedInfo: Decodable, Equatable, Sendable {
  let kinds: [String]

  private enum CodingKeys: String, CodingKey {
    case kinds
  }

  init(kinds: [String] = []) {
    self.kinds = kinds
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    kinds = try container.decodeIfPresent([String].self, forKey: .kinds) ?? []
  }
}

struct ObjectivePrObservation: Decodable, Equatable, Sendable {
  struct ErrorPayload: Decodable, Equatable, Sendable {
    let code: String
  }

  struct LastSuccess: Decodable, Equatable, Sendable {
    let state: String
    let checkedAt: Double
  }

  let state: String
  let checkedAt: Double?
  let stale: Bool
  let title: String?
  let errorCode: String?
  let lastSuccess: LastSuccess?

  private enum CodingKeys: String, CodingKey {
    case state, checkedAt, stale, title, error, lastSuccess
  }

  init(
    state: String,
    checkedAt: Double? = nil,
    stale: Bool = false,
    title: String? = nil,
    errorCode: String? = nil,
    lastSuccess: LastSuccess? = nil
  ) {
    self.state = state
    self.checkedAt = checkedAt
    self.stale = stale
    self.title = title
    self.errorCode = errorCode
    self.lastSuccess = lastSuccess
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    state = try container.decode(String.self, forKey: .state)
    checkedAt = try container.decodeIfPresent(Double.self, forKey: .checkedAt)
    stale = try container.decodeIfPresent(Bool.self, forKey: .stale) ?? false
    title = try container.decodeIfPresent(String.self, forKey: .title)
    errorCode = try container.decodeIfPresent(ErrorPayload.self, forKey: .error)?.code
    lastSuccess = try container.decodeIfPresent(LastSuccess.self, forKey: .lastSuccess)
  }
}

struct ObjectiveResultItem: Decodable, Equatable, Sendable, Identifiable {
  enum Kind: String, Decodable, Equatable, Sendable {
    case pr
    case evidence
    case artifact
    case unknown
  }

  let id: String
  let kind: Kind
  let label: String?
  let note: String?
  let sourceMissionId: String?
  let createdAt: Double
  let updatedAt: Double

  // PR fields
  let url: String?
  let owner: String?
  let repo: String?
  let number: Int?
  let observation: ObjectivePrObservation?

  // Evidence fields
  let evidenceId: String?
  let name: String?
  let mediaType: String?
  let bytes: Int?
  let width: Int?
  let height: Int?
  let capturedAt: Double?

  private enum CodingKeys: String, CodingKey {
    case id, kind, label, note, sourceMissionId, createdAt, updatedAt
    case url, owner, repo, number, observation
    case evidenceId, name, mediaType, bytes, width, height, capturedAt
  }

  init(id: String, kind: Kind, label: String? = nil, note: String? = nil,
       sourceMissionId: String? = nil, createdAt: Double = 0, updatedAt: Double = 0,
       url: String? = nil, owner: String? = nil, repo: String? = nil, number: Int? = nil,
       observation: ObjectivePrObservation? = nil, evidenceId: String? = nil, name: String? = nil,
       mediaType: String? = nil, bytes: Int? = nil, width: Int? = nil, height: Int? = nil,
       capturedAt: Double? = nil) {
    self.id = id
    self.kind = kind
    self.label = label
    self.note = note
    self.sourceMissionId = sourceMissionId
    self.createdAt = createdAt
    self.updatedAt = updatedAt
    self.url = url
    self.owner = owner
    self.repo = repo
    self.number = number
    self.observation = observation
    self.evidenceId = evidenceId
    self.name = name
    self.mediaType = mediaType
    self.bytes = bytes
    self.width = width
    self.height = height
    self.capturedAt = capturedAt
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    let rawKind = try container.decode(String.self, forKey: .kind)
    kind = Kind(rawValue: rawKind) ?? .unknown
    label = try container.decodeIfPresent(String.self, forKey: .label)
    note = try container.decodeIfPresent(String.self, forKey: .note)
    sourceMissionId = try container.decodeIfPresent(String.self, forKey: .sourceMissionId)
    createdAt = try container.decodeIfPresent(Double.self, forKey: .createdAt) ?? 0
    updatedAt = try container.decodeIfPresent(Double.self, forKey: .updatedAt) ?? createdAt
    url = try container.decodeIfPresent(String.self, forKey: .url)
    owner = try container.decodeIfPresent(String.self, forKey: .owner)
    repo = try container.decodeIfPresent(String.self, forKey: .repo)
    number = try container.decodeIfPresent(Int.self, forKey: .number)
    observation = try container.decodeIfPresent(ObjectivePrObservation.self, forKey: .observation)
    evidenceId = try container.decodeIfPresent(String.self, forKey: .evidenceId)
    name = try container.decodeIfPresent(String.self, forKey: .name)
    mediaType = try container.decodeIfPresent(String.self, forKey: .mediaType)
    bytes = try container.decodeIfPresent(Int.self, forKey: .bytes)
    width = try container.decodeIfPresent(Int.self, forKey: .width)
    height = try container.decodeIfPresent(Int.self, forKey: .height)
    capturedAt = try container.decodeIfPresent(Double.self, forKey: .capturedAt)
  }

  var isImageEvidence: Bool {
    guard kind == .evidence, let mediaType else { return false }
    return mediaType.hasPrefix("image/")
  }

  var prReference: String? {
    guard kind == .pr, let owner, let repo, let number else { return nil }
    return "\(owner)/\(repo) #\(number)"
  }
}

// MARK: - Objective Item & Status

enum ObjectiveFlowColumn: String, CaseIterable, Hashable, Identifiable, Sendable {
  case fresh
  case active
  case review
  case done

  var id: String { rawValue }
}

struct ObjectiveConsultation: Decodable, Equatable, Sendable {
  struct Reply: Decodable, Equatable, Sendable { let at: Double }
  let at: Double
  let reply: Reply?
}

struct ObjectiveItem: Decodable, Equatable, Sendable, Identifiable {
  let id: String
  let commodoreId: String
  let theaterId: String
  let title: String
  let createdAt: Double
  let archived: Bool?
  let hasSession: Bool?
  let recorded: Bool?
  let commenced: Bool
  let planning: Bool
  let note: String
  let commander: ObjectiveCommanderInfo
  let done: ObjectiveCompletion?
  let awaitingHandoff: Bool
  let awaitingReview: Bool
  let handoff: ObjectiveHandoff?
  let dueDate: String?
  let today: Bool
  let boardUpdatedAt: Double?
  let stoppedAt: Double?
  let criteria: [ObjectiveCriterion]
  let criteriaProposals: [ObjectiveCriterionProposal]
  let members: [ObjectiveMember]
  let missions: [ObjectiveMission]
  let decisions: [ObjectiveDecision]
  let results: [ObjectiveResultItem]
  let personHolds: [ObjectivePersonHold]
  let followups: [ObjectiveFollowupSummary]
  let followupBatches: [ObjectiveFollowupBatch]
  let origin: ObjectiveFollowupOrigin?
  let consultations: [ObjectiveConsultation]
  let actions: [ObjectiveActionRecord]
  let attachments: [ObjectiveAttachment]
  let retrospectiveRefs: [ObjectiveRetrospectiveRef]
  let extensions: [ObjectiveExtension]
  let removed: ObjectiveRemoved?
  let edited: ObjectiveEditedInfo?
  let planRequest: String?
  /// `solo` objectives have no members; `swarm` objectives run natively in Swarm mode.
  let executionMode: String?

  var isSolo: Bool { executionMode == "solo" }
  var isSwarm: Bool { ObjectiveExecutionMode.isSwarm(executionMode) }
  var isStopped: Bool { !isDone && !awaitingReview && stoppedAt != nil }

  var allowsPlanAction: Bool { !isDone && !isSwarm }
  var allowsHandOffAction: Bool { !isDone && !isSwarm && awaitingHandoff }
  var allowsExtendAction: Bool { !isSwarm && (awaitingReview || isDone) }

  var hasActionBarButtons: Bool {
    if isDone {
      return allowsExtendAction
    }
    return !awaitingReview
      || hasPendingEdits
      || allowsPlanAction
      || allowsHandOffAction
      || (awaitingReview && pendingReview?.kind != .review)
      || commander.started
      || allowsExtendAction
  }

  private enum CodingKeys: String, CodingKey {
    case id, commodoreId, theaterId, title, createdAt, archived, hasSession, recorded
    case commenced, planning, note, commander, done, awaitingHandoff, awaitingReview
    case handoff, dueDate, today, boardUpdatedAt, stoppedAt, criteria, criteriaProposals
    case members, missions, decisions, results, personHolds, followups, followupBatches, origin, consultations, actions
    case attachments, retrospectiveRefs, extensions, removed
    case edited, planRequest, executionMode
  }

  init(id: String, commodoreId: String, theaterId: String = "", title: String,
       createdAt: Double = 0, archived: Bool? = nil, hasSession: Bool? = nil,
       recorded: Bool? = nil, commenced: Bool = false, planning: Bool = false,
       note: String = "", commander: ObjectiveCommanderInfo = ObjectiveCommanderInfo(),
       done: ObjectiveCompletion? = nil, awaitingHandoff: Bool = false,
       awaitingReview: Bool = false, handoff: ObjectiveHandoff? = nil,
       dueDate: String? = nil, today: Bool = false, boardUpdatedAt: Double? = nil,
       stoppedAt: Double? = nil, criteria: [ObjectiveCriterion] = [],
       criteriaProposals: [ObjectiveCriterionProposal] = [],
       members: [ObjectiveMember] = [], missions: [ObjectiveMission] = [],
       decisions: [ObjectiveDecision] = [], results: [ObjectiveResultItem] = [],
       personHolds: [ObjectivePersonHold] = [], followups: [ObjectiveFollowupSummary] = [],
       followupBatches: [ObjectiveFollowupBatch] = [],
       origin: ObjectiveFollowupOrigin? = nil,
       consultations: [ObjectiveConsultation] = [],
       actions: [ObjectiveActionRecord] = [],
       attachments: [ObjectiveAttachment] = [],
       retrospectiveRefs: [ObjectiveRetrospectiveRef] = [],
       extensions: [ObjectiveExtension] = [],
       removed: ObjectiveRemoved? = nil,
       edited: ObjectiveEditedInfo? = nil,
       planRequest: String? = nil,
       executionMode: String? = nil) {
    self.id = id
    self.commodoreId = commodoreId
    self.theaterId = theaterId
    self.title = title
    self.createdAt = createdAt
    self.archived = archived
    self.hasSession = hasSession
    self.recorded = recorded
    self.commenced = commenced
    self.planning = planning
    self.note = note
    self.commander = commander
    self.done = done
    self.awaitingHandoff = awaitingHandoff
    self.awaitingReview = awaitingReview
    self.handoff = handoff
    self.dueDate = dueDate
    self.today = today
    self.boardUpdatedAt = boardUpdatedAt
    self.stoppedAt = stoppedAt
    self.criteria = criteria
    self.criteriaProposals = criteriaProposals
    self.members = members
    self.missions = missions
    self.decisions = decisions
    self.results = results
    self.personHolds = personHolds
    self.followups = followups
    self.followupBatches = followupBatches
    self.origin = origin
    self.consultations = consultations
    self.actions = actions
    self.attachments = attachments
    self.retrospectiveRefs = retrospectiveRefs
    self.extensions = extensions
    self.removed = removed
    self.edited = edited
    self.planRequest = planRequest
    self.executionMode = executionMode
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    commodoreId = try container.decode(String.self, forKey: .commodoreId)
    theaterId = try container.decodeIfPresent(String.self, forKey: .theaterId) ?? ""
    title = try container.decode(String.self, forKey: .title)
    createdAt = try container.decodeIfPresent(Double.self, forKey: .createdAt) ?? 0
    archived = try container.decodeIfPresent(Bool.self, forKey: .archived)
    hasSession = try container.decodeIfPresent(Bool.self, forKey: .hasSession)
    recorded = try container.decodeIfPresent(Bool.self, forKey: .recorded)
    commenced = try container.decodeIfPresent(Bool.self, forKey: .commenced) ?? false
    planning = try container.decodeIfPresent(Bool.self, forKey: .planning) ?? false
    note = try container.decodeIfPresent(String.self, forKey: .note) ?? ""
    commander = try container.decodeIfPresent(ObjectiveCommanderInfo.self, forKey: .commander) ?? ObjectiveCommanderInfo()
    done = try container.decodeIfPresent(ObjectiveCompletion.self, forKey: .done)
    awaitingHandoff = try container.decodeIfPresent(Bool.self, forKey: .awaitingHandoff) ?? false
    awaitingReview = try container.decodeIfPresent(Bool.self, forKey: .awaitingReview) ?? false
    handoff = try container.decodeIfPresent(ObjectiveHandoff.self, forKey: .handoff)
    dueDate = try container.decodeIfPresent(String.self, forKey: .dueDate)
    today = try container.decodeIfPresent(Bool.self, forKey: .today) ?? false
    boardUpdatedAt = try container.decodeIfPresent(Double.self, forKey: .boardUpdatedAt)
    stoppedAt = try container.decodeIfPresent(Double.self, forKey: .stoppedAt)
    criteria = try container.decodeIfPresent([ObjectiveCriterion].self, forKey: .criteria) ?? []
    criteriaProposals = try container.decodeIfPresent([ObjectiveCriterionProposal].self, forKey: .criteriaProposals) ?? []
    members = try container.decodeIfPresent([ObjectiveMember].self, forKey: .members) ?? []
    missions = try container.decodeIfPresent([ObjectiveMission].self, forKey: .missions) ?? []
    decisions = try container.decodeIfPresent([ObjectiveDecision].self, forKey: .decisions) ?? []
    results = try container.decodeIfPresent([ObjectiveResultItem].self, forKey: .results) ?? []
    personHolds = try container.decodeIfPresent([ObjectivePersonHold].self, forKey: .personHolds) ?? []
    followups = try container.decodeIfPresent([ObjectiveFollowupSummary].self, forKey: .followups) ?? []
    followupBatches = try container.decodeIfPresent([ObjectiveFollowupBatch].self, forKey: .followupBatches) ?? []
    origin = try container.decodeIfPresent(ObjectiveFollowupOrigin.self, forKey: .origin)
    consultations = try container.decodeIfPresent([ObjectiveConsultation].self, forKey: .consultations) ?? []
    actions = try container.decodeIfPresent([ObjectiveActionRecord].self, forKey: .actions) ?? []
    attachments = try container.decodeIfPresent([ObjectiveAttachment].self, forKey: .attachments) ?? []
    retrospectiveRefs = try container.decodeIfPresent([ObjectiveRetrospectiveRef].self, forKey: .retrospectiveRefs) ?? []
    extensions = try container.decodeIfPresent([ObjectiveExtension].self, forKey: .extensions) ?? []
    removed = try container.decodeIfPresent(ObjectiveRemoved.self, forKey: .removed)
    edited = try container.decodeIfPresent(ObjectiveEditedInfo.self, forKey: .edited)
    planRequest = try container.decodeIfPresent(String.self, forKey: .planRequest)
    executionMode = try container.decodeIfPresent(String.self, forKey: .executionMode)
  }

  /// Last completed mission title for board row preview (mirrors `command-board.tsx`).
  var latestCompletedMissionTitle: String? {
    missions.last(where: \.done)?.displayTitle
  }

  /// Show retrospective-ref count badge on board rows before start and while not done.
  var shouldShowRetroRefsBadge: Bool {
    !commenced && !isDone && !retrospectiveRefs.isEmpty
  }

  /// 1-based mission index (`#N`) for linked PR/result display.
  func missionNumber(for missionId: String?) -> Int? {
    guard let missionId, !missionId.isEmpty,
          let index = missions.firstIndex(where: { $0.id == missionId }) else {
      return nil
    }
    return index + 1
  }

  /// Mirrors `criterionApproval` in console `actors.ts`.
  func criterionApprover(for criterion: ObjectiveCriterion) -> ObjectiveActor? {
    for action in actions.reversed() {
      guard action.kind == "criteria-approved", let proposal = action.proposal else { continue }
      if (proposal.kind == "add" && proposal.text == criterion.text)
        || (proposal.kind != "add" && proposal.target == criterion.id) {
        return action.by
      }
    }
    return nil
  }

  /// Mirrors `isFollowupSelectable` in console `followups.ts`.
  var isFollowupSelectableForComplete: Bool {
    !isDone && awaitingReview && !hasPendingEdits && criteriaProposals.isEmpty
  }

  /// Live unsettled personHolds deduplicated by target (order preserved).
  var livePersonHoldEntries: [ObjectivePersonHold] {
    let liveTargets = Set(livePersonHoldTargets)
    var seen = Set<String>()
    return personHolds.filter { hold in
      hold.isUnsettled && liveTargets.contains(hold.target) && seen.insert(hold.target).inserted
    }
  }

  var targetKey: ObjectiveTargetKey {
    ObjectiveTargetKey(commodoreId: commodoreId, objectiveId: id)
  }

  /// Active board membership: same commodore (checked by store), not removed, not unrecorded, not archived.
  var isActiveListed: Bool {
    removed == nil && recorded != false && archived != true
  }

  var isDone: Bool { done != nil }
  var isArchived: Bool { archived == true }

  var trimmedDueDate: String? {
    guard let raw = dueDate?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
      return nil
    }
    return raw
  }

  /// Mirrors console `command-board-data.ts`: non-done objectives with a due date carry a live due badge.
  var hasDueDate: Bool {
    !isDone && trimmedDueDate != nil
  }

  func isOverdue(today: String = ObjectiveDueDate.localTodayIso()) -> Bool {
    ObjectiveDueDate.isOverdue(trimmedDueDate, done: isDone, today: today)
  }

  /// Mirrors `needsAttention` in `command-board-data.ts`.
  func needsAttention(today: String = ObjectiveDueDate.localTodayIso()) -> Bool {
    hasLivePersonHold || flowColumn == .review || isOverdue(today: today) || awaitingHandoff
  }

  /// Mirrors `selectTriageItems` in `command-board-data.ts` and `console-decision-rules.md`.
  func isTriageObjective(today: String = ObjectiveDueDate.localTodayIso()) -> Bool {
    guard !isArchived else { return false }
    return flowColumn == .review || hasLivePersonHold || (!isDone && isOverdue(today: today))
  }

  /// Exact triage objective ordering from `console-decision-rules.md` §3:
  /// `personHolds` first -> overdue first -> dueDate ascending -> no dueDate last -> `updatedAt` descending -> `id` ascending.
  static func triageSortOrder(
    _ lhs: ObjectiveItem,
    _ rhs: ObjectiveItem,
    today: String = ObjectiveDueDate.localTodayIso()
  ) -> Bool {
    if lhs.hasLivePersonHold != rhs.hasLivePersonHold {
      return lhs.hasLivePersonHold
    }
    let lhsOverdue = lhs.isOverdue(today: today)
    let rhsOverdue = rhs.isOverdue(today: today)
    if lhsOverdue != rhsOverdue {
      return lhsOverdue
    }
    switch (lhs.hasDueDate ? lhs.trimmedDueDate : nil, rhs.hasDueDate ? rhs.trimmedDueDate : nil) {
    case let (lDue?, rDue?) where lDue != rDue:
      return lDue < rDue
    case (.some, .none):
      return true
    case (.none, .some):
      return false
    default:
      break
    }
    if lhs.effectiveUpdatedAt != rhs.effectiveUpdatedAt {
      return lhs.effectiveUpdatedAt > rhs.effectiveUpdatedAt
    }
    if lhs.id != rhs.id {
      return lhs.id < rhs.id
    }
    return lhs.commodoreId < rhs.commodoreId
  }

  /// Mirrors `livePersonHold` + `heldItemStands` in `runtime/fleet-protocol/features/objectives/shared/board-state.ts`.
  var livePersonHoldTargets: [String] {
    var seen = Set<String>()
    var targets: [String] = []
    for hold in personHolds where hold.isUnsettled {
      let stands: Bool
      switch hold.target {
      case "criteria":
        stands = !criteriaProposals.isEmpty
      case "review":
        stands = awaitingReview && !isDone
      case "followup":
        stands = (awaitingReview || isDone) && followups.contains { $0.state == "open" }
      default:
        stands = false
      }
      if stands, seen.insert(hold.target).inserted {
        targets.append(hold.target)
      }
    }
    return targets
  }

  var hasLivePersonHold: Bool { !livePersonHoldTargets.isEmpty }

  var hasPendingEdits: Bool {
    commander.started && !(edited?.kinds.isEmpty ?? true)
  }

  /// Mirrors `isObjectiveStarted` in `@fleet-console/protocol` (`board-state.ts`).
  var isStarted: Bool {
    commander.started || commenced || planning
  }

  /// Mirrors `classifyObjectiveColumn` in `command-board-data.ts`.
  var flowColumn: ObjectiveFlowColumn {
    if isDone { return .done }
    if awaitingReview || hasLivePersonHold { return .review }
    if !isStarted { return .fresh }
    return .active
  }

  static func flowSortOrder(_ lhs: ObjectiveItem, _ rhs: ObjectiveItem) -> Bool {
    if lhs.flowColumn == .done && rhs.flowColumn == .done {
      let lAt = lhs.done?.at ?? lhs.effectiveUpdatedAt
      let rAt = rhs.done?.at ?? rhs.effectiveUpdatedAt
      if lAt != rAt { return lAt > rAt }
      return lhs.id < rhs.id
    }
    switch (lhs.dueDate, rhs.dueDate) {
    case let (lDue?, rDue?) where !lDue.isEmpty && !rDue.isEmpty && lDue != rDue:
      return lDue < rDue
    case let (lDue?, nil) where !lDue.isEmpty:
      return true
    case let (nil, rDue?) where !rDue.isEmpty:
      return false
    default:
      break
    }
    if lhs.effectiveUpdatedAt != rhs.effectiveUpdatedAt {
      return lhs.effectiveUpdatedAt > rhs.effectiveUpdatedAt
    }
    return lhs.id < rhs.id
  }
  var trimmedNote: String { note.trimmingCharacters(in: .whitespacesAndNewlines) }

  var completedMissionCount: Int { missions.filter(\.done).count }
  var totalMissionCount: Int { missions.count }
  var missionProgressText: String? {
    guard !missions.isEmpty else { return nil }
    return "\(completedMissionCount)/\(totalMissionCount)"
  }
  var missionProgressFraction: Double {
    guard !missions.isEmpty else { return 0.0 }
    return Double(completedMissionCount) / Double(missions.count)
  }

  var metCriteriaCount: Int { criteria.filter(\.isMet).count }
  var totalCriteriaCount: Int { criteria.count }
  var criteriaProgressFraction: Double {
    guard !criteria.isEmpty else { return 0.0 }
    return Double(metCriteriaCount) / Double(criteria.count)
  }

  var effectiveUpdatedAt: Double {
    boardUpdatedAt ?? done?.at ?? createdAt
  }

  // A board's active column does not tell us whether its commander is executing a turn.
  var avatarStateName: String {
    switch flowColumn {
    case .done: return "done"
    case .review: return "awaiting"
    case .fresh: return "fresh"
    case .active: return awaitingHandoff ? "awaiting" : "idle"
    }
  }

  func member(for id: String?) -> ObjectiveMember? {
    guard let id else { return nil }
    return members.first { $0.id == id }
  }
}

// MARK: - Objective Target Key & Board Grouping

/// Uniquely identifies an objective within its owning Commodore.
/// Selection and detail lookup always use this pair so identical IDs or titles never cross owners.
struct ObjectiveTargetKey: Hashable, Sendable, Identifiable {
  let commodoreId: String
  let objectiveId: String

  var id: String { "\(commodoreId)\0\(objectiveId)" }
}

struct ObjectiveTheaterGroup: Equatable, Identifiable, Sendable {
  let id: String
  let commodoreId: String
  let label: String?
  let open: [ObjectiveItem]
  let completed: [ObjectiveItem]

  var totalCount: Int { open.count + completed.count }
  var allObjectives: [ObjectiveItem] { open + completed }

  static func build(
    from objectives: [ObjectiveItem],
    commodores: [CommodoreSummary],
    filteredCommodoreId: String?
  ) -> [ObjectiveTheaterGroup] {
    let commodoresById = Dictionary(uniqueKeysWithValues: commodores.map { ($0.commodoreId, $0) })

    // When showing a single commodore (filtered or only 1 commodore), group by theater like mobile-commander-list.tsx.
    if let singleId = filteredCommodoreId ?? (commodores.count == 1 ? commodores.first?.commodoreId : nil),
       let owner = commodoresById[singleId] {
      let theaterLabels = Dictionary(uniqueKeysWithValues: owner.theaters.map { ($0.theaterId, $0.label) })
      var order: [String] = []
      var grouped: [String: (label: String?, items: [ObjectiveItem])] = [:]

      for objective in objectives where objective.commodoreId == singleId {
        let key = objective.theaterId.isEmpty ? "\(singleId):__none__" : "\(singleId):\(objective.theaterId)"
        if grouped[key] == nil {
          order.append(key)
          let rawLabel = objective.theaterId.isEmpty ? nil : theaterLabels[objective.theaterId]
          let cleanLabel = rawLabel?.trimmingCharacters(in: .whitespacesAndNewlines)
          grouped[key] = (label: (cleanLabel?.isEmpty == false) ? cleanLabel : nil, items: [])
        }
        grouped[key]?.items.append(objective)
      }

      return order.compactMap { key in
        guard let bucket = grouped[key] else { return nil }
        let open = bucket.items.filter { !$0.isDone }
        let completed = bucket.items.filter(\.isDone)
        return ObjectiveTheaterGroup(
          id: key,
          commodoreId: singleId,
          label: bucket.label,
          open: open,
          completed: completed
        )
      }
    }

    // All-commodore board: group by commodore in roster order, preserving open vs completed per group.
    var order: [String] = []
    var grouped: [String: [ObjectiveItem]] = [:]
    for owner in commodores {
      order.append(owner.commodoreId)
      grouped[owner.commodoreId] = []
    }
    for objective in objectives {
      if grouped[objective.commodoreId] == nil {
        order.append(objective.commodoreId)
        grouped[objective.commodoreId] = []
      }
      grouped[objective.commodoreId]?.append(objective)
    }

    return order.compactMap { cid in
      guard let items = grouped[cid], !items.isEmpty else { return nil }
      let label = commodoresById[cid]?.displayName ?? cid
      let open = items.filter { !$0.isDone }
      let completed = items.filter(\.isDone)
      return ObjectiveTheaterGroup(
        id: "commodore:\(cid)",
        commodoreId: cid,
        label: label,
        open: open,
        completed: completed
      )
    }
  }
}

// MARK: - Session Scope Boundary

struct ObjectiveSessionScope: Equatable, Sendable {
  let activeConsoleId: String
  let accountKey: String
  let sessionKey: String
  let accessGrade: ConsoleAccessGrade
  let commodores: [CommodoreSummary]

  init(
    activeConsoleId: String,
    accountKey: String,
    sessionKey: String,
    accessGrade: ConsoleAccessGrade,
    commodores: [CommodoreSummary]
  ) {
    self.activeConsoleId = activeConsoleId
    self.accountKey = accountKey
    self.sessionKey = sessionKey
    self.accessGrade = accessGrade
    self.commodores = commodores
  }

  func commodore(for id: String) -> CommodoreSummary? {
    commodores.first { $0.commodoreId == id }
  }

  func commodoreName(for id: String) -> String {
    commodore(for: id)?.displayName ?? id
  }

  func theaterLabel(commodoreId: String, theaterId: String) -> String? {
    guard !theaterId.isEmpty, let owner = commodore(for: commodoreId) else { return nil }
    let label = owner.theaters.first(where: { $0.theaterId == theaterId })?.label
      .trimmingCharacters(in: .whitespacesAndNewlines)
    return (label?.isEmpty == false) ? label : nil
  }

  func isSameSessionBoundary(as other: ObjectiveSessionScope) -> Bool {
    activeConsoleId == other.activeConsoleId
      && accountKey == other.accountKey
      && sessionKey == other.sessionKey
      && accessGrade == other.accessGrade
  }
}

// MARK: - Objective Write Wire Contracts

struct ObjectiveRecordCreateRequest: Encodable, Sendable {
  struct SessionPayload: Encodable, Sendable {
    let harness: String
  }

  let commodoreId: String
  let theaterId: String
  let title: String
  let dormantBorn: Bool
  let objectiveLanguage: String
  let session: SessionPayload

  init(commodoreId: String, theaterId: String, title: String, language: String) {
    self.commodoreId = commodoreId
    self.theaterId = theaterId
    self.title = title
    self.dormantBorn = true
    self.objectiveLanguage = language.lowercased().hasPrefix("ko") ? "ko" : "en"
    self.session = SessionPayload(harness: "claude-code")
  }
}

struct ObjectiveRecordCreateResponse: Decodable, Sendable {
  struct Record: Decodable, Sendable {
    let id: String
    let commodoreId: String?
    let theaterId: String?
    let title: String?
  }
  let objectiveRecord: Record
}

enum ObjectiveCreateLaunchMode: String, CaseIterable, Identifiable, Sendable {
  case registerOnly
  case plan
  case commence

  var id: String { rawValue }
}

struct ObjectivePatchPayload: Encodable, Sendable {
  let title: String?
  let note: String?
  let today: Bool?
  let dueDate: ObjectiveNullablePatch<String>
  let launch: ObjectiveCommanderLaunch?

  init(
    title: String? = nil,
    note: String? = nil,
    today: Bool? = nil,
    dueDate: ObjectiveNullablePatch<String> = .omit,
    launch: ObjectiveCommanderLaunch? = nil
  ) {
    self.title = title
    self.note = note
    self.today = today
    self.dueDate = dueDate
    self.launch = launch
  }

  private enum CodingKeys: String, CodingKey {
    case title, note, today, dueDate, launch
  }

  func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encodeIfPresent(title, forKey: .title)
    try container.encodeIfPresent(note, forKey: .note)
    try container.encodeIfPresent(today, forKey: .today)
    switch dueDate {
    case .omit:
      break
    case .clear:
      try container.encodeNil(forKey: .dueDate)
    case .set(let value):
      try container.encode(value, forKey: .dueDate)
    }
    try container.encodeIfPresent(launch, forKey: .launch)
  }
}

struct ObjectiveAttachmentRemoveRequest: Encodable, Sendable {
  let objectiveId: String
  let attachmentId: String
  let language: String
}

struct ObjectiveFinishedRequest: Encodable, Sendable {
  let commodoreId: String
  let language: String
}

struct ObjectiveFinishedResponse: Decodable, Sendable {
  let objectives: [ObjectiveItem]
}

enum ObjectiveNullablePatch<Value: Encodable & Sendable>: Sendable {
  case omit
  case clear
  case set(Value)
}

struct ObjectiveMemberAddPayload: Encodable, Sendable {
  let role: String
  let brief: String?
  let launch: ObjectiveMemberLaunch?
}

struct ObjectiveMemberAddRequest: Encodable, Sendable {
  let objectiveId: String
  let member: ObjectiveMemberAddPayload
  let language: String

  init(objectiveId: String, role: String, brief: String?, launch: ObjectiveMemberLaunch?, language: String) {
    self.objectiveId = objectiveId
    let cleanBrief = brief?.trimmingCharacters(in: .whitespacesAndNewlines)
    self.member = ObjectiveMemberAddPayload(
      role: role.trimmingCharacters(in: .whitespacesAndNewlines),
      brief: (cleanBrief?.isEmpty == false) ? cleanBrief : nil,
      launch: launch
    )
    self.language = language.lowercased().hasPrefix("ko") ? "ko" : "en"
  }
}

struct ObjectiveMemberPatchPayload: Encodable, Sendable {
  let role: String?
  let brief: ObjectiveNullablePatch<String>
  let launch: ObjectiveNullablePatch<ObjectiveMemberLaunch>

  private enum CodingKeys: String, CodingKey {
    case role, brief, launch
  }

  func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    if let role {
      try container.encode(role, forKey: .role)
    }
    switch brief {
    case .omit: break
    case .clear: try container.encodeNil(forKey: .brief)
    case .set(let value): try container.encode(value, forKey: .brief)
    }
    switch launch {
    case .omit: break
    case .clear: try container.encodeNil(forKey: .launch)
    case .set(let value): try container.encode(value, forKey: .launch)
    }
  }
}

struct ObjectiveMemberPatchRequest: Encodable, Sendable {
  let objectiveId: String
  let memberId: String
  let patch: ObjectiveMemberPatchPayload
  let language: String

  init(
    objectiveId: String,
    memberId: String,
    role: String? = nil,
    brief: ObjectiveNullablePatch<String> = .omit,
    launch: ObjectiveNullablePatch<ObjectiveMemberLaunch> = .omit,
    language: String
  ) {
    self.objectiveId = objectiveId
    self.memberId = memberId
    self.patch = ObjectiveMemberPatchPayload(role: role, brief: brief, launch: launch)
    self.language = language.lowercased().hasPrefix("ko") ? "ko" : "en"
  }
}

struct ObjectiveMemberRefRequest: Encodable, Sendable {
  let objectiveId: String
  let memberId: String
  let language: String

  init(objectiveId: String, memberId: String, language: String) {
    self.objectiveId = objectiveId
    self.memberId = memberId
    self.language = language.lowercased().hasPrefix("ko") ? "ko" : "en"
  }
}

struct ObjectivePatchRequest: Encodable, Sendable {
  let objectiveId: String
  let patch: ObjectivePatchPayload
  let language: String

  init(objectiveId: String, patch: ObjectivePatchPayload, language: String) {
    self.objectiveId = objectiveId
    self.patch = patch
    self.language = language.lowercased().hasPrefix("ko") ? "ko" : "en"
  }
}

struct ObjectiveRefRequest: Encodable, Sendable {
  let objectiveId: String
  let language: String

  init(objectiveId: String, language: String) {
    self.objectiveId = objectiveId
    self.language = language.lowercased().hasPrefix("ko") ? "ko" : "en"
  }
}

struct ObjectiveContextRequest: Encodable, Sendable {
  let objectiveId: String
  let context: String?
  let language: String

  init(objectiveId: String, context: String? = nil, language: String) {
    self.objectiveId = objectiveId
    let trimmed = context?.trimmingCharacters(in: .whitespacesAndNewlines)
    self.context = (trimmed?.isEmpty == false) ? trimmed : nil
    self.language = language.lowercased().hasPrefix("ko") ? "ko" : "en"
  }
}

struct ObjectiveExtendRequest: Encodable, Sendable {
  let objectiveId: String
  let context: String
  let language: String

  init(objectiveId: String, context: String, language: String) {
    self.objectiveId = objectiveId
    self.context = context.trimmingCharacters(in: .whitespacesAndNewlines)
    self.language = language.lowercased().hasPrefix("ko") ? "ko" : "en"
  }
}

struct ObjectiveFollowupSelection: Encodable, Equatable, Sendable {
  let id: String
  let rev: Int
}

struct ObjectiveCompleteRequest: Encodable, Sendable {
  let objectiveId: String
  let undone: Bool?
  let batchId: String?
  let followups: [ObjectiveFollowupSelection]?
  let language: String

  init(
    objectiveId: String,
    undone: Bool? = nil,
    batchId: String? = nil,
    followups: [ObjectiveFollowupSelection]? = nil,
    language: String
  ) {
    self.objectiveId = objectiveId
    self.undone = undone
    self.batchId = batchId
    self.followups = followups
    self.language = language.lowercased().hasPrefix("ko") ? "ko" : "en"
  }
}

struct ObjectiveArchiveRequest: Encodable, Sendable {
  let objectiveId: String
  let restorable: Bool
  let language: String

  init(objectiveId: String, language: String) {
    self.objectiveId = objectiveId
    self.restorable = true
    self.language = language.lowercased().hasPrefix("ko") ? "ko" : "en"
  }
}

struct ObjectiveProposalActionRequest: Encodable, Sendable {
  let objectiveId: String
  let proposalId: String
  let language: String

  init(objectiveId: String, proposalId: String, language: String) {
    self.objectiveId = objectiveId
    self.proposalId = proposalId
    self.language = language.lowercased().hasPrefix("ko") ? "ko" : "en"
  }
}

struct ObjectiveCriterionAnnotateRequest: Encodable, Sendable {
  static let maxAnnotationLength = 300

  let objectiveId: String
  let proposalId: String
  let annotation: String
  let language: String

  init(objectiveId: String, proposalId: String, annotation: String, language: String) {
    self.objectiveId = objectiveId
    self.proposalId = proposalId
    let trimmed = annotation.trimmingCharacters(in: .whitespacesAndNewlines)
    self.annotation = String(trimmed.prefix(Self.maxAnnotationLength))
    self.language = language.lowercased().hasPrefix("ko") ? "ko" : "en"
  }
}

struct ObjectivePersonHoldReturnRequest: Encodable, Sendable {
  let objectiveId: String
  let target: String
  let language: String

  init(objectiveId: String, target: String, language: String) {
    self.objectiveId = objectiveId
    self.target = target
    self.language = language.lowercased().hasPrefix("ko") ? "ko" : "en"
  }
}

struct ObjectiveFollowupAdoptRequest: Encodable, Sendable {
  let objectiveId: String
  let batchId: String
  let followups: [ObjectiveFollowupSelection]
  let language: String

  init(objectiveId: String, batchId: String, followups: [ObjectiveFollowupSelection], language: String) {
    self.objectiveId = objectiveId
    self.batchId = batchId
    self.followups = followups
    self.language = language.lowercased().hasPrefix("ko") ? "ko" : "en"
  }
}

struct ObjectiveFollowupDiscardRequest: Encodable, Sendable {
  let objectiveId: String
  let candidateId: String
  let language: String

  init(objectiveId: String, candidateId: String, language: String) {
    self.objectiveId = objectiveId
    self.candidateId = candidateId
    self.language = language.lowercased().hasPrefix("ko") ? "ko" : "en"
  }
}

struct ObjectiveFollowupRetryRequest: Encodable, Sendable {
  let objectiveId: String
  let batchId: String
  let candidateId: String
  let language: String

  init(objectiveId: String, batchId: String, candidateId: String, language: String) {
    self.objectiveId = objectiveId
    self.batchId = batchId
    self.candidateId = candidateId
    self.language = language.lowercased().hasPrefix("ko") ? "ko" : "en"
  }
}

struct ObjectiveStartResponse: Decodable, Sendable {
  struct FailedMember: Decodable, Sendable {
    let role: String
  }
  let failed: [FailedMember]?
}

struct ObjectiveServerErrorBody: Decodable, Sendable {
  let error: String?
}

/// The same pending decision appears in the home feed, Flow and the detail view.
struct ObjectiveReview: Equatable, Sendable {
  enum Kind: String, Sendable { case criteria, followup, review }
  let kind: Kind
  let reason: String?

  static func kind(hasProposals: Bool, hasOpenFollowup: Bool) -> Kind {
    if hasProposals { return .criteria }
    return hasOpenFollowup ? .followup : .review
  }

  func title(ko: Bool) -> String {
    switch kind {
    case .criteria: return ko ? "기준 승인" : "Approve criteria"
    case .followup: return ko ? "후속 선택" : "Choose follow-up"
    case .review: return ko ? "완료 검토" : "Review completion"
    }
  }

  func summary(ko: Bool) -> String {
    if let reason, !reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return reason }
    switch kind {
    case .criteria: return ko ? "제안된 기준을 승인하거나 거절해 주세요." : "Approve or reject proposed criteria."
    case .followup: return ko ? "이어서 진행할 목표를 선택해 주세요." : "Choose which objective to pursue next."
    case .review: return ko ? "결과를 확인하고 완료 여부를 결정해 주세요." : "Check the results before marking complete."
    }
  }
}

extension ObjectiveItem {
  var pendingReview: ObjectiveReview? {
    guard flowColumn == .review else { return nil }
    let kind = ObjectiveReview.kind(hasProposals: !criteriaProposals.isEmpty,
                                    hasOpenFollowup: followups.contains { $0.state == "open" })
    let reason = personHolds.first { $0.isUnsettled && $0.target == kind.rawValue }?.reason
    return ObjectiveReview(kind: kind, reason: reason)
  }
}

// MARK: - Local Due Date Helpers (mirrors local-date.ts)

enum ObjectiveDueDate {
  /// Local calendar `YYYY-MM-DD`, shared across board filters, badges, and triage sorting.
  static func localTodayIso(now: Date = Date(), calendar: Calendar = .current) -> String {
    let comps = calendar.dateComponents([.year, .month, .day], from: now)
    let year = comps.year ?? 1970
    let month = comps.month ?? 1
    let day = comps.day ?? 1
    return String(format: "%04d-%02d-%02d", year, month, day)
  }

  static func isOverdue(_ dueDate: String?, done: Bool, today: String = localTodayIso()) -> Bool {
    guard !done, let dueDate, !dueDate.isEmpty else { return false }
    return dueDate < today
  }

  /// Short `M/D` label matching console `formatShortDueDate`.
  static func shortLabel(_ dueDate: String) -> String {
    let parts = dueDate.split(separator: "-")
    guard parts.count == 3, let month = Int(parts[1]), let day = Int(parts[2]) else {
      return dueDate
    }
    return "\(month)/\(day)"
  }

  /// Parses local calendar `YYYY-MM-DD` to a local midday `Date` for `DatePicker`.
  static func date(from iso: String?, calendar: Calendar = .current) -> Date? {
    guard let iso else { return nil }
    let trimmed = iso.trimmingCharacters(in: .whitespacesAndNewlines)
    let parts = trimmed.split(separator: "-")
    guard parts.count == 3,
          let year = Int(parts[0]),
          let month = Int(parts[1]),
          let day = Int(parts[2]),
          (1...12).contains(month),
          (1...31).contains(day) else {
      return nil
    }
    var comps = DateComponents()
    comps.year = year
    comps.month = month
    comps.day = day
    comps.hour = 12
    return calendar.date(from: comps)
  }

  static func isoString(from date: Date, calendar: Calendar = .current) -> String {
    localTodayIso(now: date, calendar: calendar)
  }
}

// MARK: - Board Filter & Search Helpers (B-10)

struct ObjectiveBoardFilter: Equatable, Sendable {
  var selectedCommodoreIds: Set<String> = []
  var onlyAttention: Bool = false
  var onlyDue: Bool = false
  var onlyOverdue: Bool = false
  var searchQuery: String = ""

  var trimmedSearchQuery: String {
    searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  var normalizedSearchQuery: String {
    trimmedSearchQuery.lowercased()
  }

  var conditionFilterCount: Int {
    (onlyAttention ? 1 : 0) + (onlyDue ? 1 : 0) + (onlyOverdue ? 1 : 0)
  }

  /// Active count inside the Filter bottom sheet (selected commodores + quick conditions).
  var sheetFilterCount: Int {
    selectedCommodoreIds.count + conditionFilterCount
  }

  /// Total active filter count including non-empty search query (matches console `activeFilterCount`).
  var activeFilterCount: Int {
    sheetFilterCount + (trimmedSearchQuery.isEmpty ? 0 : 1)
  }

  var isActive: Bool {
    activeFilterCount > 0
  }

  var singleSelectedCommodoreId: String? {
    selectedCommodoreIds.count == 1 ? selectedCommodoreIds.first : nil
  }

  /// Deterministic signature for distinguishing filter switches from item resolution in triage.
  var filterSignature: String {
    let owners = selectedCommodoreIds.sorted().joined(separator: ",")
    return "\(owners)|\(trimmedSearchQuery)|\(onlyAttention ? 1 : 0)|\(onlyDue ? 1 : 0)|\(onlyOverdue ? 1 : 0)"
  }

  func matches(
    objective: ObjectiveItem,
    commodoreName: String,
    today: String = ObjectiveDueDate.localTodayIso(),
    ignoreCommodoreFilter: Bool = false
  ) -> Bool {
    if !ignoreCommodoreFilter && !selectedCommodoreIds.isEmpty && !selectedCommodoreIds.contains(objective.commodoreId) {
      return false
    }
    if onlyAttention && !objective.needsAttention(today: today) {
      return false
    }
    if onlyDue && !objective.hasDueDate {
      return false
    }
    if onlyOverdue && !objective.isOverdue(today: today) {
      return false
    }
    let query = normalizedSearchQuery
    if !query.isEmpty {
      let haystack = ObjectiveSearchMatch.cardSearchText(
        title: objective.title,
        note: objective.trimmedNote,
        owner: commodoreName
      ).lowercased()
      if !haystack.contains(query) {
        return false
      }
    }
    return true
  }

  mutating func clearAll() {
    selectedCommodoreIds = []
    onlyAttention = false
    onlyDue = false
    onlyOverdue = false
    searchQuery = ""
  }
}

struct ObjectiveSearchExcerpt: Equatable, Sendable {
  let label: String
  let text: String
  let hasLeadingEllipsis: Bool
  let hasTrailingEllipsis: Bool
}

enum ObjectiveSearchMatch {
  static func cardSearchText(title: String, note: String, owner: String) -> String {
    "\(title) \(note) \(owner)"
  }

  /// Returns non-overlapping literal case-insensitive ranges matching `query` in `text`.
  static func matchRanges(in text: String, query: String) -> [Range<String.Index>] {
    let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, !text.isEmpty else { return [] }
    var ranges: [Range<String.Index>] = []
    var searchStart = text.startIndex
    while searchStart < text.endIndex,
          let range = text.range(of: trimmed, options: [.caseInsensitive], range: searchStart..<text.endIndex) {
      ranges.append(range)
      searchStart = range.upperBound
    }
    return ranges
  }

  static func excerpt(
    label: String,
    in text: String,
    query: String,
    leadingChars: Int = 8,
    trailingChars: Int = 52
  ) -> ObjectiveSearchExcerpt? {
    guard let first = matchRanges(in: text, query: query).first else { return nil }
    var start = first.lowerBound
    var walkedLeading = 0
    while start > text.startIndex && walkedLeading < leadingChars {
      start = text.index(before: start)
      walkedLeading += 1
    }
    var end = first.upperBound
    var walkedTrailing = 0
    while end < text.endIndex && walkedTrailing < trailingChars {
      end = text.index(after: end)
      walkedTrailing += 1
    }
    return ObjectiveSearchExcerpt(
      label: label,
      text: String(text[start..<end]),
      hasLeadingEllipsis: start > text.startIndex,
      hasTrailingEllipsis: end < text.endIndex
    )
  }

  /// Mirrors `CardMatchContext` in `command-board-search.tsx`: returns a brief/context excerpt
  /// only when the match did not appear directly in `title` or `owner`.
  static func cardContextExcerpt(
    title: String,
    note: String,
    owner: String,
    query: String,
    briefLabel: String,
    contextLabel: String
  ) -> ObjectiveSearchExcerpt? {
    let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    if !matchRanges(in: title, query: trimmed).isEmpty || !matchRanges(in: owner, query: trimmed).isEmpty {
      return nil
    }
    if let briefMatch = excerpt(label: briefLabel, in: note, query: trimmed) {
      return briefMatch
    }
    let combined = cardSearchText(title: title, note: note, owner: owner)
    return excerpt(label: contextLabel, in: combined, query: trimmed)
  }
}

// MARK: - Objective Detail Fold Policy (mirrors command-board-detail-fold.ts)

enum ObjectiveDetailFoldSection: String, CaseIterable, Hashable, Sendable {
  case brief
  case retroRefs
  case members
  case criteria
  case missions
  case evidence
  case followup
}

struct ObjectiveDetailFoldState: Equatable, Sendable {
  private(set) var overrides: [ObjectiveDetailFoldSection: Bool] = [:]

  /// State-based default openness matching `SECTION_DEFAULTS` in `command-board-detail-fold.ts`,
  /// plus auto-expand on pending criteria proposals/hold or open follow-ups/followup hold.
  static func defaultOpen(
    for section: ObjectiveDetailFoldSection,
    objective: ObjectiveItem
  ) -> Bool {
    let column = objective.flowColumn
    switch section {
    case .brief:
      return column == .fresh
    case .retroRefs:
      return !objective.commenced && !objective.isDone
    case .members:
      if objective.commander.outcome == "failed"
          || objective.commander.next?.isFailed == true
          || objective.members.contains(where: \.hasDiagnosticWarning) {
        return true
      }
      return true
    case .criteria:
      if !objective.criteriaProposals.isEmpty || objective.livePersonHoldTargets.contains("criteria") {
        return true
      }
      return column != .active
    case .missions:
      return column == .fresh || column == .active
    case .evidence:
      return column == .review || column == .done
    case .followup:
      if objective.livePersonHoldTargets.contains("followup") || objective.followups.contains(where: { $0.state == "open" }) {
        return true
      }
      return true
    }
  }

  func isOpen(_ section: ObjectiveDetailFoldSection, for objective: ObjectiveItem) -> Bool {
    if let override = overrides[section] {
      return override
    }
    return Self.defaultOpen(for: section, objective: objective)
  }

  /// Mirrors `withFoldOverride` in `command-board-detail-fold.ts`: clears the override when returning to default.
  mutating func setOpen(_ next: Bool, section: ObjectiveDetailFoldSection, for objective: ObjectiveItem) {
    let fallback = Self.defaultOpen(for: section, objective: objective)
    if next == fallback {
      overrides.removeValue(forKey: section)
    } else {
      overrides[section] = next
    }
  }

  mutating func toggle(_ section: ObjectiveDetailFoldSection, for objective: ObjectiveItem) {
    let current = isOpen(section, for: objective)
    setOpen(!current, section: section, for: objective)
  }
}

// MARK: - Mission States Engine (mirrors mission-states.ts & types.ts)

enum ObjectiveMissionState: String, Equatable, Sendable {
  case done
  case unplaced
  case ready
  case blocked
  case running
  case awaiting
  case error
}

enum ObjectiveMissionStates {
  /// Mirrors `isLoose` in `runtime/fleet-protocol/features/objectives/shared/types.ts`.
  static func isLoose(_ mission: ObjectiveMission) -> Bool {
    mission.unplaced == true && !mission.done
  }

  /// Mirrors `missionReady` in `runtime/fleet-protocol/features/objectives/shared/types.ts`.
  static func isReady(_ mission: ObjectiveMission, in missions: [ObjectiveMission]) -> Bool {
    guard mission.unplaced != true else { return false }
    let byId = Dictionary(uniqueKeysWithValues: missions.map { ($0.id, $0) })
    return mission.prerequisites.allSatisfy { prereqId in
      byId[prereqId]?.done ?? true
    }
  }

  static func shownActivity(_ activity: String) -> String {
    activity == "background" ? "running" : activity
  }

  /// Mirrors `graphMissionStates` in `mission-states.ts`: only the first ready mission per owner
  /// receives the owner's active `running` / `awaiting` state.
  static func graphStates(
    for objective: ObjectiveItem,
    activityOf: (String) -> String
  ) -> [String: ObjectiveMissionState] {
    var states: [String: ObjectiveMissionState] = [:]
    var activeOwners = Set<String>()
    for mission in objective.missions {
      let owner = mission.member ?? objective.id
      let activity = shownActivity(activityOf(owner))
      var state: ObjectiveMissionState
      if mission.done {
        state = .done
      } else if isLoose(mission) {
        state = .unplaced
      } else if isReady(mission, in: objective.missions) {
        state = .ready
      } else {
        state = .blocked
      }
      if state == .ready && !activeOwners.contains(owner) && (activity == "running" || activity == "awaiting") {
        state = (activity == "awaiting") ? .awaiting : .running
        activeOwners.insert(owner)
      }
      states[mission.id] = state
    }
    return states
  }

  /// Mirrors `resolveMissionDockStates` in `mission-states.ts`: promotes a `ready` mission to `.error`
  /// when its assigned owner has `outcome == "failed"`.
  static func resolveDockStates(
    for objective: ObjectiveItem,
    activityOf: (String) -> String
  ) -> [String: ObjectiveMissionState] {
    let base = graphStates(for: objective, activityOf: activityOf)
    let membersById = Dictionary(uniqueKeysWithValues: objective.members.map { ($0.id, $0) })
    var states: [String: ObjectiveMissionState] = [:]
    for mission in objective.missions {
      let state = base[mission.id] ?? .blocked
      if state == .ready {
        let ownerFailed: Bool
        if let memberId = mission.member {
          ownerFailed = membersById[memberId]?.outcome == "failed"
        } else {
          ownerFailed = objective.commander.outcome == "failed"
        }
        if ownerFailed {
          states[mission.id] = .error
          continue
        }
      }
      states[mission.id] = state
    }
    return states
  }
}

// MARK: - Launch Model Roster (GET /api/v1/models/roster?target=launch, B-18)

struct ObjectiveLaunchModelChip: Equatable, Identifiable, Sendable {
  let id: String
  let label: String
  let effort: String
}

struct ObjectiveLaunchModelRow: Equatable, Identifiable, Sendable {
  let id: String
  let label: String
  let modelId: String
  let defaultEffort: String?
  let chips: [ObjectiveLaunchModelChip]
}

struct ObjectiveLaunchModelGroup: Equatable, Identifiable, Sendable {
  let id: String
  let label: String
  let rows: [ObjectiveLaunchModelRow]
}

enum ObjectiveLaunchRosterParser {
  static func parse(from data: Data) throws -> [ObjectiveLaunchModelGroup] {
    guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          let rawGroups = root["roster"] as? [[String: Any]] else {
      throw ObjectiveLoadError.invalidResponse
    }
    return rawGroups.compactMap { groupObj in
      guard let groupId = nonEmpty(groupObj["id"]) else { return nil }
      let groupLabel = nonEmpty(groupObj["label"]) ?? groupId
      let rawRows = (groupObj["rows"] as? [[String: Any]]) ?? []
      let rows: [ObjectiveLaunchModelRow] = rawRows.compactMap { rowObj in
        guard let rowId = nonEmpty(rowObj["id"]) else { return nil }
        let rowLabel = nonEmpty(rowObj["label"]) ?? rowId
        let launch = rowObj["launch"] as? [String: Any]
        let modelId = nonEmpty(launch?["model"]) ?? rowId
        let defaultEffort = nonEmpty(launch?["effort"])
        let rawChips = (rowObj["chips"] as? [[String: Any]]) ?? []
        let chips: [ObjectiveLaunchModelChip] = rawChips.compactMap { chipObj in
          guard let chipId = nonEmpty(chipObj["id"]) else { return nil }
          let chipLabel = nonEmpty(chipObj["label"]) ?? chipId
          let chipLaunch = chipObj["launch"] as? [String: Any]
          let effort = nonEmpty(chipLaunch?["effort"]) ?? chipId
          return ObjectiveLaunchModelChip(id: chipId, label: chipLabel, effort: effort)
        }
        return ObjectiveLaunchModelRow(
          id: rowId,
          label: rowLabel,
          modelId: modelId,
          defaultEffort: defaultEffort,
          chips: chips
        )
      }
      guard !rows.isEmpty else { return nil }
      return ObjectiveLaunchModelGroup(id: groupId, label: groupLabel, rows: rows)
    }
  }

  static func displayLabel(
    model: String?,
    effort: String?,
    roster: [ObjectiveLaunchModelGroup],
    defaultModelLabel: String,
    autoEffortLabel: String
  ) -> String {
    let rows = roster.flatMap(\.rows)
    let cleanModel = model?.trimmingCharacters(in: .whitespacesAndNewlines)
    let knownModel = (cleanModel?.isEmpty == false && cleanModel != "default") ? cleanModel : nil
    let matchedRow = knownModel.flatMap { id in
      rows.first { canonicalModelId($0.modelId) == canonicalModelId(id) || canonicalModelId($0.id) == canonicalModelId(id) }
    }
    let modelName: String
    if let matchedRow {
      modelName = matchedRow.label
    } else if let knownModel {
      modelName = prettyModelId(knownModel)
    } else {
      modelName = defaultModelLabel
    }
    let cleanEffort = effort?.trimmingCharacters(in: .whitespacesAndNewlines)
    let effortName: String
    if let cleanEffort, !cleanEffort.isEmpty, cleanEffort.lowercased() != "auto" {
      if let chip = matchedRow?.chips.first(where: { $0.effort.lowercased() == cleanEffort.lowercased() }) {
        effortName = chip.label
      } else {
        effortName = cleanEffort.uppercased()
      }
    } else {
      effortName = autoEffortLabel
    }
    return "\(modelName) · \(effortName)"
  }

  static func canonicalModelId(_ raw: String) -> String {
    var value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if value.hasPrefix("claude-gateway--") {
      value = String(value.dropFirst("claude-gateway--".count))
    }
    if !value.contains("--"), value.contains("/") {
      value = value.replacingOccurrences(of: "/", with: "--")
    }
    return value.lowercased()
  }

  private static func prettyModelId(_ raw: String) -> String {
    var value = raw
    if value.hasPrefix("claude-gateway--") {
      value = String(value.dropFirst("claude-gateway--".count))
    }
    if let idx = value.range(of: "--", options: .backwards) {
      value = String(value[idx.upperBound...])
    } else if let idx = value.lastIndex(of: "/") {
      value = String(value[value.index(after: idx)...])
    }
    value = value.replacingOccurrences(of: "[1m]", with: "", options: .caseInsensitive)
    return value
      .split(whereSeparator: { $0 == "-" || $0 == "_" })
      .map { token -> String in
        let s = String(token)
        let upper = s.uppercased()
        if upper.hasPrefix("GPT") || upper.hasPrefix("GLM") || upper.hasPrefix("QWEN") || (upper.hasPrefix("O") && upper.count == 2 && upper.last?.isNumber == true) {
          return upper
        }
        return s.prefix(1).uppercased() + s.dropFirst()
      }
      .joined(separator: " ")
  }

  private static func nonEmpty(_ value: Any?) -> String? {
    guard let raw = value as? String else { return nil }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : trimmed
  }
}

// MARK: - Applied Retrospective Refs Resolver (B-25, mirrors command-board-retro-refs.tsx)

struct ObjectiveRetroSourceGroup: Equatable, Identifiable, Sendable {
  let sourceObjectiveId: String
  let refs: [ObjectiveRetrospectiveRef]

  var id: String { sourceObjectiveId }
}

enum ObjectiveRetroSourceLoadState: Equatable, Sendable {
  case loading
  case loaded(ObjectiveItem)
  case missing
  case failed(String)
}

enum ObjectiveRetroRefsResolver {
  /// Groups `retrospectiveRefs` by `sourceObjectiveId` in first-appearance order.
  static func groupBySource(_ refs: [ObjectiveRetrospectiveRef]) -> [ObjectiveRetroSourceGroup] {
    var order: [String] = []
    var bySource: [String: [ObjectiveRetrospectiveRef]] = [:]
    for ref in refs {
      if bySource[ref.sourceObjectiveId] == nil {
        order.append(ref.sourceObjectiveId)
        bySource[ref.sourceObjectiveId] = []
      }
      bySource[ref.sourceObjectiveId]?.append(ref)
    }
    return order.compactMap { id in
      guard let grouped = bySource[id] else { return nil }
      return ObjectiveRetroSourceGroup(sourceObjectiveId: id, refs: grouped)
    }
  }

  /// Mirrors `findMatchingRetrospective` in `command-board-retro-refs.tsx`:
  /// checks current `handoff`, `extensions[].previousHandoff`, and `actions[]` (`hand-off`).
  static func findMatchingRetrospective(
    in source: ObjectiveItem,
    handoffAt: Double
  ) -> ObjectiveRetrospective? {
    if let handoff = source.handoff, handoff.at == handoffAt, let retro = handoff.retrospective {
      return retro
    }
    for ext in source.extensions {
      if let prev = ext.previousHandoff, prev.at == handoffAt, let retro = prev.retrospective {
        return retro
      }
    }
    for action in source.actions {
      if action.kind == "hand-off",
         let handoff = action.handoff,
         handoff.at == handoffAt,
         let retro = handoff.retrospective {
        return retro
      }
    }
    return nil
  }

  struct ResolvedPairs: Equatable, Sendable {
    let pairs: [ObjectiveRetrospectivePair]
    let missingCount: Int
  }

  /// Resolves `fellShort` pairs for a source objective, tracking missing indices.
  /// Mirrors `resolveSourcePairs` in `command-board-retro-refs.tsx`.
  static func resolveSourcePairs(
    source: ObjectiveItem,
    refs: [ObjectiveRetrospectiveRef]
  ) -> ResolvedPairs {
    var pairs: [ObjectiveRetrospectivePair] = []
    var missingCount = 0
    for ref in refs {
      guard let retro = findMatchingRetrospective(in: source, handoffAt: ref.handoffAt),
            ref.index >= 0,
            ref.index < retro.fellShort.count else {
        missingCount += 1
        continue
      }
      pairs.append(retro.fellShort[ref.index])
    }
    return ResolvedPairs(pairs: pairs, missingCount: missingCount)
  }

  /// Validates that a fetched source objective belongs to the same commodore, is not self, and is not removed.
  static func isValidSource(_ source: ObjectiveItem, for target: ObjectiveItem) -> Bool {
    source.id != target.id
      && source.commodoreId == target.commodoreId
      && source.removed == nil
  }
}
