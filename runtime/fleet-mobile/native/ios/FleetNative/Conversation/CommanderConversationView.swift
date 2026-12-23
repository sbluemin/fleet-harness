import SwiftUI

/// Where a commander chat was entered from: a member's row addresses that member, and a waiting question opens itself.
/// It keeps the login and the objective it was opened with, so a passing board reload does not take the chat away.
struct CommanderChatEntry: Hashable, Identifiable {
  let session: ConsoleSessionHandle
  let objective: ObjectiveItem
  var memberId: String? = nil
  var opensQuestionOf: String? = nil

  var id: String { [session.sessionKey, objective.id, memberId ?? "", opensQuestionOf ?? ""].joined(separator: "|") }
  static func == (a: Self, b: Self) -> Bool { a.id == b.id }
  func hash(into hasher: inout Hasher) { hasher.combine(id) }
}

/// One objective's commander and members. Pushed on the stack it was opened from, so going back returns there.
struct CommanderConversationView: View {
  let entry: CommanderChatEntry
  let avatarBook: [String: MongleLook]
  /// Opens the objective's own screen, where that is not the screen behind this one.
  var onOpenObjective: (() -> Void)? = nil

  @StateObject private var store: CommanderConversationStore
  @StateObject private var host: ConversationHostContext
  @State private var editor: ReferenceEditorState
  @State private var selectedAskId: String?
  @State private var isAskOpen = false
  @State private var askDrafts: [String: CommanderAskDraft] = [:]
  @State private var awaitsQuestion: Bool
  @State private var following = true
  @State private var showsJump = false
  @State private var viewport: CGFloat = 0
  // Held without observing it: every scrolled point would redraw the screen.
  @State private var page = PageFrame()
  @State private var totalHeight: CGFloat = 0
  @State private var confirmsCompaction = false
  @State private var isVisible = false
  @State private var addressed = false

  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.horizontalSizeClass) private var horizontalSizeClass

  private static let bottomId = "commander-bottom"
  private static let space = "commanderScroll"

  init(entry: CommanderChatEntry, avatarBook: [String: MongleLook], isKorean: Bool, onOpenObjective: (() -> Void)? = nil) {
    let session = entry.session, objective = entry.objective
    self.entry = entry
    self.avatarBook = avatarBook
    self.onOpenObjective = onOpenObjective
    _store = StateObject(wrappedValue: CommanderConversationStore(
      session: session, objective: objective, strings: CommanderChatStrings(isKorean: isKorean)))
    _host = StateObject(wrappedValue: ConversationHostContext(session: session, commodoreId: objective.commodoreId))
    _awaitsQuestion = State(initialValue: entry.opensQuestionOf != nil)
    let scope = CommanderConversationStore.scope(session: session, objective: objective)
    _editor = State(wrappedValue: {
      let editor = ReferenceEditorState()
      editor.allowsCommands = true
      editor.selection = ConversationMemoryStore.shared.selection(for: scope)
      editor.onSelectionChange = { ConversationMemoryStore.shared.setSelection($0, for: scope) }
      return editor
    }())
  }

  private var strings: CommanderChatStrings { store.strings }
  private var shared: ConversationStrings { ConversationStrings(language: strings.isKorean ? .ko : .en) }
  private var accent: ConversationAccent {
    ConversationAccent(tone: avatarBook["objective:" + store.objective.id]?.tone, dark: colorScheme == .dark)
  }
  private var columnWidth: CGFloat { horizontalSizeClass == .regular ? 740 : .infinity }
  private var shownAsk: CommanderPendingAsk? { store.pendingAsks.first { $0.id == selectedAskId } ?? store.pendingAsks.first }
  private var openAsk: CommanderPendingAsk? { isAskOpen ? shownAsk : nil }
  private var motion: Animation { reduceMotion ? .easeOut(duration: 0.06) : .easeInOut(duration: 0.18) }

  var body: some View {
    ScrollViewReader { proxy in
      timeline(proxy)
        .overlay(alignment: .bottomTrailing) {
          if showsJump, openAsk == nil {
            DeckHidden(editor: editor) { jump(proxy) }.padding(.trailing, 16).padding(.bottom, 12)
          }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { dock }
        .overlay(alignment: .top) { if store.isReconnecting { reconnecting } }
        .background(ConversationCanvas.color.ignoresSafeArea())
        .onChange(of: store.rows.last) { _, _ in if following { scrollToEnd(proxy) } }
        .onChange(of: viewport) { _, _ in if following { scrollToEnd(proxy) } }
        .onChange(of: store.sentCount) { _, _ in
          following = true
          scrollToEnd(proxy)
        }
    }
    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { totalHeight = $0 }
    .navigationTitle(strings.title)
    .navigationBarTitleDisplayMode(.inline)
    .toolbar { header }
    .tint(FleetPalette.text)
    .modifier(ContextCompactionConfirmation(isPresented: $confirmsCompaction, count: store.compactableCount, strings: strings) {
      store.compact()
    })
    .onAppear {
      isVisible = true
      if !addressed, let memberId = entry.memberId {
        addressed = true
        store.address(.member(memberId))
      }
      sync()
    }
    .onDisappear {
      isVisible = false
      sync()
    }
    .onChange(of: scenePhase) { _, _ in sync() }
    .onChange(of: store.pendingAsks, initial: true) { _, asks in
      // The next one may take its place, but only the person opens it.
      if isAskOpen, !asks.contains(where: { $0.id == selectedAskId }) { withAnimation(motion) { isAskOpen = false } }
      // Only arriving to answer opens it; one that turns up later waits as a line.
      if awaitsQuestion, let ask = asks.first(where: { $0.participantId == entry.opensQuestionOf }) {
        awaitsQuestion = false
        selectedAskId = ask.id
        isAskOpen = true
      }
    }
    .task {
      try? await Task.sleep(for: .seconds(10))
      awaitsQuestion = false
    }
    .accessibilityIdentifier("commanderConversation")
  }

  private func sync() { store.setActive(isVisible && scenePhase != .background) }

  // MARK: Header

  @ToolbarContentBuilder
  private var header: some ToolbarContent {
    ToolbarItem(placement: .principal) {
      HStack(spacing: 6) {
        CommanderSpeakerMark(speaker: .participant(store.objective.id), objective: store.objective, avatarBook: avatarBook, size: 24)
          .accessibilityHidden(true)
        SwarmTitleView(
          store.objective.title,
          mode: store.objective.executionMode,
          textStyle: .subheadline,
          prefix: "\(strings.commander) · "
        )
          .fleetFont(.subheadline, weight: .semibold)
          .foregroundStyle(FleetPalette.text)
          .lineLimit(1)
          .truncationMode(.tail)
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(
        (store.objective.isSwarm ? "\(SwarmGlyphStrings.accessibilityLabel(isKorean: strings.isKorean)), " : "")
          + "\(strings.title), \(store.objective.title)"
      )
      .accessibilityAddTraits(.isHeader)
      .accessibilityIdentifier("commanderConversationTitle")
    }
    if let onOpenObjective {
      ToolbarItem(placement: .topBarTrailing) {
        Button(action: onOpenObjective) { Image(systemName: "scope").foregroundStyle(FleetPalette.text) }
          .accessibilityLabel(strings.openObjective)
          .accessibilityIdentifier("commanderOpenObjective")
      }
    }
  }

  // MARK: Timeline

  private struct Frame: Equatable { let top: CGFloat; let bottom: CGFloat }
  private final class PageFrame { var value: Frame? }

  private func timeline(_ proxy: ScrollViewProxy) -> some View {
    ScrollView {
      LazyVStack(spacing: 14) {
        if store.rows.isEmpty {
          empty
        } else {
          if store.isTruncated { note(strings.truncated) }
          ForEach(store.rows) { row in
            VStack(spacing: 8) {
              if let divider = row.divider {
                Text(divider).fleetFont(.caption1).monospacedDigit().foregroundStyle(FleetPalette.secondary)
                  .padding(.top, 4).accessibilityAddTraits(.isHeader)
              }
              CommanderTimelineRowView(row: row, store: store, accent: accent, avatarBook: avatarBook, shared: shared,
                                       ports: ports(for: row.entry), names: store.participants.map(\.name),
                                       isWaiting: isWaiting(row.entry), openAsk: { open(row.entry) })
                .equatable()
            }
            .id(row.id)
          }
          if store.isResting, openAsk == nil { note(strings.resting) }
        }
        Color.clear.frame(height: 14).id(Self.bottomId)
      }
      .frame(maxWidth: columnWidth)
      .frame(maxWidth: .infinity)
      .padding(.horizontal, 16)
      .padding(.top, 10)
      .onGeometryChange(for: Frame.self) {
        let frame = $0.frame(in: .named(Self.space))
        return Frame(top: frame.minY, bottom: frame.maxY)
      } action: { new in
        let old = page.value ?? new
        page.value = new
        moved(from: old, to: new)
      }
    }
    .coordinateSpace(name: Self.space)
    .scrollDismissesKeyboard(.interactively)
    .defaultScrollAnchor(.bottom)
    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { viewport = $0 }
  }

  /// Growing content is not scrolling: only a downward drag of the page stops following the newest line.
  private func moved(from old: Frame, to new: Frame) {
    let distance = new.bottom - viewport
    if distance <= 48 { if !following { following = true } }
    else if new.top > old.top + 0.5, following { following = false }
    let jump = !following && distance > 48
    if jump != showsJump { withAnimation(motion) { showsJump = jump } }
  }

  private func scrollToEnd(_ proxy: ScrollViewProxy) { proxy.scrollTo(Self.bottomId, anchor: .bottom) }

  private func jump(_ proxy: ScrollViewProxy) -> some View {
    Button {
      following = true
      withAnimation(motion) { scrollToEnd(proxy) }
    } label: {
      Image(systemName: "chevron.down").font(.system(size: 13, weight: .semibold)).foregroundStyle(FleetPalette.text)
        .padding(12).background(.regularMaterial, in: Circle())
        .frame(minWidth: 44, minHeight: 44)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(shared.jumpToBottomLabel)
    .accessibilityIdentifier("commanderJumpToBottom")
  }

  private var empty: some View {
    VStack(spacing: 10) {
      if store.isLoading { ProgressView() }
      Text(store.isLoading ? strings.loading : store.isResting ? strings.resting : strings.empty)
        .fleetFont(.footnote).foregroundStyle(FleetPalette.secondary).multilineTextAlignment(.center)
    }
    .frame(maxWidth: .infinity)
    .padding(.horizontal, 24)
    .padding(.vertical, 48)
    .accessibilityIdentifier("commanderConversationEmpty")
  }

  private func note(_ text: String) -> some View {
    Text(text).fleetFont(.caption1).foregroundStyle(FleetPalette.secondary).multilineTextAlignment(.center)
      .frame(maxWidth: .infinity).padding(.horizontal, 12)
  }

  private var reconnecting: some View {
    HStack(spacing: 6) {
      ProgressView().controlSize(.mini)
      Text(shared.reconnectingBanner).fleetFont(.caption1, weight: .medium).lineLimit(1)
    }
    .foregroundStyle(FleetPalette.text)
    .padding(.horizontal, 12).padding(.vertical, 6)
    .background(.ultraThinMaterial, in: Capsule())
    .padding(.top, 8)
    .accessibilityElement(children: .combine)
  }

  private func ports(for entry: CommanderEntry) -> OpenUIPorts {
    let objectiveId = store.objective.id, missions = store.objective.missions.count
    let open = onOpenObjective
    let canOpen: (String) -> Bool = {
      open != nil && ConversationOpenUIRouting.commanderAccepts($0, objectiveId: objectiveId, missionCount: missions)
    }
    let canReply = store.canWrite && !store.isSending
    // A member's button cannot be answered once its missions are closed.
    let reachable = entry.owner == objectiveId || !store.commanderOnly
    return OpenUIPorts(
      send: canReply && reachable ? { [store] in store.sendReply($0, to: entry.owner) } : nil,
      draft: store.canWrite ? { [store, editor] in store.fillDraft($0); editor.focusAtEnd() } : nil,
      canOpen: canOpen, open: { if canOpen($0) { open?() } },
      imageLoader: store.session.markdownImageLoader
    )
  }

  // MARK: Dock

  private var dock: some View {
    VStack(spacing: 0) {
      if let notice = store.notice { noticeLine(notice) }
      if !store.working.isEmpty, openAsk == nil {
        DeckHidden(editor: editor) {
          ConversationWorkingCapsule(name: store.working.map(\.name).joined(separator: ", "),
                                     step: store.working.count == 1 ? shared.stepLabel(store.step) : nil, strings: shared,
                                     label: strings.working(store.working.map(\.name)))
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16).padding(.top, 6).padding(.bottom, 2)
        }
      }
      if let shown = shownAsk, let index = store.pendingAsks.firstIndex(of: shown) {
        ConversationDecisionLine(
          kind: shown.ask.isPlan ? strings.planReview : strings.question, summary: summary(shown),
          index: index, count: store.pendingAsks.count, isOpen: isAskOpen, stepDisabled: store.isAnswering,
          strings: shared,
          onStep: { step in
            let count = store.pendingAsks.count
            selectedAskId = store.pendingAsks[(index + step + count) % count].id
          },
          onToggle: { toggle(shown) }
        ) { EmptyView() }
        .padding(.horizontal, 16).padding(.top, 6).padding(.bottom, 4)
      }
      if let ask = openAsk {
        CommanderAskCard(
          pending: ask, speaker: store.name(of: ask.participantId), strings: strings, isBusy: store.isAnswering,
          maxBodyHeight: max(72, totalHeight - (ask.ask.isPlan ? 240 : 190)),
          ports: OpenUIPorts(imageLoader: store.session.markdownImageLoader),
          draft: Binding(get: { askDrafts[ask.id] ?? CommanderAskDraft() }, set: { askDrafts[ask.id] = $0 })
        ) { choice in
          let error = await store.answer(ask, choice)
          if error == nil { askDrafts[ask.id] = nil }
          return error
        }
        .id(ask.id)
        .padding(.horizontal, 16).padding(.bottom, 6)
        .transition(.opacity)
      } else if store.canWrite {
        CommanderComposerView(store: store, attachments: store.attachments, host: host, editor: editor, accent: accent,
                              avatarBook: avatarBook, deckSpace: viewport) { confirmsCompaction = true }
      } else {
        note(strings.readOnly).padding(.vertical, 12)
      }
    }
    .frame(maxWidth: columnWidth)
    .frame(maxWidth: .infinity)
    .background {
      MobileHomeBottomVeil(color: ConversationCanvas.color).padding(.top, -MobileHomeBottomVeil.fadeHeight)
    }
  }

  private func noticeLine(_ notice: CommanderConversationStore.Notice) -> some View {
    HStack(alignment: .top, spacing: 8) {
      Image(systemName: notice.isError ? "exclamationmark.circle.fill" : "checkmark.circle.fill")
        .foregroundStyle(notice.isError ? FleetPalette.coral : FleetPalette.secondary)
        .accessibilityHidden(true)
      Text(notice.text).foregroundStyle(FleetPalette.text)
        .frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
      Button { store.notice = nil } label: {
        Image(systemName: "xmark").font(.system(size: 11, weight: .semibold)).foregroundStyle(FleetPalette.secondary)
          .frame(width: 32, height: 28).contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(shared.close)
    }
    .fleetFont(.footnote)
    .padding(.horizontal, 20).padding(.vertical, 6)
    .accessibilityIdentifier("commanderNotice")
  }

  private func summary(_ pending: CommanderPendingAsk) -> String {
    let text = pending.ask.isPlan ? pending.ask.plan : pending.ask.questions.first?.question ?? ""
    let line = text.split(separator: "\n").lazy.map { $0.trimmingCharacters(in: CharacterSet(charactersIn: "# *-").union(.whitespaces)) }
      .first { !$0.isEmpty } ?? ""
    return "\(store.name(of: pending.participantId)) · \(line)"
  }

  private func toggle(_ ask: CommanderPendingAsk) {
    editor.dismiss()
    selectedAskId = ask.id
    withAnimation(motion) { isAskOpen.toggle() }
  }

  private func pending(_ entry: CommanderEntry) -> CommanderPendingAsk? {
    guard case .ask(let ask) = entry.body else { return nil }
    return store.pendingAsks.first { $0.participantId == entry.owner && $0.ask.id == ask.id }
  }

  private func isWaiting(_ entry: CommanderEntry) -> Bool { pending(entry) != nil }

  private func open(_ entry: CommanderEntry) {
    guard let pending = pending(entry) else { return }
    selectedAskId = pending.id
    withAnimation(motion) { isAskOpen = true }
  }
}

private struct CommanderTimelineRowView: View, Equatable {
  let row: CommanderTimelineRow
  let store: CommanderConversationStore
  let accent: ConversationAccent
  let avatarBook: [String: MongleLook]
  let shared: ConversationStrings
  let ports: OpenUIPorts
  let names: [String]
  let isWaiting: Bool
  let openAsk: () -> Void

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.fleetFontScale) private var fontScale
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  // A streaming line must not redraw the hundreds above it. Reading a stale port is safe: every port re-checks.
  nonisolated static func == (a: Self, b: Self) -> Bool {
    a.row == b.row && a.names == b.names && a.isWaiting == b.isWaiting && a.avatarBook == b.avatarBook && a.accent.bubble == b.accent.bubble
      && (a.ports.send == nil) == (b.ports.send == nil)
  }

  private var strings: CommanderChatStrings { store.strings }
  private var entry: CommanderEntry { row.entry }
  private var attachmentStrings: AttachmentStrings { AttachmentStrings(isKorean: strings.isKorean) }
  private var fontSize: CGFloat { fontScale.preferredFont(for: .callout, dynamicTypeSize: dynamicTypeSize).pointSize }
  private var time: String { entry.at.map(shared.clockTime(ms:)) ?? "" }
  private var radius: CGFloat { colorScheme == .dark ? 22 : 18 }

  private var speaker: String {
    switch entry.speaker {
    case .human: return strings.you
    case .commodore: return strings.commodore
    case .participant(let id): return store.name(of: id)
    case .named(let title): return title.isEmpty ? strings.someone : title
    }
  }

  var body: some View {
    switch entry.body {
    case .message(let message):
      if entry.speaker == .human { human(message) } else { agent(message) }
    case .relay(let to, let text, let failed):
      ConversationRelayCard(
        relay: ConversationRelay(peer: .commander(objectiveId: entry.owner, title: speaker), incoming: true, isConsult: false,
                                 text: text, failed: failed),
        title: strings.relay(from: speaker, to: store.name(of: to)),
        portrait: AnyView(CommanderSpeakerMark(speaker: entry.speaker, objective: store.objective, avatarBook: avatarBook, size: 28)),
        time: time, avatarBook: avatarBook, strings: shared, transport: nil, attachmentStrings: attachmentStrings,
        onOpenCommodore: nil, onOpenObjective: nil)
    case .ask(let ask): askRecord(ask)
    case .notice(let text): line(text, color: FleetPalette.secondary, limit: 6)
    case .failure(let code): line(strings.failure(name: speaker, code: code), color: FleetPalette.warn)
    case .command(let name, let state, let trigger):
      line("\(speaker) · " + strings.command(name: name, state: state, trigger: trigger),
           color: state == .failed ? FleetPalette.warn : FleetPalette.secondary)
    }
  }

  private func line(_ text: String, color: Color, limit: Int? = nil) -> some View {
    Text(verbatim: text).fleetFont(.caption1).foregroundStyle(color).multilineTextAlignment(.center).lineLimit(limit)
      .frame(maxWidth: .infinity).padding(.horizontal, 12).padding(.vertical, 2)
  }

  @ViewBuilder
  private func askRecord(_ ask: AgentChatAsk) -> some View {
    let answers: [ConversationAskAnswer] = {
      if !ask.answers.isEmpty { return ask.answers.map { ConversationAskAnswer(question: $0.header, selected: [], text: $0.value) } }
      guard let outcome = ask.outcome else { return [] }
      return [ConversationAskAnswer(question: ask.isPlan ? strings.planReview : strings.question, selected: [], text: strings.outcome(outcome))]
    }()
    let questions = ask.isPlan
      ? [ConversationAskQuestion(text: strings.planReview, options: [], multiSelect: false)]
      : ask.questions.map { ConversationAskQuestion(text: $0.question, options: $0.options.map(\.label), multiSelect: $0.multiSelect) }
    let card = ConversationQuestionCard(
      record: ConversationQuestionRecord(reason: nil, objectiveId: nil, objectiveTitle: speaker, questions: questions, answers: answers,
                                         state: isWaiting ? "open" : ask.outcome == "answered" ? "answered" : nil),
      time: time, strings: shared, onOpenObjective: nil)
    if isWaiting { Button(action: openAsk) { card }.buttonStyle(.plain).accessibilityHint(strings.answerInChat) } else { card }
  }

  private func agent(_ message: CommanderMessage) -> some View {
    HStack(alignment: .top, spacing: 8) {
      CommanderSpeakerMark(speaker: entry.speaker, objective: store.objective, avatarBook: avatarBook, size: 26)
        .padding(.top, 1).accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 5) {
        HStack(spacing: 6) {
          Text(verbatim: speaker).fleetFont(.caption1, weight: .semibold).foregroundStyle(FleetPalette.text).lineLimit(1)
          Text(time).fleetFont(.caption2).monospacedDigit().foregroundStyle(FleetPalette.secondary).fixedSize()
        }
        if !message.text.isEmpty {
          VStack(alignment: .leading, spacing: 8) {
            FleetMessageBodyView(raw: message.text, isStreaming: message.isStreaming, openui: true, isKorean: strings.isKorean,
                                 fontSize: fontSize, foreground: FleetPalette.text, ports: ports)
            if message.isStreaming {
              HStack(spacing: 4) {
                Circle().fill(FleetPalette.aurora.opacity(0.7)).frame(width: 6, height: 6)
                Text(shared.writingLabel).fleetFont(.caption2).foregroundStyle(FleetPalette.secondary)
              }
            }
          }
          .padding(.horizontal, 14).padding(.vertical, 11)
          .background(FleetPalette.agentBubble, in: RoundedRectangle(cornerRadius: radius))
          .contextMenu { copy(message.text) }
        }
        if !message.media.isEmpty {
          ConversationMediaCard(commodoreId: store.objective.commodoreId, sessionId: entry.owner, items: message.media, strings: shared,
                                transport: store.session, attachmentStrings: attachmentStrings)
        }
      }
      Spacer(minLength: 12)
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("commanderMessage")
  }

  private func human(_ message: CommanderMessage) -> some View {
    HStack(spacing: 0) {
      Spacer(minLength: 48)
      VStack(alignment: .trailing, spacing: 4) {
        if let recipient = message.recipient, recipient != store.objective.id {
          Text(strings.sentTo(store.name(of: recipient))).fleetFont(.caption2, weight: .medium).foregroundStyle(FleetPalette.secondary)
        }
        VStack(alignment: .leading, spacing: 6) {
          if !message.attachmentIds.isEmpty {
            AttachmentMessageStripView(targets: message.attachmentIds.map { .agent(attachmentId: $0) }, transport: store.session,
                                       strings: attachmentStrings)
          }
          ConversationQuoteList(quotes: message.quotes, strings: shared, ink: accent.ink)
          if !message.text.isEmpty {
            Text(verbatim: message.text).font(.system(size: fontSize)).lineSpacing(fontSize * 0.2).textSelection(.enabled)
          }
        }
        .foregroundStyle(accent.ink)
        .padding(.horizontal, 15).padding(.vertical, 11)
        .background(accent.bubble, in: RoundedRectangle(cornerRadius: radius))
        .contextMenu { copy(message.text) }
        if message.isPending {
          Text(shared.pendingBadge).fleetFont(.caption2, weight: .medium).foregroundStyle(FleetPalette.secondary).padding(.trailing, 4)
        }
      }
    }
    .accessibilityElement(children: .combine)
    .accessibilityHint("\(strings.you), \(time)")
    .accessibilityIdentifier("commanderHumanMessage")
  }

  @ViewBuilder
  private func copy(_ text: String) -> some View {
    if !text.isEmpty {
      if store.canWrite {
        Button { store.quotes.attach(ConversationQuote(excerpt: text, sourceLabel: speaker)) } label: {
          Label(shared.quoteActionLabel, systemImage: "quote.bubble")
        }
      }
      Button { UIPasteboard.general.string = text } label: { Label(shared.copyActionLabel, systemImage: "doc.on.doc") }
    }
  }
}
