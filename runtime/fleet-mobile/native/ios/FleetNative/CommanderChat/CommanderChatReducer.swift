import Foundation

/// Per-participant journal reduced from live chat WebSocket events or dormant `chat-history`.
struct CommanderChatParticipantJournal: Equatable, Sendable {
  var entries: [CommanderChatTimelineEntry]
  var draftId: String?
  var truncated: Bool
  var openTurnId: String?
  var lastClosedTurnId: String?
  var queue: [CommanderChatQueueEntry]
  var queueSeen: [String: Double]
  var cliFailure: CommanderChatCliFailure?
  var lastHumanPrompt: String?

  static let empty = CommanderChatParticipantJournal(
    entries: [],
    draftId: nil,
    truncated: false,
    openTurnId: nil,
    lastClosedTurnId: nil,
    queue: [],
    queueSeen: [:],
    cliFailure: nil,
    lastHumanPrompt: nil
  )
}

struct CommanderChatComposedTimeline: Equatable, Sendable {
  let entries: [CommanderChatTimelineEntry]
  let truncated: Bool
  let cliFailure: CommanderChatCliFailure?
  let cliFailurePrompt: String?
}

enum CommanderChatReducer {
  static let entryCap = 600
  static let textCap = 60_000
  static let voicedActWindowMs: Double = 60_000
  static let verdictRunWindowMs: Double = 60_000
  static let maxBoardActions = 200

  static let objectiveMessageTools: Set<String> = [
    "mcp__fleet-objectives__message",
    "mcp__fleet-commander__member_message",
    "mcp__fleet-member__message_commander",
  ]

  private static let voicedActs: [String: String] = [
    "plan": "plan",
    "commence": "start",
    "steer": "steer",
  ]

  private static let criteriaVerdicts: Set<String> = [
    "criteria-approved",
    "criteria-rejected",
  ]

  // MARK: - Participant Journal Reduction

