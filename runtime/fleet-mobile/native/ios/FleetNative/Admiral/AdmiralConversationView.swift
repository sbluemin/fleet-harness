import SwiftUI
import UIKit

/// Full-bleed native Admiral 1:1 conversation screen with welcome hero, C-A01 filtered transcript,
/// OpenUI Commodore/TaskForce Mongle resolution, `#3737` fixed planning & recall banners,
/// single-decision Approval/Ask dock, `@`/`/` reference composer, and Activity/Tools/Look sheets.
struct AdmiralConversationView: View {
  let session: ConsoleSessionHandle
  @ObservedObject var store: AdmiralStore
  let isSplit: Bool
  let onBack: () -> Void
  var onOpenDrawer: (() -> Void)? = nil
  let onOpenCommodore: (String) -> Void
  let onOpenTaskForce: (String) -> Void
  let onOpenObjective: (_ commodoreId: String, _ objectiveId: String) -> Void

  @ObservedObject private var draft: AdmiralDraft
  @ObservedObject private var attachmentStore: AttachmentComposerStore
  @StateObject private var editorState: ReferenceEditorState
  @State private var isActivitySheetPresented = false
  @State private var activityTaskId: String?
  @State private var pickingImage = false
  @State private var isToolsSheetPresented = false
  @State private var isLookSheetPresented = false
  @State private var showClearConfirm = false
  @State private var showFullCommandConfirm = false
  @State private var bannerError: String?
  @State private var scrollToBottomNonce: Int = 0

  @Environment(\.commodoreDetailAvatarBook) private var loadedAvatarBook
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
  @Environment(\.fleetAppLightMotion) private var appLightMotion
  @Environment(\.fleetFontScale) private var fontScale

  private var avatarBook: [String: MongleLook] { loadedAvatarBook ?? [:] }
  private var reduceMotion: Bool { systemReduceMotion || appLightMotion }
  private var strings: AdmiralStrings { AdmiralStrings() }
  @ScaledMetric(relativeTo: .body) private var messageSize: CGFloat = 16
  private var scaledMessageSize: CGFloat { fontScale.scaledSize(messageSize) }

  init(
    session: ConsoleSessionHandle,
    store: AdmiralStore,
    isSplit: Bool,
    onBack: @escaping () -> Void,
    onOpenDrawer: (() -> Void)? = nil,
    onOpenCommodore: @escaping (String) -> Void,
    onOpenTaskForce: @escaping (String) -> Void,
    onOpenObjective: @escaping (_ commodoreId: String, _ objectiveId: String) -> Void
  ) {
    self.session = session
    self.store = store
    self.isSplit = isSplit
    self.onBack = onBack
    self.onOpenDrawer = onOpenDrawer
    self.onOpenCommodore = onOpenCommodore
    self.onOpenTaskForce = onOpenTaskForce
    self.onOpenObjective = onOpenObjective
    self.draft = store.draft
    self.attachmentStore = store.draft.attachments
    let editor = ReferenceEditorState()
    editor.allowsCommands = true
    _editorState = StateObject(wrappedValue: editor)
  }

  private var attentionIsError: Bool {
    store.run.phase == .error || store.star.reason == "admiral_turn_error"
  }

  private var isShowingWelcomeHero: Bool {
    !store.hasVisibleTranscript && !store.loading
  }

