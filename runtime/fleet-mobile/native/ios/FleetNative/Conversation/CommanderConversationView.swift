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
  @State private var showsDirectives = false
  @State private var isVisible = false
  @State private var addressed = false

  @Environment(\.dismiss) private var dismiss
  @Environment(\.openConversationList) private var openConversationList
  @Environment(\.scenePhase) private var scenePhase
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
    .tint(FleetPalette.text)
    .sheet(isPresented: $showsDirectives) { CommanderDirectivesSheet(store: store, avatarBook: avatarBook) }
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
    // Outside the identifier, or the bar's buttons would answer to it instead of their own.
    .fleetPushedBar { header }
  }

  private func sync() { store.setActive(isVisible && scenePhase != .background) }

  // MARK: Header

  private var header: some View {
    FleetTopBar {
      Button { dismiss() } label: { FleetBarIcon(symbol: "chevron.left") }
        .buttonStyle(.plain)
        .accessibilityLabel(strings.back)
        .accessibilityIdentifier("commanderBackButton")
    } center: {
      if let onOpenObjective {
        Button(action: onOpenObjective) { title }
          .buttonStyle(.plain)
          .accessibilityHint(strings.openObjective)
      } else {
        title
      }
    } trailing: {
      if onOpenObjective != nil || !store.directives.isEmpty || openConversationList != nil {
        menu
      } else {
        Color.clear.frame(width: FleetSpace.touch, height: FleetSpace.touch).accessibilityHidden(true)
      }
    }
  }

  private var title: some View {
    HStack(spacing: FleetSpace.s) {
      CommanderSpeakerMark(speaker: .participant(store.objective.id), objective: store.objective, avatarBook: avatarBook, size: 28)
        .accessibilityHidden(true)
      ObjectiveTitleView(
        store.objective.title,
        mode: store.objective.executionMode,
        textStyle: .subheadline,
        prefix: "\(strings.commander) · "
      )
        .fleetText(.body, weight: .medium)
        .foregroundStyle(FleetPalette.text)
        .lineLimit(1)
        .truncationMode(.tail)
    }
    .frame(minHeight: FleetSpace.touch)
    .contentShape(Rectangle())
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(
      (ObjectiveGlyph(mode: store.objective.executionMode).map { "\($0.accessibilityLabel(isKorean: strings.isKorean)), " } ?? "")
        + "\(strings.title), \(store.objective.title)"
    )
    .accessibilityAddTraits(.isHeader)
    .accessibilityIdentifier("commanderConversationTitle")
  }

  private var menu: some View {
    Menu {
      if let onOpenObjective {
        Button(action: onOpenObjective) { Label(strings.openObjective, systemImage: "scope") }
          .accessibilityIdentifier("commanderOpenObjective")
      }
      if !store.directives.isEmpty {
        Button { showsDirectives = true } label: { Label(strings.directives, systemImage: "text.bubble") }
          .accessibilityIdentifier("commanderDirectives")
      }
      if let openConversationList {
        Button(action: openConversationList) { Label(strings.conversationList, systemImage: "list.bullet") }
          .accessibilityIdentifier("commanderConversationList")
      }
    } label: { FleetBarIcon(symbol: "ellipsis") }
      .accessibilityLabel(strings.menu)
      .accessibilityIdentifier("commanderMenu")
  }

  // MARK: Timeline

  private struct Frame: Equatable { let top: CGFloat; let bottom: CGFloat }
  private final class PageFrame { var value: Frame? }

  private var lastAnswerId: String? {
    guard store.working.isEmpty else { return nil }
    return store.rows.last { row in
      if case .message = row.entry.body, case .participant = row.entry.speaker { return true }
      return false
    }?.id
  }

  private func timeline(_ proxy: ScrollViewProxy) -> some View {
    let lastAnswerId = lastAnswerId
    return ScrollView {
      LazyVStack(spacing: FleetSpace.xl) {
        if store.rows.isEmpty {
          empty
        } else {
          if store.isTruncated { note(strings.truncated) }
          ForEach(store.rows) { row in
            VStack(spacing: 8) {
              if let divider = row.divider {
                FleetConversationNote(text: divider).accessibilityAddTraits(.isHeader)
              }
              CommanderTimelineRowView(row: row, store: store, avatarBook: avatarBook, shared: shared,
                                       ports: ports(for: row.entry), names: store.participants.map(\.name), isLastAnswer: row.id == lastAnswerId,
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
      .padding(.horizontal, FleetSpace.screen)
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
    FleetJumpToEnd(label: shared.jumpToBottomLabel) {
      following = true
      withAnimation(motion) { scrollToEnd(proxy) }
    }
    .accessibilityIdentifier("commanderJumpToBottom")
  }

  private var empty: some View {
    VStack(spacing: 10) {
      if store.isLoading { ProgressView() }
      Text(store.isLoading ? strings.loading : store.isResting ? strings.resting : strings.empty)
        .fleetText(.aux).foregroundStyle(FleetPalette.secondary).multilineTextAlignment(.center)
    }
    .frame(maxWidth: .infinity)
    .padding(.horizontal, 24)
    .padding(.vertical, 48)
    .accessibilityIdentifier("commanderConversationEmpty")
  }

  private func note(_ text: String) -> some View {
    FleetConversationNote(text: text)
  }

  private var reconnecting: some View {
    HStack(spacing: 6) {
      ProgressView().controlSize(.mini)
      Text(shared.reconnectingBanner).fleetText(.aux, weight: .medium).lineLimit(1)
    }
    .foregroundStyle(FleetPalette.text)
    .padding(.horizontal, 12).padding(.vertical, 6)
    .background(FleetPalette.canvas, in: Capsule())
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
          FleetWorkingLine(text: strings.working(store.working.map(\.name)))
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
          pending: ask, speaker: ask.participantId == store.objective.id ? nil : store.name(of: ask.participantId), strings: strings, isBusy: store.isAnswering,
          maxHeight: totalHeight - 110,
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
        CommanderComposerView(store: store, attachments: store.attachments, host: host, editor: editor,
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
    .fleetText(.aux)
    .padding(.horizontal, 20).padding(.vertical, 6)
    .accessibilityIdentifier("commanderNotice")
  }

  private func summary(_ pending: CommanderPendingAsk) -> String {
    let text = pending.ask.isPlan ? pending.ask.plan : pending.ask.questions.first?.question ?? ""
    let line = text.split(separator: "\n").lazy.map { $0.trimmingCharacters(in: CharacterSet(charactersIn: "# *-").union(.whitespaces)) }
      .first { !$0.isEmpty } ?? ""
    return pending.participantId == store.objective.id ? line : "\(store.name(of: pending.participantId)) · \(line)"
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
  let avatarBook: [String: MongleLook]
  let shared: ConversationStrings
  let ports: OpenUIPorts
  let names: [String]
  let isLastAnswer: Bool
  let isWaiting: Bool
  let openAsk: () -> Void

  @Environment(\.fleetFontScale) private var fontScale
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  // A streaming line must not redraw the hundreds above it. Reading a stale port is safe: every port re-checks.
  nonisolated static func == (a: Self, b: Self) -> Bool {
    a.row == b.row && a.names == b.names && a.isWaiting == b.isWaiting && a.avatarBook == b.avatarBook && a.isLastAnswer == b.isLastAnswer
      && (a.ports.send == nil) == (b.ports.send == nil)
  }

  private var strings: CommanderChatStrings { store.strings }
  private var entry: CommanderEntry { row.entry }
  private var attachmentStrings: AttachmentStrings { AttachmentStrings(isKorean: strings.isKorean) }
  private var fontSize: CGFloat { fontScale.preferredFont(for: .callout, dynamicTypeSize: dynamicTypeSize).pointSize }
  private var time: String { entry.at.map(shared.clockTime(ms:)) ?? "" }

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
    case .ask(let ask): askRecord(ask)
    case .failure(let code): FleetConversationNote(text: strings.failure(name: speaker, code: code), isWarning: true)
    case .command(let name, let state, let trigger):
      FleetConversationNote(text: "\(speaker) · " + strings.command(name: name, state: state, trigger: trigger), isWarning: true)
    case .relay, .notice: EmptyView()
    }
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
      record: ConversationQuestionRecord(reason: nil, objectiveId: nil, objectiveTitle: row.entry.owner == store.objective.id ? nil : speaker, questions: questions, answers: answers,
                                         state: isWaiting ? "open" : ask.outcome == "answered" ? "answered" : nil),
      strings: shared, onOpenObjective: nil)
    if isWaiting { Button(action: openAsk) { card }.buttonStyle(.plain).accessibilityHint(strings.answerInChat) } else { card }
  }

  private func agent(_ message: CommanderMessage) -> some View {
    VStack(alignment: .leading, spacing: FleetSpace.s) {
      if row.showsSpeaker {
        HStack(spacing: FleetSpace.s) {
          CommanderSpeakerMark(speaker: entry.speaker, objective: store.objective, avatarBook: avatarBook, size: 24).accessibilityHidden(true)
          Text(verbatim: speaker).fleetText(.aux, weight: .medium).foregroundStyle(FleetPalette.secondary).lineLimit(1)
        }
      }
      FleetMessageBodyView(raw: message.text, isStreaming: message.isStreaming, openui: true, isKorean: strings.isKorean,
                           fontSize: fontSize, foreground: FleetPalette.text, ports: ports)
      if isLastAnswer, !message.isStreaming {
        FleetAnswerActions(copyLabel: shared.copyActionLabel, moreLabel: shared.answerMoreLabel,
                           copy: { UIPasteboard.general.string = message.text }) { quote(message.text) }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .contentShape(Rectangle())
    .contextMenu { copy(message.text) }
    .accessibilityElement(children: .contain)
    .accessibilityLabel("\(speaker), \(time)")
    .accessibilityIdentifier("commanderMessage")
  }

  private func human(_ message: CommanderMessage) -> some View {
    HStack(spacing: 0) {
      Spacer(minLength: 0)
      VStack(alignment: .trailing, spacing: FleetSpace.xs) {
        if let recipient = message.recipient, recipient != store.objective.id {
          Text(strings.sentTo(store.name(of: recipient))).fleetText(.aux).foregroundStyle(FleetPalette.secondary)
        }
        VStack(alignment: .leading, spacing: 6) {
          if !message.attachmentIds.isEmpty {
            AttachmentMessageStripView(targets: message.attachmentIds.map { .agent(attachmentId: $0) }, transport: store.session,
                                       strings: attachmentStrings)
          }
          ConversationQuoteList(quotes: message.quotes, strings: shared, ink: FleetPalette.text)
          if !message.text.isEmpty {
            Text(verbatim: message.text).font(.system(size: fontSize)).lineSpacing(fontSize * 0.2).textSelection(.enabled)
          }
        }
        .foregroundStyle(FleetPalette.text)
        .fleetPersonBubble()
        .contextMenu { copy(message.text) }
        if message.isPending {
          Text(shared.pendingBadge).fleetText(.aux).foregroundStyle(FleetPalette.secondary)
        }
      }
      .containerRelativeFrame(.horizontal, alignment: .trailing) { width, _ in min(560, width * 0.78) }
    }
    .accessibilityElement(children: .combine)
    .accessibilityHint("\(strings.you), \(time)")
    .accessibilityIdentifier("commanderHumanMessage")
  }

  @ViewBuilder
  private func quote(_ text: String) -> some View {
    Text(time)
    if store.canWrite {
      Button { store.quotes.attach(ConversationQuote(excerpt: text, sourceLabel: speaker)) } label: {
        Label(shared.quoteActionLabel, systemImage: "quote.bubble")
      }
    }
  }

  @ViewBuilder
  private func copy(_ text: String) -> some View {
    if !text.isEmpty {
      quote(text)
      Button { UIPasteboard.general.string = text } label: { Label(shared.copyActionLabel, systemImage: "doc.on.doc") }
    }
  }
}

extension EnvironmentValues {
  /// Leaves whatever covers Home and opens the drawer. Nil where the list already stands beside the conversation.
  @Entry var openConversationList: (() -> Void)? = nil
}
