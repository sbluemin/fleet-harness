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
    .fleetFont(.footnote)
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
  var quotes: [ConversationQuote] = []
  var onRemoveQuote: ((UUID) -> Void)? = nil
  var attachmentStore: AttachmentComposerStore? = nil
  var attachmentStrings: AttachmentStrings = AttachmentStrings()

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  @State private var commitToken: UInt64 = 0

  private var hasSendableContent: Bool {
    !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !quotes.isEmpty
  }

  private var isArmed: Bool {
    canSubmit && hasSendableContent && attachmentStore?.hasFailedUploads != true
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if let prompt = retryPrompt {
        VStack(alignment: .leading, spacing: 4) {
          Text(strings.retryQuestion)
            .fleetFont(.subheadline)
            .fixedSize(horizontal: false, vertical: true)
          HStack(spacing: 16) {
            Button { onRetryChoice(prompt, false) } label: {
              Text(strings.cancel)
                .fleetFont(.body)
                .frame(minWidth: 44, minHeight: 44)
            }
            .accessibilityIdentifier("conversationRetryCancel")
            Button { onRetryChoice(prompt, true) } label: {
              Text(strings.sendAgain)
                .fleetFont(.body, weight: .semibold)
                .frame(minHeight: 44)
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
            .fleetFont(.footnote)
            .foregroundStyle(.red)
            .accessibilityHidden(true)
          Text(sendError)
            .fleetFont(.footnote)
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
          .fleetFont(.footnote)
          .foregroundStyle(.secondary)
          .frame(maxWidth: .infinity, alignment: .center)
          .padding(.vertical, 10)
          .padding(.horizontal, 14)
          .background(capsuleBackground, in: RoundedRectangle(cornerRadius: 25, style: .continuous))
          .overlay(RoundedRectangle(cornerRadius: 25, style: .continuous).strokeBorder(capsuleBorder, lineWidth: 1))
          .accessibilityIdentifier("conversationReadOnlyBanner")
      } else {
        if !quotes.isEmpty {
          ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
              ForEach(quotes) { quote in
                HStack(spacing: 6) {
                  RoundedRectangle(cornerRadius: 1.5)
                    .fill(accent.button)
                    .frame(width: 3, height: 26)
                  VStack(alignment: .leading, spacing: 1) {
                    Text(quote.sourceLabel)
                      .fleetFont(.caption2, weight: .semibold)
                      .foregroundStyle(.secondary)
                      .lineLimit(1)
                    Text(quote.excerpt)
                      .fleetFont(.caption1)
                      .foregroundStyle(.primary)
                      .lineLimit(1)
                  }
                  .frame(maxWidth: 200, alignment: .leading)
                  if let onRemoveQuote {
                    Button {
                      onRemoveQuote(quote.id)
                    } label: {
                      Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 15))
                        .foregroundStyle(.secondary)
                        .frame(minWidth: 28, minHeight: 28)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(strings.removeQuoteLabel)
                  }
                }
                .padding(.leading, 8)
                .padding(.trailing, 4)
                .padding(.vertical, 5)
                .background(capsuleBackground, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(capsuleBorder, lineWidth: 1))
              }
            }
            .padding(.horizontal, 2)
          }
          .accessibilityIdentifier("conversationQuoteTray")
        }

        if let attachmentStore {
          AttachmentDraftStripView(store: attachmentStore, strings: attachmentStrings)
        }

        HStack(alignment: .bottom, spacing: 6) {
          if let attachmentStore {
            AttachmentPickerButton(
              store: attachmentStore,
              isEnabled: canSend && !isSending,
              strings: attachmentStrings
            )
          }

          ConversationComposerInput(
            text: $text,
            placeholder: quotes.isEmpty ? placeholder : strings.quotePlaceholder,
            commitToken: commitToken,
            isEditable: canSend,
            accessibilityLabel: accessibilityLabel,
            inputAccessibilityIdentifier: "conversationComposerInput",
            dismissAccessibilityIdentifier: "conversationDismissKeyboard",
            onSend: onSend
          )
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
        .padding(.leading, attachmentStore == nil ? 14 : 4)
        .padding(.trailing, 2)
        .padding(.vertical, 2)
        .background(capsuleBackground, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous).strokeBorder(capsuleBorder, lineWidth: 1))
      }
    }
    .padding(.horizontal, 16)
    .padding(.top, 2)
    .padding(.bottom, 6)
    .animation(reduceMotion ? .easeOut(duration: 0.06) : .easeInOut(duration: 0.18), value: sendError)
  }

  private var capsuleBackground: Color {
    Color(white: colorScheme == .dark ? 44/255 : 1)
      .opacity(colorScheme == .dark ? 0.92 : 0.94)
  }

  private var capsuleBorder: Color {
    Color(white: colorScheme == .dark ? 61/255 : 211/255)
  }
}

/// Both conversations use the same resolved font and insets for the hint and editable text.
struct ConversationComposerInput: View {
  @Binding var text: String
  let placeholder: String
  let commitToken: UInt64
  let isEditable: Bool
  let accessibilityLabel: String
  let inputAccessibilityIdentifier: String
  let dismissAccessibilityIdentifier: String
  var placeholderLineLimit: Int = 2
  let onSend: (String) -> Void

