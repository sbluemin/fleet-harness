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
