import CoreGraphics
import Foundation

// MARK: - Wire Contracts (GET /api/v1/agent/sessions, chat-history, chat WS)

struct CommanderChatAgentSessionsResponse: Decodable, Equatable, Sendable {
  let sessions: [CommanderChatAgentSessionInfo]
}

/// Mirrors `AgentSessionInfo` in `runtime/fleet-core/features/execution/host/agent/types.ts`.
struct CommanderChatAgentSessionInfo: Decodable, Equatable, Sendable, Identifiable {
  let sessionId: String
  let status: String
  let turnState: String
  let modelActivity: String?
  let attentionPending: Bool?
  let backgroundPending: Bool?
  let chatActive: Bool?
  let step: String?
  let stepDetail: String?
  let generation: String?
  let resumeAvailable: Bool
  let theaterId: String
  let createdAt: Double

  var id: String { sessionId }

  private enum CodingKeys: String, CodingKey {
    case sessionId, status, turnState, modelActivity, attentionPending
    case backgroundPending, chatActive, step, stepDetail, generation
    case resumeAvailable, theaterId, createdAt
  }

  init(
    sessionId: String,
    status: String = "registered",
    turnState: String = "ended",
    modelActivity: String? = nil,
    attentionPending: Bool? = nil,
    backgroundPending: Bool? = nil,
    chatActive: Bool? = nil,
    step: String? = nil,
    stepDetail: String? = nil,
    generation: String? = nil,
    resumeAvailable: Bool = false,
    theaterId: String = "",
    createdAt: Double = 0
  ) {
    self.sessionId = sessionId
    self.status = status
    self.turnState = turnState
    self.modelActivity = modelActivity
    self.attentionPending = attentionPending
    self.backgroundPending = backgroundPending
    self.chatActive = chatActive
    self.step = step
    self.stepDetail = stepDetail
    self.generation = generation
    self.resumeAvailable = resumeAvailable
    self.theaterId = theaterId
    self.createdAt = createdAt
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    sessionId = try container.decode(String.self, forKey: .sessionId)
    status = try container.decodeIfPresent(String.self, forKey: .status) ?? "unknown"
    turnState = try container.decodeIfPresent(String.self, forKey: .turnState) ?? "ended"
    modelActivity = try container.decodeIfPresent(String.self, forKey: .modelActivity)
    attentionPending = try container.decodeIfPresent(Bool.self, forKey: .attentionPending)
    backgroundPending = try container.decodeIfPresent(Bool.self, forKey: .backgroundPending)
    chatActive = try container.decodeIfPresent(Bool.self, forKey: .chatActive)
    step = try container.decodeIfPresent(String.self, forKey: .step)
    stepDetail = try container.decodeIfPresent(String.self, forKey: .stepDetail)
    generation = try container.decodeIfPresent(String.self, forKey: .generation)
    resumeAvailable = try container.decodeIfPresent(Bool.self, forKey: .resumeAvailable) ?? false
    theaterId = try container.decodeIfPresent(String.self, forKey: .theaterId) ?? ""
    createdAt = try container.decodeIfPresent(Double.self, forKey: .createdAt) ?? 0
  }

  var isChatActive: Bool { chatActive == true }

  /// Mirrors `sessionRuntime` in `runtime/fleet-protocol/features/objectives/shared/records/activity.ts`.
  var isDormant: Bool { chatActive != true && status == "dormant" }

  /// Mirrors `sessionActivity` + `sessionRuntime` in `activity.ts`.
  var derivedActivity: CommanderChatParticipantActivity {
    if isDormant { return .ended }
    if attentionPending == true { return .awaiting }
    if turnState == "ended" && backgroundPending == true { return .background }
    if modelActivity == "working" { return .running }
    if modelActivity == "not-working" { return backgroundPending == true ? .background : .idle }
    if turnState == "running" { return .running }
    return backgroundPending == true ? .background : .idle
  }
}

/// Mirrors `GET /api/v1/agent/sessions/:id/chat-history` response `{ entries, truncated }`.
struct CommanderChatHistoryResponse: Decodable, Equatable, Sendable {
  let entries: [CommanderChatJournalEnvelope]
  let truncated: Bool

  private enum CodingKeys: String, CodingKey {
    case entries, truncated
  }

