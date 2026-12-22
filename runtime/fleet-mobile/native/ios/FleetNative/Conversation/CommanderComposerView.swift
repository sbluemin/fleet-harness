import SwiftUI

/// The shared inline `@` editor and deck, addressed to one objective's commander, members or everyone.
struct CommanderComposerView: View {
  @ObservedObject var store: CommanderConversationStore
  @ObservedObject var attachments: AttachmentComposerStore
  @ObservedObject var host: ConversationHostContext
  @ObservedObject var editor: ReferenceEditorState
  let accent: ConversationAccent
  let avatarBook: [String: MongleLook]
  let deckSpace: CGFloat
  let requestCompaction: () -> Void

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.fleetFontScale) private var fontScale
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @State private var pickingImage = false
  @State private var confirmsStopAll = false

  private var strings: CommanderChatStrings { store.strings }
  private var shared: ConversationStrings { ConversationStrings(language: strings.isKorean ? .ko : .en) }
  private var fontSize: CGFloat { fontScale.preferredFont(for: .body, dynamicTypeSize: dynamicTypeSize).pointSize }
  private var chips: [ComposerCandidate] { Array(store.document.chips.values) }

  private var placeholder: String {
    store.commanderOnly || store.objective.members.isEmpty ? strings.placeholder(to: strings.commander) : strings.placeholder
  }

  /// One place: it stops the work until there is something to send.
  private var showsStop: Bool { !store.working.isEmpty && !store.hasContent && !store.isSending }

  private func submit() {
    if let final = editor.finalizeForSend() { store.document = final }
    // Typed out and sent, the command would otherwise skip its confirmation.
    if store.quotes.isEmpty, store.draft.text.lowercased() == "/compact", store.draft.recipient != .commodore {
      if store.compactableCount > 0 { store.document = ComposerDocument() }
      requestCompaction()
      return
    }
    store.send()
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      ConversationQuoteTray(quotes: store.quotes, strings: shared, save: {
        store.quotes.editQuote(id: $0, kind: $1, note: $2)
      }, remove: { id in store.quotes.removeAll { $0.id == id } })
      AttachmentDraftStripView(store: attachments, strings: AttachmentStrings(isKorean: strings.isKorean))
      capsule
    }
    .overlay(alignment: .top) { deck.alignmentGuide(.top) { $0[.bottom] } }
    .padding(.horizontal, 16)
    .padding(.top, 2)
    .padding(.bottom, 6)
    .modifier(AttachmentPhotoPicker(isPresented: $pickingImage, store: attachments, strings: AttachmentStrings(isKorean: strings.isKorean)))
    .alert(strings.stopAllQuestion(store.working.count), isPresented: $confirmsStopAll) {
      Button(strings.cancel, role: .cancel) {}
      Button(strings.stopAll, role: .destructive) { store.stopEveryone() }
    }
  }

  private var capsule: some View {
    HStack(alignment: .bottom, spacing: 0) {
      addMenu
      ReferenceTextView(
        document: $store.document, state: editor, candidates: chips,
        avatar: { id in AnyView(CommanderChipMark(id: id, chips: chips, objective: store.objective, avatarBook: avatarBook, size: 16)) },
        fontSize: fontSize, identifier: "commanderComposerInput", label: strings.composerLabel, onSend: submit
      )
      .frame(maxWidth: .infinity, minHeight: 44)
      .overlay(alignment: .leading) {
        if store.document.text.isEmpty {
          Text(placeholder)
            .font(.system(size: fontSize))
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(1).minimumScaleFactor(0.78)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
      }
      if showsStop { stopControl } else { sendButton }
    }
    .padding(.leading, 4)
    .padding(.trailing, 2)
    .padding(.vertical, 2)
    .background(FleetPalette.capsule.opacity(colorScheme == .dark ? 0.92 : 0.94), in: RoundedRectangle(cornerRadius: 24, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous).strokeBorder(FleetPalette.capsuleRim, lineWidth: 1))
  }

  private var addMenu: some View {
    Menu {
      Button { pickingImage = true } label: { Label(shared.attachImage, systemImage: "photo") }
        .disabled(!attachments.canAddMore || store.isSending)
      Button {
        if let text = UIPasteboard.general.string, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
          store.quotes.attach(ConversationQuote(excerpt: text, sourceLabel: shared.clipboardLabel))
        } else {
          store.notice = .init(text: shared.nothingCopied, isError: true)
        }
      } label: { Label(shared.attachQuote, systemImage: "text.quote") }
      Button { editor.startReference() } label: { Label(strings.pickRecipient, systemImage: "at") }
      Divider()
      Button(action: requestCompaction) {
        Label(store.compactableCount > 0 ? strings.compact : strings.compactNone, systemImage: "arrow.down.right.and.arrow.up.left")
      }
      .disabled(store.compactableCount == 0 || store.isCompacting)
    } label: {
      Image(systemName: "plus")
        .font(.system(size: 18, weight: .medium))
        .foregroundStyle(FleetPalette.text)
        .frame(width: 44, height: 44)
        .contentShape(Rectangle())
    }
    .accessibilityLabel(shared.composerMenuLabel)
    .accessibilityIdentifier("commanderComposerMenu")
  }

  private func roundButton(_ symbol: String, size: CGFloat, busy: Bool) -> some View {
    ZStack {
      Circle().fill(accent.button).frame(width: 34, height: 34)
      if busy { ProgressView().controlSize(.small).tint(accent.icon) }
      else { Image(systemName: symbol).font(.system(size: size, weight: .semibold)).foregroundStyle(accent.icon) }
    }
    .frame(minWidth: 44, minHeight: 44)
    .contentShape(Rectangle())
  }

  @ViewBuilder
  private var stopControl: some View {
    let working = store.working
    if working.count == 1, let only = working.first {
      Button { store.stop(only.id) } label: { roundButton("stop.fill", size: 13, busy: store.isStopping) }
        .buttonStyle(.plain)
        .disabled(store.isStopping)
        .accessibilityLabel(strings.stopOne(only.name))
        .accessibilityIdentifier("commanderStopButton")
    } else {
      Menu {
        ForEach(working) { participant in
          Button { store.stop(participant.id) } label: { Label(strings.stopOne(participant.name), systemImage: "stop") }
        }
        Divider()
        Button(role: .destructive) { confirmsStopAll = true } label: { Label(strings.stopAll, systemImage: "stop.fill") }
      } label: { roundButton("stop.fill", size: 13, busy: store.isStopping) }
        .disabled(store.isStopping)
        .accessibilityLabel(strings.stop)
        .accessibilityIdentifier("commanderStopMenu")
    }
  }

  private var sendButton: some View {
    Button(action: submit) {
      roundButton("arrow.up", size: 15, busy: store.isSending).opacity(store.canSend || store.isSending ? 1 : 0.5)
    }
    .buttonStyle(.plain)
    .disabled(!store.canSend)
    .accessibilityLabel(shared.sendButtonLabel)
    .accessibilityIdentifier("commanderSendButton")
  }

  // MARK: Deck

  @ViewBuilder
  private var deck: some View {
    if let token = editor.token {
      let sections = (token.isCommand ? commands(token.query) : recipients(token.query)).filter { !$0.items.isEmpty }
      Group {
        if !sections.isEmpty {
          ComposerDeckView(sections: sections, maxHeight: min(248, max(100, deckSpace)))
            .accessibilityIdentifier(token.isCommand ? "commanderCommandDeck" : "commanderReferenceDeck")
            .padding(.bottom, 6)
            .background(alignment: .bottom) { ConversationCanvas.color.frame(height: 24) }
        }
      }
      .onAppear { host.loadCatalog() }
    }
  }

  private func symbol(_ name: String) -> AnyView {
    AnyView(Image(systemName: name).font(.system(size: 15, weight: .medium)).frame(width: 28, height: 28))
  }

  /// Desktop-only computer use and browser tabs are left out: a phone has neither.
  private func recipients(_ query: String) -> [ComposerDeckSection] {
    func matches(_ words: String...) -> Bool {
      query.isEmpty || words.contains { $0.localizedCaseInsensitiveContains(query) }
    }
    func row(_ recipient: CommanderRecipient, detail: String, enabled: Bool = true) -> ComposerDeckItem {
      let name = store.name(of: recipient)
      return ComposerDeckItem(
        id: "commanderRecipient:" + recipient.chipId, label: name, detail: detail, enabled: enabled,
        checked: store.document.recipientChips.contains { $0.recipient == recipient },
        icon: AnyView(CommanderRecipientMark(recipient: recipient, objective: store.objective, avatarBook: avatarBook, size: 28))
      ) { editor.select(ComposerCandidate(id: recipient.chipId, name: name, label: name)) }
    }
    var people: [ComposerDeckItem] = []
    if matches(strings.commander, "commander") {
      people.append(row(.commander, detail: strings.activity(store.participants.first?.activity)))
    }
    if !store.commanderOnly {
      for participant in store.participants where participant.member != nil && matches(participant.name) {
        people.append(row(.member(participant.id), detail: strings.activity(participant.hasSession ? participant.activity ?? "ended" : nil),
                          enabled: participant.hasSession))
      }
      if store.participants.count > 1, matches(strings.everyone, "everyone", "all") {
        people.append(row(.everyone, detail: strings.everyoneDetail))
      }
    }
    let outside = matches(strings.commodore, "commodore") ? [row(.commodore, detail: strings.commodoreDetail)] : []
    let add = matches(shared.attachImage, "image photo") ? [
      ComposerDeckItem(id: "commanderDeckAttachImage", label: shared.attachImage, detail: shared.attachImageDetail,
                       enabled: attachments.canAddMore && !store.isSending, icon: symbol("photo")) {
        editor.consumeToken()
        pickingImage = true
      },
    ] : []
    let plugins = host.plugins.filter { matches($0.name, $0.id) }.map { plugin in
      let reference = ComposerReference.plugin(plugin.id)
      return ComposerDeckItem(
        id: "referenceCandidate:" + reference.key, label: plugin.name, detail: plugin.source,
        value: store.document.ids.contains(reference.key) ? shared.deckTaken : nil, enabled: store.document.canInsert(reference),
        icon: AnyView(ConversationReferenceMark(reference: reference, avatarBook: avatarBook, size: 28))
      ) { editor.select(ComposerCandidate(reference, title: plugin.name)) }
    }
    return [
      ComposerDeckSection(id: "people", title: strings.deckObjective, items: people),
      ComposerDeckSection(id: "outside", title: strings.deckOutside, items: outside),
      ComposerDeckSection(id: "add", title: shared.deckAdd, items: add),
      ComposerDeckSection(id: "plugins", title: shared.deckPlugins, items: plugins),
    ]
  }

  private func commands(_ query: String) -> [ComposerDeckSection] {
    guard query.isEmpty || "compact".hasPrefix(query.lowercased()) else { return [] }
    let count = store.compactableCount
    return [ComposerDeckSection(id: "commands", title: shared.deckCommands, items: [
      ComposerDeckItem(id: "command:compact", label: "/compact", detail: count > 0 ? strings.compact : strings.compactNone,
                       enabled: count > 0 && !store.isCompacting, icon: symbol("arrow.down.right.and.arrow.up.left")) {
        editor.consumeToken()
        requestCompaction()
      },
    ])]
  }
}

