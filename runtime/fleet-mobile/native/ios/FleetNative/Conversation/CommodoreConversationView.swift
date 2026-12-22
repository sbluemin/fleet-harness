import Combine
import SwiftUI
import UIKit

struct ConversationAccent {
  let bubble: Color
  let ink: Color
  let button = FleetPalette.text
  let icon = FleetPalette.inverse

  init(tone: String?, dark: Bool) {
    // Console identity bubbles in sRGB, dark and light respectively.
    let colors: (Int, Int)
    switch tone {
    case "crimson": colors = (0xA57878, 0x975753)
    case "amber": colors = (0xA78D71, 0x896335)
    case "moss": colors = (0x7B977C, 0x54774D)
    case "teal": colors = (0x689898, 0x337975)
    case "cerulean": colors = (0x688FA9, 0x3C7391)
    case "indigo": colors = (0x7C83A9, 0x616797)
    case "plum": colors = (0x9680A2, 0x7E5E88)
    case "rose": colors = (0xA47F94, 0x8D5972)
    default:
      bubble = FleetPalette.text
      ink = FleetPalette.inverse
      return
    }
    let value = dark ? colors.0 : colors.1
    bubble = Color(.sRGB, red: Double(value >> 16) / 255, green: Double((value >> 8) & 255) / 255,
                   blue: Double(value & 255) / 255)
    ink = Color(white: 248/255)
  }
}

private enum ConversationActivationKey: EnvironmentKey {
  static let defaultValue: UUID? = nil
}

private extension EnvironmentValues {
  var conversationActivation: UUID? {
    get { self[ConversationActivationKey.self] }
    set { self[ConversationActivationKey.self] = newValue }
  }
}

/// Keep the Home navigation, draft and in-flight send mounted behind the barrier.
@MainActor
struct ConversationForeground: ViewModifier {
  let session: ConsoleSessionHandle
  let viewModel: ConsoleSessionViewModel
  let validation: RosterValidation?
  let rows: [CommodoreSummary]
  @Environment(\.scenePhase) private var scenePhase
  @StateObject private var gate = ConversationWindow()

  private func current(_ turn: UUID?) -> RosterValidationPhase? {
    gate.phase(for: turn, session: session, rendered: validation, current: viewModel.session,
               validation: viewModel.rosterValidation, rowsMatch: rows == viewModel.commodores)
  }

  private func resume() {
    gate.resume(session, acquire: session.conversationEvents.acquireForeground) {
      (viewModel.session, viewModel.rosterValidation)
    }
  }

  func body(content: Content) -> some View {
    if session.accessGrade != .full {
      content
    } else {
      let turn = gate.activation
      let phase = scenePhase == .active ? current(turn) : nil
      let verified = phase == .verified
      content
        .environment(\.conversationActivation, turn)
        .opacity(verified ? 1 : 0)
        .allowsHitTesting(verified)
        .accessibilityHidden(!verified)
        .overlay {
          if !verified {
            FleetPalette.canvas.ignoresSafeArea().overlay {
              if let phase { recovery(phase, turn: turn) }
            }
          }
        }
        .overlay {
          ScenePrivacyFrame(session: session, pause: gate.pause, resume: resume) {
            // A matching recovery screen may replace the UIKit cover, never the rows.
            phase != nil && current(turn) == phase
          }
          .id(ObjectIdentifier(session))
          .allowsHitTesting(false).accessibilityHidden(true)
        }
        .onChange(of: scenePhase == .active ? ObjectIdentifier(session) : nil, initial: true) { _, id in
          if id != nil { resume() } else { gate.pause() }
        }
        .onDisappear { gate.pause() }
    }
  }

  private func recovery(_ phase: RosterValidationPhase, turn: UUID?) -> some View {
    let strings = ConnectionStrings.current
    let failed = phase == .failed
    return VStack(spacing: 16) {
      Text(failed ? (strings.isKorean ? "사령관 목록을 불러오지 못했어요." : "Couldn't load the Commodore list.")
                  : (strings.isKorean ? "사령관 목록을 확인하는 중…" : "Checking the Commodore list…"))
        .multilineTextAlignment(.center)
      if failed || phase == .gap {
        Button(ConversationStrings().retryButtonLabel) {
          guard current(turn) == phase else { return }
          if failed { Task { if current(turn) == phase { await viewModel.refresh() } } }
          else { session.conversationEvents.retryConnection() }
        }.buttonStyle(.borderedProminent)
      }
      Button(strings.consolesTitle) { if current(turn) == phase { viewModel.openConsoleManager() } }
    }
    .fleetFont(.body)
    .padding()
  }
}

/// SwiftUI's scenePhase may arrive after UIKit has begun making a switcher
/// snapshot. Cover only the host window, synchronously on its own scene's exit.
private struct ScenePrivacyFrame: UIViewRepresentable {
  let session: ConsoleSessionHandle
  let pause: @MainActor () -> Void
  let resume: @MainActor () -> Void
  let matches: @MainActor () -> Bool

  func makeUIView(context: Context) -> Probe {
    let probe = Probe()
    probe.isOpaque = false
    probe.isUserInteractionEnabled = false
    probe.detach = session.onInvalidate { [weak probe] in
      Task { @MainActor in probe?.hide() }
    }
    return probe
  }

  func updateUIView(_ probe: Probe, context: Context) {
    probe.pause = pause
    probe.resume = resume
    if probe.window == nil || probe.cover.superview != nil {
      probe.matches = matches
      probe.setNeedsDisplay()
    }
  }

  static func dismantleUIView(_ probe: Probe, coordinator: ()) { probe.remove() }

  final class Probe: UIView {
    let cover = UIView()
    var pause: (() -> Void)?
    var resume: (() -> Void)?
    var matches: (() -> Bool)?
    var detach: (() -> Void)?
    private var revision: UInt64 = 0