  init(entries: [CommanderChatJournalEnvelope], truncated: Bool = false) {
    self.entries = entries
    self.truncated = truncated
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    entries = try container.decodeIfPresent([CommanderChatJournalEnvelope].self, forKey: .entries) ?? []
    truncated = try container.decodeIfPresent(Bool.self, forKey: .truncated) ?? false
  }
}

/// Mirrors `AgentChatJournalEvent` (`{ seq, at?, event }`). `seq` is `Double` because
/// `snapshot-end` is emitted at `this.seq + 0.5`.
struct CommanderChatJournalEnvelope: Decodable, Equatable, Sendable {
  let seq: Double
  let at: Double?
  let event: CommanderChatStreamEvent

  init(seq: Double, at: Double? = nil, event: CommanderChatStreamEvent) {
    self.seq = seq
    self.at = at
    self.event = event
  }
}

enum CommanderChatSocketFrame: Equatable, Sendable {
  case opened
  case event(CommanderChatJournalEnvelope)
  case rawText(Data)
}

// MARK: - Chat Stream Event Vocabulary

struct CommanderChatHumanInput: Decodable, Equatable, Sendable {
  let id: String
  let targetObjectiveId: String?
  let copy: Bool
  let act: String?
  let author: String?

  private enum CodingKeys: String, CodingKey {
    case id, targetObjectiveId, copy, act, author
  }

  init(
    id: String,
    targetObjectiveId: String? = nil,
    copy: Bool = false,
    act: String? = nil,
    author: String? = nil
  ) {
    self.id = id
    self.targetObjectiveId = targetObjectiveId
    self.copy = copy
    self.act = act
    self.author = author
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    targetObjectiveId = try container.decodeIfPresent(String.self, forKey: .targetObjectiveId)
    copy = try container.decodeIfPresent(Bool.self, forKey: .copy) ?? false
    act = try container.decodeIfPresent(String.self, forKey: .act)
    author = try container.decodeIfPresent(String.self, forKey: .author)
  }
}

enum CommanderChatOrigin: Decodable, Equatable, Sendable {
  case objectiveRecord(objectiveId: String, title: String, roster: Bool)
  case plugin(pluginId: String, humanInput: CommanderChatHumanInput?)

  private enum CodingKeys: String, CodingKey {
    case kind, objectiveId, title, roster, pluginId, humanInput
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    let kind = try container.decode(String.self, forKey: .kind)
    switch kind {
    case "objectiveRecord":
      let objectiveId = try container.decode(String.self, forKey: .objectiveId)
      let title = try container.decodeIfPresent(String.self, forKey: .title) ?? objectiveId
      let roster = try container.decodeIfPresent(Bool.self, forKey: .roster) ?? false
      self = .objectiveRecord(objectiveId: objectiveId, title: title, roster: roster)
    case "plugin":
      let pluginId = try container.decode(String.self, forKey: .pluginId)
      let humanInput = try container.decodeIfPresent(CommanderChatHumanInput.self, forKey: .humanInput)
      self = .plugin(pluginId: pluginId, humanInput: humanInput)
    default:
      self = .plugin(pluginId: kind, humanInput: nil)
    }
  }
}

enum CommanderChatAttachment: Decodable, Equatable, Sendable {
  case image(id: String)
  case lapsed
  case quote(text: String, author: String?)

  private enum CodingKeys: String, CodingKey {
    case id, lapsed, quote
  }

  private struct QuotePayload: Decodable {
    let text: String?
    let author: String?
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    if let id = try container.decodeIfPresent(String.self, forKey: .id) {
      self = .image(id: id)
    } else if let quote = try container.decodeIfPresent(QuotePayload.self, forKey: .quote) {
      self = .quote(text: quote.text ?? "", author: quote.author)
    } else {
      self = .lapsed
    }
  }
}

struct CommanderChatToolSection: Decodable, Equatable, Sendable {
  let kind: String
  let text: String
}

struct CommanderChatToolDetail: Decodable, Equatable, Sendable {
  let sections: [CommanderChatToolSection]

  init(sections: [CommanderChatToolSection] = []) {
    self.sections = sections
  }
}

struct CommanderChatQueueEntry: Decodable, Equatable, Sendable, Identifiable {
  let id: String
  let text: String
  let by: CommanderChatOrigin?

  init(id: String, text: String, by: CommanderChatOrigin? = nil) {
    self.id = id
    self.text = text
    self.by = by
  }

