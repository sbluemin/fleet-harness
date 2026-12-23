import Observation
import SwiftUI

/// Read-only Objective Detail screen.
/// Always looks up the objective live from the current board by `(commodoreId, objectiveId)` pair.
/// Mirrors the mobile info panel layout: flat header (single full title, flow status, affiliation,
/// commander-inclusive crew count, distinct mission/criteria counts), thin hairline dividers,
/// neutral brief (3-line collapse) + single criteria meter, criteria, missions, decisions, results,
/// and retrospective.
struct ObjectiveDetailView: View {
  @ObservedObject var store: ObjectiveBrowserStore
  let target: ObjectiveTargetKey
  let avatarBook: [String: MongleLook]
  let strings: ObjectiveStrings
  let showBackButton: Bool
  let onBack: (() -> Void)?
  var focusMissionId: String? = nil
  var readonlyObjective: ObjectiveItem? = nil
  var onRefreshReadOnly: (() -> Void)? = nil
  var onArchiveStandalone: ((_ objective: ObjectiveItem) async -> Bool)? = nil
  var onArchiveRootRecord: ((_ commodoreId: String, _ targetId: String, _ title: String) async -> Bool)? = nil
  /// Structural bottom extension slot reserved for future Commander conversation docking;
  /// renders nothing unless a caller explicitly supplies a bottom view.
  var bottomExtensionSlot: (() -> AnyView)? = nil
  @State private var isArchivingStandalone = false
  @State private var archiveInstanceToken = UUID()
  @State private var actionError: String?
  @State private var actionNotice: String?
  @State private var pendingConfirmation: DetailConfirmation?
  @State private var selectedFollowups: [String: Int] = [:]
  @State private var expandedFollowupId: String? = nil
  @State private var showDiscardedFollowups = false
  @State private var adoptBatchKeys: [String: String] = [:]
  @State private var annotationDrafts: [String: String] = [:]
  @State private var openAnnotationIds: Set<String> = []
  @State private var annotationErrors: [String: String] = [:]
  @State private var activeSheet: DetailActionSheet?
  @State private var activeViewerPresentation: ObjectiveViewerPresentation?
  @State private var relatedObjectiveTarget: ObjectiveTargetKey?
  @State private var commanderChat: CommanderChatEntry?
  @State private var sharedFolderState: SharedFolderLoadState = .loading
  @State private var sharedFolderReloadTick = 0
  @State private var foldState = ObjectiveDetailFoldState()
  @State private var participantActivities: [String: String] = [:]
  @State private var launchModelRoster: [ObjectiveLaunchModelGroup] = []
  @State private var expandedRecordMissionIds: Set<String> = []

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.objectiveOwnerPort) private var ownerPort
  @State private var isBriefExpanded = false

  private struct ObjectiveViewerPresentation: Identifiable, Equatable {
    let target: ObjectiveViewerTarget
    let items: [ObjectiveViewerTarget]

    var id: String { target.id }
  }

  private enum DetailConfirmation: Identifiable {
    case commence(isResume: Bool, memberCount: Int)
    case stop(memberCount: Int)
    case compact(count: Int)
    case handOff
    case reopen
    case archive
    case returnHold(target: String)
    case discardFollowup(candidateId: String, title: String)
    case approveProposal(proposalId: String)
    case approveAllProposals(count: Int)
    case removeMember(memberId: String, role: String)
    case removeAttachment(attachmentId: String, name: String)

    var id: String {
      switch self {
      case .commence(let isResume, _): return "commence-\(isResume)"
      case .stop: return "stop"
      case .compact(let count): return "compact-\(count)"
      case .handOff: return "handOff"
      case .reopen: return "reopen"
      case .archive: return "archive"
      case .returnHold(let target): return "returnHold-\(target)"
      case .discardFollowup(let candidateId, _): return "discardFollowup-\(candidateId)"
      case .approveProposal(let proposalId): return "approveProposal-\(proposalId)"
      case .approveAllProposals(let count): return "approveAllProposals-\(count)"
      case .removeMember(let memberId, _): return "removeMember-\(memberId)"
      case .removeAttachment(let attachmentId, _): return "removeAttachment-\(attachmentId)"
      }
    }
  }

  private enum DetailActionSheet: Identifiable {
    case edit(ObjectiveItem)
    case plan(ObjectiveItem)
    case steer(ObjectiveItem)
    case extend(ObjectiveItem)
    case complete(ObjectiveItem)
    case modelLaunch(ObjectiveItem, ObjectiveModelSheetTarget)
    case memberEditor(ObjectiveMemberEditorMode)

    var id: String {
      switch self {
      case .edit(let item): return "edit-\(item.id)"
      case .plan(let item): return "plan-\(item.id)"
      case .steer(let item): return "steer-\(item.id)"
      case .extend(let item): return "extend-\(item.id)"
      case .complete(let item): return "complete-\(item.id)"
      case .modelLaunch(let item, let target): return "model-\(item.id)-\(target.id)"
      case .memberEditor(let mode): return "member-\(mode.id)"
      }
    }
  }

  private var canMutateObjective: Bool {
    !isReadOnlyArchivedMode && store.canWriteToSession && objective?.isArchived != true
  }

  private var verifiedReadOnlyObjective: ObjectiveItem? {
    guard let item = readonlyObjective,
          item.id == target.objectiveId,
          item.commodoreId == target.commodoreId else { return nil }
    return item
  }

  private var isReadOnlyArchivedMode: Bool { readonlyObjective != nil }

  private var objective: ObjectiveItem? {
    isReadOnlyArchivedMode ? verifiedReadOnlyObjective : store.objective(for: target)
  }

  var body: some View {
    Group {
      if isReadOnlyArchivedMode {
        if let verifiedReadOnlyObjective {
          detailScrollView(verifiedReadOnlyObjective)
        } else {
          ObjectiveBlockedStateView(
            reason: .objectiveRemoved,
            strings: strings,
            onReturn: onBack
          )
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .background(MobileHomePalette.canvas)
        }
      } else {
        switch store.phase {
      case .idle, .loading:
        VStack(spacing: 12) {
          ProgressView()
          Text(strings.loadingObjectives)
            .fleetFont(.subheadline)
            .foregroundStyle(FleetPalette.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(MobileHomePalette.canvas)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("objectiveDetailLoading")

      case .reconnecting:
        ContentUnavailableView {
          Label(strings.reconnectingTitle, systemImage: "arrow.triangle.2.circlepath")
            .fleetFont(.title2, weight: .semibold)
        } description: {
          Text(strings.reconnectingDescription)
            .fleetFont(.body)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(MobileHomePalette.canvas)
        .accessibilityIdentifier("objectiveDetailReconnecting")

      case .blocked(let reason):
        ObjectiveBlockedStateView(
          reason: reason,
          strings: strings,
          onReturn: onBack
        )
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(MobileHomePalette.canvas)

      case .failed(let message):
        ContentUnavailableView {
          Label(strings.detailUnavailableTitle, systemImage: "exclamationmark.triangle")
            .fleetFont(.title2, weight: .semibold)
        } description: {
          Text(message)
            .fleetFont(.body)
        } actions: {
          Button(strings.retry) {
            store.retry()
          }
          .fleetFont(.body)
          .buttonStyle(ObjectiveNeutralProminentButtonStyle(compact: false))
          if let onBack {
            Button(showBackButton ? strings.backToOrigin : strings.backToList, action: onBack)
              .fleetFont(.body)
              .buttonStyle(.bordered)
              .tint(.primary)
          }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(MobileHomePalette.canvas)
        .accessibilityIdentifier("objectiveDetailError")

      case .loaded:
        if let objective {
          detailScrollView(objective)
        } else {
          ObjectiveBlockedStateView(
            reason: store.detailUnavailableReason ?? .objectiveRemoved,
            strings: strings,
            onReturn: onBack
          )
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .background(MobileHomePalette.canvas)
        }
      }
      }
    }
    .modifier(SessionReadObserver(board: store, target: target, session: isReadOnlyArchivedMode ? nil : store.detailSession))
    .navigationTitle(objective == nil ? strings.objectivesTitle : "")
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      if showBackButton, let onBack {
        ToolbarItem(placement: .topBarLeading) {
          Button(action: onBack) {
            HStack(spacing: 4) {
              Image(systemName: "chevron.backward")
              Text(strings.backToOrigin)
            }
          }
          .accessibilityIdentifier("objectiveDetailDirectBackButton")
        }
      }
      ToolbarItem(placement: .topBarTrailing) {
        HStack(spacing: 8) {
          if let objective, canShowOverflowMenu(for: objective) {
            Menu {
              if canMutateObjective {
                if !objective.isDone {
                  Button {
                    activeSheet = .edit(objective)
                  } label: {
                    Label(strings.editObjectiveAction, systemImage: "pencil")
                  }
                  if objective.allowsPlanAction {
                    Button {
                      activeSheet = .plan(objective)
                    } label: {
                      Label(
                        objective.commander.started ? strings.replanAction : strings.planAction,
                        systemImage: "list.bullet.clipboard"
                      )
                    }
                  }
                  if objective.commander.started {
                    Button {
                      activeSheet = .steer(objective)
                    } label: {
                      Label(strings.steerAction, systemImage: "paperplane")
                    }
                  }
                  if objective.allowsHandOffAction {
                    Button {
                      pendingConfirmation = .handOff
                    } label: {
                      Label(strings.handOffAction, systemImage: "arrow.right.circle")
                    }
                  }
                  if objective.awaitingReview && objective.criteriaProposals.isEmpty && !objective.hasPendingEdits {
                    Button {
                      activeSheet = .complete(objective)
                    } label: {
                      Label(strings.completeAction, systemImage: "checkmark.circle")
                    }
                  }
                }
                if objective.allowsExtendAction {
                  Button {
                    activeSheet = .extend(objective)
                  } label: {
                    Label(strings.extendAction, systemImage: "plus.magnifyingglass")
                  }
                }
                if objective.isDone {
                  Button {
                    pendingConfirmation = .reopen
                  } label: {
                    Label(strings.reopenAction, systemImage: "arrow.uturn.backward")
                  }
                }
                if !objective.isDone {
                  let sessions = ObjectiveContextCompaction.sessionCount(objective)
                  Button {
                    pendingConfirmation = .compact(count: sessions)
                  } label: {
                    Label(sessions > 0 ? chatStrings.compact : chatStrings.compactNone, systemImage: "arrow.down.right.and.arrow.up.left")
                  }
                  .disabled(sessions == 0)
                }
                if !objective.isDone && objective.commander.started {
                  Divider()
                  Button(role: .destructive) {
                    pendingConfirmation = .stop(memberCount: objective.members.count)
                  } label: {
                    Label(strings.stopAction, systemImage: "stop.circle")
                  }
                }
              }
              if canArchive(objective) {
                if canMutateObjective {
                  Divider()
                }
                Button {
                  pendingConfirmation = .archive
                } label: {
                  Label(strings.archiveAction, systemImage: "archivebox")
                }
                .disabled(isArchivingStandalone)
              }
            } label: {
              Image(systemName: "ellipsis.circle")
            }
            .disabled(store.isMutating || isArchivingStandalone)
            .accessibilityLabel(strings.isKorean ? "작업 메뉴" : "Objective menu")
            .accessibilityIdentifier("objectiveDetailOverflowMenu")
          }
          Button {
            sharedFolderReloadTick += 1
            if let onRefreshReadOnly {
              onRefreshReadOnly()
            } else if !isReadOnlyArchivedMode {
              store.refresh(reason: .manual)
            }
          } label: {
            if !isReadOnlyArchivedMode && store.isRefreshing {
              ProgressView()
            } else {
              Image(systemName: "arrow.clockwise")
            }
          }
          .disabled(isReadOnlyArchivedMode ? (onRefreshReadOnly == nil) : (store.isRefreshing || store.isContentHidden))
          .accessibilityLabel(strings.refresh)
          .accessibilityIdentifier("objectiveDetailRefreshButton")
        }
      }
    }
    .onChange(of: target) { _, _ in
      archiveInstanceToken = UUID()
      isBriefExpanded = false
      actionError = nil
      actionNotice = nil
      pendingConfirmation = nil
      selectedFollowups = [:]
      expandedFollowupId = nil
      showDiscardedFollowups = false
      annotationDrafts = [:]
      openAnnotationIds = []
      annotationErrors = [:]
      activeSheet = nil
      activeViewerPresentation = nil
      relatedObjectiveTarget = nil
      commanderChat = nil
      sharedFolderState = .loading
      sharedFolderReloadTick = 0
      foldState = ObjectiveDetailFoldState()
      participantActivities = [:]
      expandedRecordMissionIds = []
    }
    .onChange(of: objective?.executionMode) { _, nextMode in
      if ObjectiveExecutionMode.isSwarm(nextMode) {
        if case .plan = activeSheet { activeSheet = nil }
        if case .extend = activeSheet { activeSheet = nil }
        if case .handOff = pendingConfirmation { pendingConfirmation = nil }
      }
    }
    .onDisappear {
      archiveInstanceToken = UUID()
    }
    .alert(item: $pendingConfirmation) { confirmation in
      confirmationAlert(for: confirmation)
    }
    .sheet(item: $activeSheet) { sheet in
      actionSheetView(for: sheet)
    }
    .navigationDestination(item: $relatedObjectiveTarget) { nextTarget in
      DirectObjectiveDetailContainer(
        store: store,
        target: nextTarget,
        avatarBook: avatarBook,
        strings: strings,
        showBackButton: false,
        onArchiveStandalone: onArchiveStandalone,
        onArchiveRootRecord: onArchiveRootRecord,
        onReturnToOrigin: { relatedObjectiveTarget = nil }
      )
    }
    .navigationDestination(item: $commanderChat) { entry in
      CommanderConversationView(entry: entry, avatarBook: avatarBook, isKorean: strings.isKorean,
                                onOpenObjective: { commanderChat = nil })
        .modifier(SessionReadObserver(board: store, target: entry.objective.targetKey, session: entry.session))
    }
    .onChange(of: store.scope?.sessionKey) { _, key in
      if let chat = commanderChat, chat.session.sessionKey != key { commanderChat = nil }
    }
    .fullScreenCover(item: $activeViewerPresentation) { presentation in
      ObjectiveFileViewerSheet(
        objectiveId: target.objectiveId,
        target: presentation.target,
        items: presentation.items,
        missionNumberLookup: { objective?.missionNumber(for: $0) },
        transport: store.detailSession,
        strings: strings
      ) {
        activeViewerPresentation = nil
      }
    }
  }

  /// Only a live objective whose owner is on the roster gets the way back to that Commodore's conversation.
  private func talkToOwner(_ objective: ObjectiveItem) -> (() -> Void)? {
    guard !isReadOnlyArchivedMode, let ownerPort, ownerPort.canOpen(objective.commodoreId) else { return nil }
    let owner = objective.commodoreId
    return { ownerPort.open(owner) }
  }

  private var chatStrings: CommanderChatStrings { CommanderChatStrings(isKorean: strings.isKorean) }

  private func openChat(_ objective: ObjectiveItem, memberId: String? = nil, questionOf participantId: String? = nil) {
    guard let session = store.detailSession else { return }
    commanderChat = CommanderChatEntry(session: session, objective: objective, memberId: memberId, opensQuestionOf: participantId)
  }

  /// A commander that was never started has no session to talk with; its first words go with plan or start.
  private func canChat(_ objective: ObjectiveItem) -> Bool {
    !isReadOnlyArchivedMode && !objective.isArchived && store.detailSession != nil
      && (objective.commander.started || objective.hasSession == true)
  }

  // MARK: - Detail Scroll Body (console order, state-based folding, bottom extension slot)

  private func detailScrollView(_ objective: ObjectiveItem) -> some View {
    ObjectiveConversationDock(
      session: isReadOnlyArchivedMode || objective.isArchived ? nil : store.detailSession, objective: objective,
      ownerName: store.scope?.commodoreName(for: objective.commodoreId), store: store, avatarBook: avatarBook, isKorean: strings.isKorean
    ) {
    VStack(spacing: 0) {
      ScrollViewReader { proxy in
        ScrollView {
          VStack(alignment: .leading, spacing: 0) {
            // 1. Current Work (always top, immediately visible)
            if !isReadOnlyArchivedMode, !objective.isArchived, let session = store.detailSession {
              ObjectiveWaitingInfo(session: session, objective: objective, isKorean: strings.isKorean, onTalk: talkToOwner(objective),
                                   onAnswer: canChat(objective) ? { id in
                                     openChat(objective, questionOf: id)
                                   } : nil)
            }
            headerSection(objective)

            if let review = objective.pendingReview {
              reviewCard(objective, review: review)
            }

            if let actionError {
              sectionDivider
              actionFeedbackRow(message: actionError, isError: true) {
                self.actionError = nil
              }
            } else if let actionNotice {
              sectionDivider
              actionFeedbackRow(message: actionNotice, isError: false) {
                self.actionNotice = nil
              }
            }

            if canMutateObjective && objective.hasActionBarButtons {
              sectionDivider
              actionBarSection(objective)
            }

            let reviewHoldTarget = objective.pendingReview.map { reviewHoldTargetName($0.kind) }
            let remainingPersonHolds = objective.livePersonHoldEntries.filter { $0.target != reviewHoldTarget }
            if !remainingPersonHolds.isEmpty {
              sectionDivider
              personHoldSection(objective, holds: remainingPersonHolds)
            }

            if !isReadOnlyArchivedMode, let inlineError = store.inlineError {
              sectionDivider
              inlineErrorRow(inlineError)
            }

            // 2. Brief + followupOrigin banner + image attachments (B-23)
            let canAttachBriefImages = canMutateObjective && !objective.isDone && !objective.isArchived
            if !objective.trimmedNote.isEmpty
                || !objective.attachments.isEmpty
                || objective.origin != nil
                || !objective.criteria.isEmpty
                || canAttachBriefImages {
              sectionDivider
              collapsibleBriefSection(objective)
            }

            // 3. Applied Past Lessons (B-25: right below Brief, above Members — console order)
            if !objective.retrospectiveRefs.isEmpty {
              sectionDivider
              collapsibleRetroRefsSection(objective)
            }

            // 4. Members Roster (after Brief & Past Lessons, before Criteria — console order)
            sectionDivider
            collapsibleMembersSection(objective)

            // 5. Criteria (proposals/hold box always shown even when collapsed)
            if !objective.criteria.isEmpty || !objective.criteriaProposals.isEmpty {
              sectionDivider
              collapsibleCriteriaSection(objective)
            }

            // 6. Missions
            if !objective.missions.isEmpty {
              sectionDivider
              collapsibleMissionsSection(objective)
            }

            // 7. Evidence, Shared Folder & Decisions
            if !objective.results.isEmpty || store.detailSession != nil || !objective.decisions.isEmpty {
              sectionDivider
              collapsibleEvidenceSection(objective)
            }

            // 8. Retrospective (shown whenever handoff != nil, B-25) & Follow-up Candidates
            let hasHandoff = objective.handoff != nil
            let hasFollowupContent = (objective.pendingReview?.kind != .followup)
              && (!objective.followups.isEmpty || !objective.followupBatches.isEmpty)
            if hasHandoff || hasFollowupContent {
              sectionDivider
              collapsibleFollowupSection(objective, hasHandoff: hasHandoff, hasFollowupContent: hasFollowupContent)
            }

            if objective.trimmedNote.isEmpty
                && objective.attachments.isEmpty
                && objective.retrospectiveRefs.isEmpty
                && objective.origin == nil
                && objective.handoff == nil
                && objective.criteria.isEmpty
                && objective.criteriaProposals.isEmpty
                && objective.missions.isEmpty
                && objective.decisions.isEmpty
                && objective.results.isEmpty
                && objective.followups.isEmpty
                && objective.followupBatches.isEmpty
                && sharedFolderHasNoFiles {
              sectionDivider
              Text(strings.noBriefDetails)
                .fleetFont(.subheadline)
                .foregroundStyle(FleetPalette.secondary)
                .frame(maxWidth: .infinity, alignment: .center)
                .padding(.horizontal, 16)
                .padding(.vertical, 28)
            }
          }
          .padding(.bottom, 24)
        }
        .background(MobileHomePalette.canvas)
        .refreshable {
          sharedFolderReloadTick += 1
          if let onRefreshReadOnly {
            onRefreshReadOnly()
          } else if !isReadOnlyArchivedMode {
            store.refresh(reason: .manual)
          }
        }
        .task(id: "\(objective.id)#\(objective.boardUpdatedAt ?? 0)#\(store.detailSession?.sessionKey ?? "")#\(sharedFolderReloadTick)") {
          await loadSharedFolder(objectiveId: objective.id)
        }
        .task(id: "\(objective.id)#\(objective.members.map(\.id).sorted().joined(separator: ","))#\(store.detailSession?.sessionKey ?? "")#\(sharedFolderReloadTick)") {
          await watchParticipantActivities(for: objective)
        }
        .task(id: store.detailSession?.sessionKey ?? "") {
          guard store.detailSession != nil, launchModelRoster.isEmpty else { return }
          if let loaded = try? await store.fetchLaunchModelRoster() {
            launchModelRoster = loaded
          }
        }
        .accessibilityIdentifier("objectiveDetailScroll")
        .onAppear {
          if let id = focusMissionId {
            foldState.setOpen(true, section: .missions, for: objective)
            proxy.scrollTo(id, anchor: .top)
          }
        }
      }

      // 7. Reserved bottom extension container for future Commander conversation docking.
      if let bottomExtensionSlot {
        bottomExtensionSlot()
      }
    }
    }
  }

  private func foldSectionHeader(
    section: ObjectiveDetailFoldSection,
    title: String,
    countText: String? = nil,
    objective: ObjectiveItem
  ) -> some View {
    let isOpen = foldState.isOpen(section, for: objective)
    return Button {
      if reduceMotion {
        foldState.toggle(section, for: objective)
      } else {
        withAnimation(.easeInOut(duration: 0.18)) {
          foldState.toggle(section, for: objective)
        }
      }
    } label: {
      HStack(spacing: 8) {
        Text(title)
          .fleetFont(.caption1, weight: .semibold)
          .foregroundStyle(FleetPalette.secondary)
        Spacer(minLength: 4)
        if let countText, !countText.isEmpty {
          Text(countText)
            .fleetFont(.caption1)
            .monospacedDigit()
            .foregroundStyle(FleetPalette.secondary)
        }
        Image(systemName: isOpen ? "chevron.up" : "chevron.down")
          .font(.system(size: 11, weight: .semibold))
          .foregroundStyle(FleetPalette.secondary)
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(.isHeader)
    .accessibilityIdentifier("objectiveDetailFold_\(section.rawValue)")
  }

  private func collapsibleBriefSection(_ objective: ObjectiveItem) -> some View {
    let isOpen = foldState.isOpen(.brief, for: objective)
    let countText: String? = objective.attachments.isEmpty
      ? nil
      : strings.briefAttachmentsCountLabel(count: objective.attachments.count)
    return VStack(alignment: .leading, spacing: 0) {
      foldSectionHeader(
        section: .brief,
        title: strings.briefTitle,
        countText: countText,
        objective: objective
      )

      if let origin = objective.origin {
        let originTarget = ObjectiveTargetKey(commodoreId: objective.commodoreId, objectiveId: origin.objectiveId)
        let liveOrigin = store.objective(for: originTarget)
        let liveTitle = liveOrigin?.title
        ObjectiveFollowupOriginBanner(
          origin: origin,
          resolvedLiveTitle: liveTitle,
          resolvedLiveMode: liveOrigin?.executionMode,
          pairedConsoleOrigin: store.detailSession?.consoleOrigin,
          strings: strings,
          onOpenOrigin: (liveTitle != nil || origin.trimmedTitle != nil) ? {
            relatedObjectiveTarget = originTarget
          } : nil
        )
        .padding(.horizontal, 16)
        .padding(.bottom, isOpen ? 6 : 12)
      }

      if isOpen {
        briefSection(objective)
      }
    }
  }

  private func collapsibleRetroRefsSection(_ objective: ObjectiveItem) -> some View {
    let isOpen = foldState.isOpen(.retroRefs, for: objective)
    return VStack(alignment: .leading, spacing: 0) {
      foldSectionHeader(
        section: .retroRefs,
        title: strings.retroRefsSectionTitle,
        countText: "\(objective.retrospectiveRefs.count)",
        objective: objective
      )

      if isOpen {
        ObjectiveRetroRefsSectionView(
          store: store,
          objective: objective,
          pairedConsoleOrigin: store.detailSession?.consoleOrigin,
          strings: strings,
          onOpenSource: { sourceTarget in
            relatedObjectiveTarget = sourceTarget
          }
        )
      }
    }
  }

  private func collapsibleMembersSection(_ objective: ObjectiveItem) -> some View {
    let isOpen = foldState.isOpen(.members, for: objective)
    let touchable = canMutateObjective && !objective.isDone && !objective.isArchived
    let totalCount = objective.members.count + 1
    let warningCount = (objective.commander.outcome == "failed" || objective.commander.next?.isFailed == true ? 1 : 0)
      + objective.members.filter(\.hasDiagnosticWarning).count
    let countText = objective.isSolo
      ? (warningCount > 0 ? (strings.isKorean ? "경고 \(warningCount)" : "\(warningCount) warning") : "")
      : warningCount > 0
      ? (strings.isKorean ? "\(totalCount)명 · 경고 \(warningCount)" : "\(totalCount) · \(warningCount) warning")
      : "\(totalCount)"

    return VStack(alignment: .leading, spacing: 0) {
      foldSectionHeader(
        section: .members,
        title: objective.isSolo ? strings.commanderRole : strings.membersSectionTitle,
        countText: countText,
        objective: objective
      )

      if isOpen {
        ObjectiveMembersSectionView(
          objective: objective,
          participantActivities: participantActivities,
          roster: launchModelRoster,
          touchable: touchable,
          isMutating: store.isMutating,
          pairedConsoleOrigin: store.detailSession?.consoleOrigin,
          avatarBook: avatarBook,
          strings: strings,
          onOpenChat: canChat(objective) ? { memberId in
            openChat(objective, memberId: memberId)
          } : nil,
          onOpenModelSheet: { sheetTarget in
            activeSheet = .modelLaunch(objective, sheetTarget)
          },
          onAddMember: {
            activeSheet = .memberEditor(.add)
          },
          onEditMember: { member in
            activeSheet = .memberEditor(.edit(member))
          },
          onRemoveMember: { member in
            pendingConfirmation = .removeMember(memberId: member.id, role: member.role)
          },
          onCancelCommanderNext: {
            runMutation {
              try await store.cancelCommanderNext(target: target)
            }
          },
          onCancelMemberNext: { member in
            runMutation {
              try await store.cancelMemberNext(target: target, memberId: member.id)
            }
          }
        )
      }
    }
  }

  private func collapsibleCriteriaSection(_ objective: ObjectiveItem) -> some View {
    let isOpen = foldState.isOpen(.criteria, for: objective)
    let countText = objective.criteria.isEmpty
      ? (objective.criteriaProposals.isEmpty ? nil : "\(objective.criteriaProposals.count)")
      : strings.criteriaMetSummary(met: objective.metCriteriaCount, total: objective.totalCriteriaCount)
    return VStack(alignment: .leading, spacing: 0) {
      foldSectionHeader(
        section: .criteria,
        title: strings.criteriaTitle,
        countText: countText,
        objective: objective
      )

      // Pending proposals remain visible even when the criteria section is folded.
      if objective.pendingReview?.kind != .criteria, !objective.criteriaProposals.isEmpty {
        proposalCards(objective)
      }

      if isOpen && !objective.criteria.isEmpty {
        criteriaListContent(objective)
      }
    }
  }

  private func collapsibleMissionsSection(_ objective: ObjectiveItem) -> some View {
    let isOpen = foldState.isOpen(.missions, for: objective)
    return VStack(alignment: .leading, spacing: 0) {
      foldSectionHeader(
        section: .missions,
        title: strings.missionsTitle,
        countText: strings.missionsDoneSummary(done: objective.completedMissionCount, total: objective.totalMissionCount),
        objective: objective
      )

      if isOpen {
        missionsListContent(objective)
      }
    }
  }

  private func collapsibleEvidenceSection(_ objective: ObjectiveItem) -> some View {
    let isOpen = foldState.isOpen(.evidence, for: objective)
    let swarmSharedOnly = objective.isSwarm && objective.results.isEmpty && objective.decisions.isEmpty
    let sectionTitle = swarmSharedOnly ? strings.sharedFolderTitle : strings.evidenceSectionTitle
    let countText: String? = {
      if swarmSharedOnly {
        if case .loaded(let list) = sharedFolderState {
          return list.entries.isEmpty ? (isOpen ? nil : strings.noneLabel) : "\(list.entries.count)"
        }
        return nil
      }
      return objective.results.isEmpty ? nil : "\(objective.results.count)"
    }()
    return VStack(alignment: .leading, spacing: 0) {
      foldSectionHeader(
        section: .evidence,
        title: sectionTitle,
        countText: countText,
        objective: objective
      )

      if isOpen {
        if !objective.results.isEmpty {
          resultsSection(objective)
        }
        if store.detailSession != nil {
          if !objective.results.isEmpty { sectionDivider }
          ObjectiveSharedFolderSectionView(
            state: sharedFolderState,
            strings: strings,
            showHeader: !swarmSharedOnly,
            onRetry: { sharedFolderReloadTick += 1 },
            onOpenEntry: { entry in
              let siblingItems: [ObjectiveViewerTarget]
              if case .loaded(let list) = sharedFolderState {
                let ordered = ObjectiveFilesContract.groupSharedFolderEntries(list.entries).flatMap(\.entries)
                siblingItems = ordered.map { .sharedFile($0) }
              } else {
                siblingItems = [.sharedFile(entry)]
              }
              activeViewerPresentation = ObjectiveViewerPresentation(
                target: .sharedFile(entry),
                items: siblingItems
              )
            }
          )
        }
        if !objective.decisions.isEmpty {
          sectionDivider
          decisionsSection(objective)
        }
      }
    }
  }

  private func collapsibleFollowupSection(
    _ objective: ObjectiveItem,
    hasHandoff: Bool,
    hasFollowupContent: Bool
  ) -> some View {
    let isOpen = foldState.isOpen(.followup, for: objective)
    let openCount = objective.followups.filter { $0.state == "open" }.count
    let countText: String? = openCount > 0
      ? (strings.isKorean ? "열림 \(openCount)" : "\(openCount) open")
      : (objective.followups.isEmpty ? nil : "\(objective.followups.count)")
    return VStack(alignment: .leading, spacing: 0) {
      foldSectionHeader(
        section: .followup,
        title: strings.followupSectionTitle,
        countText: countText,
        objective: objective
      )

      if isOpen {
        if hasHandoff, let handoff = objective.handoff {
          ObjectiveRetrospectiveContentView(
            handoff: handoff,
            pairedConsoleOrigin: store.detailSession?.consoleOrigin,
            strings: strings
          )
        }
        if hasFollowupContent {
          if hasHandoff { sectionDivider }
          followupsSection(objective)
        }
      }
    }
  }

  // MARK: - Header

  private func headerSection(_ objective: ObjectiveItem) -> some View {
    let primaryStatus = objective.isStopped
      ? strings.stoppedStatusLabel
      : strings.objectiveFlowStatusLabel(objective.flowColumn)
    var statusParts: [String] = [primaryStatus]
    if objective.today {
      statusParts.append(strings.todayBadge)
    }
    if let dueDate = objective.dueDate, !dueDate.isEmpty {
      statusParts.append(strings.dueDateLabel(dueDate))
    }
    if isReadOnlyArchivedMode || !store.canWriteToSession || objective.isArchived {
      statusParts.append(strings.readOnlyBadge)
    }

    var affiliationParts: [String] = [
      store.scope?.commodoreName(for: objective.commodoreId),
      store.scope?.theaterLabel(commodoreId: objective.commodoreId, theaterId: objective.theaterId),
    ].compactMap { $0 }.filter { !$0.isEmpty }
    if !objective.isSolo { affiliationParts.append(strings.crewCountLabel(memberCount: objective.members.count)) }

    var metricParts: [String] = []
    if objective.totalMissionCount > 0 {
      metricParts.append(
        strings.missionProgress(done: objective.completedMissionCount, total: objective.totalMissionCount)
      )
    }
    if objective.totalCriteriaCount > 0 {
      metricParts.append(
        strings.criteriaProgress(met: objective.metCriteriaCount, total: objective.totalCriteriaCount)
      )
    }

    return VStack(alignment: .leading, spacing: 8) {
      SwarmTitleView(objective.title, mode: objective.executionMode, textStyle: .title3)
        .fleetFont(.title3, weight: .semibold)
        .foregroundStyle(FleetPalette.text)
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityAddTraits(.isHeader)

      Text(statusParts.joined(separator: " · "))
        .fleetFont(.footnote)
        .foregroundStyle(objective.isStopped ? FleetPalette.secondary : objective.flowColumn.tint)
        .fixedSize(horizontal: false, vertical: true)

      HStack(alignment: .center, spacing: 6) {
        if let owner = store.scope?.commodore(for: objective.commodoreId) {
          MongleAvatarView(
            input: ObjectiveAvatarResolver.commodoreInput(for: owner, book: avatarBook, size: 20)
          )
          .accessibilityHidden(true)
        } else {
          MongleAvatarView(
            input: ObjectiveAvatarResolver.commanderInput(for: objective, book: avatarBook, size: 20)
          )
          .accessibilityHidden(true)
        }

        Text(affiliationParts.joined(separator: " · "))
          .fleetFont(.footnote)
          .foregroundStyle(FleetPalette.secondary)
          .fixedSize(horizontal: false, vertical: true)
      }

      if !metricParts.isEmpty {
        Text(metricParts.joined(separator: " · "))
          .fleetFont(.caption1, weight: .medium)
          .monospacedDigit()
          .foregroundStyle(FleetPalette.secondary)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.top, 2)
      }

      if canChat(objective) {
        Button {
          openChat(objective)
        } label: {
          Label(chatStrings.title, systemImage: "bubble.left.and.text.bubble.right")
        }
        .buttonStyle(ObjectiveSecondaryActionButtonStyle())
        .padding(.top, 4)
        .accessibilityIdentifier("objectiveCommanderChatButton")
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 14)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func inlineErrorRow(_ message: String) -> some View {
    HStack(spacing: 10) {
      Image(systemName: "exclamationmark.triangle")
        .foregroundStyle(FleetPalette.secondary)
        .accessibilityHidden(true)
      Text(message)
        .fleetFont(.footnote)
        .foregroundStyle(FleetPalette.text)
      Spacer(minLength: 4)
      Button(strings.retry) {
        store.retry()
      }
      .fleetFont(.footnote, weight: .semibold)
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(MobileHomePalette.subtleFill)
  }

  // MARK: - Brief & Criteria Progress Meter

  private func briefSection(_ objective: ObjectiveItem) -> some View {
    let brief = objective.trimmedNote

    return VStack(alignment: .leading, spacing: 10) {
      if !brief.isEmpty {
        ObjectiveBriefMarkdownView(
          markdown: brief,
          isExpanded: isBriefExpanded,
          strings: strings
        ) {
          if reduceMotion {
            isBriefExpanded.toggle()
          } else {
            withAnimation(.easeInOut(duration: 0.22)) {
              isBriefExpanded.toggle()
            }
          }
        }
      }

      ObjectiveNoteAttachmentsView(
        store: store,
        target: target,
        objective: objective,
        canMutate: canMutateObjective,
        strings: strings,
        onOpenAttachment: { attachment in
          activeViewerPresentation = ObjectiveViewerPresentation(
            target: .attachment(attachment),
            items: objective.attachments.map { .attachment($0) }
          )
        },
        onRequestDelete: { attachment in
          let label = attachment.name.isEmpty ? strings.briefAttachmentBadge(attachment.n) : attachment.name
          pendingConfirmation = .removeAttachment(attachmentId: attachment.id, name: label)
        }
      )

      if !objective.criteria.isEmpty {
        VStack(alignment: .leading, spacing: 6) {
          Text(strings.criteriaProgress(met: objective.metCriteriaCount, total: objective.totalCriteriaCount))
            .fleetFont(.caption1)
            .monospacedDigit()
            .foregroundStyle(FleetPalette.secondary)
          ProgressView(value: objective.criteriaProgressFraction)
            .progressViewStyle(.linear)
            .tint(FleetPalette.aurora)
        }
        .padding(.top, brief.isEmpty && objective.attachments.isEmpty ? 0 : 4)
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 14)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  // MARK: - Criteria Section

  @ViewBuilder
  private func proposalCards(_ objective: ObjectiveItem, embeddedInReviewCard: Bool = false) -> some View {
    if !objective.criteriaProposals.isEmpty {
      let touchable = canMutateObjective && !objective.isDone
      let stack = VStack(alignment: .leading, spacing: 10) {
        if !embeddedInReviewCard {
          HStack(spacing: 8) {
            Image(systemName: "clock")
              .foregroundStyle(FleetPalette.secondary)
              .accessibilityHidden(true)
            Text(strings.pendingProposalsNotice(objective.criteriaProposals.count))
              .fleetFont(.caption1, weight: .medium)
              .foregroundStyle(FleetPalette.secondary)
          }
        }
        ForEach(objective.criteriaProposals) { proposal in
          let targetCriterion = proposal.target.flatMap { targetId in
            objective.criteria.first { $0.id == targetId }
          }
          let draftBinding = Binding<String>(
            get: { annotationDrafts[proposal.id] ?? proposal.trimmedAnnotation ?? "" },
            set: { annotationDrafts[proposal.id] = $0 }
          )
          let editorOpenBinding = Binding<Bool>(
            get: { openAnnotationIds.contains(proposal.id) },
            set: { isOpen in
              if isOpen {
                openAnnotationIds.insert(proposal.id)
              } else {
                openAnnotationIds.remove(proposal.id)
              }
            }
          )
          ObjectiveCriterionProposalCard(
            proposal: proposal,
            targetCriterion: targetCriterion,
            canAct: touchable,
            isBusy: store.isMutating,
            pairedConsoleOrigin: store.detailSession?.consoleOrigin,
            strings: strings,
            annotationDraft: draftBinding,
            isAnnotationEditorOpen: editorOpenBinding,
            annotationError: annotationErrors[proposal.id],
            onSaveAnnotation: { text in
              saveProposalAnnotation(proposalId: proposal.id, annotation: text)
            },
            onReject: {
              runMutation {
                try await store.rejectCriterionProposal(target: target, proposalId: proposal.id)
              }
            },
            onApprove: {
              pendingConfirmation = .approveProposal(proposalId: proposal.id)
            }
          )
        }
        if touchable && objective.criteriaProposals.count > 1 {
          Button(strings.approveAllProposals) {
            pendingConfirmation = .approveAllProposals(count: objective.criteriaProposals.count)
          }
          .buttonStyle(ObjectiveNeutralProminentButtonStyle())
          .disabled(store.isMutating)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)

      if embeddedInReviewCard {
        stack
      } else {
        stack
          .padding(.horizontal, 16)
          .padding(.vertical, 12)
          .background(MobileHomePalette.subtleFill)
      }
    }
  }

  private func saveProposalAnnotation(proposalId: String, annotation: String) {
    guard !store.isMutating else { return }
    annotationErrors.removeValue(forKey: proposalId)
    Task { @MainActor in
      do {
        try await store.annotateCriterionProposal(
          target: target,
          proposalId: proposalId,
          annotation: annotation
        )
        let trimmed = annotation.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
          annotationDrafts.removeValue(forKey: proposalId)
        } else {
          annotationDrafts[proposalId] = String(trimmed.prefix(ObjectiveCriterionAnnotateRequest.maxAnnotationLength))
        }
        openAnnotationIds.remove(proposalId)
      } catch let err as ObjectiveActionError {
        // Keep the user's annotation draft intact on failure.
        annotationErrors[proposalId] = strings.describeActionError(err)
      } catch is CancellationError {
        // Ignore cancellation
      } catch {
        annotationErrors[proposalId] = strings.describeTransientError(.client(.unreachable))
      }
    }
  }

  private func criteriaListContent(_ objective: ObjectiveItem) -> some View {
    let pairedOrigin = store.detailSession?.consoleOrigin
    return VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(objective.criteria.enumerated()), id: \.element.id) { index, criterion in
        let approver = objective.criterionApprover(for: criterion)
        let sourceLabel = strings.criterionSourceLabel(by: criterion.by, approver: approver)
        HStack(alignment: .top, spacing: 10) {
          Image(systemName: criterion.isMet ? "checkmark.circle.fill" : "circle")
            .font(.body)
            .foregroundStyle(criterion.isMet ? FleetPalette.positive : FleetPalette.secondary)
            .padding(.top, 1)
            .accessibilityLabel(strings.criterionStateAccessibility(isMet: criterion.isMet))

          VStack(alignment: .leading, spacing: 4) {
            Text(ObjectiveLinkText.attributed(criterion.text, pairedConsoleOrigin: pairedOrigin))
              .fleetFont(.subheadline)
              .foregroundStyle(criterion.isMet ? .secondary : .primary)
              .fixedSize(horizontal: false, vertical: true)

            if let evidence = criterion.trimmedEvidence {
              Text(ObjectiveLinkText.attributed(strings.criterionEvidence(evidence), pairedConsoleOrigin: pairedOrigin))
                .fleetFont(.caption1)
                .foregroundStyle(FleetPalette.secondary)
                .fixedSize(horizontal: false, vertical: true)
            }

            if let sourceLabel {
              Text(sourceLabel)
                .fleetFont(.caption2, weight: .medium)
                .foregroundStyle(FleetPalette.secondary)
                .accessibilityIdentifier("objectiveCriterionSource_\(criterion.id)")
            }
          }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)

        if index < objective.criteria.count - 1 {
          rowDivider(leading: 42)
        }
      }
    }
    .padding(.bottom, 4)
  }

  // MARK: - Missions Section (B-19)

  private func missionsListContent(_ objective: ObjectiveItem) -> some View {
    ObjectiveMissionsListView(
      objective: objective,
      participantActivities: participantActivities,
      pairedConsoleOrigin: store.detailSession?.consoleOrigin,
      avatarBook: avatarBook,
      strings: strings,
      expandedRecordMissionIds: $expandedRecordMissionIds
    )
  }

  @MainActor
  private func watchParticipantActivities(for objective: ObjectiveItem) async {
    guard !isReadOnlyArchivedMode,
          !objective.isArchived,
          let session = store.detailSession else {
      participantActivities = [:]
      return
    }
    let participantIds = Set([objective.id] + objective.members.map(\.id))
    let (changes, continuation) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
    let stop = session.conversationEvents.isReady
      ? session.conversationEvents.watchAgents(participantIds) { continuation.yield() }
      : {}
    defer {
      stop()
      continuation.finish()
    }
    await refreshParticipantActivities(session: session, participantIds: participantIds)
    for await _ in changes {
      try? await Task.sleep(nanoseconds: 180_000_000)
      guard !Task.isCancelled else { break }
      await refreshParticipantActivities(session: session, participantIds: participantIds)
    }
  }

  @MainActor
  private func refreshParticipantActivities(
    session: ConsoleSessionHandle,
    participantIds: Set<String>
  ) async {
    guard session.isValid, session.accessGrade == .full else { return }
    guard let sessions = try? await session.getSessions() else { return }
    guard !Task.isCancelled, session.isValid else { return }
    var next: [String: String] = [:]
    for entry in sessions where participantIds.contains(entry.sessionId) {
      next[entry.sessionId] = entry.resolvedActivity
    }
    if next != participantActivities {
      participantActivities = next
    }
  }

  // MARK: - Decisions Section

  private func decisionsSection(_ objective: ObjectiveItem) -> some View {
    let ordered = Array(objective.decisions.reversed())
    return VStack(alignment: .leading, spacing: 0) {
      sectionHeader(title: strings.decisionsTitle, countText: "\(ordered.count)")

      ForEach(Array(ordered.enumerated()), id: \.element.id) { index, decision in
        let answer = decision.formattedAnswer(declinedLabel: strings.declinedAnswer)

        VStack(alignment: .leading, spacing: 5) {
          HStack(alignment: .firstTextBaseline, spacing: 6) {
            if let header = decision.question.header, !header.isEmpty {
              Text(header)
                .fleetFont(.caption2, weight: .semibold)
                .foregroundStyle(FleetPalette.secondary)
            }
            Spacer(minLength: 4)
            if let time = strings.formatTimestamp(decision.updatedAt ?? decision.at) {
              Text(time)
                .fleetFont(.caption2)
                .foregroundStyle(FleetPalette.tertiary)
            }
          }

          Text(decision.question.text)
            .fleetFont(.subheadline)
            .foregroundStyle(FleetPalette.text)
            .fixedSize(horizontal: false, vertical: true)

          if !answer.isEmpty {
            Text("→ \(answer)")
              .fleetFont(.subheadline, weight: .medium)
              .foregroundStyle(decision.declined == true ? .secondary : .primary)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)

        if index < ordered.count - 1 {
          rowDivider(leading: 16)
        }
      }
    }
    .padding(.top, 12)
    .padding(.bottom, 4)
  }

  private var sharedFolderHasNoFiles: Bool {
    if case .loaded(let list) = sharedFolderState {
      return list.entries.isEmpty
    }
    return true
  }

  private func loadSharedFolder(objectiveId: String) async {
    guard let session = store.detailSession, session.isValid else {
      sharedFolderState = .failed(strings.unauthorizedDescription)
      return
    }
    if case .loaded = sharedFolderState {
      // Keep previously loaded entries visible while refreshing.
    } else {
      sharedFolderState = .loading
    }
    do {
      let response = try await session.objectiveFileRead(.sharedList(objectiveId: objectiveId))
      guard !Task.isCancelled else { return }
      guard store.detailSession === session, session.isValid else {
        sharedFolderState = .failed(strings.sessionReplacedDescription)
        return
      }
      if (200...299).contains(response.status) {
        let parsed = try ObjectiveFilesContract.parseSharedList(response.body)
        sharedFolderState = .loaded(parsed)
      } else {
        let code = ObjectiveFilesContract.parseServerErrorCode(response.body)
        sharedFolderState = .failed(strings.describeFileLoadError(code: code, httpStatus: response.status))
      }
    } catch is CancellationError {
      return
    } catch let clientError as ConsoleClientError {
      sharedFolderState = .failed(strings.describeTransientError(ObjectiveStateTransport.mapClientError(clientError)))
    } catch {
      sharedFolderState = .failed(strings.sharedFolderFailed)
    }
  }

  // MARK: - Results Section

  private func resultsSection(_ objective: ObjectiveItem) -> some View {
    let allResultTargets = objective.results.map { ObjectiveViewerTarget.result($0) }
    return VStack(alignment: .leading, spacing: 0) {
      sectionHeader(title: strings.resultsTitle, countText: "\(objective.results.count)")

      ForEach(Array(objective.results.enumerated()), id: \.element.id) { index, entry in
        let title = resultTitle(for: entry)
        let linkedMissionNumber = objective.missionNumber(for: entry.sourceMissionId)
        Button {
          activeViewerPresentation = ObjectiveViewerPresentation(
            target: .result(entry),
            items: allResultTargets
          )
        } label: {
          HStack(alignment: .center, spacing: 10) {
            Image(systemName: resultSymbol(for: entry))
              .font(.subheadline)
              .foregroundStyle(FleetPalette.secondary)
              .frame(width: 28, height: 28)
              .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
              .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 3) {
              Text(title)
                .fleetFont(.subheadline, weight: .medium)
                .foregroundStyle(FleetPalette.text)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)

              if let subtitle = resultSubtitle(for: entry) {
                Text(subtitle)
                  .fleetFont(.caption1)
                  .foregroundStyle(FleetPalette.secondary)
                  .multilineTextAlignment(.leading)
                  .fixedSize(horizontal: false, vertical: true)
              }

              if entry.kind == .pr || linkedMissionNumber != nil {
                let isStale = entry.kind == .pr && entry.observation?.stale == true
                let errorCode = entry.kind == .pr ? entry.observation?.errorCode : nil
                if isStale || linkedMissionNumber != nil || errorCode != nil {
                  HStack(spacing: 6) {
                    if let linkedMissionNumber {
                      Text(strings.prLinkedMissionBadge(linkedMissionNumber))
                        .fleetFont(.caption2, weight: .medium)
                        .foregroundStyle(FleetPalette.secondary)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(MobileHomePalette.subtleFill, in: Capsule())
                    }
                    if isStale {
                      Text(strings.prStaleBadge)
                        .fleetFont(.caption2, weight: .semibold)
                        .foregroundStyle(FleetPalette.apex)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(FleetPalette.apex.opacity(0.12), in: Capsule())
                    }
                    if let errorCode {
                      Text(strings.prErrorCodeLabel(errorCode))
                        .fleetFont(.caption2, weight: .medium)
                        .foregroundStyle(FleetPalette.coral)
                        .lineLimit(1)
                    }
                  }
                }
              }

              if let note = entry.note?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty {
                Text(note)
                  .fleetFont(.caption1)
                  .foregroundStyle(FleetPalette.secondary)
                  .multilineTextAlignment(.leading)
                  .fixedSize(horizontal: false, vertical: true)
              }
            }

            Spacer(minLength: 4)

            Image(systemName: "chevron.right")
              .font(.caption.weight(.semibold))
              .foregroundStyle(FleetPalette.tertiary)
              .accessibilityHidden(true)
          }
          .padding(.horizontal, 16)
          .padding(.vertical, 11)
          .frame(maxWidth: .infinity, alignment: .leading)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(strings.fileViewerOpenAccessibility(title))
        .accessibilityIdentifier("objectiveResult:\(entry.id)")

        if index < objective.results.count - 1 {
          rowDivider(leading: 54)
        }
      }
    }
    .padding(.top, 12)
    .padding(.bottom, 4)
  }

  // MARK: - Helpers

  private var sectionDivider: some View {
    Rectangle()
      .fill(MobileHomePalette.hairline)
      .frame(height: 1)
  }

  private func rowDivider(leading: CGFloat) -> some View {
    Rectangle()
      .fill(MobileHomePalette.hairline)
      .frame(height: 1)
      .padding(.leading, leading)
  }

  private func sectionHeader(title: String, countText: String) -> some View {
    HStack {
      Text(title)
        .fleetFont(.caption1, weight: .semibold)
        .foregroundStyle(FleetPalette.secondary)
      Spacer()
      Text(countText)
        .fleetFont(.caption1)
        .monospacedDigit()
        .foregroundStyle(FleetPalette.secondary)
    }
    .padding(.horizontal, 16)
    .padding(.bottom, 6)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isHeader)
  }

  private func resultSymbol(for entry: ObjectiveResultItem) -> String {
    switch entry.kind {
    case .pr: return "arrow.triangle.pull"
    case .evidence: return entry.isImageEvidence ? "photo" : "doc.text"
    case .artifact, .unknown: return "link"
    }
  }

  private func resultTitle(for entry: ObjectiveResultItem) -> String {
    if let label = entry.label?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty {
      return label
    }
    switch entry.kind {
    case .pr:
      return entry.observation?.title ?? entry.prReference ?? entry.url ?? strings.untitledArtifact
    case .evidence:
      return entry.name ?? strings.untitledArtifact
    case .artifact, .unknown:
      return entry.url ?? strings.untitledArtifact
    }
  }

  private func resultSubtitle(for entry: ObjectiveResultItem) -> String? {
    switch entry.kind {
    case .pr:
      var parts: [String] = []
      if let ref = entry.prReference { parts.append(ref) }
      if let state = entry.observation?.state { parts.append(strings.prStateLabel(state)) }
      return parts.isEmpty ? nil : parts.joined(separator: " · ")
    case .evidence:
      var parts: [String] = []
      if entry.label != nil, let name = entry.name { parts.append(name) }
      if let bytes = entry.bytes { parts.append(strings.formatBytes(bytes)) }
      return parts.isEmpty ? nil : parts.joined(separator: " · ")
    case .artifact, .unknown:
      return entry.label != nil ? entry.url : nil
    }
  }

  // MARK: - Objective Actions UI & Helpers

  private func canArchive(_ objective: ObjectiveItem) -> Bool {
    guard !isReadOnlyArchivedMode, !store.isContentHidden, !objective.isArchived else { return false }
    guard objective.isDone || objective.hasSession != true else { return false }
    return onArchiveStandalone != nil || store.canWriteToSession
  }

  private func canShowOverflowMenu(for objective: ObjectiveItem) -> Bool {
    canMutateObjective || canArchive(objective)
  }

  private func actionFeedbackRow(message: String, isError: Bool, onDismiss: @escaping () -> Void) -> some View {
    HStack(spacing: 10) {
      Image(systemName: isError ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
        .foregroundStyle(isError ? FleetPalette.coral : .secondary)
        .accessibilityHidden(true)
      Text(message)
        .fleetFont(.footnote)
        .foregroundStyle(isError ? FleetPalette.coral : .primary)
        .fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 4)
      Button {
        onDismiss()
      } label: {
        Image(systemName: "xmark")
          .font(.caption.weight(.semibold))
          .foregroundStyle(FleetPalette.secondary)
      }
      .buttonStyle(.plain)
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 10)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(MobileHomePalette.subtleFill)
  }

  private func reviewHoldTargetName(_ kind: ObjectiveReview.Kind) -> String {
    switch kind {
    case .criteria: return "criteria"
    case .review: return "review"
    case .followup: return "followup"
    }
  }

  private func reviewCard(_ objective: ObjectiveItem, review: ObjectiveReview) -> some View {
    let holdTarget = reviewHoldTargetName(review.kind)
    let matchingHold = objective.livePersonHoldEntries.first { $0.target == holdTarget }

    return VStack(alignment: .leading, spacing: 10) {
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        Label(review.title(ko: strings.isKorean), systemImage: "checklist")
          .fleetFont(.subheadline, weight: .semibold)
          .foregroundStyle(FleetPalette.apex)
          .accessibilityAddTraits(.isHeader)
        Spacer(minLength: 4)
        if let matchingHold, let age = strings.formatTimestamp(matchingHold.at) {
          Text(age)
            .fleetFont(.caption2)
            .foregroundStyle(FleetPalette.secondary)
        }
      }

      Text(review.summary(ko: strings.isKorean))
        .fleetFont(.footnote)
        .foregroundStyle(FleetPalette.text)
        .fixedSize(horizontal: false, vertical: true)

      switch review.kind {
      case .criteria:
        proposalCards(objective, embeddedInReviewCard: true)
        if matchingHold != nil && canMutateObjective {
          HStack(spacing: 8) {
            Button(strings.returnToCommodoreAction) {
              pendingConfirmation = .returnHold(target: holdTarget)
            }
            .buttonStyle(ObjectiveSecondaryActionButtonStyle())
            .disabled(store.isMutating)
            .accessibilityIdentifier("objectivePersonHoldReturn_\(holdTarget)")
          }
        }
      case .followup:
        followupsSection(objective, embeddedInReviewCard: true)
        if matchingHold != nil && canMutateObjective {
          HStack(spacing: 8) {
            Button(strings.returnToCommodoreAction) {
              pendingConfirmation = .returnHold(target: holdTarget)
            }
            .buttonStyle(ObjectiveSecondaryActionButtonStyle())
            .disabled(store.isMutating)
            .accessibilityIdentifier("objectivePersonHoldReturn_\(holdTarget)")
          }
        }
      case .review:
        if canMutateObjective {
          HStack(spacing: 8) {
            Button {
              activeSheet = .complete(objective)
            } label: {
              Label(strings.completeAction, systemImage: "checkmark.circle.fill")
            }
            .buttonStyle(ObjectiveNeutralProminentButtonStyle())
            .disabled(store.isMutating || objective.hasPendingEdits)
            .accessibilityIdentifier("objectiveCompleteButton")

            if matchingHold != nil {
              Button(strings.returnToCommodoreAction) {
                pendingConfirmation = .returnHold(target: holdTarget)
              }
              .buttonStyle(ObjectiveSecondaryActionButtonStyle())
              .disabled(store.isMutating)
              .accessibilityIdentifier("objectivePersonHoldReturn_\(holdTarget)")
            }
          }
        }
      }
    }
    .padding(14)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 16))
    .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(FleetPalette.apex.opacity(0.36)))
    .padding(.horizontal, 16)
    .padding(.bottom, 12)
  }

  private func actionBarSection(_ objective: ObjectiveItem) -> some View {
    let launchAvailable = store.isLaunchAvailable(for: objective.commodoreId)
    let hasProposals = !objective.criteriaProposals.isEmpty
    let isResume = objective.commander.started && !objective.planning
    let commenceBlockedReason: String? = hasProposals
      ? strings.criteriaPendingReason
      : (!launchAvailable ? strings.launchUnavailableReason : nil)
    let completeBlockedReason: String? = hasProposals
      ? strings.criteriaPendingReason
      : (objective.hasPendingEdits ? strings.steerRequiredReason : nil)

    return VStack(alignment: .leading, spacing: 10) {
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 8) {
          if !objective.isDone {
            if !objective.awaitingReview {
              Button {
                pendingConfirmation = .commence(isResume: isResume, memberCount: objective.members.count)
              } label: {
                Label(isResume ? strings.resumeAction : strings.commenceAction, systemImage: "play.fill")
              }
              .buttonStyle(ObjectiveNeutralProminentButtonStyle())
              .disabled(store.isMutating || commenceBlockedReason != nil)
              .accessibilityIdentifier("objectiveCommenceButton")
            }

            if objective.hasPendingEdits {
              Button {
                activeSheet = .steer(objective)
              } label: {
                Label(strings.steerAction, systemImage: "paperplane.fill")
              }
              .buttonStyle(ObjectiveNeutralProminentButtonStyle())
              .disabled(store.isMutating || hasProposals || !launchAvailable)
              .accessibilityIdentifier("objectiveSteerButton")
            }

            if objective.allowsPlanAction {
              Button {
                activeSheet = .plan(objective)
              } label: {
                Label(
                  objective.commander.started ? strings.replanAction : strings.planAction,
                  systemImage: "list.bullet.clipboard"
                )
              }
              .buttonStyle(ObjectiveSecondaryActionButtonStyle())
              .disabled(store.isMutating || !launchAvailable)
              .accessibilityIdentifier("objectivePlanButton")
            }

            if objective.allowsHandOffAction {
              Button {
                pendingConfirmation = .handOff
              } label: {
                Label(strings.handOffAction, systemImage: "arrow.right.circle")
              }
              .buttonStyle(ObjectiveSecondaryActionButtonStyle())
              .disabled(store.isMutating)
              .accessibilityIdentifier("objectiveHandOffButton")
            }

            if objective.awaitingReview && objective.pendingReview?.kind != .review {
              Button {
                activeSheet = .complete(objective)
              } label: {
                Label(strings.completeAction, systemImage: "checkmark.circle.fill")
              }
              .buttonStyle(ObjectiveSecondaryActionButtonStyle())
              .disabled(store.isMutating || completeBlockedReason != nil)
              .accessibilityIdentifier("objectiveCompleteButton")
            }

            if objective.commander.started {
              Button(role: .destructive) {
                pendingConfirmation = .stop(memberCount: objective.members.count)
              } label: {
                Label(strings.stopAction, systemImage: "stop.fill")
              }
              .buttonStyle(ObjectiveDestructiveActionButtonStyle())
              .disabled(store.isMutating)
              .accessibilityIdentifier("objectiveStopButton")
            }
          }

          if objective.allowsExtendAction {
            Button {
              activeSheet = .extend(objective)
            } label: {
              Label(strings.extendAction, systemImage: "plus.magnifyingglass")
            }
            .buttonStyle(ObjectiveSecondaryActionButtonStyle())
            .disabled(store.isMutating || !launchAvailable)
            .accessibilityIdentifier("objectiveExtendButton")
          }
        }
        .padding(.horizontal, 16)
      }

      if !objective.isDone {
        if objective.awaitingReview, let reason = completeBlockedReason {
          Text(reason)
            .fleetFont(.caption1)
            .foregroundStyle(FleetPalette.secondary)
            .padding(.horizontal, 16)
        } else if !objective.awaitingReview, let reason = commenceBlockedReason {
          Text(reason)
            .fleetFont(.caption1)
            .foregroundStyle(FleetPalette.secondary)
            .padding(.horizontal, 16)
        }
      }
    }
    .padding(.vertical, 10)
  }

  private func followupsSection(_ objective: ObjectiveItem, embeddedInReviewCard: Bool = false) -> some View {
    let ko = strings.isKorean
    let openCandidates = objective.followups.filter { $0.state == "open" }
    let discardedCandidates = objective.followups.filter { $0.state == "discarded" }
    let otherCandidates = objective.followups.filter { $0.state != "open" && $0.state != "discarded" }
    let canActOnFollowups = canMutateObjective && (objective.awaitingReview || objective.isDone)
    let chosenSelections: [ObjectiveFollowupSelection] = openCandidates.compactMap { candidate in
      guard let cid = candidate.id, let rev = candidate.rev, selectedFollowups[cid] == rev else { return nil }
      return ObjectiveFollowupSelection(id: cid, rev: rev)
    }
    let orderedBatches = objective.followupBatches.sorted { $0.at > $1.at }

    let content = VStack(alignment: .leading, spacing: 10) {
      if !openCandidates.isEmpty {
        ForEach(Array(openCandidates.enumerated()), id: \.offset) { index, candidate in
          let title = (candidate.title?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
            ?? (ko ? "후속 후보 \(index + 1)" : "Follow-up \(index + 1)")
          let cid = candidate.id
          let rev = candidate.rev
          let isChecked = cid.flatMap { id in rev.map { selectedFollowups[id] == $0 } } ?? false
          let expandKey = cid ?? "open-\(index)"

          ObjectiveFollowupCandidateRow(
            candidate: candidate,
            fallbackIndex: index,
            selectable: canActOnFollowups && cid != nil && rev != nil,
            isSelected: isChecked,
            isExpanded: expandedFollowupId == expandKey,
            allowDiscard: canActOnFollowups && cid != nil,
            isBusy: store.isMutating,
            cardBackground: embeddedInReviewCard ? MobileHomePalette.canvas : FleetPalette.panel,
            pairedConsoleOrigin: store.detailSession?.consoleOrigin,
            strings: strings,
            onToggleSelect: {
              guard let cid, let rev else { return }
              if selectedFollowups[cid] == rev {
                selectedFollowups.removeValue(forKey: cid)
              } else {
                selectedFollowups[cid] = rev
              }
            },
            onToggleExpand: {
              expandedFollowupId = (expandedFollowupId == expandKey) ? nil : expandKey
            },
            onDiscard: cid.map { candidateId in
              {
                pendingConfirmation = .discardFollowup(candidateId: candidateId, title: title)
              }
            }
          )
        }

        if canActOnFollowups {
          HStack(spacing: 8) {
            if !chosenSelections.isEmpty {
              Button(strings.followupAdoptSelectedLabel(chosenSelections.count)) {
                let selectionKey = ObjectiveCompleteConfirmationSheet.batchKey(
                  target: target,
                  selections: chosenSelections
                )
                let batchId = adoptBatchKeys[selectionKey] ?? UUID().uuidString
                adoptBatchKeys[selectionKey] = batchId
                runMutation {
                  do {
                    try await store.adoptFollowups(
                      target: target,
                      batchId: batchId,
                      followups: chosenSelections
                    )
                    adoptBatchKeys.removeValue(forKey: selectionKey)
                    for item in chosenSelections {
                      selectedFollowups.removeValue(forKey: item.id)
                    }
                  } catch let error as ObjectiveActionError {
                    if case .serverCode("followup_changed") = error {
                      adoptBatchKeys.removeValue(forKey: selectionKey)
                    }
                    // Preserve selectedFollowups checkboxes on failure.
                    throw error
                  }
                }
              }
              .buttonStyle(ObjectiveNeutralProminentButtonStyle())
              .disabled(store.isMutating)
              .accessibilityIdentifier("objectiveFollowupAdoptSelectedButton")
            }

            if objective.isFollowupSelectableForComplete {
              Button(
                chosenSelections.isEmpty
                  ? strings.completeAction
                  : strings.triageCompleteWithFollowupsAction(chosenSelections.count)
              ) {
                activeSheet = .complete(objective)
              }
              .buttonStyle(ObjectiveSecondaryActionButtonStyle())
              .disabled(store.isMutating)
              .accessibilityIdentifier("objectiveFollowupCompleteWithSelectedButton")
            }
          }
          .padding(.top, 2)
        }
      }

      if !otherCandidates.isEmpty {
        ForEach(Array(otherCandidates.enumerated()), id: \.offset) { index, candidate in
          let title = (candidate.title?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
            ?? (ko ? "후속 후보 \(index + 1)" : "Follow-up \(index + 1)")
          HStack {
            Text(title)
              .fleetFont(.footnote, weight: .medium)
              .foregroundStyle(FleetPalette.text)
            Spacer()
            Text(candidate.state == "selected" ? (ko ? "채택됨" : "Selected") : (ko ? "확인됨" : "Recorded"))
              .fleetFont(.caption2, weight: .semibold)
              .foregroundStyle(FleetPalette.secondary)
          }
          .padding(10)
          .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
      }

      if !discardedCandidates.isEmpty {
        VStack(alignment: .leading, spacing: 6) {
          Button {
            showDiscardedFollowups.toggle()
          } label: {
            HStack(spacing: 4) {
              Image(systemName: showDiscardedFollowups ? "chevron.down" : "chevron.right")
                .font(.system(size: 10, weight: .semibold))
              Text(strings.followupDiscardedCountLabel(discardedCandidates.count))
                .fleetFont(.caption1, weight: .medium)
            }
            .foregroundStyle(FleetPalette.secondary)
          }
          .buttonStyle(.plain)

          if showDiscardedFollowups {
            ForEach(Array(discardedCandidates.enumerated()), id: \.offset) { _, candidate in
              if let title = candidate.title, !title.isEmpty {
                Text(title)
                  .fleetFont(.caption1)
                  .strikethrough()
                  .foregroundStyle(FleetPalette.secondary)
                  .padding(.leading, 14)
              }
            }
          }
        }
      }

      if !orderedBatches.isEmpty {
        VStack(alignment: .leading, spacing: 8) {
          Text(ko ? "후속 생성 상태" : "Follow-up creation status")
            .fleetFont(.caption1, weight: .semibold)
            .foregroundStyle(FleetPalette.secondary)

          ForEach(orderedBatches) { batch in
            ForEach(batch.items) { item in
              HStack(alignment: .center, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                  let createdLiveMode = item.objectiveId.flatMap {
                    store.objective(for: ObjectiveTargetKey(commodoreId: objective.commodoreId, objectiveId: $0))?.executionMode
                  }
                  SwarmTitleView(
                    item.title,
                    mode: createdLiveMode,
                    referenceId: item.state == "created" ? item.objectiveId : nil,
                    textStyle: .footnote
                  )
                    .fleetFont(.footnote, weight: .medium)
                    .foregroundStyle(FleetPalette.text)
                  let itemState: String = {
                    switch item.state {
                    case "creating": return ko ? "생성 중" : "Creating"
                    case "created": return ko ? "생성 완료" : "Created"
                    case "failed": return ko ? "생성 실패" : "Failed"
                    case "confirming": return ko ? "상태 확인 중" : "Confirming"
                    case "deleted": return ko ? "삭제됨" : "Deleted"
                    case "abandoned": return ko ? "중단됨" : "Abandoned"
                    default: return ko ? "처리 중" : "In progress"
                    }
                  }()
                  let friendlyError = Self.localizedFollowupBatchError(item.error, isKorean: ko)
                  Text(friendlyError.map { "\(itemState) · \($0)" } ?? itemState)
                    .fleetFont(.caption2)
                    .foregroundStyle(item.state == "failed" ? FleetPalette.coral : .secondary)
                }
                Spacer(minLength: 4)
                if item.state == "created", let createdObjectiveId = item.objectiveId, !createdObjectiveId.isEmpty {
                  Button {
                    relatedObjectiveTarget = ObjectiveTargetKey(
                      commodoreId: objective.commodoreId,
                      objectiveId: createdObjectiveId
                    )
                  } label: {
                    HStack(spacing: 3) {
                      Text(strings.followupOpenCreatedObjective)
                      Image(systemName: "arrow.up.right")
                        .font(.system(size: 10, weight: .semibold))
                    }
                    .fleetFont(.caption1, weight: .semibold)
                    .foregroundStyle(FleetPalette.aurora)
                  }
                  .buttonStyle(.plain)
                  .accessibilityIdentifier("objectiveFollowupOpenCreated_\(createdObjectiveId)")
                } else if canMutateObjective && item.isRetryable {
                  Button(item.state == "confirming" ? (ko ? "다시 확인" : "Re-check") : (ko ? "재시도" : "Retry")) {
                    runMutation {
                      try await store.retryFollowup(
                        target: target,
                        batchId: batch.id,
                        candidateId: item.candidateId
                      )
                    }
                  }
                  .buttonStyle(ObjectiveSecondaryActionButtonStyle())
                  .disabled(store.isMutating)
                  .accessibilityIdentifier("objectiveFollowupRetry_\(batch.id)_\(item.candidateId)")
                }
              }
              .padding(10)
              .background(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                  .fill(embeddedInReviewCard ? MobileHomePalette.canvas : FleetPalette.panel)
              )
            }
          }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityIdentifier("objectiveFollowupsSection")

    return Group {
      if embeddedInReviewCard {
        content
      } else {
        content
          .padding(.horizontal, 16)
          .padding(.vertical, 12)
      }
    }
  }

  /// Maps known server batch error codes to human-friendly copy; never exposes raw codes.
  private static func localizedFollowupBatchError(_ code: String?, isKorean: Bool) -> String? {
    guard let code else { return nil }
    switch code {
    case "launch_failed":
      return isKorean ? "후속 목표를 만들지 못했어요." : "Couldn't create the follow-up objective."
    case "launch_unavailable":
      return isKorean ? "지금은 후속 목표를 만들 수 없어요." : "Follow-up creation is currently unavailable."
    case "request_timeout":
      return isKorean ? "요청 시간이 초과됐어요. 다시 확인해 주세요." : "The request timed out. Please re-check."
    default:
      return nil
    }
  }

  private func personHoldSection(_ objective: ObjectiveItem, holds: [ObjectivePersonHold]) -> some View {
    let pairedOrigin = store.detailSession?.consoleOrigin
    return VStack(alignment: .leading, spacing: 10) {
      Text(strings.personHoldBannerTitle)
        .fleetFont(.caption1, weight: .semibold)
        .foregroundStyle(FleetPalette.apex)

      ForEach(Array(holds.enumerated()), id: \.offset) { _, hold in
        VStack(alignment: .leading, spacing: 6) {
          HStack(spacing: 8) {
            Text(strings.personHoldTargetLabel(hold.target))
              .fleetFont(.caption1, weight: .semibold)
              .foregroundStyle(FleetPalette.apex)
              .padding(.horizontal, 8)
              .padding(.vertical, 2)
              .background(FleetPalette.apex.opacity(0.12), in: Capsule())

            if let age = strings.formatTimestamp(hold.at) {
              Text(age)
                .fleetFont(.caption2)
                .foregroundStyle(FleetPalette.secondary)
            }

            Spacer(minLength: 4)

            if canMutateObjective {
              Button(strings.returnToCommodoreAction) {
                pendingConfirmation = .returnHold(target: hold.target)
              }
              .buttonStyle(ObjectiveSecondaryActionButtonStyle())
              .disabled(store.isMutating)
              .accessibilityIdentifier("objectivePersonHoldReturn_\(hold.target)")
            }
          }

          let trimmedReason = hold.reason.trimmingCharacters(in: .whitespacesAndNewlines)
          if !trimmedReason.isEmpty {
            Text(ObjectiveLinkText.attributed(trimmedReason, pairedConsoleOrigin: pairedOrigin))
              .fleetFont(.footnote)
              .foregroundStyle(FleetPalette.text)
              .fixedSize(horizontal: false, vertical: true)
              .accessibilityIdentifier("objectivePersonHoldReason_\(hold.target)")
          }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MobileHomePalette.canvas, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(MobileHomePalette.subtleFill)
    .accessibilityIdentifier("objectivePersonHoldSection")
  }

  private func confirmationAlert(for confirmation: DetailConfirmation) -> Alert {
    switch confirmation {
    case .commence(let isResume, let memberCount):
      return Alert(
        title: Text(strings.commenceConfirmTitle(isResume: isResume)),
        message: Text(strings.commenceConfirmMessage(memberCount: memberCount, isResume: isResume)),
        primaryButton: .default(Text(isResume ? strings.resumeAction : strings.commenceAction)) {
          runMutation {
            let failedRoles = try await store.commenceObjective(target: target)
            if !failedRoles.isEmpty {
              actionNotice = strings.startFailedMembersNotice(failedRoles)
            }
          }
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
      )
    case .stop(let memberCount):
      return Alert(
        title: Text(strings.stopConfirmTitle),
        message: Text(strings.stopConfirmMessage(memberCount: memberCount)),
        primaryButton: .destructive(Text(strings.stopAction)) {
          runMutation { try await store.stopObjective(target: target) }
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
      )
    case .compact(let count):
      return Alert(
        title: Text(chatStrings.compactTitle),
        message: Text(chatStrings.compactMessage(count)),
        primaryButton: .destructive(Text(chatStrings.compactConfirm)) {
          compactContext()
        },
        secondaryButton: .cancel(Text(chatStrings.cancel))
      )
    case .handOff:
      return Alert(
        title: Text(strings.handOffConfirmTitle),
        message: Text(strings.handOffConfirmMessage),
        primaryButton: .default(Text(strings.handOffAction)) {
          runMutation { try await store.handOffObjective(target: target) }
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
      )
    case .reopen:
      return Alert(
        title: Text(strings.reopenConfirmTitle),
        message: Text(strings.reopenConfirmMessage),
        primaryButton: .default(Text(strings.reopenAction)) {
          runMutation { try await store.completeObjective(target: target, undone: true) }
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
      )
    case .archive:
      return Alert(
        title: Text(strings.archiveConfirmTitle),
        message: Text(strings.archiveConfirmMessage),
        primaryButton: .destructive(Text(strings.archiveAction)) {
          performArchive()
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
      )
    case .returnHold(let holdTarget):
      return Alert(
        title: Text(strings.returnHoldConfirmTitle),
        message: Text(strings.returnHoldConfirmMessage),
        primaryButton: .default(Text(strings.returnToCommodoreAction)) {
          runMutation { try await store.returnPersonHold(target: target, holdTarget: holdTarget) }
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
      )
    case .discardFollowup(let candidateId, let title):
      return Alert(
        title: Text(strings.isKorean ? "후속 후보를 폐기할까요?" : "Discard follow-up candidate?"),
        message: Text(
          strings.isKorean
            ? "\"\(title)\" 후보를 폐기합니다. 제목과 요약 흔적만 남습니다."
            : "Discard \"\(title)\"? Only its title and summary remain as a trace."
        ),
        primaryButton: .destructive(Text(strings.isKorean ? "폐기" : "Discard")) {
          runMutation {
            try await store.discardFollowup(target: target, candidateId: candidateId)
            selectedFollowups.removeValue(forKey: candidateId)
          }
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
      )
    case .approveProposal(let proposalId):
      return Alert(
        title: Text(strings.approveProposalConfirmTitle),
        message: Text(strings.approveProposalConfirmMessage),
        primaryButton: .default(Text(strings.approveProposal)) {
          runMutation { try await store.approveCriterionProposal(target: target, proposalId: proposalId) }
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
      )
    case .approveAllProposals(let count):
      return Alert(
        title: Text(strings.approveAllProposalsConfirmTitle),
        message: Text(strings.approveAllProposalsConfirmMessage(count)),
        primaryButton: .default(Text(strings.approveAllProposals)) {
          runMutation { try await store.approveAllCriterionProposals(target: target) }
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
      )
    case .removeMember(let memberId, let role):
      return Alert(
        title: Text(strings.memberRemoveConfirmTitle),
        message: Text(strings.memberRemoveConfirmMessage(role)),
        primaryButton: .destructive(Text(strings.memberRemoveAction)) {
          runMutation { try await store.removeMember(target: target, memberId: memberId) }
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
      )
    case .removeAttachment(let attachmentId, let name):
      return Alert(
        title: Text(strings.briefAttachmentDeleteConfirmTitle),
        message: Text(strings.briefAttachmentDeleteConfirmMessage(name)),
        primaryButton: .destructive(Text(strings.briefAttachmentDeleteAction)) {
          runMutation { try await store.removeObjectiveAttachment(target: target, attachmentId: attachmentId) }
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
      )
    }
  }

  private func isObjectiveScheduleBusy(_ item: ObjectiveItem) -> Bool {
    let activity = participantActivities[item.id]
    return activity == "running" || activity == "awaiting"
  }

  @ViewBuilder
  private func actionSheetView(for sheet: DetailActionSheet) -> some View {
    switch sheet {
    case .edit(let item):
      ObjectiveEditSheet(
        store: store,
        target: target,
        initialTitle: item.title,
        initialNote: item.note,
        initialToday: item.today,
        initialDueDate: item.trimmedDueDate,
        isScheduleBusy: isObjectiveScheduleBusy(item),
        strings: strings
      ) {
        actionError = nil
        actionNotice = strings.actionCompletedNotice
      }
    case .plan(let item):
      ObjectiveContextActionSheet(
        title: strings.planSheetTitle,
        actionLabel: item.commander.started ? strings.replanAction : strings.planAction,
        placeholder: strings.planContextPlaceholder,
        initialText: item.planRequest ?? "",
        required: false,
        strings: strings
      ) { context in
        try await store.requestPlan(target: target, context: context)
        actionError = nil
        actionNotice = strings.actionCompletedNotice
      }
    case .steer:
      ObjectiveContextActionSheet(
        title: strings.steerSheetTitle,
        actionLabel: strings.steerAction,
        placeholder: strings.steerContextPlaceholder,
        initialText: "",
        required: false,
        strings: strings
      ) { context in
        try await store.steerObjective(target: target, context: context)
        actionError = nil
        actionNotice = strings.actionCompletedNotice
      }
    case .extend:
      ObjectiveContextActionSheet(
        title: strings.extendSheetTitle,
        actionLabel: strings.extendAction,
        placeholder: strings.extendContextPlaceholder,
        initialText: "",
        required: true,
        strings: strings
      ) { context in
        try await store.extendObjective(target: target, context: context)
        actionError = nil
        actionNotice = strings.actionCompletedNotice
      }
    case .complete(let item):
      ObjectiveCompleteConfirmationSheet(
        store: store,
        objective: item,
        target: target,
        selectedFollowups: $selectedFollowups,
        adoptBatchKeys: $adoptBatchKeys,
        strings: strings
      ) {
        actionError = nil
        actionNotice = strings.actionCompletedNotice
      }
    case .modelLaunch(let item, let sheetTarget):
      let activity: String = {
        switch sheetTarget {
        case .commander: return participantActivities[item.id] ?? "closed"
        case .member(let member): return member.sessionName != nil ? (participantActivities[member.id] ?? "closed") : "closed"
        }
      }()
      ObjectiveModelLaunchSheet(
        store: store,
        objectiveTarget: target,
        objective: item,
        target: sheetTarget,
        liveActivity: activity,
        initialRoster: launchModelRoster,
        strings: strings
      ) {
        actionError = nil
        actionNotice = strings.actionCompletedNotice
      }
    case .memberEditor(let mode):
      ObjectiveMemberEditorSheet(
        store: store,
        objectiveTarget: target,
        mode: mode,
        strings: strings
      ) {
        actionError = nil
        actionNotice = strings.actionCompletedNotice
      }
    }
  }

  private func runMutation(_ operation: @escaping @MainActor () async throws -> Void) {
    guard !store.isMutating else { return }
    actionError = nil
    actionNotice = nil
    Task { @MainActor in
      do {
        try await operation()
      } catch let err as ObjectiveActionError {
        actionError = strings.describeActionError(err)
      } catch is CancellationError {
        // Ignore cancellation
      } catch {
        actionError = strings.describeTransientError(.client(.unreachable))
      }
    }
  }

  private func compactContext() {
    guard let session = store.detailSession else { return }
    let strings = chatStrings, id = target.objectiveId
    actionError = nil
    actionNotice = nil
    Task { @MainActor in
      do {
        let counts = try await ObjectiveContextCompaction.run(session: session, objectiveId: id, strings: strings)
        guard target.objectiveId == id else { return }
        if counts.requested > 0 { actionNotice = counts.summary(strings) } else { actionError = counts.summary(strings) }
      } catch {
        guard target.objectiveId == id, session.isValid else { return }
        actionError = ObjectiveContextCompaction.describe(error, strings: strings)
      }
    }
  }

  private func performArchive() {
    guard !isArchivingStandalone, let objective else { return }
    if let onArchiveStandalone {
      isArchivingStandalone = true
      let instanceToken = archiveInstanceToken
      Task {
        let ok = await onArchiveStandalone(objective)
        await MainActor.run {
          isArchivingStandalone = false
          guard archiveInstanceToken == instanceToken else { return }
          if ok {
            onBack?()
          }
        }
      }
    } else {
      runMutation {
        try await store.archiveObjective(target: target)
        onBack?()
      }
    }
  }
}

// MARK: - Objective Edit & Context Sheets

private struct ObjectiveEditSheet: View {
  @ObservedObject var store: ObjectiveBrowserStore
  let target: ObjectiveTargetKey
  let initialToday: Bool
  let initialDueDate: String?
  let isScheduleBusy: Bool
  let strings: ObjectiveStrings
  let onSaved: () -> Void

  @Environment(\.dismiss) private var dismiss
  @State private var title: String
  @State private var note: String
  @State private var today: Bool
  @State private var hasDueDate: Bool
  @State private var dueDateValue: Date
  @State private var isSubmitting = false
  @State private var errorMessage: String?

  init(
    store: ObjectiveBrowserStore,
    target: ObjectiveTargetKey,
    initialTitle: String,
    initialNote: String,
    initialToday: Bool,
    initialDueDate: String?,
    isScheduleBusy: Bool,
    strings: ObjectiveStrings,
    onSaved: @escaping () -> Void
  ) {
    self.store = store
    self.target = target
    self.initialToday = initialToday
    self.initialDueDate = initialDueDate
    self.isScheduleBusy = isScheduleBusy
    self.strings = strings
    self.onSaved = onSaved
    _title = State(initialValue: initialTitle)
    _note = State(initialValue: initialNote)
    _today = State(initialValue: initialToday)
    _hasDueDate = State(initialValue: initialDueDate != nil)
    _dueDateValue = State(initialValue: ObjectiveDueDate.date(from: initialDueDate) ?? Date())
  }

  private var canSave: Bool {
    !isSubmitting && !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  var body: some View {
    NavigationStack {
      Form {
        Section(strings.titleFieldLabel) {
          TextField(strings.titlePlaceholder, text: $title)
            .disabled(isSubmitting)
        }
        Section(strings.briefFieldLabel) {
          TextEditor(text: $note)
            .frame(minHeight: 100)
            .disabled(isSubmitting)
        }
        Section(strings.dueDateSectionLabel) {
          Toggle(strings.dueDateToggleLabel, isOn: $hasDueDate)
            .disabled(isSubmitting || isScheduleBusy)
            .accessibilityIdentifier("objectiveEditDueDateToggle")

          if hasDueDate {
            DatePicker(
              strings.dueDateSectionLabel,
              selection: $dueDateValue,
              displayedComponents: .date
            )
            .datePickerStyle(.compact)
            .disabled(isSubmitting || isScheduleBusy)
            .accessibilityIdentifier("objectiveEditDueDatePicker")

            Button(role: .destructive) {
              hasDueDate = false
            } label: {
              Text(strings.dueDateClearAction)
            }
            .disabled(isSubmitting || isScheduleBusy)
            .accessibilityIdentifier("objectiveEditDueDateClear")
          }

          Toggle(strings.todayToggleLabel, isOn: $today)
            .disabled(isSubmitting || isScheduleBusy)
            .accessibilityIdentifier("objectiveEditTodayToggle")

          if isScheduleBusy {
            Text(strings.scheduleBusyLockedNotice)
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.secondary)
          }
        }
        if let errorMessage {
          Section {
            Label(errorMessage, systemImage: "exclamationmark.triangle")
              .fleetFont(.footnote)
              .foregroundStyle(FleetPalette.coral)
          }
        }
      }
      .navigationTitle(strings.editObjectiveTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.cancelButton) { dismiss() }
            .disabled(isSubmitting)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(isSubmitting ? strings.workingStatus : strings.saveButton) {
            save()
          }
          .disabled(!canSave)
        }
      }
    }
    .interactiveDismissDisabled(isSubmitting)
  }

  private func save() {
    guard canSave else { return }
    let nextDueIso: String? = hasDueDate ? ObjectiveDueDate.isoString(from: dueDateValue) : nil
    let dueChanged = nextDueIso != initialDueDate
    let todayChanged = today != initialToday
    let duePatch: ObjectiveNullablePatch<String>
    if !isScheduleBusy && dueChanged {
      duePatch = nextDueIso.map { .set($0) } ?? .clear
    } else {
      duePatch = .omit
    }
    let todayPatch: Bool? = (!isScheduleBusy && todayChanged) ? today : nil

    isSubmitting = true
    errorMessage = nil
    Task { @MainActor in
      do {
        try await store.patchObjective(
          target: target,
          title: title,
          note: note,
          today: todayPatch,
          dueDate: duePatch
        )
        isSubmitting = false
        onSaved()
        dismiss()
      } catch let err as ObjectiveActionError {
        // Preserve all form fields & date selections on failure.
        isSubmitting = false
        errorMessage = strings.describeActionError(err)
      } catch is CancellationError {
        isSubmitting = false
      } catch {
        isSubmitting = false
        errorMessage = strings.describeTransientError(.client(.unreachable))
      }
    }
  }
}

private struct ObjectiveContextActionSheet: View {
  let title: String
  let actionLabel: String
  let placeholder: String
  let required: Bool
  let strings: ObjectiveStrings
  let onSubmit: @MainActor (String) async throws -> Void

  @Environment(\.dismiss) private var dismiss
  @State private var text: String
  @State private var isSubmitting = false
  @State private var errorMessage: String?

  init(
    title: String,
    actionLabel: String,
    placeholder: String,
    initialText: String,
    required: Bool,
    strings: ObjectiveStrings,
    onSubmit: @escaping @MainActor (String) async throws -> Void
  ) {
    self.title = title
    self.actionLabel = actionLabel
    self.placeholder = placeholder
    self.required = required
    self.strings = strings
    self.onSubmit = onSubmit
    _text = State(initialValue: initialText)
  }

  private var canSubmit: Bool {
    if isSubmitting { return false }
    if required {
      return !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
    return true
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          ZStack(alignment: .topLeading) {
            if text.isEmpty {
              Text(placeholder)
                .fleetFont(.body)
                .foregroundStyle(FleetPalette.tertiary)
                .padding(.top, 8)
                .padding(.leading, 4)
            }
            TextEditor(text: $text)
              .frame(minHeight: 120)
              .disabled(isSubmitting)
          }
        }
        if let errorMessage {
          Section {
            Label(errorMessage, systemImage: "exclamationmark.triangle")
              .fleetFont(.footnote)
              .foregroundStyle(FleetPalette.coral)
          }
        }
      }
      .navigationTitle(title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.cancelButton) { dismiss() }
            .disabled(isSubmitting)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(isSubmitting ? strings.workingStatus : actionLabel) {
            submit()
          }
          .disabled(!canSubmit)
        }
      }
    }
    .interactiveDismissDisabled(isSubmitting)
  }

  private func submit() {
    guard canSubmit else { return }
    isSubmitting = true
    errorMessage = nil
    Task { @MainActor in
      do {
        try await onSubmit(text)
        isSubmitting = false
        dismiss()
      } catch let err as ObjectiveActionError {
        isSubmitting = false
        errorMessage = strings.describeActionError(err)
      } catch is CancellationError {
        isSubmitting = false
      } catch {
        isSubmitting = false
        errorMessage = strings.describeTransientError(.client(.unreachable))
      }
    }
  }
}

/// One stable reference Home puts in the environment once. Reading `ownerIds` re-renders only the detail that asks.
@MainActor
@Observable
final class ObjectiveOwnerPort {
  private(set) var ownerIds: Set<String> = []
  /// Closes the objective screen on top and opens the owner's existing conversation.
  @ObservationIgnored var openCommodore: ((String) -> Void)?

  func setOwners(_ ids: Set<String>) {
    if ids != ownerIds { ownerIds = ids }
  }

  func canOpen(_ commodoreId: String) -> Bool { openCommodore != nil && ownerIds.contains(commodoreId) }

  func open(_ commodoreId: String) {
    guard canOpen(commodoreId) else { return }
    openCommodore?(commodoreId)
  }
}

extension EnvironmentValues {
  @Entry var objectiveOwnerPort: ObjectiveOwnerPort? = nil
}

/// High-contrast neutral action, including when the user overrides system appearance.
struct ObjectiveNeutralProminentButtonStyle: ButtonStyle {
  var compact: Bool = true
  @Environment(\.isEnabled) private var isEnabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .fleetFont(compact ? .footnote : .subheadline, weight: .semibold)
      .foregroundStyle(FleetPalette.inverse)
      .padding(.horizontal, compact ? 12 : 16)
      .frame(minHeight: compact ? 34 : 42)
      .background(
        FleetPalette.text,
        in: RoundedRectangle(cornerRadius: 10, style: .continuous)
      )
      .opacity(!isEnabled ? 0.38 : (configuration.isPressed ? 0.78 : 1.0))
      .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
  }
}

struct ObjectiveSecondaryActionButtonStyle: ButtonStyle {
  var compact: Bool = true
  @Environment(\.isEnabled) private var isEnabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .fleetFont(compact ? .footnote : .subheadline, weight: .medium)
      .foregroundStyle(FleetPalette.text)
      .padding(.horizontal, compact ? 12 : 16)
      .frame(minHeight: compact ? 34 : 42)
      .background(
        MobileHomePalette.subtleFill,
        in: RoundedRectangle(cornerRadius: 10, style: .continuous)
      )
      .overlay(
        RoundedRectangle(cornerRadius: 10, style: .continuous)
          .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
      )
      .opacity(!isEnabled ? 0.42 : (configuration.isPressed ? 0.72 : 1.0))
      .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
  }
}

struct ObjectiveDestructiveActionButtonStyle: ButtonStyle {
  var compact: Bool = true
  @Environment(\.isEnabled) private var isEnabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .fleetFont(compact ? .footnote : .subheadline, weight: .medium)
      .foregroundStyle(FleetPalette.coral)
      .padding(.horizontal, compact ? 12 : 16)
      .frame(minHeight: compact ? 34 : 42)
      .background(
        FleetPalette.coral.opacity(0.08),
        in: RoundedRectangle(cornerRadius: 10, style: .continuous)
      )
      .overlay(
        RoundedRectangle(cornerRadius: 10, style: .continuous)
          .strokeBorder(FleetPalette.coral.opacity(0.28), lineWidth: 1)
      )
      .opacity(!isEnabled ? 0.42 : (configuration.isPressed ? 0.72 : 1.0))
      .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
  }
}