/// The face of whoever a message goes to.
struct CommanderRecipientMark: View {
  let recipient: CommanderRecipient
  let objective: ObjectiveItem
  let avatarBook: [String: MongleLook]
  let size: CGFloat

  var body: some View {
    switch recipient {
    case .commander: CommanderSpeakerMark(speaker: .participant(objective.id), objective: objective, avatarBook: avatarBook, size: size)
    case .member(let id): CommanderSpeakerMark(speaker: .participant(id), objective: objective, avatarBook: avatarBook, size: size)
    case .commodore: CommanderSpeakerMark(speaker: .commodore, objective: objective, avatarBook: avatarBook, size: size)
    case .everyone:
      let small = size * 0.66
      ZStack {
        if let member = objective.members.first {
          CommanderSpeakerMark(speaker: .participant(member.id), objective: objective, avatarBook: avatarBook, size: small)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
        }
        CommanderSpeakerMark(speaker: .participant(objective.id), objective: objective, avatarBook: avatarBook, size: small)
          .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      }
      .frame(width: size, height: size)
    }
  }
}

private struct CommanderChipMark: View {
  let id: String
  let chips: [ComposerCandidate]
  let objective: ObjectiveItem
  let avatarBook: [String: MongleLook]
  let size: CGFloat

  var body: some View {
    if let recipient = CommanderRecipient(chipId: id) {
      CommanderRecipientMark(recipient: recipient, objective: objective, avatarBook: avatarBook, size: size)
    } else {
      ConversationReferenceMark(reference: chips.first { $0.id == id }?.reference, avatarBook: avatarBook, size: size)
    }
  }
}

/// The same portraits the objective's member list draws.
struct CommanderSpeakerMark: View {
  let speaker: CommanderSpeaker
  let objective: ObjectiveItem
  let avatarBook: [String: MongleLook]
  var size: CGFloat = 26

  var body: some View {
    switch speaker {
    case .participant(let id):
      if let member = objective.members.first(where: { $0.id == id }) {
        MongleAvatarView(input: ObjectiveAvatarResolver.memberInput(for: member, objectiveDone: objective.isDone, book: avatarBook, size: size))
      } else {
        MongleAvatarView(input: ObjectiveAvatarResolver.commanderInput(for: objective, book: avatarBook, size: size))
      }
    case .commodore:
      TaskForceMemberAvatar(commodoreId: objective.commodoreId, avatarBook: avatarBook, size: size)
    case .human, .named:
      Image(systemName: "person.crop.circle.fill").font(.system(size: size * 0.9)).foregroundStyle(FleetPalette.tertiary)
        .frame(width: size, height: size)
    }
  }
}