  var isPersonEntry: Bool {
    guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
    guard let by else { return true }
    if case let .plugin(_, humanInput) = by, let humanInput {
      return humanInput.author != "commodore"
    }
    return false
  }
}

enum CommanderChatStreamEvent: Decodable, Equatable, Sendable {
  case replayStart
  case replayEnd(turns: Int)
  case snapshotEnd(turns: Int)
  case cleared(at: Double?)
  case dispatch(
    text: String,
    queueId: String?,
    format: String?,
    attachments: [CommanderChatAttachment],
    at: Double?,
    by: CommanderChatOrigin?
  )
  case turnInject(
    text: String,
    queueId: String?,
    format: String?,
    attachments: [CommanderChatAttachment],
    at: Double?,
    by: CommanderChatOrigin?
  )
  case turnStart(at: Double?)
  case textDelta(text: String)
  case text(text: String)
  case tool(id: String?, name: String, detail: String, toolDetail: CommanderChatToolDetail?)
  case toolResult(
    id: String,
    ok: Bool,
    summary: String,
    toolDetail: CommanderChatToolDetail?,
    recipientObjectiveId: String?
  )
  case received(
    id: String,
    from: String,
    senderObjectiveId: String?,
    text: String,
    inTurn: Bool,
    at: Double?
  )
  case turnEnd(
    ok: Bool,
    durationMs: Double?,
    answer: String?,
    stopped: Bool,
    failureCode: String?,
    failureMessage: String?
  )
  case error(code: String)
  case queue(entries: [CommanderChatQueueEntry], receiptClientSendId: String?, receiptEntryId: String?)
  case ask(id: String, form: String)
  case askSettled(id: String, outcome: String)
  case ignored(kind: String)

  private enum CodingKeys: String, CodingKey {
    case kind, turns, at, text, queueId, format, attachments, by
    case id, name, detail, toolDetail, ok, summary, recipientObjectiveId
    case from, senderObjectiveId, inTurn, durationMs, answer, stopped, failure
    case code, entries, receipt, form, outcome
  }

  private struct TurnFailurePayload: Decodable {
    let error: String?
    let apiError: String?
    let errorDetails: String?
    let code: String?
    let message: String?

    private enum CodingKeys: String, CodingKey {
      case error
      case apiError = "api_error"
      case errorDetails = "error_details"
      case code
      case message
    }

    var resolvedCode: String? { apiError ?? error ?? code }
    var resolvedMessage: String? { errorDetails ?? message }
  }