    override func didMoveToWindow() {
      super.didMoveToWindow()
      let center = NotificationCenter.default
      center.removeObserver(self)
      cover.removeFromSuperview()
      revision &+= 1
      guard let scene = window?.windowScene else { return }
      center.addObserver(self, selector: #selector(hide), name: UIScene.willDeactivateNotification, object: scene)
      center.addObserver(self, selector: #selector(hide), name: UIScene.didEnterBackgroundNotification, object: scene)
      center.addObserver(self, selector: #selector(activate), name: UIScene.didActivateNotification, object: scene)
      installCover()
      DispatchQueue.main.async { [weak self] in self?.activate() }
    }

    private func installCover() {
      guard let window else { return }
      cover.backgroundColor = .systemBackground
      cover.frame = window.bounds
      cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      cover.accessibilityViewIsModal = true
      window.addSubview(cover)
    }

    @objc func hide() {
      revision &+= 1
      installCover()
      pause?()
    }

    @objc private func activate() {
      guard window?.windowScene?.activationState == .foregroundActive else { return }
      resume?()
      setNeedsDisplay()
    }

    override func draw(_ rect: CGRect) {
      guard cover.superview != nil, let matches, matches() else { return }
      let expected = revision
      // Defer past this draw. Never let a queued callback from an earlier
      // activation, login, or roster remove the cover on a rapid re-exit.
      DispatchQueue.main.async { [weak self] in
        guard let self, self.revision == expected,
              self.window?.windowScene?.activationState == .foregroundActive, matches() else { return }
        self.cover.removeFromSuperview()
        self.matches = nil
      }
    }

    func remove() {
      revision &+= 1
      NotificationCenter.default.removeObserver(self)
      detach?(); detach = nil
      cover.removeFromSuperview()
      matches = nil; pause = nil; resume = nil
    }
  }
}

/// Commodore conversation canvas. The host shell veils its floating header with the
/// same color so the status bar, the header and the history read as one surface.
enum ConversationCanvas {
  static let color = FleetPalette.canvas
}

/// Home's route to another owner's conversation (web openCommodoreConversation), used by
/// OpenUI `@Open commodore:<id>`. `canOpen` must be side-effect free: it runs while rendering.
struct ConversationCommodoreOpener {
  let canOpen: @MainActor (String) -> Bool
  let open: @MainActor (String) -> Void
}

extension EnvironmentValues {
  @Entry var conversationCommodoreOpener: ConversationCommodoreOpener? = nil
}

/// Home owns the header and navigation. A rotated login replaces all jobs,
/// while the account-scoped draft and reading anchor survive the change.
struct CommodoreConversationView: View {
  let consoleId: String
  let commodoreId: String
  let session: ConsoleSessionHandle
  var commodoreName: String? = nil
  var tone: String? = nil
  var isActive = true
  var onOpenObjective: (@MainActor (_ objectiveId: String) -> Void)? = nil
  var attentionStore: AttentionStore? = nil
  var focusedAskId: String? = nil
  var ownerRequest: Binding<OwnerConversationRequest?> = .constant(nil)
  /// This owner's current objective ids, read when OpenUI asks whether `objective:<id>` opens.
  var ownerObjectiveIds: (@MainActor () -> Set<String>)? = nil
  /// Optional metadata resolver for `objective:<id>` link destination previews.
  var resolveObjective: (@MainActor (String) -> ObjectiveLinkPreview?)? = nil
  /// Every owner's board, read when `@` lists objectives.
  var objectivesByOwner: (@MainActor () -> [String: [ObjectiveItem]])? = nil

  var body: some View {
    if session.isValid && session.activeConsoleId == consoleId {
      ConversationBody(
        session: session,
        consoleId: consoleId,
        commodoreId: commodoreId,
        commodoreName: commodoreName,
        tone: tone,
        isActive: isActive,
        onOpenObjective: onOpenObjective,
        attentionStore: attentionStore,
        focusedAskId: focusedAskId,
        ownerRequest: ownerRequest,
        ownerObjectiveIds: ownerObjectiveIds,
        resolveObjective: resolveObjective,
        objectivesByOwner: objectivesByOwner
      )
      .id([consoleId, session.accountKey, commodoreId, session.sessionKey])
    }
  }
}

private struct ConversationBody: View {
  let session: ConsoleSessionHandle
  let consoleId: String
  let commodoreName: String?
  let tone: String?
  let canSend: Bool
  let isActive: Bool
  let onOpenObjective: (@MainActor (_ objectiveId: String) -> Void)?
  let attentionStore: AttentionStore?
  let explicitFocusedAskId: String?
  let ownerRequest: Binding<OwnerConversationRequest?>
  let ownerObjectiveIds: (@MainActor () -> Set<String>)?
  let resolveObjective: (@MainActor (String) -> ObjectiveLinkPreview?)?
  let objectivesByOwner: (@MainActor () -> [String: [ObjectiveItem]])?
  @Environment(\.commodoreDetailAvatarBook) private var loadedAvatarBook
  @Environment(\.locale) private var locale
  @State private var chatFile: ChatFileSelection?
  @Environment(\.chatFiles) private var chatFiles
  @Environment(\.conversationCommodoreOpener) private var commodoreOpener
  @Environment(\.commodoreAttentionProjection) private var attentionProjection
  @Environment(\.attentionFocusedAskId) private var envFocusedAskId

  @StateObject private var viewModel: CommodoreConversationViewModel
  @StateObject private var attachmentStore: AttachmentComposerStore
  @StateObject private var host: ConversationHostContext
  // Held without observing it: only the composer and the jump button follow the caret.
  @State private var editor: ReferenceEditorState
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.conversationActivation) private var activation
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.horizontalSizeClass) private var horizontalSizeClass

  @State private var isVisible: Bool = false
  @State private var viewportHeight: CGFloat = 0
  @State private var restoringRow: (id: String, offset: CGFloat)?
  @State private var lastFocusedAsk: String?
  @State private var attentionItems: [AttentionItemState] = []
  @State private var attentionAccess: AttentionAccess? = nil

  private static let bottomAnchorId = "__conversation_bottom_anchor__"
  private static let bottomThreshold: CGFloat = 32.0
  private static let scrollSpaceName = "fleetConversationScrollSpace"

  init(
    session: ConsoleSessionHandle,
    consoleId: String,
    commodoreId: String,
    commodoreName: String?,
    tone: String?,
    isActive: Bool,
    onOpenObjective: (@MainActor (_ objectiveId: String) -> Void)?,
    attentionStore: AttentionStore? = nil,
    focusedAskId: String? = nil,
    ownerRequest: Binding<OwnerConversationRequest?> = .constant(nil),
    ownerObjectiveIds: (@MainActor () -> Set<String>)? = nil,
    resolveObjective: (@MainActor (String) -> ObjectiveLinkPreview?)? = nil,
    objectivesByOwner: (@MainActor () -> [String: [ObjectiveItem]])? = nil
  ) {
    self.session = session
    self.consoleId = consoleId
    self.tone = tone
    self.commodoreName = commodoreName
    self.canSend = session.accessGrade == .full
    self.isActive = isActive
    self.onOpenObjective = onOpenObjective
    self.attentionStore = attentionStore
    self.explicitFocusedAskId = focusedAskId
    self.ownerRequest = ownerRequest
    self.ownerObjectiveIds = ownerObjectiveIds
    self.resolveObjective = resolveObjective
    self.objectivesByOwner = objectivesByOwner
    _attentionItems = State(initialValue: attentionStore?.items ?? [])
    _attentionAccess = State(initialValue: attentionStore?.access)
    let scope = ConversationScopeKey(consoleKey: session.activeConsoleId, accountKey: session.accountKey,
                                    commodoreId: commodoreId)
    let drafts = ConversationMemoryStore.shared
    let attachments = drafts.attachments(for: scope, sessionKey: session.sessionKey, transport: session)
    _host = StateObject(wrappedValue: ConversationHostContext(session: session, commodoreId: commodoreId))
    _editor = State(wrappedValue: {
      let editor = ReferenceEditorState()
      editor.allowsCommands = true
      editor.selection = drafts.selection(for: scope)
      editor.onSelectionChange = { drafts.setSelection($0, for: scope) }
      return editor
    }())
    _attachmentStore = StateObject(wrappedValue: attachments)
    _viewModel = StateObject(wrappedValue: CommodoreConversationViewModel(
      scopeKey: scope, sessionKey: session.sessionKey, commodoreName: commodoreName,
      canSend: session.accessGrade == .full, isActive: false,
      transcript: { try await session.transcript(commodoreId: commodoreId, before: $0, limit: $1) },
      sendMessage: { try await session.sendMessage(commodoreId: commodoreId, text: $0, clientSendId: $1) },
      sendRichMessage: { text, references, attachmentIds, clientSendId in
        try await session.sendMessage(
          commodoreId: commodoreId,
          text: text,
          references: references,
          attachmentIds: attachmentIds,
          clientSendId: clientSendId
        )
      },
      attachments: attachments,
      stopTurn: { try await session.stopCommodoreTurn(commodoreId: commodoreId) },
      retryTurn: { try await session.retryCommodore(commodoreId: commodoreId) },
      retryNewSession: { try await session.retryCommodoreNewSession(commodoreId: commodoreId) },
      skipFailed: { try await session.skipCommodoreFailed(commodoreId: commodoreId) },
      clearHistory: { try await session.clearCommodoreTranscript(commodoreId: commodoreId) },
      eventHub: session.conversationEvents,
      access: ConversationAccess(
        valid: { session.isValid && session.accessGrade == .full },
        observeInvalidation: { session.onInvalidate($0) }
      )
    ))
  }

