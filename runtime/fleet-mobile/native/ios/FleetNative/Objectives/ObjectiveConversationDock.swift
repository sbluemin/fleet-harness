import SwiftUI

/// The goal chat with the Commodore, over the objective it is about. It stands only while the person has it open.
struct ObjectiveConversationDock<Content: View>: View {
  let session: ConsoleSessionHandle?
  let objective: ObjectiveItem
  let ownerName: String?
  let store: ObjectiveBrowserStore
  let avatarBook: [String: MongleLook]
  let isKorean: Bool
  @Binding var isOpen: Bool
  @ViewBuilder let content: () -> Content

  var body: some View {
    if let session {
      ObjectiveConversationDockBody(session: session, objective: objective, ownerName: ownerName, store: store,
                                    avatarBook: avatarBook, isKorean: isKorean, isOpen: $isOpen, content: content)
        .id([session.sessionKey, objective.id])
    } else {
      content()
    }
  }
}

private struct ObjectiveConversationDockBody<Content: View>: View {
  let session: ConsoleSessionHandle
  let objective: ObjectiveItem
  let ownerName: String?
  let store: ObjectiveBrowserStore
  let avatarBook: [String: MongleLook]
  let isKorean: Bool
  @Binding var isOpen: Bool
  let content: () -> Content

  @StateObject private var viewModel: CommodoreConversationViewModel
  @StateObject private var host: ConversationHostContext
  @StateObject private var attachments: AttachmentComposerStore
  @State private var editor: ReferenceEditorState
  @State private var decisionsOnly = false
  @State private var expanded: Set<String> = []
  @State private var isVisible = false
  @State private var space: CGFloat = 0
  /// Used where the objective is shown outside the verified home window.
  @State private var ownWindow = UUID()
  @State private var projected = Projection()