  private struct QueueReceiptPayload: Decodable {
    let clientSendId: String?
    let entryId: String?
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    let kind = try container.decode(String.self, forKey: .kind)
    switch kind {
    case "replay-start":
      self = .replayStart
    case "replay-end":
      self = .replayEnd(turns: try container.decodeIfPresent(Int.self, forKey: .turns) ?? 0)
    case "snapshot-end":
      self = .snapshotEnd(turns: try container.decodeIfPresent(Int.self, forKey: .turns) ?? 0)
    case "cleared":
      self = .cleared(at: try container.decodeIfPresent(Double.self, forKey: .at))
    case "dispatch":
      self = .dispatch(
        text: try container.decodeIfPresent(String.self, forKey: .text) ?? "",
        queueId: try container.decodeIfPresent(String.self, forKey: .queueId),
        format: try container.decodeIfPresent(String.self, forKey: .format),
        attachments: try container.decodeIfPresent([CommanderChatAttachment].self, forKey: .attachments) ?? [],
        at: try container.decodeIfPresent(Double.self, forKey: .at),
        by: try container.decodeIfPresent(CommanderChatOrigin.self, forKey: .by)
      )
    case "turn-inject":
      self = .turnInject(
        text: try container.decodeIfPresent(String.self, forKey: .text) ?? "",
        queueId: try container.decodeIfPresent(String.self, forKey: .queueId),
        format: try container.decodeIfPresent(String.self, forKey: .format),
        attachments: try container.decodeIfPresent([CommanderChatAttachment].self, forKey: .attachments) ?? [],
        at: try container.decodeIfPresent(Double.self, forKey: .at),
        by: try container.decodeIfPresent(CommanderChatOrigin.self, forKey: .by)
      )
    case "turn-start":
      self = .turnStart(at: try container.decodeIfPresent(Double.self, forKey: .at))
    case "text-delta":
      self = .textDelta(text: try container.decodeIfPresent(String.self, forKey: .text) ?? "")
    case "text":
      self = .text(text: try container.decodeIfPresent(String.self, forKey: .text) ?? "")
    case "tool":
      self = .tool(
        id: try container.decodeIfPresent(String.self, forKey: .id),
        name: try container.decodeIfPresent(String.self, forKey: .name) ?? "",
        detail: try container.decodeIfPresent(String.self, forKey: .detail) ?? "",
        toolDetail: try container.decodeIfPresent(CommanderChatToolDetail.self, forKey: .toolDetail)
      )
    case "tool-result":
      self = .toolResult(
        id: try container.decodeIfPresent(String.self, forKey: .id) ?? "",
        ok: try container.decodeIfPresent(Bool.self, forKey: .ok) ?? false,
        summary: try container.decodeIfPresent(String.self, forKey: .summary) ?? "",
        toolDetail: try container.decodeIfPresent(CommanderChatToolDetail.self, forKey: .toolDetail),
        recipientObjectiveId: try container.decodeIfPresent(String.self, forKey: .recipientObjectiveId)
      )
    case "received":
      self = .received(
        id: try container.decodeIfPresent(String.self, forKey: .id) ?? "",
        from: try container.decodeIfPresent(String.self, forKey: .from) ?? "",
        senderObjectiveId: try container.decodeIfPresent(String.self, forKey: .senderObjectiveId),
        text: try container.decodeIfPresent(String.self, forKey: .text) ?? "",
        inTurn: try container.decodeIfPresent(Bool.self, forKey: .inTurn) ?? false,
        at: try container.decodeIfPresent(Double.self, forKey: .at)
      )
    case "turn-end":
      let failure = try container.decodeIfPresent(TurnFailurePayload.self, forKey: .failure)
      self = .turnEnd(
        ok: try container.decodeIfPresent(Bool.self, forKey: .ok) ?? false,
        durationMs: try container.decodeIfPresent(Double.self, forKey: .durationMs),
        answer: try container.decodeIfPresent(String.self, forKey: .answer),
        stopped: try container.decodeIfPresent(Bool.self, forKey: .stopped) ?? false,
        failureCode: failure?.resolvedCode,
        failureMessage: failure?.resolvedMessage
      )
    case "error":
      self = .error(code: try container.decodeIfPresent(String.self, forKey: .code) ?? "unknown")
    case "queue":
      let receipt = try container.decodeIfPresent(QueueReceiptPayload.self, forKey: .receipt)
      self = .queue(
        entries: try container.decodeIfPresent([CommanderChatQueueEntry].self, forKey: .entries) ?? [],
        receiptClientSendId: receipt?.clientSendId,
        receiptEntryId: receipt?.entryId
      )
    case "ask":
      self = .ask(
        id: try container.decodeIfPresent(String.self, forKey: .id) ?? "",
        form: try container.decodeIfPresent(String.self, forKey: .form) ?? "question"
      )
    case "ask-settled":
      self = .askSettled(
        id: try container.decodeIfPresent(String.self, forKey: .id) ?? "",
        outcome: try container.decodeIfPresent(String.self, forKey: .outcome) ?? ""
      )
    default:
      self = .ignored(kind: kind)
    }
  }

  var timestamp: Double? {
    switch self {
    case let .cleared(at),
         let .dispatch(_, _, _, _, at, _),
         let .turnInject(_, _, _, _, at, _),
         let .turnStart(at),
         let .received(_, _, _, _, _, at):
      return at
    default:
      return nil
    }
  }
}

// MARK: - Participants, Speakers & Ledger Scope

enum CommanderChatParticipantActivity: String, Equatable, Sendable {
  case running
  case awaiting
  case background
  case idle
  case ended
  case unknown
}

enum CommanderChatSpeakerKind: String, Equatable, Hashable, Sendable {
  case human
  case commodore
  case commander
  case member
  case objectiveRecord
}

struct CommanderChatSpeaker: Equatable, Hashable, Sendable {
  let kind: CommanderChatSpeakerKind
  let objectiveId: String?
  let name: String
  let markNumber: Int?
  let toneIndex: Int?

