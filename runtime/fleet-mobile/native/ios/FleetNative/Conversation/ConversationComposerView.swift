import SwiftUI
import UIKit

// These small labels sit on the conversation canvas, not a system alert surface.
private extension ColorScheme {
  var sendWarningInk: Color {
    self == .dark ? Color(red: 1, green: 159/255, blue: 159/255)
                  : Color(red: 173/255, green: 32/255, blue: 41/255)
  }

  var sendActionInk: Color {
    self == .dark ? Color(red: 133/255, green: 209/255, blue: 1)
                  : Color(red: 0, green: 82/255, blue: 140/255)
  }
}

// Inline only: leaving the verified conversation removes the text and its selection.
private struct FailedOriginalView: View {
  @Environment(\.colorScheme) private var colorScheme
  let original: String
  let strings: ConversationStrings
  let discard: () -> Void
  @State private var expanded = false
  @State private var confirming = false

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack {
        Text(strings.unconfirmedSend).foregroundStyle(colorScheme.sendWarningInk)
        Spacer(minLength: 4)
        Button(expanded ? strings.close : strings.viewOriginal) {
          confirming = false
          expanded.toggle()
        }
        .tint(colorScheme.sendActionInk)
        .frame(minHeight: 44)
      }
      if expanded {
        ScrollView {
          Text(verbatim: original)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(maxHeight: 120)
        if confirming { Text(strings.discardQuestion) }
        HStack {
          if confirming {
            Button(strings.cancel) { confirming = false }
              .tint(colorScheme.sendActionInk)
          }
          Button(role: .destructive) {
            if confirming { discard() } else { confirming = true }
          } label: {
            Text(strings.discardOriginal).foregroundStyle(colorScheme.sendWarningInk)
          }
        }
        .frame(minHeight: 44)
      }
    }
    .font(.footnote)
    .padding(.horizontal, 12)
  }
}

struct ConversationComposerView: View {
  @Binding var text: String
  let canSend: Bool
  let isSending: Bool
  let accent: ConversationAccent
  let placeholder: String
  let accessibilityLabel: String
  let sendLabel: String
  let readOnlyHint: String
  let sendError: String?
  let canSubmit: Bool
  let failedOriginal: ConversationOutbox.Submission?
  let strings: ConversationStrings
  let retryPrompt: CommodoreConversationViewModel.RetryPrompt?
  let onRetryChoice: (CommodoreConversationViewModel.RetryPrompt, Bool) -> Void
  let onDiscard: (UUID) -> Void
  let onSend: (String) -> Void

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  @State private var editorHeight: CGFloat = 36
  @State private var commitToken: UInt64 = 0

  private var isArmed: Bool {
    canSubmit && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if let prompt = retryPrompt {
        VStack(alignment: .leading, spacing: 4) {
          Text(strings.retryQuestion)
            .font(.subheadline)
            .fixedSize(horizontal: false, vertical: true)
          HStack(spacing: 16) {
            Button { onRetryChoice(prompt, false) } label: {
              Text(strings.cancel).frame(minWidth: 44, minHeight: 44)
            }
            .accessibilityIdentifier("conversationRetryCancel")
            Button { onRetryChoice(prompt, true) } label: {
              Text(strings.sendAgain).fontWeight(.semibold).frame(minHeight: 44)
            }
            .accessibilityIdentifier("conversationRetryConfirm")
          }
          .tint(colorScheme.sendActionInk)
        }
        .padding(.horizontal, 12)
        .id(prompt.nonce)
        .transition(.identity)
      } else if let failedOriginal {
        FailedOriginalView(original: failedOriginal.original, strings: strings) {
          onDiscard(failedOriginal.id)
        }
        .id(failedOriginal.id)
        .transition(.identity)
      } else if let sendError, !sendError.isEmpty {
        HStack(alignment: .top, spacing: 6) {
          Image(systemName: "exclamationmark.circle.fill")
            .font(.footnote)
            .foregroundStyle(.red)
            .accessibilityHidden(true)
          Text(sendError)
            .font(.footnote)
            .foregroundStyle(colorScheme.sendWarningInk)
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 12)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("conversationSendError")
        .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
      }

      if !canSend {
        Text(readOnlyHint)
          .font(.footnote)
          .foregroundStyle(.secondary)
          .frame(maxWidth: .infinity, alignment: .center)
          .padding(.vertical, 10)
          .padding(.horizontal, 14)
          .background(capsuleBackground, in: RoundedRectangle(cornerRadius: 25, style: .continuous))
          .overlay(RoundedRectangle(cornerRadius: 25, style: .continuous).strokeBorder(capsuleBorder, lineWidth: 1))
          .accessibilityIdentifier("conversationReadOnlyBanner")
      } else {
        HStack(alignment: .bottom, spacing: 8) {
          ZStack(alignment: .topLeading) {
            if text.isEmpty {
              Text(placeholder)
                .font(.body)
                .foregroundStyle(.secondary)
                .padding(.horizontal, 5)
                .padding(.vertical, 8)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }

            KoreanSafeComposerTextView(
              text: $text,
              measuredHeight: $editorHeight,
              commitToken: commitToken,
              isEditable: canSend,
              accessibilityLabel: accessibilityLabel,
              onSend: onSend
            )
            .frame(height: editorHeight)
          }
          .frame(maxWidth: .infinity)
          .padding(.vertical, 4)

          Button {
            commitToken &+= 1
          } label: {
            ZStack {
              Circle()
                .fill(accent.button)
                .frame(width: 34, height: 34)
              if isSending {
                ProgressView()
                  .controlSize(.small)
                  .tint(accent.icon)
              } else {
                Image(systemName: "arrow.up")
                  .font(.system(size: 15, weight: .semibold))
                  .foregroundStyle(accent.icon)
              }
            }
            .opacity(isArmed || isSending ? 1 : 0.5)
            .animation(reduceMotion ? .easeOut(duration: 0.06) : .spring(duration: 0.22, bounce: 0.0), value: isArmed)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .disabled(!isArmed)
          .accessibilityLabel(sendLabel)
          .accessibilityIdentifier("conversationSendButton")
        }
        .padding(.leading, 14)
        .padding(.trailing, 2)
        .padding(.vertical, 3)
        .background(capsuleBackground, in: RoundedRectangle(cornerRadius: 25, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 25, style: .continuous).strokeBorder(capsuleBorder, lineWidth: 1))
      }
    }
    .padding(.horizontal, 16)
    .padding(.top, 4)
    .padding(.bottom, 10)
    .animation(reduceMotion ? .easeOut(duration: 0.06) : .easeInOut(duration: 0.18), value: sendError)
  }