  static func reduce(
    journal state: CommanderChatParticipantJournal,
    row: CommanderChatJournalEnvelope,
    objectiveId: String
  ) -> CommanderChatParticipantJournal {
    let event = row.event
    switch event {
    case .cleared:
      return .empty
    case .replayStart:
      if row.seq > 1 {
        var next = state
        next.truncated = true
        return next
      }
      return state
    case .replayEnd, .snapshotEnd, .ask, .askSettled, .received, .ignored:
      return state
    case let .queue(entries, _, _):
      var next = state
      let at = row.at
      var seen: [String: Double] = [:]
      for (index, item) in entries.enumerated() {
        if let first = state.queueSeen[item.id] {
          seen[item.id] = first
        } else if let at {
          seen[item.id] = at + Double(index)
        }
      }
      next.queue = entries
      next.queueSeen = seen
      return next
    default:
      break
    }

    var entries = state.entries
    var draftId = state.draftId
    var turn = state.openTurnId
    var lastClosedTurn = state.lastClosedTurnId
    var cliFailure = state.cliFailure
    var lastHumanPrompt = state.lastHumanPrompt

    let seqKey = formatSeq(row.seq)
    let rowId = "message:\(objectiveId):\(seqKey)"
    let at = row.at ?? event.timestamp
    let selfSpeaker = CommanderChatSpeaker(kind: .objectiveRecord, objectiveId: objectiveId, name: objectiveId)

    func currentTurn() -> String {
      if let turn { return turn }
      let opened = "turn:\(objectiveId):\(seqKey)"
      turn = opened
      return opened
    }

    switch event {
    case let .dispatch(text, _, format, attachments, _, by):
      turn = "turn:\(objectiveId):\(seqKey)"
      lastClosedTurn = nil
      cliFailure = nil
      lastHumanPrompt = nil
      appendDispatchOrInject(
        isDispatch: true,
        text: text,
        format: format,
        attachments: attachments,
        by: by,
        rowId: rowId,
        seqKey: seqKey,
        seq: row.seq,
        at: at,
        objectiveId: objectiveId,
        selfSpeaker: selfSpeaker,
        entries: &entries,
        lastHumanPrompt: &lastHumanPrompt
      )

    case let .turnInject(text, _, format, attachments, _, by):
      appendDispatchOrInject(
        isDispatch: false,
        text: text,
        format: format,
        attachments: attachments,
        by: by,
        rowId: rowId,
        seqKey: seqKey,
        seq: row.seq,
        at: at,
        objectiveId: objectiveId,
        selfSpeaker: selfSpeaker,
        entries: &entries,
        lastHumanPrompt: &lastHumanPrompt
      )

    case let .textDelta(delta):
      if let activeDraftId = draftId,
         let index = entries.firstIndex(where: { $0.id == activeDraftId }),
         case let .message(existing) = entries[index].kind {
        let combined = String((existing.text + delta).prefix(textCap))
        let updated = CommanderChatMessageItem(
          speaker: existing.speaker,
          recipient: existing.recipient,
          text: combined,
          isMarkdown: existing.isMarkdown,
          isStreaming: true,
          isPending: false,
          isCopied: existing.isCopied,
          via: existing.via,
          attachments: existing.attachments,
          turnId: existing.turnId,
          sourceObjectiveId: existing.sourceObjectiveId,
          seq: existing.seq
        )
        entries[index] = CommanderChatTimelineEntry(
          id: entries[index].id,
          at: entries[index].at,
          sourceObjectiveId: objectiveId,
          kind: .message(updated)
        )
      } else {
        draftId = rowId
        let item = CommanderChatMessageItem(
          speaker: selfSpeaker,
          recipient: nil,
          text: String(delta.prefix(textCap)),
          isMarkdown: true,
          isStreaming: true,
          isPending: false,
          isCopied: false,
          via: nil,
          attachments: [],
          turnId: currentTurn(),
          sourceObjectiveId: objectiveId,
          seq: row.seq
        )
        entries.append(CommanderChatTimelineEntry(
          id: rowId,
          at: at,
          sourceObjectiveId: objectiveId,
          kind: .message(item)
        ))
      }

    case let .text(finalText):
      if let activeDraftId = draftId,
         let index = entries.firstIndex(where: { $0.id == activeDraftId }),
         case let .message(existing) = entries[index].kind {
        let updated = CommanderChatMessageItem(
          speaker: existing.speaker,
          recipient: existing.recipient,
          text: finalText,
          isMarkdown: existing.isMarkdown,
          isStreaming: false,
          isPending: false,
          isCopied: existing.isCopied,
          via: existing.via,
          attachments: existing.attachments,
          turnId: existing.turnId,
          sourceObjectiveId: existing.sourceObjectiveId,
          seq: existing.seq
        )
        entries[index] = CommanderChatTimelineEntry(
          id: entries[index].id,
          at: entries[index].at,
          sourceObjectiveId: objectiveId,
          kind: .message(updated)
        )
      } else if !finalText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        let item = CommanderChatMessageItem(
          speaker: selfSpeaker,
          recipient: nil,
          text: finalText,
          isMarkdown: true,
          isStreaming: false,
          isPending: false,
          isCopied: false,
          via: nil,
          attachments: [],
          turnId: currentTurn(),
          sourceObjectiveId: objectiveId,
          seq: row.seq
        )
        entries.append(CommanderChatTimelineEntry(
          id: rowId,
          at: at,
          sourceObjectiveId: objectiveId,
          kind: .message(item)
        ))
      }
      draftId = nil

    case let .tool(toolId, name, _, toolDetail):
      guard objectiveMessageTools.contains(name), let toolId, !toolId.isEmpty else {
        return state
      }
      let message = toolDetail?.sections.first(where: { $0.kind == "message" })?.text ?? ""
      let hasRecipient = message.hasPrefix("→ ")
      let body: String
      let recipients: [CommanderChatSpeaker]
      if hasRecipient {
        let afterArrow = message.dropFirst(2)
        if let newline = afterArrow.firstIndex(of: "\n") {
          let token = String(afterArrow[..<newline]).trimmingCharacters(in: .whitespacesAndNewlines)
          body = String(afterArrow[afterArrow.index(after: newline)...])
          recipients = parseDelegationRecipients(token: token)
        } else {
          let token = String(afterArrow).trimmingCharacters(in: .whitespacesAndNewlines)
          body = ""
          recipients = parseDelegationRecipients(token: token)
        }
      } else {
        body = message
        recipients = []
      }
      let delegationId = "delegation:\(objectiveId):\(toolId)"
      let item = CommanderChatDelegationItem(
        sender: selfSpeaker,
        recipients: recipients,
        text: body,
        result: "",
        ok: nil,
        turnId: currentTurn(),
        sourceObjectiveId: objectiveId
      )
      entries.append(CommanderChatTimelineEntry(
        id: delegationId,
        at: at,
        sourceObjectiveId: objectiveId,
        kind: .delegation(item)
      ))

    case let .toolResult(toolId, ok, summary, toolDetail, _):
      let delegationId = "delegation:\(objectiveId):\(toolId)"
      guard let index = entries.firstIndex(where: { $0.id == delegationId }),
            case let .delegation(existing) = entries[index].kind else {
        return state
      }
      let detailResult = toolDetail?.sections
        .filter { $0.kind == "result" }
        .map(\.text)
        .joined(separator: "\n")
      let resultText = (detailResult?.isEmpty == false) ? detailResult! : summary
      let updated = CommanderChatDelegationItem(
        sender: existing.sender,
        recipients: existing.recipients,
        text: existing.text,
        result: resultText,
        ok: ok,
        turnId: existing.turnId,
        sourceObjectiveId: existing.sourceObjectiveId
      )
      entries[index] = CommanderChatTimelineEntry(
        id: delegationId,
        at: entries[index].at,
        sourceObjectiveId: objectiveId,
        kind: .delegation(updated)
      )

    case .turnStart:
      guard turn == nil else { return state }
      turn = "turn:\(objectiveId):\(seqKey)"
      lastClosedTurn = nil

    case let .turnEnd(ok, durationMs, _, stopped, _, _):
      let closedTurn = turn
      for index in entries.indices {
        if case let .message(existing) = entries[index].kind, existing.isStreaming {
          let finalized = CommanderChatMessageItem(
            speaker: existing.speaker,
            recipient: existing.recipient,
            text: existing.text,
            isMarkdown: existing.isMarkdown,
            isStreaming: false,
            isPending: existing.isPending,
            isCopied: existing.isCopied,
            via: existing.via,
            attachments: existing.attachments,
            turnId: existing.turnId,
            sourceObjectiveId: existing.sourceObjectiveId,
            seq: existing.seq
          )
          entries[index] = CommanderChatTimelineEntry(
            id: entries[index].id,
            at: entries[index].at,
            sourceObjectiveId: entries[index].sourceObjectiveId,
            kind: .message(finalized)
          )
        }
      }
      draftId = nil
      turn = nil
      lastClosedTurn = closedTurn
      if ok {
        cliFailure = nil
      } else if !stopped && cliFailure == nil {
        let hasTurnError = closedTurn != nil && entries.contains { entry in
          if case let .sessionError(err) = entry.kind {
            return err.turnId == closedTurn
          }
          return false
        }
        if !hasTurnError {
          let errId = "session-error:\(objectiveId):\(closedTurn ?? seqKey)"
          let item = CommanderChatSessionErrorItem(
            speaker: selfSpeaker,
            code: "turn_failed",
            durationMs: durationMs,
            turnId: closedTurn,
            sourceObjectiveId: objectiveId
          )
          entries.append(CommanderChatTimelineEntry(
            id: errId,
            at: at,
            sourceObjectiveId: objectiveId,
            kind: .sessionError(item)
          ))
        }
      }

    case let .error(code):
      let targetTurn = turn ?? lastClosedTurn
      if code == "chat_cli_unavailable" || code == "chat_cli_signed_out" {
        let filtered = targetTurn == nil ? entries : entries.filter { entry in
          if case let .sessionError(err) = entry.kind {
            return !(err.turnId == targetTurn && err.code == "turn_failed")
          }
          return true
        }
        var next = state
        next.entries = filtered
        next.cliFailure = code == "chat_cli_unavailable" ? .missing : .signedOut
        return next
      }
      if let targetTurn,
         let existingIndex = entries.firstIndex(where: { entry in
           if case let .sessionError(err) = entry.kind {
             return err.turnId == targetTurn && err.code == "turn_failed"
           }
           return false
         }),
         case let .sessionError(existing) = entries[existingIndex].kind {
        let updated = CommanderChatSessionErrorItem(
          speaker: existing.speaker,
          code: code,
          durationMs: existing.durationMs,
          turnId: existing.turnId,
          sourceObjectiveId: existing.sourceObjectiveId
        )
        entries[existingIndex] = CommanderChatTimelineEntry(
          id: entries[existingIndex].id,
          at: entries[existingIndex].at ?? at,
          sourceObjectiveId: objectiveId,
          kind: .sessionError(updated)
        )
      } else {
        let errId = "session-error:\(objectiveId):\(targetTurn ?? seqKey):\(code)"
        let item = CommanderChatSessionErrorItem(
          speaker: selfSpeaker,
          code: code,
          durationMs: nil,
          turnId: targetTurn,
          sourceObjectiveId: objectiveId
        )
        entries.append(CommanderChatTimelineEntry(
          id: errId,
          at: at,
          sourceObjectiveId: objectiveId,
          kind: .sessionError(item)
        ))
      }

    case .cleared, .replayStart, .replayEnd, .snapshotEnd, .queue, .ask, .askSettled, .received, .ignored:
      break
    }