  init(
    kind: CommanderChatSpeakerKind,
    objectiveId: String? = nil,
    name: String,
    markNumber: Int? = nil,
    toneIndex: Int? = nil
  ) {
    self.kind = kind
    self.objectiveId = objectiveId
    self.name = name
    self.markNumber = markNumber
    self.toneIndex = toneIndex
  }
}

struct CommanderChatParticipant: Equatable, Identifiable, Sendable {
  let id: String
  let speaker: CommanderChatSpeaker
  let activity: CommanderChatParticipantActivity
  let isDormant: Bool
  let isChatActive: Bool
  let isFailed: Bool
  let isAvailable: Bool
  let isLoading: Bool
  let openTurnId: String?
  let step: String?
  let stepDetail: String?

  var isInactive: Bool { !isChatActive && !isDormant }
}

enum CommanderChatLedgerScope: Equatable, Hashable, Sendable {
  case group
  case participant(objectiveId: String)

  var targetObjectiveId: String? {
    switch self {
    case .group: return nil
    case let .participant(objectiveId): return objectiveId
    }
  }
}

enum CommanderChatCliFailure: String, Equatable, Sendable {
  case missing
  case signedOut
}

// MARK: - Timeline Entries

struct CommanderChatMessageItem: Equatable, Sendable {
  let speaker: CommanderChatSpeaker
  let recipient: CommanderChatSpeaker?
  let text: String
  let isMarkdown: Bool
  let isStreaming: Bool
  let isPending: Bool
  let isCopied: Bool
  let via: String?
  let attachments: [CommanderChatAttachment]
  let turnId: String?
  let sourceObjectiveId: String
  let seq: Double?
}

struct CommanderChatDelegationItem: Equatable, Sendable {
  let sender: CommanderChatSpeaker
  let recipients: [CommanderChatSpeaker]
  let text: String
  let result: String
  let ok: Bool?
  let turnId: String?
  let sourceObjectiveId: String
}

enum CommanderChatPluginNoticeKind: Equatable, Sendable {
  case memberTurnFailed(memberRole: String, consecutiveFailures: Int?)
  case memberTurnUnreported(memberRole: String)
  case freshSession(isCommander: Bool)
  case interruptedMissions
}

struct CommanderChatPluginNoticeItem: Equatable, Sendable {
  let pluginId: String
  let recipient: CommanderChatSpeaker
  let text: String
  let isMarkdown: Bool
  let sourceObjectiveId: String
  let noticeKind: CommanderChatPluginNoticeKind?

  init(
    pluginId: String,
    recipient: CommanderChatSpeaker,
    text: String,
    isMarkdown: Bool,
    sourceObjectiveId: String,
    noticeKind: CommanderChatPluginNoticeKind? = nil
  ) {
    self.pluginId = pluginId
    self.recipient = recipient
    self.text = text
    self.isMarkdown = isMarkdown
    self.sourceObjectiveId = sourceObjectiveId
    self.noticeKind = noticeKind
  }
}

struct CommanderChatBoardActionItem: Equatable, Sendable {
  let speaker: CommanderChatSpeaker
  let actionKind: String
  let count: Int
  let text: String
  let voicedAs: String?
}

struct CommanderChatMembershipItem: Equatable, Sendable {
  let speaker: CommanderChatSpeaker
  let joined: Bool
}

struct CommanderChatDecisionAnswerItem: Equatable, Sendable {
  let speaker: CommanderChatSpeaker
  let questionHeader: String?
  let questionText: String
  let answerText: String
  let declined: Bool
}

struct CommanderChatConsultationItem: Equatable, Sendable {
  let speaker: CommanderChatSpeaker
  let recipient: CommanderChatSpeaker
  let text: String
  let isReply: Bool
  let delivery: String?
}

struct CommanderChatSessionErrorItem: Equatable, Sendable {
  let speaker: CommanderChatSpeaker
  let code: String
  let durationMs: Double?
  let turnId: String?
  let sourceObjectiveId: String
}

enum CommanderChatTimelineEntryKind: Equatable, Sendable {
  case message(CommanderChatMessageItem)
  case delegation(CommanderChatDelegationItem)
  case pluginNotice(CommanderChatPluginNoticeItem)
  case boardAction(CommanderChatBoardActionItem)
  case membership(CommanderChatMembershipItem)
  case decisionAnswer(CommanderChatDecisionAnswerItem)
  case consultation(CommanderChatConsultationItem)
  case sessionError(CommanderChatSessionErrorItem)
}