  /// C-A07: OpenUIPorts with live Commodore & TaskForce Mongle avatar resolution,
  /// `commodores + delegations` objective owner union, and newline-appending draft action.
  private var openUIPorts: OpenUIPorts {
    let state = store.state
    let book = avatarBook
    let taskforces = state?.taskforces ?? []
    let isKorean = strings.isKorean

    return OpenUIPorts(
      send: { prompt in
        Task {
          let ok = await store.sendMessage(text: prompt)
          if ok { scrollToBottomNonce += 1 }
        }
      },
      draft: { prompt in
        appendToDraft(prompt)
      },
      canOpen: { raw in
        if raw.hasPrefix("taskforce:") {
          let id = String(raw.dropFirst("taskforce:".count))
          return !id.isEmpty
        }
        switch ConversationOpenUITarget.parse(raw) {
        case .commodore: return true
        case .objective(let id): return AdmiralProjections.resolveObjectiveOwner(id, state: state) != nil
        case .mission, nil: return false
        }
      },
      open: { raw in
        if raw.hasPrefix("taskforce:") {
          let id = String(raw.dropFirst("taskforce:".count))
          if !id.isEmpty { onOpenTaskForce(id) }
          return
        }
        switch ConversationOpenUITarget.parse(raw) {
        case .commodore(let id):
          onOpenCommodore(id)
        case .objective(let id):
          if let ownerId = AdmiralProjections.resolveObjectiveOwner(id, state: state) {
            onOpenObjective(ownerId, id)
          }
        case .mission, nil:
          break
        }
      },
      resolveObjective: { id in
        guard let summary = AdmiralProjections.resolveObjectiveSummary(id, state: state) else { return nil }
        let badge: String? = summary.missionsTotal > 0
          ? strings.objectiveProgress(done: summary.missionsDone, total: summary.missionsTotal, mode: summary.executionMode)
          : nil
        return ObjectiveLinkPreview(
          title: summary.title,
          subtitle: nil,
          badge: badge,
          executionMode: summary.executionMode
        )
      },
      resolveCommodore: { id in
        let info = state?.commodores.first { $0.commodoreId == id }
        let fallbackAlias = state?.delegations.first { $0.commodoreId == id }?.commodoreAlias
        let title = info?.displayName ?? (fallbackAlias?.isEmpty == false ? fallbackAlias! : (isKorean ? "사령관" : "Commodore"))
        let subtitle: String = {
          if let info {
            if info.needsAttention || info.openAsks > 0 {
              return isKorean ? "확인 필요" : "Needs attention"
            }
            if info.phase == "turn" || info.activeDelegationCount > 0 {
              return isKorean ? "진행 중" : "Working"
            }
            if let theater = info.theaters.first, !theater.isEmpty {
              return theater
            }
          }
          return ""
        }()
        let avatarState = (info?.phase == "turn") ? "running" : (info?.phase == "error" ? "error" : "idle")
        return OpenUICommodorePreview(
          title: title,
          subtitle: subtitle,
          avatar: AdmiralProjections.mongleInput(
            commodoreId: id,
            taskforceId: nil,
            taskforces: taskforces,
            avatarBook: book,
            state: avatarState,
            size: 32
          )
        )
      },
      resolveTaskforce: { id in
        let tf = taskforces.first { $0.taskforceId == id }
        let title = tf?.name ?? (isKorean ? "태스크포스" : "TaskForce")
        let subtitle = tf?.topic ?? ""
        return OpenUICommodorePreview(
          title: title,
          subtitle: subtitle,
          avatar: AdmiralProjections.mongleInput(
            commodoreId: nil,
            taskforceId: id,
            taskforces: taskforces,
            avatarBook: book,
            state: (tf?.activeDelegationCount ?? 0) > 0 ? "running" : "idle",
            size: 32
          ),
          taskforceMemberIds: tf?.memberCommodoreIds ?? [],
          avatarBook: book
        )
      }
    )
  }

  private func appendToDraft(_ prompt: String) {
    let trimmedIncoming = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmedIncoming.isEmpty else { return }
    let existing = draft.document.text.trimmingCharacters(in: .whitespacesAndNewlines)
    if existing.isEmpty {
      draft.document = ComposerDocument(trimmedIncoming)
    } else {
      var next = draft.document
      let endRange = NSRange(location: next.text.utf16.count, length: 0)
      next.replace(endRange, with: "\n" + trimmedIncoming)
      draft.document = next
    }
    editorState.focusAtEnd()
  }

