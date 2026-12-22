import SwiftUI
import UIKit

// Inline only: leaving the verified conversation removes the text and its selection.
private struct FailedOriginalView: View {
  let original: String
  let strings: ConversationStrings
  /// `nil` while there is nothing written to send instead.
  let discardAndSend: (() -> Void)?
  let discard: () -> Void
  @State private var expanded = false
  @State private var confirming = false

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack {
        Text(strings.unconfirmedSend).foregroundStyle(FleetPalette.coral)
        Spacer(minLength: 4)
        Button(expanded ? strings.close : strings.viewOriginal) {
          confirming = false
          expanded.toggle()
        }
        .tint(FleetPalette.aurora)
        .frame(minHeight: 44)
      }
      if let discardAndSend {
        Button(action: discardAndSend) {
          Text(strings.discardAndSend).fleetFont(.footnote, weight: .semibold)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(FleetPalette.aurora.opacity(0.12), in: Capsule())
        }
        .buttonStyle(.plain)
        .foregroundStyle(FleetPalette.aurora)
        .accessibilityIdentifier("conversationDiscardAndSend")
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
              .tint(FleetPalette.aurora)
          }
          Button(role: .destructive) {
            if confirming { discard() } else { confirming = true }
          } label: {
            Text(strings.discardOriginal).foregroundStyle(FleetPalette.coral)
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
  @ObservedObject var viewModel: CommodoreConversationViewModel
  @ObservedObject var host: ConversationHostContext
  @ObservedObject var attachments: AttachmentComposerStore
  let editor: ReferenceEditorState
  let accent: ConversationAccent
  let showHistory: Bool
  let catalog: ConversationReferenceCatalog
  let avatarBook: [String: MongleLook]
  /// Height between the title and the composer.
  var deckSpace: CGFloat = 248
  var attachmentStrings: AttachmentStrings = AttachmentStrings()
  /// The goal chat under an objective: no `/clear`, and no stopping a turn that may be about something else.
  var isThread = false
  let onRetryChoice: (CommodoreConversationViewModel.RetryPrompt, Bool) -> Void

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.fleetFontScale) private var fontScale
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  @State private var pickingImage = false

  private var strings: ConversationStrings { viewModel.strings }
  private var quotes: [ConversationQuote] { showHistory ? viewModel.quotes : [] }
  private var fontSize: CGFloat { fontScale.preferredFont(for: .body, dynamicTypeSize: dynamicTypeSize).pointSize }

  private var isArmed: Bool {
    viewModel.canSendWithCurrentInput && !attachments.hasFailedUploads && host.cliProblem == nil
  }

  /// The Console's one-button rule: the same place stops a turn until there is something to send.
  private var showsStop: Bool {
    !isThread && showHistory && viewModel.isTurning && viewModel.canSend && !viewModel.isSending
      && !viewModel.hasSendableContent && attachments.isEmpty
  }

  private var placeholder: String {
    if host.cliProblem != nil { return strings.cliPlaceholder }
    if !quotes.isEmpty { return strings.quotePlaceholder }
    return isThread ? (strings.language == .ko ? "이 목표로 대화하기…" : "Message about this goal…") : strings.composerPlaceholder
  }

  private var chips: [ComposerCandidate] { Array(viewModel.document.chips.values) }

  private func submit() {
    if let final = editor.finalizeForSend() { viewModel.document = final }
    guard isArmed else { return }
    viewModel.sendCurrentDraft()
  }