struct CommanderChatTimelineEntry: Equatable, Identifiable, Sendable {
  let id: String
  let at: Double?
  let sourceObjectiveId: String?
  let kind: CommanderChatTimelineEntryKind

  init(
    id: String,
    at: Double?,
    sourceObjectiveId: String?,
    kind: CommanderChatTimelineEntryKind
  ) {
    self.id = id
    self.at = at
    self.sourceObjectiveId = sourceObjectiveId
    self.kind = kind
  }
}

// MARK: - Board Wire Records (shared with ObjectiveItem)

enum CommanderChatActor: Decodable, Equatable, Sendable {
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
      switch raw {
      case "human": self = .human
      case "commander": self = .commander
      default: self = .human
      }
      return
    }
    let container = try decoder.container(keyedBy: CodingKeys.self)
    let kind = try container.decodeIfPresent(String.self, forKey: .kind)
    switch kind {
    case "commodore":
      self = .commodore(
        commodoreId: try container.decode(String.self, forKey: .commodoreId),
        why: try container.decodeIfPresent(String.self, forKey: .why)
      )
    case "objectiveRecord":
      self = .objectiveRecord(
        objectiveId: try container.decode(String.self, forKey: .objectiveId),
        title: try container.decodeIfPresent(String.self, forKey: .title)
      )
    default:
      // `addedBy` on `/objectives/state` omits `kind` for `{ objectiveId, title }` origin records.
      if let objectiveId = try container.decodeIfPresent(String.self, forKey: .objectiveId) {
        self = .objectiveRecord(
          objectiveId: objectiveId,
          title: try container.decodeIfPresent(String.self, forKey: .title)
        )
      } else {
        self = .human
      }
    }
  }

  var isCommodore: Bool {
    if case .commodore = self { return true }
    return false
  }
}

struct CommanderChatBoardActionRecord: Decodable, Equatable, Sendable, Identifiable {
  let id: String
  let at: Double
  let by: CommanderChatActor
  let kind: String
  let targetId: String?
  let text: String?

  private enum CodingKeys: String, CodingKey {
    case id, at, by, kind, targetId, proposal
  }

  private struct ProposalSummary: Decodable {
    let text: String?
    let reason: String?
  }

  init(
    id: String,
    at: Double,
    by: CommanderChatActor,
    kind: String,
    targetId: String? = nil,
    text: String? = nil
  ) {
    self.id = id
    self.at = at
    self.by = by
    self.kind = kind
    self.targetId = targetId
    self.text = text
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    at = try container.decode(Double.self, forKey: .at)
    by = try container.decode(CommanderChatActor.self, forKey: .by)
    kind = try container.decode(String.self, forKey: .kind)
    targetId = try container.decodeIfPresent(String.self, forKey: .targetId)
    let proposal = try container.decodeIfPresent(ProposalSummary.self, forKey: .proposal)
    if case let .commodore(_, why) = by, let why, !why.isEmpty {
      text = why
    } else {
      text = proposal?.text ?? proposal?.reason
    }
  }
}

struct CommanderChatMemberHistoryRecord: Decodable, Equatable, Sendable, Identifiable {
  let id: String
  let at: Double
  let kind: String
  let memberId: String
  let name: String
  let number: Int

  var isJoined: Bool { kind == "joined" }
}

struct CommanderChatConsultationReply: Decodable, Equatable, Sendable {
  let kind: String
  let text: String?
  let at: Double
  let by: CommanderChatActor
}

struct CommanderChatConsultationRecord: Decodable, Equatable, Sendable, Identifiable {
  let id: String
  let question: String
  let at: Double
  let missionId: String?
  let reply: CommanderChatConsultationReply?
  let delivery: String?

  init(
    id: String,
    question: String,
    at: Double,
    missionId: String? = nil,
    reply: CommanderChatConsultationReply? = nil,
    delivery: String? = nil
  ) {
    self.id = id
    self.question = question
    self.at = at
    self.missionId = missionId
    self.reply = reply
    self.delivery = delivery
  }
}

// MARK: - Mission Graph State

enum CommanderChatMissionNodeState: String, Equatable, Sendable {
  case done
  case unplaced
  case blocked
  case ready
  case running
  case awaiting
  case error
}