  private var effectiveActive: Bool {
    isActive && isVisible && scenePhase == .active && (!canSend || activation != nil)
  }
  private var showHistory: Bool { effectiveActive && viewModel.canPresentHistory(in: activation) }
  /// Web commodore-chat-pane: send and draft only while the composer itself could act;
  /// `@Open` takes this owner's listed objectives and commodores Home can open.
  private var openUIPorts: OpenUIPorts {
    let vm = viewModel
    let openObjective = openObjectiveAction
    let objectiveIds = ownerObjectiveIds
    let commodores = showHistory && canSend ? commodoreOpener : nil
    let canOpen: (String) -> Bool = { raw in
      ConversationOpenUIRouting.commodoreAccepts(
        raw,
        ownerObjectiveIds: objectiveIds?() ?? [],
        canOpenObjective: openObjective != nil,
        canOpenCommodore: { commodores?.canOpen($0) == true }
      )
    }
    let resolveObj = resolveObjective
    let imageLoader = session.markdownImageLoader
    return OpenUIPorts(
      send: showHistory && vm.canSendOpenUIReply ? { vm.sendOpenUIReply($0) } : nil,
      draft: showHistory && vm.canFillOpenUIDraft ? { vm.fillOpenUIDraft($0) } : nil,
      canOpen: canOpen,
      open: { raw in
        // Re-check against the current list at click time, not the rendered one.
        guard canOpen(raw) else { return }
        switch ConversationOpenUITarget.parse(raw) {
        case .objective(let id): openObjective?(id)
        case .commodore(let id): commodores?.open(id)
        case .mission, nil: break
        }
      },
      resolveObjective: resolveObj.map { resolver in { id in resolver(id) } },
      resolveCommodore: { [roster, avatarBook] id in
        guard let owner = roster.first(where: { $0.commodoreId == id }) else { return nil }
        return OpenUICommodorePreview(
          title: owner.displayName, subtitle: owner.theaters.map(\.label).joined(separator: " · "),
          avatar: ObjectiveAvatarResolver.commodoreInput(for: owner, book: avatarBook, size: 32))
      },
      imageLoader: imageLoader,
      openFile: showHistory && canSend && chatFiles?.session === session
        ? chatFiles?.opener(for: vm.scopeKey.commodoreId, members: { [vm.scopeKey.commodoreId] }, selection: $chatFile)
        : nil
    )
  }

  private var avatarBook: [String: MongleLook] { loadedAvatarBook ?? [:] }
  private var roster: [CommodoreSummary] { chatFiles?.session === session ? chatFiles?.roster ?? [] : [] }
  private var referenceCatalog: ConversationReferenceCatalog {
    ConversationReferenceCatalog(ownerId: viewModel.scopeKey.commodoreId, roster: roster,
                                 objectives: objectivesByOwner?() ?? [:])
  }

  private var openObjectiveAction: (@MainActor (String) -> Void)? {
    guard let callback = onOpenObjective,
          showHistory,
          canSend,
          session.isValid,
          session.accessGrade == .full,
          session.activeConsoleId == consoleId else { return nil }
    let expectedActivation = activation
    let vm = viewModel
    return { objectiveId in
      guard ConversationProjector.isValidObjectiveId(objectiveId),
            vm.canPresentHistory(in: expectedActivation),
            session.isValid, session.accessGrade == .full,
            vm.scopeKey.consoleKey == session.activeConsoleId,
            vm.scopeKey.accountKey == session.accountKey,
            vm.sessionKey == session.sessionKey else { return }
      callback(objectiveId)
    }
  }
  private var effectiveFocusedAskId: String? {
    explicitFocusedAskId ?? envFocusedAskId
  }

  private var ownerQuestionItems: [AttentionItemState] {
    let ownerId = viewModel.scopeKey.commodoreId
    guard let attentionStore, attentionStore.isSessionValid, session.isValid,
          attentionStore.scope?.sessionKey == session.sessionKey, session.conversationEvents.isReady else { return [] }
    let matching = attentionItems.filter { item in
      item.selection.request.kind == .ask
        && item.selection.request.ownerId == ownerId
        && item.selection.scope.consoleId == session.activeConsoleId
        && item.selection.scope.accountKey == session.accountKey
        && item.selection.scope.sessionKey == session.sessionKey
    }
    guard let focused = effectiveFocusedAskId else { return matching }
    return matching.sorted { lhs, rhs in
      let lFocus = lhs.selection.request.id == focused
      let rFocus = rhs.selection.request.id == focused
      if lFocus != rFocus { return lFocus }
      return false
    }
  }

  private func questionCardState(for item: AttentionItemState) -> AttentionCardState {
    let isBusy = item.phase == .submitting || item.phase == .reconciling || item.phase == .conflicted
    let readOnly = !canSend || session.accessGrade != .full || attentionAccess != .full
    let status: String?
    switch item.phase {
    case .reconciling:
      status = resolvedLanguage == .ko ? "상태 대조 중..." : "Reconciling..."
    case .conflicted:
      status = resolvedLanguage == .ko ? "상태 확인 중..." : "Checking latest state..."
    case .expired:
      status = resolvedLanguage == .ko ? "만료된 요청" : "Expired"
    case .resolved:
      status = resolvedLanguage == .ko ? "이미 종료된 질문" : "Already closed"
    case .ready, .submitting:
      status = nil
    }
    return AttentionCardState(
      isSubmitting: isBusy,
      isReadOnly: readOnly,
      statusMessage: status,
      objectiveTitle: attentionProjection?.titleFor(item.selection.request)
    )
  }

  private var attentionItemsPublisher: AnyPublisher<[AttentionItemState], Never> {
    attentionStore?.$items.eraseToAnyPublisher() ?? Empty().eraseToAnyPublisher()
  }

  private var attentionAccessPublisher: AnyPublisher<AttentionAccess?, Never> {
    attentionStore?.$access.eraseToAnyPublisher() ?? Empty().eraseToAnyPublisher()
  }

  private var resolvedLanguage: ConversationLanguage { .resolved(from: locale) }
  private var attachmentStrings: AttachmentStrings { AttachmentStrings(isKorean: resolvedLanguage == .ko) }
  private var columnMaxWidth: CGFloat { horizontalSizeClass == .regular ? 740 : .infinity }