  @Environment(\.fleetFontScale) private var fontScale
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @State private var measuredHeight: CGFloat = 0

  var body: some View {
    let font = fontScale.preferredFont(for: .body, dynamicTypeSize: dynamicTypeSize)
    ZStack(alignment: .topLeading) {
      if text.isEmpty {
        Text(placeholder)
          .font(Font(font))
          .foregroundStyle(.secondary)
          .lineLimit(placeholderLineLimit)
          .truncationMode(.tail)
          .fixedSize(horizontal: false, vertical: placeholderLineLimit > 1)
          .padding(.horizontal, KoreanSafeComposerTextView.horizontalPadding)
          .padding(.vertical, KoreanSafeComposerTextView.verticalInset)
          .allowsHitTesting(false)
          .accessibilityHidden(true)
      }
      KoreanSafeComposerTextView(
        text: $text, measuredHeight: $measuredHeight, font: font, commitToken: commitToken,
        isEditable: isEditable, accessibilityLabel: accessibilityLabel,
        inputAccessibilityIdentifier: inputAccessibilityIdentifier,
        dismissAccessibilityIdentifier: dismissAccessibilityIdentifier, onSend: onSend
      )
      // The measured height belongs to the displayed font, which may lag during composition.
      .frame(height: measuredHeight > 0 ? measuredHeight : KoreanSafeComposerTextView.minHeight(for: font))
    }
  }
}

private struct KoreanSafeComposerTextView: UIViewRepresentable {
  @Binding var text: String
  @Binding var measuredHeight: CGFloat
  let font: UIFont
  let commitToken: UInt64
  let isEditable: Bool
  let accessibilityLabel: String
  let inputAccessibilityIdentifier: String
  let dismissAccessibilityIdentifier: String
  var placeholderLineLimit: Int = 2
  let onSend: (String) -> Void

  static let verticalInset: CGFloat = 6
  static let horizontalPadding: CGFloat = 5

  static func minHeight(for font: UIFont) -> CGFloat {
    max(36, ceil(font.lineHeight) + verticalInset * 2)
  }

  static func maxHeight(for font: UIFont) -> CGFloat {
    // Keep the ordinary limit, but allow two full lines even at accessibility sizes.
    max(120, ceil(font.lineHeight * 2) + verticalInset * 2)
  }

  func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

  func makeUIView(context: Context) -> ComposerUITextView {
    let view = ComposerUITextView()
    view.delegate = context.coordinator
    view.dismissAccessibilityIdentifier = dismissAccessibilityIdentifier
    view.backgroundColor = .clear
    // SwiftUI resolves Dynamic Type and app fontScale into `font`; disable UIKit auto-scaling
    // to prevent double-adjustment or resetting app scale.
    view.adjustsFontForContentSizeCategory = false
    view.font = font
    view.typingAttributes[.font] = font
    view.textColor = .label
    view.isScrollEnabled = false
    view.textContainerInset = UIEdgeInsets(top: Self.verticalInset, left: 0, bottom: Self.verticalInset, right: 0)
    view.textContainer.lineFragmentPadding = Self.horizontalPadding
    view.keyboardDismissMode = .interactive
    view.accessibilityIdentifier = inputAccessibilityIdentifier
    view.accessibilityLabel = accessibilityLabel
    view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    view.setContentCompressionResistancePriority(.defaultLow, for: .vertical)
    view.onCommandReturn = { [weak coordinator = context.coordinator] in
      coordinator?.handleCommandReturn()
    }
    view.onUnmarkText = { [weak coordinator = context.coordinator, weak view] in
      guard let view else { return }
      coordinator?.applyPendingFontIfNeeded(to: view)
    }
    view.text = text
    return view
  }

