import SwiftUI

/// The person's latest words to a running turn, held by the composer while its bubble is above the reply.
struct ConversationFollowUpBubble: View {
  let followUp: ConversationFollowUp
  let accent: ConversationAccent
  let strings: ConversationStrings
  let onReveal: () -> Void

  var body: some View {
    Button(action: onReveal) {
      VStack(alignment: .trailing, spacing: 3) {
        Text(verbatim: followUp.text)
          .fleetFont(.subheadline)
          .foregroundStyle(accent.ink)
          .lineLimit(2)
          .multilineTextAlignment(.leading)
          .padding(.horizontal, 14)
          .padding(.vertical, 8)
          .background(accent.bubble, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        HStack(spacing: 4) {
          if followUp.state == .sending {
            ProgressView().controlSize(.mini)
          } else {
            Image(systemName: followUp.state == .waiting ? "clock" : "checkmark").font(.system(size: 9, weight: .semibold))
          }
          Text(strings.followUpLabel(followUp.state)).fleetFont(.caption2, weight: .medium)
        }
        .foregroundStyle(FleetPalette.secondary)
        .padding(.trailing, 4)
      }
      .frame(maxWidth: 300, alignment: .trailing)
    }
    .buttonStyle(.plain)
    .disabled(followUp.rowId == nil)
    .frame(maxWidth: .infinity, alignment: .trailing)
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("conversationFollowUp")
  }
}

/// Explains a missing or signed-out CLI and offers the ways on.
struct ConversationCliCard: View {
  let problem: ConversationCliProblem
  let failed: Bool
  let isChecking: Bool
  let isRetrying: Bool
  let strings: ConversationStrings
  let recheck: (() -> Void)?
  let resend: (() -> Void)?

  @Environment(\.openURL) private var openURL

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(FleetPalette.warn).accessibilityHidden(true)
        Text(strings.cliTitle(problem, failed: failed)).foregroundStyle(FleetPalette.text)
      }
      .fleetFont(.footnote, weight: .semibold)
      Text(strings.cliBody(problem, failed: failed))
        .fleetFont(.caption1)
        .foregroundStyle(FleetPalette.secondary)
      HStack(spacing: 8) {
        if let resend {
          Button(strings.sendAgain, action: resend).disabled(isRetrying)
            .accessibilityIdentifier("conversationCliResend")
        }
        if let recheck {
          Button(strings.cliRecheck, action: recheck).disabled(isChecking)
            .accessibilityIdentifier("conversationCliRecheck")
        }
        if let guide = problem.installGuide {
          Button(strings.cliInstallGuide) { openURL(guide) }
        }
      }
      .buttonStyle(.bordered)
      .controlSize(.small)
    }
    .fixedSize(horizontal: false, vertical: true)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 12)
    .padding(.vertical, 10)
    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(FleetPalette.warn.opacity(0.35), lineWidth: 1))
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("conversationCliCard")
  }
}

/// Shared look of the lines that are neither the person's nor the Commodore's reply.
private struct ConversationRecordCard: ViewModifier {
  func body(content: Content) -> some View {
    content
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 14)
      .padding(.vertical, 10)
      .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(FleetPalette.hairline, lineWidth: 1))
  }
}

/// Mail between Commodores, or a Commander's consultation. Collapsed to its first lines.
struct ConversationRelayCard: View {
  let relay: ConversationRelay
  /// A line between participants of one objective names both ends itself.
  var title: String? = nil
  var portrait: AnyView? = nil
  let time: String
  let avatarBook: [String: MongleLook]
  let strings: ConversationStrings
  let transport: (any AttachmentTransport)?
  let attachmentStrings: AttachmentStrings
  let onOpenCommodore: (@MainActor (String) -> Void)?
  let onOpenObjective: (@MainActor (String) -> Void)?

  @State private var expanded = false

  private var reference: ComposerReference {
    switch relay.peer {
    case .commodore(let id, _): return .commodore(id)
    case .commander(let id, _): return .objective(id)
    }
  }

  private var open: (() -> Void)? {
    switch relay.peer {
    case .commodore(let id, _): return onOpenCommodore.map { open in { open(id) } }
    case .commander(let id, _): return onOpenObjective.map { open in { open(id) } }
    }
  }

  private var commanderObjectiveId: String? {
    if case .commander(let id, _) = relay.peer, !id.isEmpty { return id }
    return nil
  }