    // Deduplicate by stable entry ID, preserving latest value in insertion order.
    var order: [String] = []
    var byId: [String: CommanderChatTimelineEntry] = [:]
    for entry in entries {
      if byId[entry.id] == nil {
        order.append(entry.id)
      }
      byId[entry.id] = entry
    }
    let unique = order.compactMap { byId[$0] }
    let capped = unique.count > entryCap ? Array(unique.suffix(entryCap)) : unique
    return CommanderChatParticipantJournal(
      entries: capped,
      draftId: draftId,
      truncated: state.truncated || unique.count > entryCap,
      openTurnId: turn,
      lastClosedTurnId: lastClosedTurn,
      queue: state.queue,
      queueSeen: state.queueSeen,
      cliFailure: cliFailure,
      lastHumanPrompt: lastHumanPrompt
    )
  }

  private static func appendDispatchOrInject(
    isDispatch: Bool,
    text: String,
    format: String?,
    attachments: [CommanderChatAttachment],
    by: CommanderChatOrigin?,
    rowId: String,
    seqKey: String,
    seq: Double,
    at: Double?,
    objectiveId: String,
    selfSpeaker: CommanderChatSpeaker,
    entries: inout [CommanderChatTimelineEntry],
    lastHumanPrompt: inout String?
  ) {
    if case let .plugin(pluginId, humanInput) = by, humanInput == nil {
      guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
      let noticeKind = pluginId == "objectives" ? classifyObjectivesNotice(text) : nil
      let notice = CommanderChatPluginNoticeItem(
        pluginId: pluginId,
        recipient: selfSpeaker,
        text: text,
        isMarkdown: format == "markdown",
        sourceObjectiveId: objectiveId,
        noticeKind: noticeKind
      )
      entries.append(CommanderChatTimelineEntry(
        id: "plugin-notice:\(objectiveId):\(seqKey)",
        at: at,
        sourceObjectiveId: objectiveId,
        kind: .pluginNotice(notice)
      ))
      return
    }

    if case let .objectiveRecord(originId, _, roster) = by, roster, originId != objectiveId {
      return
    }

    let humanInput: CommanderChatHumanInput?
    if case let .plugin(_, input) = by {
      humanInput = input
    } else {
      humanInput = nil
    }

    let speaker: CommanderChatSpeaker
    if humanInput?.author == "commodore" {
      speaker = CommanderChatSpeaker(kind: .commodore, name: "Commodore")
    } else if case let .objectiveRecord(originId, title, _) = by {
      speaker = CommanderChatSpeaker(kind: .objectiveRecord, objectiveId: originId, name: title)
    } else {
      speaker = CommanderChatSpeaker(kind: .human, name: "Human")
    }

    let via = humanInput?.act
    let displayText = via != nil ? unquote(text) : text
    if displayText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && attachments.isEmpty {
      return
    }
    if isDispatch && speaker.kind == .human && !displayText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      lastHumanPrompt = displayText
    }

    let recipient: CommanderChatSpeaker?
    if let targetId = humanInput?.targetObjectiveId {
      recipient = CommanderChatSpeaker(kind: .objectiveRecord, objectiveId: targetId, name: targetId)
    } else if via != nil {
      recipient = selfSpeaker
    } else {
      recipient = nil
    }

    let entryId = humanInput.map { "human:\($0.id)" } ?? rowId
    let isMarkdown = ((format == "markdown" || speaker.kind != .human) && via == nil)
    let item = CommanderChatMessageItem(
      speaker: speaker,
      recipient: recipient,
      text: displayText,
      isMarkdown: isMarkdown,
      isStreaming: false,
      isPending: false,
      isCopied: humanInput?.copy == true,
      via: via,
      attachments: attachments,
      turnId: nil,
      sourceObjectiveId: objectiveId,
      seq: seq
    )
    entries.append(CommanderChatTimelineEntry(
      id: entryId,
      at: at,
      sourceObjectiveId: objectiveId,
      kind: .message(item)
    ))
  }

  // MARK: - Group & Participant Timeline Composition

  static func composeGroupTimeline(
    objective: ObjectiveItem,
    participants: [CommanderChatParticipant],
    journals: [String: CommanderChatParticipantJournal],
    commodoreLabel: String
  ) -> CommanderChatComposedTimeline {
    composeTimeline(
      objective: objective,
      participants: participants,
      journals: journals,
      commodoreLabel: commodoreLabel,
      includeBoard: true
    )
  }

  static func composeParticipantLedger(
    objective: ObjectiveItem,
    participants: [CommanderChatParticipant],
    journals: [String: CommanderChatParticipantJournal],
    targetObjectiveId: String,
    commodoreLabel: String
  ) -> CommanderChatComposedTimeline {
    let scoped: [String: CommanderChatParticipantJournal] = journals[targetObjectiveId].map { [targetObjectiveId: $0] } ?? [:]
    return composeTimeline(
      objective: objective,
      participants: participants,
      journals: scoped,
      commodoreLabel: commodoreLabel,
      includeBoard: false
    )
  }

  private static func composeTimeline(
    objective: ObjectiveItem,
    participants: [CommanderChatParticipant],
    journals: [String: CommanderChatParticipantJournal],
    commodoreLabel: String,
    includeBoard: Bool
  ) -> CommanderChatComposedTimeline {
    var speakersById: [String: CommanderChatSpeaker] = [:]
    for participant in participants {
      if let objectiveId = participant.speaker.objectiveId {
        speakersById[objectiveId] = participant.speaker
      }
    }
    for history in objective.memberHistory where !history.isJoined {
      if speakersById[history.memberId] == nil {
        speakersById[history.memberId] = CommanderChatSpeaker(
          kind: .member,
          objectiveId: history.memberId,
          name: history.name,
          markNumber: history.number,
          toneIndex: max(0, history.number - 1) % ConsoleMonogram.paletteCount
        )
      }
    }

    func resolveSpeaker(_ speaker: CommanderChatSpeaker) -> CommanderChatSpeaker {
      if speaker.kind == .commodore {
        return CommanderChatSpeaker(kind: .commodore, name: commodoreLabel)
      }
      guard speaker.kind != .human, let id = speaker.objectiveId else { return speaker }
      return speakersById[id] ?? speaker
    }

    var merged: [String: CommanderChatTimelineEntry] = [:]
    var waiting: [CommanderChatTimelineEntry] = []
    var truncated = includeBoard
      && objective.actionCounts.values.reduce(0, +) > objective.actions.count
      && objective.actions.count >= maxBoardActions

    for (participantId, journal) in journals {
      guard speakersById[participantId] != nil else { continue }
      truncated = truncated || journal.truncated
      waiting.append(contentsOf: pendingQueueEntries(objectiveId: participantId, journal: journal))
      for item in journal.entries {
        switch item.kind {
        case let .message(msg):
          if let previous = merged[item.id], case let .message(prevMsg) = previous.kind {
            if !prevMsg.isCopied && msg.isCopied { continue }
          }
          let resolved = CommanderChatMessageItem(
            speaker: resolveSpeaker(msg.speaker),
            recipient: msg.recipient.map(resolveSpeaker),
            text: msg.text,
            isMarkdown: msg.isMarkdown,
            isStreaming: msg.isStreaming,
            isPending: msg.isPending,
            isCopied: msg.isCopied,
            via: msg.via,
            attachments: msg.attachments,
            turnId: msg.turnId,
            sourceObjectiveId: msg.sourceObjectiveId,
            seq: msg.seq
          )
          merged[item.id] = CommanderChatTimelineEntry(
            id: item.id,
            at: item.at,
            sourceObjectiveId: item.sourceObjectiveId,
            kind: .message(resolved)
          )

        case let .pluginNotice(notice):
          let resolved = CommanderChatPluginNoticeItem(
            pluginId: notice.pluginId,
            recipient: resolveSpeaker(notice.recipient),
            text: notice.text,
            isMarkdown: notice.isMarkdown,
            sourceObjectiveId: notice.sourceObjectiveId,
            noticeKind: notice.noticeKind
          )
          merged[item.id] = CommanderChatTimelineEntry(
            id: item.id,
            at: item.at,
            sourceObjectiveId: item.sourceObjectiveId,
            kind: .pluginNotice(resolved)
          )

        case let .sessionError(err):
          let resolved = CommanderChatSessionErrorItem(
            speaker: resolveSpeaker(err.speaker),
            code: err.code,
            durationMs: err.durationMs,
            turnId: err.turnId,
            sourceObjectiveId: err.sourceObjectiveId
          )
          merged[item.id] = CommanderChatTimelineEntry(
            id: item.id,
            at: item.at,
            sourceObjectiveId: item.sourceObjectiveId,
            kind: .sessionError(resolved)
          )

        case let .delegation(del):
          let sender = speakersById[del.sourceObjectiveId] ?? resolveSpeaker(del.sender)
          let resolvedRecipients = del.recipients.compactMap { hint in
            resolveRosterRecipient(hint: hint, speakersById: speakersById, participants: participants)
          }
          let finalRecipients: [CommanderChatSpeaker]
          if !resolvedRecipients.isEmpty {
            finalRecipients = resolvedRecipients
          } else if del.ok == false {
            finalRecipients = del.recipients.filter { !$0.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
          } else {
            finalRecipients = []
          }
          let resolved = CommanderChatDelegationItem(
            sender: sender,
            recipients: finalRecipients,
            text: del.text,
            result: del.result,
            ok: del.ok,
            turnId: del.turnId,
            sourceObjectiveId: del.sourceObjectiveId
          )
          merged[item.id] = CommanderChatTimelineEntry(
            id: item.id,
            at: item.at,
            sourceObjectiveId: item.sourceObjectiveId,
            kind: .delegation(resolved)
          )

        default:
          merged[item.id] = item
        }
      }
    }

    for item in waiting {
      guard case let .message(msg) = item.kind else { continue }
      if let previous = merged[item.id], case let .message(prevMsg) = previous.kind {
        if !prevMsg.isPending { continue }
        if !prevMsg.isCopied && msg.isCopied { continue }
      }
      let resolved = CommanderChatMessageItem(
        speaker: resolveSpeaker(msg.speaker),
        recipient: msg.recipient.map(resolveSpeaker),
        text: msg.text,
        isMarkdown: msg.isMarkdown,
        isStreaming: false,
        isPending: true,
        isCopied: msg.isCopied,
        via: msg.via,
        attachments: msg.attachments,
        turnId: nil,
        sourceObjectiveId: msg.sourceObjectiveId,
        seq: nil
      )
      merged[item.id] = CommanderChatTimelineEntry(
        id: item.id,
        at: item.at,
        sourceObjectiveId: item.sourceObjectiveId,
        kind: .message(resolved)
      )
    }

    if includeBoard {
      let voiced: [(via: String, kind: CommanderChatSpeakerKind, at: Double)] = merged.values.compactMap { entry in
        guard case let .message(msg) = entry.kind, let via = msg.via, let at = entry.at else { return nil }
        return (via, msg.speaker.kind, at)
      }

      let boardEvents = buildBoardEvents(
        objective: objective,
        commanderSpeaker: speakersById[objective.id] ?? CommanderChatSpeaker(kind: .commander, objectiveId: objective.id, name: "Commander"),
        commodoreSpeaker: CommanderChatSpeaker(kind: .commodore, name: commodoreLabel)
      )
      for event in boardEvents {
        if case let .boardAction(action) = event.kind,
           let voicedAs = action.voicedAs,
           let at = event.at,
           voiced.contains(where: { $0.via == voicedAs && $0.kind == action.speaker.kind && abs($0.at - at) <= voicedActWindowMs }) {
          continue
        }
        merged[event.id] = event
      }
    }

    let ordered = merged.values.sorted { lhs, rhs in
      let lKey = orderKey(lhs)
      let rKey = orderKey(rhs)
      if lKey != rKey { return lKey < rKey }
      return lhs.id < rhs.id
    }

    let rootJournal = journals[objective.id]
    let cliFailure = rootJournal?.cliFailure
    let cliFailurePrompt = cliFailure != nil ? rootJournal?.lastHumanPrompt : nil
    return CommanderChatComposedTimeline(
      entries: ordered,
      truncated: truncated,
      cliFailure: cliFailure,
      cliFailurePrompt: cliFailurePrompt
    )
  }

  /// Classifies known `objectives` host system notices (`prompts.ts:105-170`) into
  /// structured kinds without exposing raw objective/member IDs, internal reason codes, or XML tags.
  static func classifyObjectivesNotice(_ raw: String) -> CommanderChatPluginNoticeKind? {
    // Only the host-generated first line is an envelope. Quoted response data is not one.
    let text = String(raw.prefix(while: { !$0.isNewline })).trimmingCharacters(in: .whitespaces)
    guard !text.isEmpty else { return nil }

    if let role = firstCapture(in: text, pattern: #"구성원 「([^」]+)」\([^)]+\)의 직전 턴은 실패로 끝났습니다"#)
      ?? firstCapture(in: text, pattern: #"The last turn of member "([^"]+)" \([^)]+\) in objective \S+ ended in failure"#) {
      let countStr = firstCapture(in: text, pattern: #"연속 실패 (\d+)회"#)
        ?? firstCapture(in: text, pattern: #"Consecutive failures:\s*(\d+)"#)
      return .memberTurnFailed(memberRole: role, consecutiveFailures: countStr.flatMap(Int.init))
    }

    if let role = firstCapture(in: text, pattern: #"구성원 「([^」]+)」\([^)]+\)의 직전 턴은 실패 없이 닫혔지만"#)
      ?? firstCapture(in: text, pattern: #"The last turn of member "([^"]+)" \([^)]+\) in objective \S+ closed without failure"#) {
      return .memberTurnUnreported(memberRole: role)
    }

    if text.hasPrefix("[목표 ") && text.contains("지휘관 새 세션]")
      || text.hasPrefix("[Objective ") && text.contains("commander fresh session]") {
      return .freshSession(isCommander: true)
    }

    if text.hasPrefix("[목표 ") && text.contains("구성원 새 세션]")
      || text.hasPrefix("[Objective ") && text.contains("member fresh session]") {
      return .freshSession(isCommander: false)
    }

    if text.hasPrefix("이 미션들은 끝나지 않았고 그 구성원 세션은 이전 지시를 모릅니다")
      || text.hasPrefix("These missions are not completed, and their member sessions do not know the previous instructions") {
      return .interruptedMissions
    }

    return nil
  }

  private static func firstCapture(in text: String, pattern: String) -> String? {
    guard let regex = try? NSRegularExpression(pattern: pattern),
          let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
          match.numberOfRanges > 1,
          let range = Range(match.range(at: 1), in: text) else {
      return nil
    }
    return String(text[range])
  }

  // MARK: - Mission Graph State (Derived Directly from ObjectiveItem + Live Activity)

  /// Mirrors `6272638ac:runtime/fleet-screen/features/objectives/client/mission-states.ts`.
  /// Never infers mission states from chat rows.
  static func computeMissionNodes(
    objective: ObjectiveItem,
    participants: [CommanderChatParticipant],
    commanderLabel: String
  ) -> [CommanderChatMissionNode] {
    let missionsById = Dictionary(uniqueKeysWithValues: objective.missions.map { ($0.id, $0) })
    let membersById = Dictionary(uniqueKeysWithValues: objective.members.map { ($0.id, $0) })
    let participantsById = Dictionary(uniqueKeysWithValues: participants.map { ($0.id, $0) })

    var claimedOwners = Set<String>()
    var nodes: [CommanderChatMissionNode] = []
    nodes.reserveCapacity(objective.missions.count)

    for (index, mission) in objective.missions.enumerated() {
      let ownerParticipantId = mission.member ?? objective.id
      let participant = participantsById[ownerParticipantId]
      let assigneeName: String
      let assigneeMarkNumber: Int?
      let assigneeToneIndex: Int?
      if let memberId = mission.member, let member = membersById[memberId] {
        assigneeName = member.role
        assigneeMarkNumber = participant?.speaker.markNumber
        assigneeToneIndex = participant?.speaker.toneIndex
      } else {
        assigneeName = commanderLabel
        assigneeMarkNumber = nil
        assigneeToneIndex = nil
      }

      let state: CommanderChatMissionNodeState
      if mission.done {
        state = .done
      } else if mission.unplaced == true {
        state = .unplaced
      } else {
        let allPrereqsDone = mission.prerequisites.allSatisfy { prereqId in
          missionsById[prereqId]?.done ?? true
        }
        if !allPrereqsDone {
          state = .blocked
        } else {
          let ownerFailed = mission.member != nil
            ? (membersById[mission.member!]?.outcome == "failed")
            : (objective.commander.outcome == "failed")
          let ownerKey = mission.member ?? "__commander__"
          if !claimedOwners.contains(ownerKey) {
            claimedOwners.insert(ownerKey)
            if participant?.activity == .running {
              state = .running
            } else if participant?.activity == .awaiting {
              state = .awaiting
            } else if ownerFailed {
              state = .error
            } else {
              state = .ready
            }
          } else {
            state = ownerFailed ? .error : .ready
          }
        }
      }

      nodes.append(CommanderChatMissionNode(
        id: mission.id,
        number: index + 1,
        title: mission.displayTitle,
        text: mission.text,
        memberId: mission.member,
        assigneeName: assigneeName,
        assigneeMarkNumber: assigneeMarkNumber,
        assigneeToneIndex: assigneeToneIndex,
        prerequisites: mission.prerequisites,
        state: state,
        done: mission.done,
        unplaced: mission.unplaced == true,
        unseenRecordCount: mission.unseenRecordCount
      ))
    }
    return nodes
  }

  // MARK: - Board Events Projection

  private static func buildBoardEvents(
    objective: ObjectiveItem,
    commanderSpeaker: CommanderChatSpeaker,
    commodoreSpeaker: CommanderChatSpeaker
  ) -> [CommanderChatTimelineEntry] {
    var events: [CommanderChatTimelineEntry] = []

    for entry in objective.memberHistory {
      let speaker = CommanderChatSpeaker(
        kind: .member,
        objectiveId: entry.memberId,
        name: entry.name,
        markNumber: entry.number,
        toneIndex: max(0, entry.number - 1) % ConsoleMonogram.paletteCount
      )
      events.append(CommanderChatTimelineEntry(
        id: "membership:\(objective.id):\(entry.id)",
        at: entry.at,
        sourceObjectiveId: nil,
        kind: .membership(CommanderChatMembershipItem(speaker: speaker, joined: entry.isJoined))
      ))
    }

    if case let .commodore(_, why) = objective.addedBy {
      events.append(CommanderChatTimelineEntry(
        id: "board:\(objective.id):added",
        at: objective.createdAt,
        sourceObjectiveId: nil,
        kind: .boardAction(CommanderChatBoardActionItem(
          speaker: commodoreSpeaker,
          actionKind: "added",
          count: 1,
          text: why ?? objective.title,
          voicedAs: nil
        ))
      ))
    }

    let history = objective.actions
    var index = 0
    while index < history.count {
      let first = history[index]
      var end = index + 1
      if first.by.isCommodore && criteriaVerdicts.contains(first.kind) {
        while end < history.count,
              history[end].kind == first.kind,
              history[end].by.isCommodore,
              history[end].at - history[end - 1].at <= verdictRunWindowMs {
          end += 1
        }
      }
      let run = Array(history[index..<end])
      index = end
      guard first.by.isCommodore else { continue }
      let words = run.compactMap { $0.text?.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
      let body = run.count > 1 ? words.map { "- \($0)" }.joined(separator: "\n") : (words.first ?? "")
      events.append(CommanderChatTimelineEntry(
        id: "board:\(objective.id):\(first.id)",
        at: first.at,
        sourceObjectiveId: nil,
        kind: .boardAction(CommanderChatBoardActionItem(
          speaker: commodoreSpeaker,
          actionKind: first.kind,
          count: run.count,
          text: body,
          voicedAs: voicedActs[first.kind]
        ))
      ))
    }

    for decision in objective.decisions {
      let formatted = decision.formattedAnswer(declinedLabel: "Declined")
      if let actor = decision.by, actor.isCommodore {
        events.append(CommanderChatTimelineEntry(
          id: "board:\(objective.id):\(decision.id)",
          at: decision.at,
          sourceObjectiveId: nil,
          kind: .boardAction(CommanderChatBoardActionItem(
            speaker: commodoreSpeaker,
            actionKind: decision.declined == true ? "decline" : "answer",
            count: 1,
            text: decision.declined == true ? "" : formatted,
            voicedAs: nil
          ))
        ))
      } else {
        events.append(CommanderChatTimelineEntry(
          id: "decision:\(objective.id):\(decision.id)",
          at: decision.updatedAt ?? decision.at,
          sourceObjectiveId: nil,
          kind: .decisionAnswer(CommanderChatDecisionAnswerItem(
            speaker: CommanderChatSpeaker(kind: .human, name: "Human"),
            questionHeader: decision.question.header,
            questionText: decision.question.text,
            answerText: formatted,
            declined: decision.declined == true
          ))
        ))
      }
    }

    for consultation in objective.consultations {
      events.append(CommanderChatTimelineEntry(
        id: "consultation:\(objective.id):\(consultation.id)",
        at: consultation.at,
        sourceObjectiveId: objective.id,
        kind: .consultation(CommanderChatConsultationItem(
          speaker: commanderSpeaker,
          recipient: commodoreSpeaker,
          text: consultation.question,
          isReply: false,
          delivery: consultation.delivery
        ))
      ))
      if let reply = consultation.reply {
        let replySpeaker = reply.by.isCommodore
          ? commodoreSpeaker
          : CommanderChatSpeaker(kind: .human, name: "Human")
        let replyText = reply.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        events.append(CommanderChatTimelineEntry(
          id: "consultation-reply:\(objective.id):\(consultation.id)",
          at: reply.at,
          sourceObjectiveId: nil,
          kind: .consultation(CommanderChatConsultationItem(
            speaker: replySpeaker,
            recipient: commanderSpeaker,
            text: replyText.isEmpty ? reply.kind : replyText,
            isReply: true,
            delivery: consultation.delivery
          ))
        ))
      }
    }

    return events
  }

  // MARK: - Helpers

  private static func pendingQueueEntries(
    objectiveId: String,
    journal: CommanderChatParticipantJournal
  ) -> [CommanderChatTimelineEntry] {
    let floor: Double? = journal.entries.reduce(nil) { best, entry in
      guard case let .message(msg) = entry.kind, msg.speaker.kind == .human, let at = entry.at else {
        return best
      }
      return best.map { max($0, at) } ?? at
    }
    var last = floor
    var built: [CommanderChatTimelineEntry] = []
    for entry in journal.queue where entry.isPersonEntry {
      let seen = journal.queueSeen[entry.id]
      let at: Double?
      if let seen {
        if let currentLast = last, seen <= currentLast {
          at = currentLast + 0.001
        } else {
          at = seen
        }
      } else {
        at = nil
      }
      if let at { last = at }
      let humanInput: CommanderChatHumanInput?
      if case let .plugin(_, input) = entry.by {
        humanInput = input
      } else {
        humanInput = nil
      }
      let recipient = humanInput?.targetObjectiveId.map {
        CommanderChatSpeaker(kind: .objectiveRecord, objectiveId: $0, name: $0)
      }
      let entryId = humanInput.map { "human:\($0.id)" } ?? "pending:\(objectiveId):\(entry.id)"
      let displayText = humanInput?.act != nil ? unquote(entry.text) : entry.text
      built.append(CommanderChatTimelineEntry(
        id: entryId,
        at: at,
        sourceObjectiveId: objectiveId,
        kind: .message(CommanderChatMessageItem(
          speaker: CommanderChatSpeaker(kind: .human, name: "Human"),
          recipient: recipient,
          text: displayText,
          isMarkdown: false,
          isStreaming: false,
          isPending: true,
          isCopied: humanInput?.copy == true,
          via: humanInput?.act,
          attachments: [],
          turnId: nil,
          sourceObjectiveId: objectiveId,
          seq: nil
        ))
      ))
    }
    return built
  }

  private static func orderKey(_ entry: CommanderChatTimelineEntry) -> Double {
    if case let .message(msg) = entry.kind, msg.isPending, entry.at == nil {
      return Double.greatestFiniteMagnitude
    }
    return entry.at ?? -Double.greatestFiniteMagnitude
  }

  private static func formatSeq(_ seq: Double) -> String {
    if seq.rounded() == seq {
      return String(Int64(seq))
    }
    return String(seq)
  }

  private static func unquote(_ text: String) -> String {
    text
      .split(separator: "\n", omittingEmptySubsequences: false)
      .map { line -> String in
        if line.hasPrefix("> ") { return String(line.dropFirst(2)) }
        if line.hasPrefix(">") { return String(line.dropFirst(1)) }
        return String(line)
      }
      .joined(separator: "\n")
      .trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private static func isSessionNameShaped(_ value: String) -> Bool {
    guard value.lowercased().hasPrefix("objective-") else { return false }
    return value.range(
      of: #"^objective-[0-9a-f]{6}-(?:cmdr|member-\d+)$"#,
      options: [.regularExpression, .caseInsensitive]
    ) != nil
  }

  private static func isUUIDShaped(_ value: String) -> Bool {
    UUID(uuidString: value) != nil
  }

  private static func parseDelegationRecipients(token: String) -> [CommanderChatSpeaker] {
    let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, !isSessionNameShaped(trimmed) else { return [] }
    if trimmed == "commander" {
      return [CommanderChatSpeaker(kind: .commander, name: "commander")]
    }
    if isUUIDShaped(trimmed) {
      return [CommanderChatSpeaker(kind: .objectiveRecord, objectiveId: trimmed, name: trimmed)]
    }
    return [CommanderChatSpeaker(kind: .objectiveRecord, name: trimmed)]
  }

  private static func resolveRosterRecipient(
    hint: CommanderChatSpeaker,
    speakersById: [String: CommanderChatSpeaker],
    participants: [CommanderChatParticipant]
  ) -> CommanderChatSpeaker? {
    if hint.kind == .commander || hint.name == "commander" {
      return participants.first(where: { $0.speaker.kind == .commander })?.speaker
    }
    if let id = hint.objectiveId, let resolved = speakersById[id] {
      return resolved
    }
    let named = participants.filter { $0.speaker.name == hint.name }
    return named.count == 1 ? named[0].speaker : nil
  }
}