  func updateUIView(_ uiView: ComposerUITextView, context: Context) {
    context.coordinator.parent = self
    uiView.accessibilityLabel = accessibilityLabel
    // Keep keyboard open during send; only disable editing when permission changes.
    if uiView.isEditable != isEditable { uiView.isEditable = isEditable }

    context.coordinator.applyFont(font, to: uiView)

    // Protect active Korean IME composition from programmatic text replacement.
    if uiView.markedTextRange == nil && uiView.text != text {
      uiView.text = text
      context.coordinator.recalculateHeight(for: uiView, force: true)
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
    private var pendingFont: UIFont?
    private var lastMeasuredWidth: CGFloat = 0
    private var lastMeasuredFont: UIFont?
    private var pendingHeight: CGFloat?

    init(parent: KoreanSafeComposerTextView) {
      self.parent = parent
      self.lastCommitToken = parent.commitToken
    }

    func applyFont(_ font: UIFont, to textView: UITextView) {
      if textView.font == font {
        pendingFont = nil
        return
      }
      // Defer font replacement while Korean IME composition is active so Hangul jamo stay intact.
      if textView.markedTextRange != nil {
        pendingFont = font
        return
      }
      commitFont(font, to: textView)
    }

    func applyPendingFontIfNeeded(to textView: UITextView) {
      guard let pending = pendingFont, textView.markedTextRange == nil else { return }
      pendingFont = nil
      guard textView.font != pending else { return }
      commitFont(pending, to: textView)
    }

    private func commitFont(_ font: UIFont, to textView: UITextView) {
      pendingFont = nil
      let savedSelection = textView.selectedRange
      let savedOffset = textView.contentOffset
      let wasScrollable = textView.isScrollEnabled
      let textLength = (textView.text as NSString?)?.length ?? 0

      textView.font = font
      var typing = textView.typingAttributes
      typing[.font] = font
      textView.typingAttributes = typing

      if savedSelection.location != NSNotFound,
         savedSelection.location + savedSelection.length <= textLength,
         textView.selectedRange != savedSelection {
        textView.selectedRange = savedSelection
      }

      if let metrics = recalculateHeight(for: textView, force: true) {
        if metrics.scrollable && wasScrollable {
          let maxOffsetY = max(0, metrics.fitHeight - metrics.clampedHeight)
          let clampedY = min(max(savedOffset.y, 0), maxOffsetY)
          if abs(textView.contentOffset.y - clampedY) > 0.5 {
            textView.contentOffset = CGPoint(x: 0, y: clampedY)
          }
        } else if !metrics.scrollable && textView.contentOffset != .zero {
          textView.contentOffset = .zero
        }
      }
    }

    func textViewDidBeginEditing(_ textView: UITextView) {
      currentTextView = textView
      applyPendingFontIfNeeded(to: textView)
      recalculateHeight(for: textView, force: true)
    }

    func textViewDidChange(_ textView: UITextView) {
      applyPendingFontIfNeeded(to: textView)
      let current = textView.text ?? ""
      if parent.text != current { parent.text = current }
      recalculateHeight(for: textView, force: true)
    }

    func textViewDidChangeSelection(_ textView: UITextView) {
      applyPendingFontIfNeeded(to: textView)
    }

    func textViewDidEndEditing(_ textView: UITextView) {
      applyPendingFontIfNeeded(to: textView)
    }

    func commitAndSend(from textView: UITextView) {
      if textView.markedTextRange != nil { textView.unmarkText() }
      applyPendingFontIfNeeded(to: textView)
      let finalized = textView.text ?? parent.text
      if parent.text != finalized { parent.text = finalized }
      parent.onSend(finalized)
    }

    func handleCommandReturn() {
      guard let textView = currentTextView, textView.markedTextRange == nil else { return }
      applyPendingFontIfNeeded(to: textView)
      parent.onSend(textView.text ?? parent.text)
    }

    @discardableResult
    func recalculateHeight(for textView: UITextView, force: Bool = false) -> (fitHeight: CGFloat, clampedHeight: CGFloat, scrollable: Bool)? {
      currentTextView = textView
      let width = textView.bounds.width
      guard width > 0 else { return nil }
      let activeFont = textView.font ?? parent.font
      let widthChanged = abs(width - lastMeasuredWidth) > 0.5
      let fontChanged = lastMeasuredFont != activeFont
      guard force || widthChanged || fontChanged else { return nil }

      lastMeasuredWidth = width
      lastMeasuredFont = activeFont

      let minHeight = KoreanSafeComposerTextView.minHeight(for: activeFont)
      let maxHeight = KoreanSafeComposerTextView.maxHeight(for: activeFont)
      let fit = textView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
      let clamped = min(max(fit.height, minHeight), maxHeight)
      let scrollable = fit.height > maxHeight + 1
      if textView.isScrollEnabled != scrollable { textView.isScrollEnabled = scrollable }
      // Coalesce width, text and font changes in one layout pass. Only publish the last fit.
      if pendingHeight != nil {
        pendingHeight = clamped
      } else if abs(parent.measuredHeight - clamped) > 0.5 {
        pendingHeight = clamped
        DispatchQueue.main.async { [weak self] in
          guard let self, let height = self.pendingHeight else { return }
          self.pendingHeight = nil
          self.parent.measuredHeight = height
        }
      }
      return (fit.height, clamped, scrollable)
    }
  }
}

private final class ComposerUITextView: UITextView {
  var onCommandReturn: (() -> Void)?
  var onUnmarkText: (() -> Void)?
  var dismissAccessibilityIdentifier: String = "conversationDismissKeyboard"

  // A history-only visit never needs to build or measure the keyboard toolbar.
  override func becomeFirstResponder() -> Bool {
    if inputAccessoryView == nil {
      let toolbar = UIToolbar()
      let done = UIBarButtonItem(barButtonSystemItem: .done, target: self, action: #selector(finishEditing))
      done.accessibilityIdentifier = dismissAccessibilityIdentifier
      toolbar.items = [.flexibleSpace(), done]
      toolbar.sizeToFit()
      inputAccessoryView = toolbar
    }
    return super.becomeFirstResponder()
  }

  override var keyCommands: [UIKeyCommand]? {
    [UIKeyCommand(input: "\r", modifierFlags: .command, action: #selector(handleCommandReturn))]
  }

  override func unmarkText() {
    super.unmarkText()
    onUnmarkText?()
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
