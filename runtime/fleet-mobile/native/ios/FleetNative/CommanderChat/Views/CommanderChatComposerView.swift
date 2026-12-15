import SwiftUI
import UIKit

/// Group conversation composer with `@` recipient selector, per-target send/stop feedback,
/// pre-session / read-only gating, and Korean IME-safe multiline text input.
struct CommanderChatComposerView: View {
  @ObservedObject var model: CommanderChatModel
  let objective: ObjectiveItem
  let canSend: Bool
  let strings: CommanderChatStrings
  @Binding var showRecipientPicker: Bool

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  @State private var editorHeight: CGFloat = 36
  @State private var commitToken: UInt64 = 0

  private var isPreSession: Bool {
    !objective.commander.started && objective.hasSession != true
  }

  private var isInputAllowed: Bool {
    canSend && !model.isSessionUnavailable && !isPreSession && !objective.isDone && !objective.isArchived
  }

  private var isSendArmed: Bool {
    isInputAllowed && model.currentSendAvailability.isAvailable
      && !model.draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  private var hasWorkingSpeakers: Bool {
    !model.workingSpeakers.isEmpty
  }

  private var draftBinding: Binding<String> {
    Binding(
      get: { model.draftText },
      set: { newValue in
        if newValue != model.draftText {
          model.updateDraft(newValue)
          if newValue.hasSuffix("@") && !showRecipientPicker && model.availableRecipients.count > 1 {
            withAnimation(CommanderChatMotion.standardTransition(reduceMotion: reduceMotion)) {
              showRecipientPicker = true
            }
          }
        }
      }
    )
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if let sendResult = model.lastSendResult {
        sendResultBanner(sendResult)
      }

      if let stopResult = model.lastStopResult {
        stopResultBanner(stopResult)
      }

      if showRecipientPicker && isInputAllowed {
        recipientPickerBar
          .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
      }

      if model.isSessionUnavailable {
        statusCapsule(strings.sessionUnavailableBanner, identifier: "commanderComposerUnavailable")
      } else if isPreSession {
        statusCapsule(strings.preSessionNotice, identifier: "commanderComposerPreSession")
      } else if !canSend || objective.isDone || objective.isArchived {
        statusCapsule(strings.readOnlyHint, identifier: "commanderComposerReadOnly")
      } else {
        activeComposerRow
      }
    }
    .padding(.horizontal, 12)
    .padding(.top, 4)
    .padding(.bottom, 8)
    .animation(CommanderChatMotion.standardTransition(reduceMotion: reduceMotion), value: showRecipientPicker)
    .animation(CommanderChatMotion.standardTransition(reduceMotion: reduceMotion), value: model.lastSendResult)
    .animation(CommanderChatMotion.standardTransition(reduceMotion: reduceMotion), value: model.lastStopResult)
  }

  // MARK: - Active Composer Row