  private var capsuleBackground: Color {
    Color(white: colorScheme == .dark ? 44/255 : 1)
  }

  private var capsuleBorder: Color {
    Color(white: colorScheme == .dark ? 61/255 : 211/255)
  }
}

private struct KoreanSafeComposerTextView: UIViewRepresentable {
  @Binding var text: String
  @Binding var measuredHeight: CGFloat
  let commitToken: UInt64
  let isEditable: Bool
  let accessibilityLabel: String
  let onSend: (String) -> Void

  private static let minHeight: CGFloat = 36
  private static let maxHeight: CGFloat = 120

  func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

  func makeUIView(context: Context) -> ComposerUITextView {
    let view = ComposerUITextView()
    view.delegate = context.coordinator
    view.backgroundColor = .clear
    view.font = UIFont.preferredFont(forTextStyle: .body)
    view.adjustsFontForContentSizeCategory = true
    view.textColor = .label
    view.isScrollEnabled = false
    view.textContainerInset = UIEdgeInsets(top: 8, left: 0, bottom: 8, right: 0)
    view.textContainer.lineFragmentPadding = 5
    view.keyboardDismissMode = .interactive
    view.accessibilityIdentifier = "conversationComposerInput"
    view.accessibilityLabel = accessibilityLabel
    view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    view.onCommandReturn = { [weak coordinator = context.coordinator] in
      coordinator?.handleCommandReturn()
    }
    view.text = text
    return view
  }

  func updateUIView(_ uiView: ComposerUITextView, context: Context) {
    context.coordinator.parent = self
    uiView.accessibilityLabel = accessibilityLabel
    // Keep keyboard open during send; only disable editing when permission changes.
    if uiView.isEditable != isEditable { uiView.isEditable = isEditable }
    // Protect active Korean IME composition from programmatic text replacement.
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
    var parent: KoreanSafeComposerTextView
    var lastCommitToken: UInt64
    private weak var currentTextView: UITextView?

    init(parent: KoreanSafeComposerTextView) {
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
      let clamped = min(max(fit.height, KoreanSafeComposerTextView.minHeight), KoreanSafeComposerTextView.maxHeight)
      let scrollable = fit.height > KoreanSafeComposerTextView.maxHeight + 1
      if textView.isScrollEnabled != scrollable { textView.isScrollEnabled = scrollable }
      if abs(parent.measuredHeight - clamped) > 0.5 {
        DispatchQueue.main.async { self.parent.measuredHeight = clamped }
      }
    }
  }
}

private final class ComposerUITextView: UITextView {
  var onCommandReturn: (() -> Void)?

  // A history-only visit never needs to build or measure the keyboard toolbar.
  override func becomeFirstResponder() -> Bool {
    if inputAccessoryView == nil {
      let toolbar = UIToolbar()
      let done = UIBarButtonItem(barButtonSystemItem: .done, target: self, action: #selector(finishEditing))
      done.accessibilityIdentifier = "conversationDismissKeyboard"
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
    (delegate as? KoreanSafeComposerTextView.Coordinator)?.recalculateHeight(for: self)
  }
}