struct CommanderChatMissionNode: Equatable, Identifiable, Sendable {
  let id: String
  let number: Int
  let title: String
  let text: String
  let memberId: String?
  let assigneeName: String
  let assigneeMarkNumber: Int?
  let assigneeToneIndex: Int?
  let prerequisites: [String]
  let state: CommanderChatMissionNodeState
  let done: Bool
  let unplaced: Bool
  let unseenRecordCount: Int
}

// MARK: - Recipients, Persistence Scope & Send / Stop Results

enum CommanderChatRecipient: Equatable, Hashable, Sendable {
  case commander
  case member(id: String, role: String)
  case all
  case commodore(id: String, name: String)
}

struct CommanderChatPersistenceScope: Hashable, Sendable {
  enum ScreenKind: String, Hashable, Sendable {
    case group
    case ledger
  }

  let consoleKey: String
  let accountKey: String
  let sessionKey: String
  let screenKind: ScreenKind
  let rootObjectiveId: String
  let targetId: String?

  init(
    consoleKey: String,
    accountKey: String,
    sessionKey: String,
    screenKind: ScreenKind,
    rootObjectiveId: String,
    targetId: String? = nil
  ) {
    self.consoleKey = consoleKey
    self.accountKey = accountKey
    self.sessionKey = sessionKey
    self.screenKind = screenKind
    self.rootObjectiveId = rootObjectiveId
    self.targetId = screenKind == .ledger ? targetId : nil
  }
}

struct CommanderChatReadingAnchor: Equatable, Sendable {
  let anchorItemId: String?
  let offsetPt: CGFloat
  let isAtBottom: Bool

  static let bottom = CommanderChatReadingAnchor(
    anchorItemId: nil,
    offsetPt: 0,
    isAtBottom: true
  )
}

enum CommanderChatTargetOutcome: String, Decodable, Equatable, Sendable {
  case sent
  case stopped
  case skipped
  case failed
}

struct CommanderChatTargetResult: Decodable, Equatable, Identifiable, Sendable {
  let targetId: String
  let outcome: CommanderChatTargetOutcome
  let reason: String?

  var id: String { targetId }

  init(targetId: String, outcome: CommanderChatTargetOutcome, reason: String? = nil) {
    self.targetId = targetId
    self.outcome = outcome
    self.reason = reason
  }
}

enum CommanderChatSendBlockReason: String, Equatable, Sendable {
  case sending
  case stopping
  case background
  case sessionInvalid
  case readOnly
  case objectiveInactive
  case objectiveDone
  case objectiveStopped
  case awaitingApproval
  case preSession
  case sessionsNotLoaded
  case broadcastAttachmentsNotAllowed
  case targetRemoved
  case targetDormant
  case targetInactive
  case noActiveBroadcastTargets
  case wrongCommodoreOwner
}

enum CommanderChatSendAvailability: Equatable, Sendable {
  case available
  case unavailable(CommanderChatSendBlockReason)

  var isAvailable: Bool {
    if case .available = self { return true }
    return false
  }

  var blockReason: CommanderChatSendBlockReason? {
    if case let .unavailable(reason) = self { return reason }
    return nil
  }
}

struct CommanderChatSendResult: Equatable, Sendable {
  let clientSendId: UUID
  let recipient: CommanderChatRecipient
  let targets: [CommanderChatTargetResult]
  let humanId: String?
  let commanderNotified: Bool?
  let errorMessage: String?
  let blockReason: CommanderChatSendBlockReason?

  init(
    clientSendId: UUID,
    recipient: CommanderChatRecipient,
    targets: [CommanderChatTargetResult],
    humanId: String?,
    commanderNotified: Bool?,
    errorMessage: String?,
    blockReason: CommanderChatSendBlockReason? = nil
  ) {
    self.clientSendId = clientSendId
    self.recipient = recipient
    self.targets = targets
    self.humanId = humanId
    self.commanderNotified = commanderNotified
    self.errorMessage = errorMessage
    self.blockReason = blockReason
  }

  var hasAnySuccess: Bool {
    targets.contains { $0.outcome == .sent }
  }

  var allFailed: Bool {
    !hasAnySuccess && (errorMessage != nil || targets.contains { $0.outcome == .failed })
  }
}

struct CommanderChatStopResult: Equatable, Sendable {
  let targets: [CommanderChatTargetResult]
  let errorMessage: String?
}