  var body: some View {
    let accent = ConversationAccent(tone: tone, dark: colorScheme == .dark)
    ScrollViewReader { proxy in
      ZStack(alignment: .bottomTrailing) {
        GeometryReader { viewportGeo in
          ScrollView {
            LazyVStack(spacing: 12) {
              if showHistory && viewModel.hasMore { loadOlderHeader }

              if !effectiveActive {
                initialLoadingView
              } else if let loadError = viewModel.loadError, viewModel.rows.isEmpty {
                loadErrorView(loadError)
              } else if !showHistory {
                initialLoadingView
              } else if viewModel.rows.isEmpty {
                emptyStateView
              } else {
                ForEach(viewModel.rows) { row in
                  VStack(spacing: 8) {
                    if let divider = row.timeDivider {
                      Text(divider)
                        .fleetFont(.caption1)
                        .monospacedDigit()
                        .foregroundStyle(FleetPalette.secondary)
                        .frame(maxWidth: .infinity, alignment: .center)
                        .padding(.top, 4)
                        .accessibilityAddTraits(.isHeader)
                    }

                    ConversationRowView(
                      row: row,
                      accent: accent,
                      availableWidth: min(columnMaxWidth, viewportGeo.size.width - (horizontalSizeClass == .regular ? 48 : 32)),
                      strings: viewModel.strings,
                      commodoreId: viewModel.scopeKey.commodoreId,
                      commodoreName: viewModel.commodoreName,
                      attachmentTransport: session,
                      attachmentStrings: attachmentStrings,
                      avatarBook: avatarBook,
                      isRecentlySent: viewModel.recentlySentSeq == row.seq && row.item.isHumanBubble,
                      onOpenObjective: openObjectiveAction,
                      onOpenCommodore: openCommodoreAction,
                      onQuote: viewModel.canSend ? { quote in viewModel.addQuote(quote) } : nil,
                      openUIPorts: openUIPorts
                    )
                    .id(row.id)
                    .background(
                      GeometryReader { rowGeo in
                        Color.clear.preference(
                          key: ConversationVisibleRowPreferenceKey.self,
                          value: [row.id: rowGeo.frame(in: .named(Self.scrollSpaceName))]
                        )
                      }
                    )
                  }
                }
              }

              if showHistory && !ownerQuestionItems.isEmpty {
                let askStrings = AttentionStrings(isKorean: resolvedLanguage == .ko)
                ForEach(ownerQuestionItems, id: \.selection) { item in
                  AttentionQuestionCardView(
                    selection: item.selection,
                    cardState: questionCardState(for: item),
                    strings: askStrings,
                    onDecision: { selection, decision in
                      guard let attentionStore, showHistory, session.isValid, session.accessGrade == .full,
                            attentionStore.scope == selection.scope, attentionStore.access == .full,
                            selection.request.ownerId == viewModel.scopeKey.commodoreId else { return }
                      Task { @MainActor in
                        guard showHistory, session.isValid, session.conversationEvents.isReady else { return }
                        _ = await attentionStore.submit(selection, decision: decision)
                      }
                    }
                  )
                  .id(item.selection)
                }
              }

              // Scrolling to the end includes this gap, so the last row rests above the fade.
              Color.clear
                .frame(height: 18)
                .id(Self.bottomAnchorId)
            }
            .frame(maxWidth: columnMaxWidth)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, horizontalSizeClass == .regular ? 24 : 16)
            .padding(.top, 12)
          }
          // The composer and Home tabs separate this scroll view from the
          // keyboard. A history drag should dismiss it even on a short swipe.
          .scrollDismissesKeyboard(.immediately)
          .simultaneousGesture(DragGesture(minimumDistance: 1).onChanged { drag in
            if abs(drag.translation.height) > abs(drag.translation.width) {
              viewModel.interruptInitialBottom()
            }
          })
          .onAppear { viewportHeight = viewportGeo.size.height }
          .task(id: showHistory ? ownerQuestionItems.first(where: { $0.selection.request.id == effectiveFocusedAskId })?.selection : nil) {
            guard showHistory, let requested = effectiveFocusedAskId, requested != lastFocusedAsk,
                  let target = ownerQuestionItems.first(where: { $0.selection.request.id == requested }) else { return }
            await Task.yield()
            guard !Task.isCancelled, showHistory, session.isValid else { return }
            lastFocusedAsk = requested
            viewModel.interruptInitialBottom()
            proxy.scrollTo(target.selection, anchor: .top)
          }
          .onChange(of: viewportGeo.size.height) { _, h in
            viewportHeight = h
            if viewModel.isFollowingBottom && !viewModel.rows.isEmpty {
              proxy.scrollTo(Self.bottomAnchorId, anchor: .bottom)
            }
          }
          .onPreferenceChange(ConversationVisibleRowPreferenceKey.self) { frames in
            handleScroll(frames, proxy: proxy)
          }
        }
        // The scroll view runs behind the floating header and dock (full bleed), so
        // row frames are measured against this reader: the band between header and dock.
        .coordinateSpace(name: Self.scrollSpaceName)

        if viewModel.isReconnecting {
          reconnectingPill
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .padding(.top, 8)
        }

        if showHistory && !viewModel.isFollowingBottom && !viewModel.rows.isEmpty {
          DeckHidden(editor: editor) { jumpToBottomButton }
            .padding(.trailing, 16)
            .padding(.bottom, 12)
            .transition(reduceMotion ? .opacity : .scale(scale: 0.85).combined(with: .opacity))
        }
      }
      .safeAreaInset(edge: .bottom, spacing: 0) {
        VStack(spacing: 0) {
          if showHistory, let actionError = viewModel.turnActionError {
            HStack(spacing: 8) {
              Image(systemName: "exclamationmark.triangle.fill")
                .fleetFont(.caption1)
                .foregroundStyle(FleetPalette.warn)
              Text(actionError)
                .fleetFont(.caption1)
                .foregroundStyle(FleetPalette.text)
                .frame(maxWidth: .infinity, alignment: .leading)
              Button {
                viewModel.dismissTurnActionError()
              } label: {
                Image(systemName: "xmark")
                  .font(.system(size: 11, weight: .semibold))
                  .foregroundStyle(FleetPalette.secondary)
                  .frame(minWidth: 28, minHeight: 28)
              }
              .buttonStyle(.plain)
              .accessibilityLabel(viewModel.strings.close)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 6)
            .frame(maxWidth: columnMaxWidth)
            .accessibilityIdentifier("conversationTurnActionError")
          }

          if showHistory && viewModel.showRetryBand {
            ConversationRetryBandView(
              phase: viewModel.effectiveRunPhase ?? "error",
              reason: viewModel.effectiveRunReason,
              nextWakeAt: viewModel.effectiveNextWakeAt,
              canSkipFailed: viewModel.canSkipFailedMessage,
              isBusy: viewModel.isRetryingTurn,
              strings: viewModel.strings,
              onRetryNow: { viewModel.retryTurnNow() },
              onRetryNewSession: { viewModel.retryTurnNewSession() },
              onSkipFailed: { viewModel.skipFailedMessage() }
            )
            .frame(maxWidth: columnMaxWidth)
            .padding(.horizontal, 16)
            .padding(.top, 6)
            .padding(.bottom, 2)
          }

          if showHistory { cliCard }

          if showHistory && viewModel.isTurning {
            DeckHidden(editor: editor) {
              VStack(spacing: 6) {
                if let followUp = viewModel.followUp {
                  ConversationFollowUpBubble(followUp: followUp, accent: accent, strings: viewModel.strings) {
                    if let id = followUp.rowId { viewModel.reveal(rowId: id) }
                  }
                }
                ConversationWorkingCapsule(
                  name: viewModel.commodoreName, step: viewModel.strings.stepLabel(viewModel.runStatus?.step),
                  strings: viewModel.strings
                )
                .frame(maxWidth: .infinity, alignment: .leading)
              }
              .frame(maxWidth: columnMaxWidth)
              .padding(.horizontal, 16)
              .padding(.top, 6)
              .padding(.bottom, 2)
            }
            .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
          }

          ConversationComposerView(
            viewModel: viewModel, host: host, attachments: attachmentStore, editor: editor,
            accent: accent, showHistory: showHistory, catalog: referenceCatalog, avatarBook: avatarBook,
            deckSpace: viewportHeight, attachmentStrings: attachmentStrings,
            onRetryChoice: { prompt, accepted in
              if accepted && showHistory && canSend && session.isValid && session.accessGrade == .full
                  && viewModel.sessionKey == session.sessionKey && viewModel.scopeKey.accountKey == session.accountKey
                  && viewModel.scopeKey.consoleKey == session.activeConsoleId {
                viewModel.confirmRetry(prompt)
              } else {
                viewModel.cancelRetry(prompt)
              }
            }
          )
          .frame(maxWidth: columnMaxWidth)
          .frame(maxWidth: .infinity)
        }
        .background {
          // Finish the fade above the translucent composer, not inside it.
          MobileHomeBottomVeil(color: canvasBackground)
            .padding(.top, -MobileHomeBottomVeil.fadeHeight)
        }
      }
      // Rows may not show between the composer and the keyboard, nor around the title floating above them.
      .mask { ConversationViewportMask() }
      .background(canvasBackground.ignoresSafeArea())
      .alert(
        viewModel.strings.clearHistoryConfirmTitle,
        isPresented: $viewModel.isConfirmingClearHistory
      ) {
        Button(viewModel.strings.cancel, role: .cancel) {
          viewModel.cancelClearHistory()
        }
        Button(viewModel.strings.clearHistoryConfirmAction, role: .destructive) {
          viewModel.confirmClearHistory()
        }
      } message: {
        Text(viewModel.strings.clearHistoryConfirmMessage)
      }
      // A history load or a send can update both values in the same pass.
      // Only follow the tail implicitly when there is no explicit restore.
      .onChange(of: ScrollUpdate(target: viewModel.scrollTarget, last: viewModel.rows.last)) { old, new in
        guard effectiveActive else { return }
        if old.target != new.target, let target = new.target {
          applyScrollTarget(target, proxy: proxy)
        } else if new.last != nil && viewModel.isFollowingBottom {
          proxy.scrollTo(Self.bottomAnchorId, anchor: .bottom)
        }
      }
    }
    .modifier(ChatFilePresentation(selection: $chatFile, members: [viewModel.scopeKey.commodoreId]))
    .onChange(of: host.timeline, initial: true) { _, context in viewModel.applyTimelineContext(context) }
    .onChange(of: host.view?.run) { _, run in
      if let run { viewModel.seedRunStatus(phase: run.phase, step: run.step) }
    }
    .onChange(of: viewModel.composerFocus) { _, _ in editor.focusAtEnd() }
    .onAppear {
      isVisible = true
      if let attentionStore {
        attentionItems = attentionStore.items
        attentionAccess = attentionStore.access
      }
      syncHostState()
    }
    .onReceive(attentionItemsPublisher) { items in
      attentionItems = items
    }
    .onReceive(attentionAccessPublisher) { access in
      attentionAccess = access
    }
    .onDisappear {
      isVisible = false
      viewModel.setActive(false)
      host.setActive(false)
    }
    .onChange(of: hostSignature) { _, _ in syncHostState() }
    .onChange(of: ownerRequest.wrappedValue, initial: true) { _, request in
      guard let request else { return }
      if let incoming = request.draft?.trimmingCharacters(in: .whitespacesAndNewlines),
         !incoming.isEmpty, viewModel.canSend {
        viewModel.fillDraft(incoming, preservingExisting: true)
      }
      if let objectiveId = request.objectiveId,
         ConversationProjector.isValidObjectiveId(objectiveId),
         session.isValid, session.accessGrade == .full,
         session.activeConsoleId == consoleId {
        onOpenObjective?(objectiveId)
      }
      ownerRequest.wrappedValue = nil
    }
  }

