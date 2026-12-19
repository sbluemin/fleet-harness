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
  @State private var isArchivingStandalone = false
  @State private var archiveInstanceToken = UUID()
  @State private var actionError: String?
  @State private var actionNotice: String?
  @State private var pendingConfirmation: DetailConfirmation?
  @State private var adoptBatchKeys: [String: String] = [:]
  @State private var activeSheet: DetailActionSheet?
  @State private var activeViewerTarget: ObjectiveViewerTarget?
  @State private var sharedFolderState: SharedFolderLoadState = .loading
  @State private var sharedFolderReloadTick = 0

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.objectiveOwnerPort) private var ownerPort
  @State private var isBriefExpanded = false
  @State private var isRetroExpanded = false

  private enum DetailConfirmation: Identifiable {
    case commence(isResume: Bool, memberCount: Int)
    case stop
    case handOff
    case complete
    case reopen
    case archive
    case returnHold(target: String)
    case discardFollowup(candidateId: String, title: String)

    var id: String {
      switch self {
      case .commence(let isResume, _): return "commence-\(isResume)"
      case .stop: return "stop"
      case .handOff: return "handOff"
      case .complete: return "complete"
      case .reopen: return "reopen"
      case .archive: return "archive"
      case .returnHold(let target): return "returnHold-\(target)"
      case .discardFollowup(let candidateId, _): return "discardFollowup-\(candidateId)"
      }
    }
  }

  private enum DetailActionSheet: Identifiable {
    case edit(ObjectiveItem)
    case plan(ObjectiveItem)
    case steer(ObjectiveItem)
    case extend(ObjectiveItem)

    var id: String {
      switch self {
      case .edit(let item): return "edit-\(item.id)"
      case .plan(let item): return "plan-\(item.id)"
      case .steer(let item): return "steer-\(item.id)"
      case .extend(let item): return "extend-\(item.id)"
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
                  Button {
                    activeSheet = .plan(objective)
                  } label: {
                    Label(
                      objective.commander.started ? strings.replanAction : strings.planAction,
                      systemImage: "list.bullet.clipboard"
                    )
                  }
                  if objective.commander.started {
                    Button {
                      activeSheet = .steer(objective)
                    } label: {
                      Label(strings.steerAction, systemImage: "paperplane")
                    }
                  }
                  if objective.awaitingHandoff {
                    Button {
                      pendingConfirmation = .handOff
                    } label: {
                      Label(strings.handOffAction, systemImage: "arrow.right.circle")
                    }
                  }
                  if objective.awaitingReview && objective.criteriaProposals.isEmpty && !objective.hasPendingEdits {
                    Button {
                      pendingConfirmation = .complete
                    } label: {
                      Label(strings.completeAction, systemImage: "checkmark.circle")
                    }
                  }
                }
                if objective.awaitingReview || objective.isDone {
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
                if !objective.isDone && objective.commander.started {
                  Divider()
                  Button(role: .destructive) {
                    pendingConfirmation = .stop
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
      isRetroExpanded = false
      actionError = nil
      actionNotice = nil
      pendingConfirmation = nil
      activeSheet = nil
      activeViewerTarget = nil
      sharedFolderState = .loading
      sharedFolderReloadTick = 0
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
    .fullScreenCover(item: $activeViewerTarget) { viewerTarget in
      ObjectiveFileViewerSheet(
        objectiveId: target.objectiveId,
        target: viewerTarget,
        transport: store.detailSession,
        strings: strings
      ) {
        activeViewerTarget = nil
      }
    }
  }

  /// Only a live objective whose owner is on the roster gets the way back to that Commodore's conversation.
  private func talkToOwner(_ objective: ObjectiveItem) -> (() -> Void)? {
    guard !isReadOnlyArchivedMode, let ownerPort, ownerPort.canOpen(objective.commodoreId) else { return nil }
    let owner = objective.commodoreId
    return { ownerPort.open(owner) }
  }

  // MARK: - Detail Scroll Body

  private func detailScrollView(_ objective: ObjectiveItem) -> some View {
    ScrollViewReader { proxy in
      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          // Who waits for the person, read-only; replying happens with the owning Commodore.
          if !isReadOnlyArchivedMode, !objective.isArchived, let session = store.detailSession {
            ObjectiveWaitingInfo(session: session, objective: objective, isKorean: strings.isKorean, onTalk: talkToOwner(objective))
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

          if canMutateObjective {
            sectionDivider
            actionBarSection(objective)
          }

          if canMutateObjective, !objective.livePersonHoldTargets.isEmpty {
            sectionDivider
            personHoldSection(objective)
          }

          if objective.pendingReview?.kind != .followup,
             !objective.followups.isEmpty || !objective.followupBatches.isEmpty {
            sectionDivider
            followupsSection(objective)
          }

          if !isReadOnlyArchivedMode, let inlineError = store.inlineError {
            sectionDivider
            inlineErrorRow(inlineError)
          }

          if !objective.trimmedNote.isEmpty || !objective.criteria.isEmpty {
            sectionDivider
            briefSection(objective)
          }

          if !objective.criteria.isEmpty || (!objective.criteriaProposals.isEmpty && objective.pendingReview?.kind != .criteria) {
            sectionDivider
            criteriaSection(objective)
          }

          if !objective.missions.isEmpty {
            sectionDivider
            missionsSection(objective)
          }

          if !objective.decisions.isEmpty {
            sectionDivider
            decisionsSection(objective)
          }

          if !objective.results.isEmpty {
            sectionDivider
            resultsSection(objective)
          }

          if store.detailSession != nil {
            sectionDivider
            ObjectiveSharedFolderSectionView(
              state: sharedFolderState,
              strings: strings,
              onRetry: { sharedFolderReloadTick += 1 },
              onOpenEntry: { entry in
                activeViewerTarget = .sharedFile(entry)
              }
            )
          }

          if let retrospective = objective.handoff?.retrospective, !retrospective.isEmpty {
            sectionDivider
            retrospectiveSection(retrospective)
          }

          if objective.trimmedNote.isEmpty
              && objective.criteria.isEmpty
              && objective.missions.isEmpty
              && objective.decisions.isEmpty
              && objective.results.isEmpty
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
      .accessibilityIdentifier("objectiveDetailScroll")
      .onAppear {
        if let id = focusMissionId { proxy.scrollTo(id, anchor: .top) }
      }
    }
  }

  // MARK: - Header

  private func headerSection(_ objective: ObjectiveItem) -> some View {
    var statusParts: [String] = [strings.objectiveFlowStatusLabel(objective.flowColumn)]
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
    affiliationParts.append(strings.crewCountLabel(memberCount: objective.members.count))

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
      Text(objective.title)
        .fleetFont(.title3, weight: .semibold)
        .foregroundStyle(FleetPalette.text)
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityAddTraits(.isHeader)

      Text(statusParts.joined(separator: " · "))
        .fleetFont(.footnote)
        .foregroundStyle(objective.flowColumn.tint)
        .fixedSize(horizontal: false, vertical: true)

      HStack(alignment: .center, spacing: 6) {
        MongleAvatarView(
          input: ObjectiveAvatarResolver.commanderInput(for: objective, book: avatarBook, size: 20)
        )
        .accessibilityHidden(true)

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
    let shouldAllowToggle = brief.count > 140 || brief.contains("\n")

    return VStack(alignment: .leading, spacing: 10) {
      if !brief.isEmpty {
        Text(strings.briefTitle)
          .fleetFont(.caption1, weight: .semibold)
          .foregroundStyle(FleetPalette.secondary)
          .accessibilityAddTraits(.isHeader)

        Text(brief)
          .fleetFont(.subheadline)
          .foregroundStyle(FleetPalette.text)
          .lineLimit(shouldAllowToggle && !isBriefExpanded ? 3 : nil)
          .fixedSize(horizontal: false, vertical: true)

        if shouldAllowToggle {
          Button {
            if reduceMotion {
              isBriefExpanded.toggle()
            } else {
              withAnimation(.easeInOut(duration: 0.22)) {
                isBriefExpanded.toggle()
              }
            }
          } label: {
            HStack(spacing: 4) {
              Text(isBriefExpanded ? strings.showLess : strings.showMore)
                .fleetFont(.caption1, weight: .medium)
              Image(systemName: isBriefExpanded ? "chevron.up" : "chevron.down")
                .font(.caption2.weight(.semibold))
            }
            .foregroundStyle(FleetPalette.secondary)
          }
          .accessibilityIdentifier("objectiveBriefToggle")
        }
      }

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
        .padding(.top, brief.isEmpty ? 0 : 4)
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 14)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  // MARK: - Criteria Section

  @ViewBuilder
  private func proposalCards(_ objective: ObjectiveItem) -> some View {
    if !objective.criteriaProposals.isEmpty {
      VStack(alignment: .leading, spacing: 10) {
        HStack(spacing: 8) {
          Image(systemName: "clock")
            .foregroundStyle(FleetPalette.secondary)
            .accessibilityHidden(true)
          Text(strings.pendingProposalsNotice(objective.criteriaProposals.count))
            .fleetFont(.caption1, weight: .medium)
            .foregroundStyle(FleetPalette.secondary)
        }
        ForEach(objective.criteriaProposals) { proposal in
          let targetCriterion = proposal.target.flatMap { targetId in
            objective.criteria.first { $0.id == targetId }
          }
          VStack(alignment: .leading, spacing: 6) {
            Text(strings.proposalKindLabel(proposal.kind))
              .fleetFont(.caption2, weight: .semibold)
              .foregroundStyle(FleetPalette.secondary)
            if proposal.kind == "revise", let oldText = targetCriterion?.text {
              Text(oldText)
                .fleetFont(.caption1)
                .strikethrough()
                .foregroundStyle(FleetPalette.secondary)
            }
            if proposal.kind == "retire" {
              Text(targetCriterion?.text ?? proposal.text ?? "")
                .fleetFont(.subheadline)
                .strikethrough()
                .foregroundStyle(FleetPalette.text)
            } else if proposal.kind == "recheck" {
              Text(targetCriterion?.text ?? proposal.text ?? "")
                .fleetFont(.subheadline)
                .foregroundStyle(FleetPalette.text)
            } else if let text = proposal.text, !text.isEmpty {
              Text(text)
                .fleetFont(.subheadline)
                .foregroundStyle(FleetPalette.text)
            }
            if let reason = proposal.reason?.trimmingCharacters(in: .whitespacesAndNewlines), !reason.isEmpty {
              Text(reason)
                .fleetFont(.caption1)
                .foregroundStyle(FleetPalette.secondary)
            }
            if canMutateObjective && !objective.isDone {
              HStack(spacing: 8) {
                Button(strings.rejectProposal) {
                  runMutation {
                    try await store.rejectCriterionProposal(target: target, proposalId: proposal.id)
                  }
                }
                .buttonStyle(.bordered)
                .tint(.primary)
                .controlSize(.small)
                .disabled(store.isMutating)
                Button(strings.approveProposal) {
                  runMutation {
                    try await store.approveCriterionProposal(target: target, proposalId: proposal.id)
                  }
                }
                .buttonStyle(ObjectiveNeutralProminentButtonStyle())
                .disabled(store.isMutating)
              }
              .padding(.top, 2)
            }
          }
          .padding(12)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(MobileHomePalette.canvas, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        if canMutateObjective && !objective.isDone && objective.criteriaProposals.count > 1 {
          Button(strings.approveAllProposals) {
            runMutation {
              try await store.approveAllCriterionProposals(target: target)
            }
          }
          .buttonStyle(ObjectiveNeutralProminentButtonStyle())
          .disabled(store.isMutating)
        }
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(MobileHomePalette.subtleFill)
    }
  }

  private func criteriaSection(_ objective: ObjectiveItem) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      sectionHeader(
        title: strings.criteriaTitle,
        countText: strings.criteriaMetSummary(met: objective.metCriteriaCount, total: objective.totalCriteriaCount)
      )

      if objective.pendingReview?.kind != .criteria { proposalCards(objective) }

      if !objective.criteria.isEmpty {
        ForEach(Array(objective.criteria.enumerated()), id: \.element.id) { index, criterion in
          HStack(alignment: .top, spacing: 10) {
            Image(systemName: criterion.isMet ? "checkmark.circle.fill" : "circle")
              .font(.body)
              .foregroundStyle(criterion.isMet ? FleetPalette.positive : FleetPalette.secondary)
              .padding(.top, 1)
              .accessibilityLabel(strings.criterionStateAccessibility(isMet: criterion.isMet))

            VStack(alignment: .leading, spacing: 4) {
              Text(criterion.text)
                .fleetFont(.subheadline)
                .foregroundStyle(criterion.isMet ? .secondary : .primary)
                .fixedSize(horizontal: false, vertical: true)

              if let evidence = criterion.trimmedEvidence {
                Text(strings.criterionEvidence(evidence))
                  .fleetFont(.caption1)
                  .foregroundStyle(FleetPalette.secondary)
                  .fixedSize(horizontal: false, vertical: true)
              }
            }
          }
          .padding(.horizontal, 16)
          .padding(.vertical, 11)
          .frame(maxWidth: .infinity, alignment: .leading)
          .accessibilityElement(children: .combine)

          if index < objective.criteria.count - 1 {
            rowDivider(leading: 42)
          }
        }
      }
    }
    .padding(.top, 12)
    .padding(.bottom, 4)
  }

  // MARK: - Missions Section

  private func missionsSection(_ objective: ObjectiveItem) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      sectionHeader(
        title: strings.missionsTitle,
        countText: strings.missionsDoneSummary(done: objective.completedMissionCount, total: objective.totalMissionCount)
      )

      ForEach(Array(objective.missions.enumerated()), id: \.element.id) { index, mission in
        let assignedMember = objective.member(for: mission.member)
        let roleName = assignedMember?.role ?? strings.commanderRole

        HStack(alignment: .top, spacing: 10) {
          if let assignedMember {
            MongleAvatarView(
              input: ObjectiveAvatarResolver.memberInput(
                for: assignedMember,
                objectiveDone: objective.isDone,
                book: avatarBook,
                size: 28
              )
            )
          } else {
            MongleAvatarView(
              input: ObjectiveAvatarResolver.commanderInput(
                for: objective,
                book: avatarBook,
                size: 28
              )
            )
          }

          VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
              Text("\(index + 1)")
                .fleetFont(.caption2, weight: .semibold)
                .monospacedDigit()
                .foregroundStyle(FleetPalette.secondary)

              Text(mission.displayTitle)
                .fleetFont(.subheadline, weight: .medium)
                .foregroundStyle(mission.done ? .secondary : .primary)
                .fixedSize(horizontal: false, vertical: true)
            }

            Text(roleName)
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.secondary)

            if mission.hasSeparateBody {
              Text(mission.text)
                .fleetFont(.caption1)
                .foregroundStyle(FleetPalette.secondary)
                .fixedSize(horizontal: false, vertical: true)
            }

            if let latestLine = mission.latestRecordLine {
              Text(latestLine)
                .fleetFont(.caption1)
                .foregroundStyle(Color.primary.opacity(0.82))
                .padding(.top, 2)
                .fixedSize(horizontal: false, vertical: true)
            }

            if mission.unplaced == true && !mission.done {
              Text(strings.unplacedMission)
                .fleetFont(.caption2, weight: .medium)
                .foregroundStyle(FleetPalette.secondary)
            }
          }

          Spacer(minLength: 4)

          if mission.done {
            Image(systemName: "checkmark.circle.fill")
              .font(.body)
              .foregroundStyle(FleetPalette.positive)
              .accessibilityLabel(strings.missionStateAccessibility(done: true))
          }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .id(mission.id)
        .background(focusMissionId == mission.id ? FleetPalette.aurora.opacity(0.08) : Color.clear)
        .accessibilityElement(children: .combine)

        if index < objective.missions.count - 1 {
          rowDivider(leading: 54)
        }
      }
    }
    .padding(.top, 12)
    .padding(.bottom, 4)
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
    VStack(alignment: .leading, spacing: 0) {
      sectionHeader(title: strings.resultsTitle, countText: "\(objective.results.count)")

      ForEach(Array(objective.results.enumerated()), id: \.element.id) { index, entry in
        let title = resultTitle(for: entry)
        Button {
          activeViewerTarget = .result(entry)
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

  // MARK: - Retrospective Section

  private func retrospectiveSection(_ retrospective: ObjectiveRetrospective) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Text(strings.retrospectiveTitle)
          .fleetFont(.caption1, weight: .semibold)
          .foregroundStyle(FleetPalette.secondary)
          .accessibilityAddTraits(.isHeader)
        Spacer()
        Button {
          if reduceMotion {
            isRetroExpanded.toggle()
          } else {
            withAnimation(.easeInOut(duration: 0.22)) {
              isRetroExpanded.toggle()
            }
          }
        } label: {
          HStack(spacing: 4) {
            Text(isRetroExpanded ? strings.showLess : strings.showMore)
              .fleetFont(.caption1, weight: .medium)
            Image(systemName: isRetroExpanded ? "chevron.up" : "chevron.down")
              .font(.caption2.weight(.semibold))
          }
          .foregroundStyle(FleetPalette.secondary)
        }
      }

      if isRetroExpanded {
        if !retrospective.wentWell.isEmpty {
          retrospectiveGroup(title: strings.wentWellTitle, pairs: retrospective.wentWell)
        }
        if !retrospective.fellShort.isEmpty {
          retrospectiveGroup(title: strings.fellShortTitle, pairs: retrospective.fellShort)
        }
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 14)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func retrospectiveGroup(
    title: String,
    pairs: [ObjectiveRetrospectivePair]
  ) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(title)
        .fleetFont(.caption1, weight: .semibold)
        .foregroundStyle(FleetPalette.secondary)
      ForEach(Array(pairs.enumerated()), id: \.offset) { _, pair in
        VStack(alignment: .leading, spacing: 2) {
          Text(pair.point)
            .fleetFont(.subheadline)
            .foregroundStyle(FleetPalette.text)
            .fixedSize(horizontal: false, vertical: true)
          if !pair.detail.isEmpty {
            Text(pair.detail)
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.secondary)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
      }
    }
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

  private func reviewCard(_ objective: ObjectiveItem, review: ObjectiveReview) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Label(review.title(ko: strings.isKorean), systemImage: "checklist")
        .fleetFont(.subheadline, weight: .semibold)
        .foregroundStyle(FleetPalette.apex)
        .accessibilityAddTraits(.isHeader)
      Text(review.summary(ko: strings.isKorean))
        .fleetFont(.footnote)
        .foregroundStyle(FleetPalette.text)
      switch review.kind {
      case .criteria:
        proposalCards(objective)
      case .followup:
        followupsSection(objective)
      case .review:
        if canMutateObjective {
          Button {
            pendingConfirmation = .complete
          } label: {
            Label(strings.completeAction, systemImage: "checkmark.circle.fill")
              .fleetFont(.footnote, weight: .semibold)
          }
          .buttonStyle(ObjectiveNeutralProminentButtonStyle())
          .disabled(store.isMutating || objective.hasPendingEdits)
          .accessibilityIdentifier("objectiveCompleteButton")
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
                  .fleetFont(.footnote, weight: .semibold)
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
                  .fleetFont(.footnote, weight: .semibold)
              }
              .buttonStyle(ObjectiveNeutralProminentButtonStyle())
              .disabled(store.isMutating || hasProposals || !launchAvailable)
              .accessibilityIdentifier("objectiveSteerButton")
            }

            Button {
              activeSheet = .plan(objective)
            } label: {
              Label(
                objective.commander.started ? strings.replanAction : strings.planAction,
                systemImage: "list.bullet.clipboard"
              )
              .fleetFont(.footnote, weight: .medium)
            }
            .buttonStyle(.bordered)
            .tint(.primary)
            .controlSize(.small)
            .disabled(store.isMutating || !launchAvailable)
            .accessibilityIdentifier("objectivePlanButton")

            if objective.awaitingHandoff {
              Button {
                pendingConfirmation = .handOff
              } label: {
                Label(strings.handOffAction, systemImage: "arrow.right.circle")
                  .fleetFont(.footnote, weight: .medium)
              }
              .buttonStyle(.bordered)
              .tint(.primary)
              .controlSize(.small)
              .disabled(store.isMutating)
              .accessibilityIdentifier("objectiveHandOffButton")
            }

            if objective.awaitingReview && objective.pendingReview?.kind != .review {
              Button {
                pendingConfirmation = .complete
              } label: {
                Label(strings.completeAction, systemImage: "checkmark.circle.fill")
                  .fleetFont(.footnote, weight: .semibold)
              }
              .buttonStyle(.bordered)
              .tint(FleetPalette.secondary)
              .disabled(store.isMutating || completeBlockedReason != nil)
              .accessibilityIdentifier("objectiveCompleteButton")
            }

            if objective.commander.started {
              Button(role: .destructive) {
                pendingConfirmation = .stop
              } label: {
                Label(strings.stopAction, systemImage: "stop.fill")
                  .fleetFont(.footnote, weight: .medium)
                  .foregroundStyle(FleetPalette.coral)
                  .padding(.horizontal, 6)
                  .frame(minHeight: 36)
              }
              .buttonStyle(.plain)
              .controlSize(.small)
              .disabled(store.isMutating)
              .accessibilityIdentifier("objectiveStopButton")
            }
          }

          if objective.awaitingReview || objective.isDone {
            Button {
              activeSheet = .extend(objective)
            } label: {
              Label(strings.extendAction, systemImage: "plus.magnifyingglass")
                .fleetFont(.footnote, weight: .medium)
            }
            .buttonStyle(.bordered)
            .tint(.primary)
            .controlSize(.small)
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

  private func followupsSection(_ objective: ObjectiveItem) -> some View {
    let ko = strings.isKorean
    let openCount = objective.followups.filter { $0.state == "open" }.count
    let canActOnFollowups = canMutateObjective && (objective.awaitingReview || objective.isDone)
    return VStack(alignment: .leading, spacing: 10) {
      sectionHeader(
        title: ko ? "후속 목표 후보" : "Follow-up candidates",
        countText: openCount > 0
          ? (ko ? "열림 \(openCount)" : "\(openCount) open")
          : "\(objective.followups.count)"
      )

      ForEach(Array(objective.followups.enumerated()), id: \.offset) { index, candidate in
        let title = (candidate.title?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
          ?? (ko ? "후속 후보 \(index + 1)" : "Follow-up \(index + 1)")
        let stateLabel: String = {
          switch candidate.state {
          case "open": return ko ? "열림" : "Open"
          case "selected": return ko ? "채택됨" : "Selected"
          case "discarded": return ko ? "폐기됨" : "Discarded"
          default: return ko ? "확인됨" : "Recorded"
          }
        }()
        VStack(alignment: .leading, spacing: 6) {
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(title)
              .fleetFont(.subheadline, weight: .semibold)
              .foregroundStyle(candidate.state == "discarded" ? .secondary : .primary)
              .strikethrough(candidate.state == "discarded")
            Spacer(minLength: 4)
            Text(stateLabel)
              .fleetFont(.caption2, weight: .semibold)
              .foregroundStyle(candidate.state == "open" ? FleetPalette.apex : FleetPalette.secondary)
          }

          if let summary = candidate.summary?.trimmingCharacters(in: .whitespacesAndNewlines), !summary.isEmpty {
            Text(summary)
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.secondary)
          }

          if let impact = candidate.userImpact?.trimmingCharacters(in: .whitespacesAndNewlines), !impact.isEmpty {
            Text(impact)
              .fleetFont(.caption2)
              .foregroundStyle(FleetPalette.secondary)
          }

          if canActOnFollowups, candidate.state == "open", let candidateId = candidate.id {
            HStack(spacing: 8) {
              if let rev = candidate.rev {
                Button(ko ? "후속 목표로 채택" : "Adopt") {
                  let key = "\(objective.id):\(candidateId):\(rev)"
                  let batchId = adoptBatchKeys[key] ?? UUID().uuidString
                  adoptBatchKeys[key] = batchId
                  runMutation {
                    do {
                      try await store.adoptFollowups(
                        target: target,
                        batchId: batchId,
                        followups: [ObjectiveFollowupSelection(id: candidateId, rev: rev)]
                      )
                      adoptBatchKeys.removeValue(forKey: key)
                    } catch let error as ObjectiveActionError {
                      if case .serverCode("followup_changed") = error {
                        adoptBatchKeys.removeValue(forKey: key)
                      }
                      throw error
                    }
                  }
                }
                .buttonStyle(ObjectiveNeutralProminentButtonStyle())
                .disabled(store.isMutating)
                .accessibilityIdentifier("objectiveFollowupAdopt_\(candidateId)")
              }

              Button(ko ? "폐기" : "Discard") {
                pendingConfirmation = .discardFollowup(candidateId: candidateId, title: title)
              }
              .buttonStyle(.bordered)
              .tint(.primary)
              .controlSize(.small)
              .disabled(store.isMutating)
              .accessibilityIdentifier("objectiveFollowupDiscard_\(candidateId)")
            }
            .padding(.top, 2)
          }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
          RoundedRectangle(cornerRadius: 10, style: .continuous)
            .fill(FleetPalette.panel)
        )
        .accessibilityIdentifier("objectiveFollowupCard_\(candidate.id ?? "\(index)")")
      }

      if !objective.followupBatches.isEmpty {
        VStack(alignment: .leading, spacing: 8) {
          Text(ko ? "후속 생성 상태" : "Follow-up creation status")
            .fleetFont(.caption1, weight: .semibold)
            .foregroundStyle(FleetPalette.secondary)

          ForEach(objective.followupBatches) { batch in
            ForEach(batch.items) { item in
              HStack(alignment: .center, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                  Text(item.title)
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
                if canMutateObjective && item.isRetryable {
                  Button(item.state == "confirming" ? (ko ? "다시 확인" : "Re-check") : (ko ? "재시도" : "Retry")) {
                    runMutation {
                      try await store.retryFollowup(
                        target: target,
                        batchId: batch.id,
                        candidateId: item.candidateId
                      )
                    }
                  }
                  .buttonStyle(.bordered)
                  .tint(.primary)
                  .controlSize(.small)
                  .disabled(store.isMutating)
                  .accessibilityIdentifier("objectiveFollowupRetry_\(batch.id)_\(item.candidateId)")
                }
              }
              .padding(10)
              .background(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                  .fill(FleetPalette.panel)
              )
            }
          }
        }
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityIdentifier("objectiveFollowupsSection")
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

  private func personHoldSection(_ objective: ObjectiveItem) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(strings.personHoldBannerTitle)
        .fleetFont(.caption1, weight: .semibold)
        .foregroundStyle(FleetPalette.secondary)

      ForEach(objective.livePersonHoldTargets, id: \.self) { holdTarget in
        HStack(spacing: 10) {
          Text(strings.personHoldTargetLabel(holdTarget))
            .fleetFont(.footnote, weight: .medium)
            .foregroundStyle(FleetPalette.text)
          Spacer(minLength: 4)
          Button(strings.returnToCommodoreAction) {
            pendingConfirmation = .returnHold(target: holdTarget)
          }
          .buttonStyle(.bordered)
          .tint(.primary)
          .controlSize(.small)
          .disabled(store.isMutating)
        }
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 10)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(MobileHomePalette.subtleFill)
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
    case .stop:
      return Alert(
        title: Text(strings.stopConfirmTitle),
        message: Text(strings.stopConfirmMessage),
        primaryButton: .destructive(Text(strings.stopAction)) {
          runMutation { try await store.stopObjective(target: target) }
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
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
    case .complete:
      let openCount = objective?.followups.filter { $0.state == "open" }.count ?? 0
      let completeMsg: String = openCount > 0
        ? (strings.isKorean
          ? "\(strings.completeConfirmMessage)\n열린 후속 후보 \(openCount)건은 상세 화면에서 채택하거나 폐기할 수 있습니다."
          : "\(strings.completeConfirmMessage)\n\(openCount) open follow-up candidate(s) can be adopted or discarded in details.")
        : strings.completeConfirmMessage
      return Alert(
        title: Text(strings.completeConfirmTitle),
        message: Text(completeMsg),
        primaryButton: .default(Text(strings.completeAction)) {
          runMutation { try await store.completeObjective(target: target) }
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
          runMutation { try await store.discardFollowup(target: target, candidateId: candidateId) }
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
      )
    }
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
  let strings: ObjectiveStrings
  let onSaved: () -> Void

  @Environment(\.dismiss) private var dismiss
  @State private var title: String
  @State private var note: String
  @State private var today: Bool
  @State private var isSubmitting = false
  @State private var errorMessage: String?

  init(
    store: ObjectiveBrowserStore,
    target: ObjectiveTargetKey,
    initialTitle: String,
    initialNote: String,
    initialToday: Bool,
    strings: ObjectiveStrings,
    onSaved: @escaping () -> Void
  ) {
    self.store = store
    self.target = target
    self.strings = strings
    self.onSaved = onSaved
    _title = State(initialValue: initialTitle)
    _note = State(initialValue: initialNote)
    _today = State(initialValue: initialToday)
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
        Section {
          Toggle(strings.todayToggleLabel, isOn: $today)
            .disabled(isSubmitting)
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
    isSubmitting = true
    errorMessage = nil
    Task { @MainActor in
      do {
        try await store.patchObjective(target: target, title: title, note: note, today: today)
        isSubmitting = false
        onSaved()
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
      .foregroundStyle(FleetPalette.inverse)
      .padding(.horizontal, compact ? 11 : 16)
      .padding(.vertical, compact ? 6 : 10)
      .background(
        FleetPalette.text,
        in: RoundedRectangle(cornerRadius: compact ? 8 : 10, style: .continuous)
      )
      .opacity(!isEnabled ? 0.38 : (configuration.isPressed ? 0.78 : 1.0))
      .contentShape(RoundedRectangle(cornerRadius: compact ? 8 : 10, style: .continuous))
  }
}