  var body: some View {
    let accent = FleetPalette.text

    Group {
      if store.isPlanStageOpen, let activePlan = store.planning {
        AdmiralPlanView(
          session: session,
          store: store,
          plan: activePlan,
          avatarBook: avatarBook,
          onLeave: { store.leavePlanStage() }
        )
        .transition(reduceMotion ? .identity : .opacity)
      } else {
        conversationMainBody(accent: accent)
          .transition(reduceMotion ? .identity : .opacity)
      }
    }
    .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: store.isPlanStageOpen)
    .onAppear {
      store.setConversationVisible(true)
    }
    .onDisappear {
      store.setConversationVisible(false)
    }
  }

  private func conversationMainBody(accent: Color) -> some View {
    GeometryReader { proxy in
      VStack(spacing: 0) {
        topHeaderBar

        // #3737 Fixed top banners (never scroll away)
        if let recallResult = store.lastRecallResult {
          recallResultBanner(recallResult, accent: accent)
        }
        if let bannerError, !bannerError.isEmpty {
          HStack(spacing: 8) {
            Text(bannerError)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.coral)
              .lineLimit(2)
            Spacer(minLength: 4)
            Button {
              self.bannerError = nil
            } label: {
              Image(systemName: "xmark")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(FleetPalette.coral)
            }
            .buttonStyle(.plain)
          }
          .padding(.horizontal, FleetSpace.screen)
          .padding(.vertical, FleetSpace.s)
        }

        ZStack {
          if isShowingWelcomeHero {
            welcomeHeroView
          } else {
            transcriptScrollView
          }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)

        // Single-decision docked Approvals / Open Asks above composer
        AdmiralDecisionDockView(
          store: store,
          style: store.style,
          avatarBook: avatarBook,
          availableHeight: proxy.size.height,
          isComposerFocused: editorState.isFocused,
          onOpenCommodore: onOpenCommodore,
          onOpenTaskForce: onOpenTaskForce,
          onOpenObjective: onOpenObjective
        )
        .layoutPriority(1)

        composerDock
      }
      .frame(width: proxy.size.width, height: proxy.size.height)
    }
    .background(FleetPalette.canvas.ignoresSafeArea())
    .tint(accent)
    .modifier(AttachmentPhotoPicker(isPresented: $pickingImage, store: attachmentStore))
    .sheet(isPresented: $isActivitySheetPresented, onDismiss: { activityTaskId = nil }) {
      AdmiralActivitySheetView(
        store: store,
        style: store.style,
        avatarBook: avatarBook,
        openUIPorts: openUIPorts,
        initialTaskId: activityTaskId,
        onFocusApprovals: {
          isActivitySheetPresented = false
          store.preferredDecisionFocus = .approvals
        },
        onDecideAsk: { delId, askId in
          isActivitySheetPresented = false
          store.preferredDecisionFocus = .asks
          store.focusedAskKey = "\(delId):\(askId)"
        },
        onOpenCommodore: { cid in
          isActivitySheetPresented = false
          onOpenCommodore(cid)
        },
        onOpenTaskForce: { tfId in
          isActivitySheetPresented = false
          onOpenTaskForce(tfId)
        },
        onOpenObjective: { cid, oid in
          isActivitySheetPresented = false
          onOpenObjective(cid, oid)
        },
        onDismiss: { isActivitySheetPresented = false }
      )
      .presentationDetents([.medium, .large])
      .presentationDragIndicator(.visible)
    }
    .sheet(isPresented: $isToolsSheetPresented) {
      AdmiralToolsSheetView(
        store: store,
        style: store.style,
        onDismiss: { isToolsSheetPresented = false }
      )
      .presentationDetents([.medium, .large])
      .presentationDragIndicator(.visible)
    }
    .sheet(isPresented: $isLookSheetPresented) {
      AdmiralLookSheetView(
        store: store,
        onDismiss: { isLookSheetPresented = false }
      )
      .presentationDetents([.large])
      .presentationDragIndicator(.visible)
    }
    .confirmationDialog(
      strings.clearConfirmTitle,
      isPresented: $showClearConfirm,
      titleVisibility: .visible
    ) {
      Button(strings.clearConfirmAction, role: .destructive) {
        Task { _ = await store.clearConversation() }
      }
      Button(strings.cancel, role: .cancel) {}
    } message: {
      Text(strings.clearConfirmDetail)
    }
    .alert(strings.fullCommandConfirmTitle, isPresented: $showFullCommandConfirm) {
      Button(strings.fullCommandConfirmAction, role: .destructive) {
        bannerError = nil
        Task {
          if let err = await store.setCommandMode(.full) {
            bannerError = strings.errorMessage(code: err.code, retriedBy: err.retriedBy, context: .command)
          }
        }
      }
      .accessibilityIdentifier("admiralFullCommandConfirmButton")
      Button(strings.cancel, role: .cancel) {}
    } message: {
      Text(strings.fullCommandConfirmMessage)
    }
  }

  // MARK: - Floating Top Bar (narrow-width 1-line safe)

  private var topHeaderBar: some View {
    FleetTopBar {
      if isSplit, let onOpenDrawer {
        Button(action: onOpenDrawer) { FleetBarIcon(symbol: "line.3.horizontal") }
          .buttonStyle(.plain)
          .accessibilityLabel(strings.isKorean ? "메뉴 열기" : "Open menu")
          .accessibilityIdentifier("admiralDrawerButton")
      } else {
        Button(action: onBack) { FleetBarIcon(symbol: "chevron.left") }
          .buttonStyle(.plain)
          .accessibilityLabel(strings.back)
          .accessibilityIdentifier("admiralBackButton")
      }
    } center: {
      Button {
        editorState.view?.resignFirstResponder()
        isLookSheetPresented = true
      } label: {
        HStack(spacing: FleetSpace.s) {
          AdmiralStarAvatarView(style: store.style, starState: store.star.state, activity: store.run.step,
                                attentionIsError: attentionIsError, size: 28)
          Text(strings.admiralName).fleetText(.body, weight: .medium).foregroundStyle(FleetPalette.text).lineLimit(1)
        }
        .frame(minHeight: FleetSpace.touch)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("\(strings.admiralName), \(strings.starSubtitle(star: store.star, run: store.run))")
      .accessibilityHint(strings.lookTapHint)
      .accessibilityIdentifier("admiralHeaderAvatarButton")
    } trailing: {
      Menu {
        Button {
          editorState.view?.resignFirstResponder()
          isActivitySheetPresented = true
        } label: { Label(strings.activityTitle, systemImage: "list.bullet.rectangle") }
          .accessibilityIdentifier("admiralActivityButton")
        Button {
          editorState.view?.resignFirstResponder()
          isToolsSheetPresented = true
        } label: { Label(strings.toolsTitle, systemImage: "slider.horizontal.3") }
          .accessibilityIdentifier("admiralToolsButton")
        if !isSplit {
          Button(action: onBack) { Label(strings.isKorean ? "대화 목록" : "Conversations", systemImage: "list.bullet") }
        }
      } label: { FleetBarIcon(symbol: "ellipsis") }
        .accessibilityLabel(strings.isKorean ? "대화 메뉴" : "Conversation menu")
        .accessibilityIdentifier("admiralMenu")
    }
  }

  // MARK: - #3737 Fixed Top Banners

  private func planningBanner(plan: AdmiralPlan, accent: Color) -> some View {
    let trimmedName = plan.name.trimmingCharacters(in: .whitespacesAndNewlines)
    let bannerTitle = trimmedName.isEmpty ? strings.planningBanner : "〈\(trimmedName)〉 \(strings.planningBanner)"

    return Button {
      editorState.view?.resignFirstResponder()
      MobileHomeHaptics.selection()
      enterPlanning()
    } label: {
      HStack(spacing: 8) {
        Image(systemName: "map.fill")
          .font(.system(size: 12, weight: .semibold))
          .foregroundStyle(accent)
        Text(bannerTitle)
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.text)
          .lineLimit(1)
          .truncationMode(.tail)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
      .padding(.horizontal, 14)
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .background(FleetPalette.panel)
    .overlay(alignment: .top) {
      Rectangle().fill(MobileHomePalette.hairline).frame(height: 1)
    }
    .accessibilityIdentifier("admiralPlanningResumeButton")
  }

  private func recallResultBanner(_ result: AdmiralRecallResult, accent: Color) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .top, spacing: 8) {
        Image(systemName: "arrow.uturn.backward.circle.fill")
          .font(.system(size: 14, weight: .semibold))
          .foregroundStyle(accent)
          .padding(.top, 1)

        VStack(alignment: .leading, spacing: 3) {
          Text(strings.recallSummary(cancelled: result.cancelled, stopped: result.stopped))
            .fleetText(.aux, weight: .medium)
            .foregroundStyle(FleetPalette.text)
            .fixedSize(horizontal: false, vertical: true)

          if !result.posted.isEmpty {
            Text(strings.recallPostedLine(names: result.posted))
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
              .fixedSize(horizontal: false, vertical: true)
          }

          if !result.objectives.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
              HStack(spacing: 6) {
                ForEach(result.objectives) { obj in
                  let ownerId = obj.commodoreId
                    ?? AdmiralProjections.resolveObjectiveOwner(obj.objectiveId, state: store.state)
                  Button {
                    if let ownerId, !ownerId.isEmpty {
                      onOpenObjective(ownerId, obj.objectiveId)
                    }
                  } label: {
                    HStack(spacing: 4) {
                      Image(systemName: "flag")
                      ObjectiveTitleView(
                        obj.title,
                        mode: obj.executionMode,
                        referenceId: obj.objectiveId,
                        textStyle: .subheadline
                      )
                    }
                      .fleetText(.aux, weight: .medium)
                      .foregroundStyle(FleetPalette.text)
                      .lineLimit(1)
                      .padding(.horizontal, 9)
                      .padding(.vertical, 4)
                      .background(FleetPalette.raised, in: Capsule())
                  }
                  .buttonStyle(.plain)
                  .disabled(ownerId == nil)
                }
              }
            }
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)

        Button {
          store.lastRecallResult = nil
        } label: {
          Image(systemName: "xmark")
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(FleetPalette.secondary)
            .frame(width: 24, height: 24)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(strings.close)
        .accessibilityIdentifier("admiralRecallResultDismissButton")
      }
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 9)
    .background(FleetPalette.panel)
    .overlay(alignment: .bottom) {
      Rectangle().fill(MobileHomePalette.hairline).frame(height: 1)
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("admiralRecallResultBanner")
  }

  // MARK: - Welcome Hero (5 rotating thought bubbles)

  private var welcomeHeroView: some View {
    ScrollView {
      VStack(spacing: FleetSpace.l) {
        Text(strings.welcomeBody)
          .fleetText(.body)
          .foregroundStyle(FleetPalette.secondary)
          .multilineTextAlignment(.center)
          .fixedSize(horizontal: false, vertical: true)
        if let example = strings.welcomeThoughts.first {
          Button {
            draft.document = ComposerDocument(example.prompt)
            editorState.focusAtEnd()
            MobileHomeHaptics.selection()
          } label: {
            Text(example.thought)
              .fleetText(.body, weight: .medium)
              .foregroundStyle(FleetPalette.text)
              .multilineTextAlignment(.center)
              .padding(.horizontal, FleetSpace.l)
              .frame(minHeight: FleetSpace.touch)
              .background(FleetPalette.raised, in: RoundedRectangle(cornerRadius: FleetRadius.large, style: .continuous))
          }
          .buttonStyle(.plain)
          .accessibilityHint(strings.welcomeThoughtHint)
          .accessibilityIdentifier("admiralWelcomeThoughtBubble")
        }
      }
      .frame(maxWidth: 420)
      .frame(maxWidth: .infinity)
      .padding(.horizontal, FleetSpace.screen)
      .padding(.top, 96)
    }
    .scrollDismissesKeyboard(.interactively)
    .accessibilityIdentifier("admiralWelcomeHero")
  }

  // MARK: - Transcript Stream (C-A01 filtered, auto-scroll on send)

  private var transcriptScrollView: some View {
    ScrollViewReader { proxy in
      ScrollView {
        LazyVStack(alignment: .leading, spacing: FleetSpace.xl) {
          if store.hasMoreTranscript {
            Button {
              Task { await store.loadOlderTranscript() }
            } label: {
              HStack(spacing: 6) {
                if store.loadingOlder { ProgressView().controlSize(.small) }
                Text(store.loadingOlder ? strings.loadingOlder : strings.loadOlder)
                  .fleetText(.aux, weight: .medium)
                  .foregroundStyle(FleetPalette.secondary)
              }
              .frame(minHeight: FleetSpace.touch)
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(store.loadingOlder)
            .frame(maxWidth: .infinity, alignment: .center)
            .padding(.top, 6)
            .accessibilityIdentifier("admiralLoadOlderButton")
          }

          ForEach(store.visibleTranscript) { entry in
            transcriptRow(entry)
              .id(entry.seq)
          }

          // Live streaming regular chat text only (C-A01 hides thinking/tool/auto-report/planId streams)
          if store.hasVisibleLiveText {
            assistantBubble(text: store.liveText, isStreaming: true)
              .id("admiralLiveTail")
          } else if store.run.phase == .turn && (store.livePlanId?.isEmpty ?? true) {
            FleetWorkingLine(text: strings.thinking)
              .id("admiralLiveTail")
          }

          Color.clear.frame(height: 8).id("admiralBottomAnchor")
        }
        .frame(maxWidth: 740)
        .frame(maxWidth: .infinity)
        .padding(.horizontal, FleetSpace.screen)
        .padding(.vertical, 10)
      }
      .defaultScrollAnchor(.bottom)
      .scrollDismissesKeyboard(.interactively)
      .onAppear {
        proxy.scrollTo("admiralBottomAnchor", anchor: .bottom)
      }
      .onChange(of: scrollToBottomNonce) { _, _ in
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.22)) {
          proxy.scrollTo("admiralBottomAnchor", anchor: .bottom)
        }
      }
      .onChange(of: store.visibleTranscript.last?.seq, initial: true) { _, _ in
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) {
          proxy.scrollTo("admiralBottomAnchor", anchor: .bottom)
        }
      }
      .onChange(of: store.liveText.count) { _, _ in
        if store.hasVisibleLiveText {
          proxy.scrollTo("admiralBottomAnchor", anchor: .bottom)
        }
      }
    }
  }

  @ViewBuilder
  private func transcriptRow(_ entry: AdmiralTranscriptEntry) -> some View {
    switch entry.kind {
    case .message(let text, let images):
      HStack {
        Spacer(minLength: 0)
        VStack(alignment: .trailing, spacing: 6) {
          if let images, !images.attachmentIds.isEmpty {
            let targets = images.attachmentIds.map {
              AttachmentPreviewTarget.admiral(messageId: images.messageId, attachmentId: $0)
            }
            HStack(spacing: 0) {
              Spacer(minLength: 0)
              AttachmentMessageStripView(targets: targets, transport: session)
                .fixedSize(horizontal: targets.count <= 2, vertical: false)
            }
          }
          if !text.isEmpty {
            Text(verbatim: text)
              .font(.system(size: scaledMessageSize))
              .lineSpacing(scaledMessageSize * 0.24)
              .foregroundStyle(FleetPalette.text)
              .textSelection(.enabled)
              .fleetPersonBubble()
              .contextMenu {
                Text(strings.relativeTime(ms: entry.at))
                Button { UIPasteboard.general.string = text } label: { Label(shared.copyActionLabel, systemImage: "doc.on.doc") }
              }
          }
        }
        .containerRelativeFrame(.horizontal, alignment: .trailing) { width, _ in min(560, width * 0.78) }
      }

    case .text(let text, _):
      assistantBubble(text: text, isStreaming: false, at: entry.at, isLast: entry.seq == lastAnswerSeq)

    case .tool(_, _, let ok, let error, _):
      // C-A01: Only Fleet Chrome disconnect recovery note survives into visibleTranscript
      if ok == false && error == AdmiralProjections.chromeDisconnectedCode {
        FleetConversationNote(text: strings.chromeDisconnectedNotice, isWarning: true)
      }

    case .result(let outcome, let error, let detail):
      if outcome == "cancelled" {
        FleetConversationNote(text: strings.turnCancelled)
      } else if outcome == "error" {
        FleetConversationNote(text: strings.errorMessage(code: error ?? detail, context: .general), isWarning: true)
      }

    case .delegation(let delegationId, _, let alias, _, let status, _, _):
      delegationRow(delegationId, alias: alias, status: status)

    case .thinking, .clear:
      EmptyView()
    }
  }

  private var shared: ConversationStrings { ConversationStrings(language: strings.isKorean ? .ko : .en) }

  private var lastAnswerSeq: Int? {
    guard store.run.phase != .turn else { return nil }
    return store.visibleTranscript.last { if case .text = $0.kind { return true } else { return false } }?.seq
  }

  private func assistantBubble(text: String, isStreaming: Bool, at: Int64? = nil, isLast: Bool = false) -> some View {
    VStack(alignment: .leading, spacing: FleetSpace.s) {
      if !text.isEmpty {
        FleetMessageBodyView(
          raw: text, isStreaming: isStreaming, openui: true, isKorean: strings.isKorean,
          fontSize: scaledMessageSize, foreground: FleetPalette.text, ports: openUIPorts
        )
      }
      if isLast, !text.isEmpty {
        FleetAnswerActions(copyLabel: shared.copyActionLabel, moreLabel: nil,
                           copy: { UIPasteboard.general.string = text }) { EmptyView() }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .contentShape(Rectangle())
    .contextMenu {
      if !isStreaming, !text.isEmpty {
        answerMenu(at: at)
        Button { UIPasteboard.general.string = text } label: { Label(shared.copyActionLabel, systemImage: "doc.on.doc") }
      }
    }
  }

  @ViewBuilder
  private func answerMenu(at: Int64?) -> some View {
    if let at { Text(strings.relativeTime(ms: at)) }
  }

  /// Whom Admiral passed the work to. The rest, and the way there, is in the operation.
  private func delegationRow(_ delegationId: String, alias: String, status: AdmiralDelegationStatus) -> some View {
    let live = store.delegation(byId: delegationId)
    let mark: FleetRowMark? = live?.isExcluded == true ? nil
      : live?.openAsks.isEmpty == false ? .needsReply : (status == .failed ? .failed : nil)
    let name = live?.displayTargetName ?? alias
    return Button {
      activityTaskId = live?.taskId
      isActivitySheetPresented = true
    } label: {
      HStack(spacing: FleetSpace.s) {
        Text(strings.delegationLabel(alias: name)).fleetText(.aux).foregroundStyle(FleetPalette.secondary).lineLimit(1)
        Image(systemName: "chevron.right").font(.system(size: 11, weight: .medium)).foregroundStyle(FleetPalette.secondary)
          .accessibilityHidden(true)
        Spacer(minLength: 0)
        if let mark { FleetRowMarkView(mark: mark) }
      }
      .frame(minHeight: FleetSpace.touch)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("admiralDelegation_\(delegationId)")
  }

  // MARK: - Composer Dock (C-A02: @ references, / command deck, stopMode only when empty)

  private var referenceCandidates: [ComposerCandidate] {
    AdmiralOperationMentions.candidates(document: draft.document, taskforces: store.state?.taskforces ?? [])
  }

  private var hasComposerContent: Bool {
    let trimmed = draft.document.text.trimmingCharacters(in: .whitespacesAndNewlines)
    return !trimmed.isEmpty || !attachmentStore.items.isEmpty
  }

  private var canSend: Bool {
    let trimmed = draft.document.outgoing().text.trimmingCharacters(in: .whitespacesAndNewlines)
    return !trimmed.isEmpty
      && !store.sending
      && !store.savingCommandMode
      && !attachmentStore.isUploading
      && !attachmentStore.hasFailedUploads
  }

  /// C-A02: Match Console `stopMode` — stop button shows only when turning AND input text & attachments are empty.
  private var showStopButton: Bool {
    store.run.phase == .turn && !hasComposerContent
  }

  private var composerDock: some View {
    let accent = FleetPalette.text
    let taskforces = store.state?.taskforces ?? []

    return VStack(alignment: .leading, spacing: 6) {
      if let err = store.error, !err.isEmpty {
        Text(err)
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.coral)
          .padding(.horizontal, 16)
      }

      if let activePlan = store.planning, !store.isPlanStageOpen {
        planningBanner(plan: activePlan, accent: accent)
      }

      AdmiralComposerDeck(
        editor: editorState,
        store: store,
        document: draft.document,
        avatarBook: avatarBook,
        strings: strings,
        openActivity: { isActivitySheetPresented = true },
        requestClear: { showClearConfirm = true }
      )
      .padding(.horizontal, 12)

      AttachmentDraftStripView(store: attachmentStore)

      FleetComposer(
        editor: editorState, placeholder: strings.composerPlaceholder(for: store.commandMode, composingPlan: store.composingPlan),
        isEmpty: draft.document.text.isEmpty, fontSize: scaledMessageSize,
        mode: store.composingPlan ? strings.composerModePlan : store.commandMode == .full ? strings.composerModeFull : nil
      ) {
        ReferenceTextView(
          document: $draft.document,
          state: editorState,
          candidates: referenceCandidates,
          avatar: { candidateId in
            let ref = referenceCandidates.first(where: { $0.id == candidateId })?.reference
            return AnyView(AdmiralReferenceAvatar(reference: ref, taskforces: taskforces, avatarBook: avatarBook, size: 16))
          },
          fontSize: scaledMessageSize,
          foreground: UIColor(FleetPalette.text),
          identifier: "admiralComposerInput",
          label: strings.composerAria,
          onSend: { if canSend { submitDraft() } }
        )
      } leading: {
        composerMenu
      } trailing: {
        if showStopButton {
          Button { Task { await store.stopTurn() } } label: { FleetRoundActionLabel(symbol: "stop.fill") }
            .buttonStyle(.plain)
            .accessibilityLabel(strings.stop)
            .accessibilityIdentifier("admiralStopButton")
        } else if hasComposerContent || store.sending {
          Button(action: submitDraft) {
            FleetRoundActionLabel(symbol: "arrow.up", isBusy: store.sending).opacity(canSend || store.sending ? 1 : 0.5)
          }
          .buttonStyle(.plain)
          .disabled(!canSend)
          .accessibilityLabel(strings.send)
          .accessibilityIdentifier("admiralSendButton")
        }
      }
      .padding(.horizontal, FleetSpace.m)
      .padding(.bottom, 6)
    }
    .background(FleetPalette.canvas)
  }

  private func enterPlanning() {
    bannerError = nil
    Task {
      if let err = await store.enterPlanning() {
        bannerError = strings.errorMessage(code: err.code, retriedBy: err.retriedBy, context: .command)
      } else if store.composingPlan {
        editorState.focusAtEnd()
      }
    }
  }

  /// How Admiral takes the next words. Anything but the usual way also stands in the composer itself.
  private var composerMenu: some View {
    Menu {
      Button { pickingImage = true } label: { Label(shared.attachImage, systemImage: "photo") }
        .disabled(store.sending || !attachmentStore.canAddMore)
      Section {
        Picker(strings.isKorean ? "맡기는 방식" : "How to delegate", selection: Binding(get: { mode }, set: { select($0) })) {
          Text(strings.composerModeChat).tag(ComposerMode.ask)
          Text(strings.composerModeFull).tag(ComposerMode.full)
          Text(strings.composerModePlan).tag(ComposerMode.plan)
        }
        .disabled(store.savingCommandMode)
      }
    } label: { FleetComposerPlus() }
      .accessibilityLabel(shared.composerMenuLabel)
      .accessibilityIdentifier("admiralComposerMenu")
  }

  private enum ComposerMode: Hashable { case ask, full, plan }

  private var mode: ComposerMode { store.composingPlan ? .plan : store.commandMode == .full ? .full : .ask }

  private func select(_ next: ComposerMode) {
    guard next != mode else { return }
    bannerError = nil
    MobileHomeHaptics.selection()
    switch next {
    case .ask:
      store.exitPlanCompose()
      guard store.commandMode == .full else { return }
      Task {
        if let err = await store.setCommandMode(.ask) {
          bannerError = strings.errorMessage(code: err.code, retriedBy: err.retriedBy, context: .command)
        }
      }
    case .full:
      store.exitPlanCompose()
      if store.commandMode != .full { showFullCommandConfirm = true }
    case .plan:
      enterPlanning()
    }
  }

  private func submitDraft() {
    let finalized = editorState.finalizeForSend() ?? draft.document
    let outgoing = finalized.outgoing()
    guard !outgoing.text.isEmpty else { return }
    draft.document = finalized
    let attachmentIds = attachmentStore.uploadedIds
    let sendAsPlan = store.composingPlan
    if sendAsPlan {
      editorState.view?.resignFirstResponder()
    }
    scrollToBottomNonce += 1
    Task {
      let ok = await store.sendMessage(
        text: outgoing.text,
        references: outgoing.references,
        withoutOperations: finalized.outgoing(operationsAsText: true),
        attachmentIds: attachmentIds,
        plan: sendAsPlan
      )
      if ok {
        draft.clearSent(finalized, attachmentIds: attachmentIds)
        scrollToBottomNonce += 1
      }
    }
  }
}

// MARK: - C-A02 Admiral `@` Reference & `/` Command Deck

private struct AdmiralComposerDeck: View {
  @ObservedObject var editor: ReferenceEditorState
  @ObservedObject var store: AdmiralStore
  let document: ComposerDocument
  let avatarBook: [String: MongleLook]
  let strings: AdmiralStrings
  let openActivity: () -> Void
  let requestClear: () -> Void

  private enum Page { case commands, model, effort }
  @State private var page: Page = .commands

  var body: some View {
    if let token = editor.token {
      if token.isCommand {
        let sections = commandSections(token.query).filter { !$0.items.isEmpty }
        Group {
          if !sections.isEmpty {
            ComposerDeckView(sections: sections, maxHeight: 200)
              .accessibilityIdentifier("admiralCommandDeck")
          }
        }
        .onAppear { Task { await store.loadAgentModelsIfNeeded() } }
        .onDisappear { page = .commands }
      } else {
        AdmiralReferenceDeck(
          editor: editor, store: store, query: token.query, document: document, avatarBook: avatarBook,
          strings: strings, maxHeight: 200, identifier: "admiralReferenceDeck"
        )
      }
    }
  }

  private func symbol(_ name: String) -> AnyView {
    AnyView(
      Image(systemName: name)
        .font(.system(size: 14, weight: .medium))
        .foregroundStyle(FleetPalette.secondary)
        .frame(width: 26, height: 26)
    )
  }

  private func commandSections(_ query: String) -> [ComposerDeckSection] {
    let coords = store.effectiveCoordinates
    let allModels = store.agentModels.flatMap(\.rows)
    let matchedRow = allModels.first { $0.id == coords.model || $0.launchModel == coords.model }
    let efforts = (matchedRow?.efforts.isEmpty == false ? matchedRow!.efforts : ["low", "medium", "high"])

    switch page {
    case .commands:
      func matches(_ name: String) -> Bool {
        query.isEmpty || name.hasPrefix(query.lowercased())
      }
      var commands: [ComposerDeckItem] = []
      if matches("activity") {
        commands.append(
          ComposerDeckItem(
            id: "admiralCmd:activity",
            label: "/activity",
            detail: strings.deckActivityDetail,
            icon: symbol("waveform.path.ecg")
          ) {
            editor.consumeToken()
            openActivity()
          }
        )
      }
      if matches("clear") {
        commands.append(
          ComposerDeckItem(
            id: "admiralCmd:clear",
            label: "/clear",
            detail: strings.deckClearDetail,
            icon: symbol("eraser")
          ) {
            editor.consumeToken()
            requestClear()
          }
        )
      }
      var settings: [ComposerDeckItem] = []
      if matches("model") {
        settings.append(
          ComposerDeckItem(
            id: "admiralCmd:model",
            label: "/model",
            detail: strings.deckModelDetail,
            value: matchedRow?.label ?? coords.model,
            enabled: !store.savingCoordinates,
            opensMore: true,
            icon: symbol("slider.horizontal.3")
          ) {
            page = .model
            Task { await store.loadAgentModelsIfNeeded() }
          }
        )
      }
      if matches("effort") {
        settings.append(
          ComposerDeckItem(
            id: "admiralCmd:effort",
            label: "/effort",
            detail: strings.deckEffortDetail,
            value: coords.effort,
            enabled: !store.savingCoordinates,
            opensMore: true,
            icon: symbol("gauge.with.dots.needle.67percent")
          ) {
            page = .effort
          }
        )
      }
      return [
        ComposerDeckSection(id: "commands", title: strings.deckCommands, items: commands),
        ComposerDeckSection(id: "settings", title: strings.deckSettings, items: settings),
      ]

    case .model:
      return store.agentModels.map { group in
        ComposerDeckSection(
          id: "admiralModel:\(group.id)",
          title: group.label,
          items: group.rows.map { row in
            let targetId = row.launchModel ?? row.id
            let selected = coords.model == row.id || coords.model == targetId
            return ComposerDeckItem(
              id: "admiralModelRow:\(row.id)",
              label: row.label,
              checked: selected,
              icon: symbol("sparkle")
            ) {
              let nextEffort = row.efforts.contains(coords.effort)
                ? coords.effort
                : (row.efforts.first ?? coords.effort)
              editor.consumeToken()
              Task {
                _ = await store.setCoordinates(
                  AdmiralCoordinates(model: targetId, effort: nextEffort, speed: coords.speed)
                )
              }
            }
          }
        )
      }

    case .effort:
      return [
        ComposerDeckSection(
          id: "admiralEffort",
          title: "/effort",
          items: efforts.map { level in
            ComposerDeckItem(
              id: "admiralEffortRow:\(level)",
              label: level,
              checked: coords.effort == level,
              icon: symbol("gauge.with.dots.needle.67percent")
            ) {
              editor.consumeToken()
              Task {
                _ = await store.setCoordinates(
                  AdmiralCoordinates(model: coords.model, effort: level, speed: coords.speed)
                )
              }
            }
          }
        ),
      ]
    }
  }
}