  private struct ScrollUpdate: Equatable {
    let target: ConversationScrollTarget?
    let last: ConversationTimelineRow?
  }

  private struct HostSignature: Equatable {
    let commodoreName: String?
    let canSend: Bool
    let isActive: Bool
    let window: UUID?
    let language: ConversationLanguage
  }

  private var hostSignature: HostSignature {
    HostSignature(
      commodoreName: commodoreName,
      canSend: canSend,
      isActive: effectiveActive,
      window: activation,
      language: resolvedLanguage
    )
  }

  private func syncHostState() {
    viewModel.updateHostState(
      commodoreName: commodoreName,
      canSend: canSend,
      isActive: effectiveActive,
      window: activation,
      language: resolvedLanguage
    )
    host.setActive(effectiveActive)
  }

  /// One card explains a CLI the Commodore cannot run on, before or after a message failed for it.
  @ViewBuilder
  private var cliCard: some View {
    let failure = viewModel.cliFailure.map { ConversationCliProblem(cause: $0, model: host.model) }
    if let problem = failure ?? host.cliProblem {
      ConversationCliCard(
        problem: problem, failed: failure != nil, isChecking: host.isCheckingCli,
        isRetrying: viewModel.isRetryingTurn, strings: viewModel.strings,
        recheck: host.cliProblem == nil ? nil : { host.recheckCli() },
        resend: failure == nil ? nil : { viewModel.retryTurnNow() }
      )
      .frame(maxWidth: columnMaxWidth)
      .padding(.horizontal, 16)
      .padding(.top, 6)
      .padding(.bottom, 2)
    }
  }

  private var openCommodoreAction: (@MainActor (String) -> Void)? {
    guard showHistory, canSend, let opener = commodoreOpener else { return nil }
    return { id in if opener.canOpen(id) { opener.open(id) } }
  }

  private func handleScroll(_ visibleRowFrames: [String: CGRect], proxy: ScrollViewProxy) {
    guard showHistory, viewportHeight > 0, let last = viewModel.rows.last, !visibleRowFrames.isEmpty else { return }
    if let target = restoringRow {
      guard let frame = visibleRowFrames[target.id] else { return }
      restoringRow = nil
      // ScrollViewReader aligns the same fraction of the row and the viewport.
      // After the lazy row has a height, restore its signed offset, not just its index.
      let space = viewportHeight - frame.height
      if abs(space) > 1, abs(frame.minY - target.offset) > 1 {
        proxy.scrollTo(target.id, anchor: UnitPoint(x: 0.5, y: target.offset / space))
        return
      }
    }
    // LazyVStack drops off-screen rows; a missing last row is not the bottom.
    if let bottom = visibleRowFrames[last.id], bottom.maxY - viewportHeight <= Self.bottomThreshold {
      viewModel.recordViewportPosition(topItemId: nil, topSeq: nil, topOffsetPt: 0, isAtBottom: true)
      return
    }
    let topCandidate = visibleRowFrames
      .filter { $0.value.maxY > 4 && $0.value.minY < viewportHeight }
      .min { $0.value.minY < $1.value.minY }
    if let (topId, frame) = topCandidate,
       let topRow = viewModel.rows.first(where: { $0.id == topId }) {
      viewModel.recordViewportPosition(
        topItemId: topRow.id,
        topSeq: topRow.seq,
        topOffsetPt: frame.minY,
        isAtBottom: false
      )
    }
  }

