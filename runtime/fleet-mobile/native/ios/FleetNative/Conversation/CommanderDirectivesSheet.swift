import SwiftUI

/// What the Commodore told this objective's commander. The chat leaves it out; this sheet is where it can still be read.
struct CommanderDirectivesSheet: View {
  @ObservedObject var store: CommanderConversationStore
  let avatarBook: [String: MongleLook]
  @Environment(\.dismiss) private var dismiss

  private var shared: ConversationStrings { ConversationStrings(language: store.strings.isKorean ? .ko : .en) }

  var body: some View {
    NavigationStack {
      ScrollView {
        LazyVStack(alignment: .leading, spacing: FleetSpace.xl) {
          ForEach(store.directives.reversed()) { entry in
            if case .message(let message) = entry.body { row(entry, message) }
          }
          if store.isTruncated {
            Text(store.strings.truncated).fleetText(.aux).foregroundStyle(FleetPalette.secondary)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(FleetSpace.screen)
      }
      .background(FleetPalette.canvas)
      .navigationTitle(store.strings.directives)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(shared.close) { dismiss() }.accessibilityIdentifier("commanderDirectivesClose")
        }
      }
    }
    .tint(FleetPalette.text)
    .accessibilityIdentifier("commanderDirectivesSheet")
  }

  private func row(_ entry: CommanderEntry, _ message: CommanderMessage) -> some View {
    VStack(alignment: .leading, spacing: FleetSpace.s) {
      HStack(spacing: FleetSpace.s) {
        CommanderSpeakerMark(speaker: .commodore, objective: store.objective, avatarBook: avatarBook, size: 24).accessibilityHidden(true)
        Text(store.strings.commodore).fleetText(.aux, weight: .medium).foregroundStyle(FleetPalette.text)
        if let at = entry.at {
          Text(shared.clockTime(ms: at)).fleetText(.aux).monospacedDigit().foregroundStyle(FleetPalette.secondary)
        }
      }
      ConversationQuoteList(quotes: message.quotes, strings: shared, ink: FleetPalette.text)
      if !message.text.isEmpty {
        Text(verbatim: message.text).fleetText(.body).foregroundStyle(FleetPalette.text).textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
      }
      if !message.attachmentIds.isEmpty {
        AttachmentMessageStripView(targets: message.attachmentIds.map { .agent(attachmentId: $0) }, transport: store.session,
                                   strings: AttachmentStrings(isKorean: store.strings.isKorean))
      }
    }
    .accessibilityElement(children: .contain)
  }
}
