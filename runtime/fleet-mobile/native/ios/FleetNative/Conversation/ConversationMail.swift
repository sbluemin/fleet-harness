import SwiftUI

/// Mail between two Commodores. The chat leaves it out; this sheet is where it can still be read.
struct ConversationMail: Equatable, Sendable, Identifiable {
  let seq: Int
  let at: Double
  let peerId: String
  let peerName: String
  let incoming: Bool
  let text: String
  let failed: Bool
  let attachments: [AttachmentPreviewTarget]

  var id: Int { seq }

  /// Newest first. The copy of an attachment is kept only by the recipient.
  static func list(_ entries: [ConversationTranscriptEntry], ownerId: String) -> [ConversationMail] {
    entries.reversed().compactMap { entry in
      guard entry.kind == "sent" || entry.kind == "received" else { return nil }
      let incoming = entry.kind == "received"
      guard let peer = incoming ? entry.from : entry.to else { return nil }
      let keeper = incoming ? ownerId : peer.id
      return ConversationMail(
        seq: entry.seq, at: entry.at, peerId: peer.id, peerName: peer.alias, incoming: incoming, text: entry.text ?? "",
        failed: !incoming && entry.error != nil,
        attachments: entry.messageId.map { messageId in
          (entry.attachments ?? []).map { .commodore(commodoreId: keeper, messageId: messageId, attachmentId: $0.id) }
        } ?? []
      )
    }
  }
}

struct ConversationMailSheet: View {
  @ObservedObject var viewModel: CommodoreConversationViewModel
  let avatarBook: [String: MongleLook]
  let transport: (any AttachmentTransport)?
  let attachmentStrings: AttachmentStrings
  let onOpenCommodore: (@MainActor (String) -> Void)?
  @Environment(\.dismiss) private var dismiss

  private var strings: ConversationStrings { viewModel.strings }

  var body: some View {
    let mail = ConversationMail.list(viewModel.entries, ownerId: viewModel.scopeKey.commodoreId)
    NavigationStack {
      ScrollView {
        LazyVStack(alignment: .leading, spacing: FleetSpace.xl) {
          if mail.isEmpty {
            Text(strings.mailEmpty)
              .fleetText(.body).foregroundStyle(FleetPalette.secondary)
              .multilineTextAlignment(.center)
              .frame(maxWidth: .infinity).padding(.vertical, FleetSpace.touch)
          }
          ForEach(mail) { row($0) }
          if viewModel.hasMore {
            Button { viewModel.loadOlder() } label: {
              Text(viewModel.isLoadingOlder ? strings.loadingOlder : strings.loadOlder)
                .fleetText(.aux, weight: .medium).foregroundStyle(FleetPalette.secondary)
                .frame(maxWidth: .infinity, minHeight: FleetSpace.touch).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(viewModel.isLoadingOlder)
            .accessibilityIdentifier("conversationMailOlder")
          }
        }
        .padding(FleetSpace.screen)
      }
      .background(FleetPalette.canvas)
      .navigationTitle(strings.mailTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.close) { dismiss() }.accessibilityIdentifier("conversationMailClose")
        }
      }
    }
    .tint(FleetPalette.text)
    .accessibilityIdentifier("conversationMailSheet")
  }

  private func row(_ mail: ConversationMail) -> some View {
    VStack(alignment: .leading, spacing: FleetSpace.s) {
      HStack(spacing: FleetSpace.s) {
        ConversationReferenceMark(reference: .commodore(mail.peerId), avatarBook: avatarBook, size: 24).accessibilityHidden(true)
        Text(strings.mailHeading(name: mail.peerName, incoming: mail.incoming))
          .fleetText(.aux, weight: .medium).foregroundStyle(FleetPalette.text)
        Text(strings.clockTime(ms: mail.at)).fleetText(.aux).monospacedDigit().foregroundStyle(FleetPalette.secondary)
        Spacer(minLength: 0)
        if let onOpenCommodore {
          Button(strings.openLabel) { dismiss(); onOpenCommodore(mail.peerId) }
            .buttonStyle(.plain)
            .fleetText(.aux, weight: .medium).foregroundStyle(FleetPalette.secondary)
            .frame(minHeight: FleetSpace.touch).contentShape(Rectangle())
            .accessibilityLabel("\(strings.openLabel) \(mail.peerName)")
        }
      }
      if !mail.text.isEmpty {
        Text(verbatim: mail.text).fleetText(.body).foregroundStyle(FleetPalette.text).textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
      }
      if !mail.attachments.isEmpty {
        AttachmentMessageStripView(targets: mail.attachments, transport: transport, strings: attachmentStrings)
      }
      if mail.failed {
        Text(strings.mailFailed(name: mail.peerName)).fleetText(.aux).foregroundStyle(FleetPalette.coral)
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("conversationMail")
  }
}