  private func applyScrollTarget(_ target: ConversationScrollTarget, proxy: ScrollViewProxy) {
    if target.isInitialBottom && !viewModel.beginInitialBottom(target) { return }
    let perform = {
      switch target.kind {
      case .bottom:
        restoringRow = nil
        proxy.scrollTo(Self.bottomAnchorId, anchor: .bottom)
      case .item(let id, let offsetPt, _):
        restoringRow = (id, offsetPt)
        proxy.scrollTo(id, anchor: .top)
      }
    }
    let animated: Bool
    switch target.kind {
    case .bottom(let a), .item(_, _, let a): animated = a
    }
    if animated {
      let anim: Animation = reduceMotion ? .easeOut(duration: 0.06) : .spring(duration: 0.47, bounce: 0.0)
      withAnimation(anim) { perform() }
    } else {
      perform()
    }
    viewModel.markInitialRestoreConsumed()
  }

  private var loadOlderHeader: some View {
    Button { viewModel.loadOlder() } label: {
      HStack(spacing: 6) {
        if viewModel.isLoadingOlder {
          ProgressView().controlSize(.small)
          Text(viewModel.strings.loadingOlder)
        } else {
          Image(systemName: "arrow.up.circle")
          Text(viewModel.strings.loadOlder)
        }
      }
      .fleetFont(.footnote, weight: .medium)
      .foregroundStyle(FleetPalette.secondary)
      .padding(.horizontal, 14)
      .padding(.vertical, 8)
      .background(.ultraThinMaterial, in: Capsule())
    }
    .buttonStyle(.plain)
    .disabled(viewModel.isLoadingOlder)
    .padding(.top, 4)
    .accessibilityIdentifier("conversationLoadOlderButton")
  }

  private var initialLoadingView: some View {
    VStack(spacing: 10) {
      ProgressView()
      Text(viewModel.strings.loadingConversation).fleetFont(.footnote).foregroundStyle(FleetPalette.secondary)
    }
    .frame(maxWidth: .infinity)
    .padding(.vertical, 48)
    .accessibilityIdentifier("conversationLoadingView")
  }

  private var emptyStateView: some View {
    Text(viewModel.strings.emptyConversation)
      .fleetFont(.footnote)
      .foregroundStyle(FleetPalette.secondary)
      .multilineTextAlignment(.center)
      .padding(.horizontal, 24)
      .padding(.vertical, 48)
      .accessibilityIdentifier("conversationEmptyView")
  }

  private func loadErrorView(_ message: String) -> some View {
    VStack(spacing: 10) {
      Image(systemName: "exclamationmark.triangle").font(.title3).foregroundStyle(FleetPalette.warn)
      Text(message).fleetFont(.footnote).foregroundStyle(FleetPalette.secondary).multilineTextAlignment(.center)
      Button(viewModel.strings.retryButtonLabel) { viewModel.retryInitialLoad() }
        .fleetFont(.body)
        .buttonStyle(.bordered).controlSize(.small)
    }
    .frame(maxWidth: .infinity)
    .padding(.horizontal, 24)
    .padding(.vertical, 40)
    .accessibilityIdentifier("conversationLoadErrorView")
  }

  private var reconnectingPill: some View {
    HStack(spacing: 6) {
      ProgressView().controlSize(.mini)
      Text(viewModel.strings.reconnectingBanner).fleetFont(.caption1, weight: .medium).lineLimit(1)
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 6)
    .background(.ultraThinMaterial, in: Capsule())
    .overlay(Capsule().strokeBorder(FleetPalette.warn.opacity(0.35), lineWidth: 0.5))
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("conversationReconnectingPill")
  }

  private var jumpToBottomButton: some View {
    Button { viewModel.jumpToBottom() } label: {
      HStack(spacing: 4) {
        if viewModel.unreadCountBelow > 0 {
          Text("\(min(viewModel.unreadCountBelow, 99))")
            .fleetFont(.caption2, weight: .bold)
            .monospacedDigit()
            .foregroundStyle(FleetPalette.inverse)
            .padding(.horizontal, 5)
            .padding(.vertical, 2)
            .background(FleetPalette.text, in: Capsule())
        }
        Image(systemName: "chevron.down")
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(FleetPalette.text)
      }
      .padding(.horizontal, viewModel.unreadCountBelow > 0 ? 10 : 11)
      .padding(.vertical, 10)
      .background(.regularMaterial, in: Capsule())
      .shadow(color: .black.opacity(colorScheme == .dark ? 0.35 : 0.12), radius: 6, y: 2)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(viewModel.strings.jumpToBottomLabel)
    .accessibilityIdentifier("conversationJumpToBottomButton")
  }

  private var canvasBackground: Color { ConversationCanvas.color }
}

private struct ConversationRowView: View {
  let row: ConversationTimelineRow
  let accent: ConversationAccent
  let availableWidth: CGFloat
  let strings: ConversationStrings
  let commodoreId: String
  let commodoreName: String
  let attachmentTransport: (any AttachmentTransport)?
  let attachmentStrings: AttachmentStrings
  let avatarBook: [String: MongleLook]
  let isRecentlySent: Bool
  let onOpenObjective: (@MainActor (String) -> Void)?
  let onOpenCommodore: (@MainActor (String) -> Void)?
  let onQuote: ((ConversationQuote) -> Void)?
  var openUIPorts = OpenUIPorts()

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.fleetFontScale) private var fontScale
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @State private var arrived: Bool = false

  @ScaledMetric(relativeTo: .body) private var messageSize: CGFloat = 16
  private var bubbleRadius: CGFloat { colorScheme == .dark ? 22 : 18 }

  private var scaledMessageSize: CGFloat {
    fontScale.scaledSize(messageSize)
  }

