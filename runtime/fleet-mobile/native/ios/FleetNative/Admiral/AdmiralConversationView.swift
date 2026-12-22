import SwiftUI
import UIKit

/// Full-bleed native Admiral 1:1 conversation screen with welcome hero, C-A01 filtered transcript,
/// OpenUI Commodore/TaskForce Mongle resolution, `#3737` fixed full-command & planning & recall banners,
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

  @StateObject private var attachmentStore: AttachmentComposerStore
  @StateObject private var editorState: ReferenceEditorState
  @State private var draftDocument: ComposerDocument = ComposerDocument()
  @State private var isActivitySheetPresented = false
  @State private var isToolsSheetPresented = false
  @State private var isLookSheetPresented = false
  @State private var showClearConfirm = false
  @State private var showFullCommandConfirm = false
  @State private var isPlanCloseConfirmPresented = false
  @State private var recallTargetTask: AdmiralTask?
  @State private var showRecallPicker = false
  @State private var bannerError: String?
  @State private var scrollToBottomNonce: Int = 0
  @State private var thoughtIndex: Int = 0

  @Environment(\.commodoreDetailAvatarBook) private var loadedAvatarBook
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
  @Environment(\.fleetAppLightMotion) private var appLightMotion
  @Environment(\.fleetFontScale) private var fontScale

  private var avatarBook: [String: MongleLook] { loadedAvatarBook ?? [:] }
  private var reduceMotion: Bool { systemReduceMotion || appLightMotion }
  private var strings: AdmiralStrings { AdmiralStrings() }
  private var scaledMessageSize: CGFloat { fontScale.scaledSize(16) }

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
    _attachmentStore = StateObject(
      wrappedValue: AttachmentComposerStore(
        limits: .default,
        transport: session,
        strings: AttachmentStrings()
      )
    )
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
          ? strings.missionProgress(done: summary.missionsDone, total: summary.missionsTotal)
          : nil
        return ObjectiveLinkPreview(title: summary.title, subtitle: nil, badge: badge)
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
    let existing = draftDocument.text.trimmingCharacters(in: .whitespacesAndNewlines)
    if existing.isEmpty {
      draftDocument = ComposerDocument(trimmedIncoming)
    } else {
      var next = draftDocument
      let endRange = NSRange(location: next.text.utf16.count, length: 0)
      next.replace(endRange, with: "\n" + trimmedIncoming)
      draftDocument = next
    }
    editorState.focusAtEnd()
  }

  var body: some View {
    let accent = store.style.tone.color(for: colorScheme)

    Group {
      if store.isPlanStageOpen, let activePlan = store.planning {
        AdmiralPlanView(
          session: session,
          store: store,
          plan: activePlan,
          avatarBook: avatarBook,
          onLeave: { store.dismissPlanStage() }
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
    .onChange(of: store.planning?.id) { _, newId in
      if newId == nil {
        isPlanCloseConfirmPresented = false
      }
    }
  }

  private func conversationMainBody(accent: Color) -> some View {
    GeometryReader { proxy in
      VStack(spacing: 0) {
        topHeaderBar

        // #3737 Fixed top banners (never scroll away)
        if store.commandMode == .full {
          fullCommandBanner(accent: accent)
        }
        if let activePlan = store.planning, !store.isPlanStageOpen {
          planningBanner(plan: activePlan, accent: accent)
        }
        if let recallResult = store.lastRecallResult {
          recallResultBanner(recallResult, accent: accent)
        }
        if let bannerError, !bannerError.isEmpty {
          HStack(spacing: 8) {
            Text(bannerError)
              .fleetFont(.caption1, weight: .medium)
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
          .padding(.horizontal, 14)
          .padding(.vertical, 8)
          .background(FleetPalette.coral.opacity(0.12))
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
    .sheet(isPresented: $isPlanCloseConfirmPresented) {
      AdmiralPlanCloseConfirmSheet(
        store: store,
        style: store.style,
        avatarBook: avatarBook,
        onDismiss: { isPlanCloseConfirmPresented = false }
      )
      .presentationDetents([.medium, .large])
      .presentationDragIndicator(.visible)
    }
    .sheet(isPresented: $isActivitySheetPresented) {
      AdmiralActivitySheetView(
        store: store,
        style: store.style,
        avatarBook: avatarBook,
        openUIPorts: openUIPorts,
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
    .confirmationDialog(
      strings.recallButton,
      isPresented: $showRecallPicker,
      titleVisibility: .visible
    ) {
      ForEach(store.recallableTasks) { task in
        Button("\(task.emoji) \(task.title)") {
          recallTargetTask = task
        }
      }
      Button(strings.cancel, role: .cancel) {}
    }
    .alert(
      strings.recallConfirmTitle,
      isPresented: Binding(
        get: { recallTargetTask != nil },
        set: { if !$0 { recallTargetTask = nil } }
      ),
      presenting: recallTargetTask
    ) { task in
      Button(strings.recallButton, role: .destructive) {
        recallTargetTask = nil
        Task {
          let result = await store.recallTask(task)
          if case .failure(let err) = result {
            bannerError = strings.errorMessage(code: err.code, retriedBy: err.retriedBy, context: .recall)
          }
        }
      }
      .accessibilityIdentifier("admiralRecallConfirmButton")
      Button(strings.cancel, role: .cancel) {
        recallTargetTask = nil
      }
    } message: { task in
      Text(strings.recallConfirmMessage(for: task))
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
    .task(id: reduceMotion || store.hasVisibleTranscript) {
      guard !reduceMotion, !store.hasVisibleTranscript else { return }
      while !Task.isCancelled {
        try? await Task.sleep(for: .milliseconds(4200))
        guard !Task.isCancelled else { break }
        withAnimation(.easeInOut(duration: 0.24)) {
          thoughtIndex = (thoughtIndex + 1) % max(1, strings.welcomeThoughts.count)
        }
      }
    }
  }

  // MARK: - Floating Top Bar (narrow-width 1-line safe)

  private var topHeaderBar: some View {
    let attentionCount = max(store.star.attentionCount, store.openAskItems.count + store.approvals.count)
    let hasActivityDot = attentionCount == 0
      && (store.star.activeTasks > 0 || store.star.state == .working || store.star.state == .complete)

    return HStack(spacing: 8) {
      if isSplit, let onOpenDrawer {
        MobileHomeFloatingCircleButton(
          accessibilityLabel: strings.isKorean ? "메뉴 열기" : "Open menu",
          accessibilityIdentifier: "admiralDrawerButton",
          action: onOpenDrawer
        ) {
          MobileHomeMenuGlyph()
        }
      } else {
        MobileHomeFloatingCircleButton(
          accessibilityLabel: strings.back,
          accessibilityIdentifier: "admiralBackButton",
          action: onBack
        ) {
          Image(systemName: "chevron.backward")
            .font(.system(size: 16, weight: .semibold))
            .foregroundStyle(FleetPalette.text)
        }
      }

      if isShowingWelcomeHero {
        Spacer(minLength: 0)
      } else {
        Button {
          editorState.view?.resignFirstResponder()
          isLookSheetPresented = true
        } label: {
          HStack(spacing: 8) {
            AdmiralStarAvatarView(
              style: store.style,
              starState: store.star.state,
              activity: store.run.step,
              attentionIsError: attentionIsError,
              size: 34
            )
            VStack(alignment: .leading, spacing: 1) {
              Text(strings.admiralName)
                .fleetFont(.subheadline, weight: .bold)
                .foregroundStyle(FleetPalette.text)
                .lineLimit(1)
              Text(strings.starSubtitle(star: store.star, run: store.run))
                .fleetFont(.caption2, weight: .medium)
                .foregroundStyle(
                  store.star.state == .attention
                    ? (attentionIsError ? FleetPalette.coral : FleetPalette.warn)
                    : FleetPalette.secondary
                )
                .lineLimit(1)
                .minimumScaleFactor(0.85)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(strings.admiralName)
        .accessibilityHint(strings.lookTapHint)
        .accessibilityIdentifier("admiralHeaderAvatarButton")
        .transition(.opacity.combined(with: .move(edge: .top)))
      }

      // Activity button with badge/dot
      Button {
        editorState.view?.resignFirstResponder()
        isActivitySheetPresented = true
      } label: {
        ZStack(alignment: .topTrailing) {
          HStack(spacing: 4) {
            Image(systemName: "waveform.path.ecg")
              .font(.system(size: 13, weight: .semibold))
            Text(strings.activityTitle)
              .fleetFont(.caption1, weight: .semibold)
              .lineLimit(1)
              .fixedSize(horizontal: true, vertical: false)
          }
          .foregroundStyle(FleetPalette.text)
          .padding(.horizontal, 11)
          .frame(minHeight: 36)
          .background(FleetPalette.capsule, in: Capsule())
          .overlay(Capsule().strokeBorder(MobileHomePalette.strongHairline, lineWidth: 1))

          if attentionCount > 0 {
            Text("\(attentionCount)")
              .font(.system(size: 10, weight: .bold))
              .foregroundStyle(FleetPalette.inverse)
              .padding(.horizontal, 5)
              .padding(.vertical, 2)
              .background(attentionIsError ? FleetPalette.coral : FleetPalette.warn, in: Capsule())
              .offset(x: 4, y: -4)
          } else if hasActivityDot {
            Circle()
              .fill(store.star.state == .complete ? FleetPalette.positive : FleetPalette.aurora)
              .frame(width: 8, height: 8)
              .offset(x: 2, y: -2)
          }
        }
      }
      .buttonStyle(MobileHomePressScaleStyle())
      .accessibilityLabel(strings.activityTitle)
      .accessibilityIdentifier("admiralActivityButton")

      // Tools button
      MobileHomeFloatingCircleButton(
        accessibilityLabel: strings.toolsTitle,
        accessibilityIdentifier: "admiralToolsButton",
        action: {
          editorState.view?.resignFirstResponder()
          isToolsSheetPresented = true
        }
      ) {
        Image(systemName: "slider.horizontal.3")
          .font(.system(size: 15, weight: .semibold))
          .foregroundStyle(FleetPalette.text)
      }
    }
    .padding(.horizontal, 14)
    .padding(.top, 8)
    .padding(.bottom, 8)
    .background(FleetPalette.canvas.opacity(0.96))
    .animation(reduceMotion ? nil : .easeInOut(duration: 0.24), value: isShowingWelcomeHero)
  }

  // MARK: - #3737 Fixed Top Banners

  private func fullCommandBanner(accent: Color) -> some View {
    let recallable = store.recallableTasks
    return HStack(spacing: 8) {
      Image(systemName: "bolt.shield.fill")
        .font(.system(size: 13, weight: .bold))
        .foregroundStyle(accent)

      Text(strings.fullCommandBanner)
        .fleetFont(.caption1, weight: .semibold)
        .foregroundStyle(FleetPalette.text)
        .lineLimit(1)
        .minimumScaleFactor(0.82)
        .frame(maxWidth: .infinity, alignment: .leading)

      if !recallable.isEmpty {
        Button {
          bannerError = nil
          if recallable.count == 1, let only = recallable.first {
            recallTargetTask = only
          } else {
            showRecallPicker = true
          }
        } label: {
          Text(strings.recallButton)
            .fleetFont(.caption2, weight: .bold)
            .foregroundStyle(FleetPalette.coral)
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: false)
            .padding(.horizontal, 9)
            .padding(.vertical, 5)
            .background(FleetPalette.coral.opacity(0.14), in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("admiralFullCommandRecallButton")
      }

      Button {
        bannerError = nil
        Task {
          if let err = await store.setCommandMode(.ask) {
            bannerError = strings.errorMessage(code: err.code, retriedBy: err.retriedBy, context: .command)
          }
        }
      } label: {
        Text(strings.fullCommandSwitchToAsk)
          .fleetFont(.caption2, weight: .bold)
          .foregroundStyle(FleetPalette.inverse)
          .lineLimit(1)
          .fixedSize(horizontal: true, vertical: false)
          .padding(.horizontal, 9)
          .padding(.vertical, 5)
          .background(accent, in: Capsule())
      }
      .buttonStyle(.plain)
      .disabled(store.savingCommandMode)
      .accessibilityIdentifier("admiralFullCommandExitButton")
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 8)
    .background(accent.opacity(0.14))
    .overlay(alignment: .bottom) {
      Rectangle().fill(accent.opacity(0.28)).frame(height: 1)
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("admiralFullCommandBanner")
  }

  private func planningBanner(plan: AdmiralPlan, accent: Color) -> some View {
    let trimmedName = plan.name.trimmingCharacters(in: .whitespacesAndNewlines)
    let bannerTitle = trimmedName.isEmpty
      ? strings.planningBanner
      : "\(strings.planningBanner) 〈\(trimmedName)〉"

    return HStack(spacing: 8) {
      Button {
        editorState.view?.resignFirstResponder()
        MobileHomeHaptics.selection()
        enterPlanning()
      } label: {
        HStack(spacing: 8) {
          Image(systemName: "map.fill")
            .font(.system(size: 12, weight: .semibold))
            .foregroundStyle(accent)
          Text(bannerTitle)
            .fleetFont(.caption1, weight: .semibold)
            .foregroundStyle(FleetPalette.text)
            .lineLimit(1)
            .truncationMode(.tail)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityIdentifier("admiralPlanningResumeButton")

      Button {
        editorState.view?.resignFirstResponder()
        bannerError = nil
        if plan.ships.isEmpty {
          Task {
            if let err = await store.closePlan(planId: plan.id) {
              bannerError = strings.errorMessage(code: err.code, retriedBy: err.retriedBy, context: .plan)
            }
          }
        } else {
          isPlanCloseConfirmPresented = true
        }
      } label: {
        Text(strings.planCloseAction)
          .fleetFont(.caption2, weight: .semibold)
          .foregroundStyle(FleetPalette.secondary)
          .lineLimit(1)
          .fixedSize(horizontal: true, vertical: false)
          .padding(.horizontal, 9)
          .padding(.vertical, 5)
          .background(FleetPalette.raised, in: Capsule())
      }
      .buttonStyle(.plain)
      .disabled(store.closingPlan)
      .accessibilityIdentifier("admiralPlanningCloseButton")
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 7)
    .background(FleetPalette.panel)
    .overlay(alignment: .bottom) {
      Rectangle().fill(MobileHomePalette.hairline).frame(height: 1)
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("admiralPlanningBanner")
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
            .fleetFont(.caption1, weight: .bold)
            .foregroundStyle(FleetPalette.text)
            .fixedSize(horizontal: false, vertical: true)

          if !result.posted.isEmpty {
            Text(strings.recallPostedLine(names: result.posted))
              .fleetFont(.caption2)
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
                    Label(obj.title, systemImage: "flag")
                      .fleetFont(.caption2, weight: .semibold)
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
    let thoughts = strings.welcomeThoughts
    let safeIndex = reduceMotion ? 0 : (thoughtIndex % max(1, thoughts.count))
    let activeThought = thoughts[safeIndex]
    let accent = store.style.tone.color(for: colorScheme)

    return ScrollView {
      VStack(spacing: 18) {
        Spacer(minLength: 24)

        Button {
          draftDocument = ComposerDocument(activeThought.prompt)
          editorState.focusAtEnd()
          MobileHomeHaptics.selection()
        } label: {
          VStack(spacing: 4) {
            Text(activeThought.thought)
              .fleetFont(.subheadline, weight: .semibold)
              .foregroundStyle(FleetPalette.text)
              .multilineTextAlignment(.center)
              .fixedSize(horizontal: false, vertical: true)
            Text(strings.welcomeThoughtHint)
              .fleetFont(.caption2)
              .foregroundStyle(accent)
          }
          .padding(.horizontal, 18)
          .padding(.vertical, 12)
          .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
          .overlay(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
              .strokeBorder(accent.opacity(0.32), lineWidth: 1)
          )
          .shadow(color: MobileHomePalette.floatingShadow, radius: 12, x: 0, y: 4)
        }
        .buttonStyle(MobileHomePressScaleStyle())
        .id(activeThought.id)
        .transition(.opacity)
        .accessibilityIdentifier("admiralWelcomeThoughtBubble")

        Button {
          editorState.view?.resignFirstResponder()
          isLookSheetPresented = true
        } label: {
          AdmiralStarAvatarView(
            style: store.style,
            starState: store.star.state,
            activity: store.run.step,
            attentionIsError: attentionIsError,
            size: 112
          )
          .contentShape(Circle())
        }
        .buttonStyle(MobileHomePressScaleStyle())
        .accessibilityLabel(strings.lookTitle)
        .accessibilityHint(strings.lookTapHint)
        .accessibilityIdentifier("admiralWelcomeAvatarButton")

        VStack(spacing: 8) {
          Text(strings.welcomeTitle)
            .fleetFont(.title2, weight: .bold)
            .foregroundStyle(FleetPalette.text)
            .multilineTextAlignment(.center)

          Text(strings.welcomeBody)
            .fleetFont(.subheadline)
            .foregroundStyle(FleetPalette.secondary)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 24)

        HStack(spacing: 6) {
          ForEach(Array(thoughts.enumerated()), id: \.element.id) { idx, _ in
            Button {
              withAnimation(.easeInOut(duration: 0.2)) {
                thoughtIndex = idx
              }
            } label: {
              Capsule()
                .fill(idx == safeIndex ? accent : FleetPalette.tertiary.opacity(0.35))
                .frame(width: idx == safeIndex ? 18 : 6, height: 6)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(idx + 1)/\(thoughts.count)")
          }
        }
        .padding(.top, 4)

        Spacer(minLength: 24)
      }
      .frame(maxWidth: .infinity)
      .padding(.horizontal, 16)
    }
    .scrollDismissesKeyboard(.interactively)
    .accessibilityIdentifier("admiralWelcomeHero")
  }

  // MARK: - Transcript Stream (C-A01 filtered, auto-scroll on send)

  private var transcriptScrollView: some View {
    ScrollViewReader { proxy in
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 12) {
          if store.hasMoreTranscript {
            Button {
              Task { await store.loadOlderTranscript() }
            } label: {
              HStack(spacing: 6) {
                if store.loadingOlder { ProgressView().controlSize(.small) }
                Text(store.loadingOlder ? strings.loadingOlder : strings.loadOlder)
                  .fleetFont(.caption1, weight: .semibold)
                  .foregroundStyle(FleetPalette.secondary)
              }
              .padding(.horizontal, 14)
              .padding(.vertical, 8)
              .background(FleetPalette.panel, in: Capsule())
              .overlay(Capsule().strokeBorder(MobileHomePalette.hairline, lineWidth: 1))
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
            HStack(spacing: 8) {
              ProgressView().controlSize(.small)
              Text(strings.localizedStep(store.run.step) ?? strings.thinking)
                .fleetFont(.caption1)
                .foregroundStyle(FleetPalette.secondary)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .id("admiralLiveTail")
          }

          Color.clear.frame(height: 8).id("admiralBottomAnchor")
        }
        .padding(.horizontal, 14)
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
    let accent = ConversationAccent(tone: store.style.tone.rawValue, dark: colorScheme == .dark)
    switch entry.kind {
    case .message(let text, let images):
      HStack {
        Spacer(minLength: 42)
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
              .foregroundStyle(accent.ink)
              .textSelection(.enabled)
              .padding(.horizontal, 15)
              .padding(.vertical, 11)
              .background(accent.bubble, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
          }
        }
      }

    case .text(let text, _):
      assistantBubble(text: text, isStreaming: false)

    case .tool(_, _, let ok, let error, _):
      // C-A01: Only Fleet Chrome disconnect recovery note survives into visibleTranscript
      if ok == false && error == AdmiralProjections.chromeDisconnectedCode {
        HStack(alignment: .top, spacing: 8) {
          Image(systemName: "exclamationmark.triangle.fill")
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(FleetPalette.warn)
            .padding(.top, 1)
          Text(strings.chromeDisconnectedNotice)
            .fleetFont(.caption1, weight: .medium)
            .foregroundStyle(FleetPalette.text)
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(FleetPalette.warn.opacity(0.12), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
          RoundedRectangle(cornerRadius: 12, style: .continuous)
            .strokeBorder(FleetPalette.warn.opacity(0.32), lineWidth: 1)
        )
      }

    case .delegation(let delegationId, let commodoreId, let alias, let taskforceId, let status, let summary, let objectiveId):
      delegationStrip(
        delegationId: delegationId,
        commodoreId: commodoreId,
        alias: alias,
        taskforceId: taskforceId,
        status: status,
        summary: summary,
        objectiveId: objectiveId
      )

    case .result(let outcome, let error, let detail):
      if outcome == "cancelled" {
        Text(strings.turnCancelled)
          .fleetFont(.caption1)
          .foregroundStyle(FleetPalette.secondary)
          .frame(maxWidth: .infinity, alignment: .center)
          .padding(.vertical, 4)
      } else if outcome == "error" {
        Text(strings.errorMessage(code: error ?? detail, context: .general))
          .fleetFont(.caption1, weight: .medium)
          .foregroundStyle(FleetPalette.coral)
          .padding(.horizontal, 12)
          .padding(.vertical, 8)
          .background(FleetPalette.coral.opacity(0.12), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      }

    case .thinking, .clear:
      EmptyView()
    }
  }

  private func assistantBubble(text: String, isStreaming: Bool) -> some View {
    HStack {
      VStack(alignment: .leading, spacing: 8) {
        if !text.isEmpty {
          FleetMessageBodyView(
            raw: text,
            isStreaming: isStreaming,
            openui: true,
            isKorean: strings.isKorean,
            fontSize: scaledMessageSize,
            foreground: FleetPalette.text,
            ports: openUIPorts
          )
        }

        if isStreaming {
          HStack(spacing: 5) {
            Circle().fill(FleetPalette.aurora).frame(width: 6, height: 6)
            Text(strings.isKorean ? "작성 중…" : "Writing…")
              .fleetFont(.caption2)
              .foregroundStyle(FleetPalette.secondary)
          }
        }
      }
      .padding(.horizontal, 15)
      .padding(.vertical, 12)
      .background(FleetPalette.agentBubble, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
      .frame(maxWidth: 680, alignment: .leading)
      Spacer(minLength: 28)
    }
  }

  private func delegationStrip(
    delegationId: String,
    commodoreId: String,
    alias: String,
    taskforceId: String?,
    status: AdmiralDelegationStatus,
    summary: String,
    objectiveId: String?
  ) -> some View {
    let live = store.delegation(byId: delegationId)
    let byId = store.delegationsById
    let displayState: AdmiralDelegationDisplayState = {
      if let live {
        return AdmiralProjections.displayState(for: live) { byId[$0] }
      }
      switch status {
      case .queued: return .queued
      case .working: return .working
      case .waitingInput: return .waitingInput
      case .completed: return .completed
      case .failed: return .failed
      case .cancelled: return .cancelled
      }
    }()
    let firstAsk = (live?.isExcluded == true) ? nil : live?.openAsks.first
    let objectives: [AdmiralObjectiveSummary] = {
      if let live, !live.allObjectives.isEmpty { return live.allObjectives }
      guard let objectiveId, !objectiveId.isEmpty else { return [] }
      return [
        AdmiralObjectiveSummary(
          objectiveId: objectiveId,
          commodoreId: commodoreId,
          title: strings.openObjective,
          status: "open",
          archived: false,
          commenced: false,
          missionsDone: 0,
          missionsTotal: 0,
          updatedAt: 0
        ),
      ]
    }()
    let taskforces = store.state?.taskforces ?? []

    return VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 8) {
        AdmiralTargetAvatarView(
          commodoreId: (taskforceId?.isEmpty == false) ? nil : commodoreId,
          taskforceId: taskforceId,
          taskforces: taskforces,
          avatarBook: avatarBook,
          state: displayState == .working ? "running" : "idle",
          size: 24
        )

        Text(strings.delegationLabel(alias: live?.displayTargetName ?? alias))
          .fleetFont(.caption1, weight: .bold)
          .foregroundStyle(FleetPalette.text)
          .lineLimit(1)
        Text(strings.delegationDisplayStatusLabel(displayState))
          .fleetFont(.caption2, weight: .semibold)
          .foregroundStyle(displayStatusColor(displayState))
          .lineLimit(1)
          .fixedSize(horizontal: true, vertical: false)
          .padding(.horizontal, 7)
          .padding(.vertical, 2)
          .background(displayStatusColor(displayState).opacity(0.14), in: Capsule())
        Spacer(minLength: 4)
      }

      if !summary.isEmpty {
        Text(summary)
          .fleetFont(.caption1)
          .foregroundStyle(FleetPalette.secondary)
          .lineLimit(2)
      }

      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 6) {
          if let firstAsk {
            Button {
              store.preferredDecisionFocus = .asks
              store.focusedAskKey = "\(delegationId):\(firstAsk.id)"
            } label: {
              Text(strings.decideShort)
                .fleetFont(.caption2, weight: .bold)
                .foregroundStyle(FleetPalette.inverse)
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(FleetPalette.warn, in: Capsule())
            }
            .buttonStyle(.plain)
          }

          // C-A04: Show ALL linked objectives when objectives.count > 1
          ForEach(objectives) { obj in
            let ownerId = obj.commodoreId ?? (commodoreId.isEmpty ? nil : commodoreId)
            if let ownerId, !ownerId.isEmpty {
              Button {
                onOpenObjective(ownerId, obj.objectiveId)
              } label: {
                Label(obj.title.isEmpty ? strings.openObjective : obj.title, systemImage: "flag")
                  .fleetFont(.caption2, weight: .semibold)
                  .foregroundStyle(FleetPalette.text)
                  .lineLimit(1)
                  .padding(.horizontal, 9)
                  .padding(.vertical, 5)
                  .background(FleetPalette.raised, in: Capsule())
              }
              .buttonStyle(.plain)
            }
          }

          if let tfId = taskforceId, !tfId.isEmpty {
            Button {
              onOpenTaskForce(tfId)
            } label: {
              Text(strings.openTaskforce)
                .fleetFont(.caption2, weight: .semibold)
                .foregroundStyle(FleetPalette.text)
                .padding(.horizontal, 9)
                .padding(.vertical, 5)
                .background(FleetPalette.raised, in: Capsule())
            }
            .buttonStyle(.plain)
          } else if !commodoreId.isEmpty {
            Button {
              onOpenCommodore(commodoreId)
            } label: {
              Label(strings.openCommodore, systemImage: "bubble.left")
                .fleetFont(.caption2, weight: .semibold)
                .foregroundStyle(FleetPalette.text)
                .padding(.horizontal, 9)
                .padding(.vertical, 5)
                .background(FleetPalette.raised, in: Capsule())
            }
            .buttonStyle(.plain)
          }
        }
      }
    }
    .padding(12)
    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 14, style: .continuous)
        .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
    )
    .opacity(displayState == .excluded ? 0.65 : 1)
  }

  private func displayStatusColor(_ state: AdmiralDelegationDisplayState) -> Color {
    switch state {
    case .waitingInput: return FleetPalette.warn
    case .working, .queued: return FleetPalette.aurora
    case .completed, .recovered: return FleetPalette.positive
    case .failed: return FleetPalette.coral
    case .cancelled, .excluded, .superseded: return FleetPalette.secondary
    }
  }

  // MARK: - Composer Dock (C-A02: @ references, / command deck, stopMode only when empty)

  private var referenceCandidates: [ComposerCandidate] {
    var list: [ComposerCandidate] = []
    for c in store.state?.commodores ?? [] {
      list.append(ComposerCandidate(.commodore(c.commodoreId), title: c.displayName))
      for obj in c.objectives where !obj.isArchived {
        list.append(ComposerCandidate(.peerObjective(id: obj.objectiveId, commodoreId: c.commodoreId), title: obj.title))
      }
    }
    for tf in store.state?.taskforces ?? [] {
      list.append(ComposerCandidate(.taskforce(tf.taskforceId), title: tf.name))
    }
    return list
  }

  private var hasComposerContent: Bool {
    let trimmed = draftDocument.text.trimmingCharacters(in: .whitespacesAndNewlines)
    return !trimmed.isEmpty || !attachmentStore.items.isEmpty
  }

  private var canSend: Bool {
    let trimmed = draftDocument.outgoing().text.trimmingCharacters(in: .whitespacesAndNewlines)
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
    let accent = store.style.tone.color(for: colorScheme)
    let taskforces = store.state?.taskforces ?? []

    return VStack(alignment: .leading, spacing: 6) {
      if let err = store.error, !err.isEmpty {
        Text(err)
          .fleetFont(.caption1, weight: .medium)
          .foregroundStyle(FleetPalette.coral)
          .padding(.horizontal, 16)
      }

      AdmiralComposerDeck(
        editor: editorState,
        store: store,
        document: draftDocument,
        avatarBook: avatarBook,
        strings: strings,
        openActivity: { isActivitySheetPresented = true },
        requestClear: { showClearConfirm = true }
      )
      .padding(.horizontal, 12)

      AttachmentDraftStripView(store: attachmentStore)

      if !editorState.isFocused {
        composerModeBar(accent: accent)
      } else if store.composingPlan {
        HStack(spacing: 8) {
          HStack(spacing: 5) {
            Image(systemName: "map.fill")
              .font(.system(size: 11, weight: .semibold))
              .foregroundStyle(accent)
            Text(strings.composerModePlan)
              .fleetFont(.caption2, weight: .bold)
              .foregroundStyle(FleetPalette.text)
          }
          .padding(.horizontal, 9)
          .padding(.vertical, 4)
          .background(accent.opacity(0.18), in: Capsule())

          Text(strings.composerModePlanHint)
            .fleetFont(.caption2)
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(1)
            .truncationMode(.tail)
            .frame(maxWidth: .infinity, alignment: .leading)

          Button {
            store.exitPlanCompose()
          } label: {
            Image(systemName: "xmark")
              .font(.system(size: 11, weight: .semibold))
              .foregroundStyle(FleetPalette.secondary)
              .frame(width: 24, height: 24)
          }
          .buttonStyle(.plain)
          .accessibilityLabel(strings.cancel)
        }
        .padding(.horizontal, 14)
      }

      HStack(alignment: .bottom, spacing: 8) {
        AttachmentPickerButton(store: attachmentStore, isEnabled: !store.sending)

        ZStack(alignment: .leading) {
          if draftDocument.text.isEmpty {
            Text(strings.composerPlaceholder(for: store.commandMode, composingPlan: store.composingPlan))
              .fleetFont(.body)
              .foregroundStyle(FleetPalette.tertiary)
              .allowsHitTesting(false)
          }
          ReferenceTextView(
            document: $draftDocument,
            state: editorState,
            candidates: referenceCandidates,
            avatar: { candidateId in
              let ref = referenceCandidates.first(where: { $0.id == candidateId })?.reference
              return AnyView(admiralReferenceAvatar(ref, taskforces: taskforces, size: 16))
            },
            fontSize: fontScale.scaledSize(16),
            foreground: UIColor(FleetPalette.text),
            identifier: "admiralComposerInput",
            label: strings.composerAria,
            onSend: {
              if canSend { submitDraft() }
            }
          )
        }
        .frame(minHeight: 36)

        if showStopButton {
          Button {
            Task { await store.stopTurn() }
          } label: {
            Image(systemName: "stop.fill")
              .font(.system(size: 13, weight: .bold))
              .foregroundStyle(FleetPalette.inverse)
              .frame(width: 36, height: 36)
              .background(FleetPalette.coral, in: Circle())
          }
          .buttonStyle(MobileHomePressScaleStyle())
          .accessibilityLabel(strings.stop)
          .accessibilityIdentifier("admiralStopButton")
        } else {
          Button(action: submitDraft) {
            if store.sending {
              ProgressView()
                .tint(FleetPalette.inverse)
                .frame(width: 36, height: 36)
                .background(accent, in: Circle())
            } else {
              Image(systemName: "arrow.up")
                .font(.system(size: 15, weight: .bold))
                .foregroundStyle(canSend ? FleetPalette.inverse : FleetPalette.tertiary)
                .frame(width: 36, height: 36)
                .background(canSend ? accent : FleetPalette.raised, in: Circle())
            }
          }
          .buttonStyle(MobileHomePressScaleStyle())
          .disabled(!canSend)
          .accessibilityLabel(strings.send)
          .accessibilityIdentifier("admiralSendButton")
        }
      }
      .padding(.leading, 6)
      .padding(.trailing, 8)
      .padding(.vertical, 4)
      .background(FleetPalette.capsule, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 24, style: .continuous)
          .strokeBorder(FleetPalette.capsuleRim, lineWidth: 1)
      )
      .padding(.horizontal, 12)
      .padding(.bottom, 8)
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

  private func composerModeBar(accent: Color) -> some View {
    let isPlan = store.composingPlan
    let isFull = !isPlan && store.commandMode == .full
    let isAsk = !isPlan && store.commandMode == .ask
    let hint = isPlan
      ? strings.composerModePlanHint
      : (isFull ? strings.composerModeFullHint : strings.composerModeAskHint)

    return VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 3) {
        composerModePill(
          title: strings.composerModeChat,
          selected: isAsk,
          accent: accent,
          identifier: "admiralComposerModeAsk"
        ) {
          bannerError = nil
          MobileHomeHaptics.selection()
          store.exitPlanCompose()
          guard store.commandMode == .full else { return }
          Task {
            if let err = await store.setCommandMode(.ask) {
              bannerError = strings.errorMessage(code: err.code, retriedBy: err.retriedBy, context: .command)
            }
          }
        }

        composerModePill(
          title: strings.composerModeFull,
          selected: isFull,
          accent: accent,
          identifier: "admiralComposerModeFull"
        ) {
          MobileHomeHaptics.selection()
          store.exitPlanCompose()
          guard store.commandMode != .full else { return }
          showFullCommandConfirm = true
        }

        composerModePill(
          title: strings.composerModePlan,
          selected: isPlan,
          accent: accent,
          identifier: "admiralComposerModePlan"
        ) {
          bannerError = nil
          MobileHomeHaptics.selection()
          enterPlanning()
        }
      }
      .padding(2)
      .background(FleetPalette.raised.opacity(0.8), in: Capsule())

      Text(hint)
        .fleetFont(.caption2)
        .foregroundStyle(FleetPalette.secondary)
        .lineLimit(1)
        .minimumScaleFactor(0.85)
        .truncationMode(.tail)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 4)
    }
    .padding(.horizontal, 14)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("admiralComposerModeBar")
  }

  private func composerModePill(
    title: String,
    selected: Bool,
    accent: Color,
    identifier: String,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      Text(title)
        .fleetFont(.caption2, weight: selected ? .bold : .medium)
        .foregroundStyle(selected ? FleetPalette.text : FleetPalette.secondary)
        .lineLimit(1)
        .fixedSize(horizontal: true, vertical: false)
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(
          selected ? accent.opacity(0.22) : Color.clear,
          in: Capsule()
        )
    }
    .buttonStyle(.plain)
    .disabled(store.savingCommandMode)
    .accessibilityAddTraits(selected ? [.isSelected] : [])
    .accessibilityIdentifier(identifier)
  }

  @ViewBuilder
  private func admiralReferenceAvatar(
    _ reference: ComposerReference?,
    taskforces: [AdmiralTaskforceInfo],
    size: CGFloat
  ) -> some View {
    switch reference {
    case .commodore(let id):
      AdmiralTargetAvatarView(
        commodoreId: id,
        taskforceId: nil,
        taskforces: taskforces,
        avatarBook: avatarBook,
        size: size
      )
    case .taskforce(let id):
      AdmiralTargetAvatarView(
        commodoreId: nil,
        taskforceId: id,
        taskforces: taskforces,
        avatarBook: avatarBook,
        size: size
      )
    case .objective(let id), .peerObjective(let id, _):
      MongleAvatarView(
        input: ObjectiveAvatarResolver.commanderInput(
          for: ObjectiveItem(id: id, commodoreId: "", title: ""),
          book: avatarBook,
          size: size
        )
      )
    case .plugin, nil:
      Image(systemName: "sparkles")
        .font(.system(size: size * 0.78, weight: .medium))
        .foregroundStyle(FleetPalette.secondary)
        .frame(width: size, height: size)
    }
  }

  private func submitDraft() {
    let finalized = editorState.finalizeForSend() ?? draftDocument
    let outgoing = finalized.outgoing()
    guard !outgoing.text.isEmpty else { return }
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
        attachmentIds: attachmentIds,
        plan: sendAsPlan
      )
      if ok {
        draftDocument = ComposerDocument()
        attachmentStore.clearAfterSend()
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
      let sections = (token.isCommand ? commandSections(token.query) : referenceSections(token.query))
        .filter { !$0.items.isEmpty }
      Group {
        if !sections.isEmpty {
          ComposerDeckView(sections: sections, maxHeight: 200)
            .accessibilityIdentifier(token.isCommand ? "admiralCommandDeck" : "admiralReferenceDeck")
        }
      }
      .onAppear {
        if token.isCommand {
          Task { await store.loadAgentModelsIfNeeded() }
        }
      }
      .onChange(of: token.isCommand) { _, isCmd in
        page = .commands
        if isCmd {
          Task { await store.loadAgentModelsIfNeeded() }
        }
      }
      .onDisappear { page = .commands }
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

  private func referenceSections(_ query: String) -> [ComposerDeckSection] {
    let taken = Set(document.ids)
    let taskforces = store.state?.taskforces ?? []

    func matches(_ values: String...) -> Bool {
      query.isEmpty || values.contains { $0.localizedCaseInsensitiveContains(query) }
    }

    var commodoreItems: [ComposerDeckItem] = []
    for c in store.state?.commodores ?? [] {
      let cMatched = matches(c.displayName, c.label, c.theaters.joined(separator: " "))
      let matchingObjectives = c.objectives.filter { !$0.isArchived && matches($0.title) }
      guard cMatched || !matchingObjectives.isEmpty else { continue }

      let cRef = ComposerReference.commodore(c.commodoreId)
      commodoreItems.append(
        ComposerDeckItem(
          id: "admiralRef:\(cRef.key)",
          label: c.displayName,
          detail: c.theaters.first,
          value: taken.contains(cRef.key) ? strings.deckTaken : nil,
          enabled: document.canInsert(cRef),
          icon: AnyView(
            MongleAvatarView(
              input: AdmiralProjections.mongleInput(
                commodoreId: c.commodoreId,
                taskforceId: nil,
                taskforces: taskforces,
                avatarBook: avatarBook,
                size: 26
              )
            )
          )
        ) {
          editor.select(ComposerCandidate(cRef, title: c.displayName))
        }
      )

      for obj in (cMatched ? c.objectives.filter { !$0.isArchived }.prefix(2) : matchingObjectives.prefix(3)) {
        let oRef = ComposerReference.peerObjective(id: obj.objectiveId, commodoreId: c.commodoreId)
        commodoreItems.append(
          ComposerDeckItem(
            id: "admiralRef:\(oRef.key)",
            label: obj.title,
            detail: obj.missionsTotal > 0 ? strings.missionProgress(done: obj.missionsDone, total: obj.missionsTotal) : nil,
            value: taken.contains(oRef.key) ? strings.deckTaken : nil,
            indented: true,
            enabled: document.canInsert(oRef),
            icon: AnyView(
              MongleAvatarView(
                input: ObjectiveAvatarResolver.commanderInput(
                  for: ObjectiveItem(id: obj.objectiveId, commodoreId: c.commodoreId, title: obj.title),
                  book: avatarBook,
                  size: 24
                )
              )
            )
          ) {
            editor.select(ComposerCandidate(oRef, title: obj.title))
          }
        )
      }
    }

    let tfItems: [ComposerDeckItem] = taskforces
      .filter { matches($0.name, $0.topic) }
      .map { tf in
        let ref = ComposerReference.taskforce(tf.taskforceId)
        return ComposerDeckItem(
          id: "admiralRef:\(ref.key)",
          label: tf.name,
          detail: tf.topic.isEmpty ? nil : tf.topic,
          value: taken.contains(ref.key) ? strings.deckTaken : nil,
          enabled: document.canInsert(ref),
          icon: AnyView(
            AdmiralTargetAvatarView(
              commodoreId: nil,
              taskforceId: tf.taskforceId,
              taskforces: taskforces,
              avatarBook: avatarBook,
              size: 26
            )
          )
        ) {
          editor.select(ComposerCandidate(ref, title: tf.name))
        }
      }

    return [
      ComposerDeckSection(id: "commodores", title: strings.deckCommodores, items: commodoreItems),
      ComposerDeckSection(id: "taskforces", title: strings.deckTaskforces, items: tfItems),
    ]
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