  @Environment(\.conversationActivation) private var activation
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.fleetFontScale) private var fontScale
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  private static var bottomId: String { "goal-chat-bottom" }

  init(session: ConsoleSessionHandle, objective: ObjectiveItem, ownerName: String?, store: ObjectiveBrowserStore,
       avatarBook: [String: MongleLook], isKorean: Bool, isOpen: Binding<Bool>, @ViewBuilder content: @escaping () -> Content) {
    self.session = session
    self.objective = objective
    self.ownerName = ownerName
    self.store = store
    self.avatarBook = avatarBook
    self.isKorean = isKorean
    _isOpen = isOpen
    self.content = content
    let owner = objective.commodoreId, objectiveId = objective.id
    let scope = ConversationScopeKey(consoleKey: session.activeConsoleId, accountKey: session.accountKey,
                                     commodoreId: owner, thread: "goal:" + objectiveId)
    let drafts = ConversationMemoryStore.shared
    let images = drafts.attachments(for: scope, sessionKey: session.sessionKey, transport: session)
    _attachments = StateObject(wrappedValue: images)
    _host = StateObject(wrappedValue: ConversationHostContext(session: session, commodoreId: owner))
    _editor = State(wrappedValue: {
      let editor = ReferenceEditorState()
      editor.allowsCommands = true
      editor.selection = drafts.selection(for: scope)
      editor.onSelectionChange = { drafts.setSelection($0, for: scope) }
      return editor
    }())
    _viewModel = StateObject(wrappedValue: CommodoreConversationViewModel(
      scopeKey: scope, sessionKey: session.sessionKey, commodoreName: ownerName,
      canSend: session.accessGrade == .full, isActive: false, language: isKorean ? .ko : .en,
      transcript: { try await session.transcript(commodoreId: owner, before: $0, limit: $1) },
      sendMessage: { try await session.sendMessage(commodoreId: owner, text: $0, threadObjectiveId: objectiveId, clientSendId: $1) },
      sendRichMessage: { text, references, attachmentIds, clientSendId in
        let marked = ObjectiveThreadMessage(text: text, references: references, objectiveId: objectiveId)
        return try await session.sendMessage(commodoreId: owner, text: marked.text, references: marked.references,
                                             attachmentIds: attachmentIds, threadObjectiveId: objectiveId, clientSendId: clientSendId)
      },
      attachments: images,
      eventHub: session.conversationEvents,
      access: ConversationAccess(valid: { session.isValid && session.accessGrade == .full },
                                 observeInvalidation: { session.onInvalidate($0) })
    ))
  }

  private var strings: ObjectiveConversationStrings { ObjectiveConversationStrings(isKorean: isKorean) }
  private var window: UUID { activation ?? ownWindow }
  private var isActive: Bool { isVisible && scenePhase == .active && session.isValid }
  private var showHistory: Bool { isActive && viewModel.canPresentHistory(in: window) }
  private var fontSize: CGFloat { fontScale.preferredFont(for: .subheadline, dynamicTypeSize: dynamicTypeSize).pointSize }
  private var motion: Animation { reduceMotion ? .easeOut(duration: 0.06) : .easeInOut(duration: 0.2) }
  private var catalog: ConversationReferenceCatalog {
    ConversationReferenceCatalog(ownerId: objective.commodoreId, roster: store.rosterCommodores, objectives: store.objectivesByCommodore)
  }

  /// Typing redraws this view with every letter; the log is only projected again when it changed.
  private final class Projection {
    struct Source: Equatable {
      let decisions: [ObjectiveDecision]
      let entries: [ConversationTranscriptEntry]
      let live: [ConversationLiveEvent]
      let context: ConversationTimelineContext
      let isKorean: Bool
    }
    var last: (source: Source, value: ObjectiveConversation)?
  }

  private var conversation: ObjectiveConversation {
    let source = Projection.Source(
      decisions: objective.decisions, entries: showHistory ? viewModel.entries : [], live: showHistory ? viewModel.liveEvents : [],
      context: showHistory ? host.timeline : .init(), isKorean: isKorean)
    if let last = projected.last, last.source == source { return last.value }
    let value = ObjectiveConversation(
      objectiveId: objective.id, ownerId: objective.commodoreId, decisions: source.decisions, entries: source.entries,
      live: source.live, context: source.context, isKorean: isKorean)
    projected.last = (source, value)
    return value
  }

  var body: some View {
    let conversation = conversation
    VStack(spacing: 0) {
      content()
        .frame(maxHeight: .infinity)
        .accessibilityHidden(isOpen)
        .overlay(alignment: .bottom) {
          if isOpen {
            ZStack(alignment: .bottom) {
              Color.black.opacity(0.28)
                .contentShape(Rectangle())
                .onTapGesture { setOpen(false) }
                .accessibilityHidden(true)
              drawer(conversation).frame(maxHeight: space * 0.88)
            }
            .transition(.opacity)
          }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { space = $0 }
      if isOpen { composer }
    }
    .background(FleetPalette.canvas.ignoresSafeArea())
    .onAppear { isVisible = true; sync() }
    .onDisappear { isVisible = false; sync() }
    .onChange(of: scenePhase) { _, _ in sync() }
    .onChange(of: activation) { _, _ in sync() }
    .onChange(of: host.timeline, initial: true) { _, context in viewModel.applyTimelineContext(context) }
    .onChange(of: host.view?.run) { _, run in if let run { viewModel.seedRunStatus(phase: run.phase, step: run.step) } }
    .onChange(of: viewModel.composerFocus) { _, _ in editor.focusAtEnd() }
    // Sending is the other way in: the reply would otherwise arrive out of sight.
    .onChange(of: viewModel.isSending) { _, sending in
      if sending { decisionsOnly = false; setOpen(true) }
    }
  }

  private func sync() {
    viewModel.updateHostState(commodoreName: ownerName, canSend: session.accessGrade == .full, isActive: isActive,
                              window: window, language: isKorean ? .ko : .en)
    host.setActive(isActive)
  }

  private func setOpen(_ open: Bool) {
    guard isOpen != open else { return }
    withAnimation(motion) { isOpen = open }
  }

  // MARK: Composer

  private var composer: some View {
    VStack(spacing: 0) {
      if let error = viewModel.turnActionError {
        Text(error).fleetFont(.footnote).foregroundStyle(FleetPalette.coral)
          .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 28).padding(.top, 6)
      }
      if let problem = host.cliProblem {
        ConversationCliCard(problem: problem, failed: false, isChecking: host.isCheckingCli, isRetrying: false,
                            strings: viewModel.strings, recheck: { host.recheckCli() }, resend: nil)
          .padding(.horizontal, 16).padding(.vertical, 6)
      }
      ConversationComposerView(
        viewModel: viewModel, host: host, attachments: attachments, editor: editor,
        accent: ConversationAccent(), showHistory: showHistory, catalog: catalog,
        avatarBook: avatarBook, deckSpace: space, attachmentStrings: AttachmentStrings(isKorean: isKorean), isThread: true
      ) { prompt, accepted in
        if accepted, showHistory { viewModel.confirmRetry(prompt) } else { viewModel.cancelRetry(prompt) }
      }
      .padding(.top, 6)
    }
    .background(FleetPalette.canvas)
    .tint(FleetPalette.text)
    .overlay(alignment: .top) { Rectangle().fill(FleetPalette.hairline).frame(height: 1) }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("objectiveChatDock")
  }

  // MARK: Drawer

  private func drawer(_ conversation: ObjectiveConversation) -> some View {
    let lines = decisionsOnly ? conversation.lines.filter { $0.decision != nil } : conversation.lines
    return VStack(spacing: 0) {
      HStack(spacing: 0) {
        Text(strings.title)
          .fleetText(.body, weight: .medium)
          .foregroundStyle(FleetPalette.text)
          .lineLimit(1)
          .accessibilityAddTraits(.isHeader)
        Spacer(minLength: FleetSpace.xs)
        Menu {
          Toggle(strings.decisionsOnly, isOn: $decisionsOnly).accessibilityIdentifier("objectiveChatDecisionsOnly")
        } label: { FleetBarIcon(symbol: "ellipsis") }
          .accessibilityLabel(strings.isKorean ? "목표 대화 메뉴" : "Goal chat menu")
          .accessibilityIdentifier("objectiveChatMenu")
        Button { setOpen(false) } label: { FleetBarIcon(symbol: "chevron.down") }
          .buttonStyle(.plain)
          .accessibilityLabel(strings.collapse)
          .accessibilityIdentifier("objectiveChatCollapse")
      }
      .padding(.leading, FleetSpace.screen).padding(.trailing, FleetSpace.xs)
      .contentShape(Rectangle())
      .gesture(DragGesture(minimumDistance: 12).onEnded { if $0.translation.height > 60 { setOpen(false) } })
      ScrollViewReader { proxy in
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 12) {
            if decisionsOnly {
              Text(strings.summary(conversation.decisionCount)).fleetFont(.caption1).foregroundStyle(FleetPalette.secondary)
            } else { older }
            if lines.isEmpty { empty }
            ForEach(Array(lines.enumerated()), id: \.element.id) { index, line in
              if index == 0 || !sameDay(lines[index - 1].at, line.at) { day(line.at) }
              if let decision = line.decision { decisionRow(decision, by: line.speaker, at: line.at) } else { row(line) }
            }
            Color.clear.frame(height: 4).id(Self.bottomId)
          }
          .padding(.horizontal, FleetSpace.screen)
          .padding(.vertical, FleetSpace.s)
        }
        .defaultScrollAnchor(.bottom)
        .scrollDismissesKeyboard(.interactively)
        .onChange(of: viewModel.isSending) { _, _ in proxy.scrollTo(Self.bottomId, anchor: .bottom) }
        .onChange(of: decisionsOnly) { _, _ in proxy.scrollTo(Self.bottomId, anchor: .bottom) }
        .onChange(of: conversation.lines.last) { old, new in
          // Older pages change the first line, not the last. A new last line is news to follow.
          if old != new, viewModel.isFollowingBottom || new?.isStreaming == true { proxy.scrollTo(Self.bottomId, anchor: .bottom) }
        }
      }
    }
    .background(FleetPalette.panel)
    .clipShape(UnevenRoundedRectangle(topLeadingRadius: FleetRadius.large, topTrailingRadius: FleetRadius.large, style: .continuous))
    .tint(FleetPalette.text)
    .accessibilityElement(children: .contain)
    .accessibilityAction(.escape) { setOpen(false) }
    .accessibilityIdentifier("objectiveChatDrawer")
  }

  @ViewBuilder
  private var older: some View {
    if let error = viewModel.loadError {
      Button { viewModel.retryInitialLoad() } label: { Label(error, systemImage: "arrow.clockwise") }
        .buttonStyle(.plain).fleetFont(.footnote).foregroundStyle(FleetPalette.warn)
        .frame(maxWidth: .infinity, minHeight: 44)
    } else if showHistory, viewModel.hasMore {
      Button { viewModel.loadOlder() } label: {
        Text(viewModel.isLoadingOlder ? viewModel.strings.loadingOlder : viewModel.strings.loadOlder)
          .fleetFont(.footnote, weight: .medium).foregroundStyle(FleetPalette.secondary)
          .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(viewModel.isLoadingOlder)
      .accessibilityIdentifier("objectiveChatOlder")
    }
  }

  @ViewBuilder
  private var empty: some View {
    if viewModel.loadError == nil {
      Text(decisionsOnly ? strings.noDecisions : showHistory ? strings.empty : viewModel.strings.loadingConversation)
        .fleetFont(.footnote).foregroundStyle(FleetPalette.secondary).multilineTextAlignment(.center)
        .frame(maxWidth: .infinity).padding(.vertical, 28)
    }
  }

  private func sameDay(_ a: Double, _ b: Double) -> Bool {
    Calendar.current.isDate(Date(timeIntervalSince1970: a / 1000), inSameDayAs: Date(timeIntervalSince1970: b / 1000))
  }

  private func day(_ at: Double) -> some View {
    let date = Date(timeIntervalSince1970: at / 1000)
    let text = Calendar.current.isDateInToday(date) ? (isKorean ? "오늘" : "Today")
      : date.formatted(.dateTime.month(.wide).day().weekday(.wide).locale(Locale(identifier: isKorean ? "ko_KR" : "en_US")))
    return Text(text).fleetFont(.caption1).foregroundStyle(FleetPalette.secondary).frame(maxWidth: .infinity)
      .accessibilityAddTraits(.isHeader)
  }

  private func name(_ speaker: ObjectiveConversation.Speaker) -> String {
    let words = CommanderChatStrings(isKorean: isKorean)
    switch speaker {
    case .human: return words.you
    case .commander: return words.commander
    case .commodore(let id): return id == objective.commodoreId ? viewModel.commodoreName : store.scope?.commodoreName(for: id) ?? words.commodore
    case .session(let id, let title): return objective.members.first { $0.id == id }?.role ?? title ?? words.someone
    }
  }

  @ViewBuilder
  private func portrait(_ speaker: ObjectiveConversation.Speaker) -> some View {
    switch speaker {
    case .human: CommanderSpeakerMark(speaker: .human, objective: objective, avatarBook: avatarBook, size: 24)
    case .commander: CommanderSpeakerMark(speaker: .participant(objective.id), objective: objective, avatarBook: avatarBook, size: 24)
    case .commodore(let id): TaskForceMemberAvatar(commodoreId: id, avatarBook: avatarBook, size: 24)
    case .session(let id, _): CommanderSpeakerMark(speaker: .participant(id), objective: objective, avatarBook: avatarBook, size: 24)
    }
  }

  private func missionLabel(_ id: String?) -> String? {
    id.flatMap { id in objective.missions.firstIndex { $0.id == id } }.map { strings.mission($0 + 1) }
  }

  @ViewBuilder
  private func row(_ line: ObjectiveConversation.Line) -> some View {
    if case .text(let kind, let text, let missionId) = line.body {
      let label: String? = switch kind {
      case .message: nil
      case .ask: strings.ask
      case .consult: strings.consult
      case .answer, .reply: strings.reply
      }
      let time = viewModel.strings.clockTime(ms: line.at)
      if line.speaker == .human {
        VStack(alignment: .trailing, spacing: 3) {
          Text([label, time].compactMap { $0 }.joined(separator: " · ")).fleetFont(.caption2).foregroundStyle(FleetPalette.secondary)
          VStack(alignment: .leading, spacing: 6) {
            if !line.quotes.isEmpty {
              ConversationQuoteList(quotes: line.quotes, strings: viewModel.strings, ink: FleetPalette.inverse)
            }
            if !text.isEmpty {
              Text(verbatim: text).font(.system(size: fontSize)).foregroundStyle(FleetPalette.inverse).textSelection(.enabled)
            }
          }
          .padding(.horizontal, 13).padding(.vertical, 9)
          .background(FleetPalette.text, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 48)
        .accessibilityElement(children: .combine)
      } else {
        HStack(alignment: .top, spacing: 8) {
          portrait(line.speaker).accessibilityHidden(true)
          VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
              Text(name(line.speaker)).fontWeight(.semibold).foregroundStyle(FleetPalette.text)
              if let label { Text(label).foregroundStyle(FleetPalette.secondary) }
              if kind == .consult(isAnswered: false) { Text(strings.unanswered).foregroundStyle(FleetPalette.warn) }
              if let mission = missionLabel(missionId) { Text(mission).foregroundStyle(FleetPalette.secondary) }
              if !line.isStreaming { Text(time).monospacedDigit().foregroundStyle(FleetPalette.secondary) }
            }
            .fleetFont(.caption1)
            .lineLimit(1)
            FleetMessageBodyView(raw: text, isStreaming: line.isStreaming, openui: true, isKorean: isKorean, fontSize: fontSize,
                                 foreground: FleetPalette.text, ports: ports)
              .padding(.horizontal, 13).padding(.vertical, 10)
              .background(FleetPalette.card, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
          }
          Spacer(minLength: 12)
        }
        .accessibilityElement(children: .contain)
      }
    }
  }

  private var ports: OpenUIPorts {
    let vm = viewModel
    return OpenUIPorts(
      send: showHistory && vm.canSendOpenUIReply ? { vm.sendOpenUIReply($0) } : nil,
      draft: showHistory && vm.canFillOpenUIDraft ? { vm.fillOpenUIDraft($0) } : nil,
      imageLoader: session.markdownImageLoader)
  }

  // MARK: Decisions

  private func headline(_ decision: ObjectiveDecision) -> String {
    [decision.question.header, decision.formattedAnswer(declinedLabel: strings.declined), decision.question.text]
      .lazy.compactMap { $0?.split(separator: "\n").first.map { $0.trimmingCharacters(in: CharacterSet(charactersIn: "#*-` ")) } }
      .first { !$0.isEmpty } ?? strings.decision
  }

  private func decisionRow(_ decision: ObjectiveDecision, by speaker: ObjectiveConversation.Speaker, at: Double) -> some View {
    let isExpanded = expanded.contains(decision.id)
    let answer = decision.formattedAnswer(declinedLabel: strings.declined)
    let title = headline(decision)
    return VStack(alignment: .leading, spacing: 8) {
      Button {
        withAnimation(motion) { if isExpanded { expanded.remove(decision.id) } else { expanded.insert(decision.id) } }
      } label: {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(strings.decision).fleetFont(.caption1, weight: .semibold).foregroundStyle(FleetPalette.secondary).fixedSize()
          VStack(alignment: .leading, spacing: 2) {
            Text(title).fleetFont(.footnote, weight: .semibold).foregroundStyle(FleetPalette.text).lineLimit(isExpanded ? nil : 1)
            if answer != title { Text(answer).fleetFont(.footnote).foregroundStyle(FleetPalette.secondary).lineLimit(isExpanded ? nil : 1) }
          }
          .multilineTextAlignment(.leading)
          Spacer(minLength: 4)
          Text(viewModel.strings.clockTime(ms: at)).fleetFont(.caption2).monospacedDigit().foregroundStyle(FleetPalette.secondary).fixedSize()
          Image(systemName: isExpanded ? "chevron.up" : "chevron.down").font(.caption2.weight(.semibold)).foregroundStyle(FleetPalette.tertiary)
        }
        .frame(minHeight: 36)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityValue(isExpanded ? viewModel.strings.decisionExpanded : viewModel.strings.decisionCollapsed)
      if isExpanded {
        VStack(alignment: .leading, spacing: 6) {
          Text(verbatim: decision.question.text)
          ForEach(decision.question.options) { option in
            Text(verbatim: "• " + [option.label, option.description ?? ""].filter { !$0.isEmpty }.joined(separator: " — "))
              .foregroundStyle(FleetPalette.secondary)
          }
          if case .commodore(_, let why?)? = decision.by, !why.isEmpty { Text("\(strings.why) \(why)") }
          Text([name(speaker), missionLabel(decision.missionId),
                decision.memberId.flatMap { id in objective.members.first { $0.id == id }?.role }]
            .compactMap { $0 }.joined(separator: " · "))
            .fleetFont(.caption1).foregroundStyle(FleetPalette.secondary)
        }
        .fleetFont(.footnote)
        .foregroundStyle(FleetPalette.text)
        .fixedSize(horizontal: false, vertical: true)
        .textSelection(.enabled)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 12).padding(.vertical, 8)
    .background(FleetPalette.card, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("objectiveChatDecision")
  }
}

/// Like the Console, the objective itself is the first reference of a goal-chat message, so the Commodore's
/// own log shows what it was about. `threadObjectiveId` still attributes it when the reference limits are full.
struct ObjectiveThreadMessage: Equatable {
  let text: String
  let references: [ComposerReference]

  init(text: String, references: [ComposerReference], objectiveId: String) {
    let own = ComposerReference.objective(objectiveId)
    guard !references.contains(own), references.count < ComposerReference.maxCount,
          references.filter(\.isEntity).count < ComposerReference.maxEntities else {
      self.text = text
      self.references = references
      return
    }
    self.text = "\u{fffc} " + text
    self.references = [own] + references
  }
}