  var body: some View {
    VStack(spacing: 8) {
      switch row.item {
      case .humanMessage(_, _, let at, let text, let quotes, let references, let state, let note, let messageId, let attachmentsList, let attachments):
        let lead = references.first(where: \.isLeadObjective)
        let leadTitle = lead?.title.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let hasInteractiveObjectives = onOpenObjective != nil && lead?.openableObjectiveId != nil
        let previewTargets: [AttachmentPreviewTarget] = {
          guard let messageId, !messageId.isEmpty, !attachmentsList.isEmpty else { return [] }
          return attachmentsList.map {
            .commodore(commodoreId: commodoreId, messageId: messageId, attachmentId: $0.id)
          }
        }()
        HStack(spacing: 0) {
          Spacer(minLength: 0)
          VStack(alignment: .trailing, spacing: 4) {
            VStack(alignment: .leading, spacing: 6) {
              if !previewTargets.isEmpty {
                AttachmentMessageStripView(
                  targets: previewTargets,
                  transport: attachmentTransport,
                  strings: attachmentStrings
                )
              } else if attachments > 0 {
                Label(strings.attachmentsCount(attachments), systemImage: "photo")
                  .fleetFont(.caption1, weight: .medium)
                  .foregroundStyle(accent.ink)
              }
              if !quotes.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                  ForEach(quotes) { quote in
                    HStack(alignment: .top, spacing: 6) {
                      RoundedRectangle(cornerRadius: 1.5)
                        .fill(accent.ink.opacity(0.45))
                        .frame(width: 2.5)
                      VStack(alignment: .leading, spacing: 2) {
                        Text(quote.sourceLabel)
                          .fleetFont(.caption2, weight: .semibold)
                          .foregroundStyle(accent.ink.opacity(0.75))
                          .lineLimit(1)
                        Text(quote.excerpt)
                          .fleetFont(.caption1)
                          .foregroundStyle(accent.ink.opacity(0.9))
                          .lineLimit(3)
                        if let note = quote.note, !note.isEmpty {
                          Text(note)
                            .fleetFont(.caption2)
                            .foregroundStyle(accent.ink.opacity(0.75))
                        }
                      }
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 5)
                    .background(accent.ink.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                  }
                }
              }
              if !leadTitle.isEmpty {
                if let open = onOpenObjective, let objId = lead?.openableObjectiveId {
                  Button { open(objId) } label: {
                    Text(verbatim: "@\(leadTitle)")
                      .fleetFont(.caption1, weight: .semibold)
                      .underline()
                      .foregroundStyle(accent.ink)
                      .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                  }
                  .buttonStyle(.plain)
                  .accessibilityIdentifier("conversationObjectiveRef:\(objId)")
                } else {
                  Text(verbatim: "@\(leadTitle)")
                    .fleetFont(.caption1, weight: .semibold)
                    .foregroundStyle(accent.ink)
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                }
              }
              if !text.isEmpty { personText(text, references: references) }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .background(accent.bubble, in: RoundedRectangle(cornerRadius: bubbleRadius))
            .contextMenu {
              if let onQuote, !text.isEmpty {
                Button {
                  onQuote(ConversationQuote(excerpt: text, sourceLabel: strings.youName))
                } label: {
                  Label(strings.quoteActionLabel, systemImage: "quote.bubble")
                }
              }
              if !text.isEmpty {
                Button {
                  UIPasteboard.general.string = text
                } label: {
                  Label(strings.copyActionLabel, systemImage: "doc.on.doc")
                }
              }
            }
            .opacity(isRecentlySent && !arrived ? 0.0 : 1.0)
            .offset(y: isRecentlySent && !arrived && !reduceMotion ? 26 : 0)
            .scaleEffect(isRecentlySent && !arrived && !reduceMotion ? 0.96 : 1.0, anchor: .bottomTrailing)

            if let badge = deliveryBadge(state: state, note: note) {
              Text(badge.text)
                .fleetFont(.caption2, weight: .medium)
                .foregroundStyle(badge.warn ? FleetPalette.warn : Color.secondary)
                .padding(.trailing, 4)
            }
          }
          .frame(maxWidth: max(0, min(680, availableWidth * 0.82, availableWidth - 48)), alignment: .trailing)
        }
        .accessibilityElement(children: hasInteractiveObjectives ? .contain : .combine)
        .accessibilityLabel("\(strings.youName), \(strings.clockTime(ms: at)), \(text)")
        .accessibilityActions {
          ForEach(references.filter { !$0.isLeadObjective && canOpen($0) }) { reference in
            Button("\(strings.openLabel) \(reference.title)") { open(reference) }
          }
        }

      case .commodoreMessage(_, _, let at, let text, let report, let isStreaming):
        let objectives = report?.objectives.filter { !$0.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } ?? []
        let hasInteractiveObjectives = !isStreaming
          && onOpenObjective != nil
          && objectives.contains { $0.openableObjectiveId != nil }
        let spokenGoals = hasInteractiveObjectives ? [] : objectives.map(strings.reportObjectiveText)
        let spokenText = spokenGoals.isEmpty ? text : (spokenGoals + [text]).filter { !$0.isEmpty }.joined(separator: ", ")
        // An OpenUI reply exposes its own buttons and fields; VoiceOver must not read the source.
        let hasFileLinks = !isStreaming && openUIPorts.openFile != nil && text.contains("[")
        let hasOpenUI = !text.isEmpty && OpenUIMessageSplitter.openUISegments(text, openUI: true) != nil
        HStack(spacing: 0) {
          VStack(alignment: .leading, spacing: 8) {
            if !objectives.isEmpty {
              VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(objectives.enumerated()), id: \.offset) { _, obj in
                  let rowContent = Text(reportLine(obj))
                    .fleetFont(.caption1, weight: .semibold)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                  if !isStreaming, let open = onOpenObjective, let objId = obj.openableObjectiveId {
                    Button { open(objId) } label: {
                      HStack(spacing: 4) {
                        rowContent
                        Image(systemName: "chevron.right")
                          .font(.system(size: 10, weight: .semibold))
                          .foregroundStyle(FleetPalette.secondary)
                          .accessibilityHidden(true)
                      }
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("conversationReportObjective:\(objId)")
                  } else {
                    rowContent
                  }
                }
              }
            }

            if !text.isEmpty {
              let ink = FleetPalette.text
              FleetMessageBodyView(
                raw: text, isStreaming: isStreaming, openui: true, isKorean: strings.language == .ko,
                fontSize: scaledMessageSize, foreground: ink, ports: openUIPorts
              )
            }

            if isStreaming {
              HStack(spacing: 4) {
                Circle().fill(FleetPalette.aurora.opacity(0.7)).frame(width: 6, height: 6)
                Text(strings.writingLabel).fleetFont(.caption2).foregroundStyle(FleetPalette.secondary)
              }
            }
          }
          .padding(.horizontal, 16)
          .padding(.vertical, 13)
          .background(FleetPalette.agentBubble, in: RoundedRectangle(cornerRadius: bubbleRadius))
          .contextMenu {
            if !isStreaming, let onQuote, !text.isEmpty {
              Button {
                onQuote(ConversationQuote(excerpt: text, sourceLabel: commodoreName))
              } label: {
                Label(strings.quoteActionLabel, systemImage: "quote.bubble")
              }
            }
            if !text.isEmpty {
              Button {
                UIPasteboard.general.string = text
              } label: {
                Label(strings.copyActionLabel, systemImage: "doc.on.doc")
              }
            }
          }
          .frame(maxWidth: 680, alignment: .leading)
          Spacer(minLength: 36)
        }
        .accessibilityElement(children: hasInteractiveObjectives || hasOpenUI || hasFileLinks ? .contain : .combine)
        .accessibilityLabel(hasOpenUI || hasFileLinks
          ? "\(strings.commodoreName), \(strings.clockTime(ms: at))"
          : "\(strings.commodoreName), \(strings.clockTime(ms: at)), \(spokenText)")

      case .note(_, _, _, let text, let isWarning):
        Text(text)
          .fleetFont(.caption1)
          .foregroundStyle(isWarning ? FleetPalette.warn : Color.secondary)
          .multilineTextAlignment(.center)
          .padding(.horizontal, 12)
          .padding(.vertical, 4)
          .frame(maxWidth: .infinity, alignment: .center)

      case .relay(_, _, let at, let relay):
        ConversationRelayCard(relay: relay, time: strings.clockTime(ms: at), avatarBook: avatarBook, strings: strings,
                              transport: attachmentTransport, attachmentStrings: attachmentStrings,
                              onOpenCommodore: onOpenCommodore, onOpenObjective: onOpenObjective)

      case .question(_, _, let at, let record):
        ConversationQuestionCard(record: record, time: strings.clockTime(ms: at), strings: strings,
                                 onOpenObjective: onOpenObjective)

      case .media(_, _, _, let items):
        ConversationMediaCard(commodoreId: commodoreId, items: items, strings: strings, transport: attachmentTransport,
                              attachmentStrings: attachmentStrings)
      }
    }
    .onChange(of: isRecentlySent, initial: true) { _, sent in
      if sent {
        arrived = false
        let anim: Animation = reduceMotion ? .easeOut(duration: 0.06) : .spring(duration: 0.47, bounce: 0.0)
        withAnimation(anim) { arrived = true }
      }
    }
  }

  @ViewBuilder
  private func personText(_ text: String, references: [ConversationStructuredReference]) -> some View {
    let candidates = references.filter { !$0.isLeadObjective }.map { reference in
      ComposerCandidate(id: reference.slotId, name: reference.title, label: reference.title,
                        reference: reference.composerReference)
    }
    let document = ComposerDocument.message(text, ordered: candidates)
    if document.chips.isEmpty {
      Text(verbatim: text).font(.system(size: scaledMessageSize)).lineSpacing(scaledMessageSize * 0.25)
        .foregroundStyle(accent.ink).textSelection(.enabled)
    } else {
      ReferenceTextView(
        document: .constant(document), candidates: candidates,
        avatar: { slot in
          AnyView(ConversationReferenceMark(reference: candidates.first { $0.id == slot }?.reference,
                                            avatarBook: avatarBook, size: 16))
        },
        fontSize: scaledMessageSize, foreground: UIColor(accent.ink),
        onOpen: { chip in if let reference = references.first(where: { $0.slotId == chip.id }) { open(reference) } }
      )
    }
  }

  private func canOpen(_ reference: ConversationStructuredReference) -> Bool {
    switch reference.kind {
    case .objective: return onOpenObjective != nil && reference.openableObjectiveId != nil
    case .commodore: return onOpenCommodore != nil
    default: return false
    }
  }

  private func open(_ reference: ConversationStructuredReference) {
    guard canOpen(reference) else { return }
    if reference.kind == .commodore { onOpenCommodore?(reference.targetId) }
    else if let id = reference.openableObjectiveId { onOpenObjective?(id) }
  }

  private func reportLine(_ goal: ConversationReportObjective) -> AttributedString {
    var line = AttributedString(goal.title)
    guard let action = strings.reportObjectiveStateLabel(goal.state) else { return line }
    let active = ["planning", "started", "steer", "extend", "followup_retry"].contains(goal.state ?? "")
    var suffix = AttributedString(" · \(action)")
    suffix.font = Font(fontScale.preferredFont(for: .caption1, dynamicTypeSize: dynamicTypeSize)).weight(.medium)
    suffix.foregroundColor = active ? FleetPalette.aurora : FleetPalette.secondary
    line.append(suffix)
    return line
  }

  private func deliveryBadge(state: ConversationDeliveryState, note: String?) -> (text: String, warn: Bool)? {
    if let note, !note.isEmpty { return (note, true) }
    switch state {
    case .delivered: return nil
    case .pending: return (strings.pendingBadge, false)
    case .undelivered: return (strings.undeliveredBadge, true)
    case .skipped: return (strings.messageSkipped, true)
    case .cliBlocked: return (strings.messageNotSent, true)
    }
  }
}