  var body: some View {
    let text = relay.text.trimmingCharacters(in: .whitespacesAndNewlines)
    VStack(alignment: .leading, spacing: 8) {
      Button { expanded.toggle() } label: {
        HStack(alignment: .top, spacing: 10) {
          Group {
            if let portrait { portrait } else { ConversationReferenceMark(reference: reference, avatarBook: avatarBook, size: 28) }
          }
          .accessibilityHidden(true)
          VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
              SwarmTitleView(
                title ?? strings.relayTitle(relay),
                referenceId: title == nil ? commanderObjectiveId : nil,
                textStyle: .caption1
              )
                .fleetFont(.caption1, weight: .semibold).foregroundStyle(FleetPalette.text)
                .lineLimit(expanded ? nil : 1)
              Text(time).fleetFont(.caption2).monospacedDigit().foregroundStyle(FleetPalette.secondary).fixedSize()
            }
            Text(verbatim: text.isEmpty && relay.isConsult ? strings.consultWithoutAdvice : text)
              .fleetFont(.footnote)
              .foregroundStyle(text.isEmpty ? FleetPalette.secondary : FleetPalette.text)
              .lineLimit(expanded ? nil : 2)
              .multilineTextAlignment(.leading)
            if relay.failed {
              Text(strings.relayFailed).fleetFont(.caption1, weight: .medium).foregroundStyle(FleetPalette.warn)
            }
          }
          Spacer(minLength: 0)
          Image(systemName: expanded ? "chevron.up" : "chevron.down")
            .font(.caption2.weight(.semibold)).foregroundStyle(FleetPalette.tertiary).accessibilityHidden(true)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      if !relay.attachments.isEmpty {
        AttachmentMessageStripView(targets: relay.attachments, transport: transport, strings: attachmentStrings)
      }
      if expanded, let open {
        Button(strings.openLabel, action: open).buttonStyle(.bordered).controlSize(.small)
      }
    }
    .modifier(ConversationRecordCard())
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier(relay.isConsult ? "conversationConsult" : "conversationRelay")
  }
}

/// A question the Commodore asked, with the answer once there is one. Answering happens above the composer.
struct ConversationQuestionCard: View {
  let record: ConversationQuestionRecord
  let time: String
  let strings: ConversationStrings
  let onOpenObjective: (@MainActor (String) -> Void)?

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        Image(systemName: "questionmark.bubble").foregroundStyle(FleetPalette.apex).accessibilityHidden(true)
        Text(record.questions.isEmpty ? strings.answerTitle : strings.questionTitle).foregroundStyle(FleetPalette.text)
        Text(time).fontWeight(.regular).monospacedDigit().foregroundStyle(FleetPalette.secondary)
        Spacer(minLength: 4)
        if let state = strings.askState(record.state) {
          Text(state).foregroundStyle(record.state == "open" ? FleetPalette.apex : FleetPalette.secondary)
        }
      }
      .fleetFont(.caption1, weight: .semibold)
      if let title = record.objectiveTitle, !title.isEmpty {
        if let id = record.objectiveId, ConversationProjector.isValidObjectiveId(id), let onOpenObjective {
          Button { onOpenObjective(id) } label: {
            HStack(spacing: 4) {
              SwarmTitleView(title, referenceId: id, textStyle: .caption1)
              Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).accessibilityHidden(true)
            }
          }
          .buttonStyle(.plain)
          .fleetFont(.caption1, weight: .medium)
          .foregroundStyle(FleetPalette.secondary)
        } else {
          SwarmTitleView(title, referenceId: record.objectiveId, textStyle: .caption1)
            .fleetFont(.caption1, weight: .medium).foregroundStyle(FleetPalette.secondary)
        }
      }
      if let reason = record.reason, !reason.isEmpty {
        Text(verbatim: reason).fleetFont(.footnote).foregroundStyle(FleetPalette.secondary)
      }
      if record.questions.isEmpty {
        ForEach(Array(record.answers.enumerated()), id: \.offset) { _, answer in line(answer.question, answer: answer.summary) }
      } else {
        ForEach(Array(record.questions.enumerated()), id: \.offset) { index, question in
          let answer = record.answers.indices.contains(index) ? record.answers[index].summary : nil
          line(question.text, answer: answer, options: answer == nil ? question.options : [], multiple: question.multiSelect)
        }
      }
    }
    .modifier(ConversationRecordCard())
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("conversationQuestionRecord")
  }

  private func line(_ question: String, answer: String?, options: [String] = [], multiple: Bool = false) -> some View {
    VStack(alignment: .leading, spacing: 3) {
      Text(verbatim: question).fleetFont(.footnote, weight: .semibold).foregroundStyle(FleetPalette.text)
      if let answer, !answer.isEmpty {
        Text(verbatim: "→ " + answer).fleetFont(.footnote).foregroundStyle(FleetPalette.text)
      } else if !options.isEmpty {
        Text(verbatim: options.joined(separator: " / ") + (multiple ? " (\(strings.multiSelectHint))" : ""))
          .fleetFont(.caption1).foregroundStyle(FleetPalette.secondary)
      }
    }
    .fixedSize(horizontal: false, vertical: true)
  }
}

/// Images the Commodore looked at during its turn.
struct ConversationMediaCard: View {
  let commodoreId: String
  /// Set when a commander or member session looked at them instead.
  var sessionId: String? = nil
  let items: [ConversationReadMedia]
  let strings: ConversationStrings
  let transport: (any AttachmentTransport)?
  let attachmentStrings: AttachmentStrings

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Label(strings.readMediaTitle(items), systemImage: "eye")
        .fleetFont(.caption1, weight: .medium)
        .foregroundStyle(FleetPalette.secondary)
      AttachmentMessageStripView(targets: items.map { item -> AttachmentPreviewTarget in
        if let sessionId { return .agentMedia(sessionId: sessionId, mediaId: item.id, poster: item.recording) }
        // Each image is kept under its own ID, like a message that holds only itself.
        return .commodore(commodoreId: commodoreId, messageId: item.id, attachmentId: item.id, poster: item.recording)
      }, transport: transport, strings: attachmentStrings)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 4)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("conversationReadMedia")
  }
}