  private var activeComposerRow: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 6) {
        recipientChip

        if let reason = model.currentSendAvailability.blockReason,
           reason != .sending, reason != .stopping {
          Text(strings.blockLabel(reason))
            .font(.caption)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
        }

        Spacer(minLength: 4)

        if hasWorkingSpeakers {
          Button {
            Task { await model.stopAll() }
          } label: {
            Label(strings.stopAllButtonLabel, systemImage: "stop.fill")
              .font(.caption.weight(.semibold))
              .foregroundStyle(CommanderChatPalette.accentError)
              .padding(.horizontal, 10)
              .padding(.vertical, 5)
              .background(CommanderChatPalette.accentError.opacity(0.12), in: Capsule())
          }
          .buttonStyle(.plain)
          .disabled(!model.canWrite || model.isStopping || model.isSending)
          .accessibilityIdentifier("commanderStopAllButton")
        }
      }

      HStack(alignment: .bottom, spacing: 6) {
        Button {
          withAnimation(CommanderChatMotion.standardTransition(reduceMotion: reduceMotion)) {
            showRecipientPicker.toggle()
          }
        } label: {
          Text("@")
            .font(.system(size: 16, weight: .semibold, design: .rounded))
            .foregroundStyle(showRecipientPicker ? CommanderChatPalette.accentIndigo : .secondary)
            .frame(width: 34, height: 34)
            .background(
              showRecipientPicker ? CommanderChatPalette.accentIndigo.opacity(0.14) : Color.clear,
              in: Circle()
            )
            .frame(minWidth: 40, minHeight: 40)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(strings.pickRecipientLabel)
        .accessibilityIdentifier("commanderRecipientPickerToggle")

        ZStack(alignment: .topLeading) {
          if model.draftText.isEmpty {
            Text(strings.composerPlaceholder(for: model.selectedRecipient))
              .font(.body)
              .foregroundStyle(.secondary)
              .padding(.horizontal, 5)
              .padding(.vertical, 8)
              .allowsHitTesting(false)
              .accessibilityHidden(true)
          }

          CommanderKoreanSafeTextView(
            text: draftBinding,
            measuredHeight: $editorHeight,
            commitToken: commitToken,
            isEditable: isInputAllowed,
            accessibilityLabel: strings.composerAccessibilityLabel(for: model.selectedRecipient),
            onSend: { finalized in
              if finalized != model.draftText {
                model.updateDraft(finalized)
              }
              showRecipientPicker = false
              Task { await model.sendDraft() }
            }
          )
          .frame(height: editorHeight)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 2)

        Button {
          commitToken &+= 1
        } label: {
          ZStack {
            Circle()
              .fill(CommanderChatPalette.sendButtonFill)
              .frame(width: 34, height: 34)
            if model.isSending {
              ProgressView()
                .controlSize(.small)
                .tint(CommanderChatPalette.sendButtonIcon)
            } else {
              Image(systemName: "arrow.up")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(CommanderChatPalette.sendButtonIcon)
            }
          }
          .opacity(isSendArmed || model.isSending ? 1.0 : 0.45)
          .frame(minWidth: 42, minHeight: 42)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!isSendArmed)
        .accessibilityLabel(strings.sendButtonLabel)
        .accessibilityIdentifier("commanderSendButton")
      }
      .padding(.leading, 4)
      .padding(.trailing, 3)
      .padding(.vertical, 2)
      .background(capsuleBackground, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 24, style: .continuous)
          .strokeBorder(capsuleBorder, lineWidth: 1)
      )
    }
  }

  private var recipientChip: some View {
    Button {
      withAnimation(CommanderChatMotion.standardTransition(reduceMotion: reduceMotion)) {
        showRecipientPicker.toggle()
      }
    } label: {
      HStack(spacing: 5) {
        Image(systemName: recipientIcon(model.selectedRecipient))
          .font(.caption2.weight(.semibold))
        Text(strings.recipientDisplayName(model.selectedRecipient))
          .font(.caption.weight(.semibold))
          .lineLimit(1)
        Image(systemName: showRecipientPicker ? "chevron.up" : "chevron.down")
          .font(.system(size: 9, weight: .bold))
      }
      .foregroundStyle(recipientAccentColor(model.selectedRecipient))
      .padding(.horizontal, 10)
      .padding(.vertical, 5)
      .background(recipientAccentColor(model.selectedRecipient).opacity(0.12), in: Capsule())
    }
    .buttonStyle(.plain)
    .accessibilityLabel("\(strings.pickRecipientLabel): \(strings.recipientDisplayName(model.selectedRecipient))")
    .accessibilityIdentifier("commanderSelectedRecipientChip")
  }

  private var recipientPickerBar: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 6) {
        ForEach(model.availableRecipients, id: \.self) { recipient in
          let selected = recipient == model.selectedRecipient
          Button {
            model.selectRecipient(recipient)
            withAnimation(CommanderChatMotion.standardTransition(reduceMotion: reduceMotion)) {
              showRecipientPicker = false
            }
          } label: {
            HStack(spacing: 4) {
              Image(systemName: recipientIcon(recipient))
                .font(.caption2)
              Text(strings.recipientDisplayName(recipient))
                .font(.caption.weight(selected ? .semibold : .medium))
                .lineLimit(1)
            }
            .foregroundStyle(selected ? .white : .primary)
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(
              selected ? CommanderChatPalette.accentIndigo : CommanderChatPalette.elevatedSurface,
              in: Capsule()
            )
            .overlay(
              Capsule().strokeBorder(
                selected ? Color.clear : CommanderChatPalette.hairline,
                lineWidth: 1
              )
            )
          }
          .buttonStyle(.plain)
          .accessibilityAddTraits(selected ? .isSelected : [])
          .accessibilityIdentifier("commanderRecipientOption_\(recipientIdentifier(recipient))")
        }
      }
      .padding(.horizontal, 2)
      .padding(.vertical, 2)
    }
    .accessibilityIdentifier("commanderRecipientPicker")
  }

  // MARK: - Per-Target Send & Stop Result Banners

  private func sendResultBanner(_ result: CommanderChatSendResult) -> some View {
    let isWarning = result.allFailed
      || result.commanderNotified == false
      || result.targets.contains { $0.outcome == .failed || $0.outcome == .skipped }
    let tint: Color = result.allFailed
      ? CommanderChatPalette.accentError
      : (isWarning ? CommanderChatPalette.accentAwait : CommanderChatPalette.accentLive)

    return VStack(alignment: .leading, spacing: 4) {
      HStack(alignment: .top, spacing: 6) {
        Image(systemName: result.allFailed ? "exclamationmark.circle.fill" : (isWarning ? "exclamationmark.triangle.fill" : "checkmark.circle.fill"))
          .font(.footnote)
          .foregroundStyle(tint)
          .accessibilityHidden(true)

        VStack(alignment: .leading, spacing: 3) {
          if result.errorMessage != nil {
            Text(result.blockReason.map(strings.blockLabel) ?? strings.deliveryUnconfirmed)
              .font(.footnote.weight(.medium))
              .foregroundStyle(tint)
              .fixedSize(horizontal: false, vertical: true)
          } else if case .commodore = result.recipient, result.hasAnySuccess {
            Text(strings.sentToCommodoreNotice)
              .font(.footnote.weight(.medium))
              .foregroundStyle(tint)
          }

          if result.commanderNotified == false {
            Text(strings.commanderNotifiedWarning)
              .font(.footnote.weight(.medium))
              .foregroundStyle(CommanderChatPalette.accentAwait)
              .fixedSize(horizontal: false, vertical: true)
          }

          if !result.targets.isEmpty {
            targetOutcomesList(result.targets)
          }
        }

        Spacer(minLength: 4)

        Button {
          model.clearSendFeedback()
        } label: {
          Image(systemName: "xmark")
            .font(.caption2.weight(.bold))
            .foregroundStyle(.secondary)
            .frame(width: 24, height: 24)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(strings.dismissFeedback)
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .background(tint.opacity(0.10), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .strokeBorder(tint.opacity(0.28), lineWidth: 1)
    )
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("commanderSendResultBanner")
  }

  private func stopResultBanner(_ result: CommanderChatStopResult) -> some View {
    let hasFailure = result.errorMessage != nil || result.targets.contains { $0.outcome == .failed }
    let tint: Color = hasFailure ? CommanderChatPalette.accentError : CommanderChatPalette.accentIndigo

    return HStack(alignment: .top, spacing: 6) {
      Image(systemName: "stop.circle.fill")
        .font(.footnote)
        .foregroundStyle(tint)
        .accessibilityHidden(true)

      VStack(alignment: .leading, spacing: 3) {
        if result.errorMessage != nil {
          Text(strings.stopUnconfirmed)
            .font(.footnote.weight(.medium))
            .foregroundStyle(tint)
            .fixedSize(horizontal: false, vertical: true)
        }
        if !result.targets.isEmpty {
          targetOutcomesList(result.targets)
        }
      }

      Spacer(minLength: 4)

      Button {
        model.clearSendFeedback()
      } label: {
        Image(systemName: "xmark")
          .font(.caption2.weight(.bold))
          .foregroundStyle(.secondary)
          .frame(width: 24, height: 24)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(strings.dismissFeedback)
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .background(tint.opacity(0.10), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .strokeBorder(tint.opacity(0.28), lineWidth: 1)
    )
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("commanderStopResultBanner")
  }

  private func targetOutcomesList(_ targets: [CommanderChatTargetResult]) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      ForEach(targets) { target in
        let name = displayNameForTarget(target.targetId)
        let outcomeText = strings.targetOutcomeLabel(target.outcome)
        let detail = strings.targetReason(target.reason).map { " (\($0))" } ?? ""
        HStack(spacing: 4) {
          Circle()
            .fill(outcomeColor(target.outcome))
            .frame(width: 6, height: 6)
            .accessibilityHidden(true)
          Text("\(name): \(outcomeText)\(detail)")
            .font(.caption)
            .foregroundStyle(.primary)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
    }
  }

  private func displayNameForTarget(_ targetId: String) -> String {
    if targetId == objective.id { return strings.commanderRole }
    if let member = objective.members.first(where: { $0.id == targetId }) {
      return member.role
    }
    if targetId == objective.commodoreId { return strings.commodoreRole }
    return strings.unknownRecipient
  }

  private func outcomeColor(_ outcome: CommanderChatTargetOutcome) -> Color {
    switch outcome {
    case .sent, .stopped: return CommanderChatPalette.accentLive
    case .skipped: return .secondary
    case .failed: return CommanderChatPalette.accentError
    }
  }

  private func statusCapsule(_ message: String, identifier: String) -> some View {
    Text(message)
      .font(.footnote)
      .foregroundStyle(.secondary)
      .multilineTextAlignment(.center)
      .frame(maxWidth: .infinity)
      .padding(.vertical, 10)
      .padding(.horizontal, 14)
      .background(capsuleBackground, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(capsuleBorder, lineWidth: 1))
      .accessibilityIdentifier(identifier)
  }

  private func recipientIcon(_ recipient: CommanderChatRecipient) -> String {
    switch recipient {
    case .commander: return "person.fill"
    case .member: return "person"
    case .all: return "person.2.fill"
    case .commodore: return "star.fill"
    }
  }

  private func recipientAccentColor(_ recipient: CommanderChatRecipient) -> Color {
    switch recipient {
    case .commodore: return CommanderChatPalette.accentAwait
    case .all: return CommanderChatPalette.accentLive
    default: return CommanderChatPalette.accentIndigo
    }
  }

  private func recipientIdentifier(_ recipient: CommanderChatRecipient) -> String {
    switch recipient {
    case .commander: return "commander"
    case let .member(id, _): return "member_\(id)"
    case .all: return "all"
    case let .commodore(id, _): return "commodore_\(id)"
    }
  }

  private var capsuleBackground: Color {
    Color(white: colorScheme == .dark ? 44.0 / 255.0 : 1.0)
  }

  private var capsuleBorder: Color {
    Color(white: colorScheme == .dark ? 61.0 / 255.0 : 211.0 / 255.0)
  }
}

// MARK: - Korean IME-Safe Multiline Text View

private struct CommanderKoreanSafeTextView: UIViewRepresentable {
  @Binding var text: String
  @Binding var measuredHeight: CGFloat
  let commitToken: UInt64
  let isEditable: Bool
  let accessibilityLabel: String
  let onSend: (String) -> Void

  private static let minHeight: CGFloat = 36
  private static let maxHeight: CGFloat = 120

  func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

  func makeUIView(context: Context) -> CommanderComposerUITextView {
    let view = CommanderComposerUITextView()
    view.delegate = context.coordinator
    view.backgroundColor = .clear
    view.font = UIFont.preferredFont(forTextStyle: .body)
    view.adjustsFontForContentSizeCategory = true
    view.textColor = .label
    view.isScrollEnabled = false
    view.textContainerInset = UIEdgeInsets(top: 8, left: 0, bottom: 8, right: 0)
    view.textContainer.lineFragmentPadding = 5
    view.keyboardDismissMode = .interactive
    view.accessibilityIdentifier = "commanderComposerInput"
    view.accessibilityLabel = accessibilityLabel
    view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    view.onCommandReturn = { [weak coordinator = context.coordinator] in
      coordinator?.handleCommandReturn()
    }
    view.text = text
    return view
  }

  func updateUIView(_ uiView: CommanderComposerUITextView, context: Context) {
    context.coordinator.parent = self
    uiView.accessibilityLabel = accessibilityLabel
    if uiView.isEditable != isEditable { uiView.isEditable = isEditable }
    // Protect active Hangul IME composition from programmatic text replacement.
    if uiView.markedTextRange == nil && uiView.text != text {
      uiView.text = text
      context.coordinator.recalculateHeight(for: uiView)
    }
    if context.coordinator.lastCommitToken != commitToken {
      context.coordinator.lastCommitToken = commitToken
      context.coordinator.commitAndSend(from: uiView)
    }
  }

  final class Coordinator: NSObject, UITextViewDelegate {
    var parent: CommanderKoreanSafeTextView
    var lastCommitToken: UInt64
    private weak var currentTextView: UITextView?

    init(parent: CommanderKoreanSafeTextView) {
      self.parent = parent
      self.lastCommitToken = parent.commitToken
    }

    func textViewDidBeginEditing(_ textView: UITextView) {
      currentTextView = textView
      recalculateHeight(for: textView)
    }

    func textViewDidChange(_ textView: UITextView) {
      let current = textView.text ?? ""
      if parent.text != current { parent.text = current }
      recalculateHeight(for: textView)
    }

    func commitAndSend(from textView: UITextView) {
      if textView.markedTextRange != nil { textView.unmarkText() }
      let finalized = textView.text ?? parent.text
      if parent.text != finalized { parent.text = finalized }
      parent.onSend(finalized)
    }

    func handleCommandReturn() {
      guard let textView = currentTextView, textView.markedTextRange == nil else { return }
      parent.onSend(textView.text ?? parent.text)
    }

    func recalculateHeight(for textView: UITextView) {
      currentTextView = textView
      guard textView.bounds.width > 0 else { return }
      let fit = textView.sizeThatFits(CGSize(width: textView.bounds.width, height: .greatestFiniteMagnitude))
      let clamped = min(max(fit.height, CommanderKoreanSafeTextView.minHeight), CommanderKoreanSafeTextView.maxHeight)
      let scrollable = fit.height > CommanderKoreanSafeTextView.maxHeight + 1
      if textView.isScrollEnabled != scrollable { textView.isScrollEnabled = scrollable }
      if abs(parent.measuredHeight - clamped) > 0.5 {
        DispatchQueue.main.async { self.parent.measuredHeight = clamped }
      }
    }
  }
}

private final class CommanderComposerUITextView: UITextView {
  var onCommandReturn: (() -> Void)?

  override func becomeFirstResponder() -> Bool {
    if inputAccessoryView == nil {
      let toolbar = UIToolbar()
      let done = UIBarButtonItem(barButtonSystemItem: .done, target: self, action: #selector(finishEditing))
      done.accessibilityIdentifier = "commanderDismissKeyboard"
      toolbar.items = [.flexibleSpace(), done]
      toolbar.sizeToFit()
      inputAccessoryView = toolbar
    }
    return super.becomeFirstResponder()
  }

  override var keyCommands: [UIKeyCommand]? {
    [UIKeyCommand(input: "\r", modifierFlags: .command, action: #selector(handleCommandReturn))]
  }

  @objc func finishEditing() {
    if markedTextRange != nil { unmarkText() }
    delegate?.textViewDidChange?(self)
    resignFirstResponder()
  }

  @objc private func handleCommandReturn() { onCommandReturn?() }

  override func layoutSubviews() {
    super.layoutSubviews()
    (delegate as? CommanderKoreanSafeTextView.Coordinator)?.recalculateHeight(for: self)
  }
}