private struct ConversationRetryBandView: View {
  let phase: String
  let reason: String?
  let nextWakeAt: Double?
  let canSkipFailed: Bool
  let isBusy: Bool
  let strings: ConversationStrings
  let onRetryNow: () -> Void
  let onRetryNewSession: () -> Void
  let onSkipFailed: () -> Void

  @Environment(\.colorScheme) private var colorScheme

  private var statusText: String {
    var parts: [String] = []
    if phase == "error" {
      parts.append(strings.errorLabel)
    }
    if let reason, !reason.isEmpty {
      parts.append(strings.failureSummary(code: reason, detail: nil))
    }
    if phase == "retrying", let nextWakeAt {
      parts.append(strings.retryingAt(time: strings.clockTime(ms: nextWakeAt)))
    }
    return parts.isEmpty ? strings.errorLabel : parts.joined(separator: " · ")
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 6) {
        Image(systemName: phase == "error" ? "exclamationmark.triangle.fill" : "arrow.clockwise.circle")
          .fleetFont(.caption1)
          .foregroundStyle(phase == "error" ? FleetPalette.coral : FleetPalette.warn)
        Text(statusText)
          .fleetFont(.caption1, weight: .medium)
          .foregroundStyle(FleetPalette.text)
          .fixedSize(horizontal: false, vertical: true)
      }
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 8) {
          Button(strings.retryNowLabel, action: onRetryNow)
            .buttonStyle(.bordered)
            .controlSize(.small)
            .disabled(isBusy)
            .accessibilityIdentifier("conversationRetryNowButton")
          Button(strings.retryNewSessionLabel, action: onRetryNewSession)
            .buttonStyle(.bordered)
            .controlSize(.small)
            .disabled(isBusy)
            .accessibilityIdentifier("conversationRetryNewSessionButton")
          if canSkipFailed {
            Button(strings.skipFailedLabel, action: onSkipFailed)
              .buttonStyle(.bordered)
              .controlSize(.small)
              .disabled(isBusy)
              .accessibilityIdentifier("conversationSkipFailedButton")
          }
        }
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .background(
      FleetPalette.panel,
      in: RoundedRectangle(cornerRadius: 14, style: .continuous)
    )
    .overlay(
      RoundedRectangle(cornerRadius: 14, style: .continuous)
        .strokeBorder((phase == "error" ? FleetPalette.coral : FleetPalette.warn).opacity(0.35), lineWidth: 1)
    )
    .accessibilityIdentifier("conversationRetryBand")
  }
}

/// What the running turn is doing. Stopping it is the composer's button.
private struct ConversationWorkingCapsule: View {
  let name: String
  let step: String?
  let strings: ConversationStrings
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var pulse: Bool = false

  var body: some View {
    HStack(spacing: 8) {
      HStack(spacing: 3) {
        ForEach(0..<3, id: \.self) { index in
          Circle()
            .fill(FleetPalette.aurora)
            .frame(width: 5, height: 5)
            .opacity(pulse ? 1.0 : 0.32)
            .animation(
              reduceMotion ? nil : .easeInOut(duration: 0.7).repeatForever(autoreverses: true).delay(Double(index) * 0.16),
              value: pulse
            )
        }
      }
      .accessibilityHidden(true)
      if let step {
        Text(name).lineLimit(1)
        Text(step).foregroundStyle(FleetPalette.text).lineLimit(1).layoutPriority(1)
      } else {
        Text(strings.workingLabel(name: name)).lineLimit(1)
      }
    }
    .fleetFont(.caption1, weight: .medium)
    .foregroundStyle(FleetPalette.secondary)
    .padding(.horizontal, 12)
    .padding(.vertical, 5)
    .background(.ultraThinMaterial, in: Capsule())
    .onAppear { pulse = true }
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("conversationWorkingCapsule")
  }
}

/// Hides what would sit on top of, or crowd out, an open `@` or `/` deck.
private struct DeckHidden<Content: View>: View {
  @ObservedObject var editor: ReferenceEditorState
  @ViewBuilder let content: () -> Content

  var body: some View { if editor.token == nil { content() } }
}

/// The visible band of the history: from below the floating title down to the keyboard, with a
/// short fade so a bubble does not end in a hard line under the title.
private struct ConversationViewportMask: View {
  var body: some View {
    VStack(spacing: 0) {
      LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom).frame(height: 10)
      Rectangle()
    }
  }
}

private struct ConversationVisibleRowPreferenceKey: PreferenceKey {
  static var defaultValue: [String: CGRect] = [:]
  static func reduce(value: inout [String: CGRect], nextValue: () -> [String: CGRect]) {
    value.merge(nextValue(), uniquingKeysWith: { _, new in new })
  }
}