  private func attachQuote() {
    guard let copied = UIPasteboard.general.string?.trimmingCharacters(in: .whitespacesAndNewlines), !copied.isEmpty else {
      viewModel.reportActionError(strings.nothingCopied)
      return
    }
    viewModel.addQuote(ConversationQuote(excerpt: copied, sourceLabel: strings.clipboardLabel))
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if showHistory { notices }

      if !viewModel.canSend {
        Text(strings.composerReadOnlyHint)
          .fleetFont(.footnote)
          .foregroundStyle(FleetPalette.secondary)
          .frame(maxWidth: .infinity, alignment: .center)
          .padding(.vertical, 10)
          .padding(.horizontal, 14)
          .background(capsuleBackground, in: RoundedRectangle(cornerRadius: 25, style: .continuous))
          .overlay(RoundedRectangle(cornerRadius: 25, style: .continuous).strokeBorder(capsuleBorder, lineWidth: 1))
          .accessibilityIdentifier("conversationReadOnlyBanner")
      } else {
        VStack(alignment: .leading, spacing: 6) {
          if !quotes.isEmpty { quoteTray }
          AttachmentDraftStripView(store: attachments, strings: attachmentStrings)
          capsule
        }
        // Floating, so opening a deck does not resize the history behind it.
        .overlay(alignment: .top) { deck.alignmentGuide(.top) { $0[.bottom] } }
      }
    }
    .padding(.horizontal, 16)
    .padding(.top, 2)
    .padding(.bottom, 6)
    .animation(reduceMotion ? .easeOut(duration: 0.06) : .easeInOut(duration: 0.18), value: viewModel.sendError)
    .modifier(AttachmentPhotoPicker(isPresented: $pickingImage, store: attachments))
  }

  private var deck: some View {
    ConversationComposerDeck(
      editor: editor, host: host, document: viewModel.document, catalog: catalog, avatarBook: avatarBook,
      canAttachImage: attachments.canAddMore && !viewModel.isSending, maxHeight: min(248, max(100, deckSpace)),
      strings: strings, isThread: isThread,
      attachImage: { pickingImage = true }, attachQuote: attachQuote,
      clearHistory: { viewModel.requestClearHistory() },
      settingFailed: { viewModel.reportActionError(strings.settingFailed) }
    )
  }

  @ViewBuilder
  private var notices: some View {
    if let prompt = viewModel.retryPrompt {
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
        .tint(FleetPalette.aurora)
      }
      .padding(.horizontal, 12)
      .id(prompt.nonce)
      .transition(.identity)
    } else if let failedOriginal = viewModel.failedOriginal {
      FailedOriginalView(
        original: failedOriginal.original, strings: strings,
        discardAndSend: viewModel.hasSendableContent && !attachments.hasFailedUploads && host.cliProblem == nil ? {
          if let final = editor.finalizeForSend() { viewModel.document = final }
          viewModel.discardFailedOriginalAndSend(failedOriginal.id)
        } : nil
      ) { viewModel.discardFailedOriginal(failedOriginal.id) }
      .id(failedOriginal.id)
      .transition(.identity)
    } else if let sendError = viewModel.sendError, !sendError.isEmpty {
      HStack(alignment: .top, spacing: 6) {
        Image(systemName: "exclamationmark.circle.fill")
          .fleetFont(.footnote)
          .foregroundStyle(FleetPalette.coral)
          .accessibilityHidden(true)
        Text(sendError)
          .fleetFont(.footnote)
          .foregroundStyle(FleetPalette.coral)
          .fixedSize(horizontal: false, vertical: true)
      }
      .padding(.horizontal, 12)
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier("conversationSendError")
      .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
    }
  }

  private var quoteTray: some View {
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
                .foregroundStyle(FleetPalette.secondary)
                .lineLimit(1)
              Text(quote.excerpt)
                .fleetFont(.caption1)
                .foregroundStyle(FleetPalette.text)
                .lineLimit(1)
            }
            .frame(maxWidth: 200, alignment: .leading)
            Button {
              viewModel.removeQuote(id: quote.id)
            } label: {
              Image(systemName: "xmark.circle.fill")
                .font(.system(size: 15))
                .foregroundStyle(FleetPalette.secondary)
                .frame(minWidth: 28, minHeight: 28)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(strings.removeQuoteLabel)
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

  private var addMenu: some View {
    Menu {
      Button { pickingImage = true } label: { Label(strings.attachImage, systemImage: "photo") }
        .disabled(!attachments.canAddMore || viewModel.isSending)
      Button(action: attachQuote) { Label(strings.attachQuote, systemImage: "text.quote") }
      Button { editor.startReference() } label: { Label(strings.mention, systemImage: "at") }
      if !isThread {
        Divider()
        Button(role: .destructive) { viewModel.requestClearHistory() } label: {
          Label(strings.clearHistoryAction, systemImage: "eraser")
        }
        .disabled(viewModel.isClearingHistory)
      }
    } label: {
      Image(systemName: "plus")
        .font(.system(size: 18, weight: .medium))
        .foregroundStyle(FleetPalette.text)
        .frame(width: 44, height: 44)
        .contentShape(Rectangle())
    }
    .accessibilityLabel(strings.composerMenuLabel)
    .accessibilityIdentifier("conversationComposerMenu")
  }

  private var capsule: some View {
    HStack(alignment: .bottom, spacing: 0) {
      addMenu

      ReferenceTextView(
        document: $viewModel.document, state: editor, candidates: chips,
        avatar: { id in
          AnyView(ConversationReferenceMark(reference: chips.first { $0.id == id }?.reference, avatarBook: avatarBook))
        },
        fontSize: fontSize, identifier: "conversationComposerInput",
        label: strings.composerAccessibilityLabel, onSend: submit
      )
      .frame(maxWidth: .infinity, minHeight: 44)
      .overlay(alignment: .leading) {
        if viewModel.document.text.isEmpty {
          Text(placeholder)
            .font(.system(size: fontSize))
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(2).minimumScaleFactor(0.82)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
      }

      if showsStop { stopButton } else { sendButton }
    }
    .padding(.leading, 4)
    .padding(.trailing, 2)
    .padding(.vertical, 2)
    .background(capsuleBackground, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous).strokeBorder(capsuleBorder, lineWidth: 1))
  }

  private func roundButton<Mark: View>(@ViewBuilder _ mark: () -> Mark) -> some View {
    ZStack {
      Circle()
        .fill(accent.button)
        .frame(width: 34, height: 34)
      mark()
    }
    .frame(minWidth: 44, minHeight: 44)
    .contentShape(Rectangle())
  }

  private var stopButton: some View {
    Button { viewModel.stopTurn() } label: {
      roundButton {
        if viewModel.isStoppingTurn {
          ProgressView().controlSize(.small).tint(accent.icon)
        } else {
          Image(systemName: "stop.fill")
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(accent.icon)
        }
      }
    }
    .buttonStyle(.plain)
    .disabled(viewModel.isStoppingTurn)
    .accessibilityLabel(viewModel.isStoppingTurn ? strings.stoppingTurnLabel : strings.stopTurnLabel)
    .accessibilityIdentifier("conversationStopTurnButton")
  }

  private var sendButton: some View {
    Button(action: submit) {
      roundButton {
        if viewModel.isSending {
          ProgressView().controlSize(.small).tint(accent.icon)
        } else {
          Image(systemName: "arrow.up")
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(accent.icon)
        }
      }
      .opacity(isArmed || viewModel.isSending ? 1 : 0.5)
      .animation(reduceMotion ? .easeOut(duration: 0.06) : .spring(duration: 0.22, bounce: 0.0), value: isArmed)
    }
    .buttonStyle(.plain)
    .disabled(!isArmed)
    .accessibilityLabel(strings.sendButtonLabel)
    .accessibilityIdentifier("conversationSendButton")
  }

  private var capsuleBackground: Color {
    FleetPalette.capsule
      .opacity(colorScheme == .dark ? 0.92 : 0.94)
  }

  private var capsuleBorder: Color {
    FleetPalette.capsuleRim
  }
}
