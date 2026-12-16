import SwiftUI

/// The conversation the Home shell shows hands its composer state to the shell, so the detail's Log
/// section can borrow the same view model instead of mounting a second conversation (6272638ac
/// `CommodoreMobileLog` sends from the log). References are weak: a closed conversation lends nothing.
@MainActor
final class ConversationComposerLink: ObservableObject {
  struct Host {
    let commodoreId: String
    let tone: String?
    weak var viewModel: CommodoreConversationViewModel?
    weak var attachments: AttachmentComposerStore?
  }

  @Published private(set) var host: Host?

  func attach(commodoreId: String, tone: String?, viewModel: CommodoreConversationViewModel, attachments: AttachmentComposerStore) {
    if let host, host.commodoreId == commodoreId, host.tone == tone,
       host.viewModel === viewModel, host.attachments === attachments { return }
    host = Host(commodoreId: commodoreId, tone: tone, viewModel: viewModel, attachments: attachments)
  }

  /// Only this Commodore's conversation on this very login may be borrowed.
  func host(for commodoreId: String, session: ConsoleSessionHandle) -> Host? {
    guard let host, host.commodoreId == commodoreId, let viewModel = host.viewModel,
          session.isValid, session.accessGrade == .full,
          viewModel.sessionKey == session.sessionKey,
          viewModel.scopeKey.accountKey == session.accountKey,
          viewModel.scopeKey.consoleKey == session.activeConsoleId,
          viewModel.scopeKey.commodoreId == commodoreId else { return nil }
    return host
  }
}

extension EnvironmentValues {
  @Entry var conversationComposerLink: ConversationComposerLink? = nil
}

/// The Log section's composer: the conversation's own `ConversationComposerView` on the shared view model,
/// under a lease so only one composer edits or sends at a time (the iPad sheet keeps the conversation visible).
struct CommodoreLogComposer: View {
  let session: ConsoleSessionHandle
  let commodoreId: String
  @Environment(\.conversationComposerLink) private var link

  var body: some View {
    if let link {
      LinkedComposer(link: link, session: session, commodoreId: commodoreId)
    }
  }

  private struct LinkedComposer: View {
    @ObservedObject var link: ConversationComposerLink
    let session: ConsoleSessionHandle
    let commodoreId: String

    var body: some View {
      if let host = link.host(for: commodoreId, session: session), let viewModel = host.viewModel {
        LeasedComposerBar(viewModel: viewModel, attachments: host.attachments, tone: host.tone, session: session)
          .id(ObjectIdentifier(viewModel))
      }
    }
  }
}

private struct LeasedComposerBar: View {
  @ObservedObject var viewModel: CommodoreConversationViewModel
  let attachments: AttachmentComposerStore?
  let tone: String?
  let session: ConsoleSessionHandle
  @State private var lease: UUID?
  @Environment(\.colorScheme) private var colorScheme

  private var holds: Bool { lease != nil && viewModel.composerLease == lease }

  private var sessionMatches: Bool {
    session.isValid && session.accessGrade == .full && viewModel.sessionKey == session.sessionKey
      && viewModel.scopeKey.accountKey == session.accountKey && viewModel.scopeKey.consoleKey == session.activeConsoleId
  }

  var body: some View {
    // A real container even when empty, so appearing still takes the lease.
    VStack(spacing: 0) {
      if holds, let message = viewModel.turnActionError(for: lease) {
        // The Log's own /clear failed: the same notice the conversation shows for its actions.
        HStack(spacing: 8) {
          Image(systemName: "exclamationmark.triangle.fill")
            .foregroundStyle(.orange)
          Text(message)
            .frame(maxWidth: .infinity, alignment: .leading)
          Button { viewModel.dismissTurnActionError() } label: { Image(systemName: "xmark") }
            .accessibilityLabel(viewModel.strings.close)
        }
        .fleetFont(.caption1)
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .accessibilityIdentifier("commodoreLogComposerActionError")
      }
      if holds, viewModel.isClearingHistory, viewModel.clearRequestLease == lease {
        HStack(spacing: 6) {
          ProgressView().controlSize(.mini)
          Text(viewModel.strings.clearingHistoryLabel)
        }
        .fleetFont(.caption2)
        .foregroundStyle(.secondary)
        .padding(.top, 6)
      }
      if holds {
        ConversationComposerView(
          text: $viewModel.draftText,
          canSend: viewModel.canSend,
          isSending: viewModel.isSending,
          accent: ConversationAccent(tone: tone, dark: colorScheme == .dark),
          placeholder: viewModel.strings.composerPlaceholder,
          accessibilityLabel: viewModel.strings.composerAccessibilityLabel,
          sendLabel: viewModel.strings.sendButtonLabel,
          readOnlyHint: viewModel.strings.composerReadOnlyHint,
          sendError: viewModel.sendError,
          canSubmit: viewModel.canSubmit,
          failedOriginal: viewModel.failedOriginal,
          strings: viewModel.strings,
          retryPrompt: viewModel.retryPrompt,
          onRetryChoice: { prompt, accepted in
            if accepted && holds && sessionMatches {
              viewModel.confirmRetry(prompt)
            } else {
              viewModel.cancelRetry(prompt)
            }
          },
          onDiscard: { id in
            guard holds else { return }
            viewModel.discardFailedOriginal(id)
          },
          onSend: { text in
            guard holds, sessionMatches else { return }
            viewModel.sendCurrentDraft(overrideText: text, lease: lease)
          },
          quotes: viewModel.quotes,
          onRemoveQuote: { viewModel.removeQuote(id: $0) },
          attachmentStore: viewModel.canSend ? attachments : nil,
          attachmentStrings: AttachmentStrings(isKorean: viewModel.strings.language == .ko)
        )
        .accessibilityIdentifier("commodoreLogComposer")
      } else if lease == nil, viewModel.composerLease != nil {
        Text(viewModel.strings.composerUnavailableHint)
          .fleetFont(.footnote)
          .foregroundStyle(.secondary)
          .multilineTextAlignment(.center)
          .frame(maxWidth: .infinity)
          .padding(.horizontal, 16)
          .padding(.vertical, 12)
          .accessibilityIdentifier("commodoreLogComposerUnavailable")
      }
    }
    .frame(maxWidth: 740)
    .frame(maxWidth: .infinity)
    .background(.bar)
    .onAppear {
      if lease == nil, sessionMatches { lease = viewModel.acquireComposerLease() }
    }
    .alert(
      viewModel.strings.clearHistoryConfirmTitle,
      isPresented: Binding(
        get: { holds && viewModel.isConfirmingClear(for: lease) },
        set: { if !$0 && viewModel.isConfirmingClear(for: lease) { viewModel.cancelClearHistory() } }
      )
    ) {
      Button(viewModel.strings.cancel, role: .cancel) { viewModel.cancelClearHistory() }
      Button(viewModel.strings.clearHistoryConfirmAction, role: .destructive) {
        guard holds, sessionMatches else { viewModel.cancelClearHistory(); return }
        viewModel.confirmClearHistory(lease: lease)
      }
    } message: {
      Text(viewModel.strings.clearHistoryConfirmMessage)
    }
    .onChange(of: viewModel.composerLease) { _, held in
      // Another composer let go while this one waited.
      if lease == nil, held == nil, sessionMatches { lease = viewModel.acquireComposerLease() }
    }
    .onDisappear {
      if let lease { viewModel.releaseComposerLease(lease) }
      lease = nil
    }
  }
}
