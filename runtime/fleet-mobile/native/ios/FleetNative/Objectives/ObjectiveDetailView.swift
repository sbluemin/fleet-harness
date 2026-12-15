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
  var allowChat = false
  var focusMissionId: String? = nil
  var readonlyObjective: ObjectiveItem? = nil
  var onRefreshReadOnly: (() -> Void)? = nil
  var onArchiveStandalone: ((_ objective: ObjectiveItem) async -> Bool)? = nil
  var onArchiveRootRecord: ((_ commodoreId: String, _ targetId: String, _ title: String) async -> Bool)? = nil
  @State private var showingChat = false
  @State private var isArchivingStandalone = false
  @State private var archiveInstanceToken = UUID()
  @State private var actionError: String?
  @State private var actionNotice: String?
  @State private var pendingConfirmation: DetailConfirmation?
  @State private var activeSheet: DetailActionSheet?

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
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

    var id: String {
      switch self {
      case .commence(let isResume, _): return "commence-\(isResume)"
      case .stop: return "stop"
      case .handOff: return "handOff"
      case .complete: return "complete"
      case .reopen: return "reopen"
      case .archive: return "archive"
      case .returnHold(let target): return "returnHold-\(target)"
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
            .foregroundStyle(.secondary)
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
          .buttonStyle(.borderedProminent)
          if let onBack {
            Button(showBackButton ? strings.backToOrigin : strings.backToList, action: onBack)
              .fleetFont(.body)
              .buttonStyle(.bordered)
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
    .allowsHitTesting(!showingChat)
    .accessibilityHidden(showingChat)
    .toolbar(showingChat ? .hidden : .visible, for: .navigationBar)
    .overlay {
      if showingChat && !isReadOnlyArchivedMode {
        CommanderChatDestination(
          store: store,
          target: target,
          avatarBook: avatarBook,
          strings: strings,
          onArchiveRootRecord: onArchiveRootRecord
        ) {
          showingChat = false
        }
        .transition(reduceMotion ? .opacity : .move(edge: .trailing))
      }
    }
    .animation(reduceMotion ? .linear(duration: MobileHomeMotionSpec.reducedFadeDuration) : .easeInOut(duration: 0.26), value: showingChat)
    .onChange(of: target) { _, _ in
      archiveInstanceToken = UUID()
      showingChat = false
      isBriefExpanded = false
      isRetroExpanded = false
      actionError = nil
      actionNotice = nil
      pendingConfirmation = nil
      activeSheet = nil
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
  }

  // MARK: - Detail Scroll Body

  private func detailScrollView(_ objective: ObjectiveItem) -> some View {
    ScrollViewReader { proxy in
      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          headerSection(objective)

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

          if !isReadOnlyArchivedMode, let inlineError = store.inlineError {
            sectionDivider
            inlineErrorRow(inlineError)
          }

          if !objective.trimmedNote.isEmpty || !objective.criteria.isEmpty {
            sectionDivider
            briefSection(objective)
          }

          if !objective.criteria.isEmpty || !objective.criteriaProposals.isEmpty {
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

          if let retrospective = objective.handoff?.retrospective, !retrospective.isEmpty {
            sectionDivider
            retrospectiveSection(retrospective)
          }

          if objective.trimmedNote.isEmpty
              && objective.criteria.isEmpty
              && objective.missions.isEmpty
              && objective.decisions.isEmpty
              && objective.results.isEmpty {
            sectionDivider
            Text(strings.noBriefDetails)
              .fleetFont(.subheadline)
              .foregroundStyle(.secondary)
              .frame(maxWidth: .infinity, alignment: .center)
              .padding(.horizontal, 16)
              .padding(.vertical, 28)
          }
        }
        .padding(.bottom, 24)
      }
      .background(MobileHomePalette.canvas)
      .refreshable {
        if let onRefreshReadOnly {
          onRefreshReadOnly()
        } else if !isReadOnlyArchivedMode {
          store.refresh(reason: .manual)
        }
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
      if allowChat && !isReadOnlyArchivedMode, store.chatSession(for: target) != nil {
        Button {
          guard store.chatSession(for: target) != nil else { return }
          showingChat = true
        } label: {
          Label(strings.isKorean ? "지휘관 대화" : "Commander chat", systemImage: "bubble.left.and.bubble.right")
            .fleetFont(.subheadline, weight: .medium)
        }
        .accessibilityIdentifier("openCommanderChat")
      }
      Text(objective.title)
        .fleetFont(.title3, weight: .semibold)
        .foregroundStyle(.primary)
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityAddTraits(.isHeader)

      Text(statusParts.joined(separator: " · "))
        .fleetFont(.footnote)
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)

      HStack(alignment: .center, spacing: 6) {
        MongleAvatarView(
          input: ObjectiveAvatarResolver.commanderInput(for: objective, book: avatarBook, size: 20)
        )
        .accessibilityHidden(true)

        Text(affiliationParts.joined(separator: " · "))
          .fleetFont(.footnote)
          .foregroundStyle(.secondary)
          .fixedSize(horizontal: false, vertical: true)
      }

      if !metricParts.isEmpty {
        Text(metricParts.joined(separator: " · "))
          .fleetFont(.caption1, weight: .medium)
          .monospacedDigit()
          .foregroundStyle(.secondary)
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
        .foregroundStyle(.secondary)
        .accessibilityHidden(true)
      Text(message)
        .fleetFont(.footnote)
        .foregroundStyle(.primary)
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
          .foregroundStyle(.secondary)
          .accessibilityAddTraits(.isHeader)

        Text(brief)
          .fleetFont(.subheadline)
          .foregroundStyle(.primary)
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
            .foregroundStyle(.secondary)
          }
          .accessibilityIdentifier("objectiveBriefToggle")
        }
      }

      if !objective.criteria.isEmpty {
        VStack(alignment: .leading, spacing: 6) {
          Text(strings.criteriaProgress(met: objective.metCriteriaCount, total: objective.totalCriteriaCount))
            .fleetFont(.caption1)
            .monospacedDigit()
            .foregroundStyle(.secondary)
          ProgressView(value: objective.criteriaProgressFraction)
            .progressViewStyle(.linear)
            .tint(.primary)
        }
        .padding(.top, brief.isEmpty ? 0 : 4)
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 14)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  // MARK: - Criteria Section

  private func criteriaSection(_ objective: ObjectiveItem) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      sectionHeader(
        title: strings.criteriaTitle,
        countText: strings.criteriaMetSummary(met: objective.metCriteriaCount, total: objective.totalCriteriaCount)
      )

      if !objective.criteriaProposals.isEmpty {
        VStack(alignment: .leading, spacing: 10) {
          HStack(spacing: 8) {
            Image(systemName: "clock")
              .foregroundStyle(.secondary)
              .accessibilityHidden(true)
            Text(strings.pendingProposalsNotice(objective.criteriaProposals.count))
              .fleetFont(.caption1, weight: .medium)
              .foregroundStyle(.secondary)
          }

          ForEach(objective.criteriaProposals) { proposal in
            let targetCriterion = proposal.target.flatMap { targetId in
              objective.criteria.first { $0.id == targetId }
            }
            VStack(alignment: .leading, spacing: 6) {
              Text(strings.proposalKindLabel(proposal.kind))
                .fleetFont(.caption2, weight: .semibold)
                .foregroundStyle(.secondary)

              if proposal.kind == "revise", let oldText = targetCriterion?.text {
                Text(oldText)
                  .fleetFont(.caption1)
                  .strikethrough()
                  .foregroundStyle(.secondary)
              }

              if proposal.kind == "retire" {
                Text(targetCriterion?.text ?? proposal.text ?? "")
                  .fleetFont(.subheadline)
                  .strikethrough()
                  .foregroundStyle(.primary)
              } else if proposal.kind == "recheck" {
                Text(targetCriterion?.text ?? proposal.text ?? "")
                  .fleetFont(.subheadline)
                  .foregroundStyle(.primary)
              } else if let text = proposal.text, !text.isEmpty {
                Text(text)
                  .fleetFont(.subheadline)
                  .foregroundStyle(.primary)
              }

              if let reason = proposal.reason?.trimmingCharacters(in: .whitespacesAndNewlines), !reason.isEmpty {
                Text(reason)
                  .fleetFont(.caption1)
                  .foregroundStyle(.secondary)
              }

              if canMutateObjective && !objective.isDone {
                HStack(spacing: 8) {
                  Button(strings.rejectProposal) {
                    runMutation {
                      try await store.rejectCriterionProposal(target: target, proposalId: proposal.id)
                    }
                  }
                  .buttonStyle(.bordered)
                  .controlSize(.small)
                  .disabled(store.isMutating)

                  Button(strings.approveProposal) {
                    runMutation {
                      try await store.approveCriterionProposal(target: target, proposalId: proposal.id)
                    }
                  }
                  .buttonStyle(.borderedProminent)
                  .controlSize(.small)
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
            .buttonStyle(.borderedProminent)
            .controlSize(.small)
            .disabled(store.isMutating)
          }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MobileHomePalette.subtleFill)
      }

      if !objective.criteria.isEmpty {
        ForEach(Array(objective.criteria.enumerated()), id: \.element.id) { index, criterion in
          HStack(alignment: .top, spacing: 10) {
            Image(systemName: criterion.isMet ? "checkmark.circle.fill" : "circle")
              .font(.body)
              .foregroundStyle(criterion.isMet ? .primary : .secondary)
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
                  .foregroundStyle(.secondary)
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
                .foregroundStyle(.secondary)

              Text(mission.displayTitle)
                .fleetFont(.subheadline, weight: .medium)
                .foregroundStyle(mission.done ? .secondary : .primary)
                .fixedSize(horizontal: false, vertical: true)
            }

            Text(roleName)
              .fleetFont(.caption1)
              .foregroundStyle(.secondary)

            if mission.hasSeparateBody {
              Text(mission.text)
                .fleetFont(.caption1)
                .foregroundStyle(.secondary)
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
                .foregroundStyle(.secondary)
            }
          }

          Spacer(minLength: 4)

          if mission.done {
            Image(systemName: "checkmark.circle.fill")
              .font(.body)
              .foregroundStyle(Color.primary.opacity(0.75))
              .accessibilityLabel(strings.missionStateAccessibility(done: true))
          }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .id(mission.id)
        .background(focusMissionId == mission.id ? Color.accentColor.opacity(0.08) : Color.clear)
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
                .foregroundStyle(.secondary)
            }
            Spacer(minLength: 4)
            if let time = strings.formatTimestamp(decision.updatedAt ?? decision.at) {
              Text(time)
                .fleetFont(.caption2)
                .foregroundStyle(.tertiary)
            }
          }

          Text(decision.question.text)
            .fleetFont(.subheadline)
            .foregroundStyle(.primary)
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

  // MARK: - Results Section

  private func resultsSection(_ objective: ObjectiveItem) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      sectionHeader(title: strings.resultsTitle, countText: "\(objective.results.count)")

      ForEach(Array(objective.results.enumerated()), id: \.element.id) { index, entry in
        HStack(alignment: .top, spacing: 10) {
          Image(systemName: resultSymbol(for: entry))
            .font(.subheadline)
            .foregroundStyle(.secondary)
            .frame(width: 28, height: 28)
            .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            .accessibilityHidden(true)

          VStack(alignment: .leading, spacing: 3) {
            Text(resultTitle(for: entry))
              .fleetFont(.subheadline, weight: .medium)
              .foregroundStyle(.primary)
              .fixedSize(horizontal: false, vertical: true)

            if let subtitle = resultSubtitle(for: entry) {
              Text(subtitle)
                .fleetFont(.caption1)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            }

            if let note = entry.note?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty {
              Text(note)
                .fleetFont(.caption1)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            }
          }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)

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
          .foregroundStyle(.secondary)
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
          .foregroundStyle(.secondary)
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
        .foregroundStyle(.secondary)
      ForEach(Array(pairs.enumerated()), id: \.offset) { _, pair in
        VStack(alignment: .leading, spacing: 2) {
          Text(pair.point)
            .fleetFont(.subheadline)
            .foregroundStyle(.primary)
            .fixedSize(horizontal: false, vertical: true)
          if !pair.detail.isEmpty {
            Text(pair.detail)
              .fleetFont(.caption1)
              .foregroundStyle(.secondary)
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
        .foregroundStyle(.secondary)
      Spacer()
      Text(countText)
        .fleetFont(.caption1)
        .monospacedDigit()
        .foregroundStyle(.secondary)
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
        .foregroundStyle(isError ? .red : .secondary)
        .accessibilityHidden(true)
      Text(message)
        .fleetFont(.footnote)
        .foregroundStyle(isError ? .red : .primary)
        .fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 4)
      Button {
        onDismiss()
      } label: {
        Image(systemName: "xmark")
          .font(.caption.weight(.semibold))
          .foregroundStyle(.secondary)
      }
      .buttonStyle(.plain)
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 10)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(MobileHomePalette.subtleFill)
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
              .buttonStyle(.borderedProminent)
              .controlSize(.small)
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
              .buttonStyle(.borderedProminent)
              .controlSize(.small)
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
              .controlSize(.small)
              .disabled(store.isMutating)
              .accessibilityIdentifier("objectiveHandOffButton")
            }

            if objective.awaitingReview {
              Button {
                pendingConfirmation = .complete
              } label: {
                Label(strings.completeAction, systemImage: "checkmark.circle.fill")
                  .fleetFont(.footnote, weight: .semibold)
              }
              .buttonStyle(.borderedProminent)
              .controlSize(.small)
              .disabled(store.isMutating || completeBlockedReason != nil)
              .accessibilityIdentifier("objectiveCompleteButton")
            }

            if objective.commander.started {
              Button(role: .destructive) {
                pendingConfirmation = .stop
              } label: {
                Label(strings.stopAction, systemImage: "stop.fill")
                  .fleetFont(.footnote, weight: .medium)
              }
              .buttonStyle(.bordered)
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
            .foregroundStyle(.secondary)
            .padding(.horizontal, 16)
        } else if !objective.awaitingReview, let reason = commenceBlockedReason {
          Text(reason)
            .fleetFont(.caption1)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 16)
        }
      }
    }
    .padding(.vertical, 10)
  }

  private func personHoldSection(_ objective: ObjectiveItem) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(strings.personHoldBannerTitle)
        .fleetFont(.caption1, weight: .semibold)
        .foregroundStyle(.secondary)

      ForEach(objective.livePersonHoldTargets, id: \.self) { holdTarget in
        HStack(spacing: 10) {
          Text(strings.personHoldTargetLabel(holdTarget))
            .fleetFont(.footnote, weight: .medium)
            .foregroundStyle(.primary)
          Spacer(minLength: 4)
          Button(strings.returnToCommodoreAction) {
            pendingConfirmation = .returnHold(target: holdTarget)
          }
          .buttonStyle(.bordered)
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
      return Alert(
        title: Text(strings.completeConfirmTitle),
        message: Text(strings.completeConfirmMessage),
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
              .foregroundStyle(.red)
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
                .foregroundStyle(.tertiary)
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
              .foregroundStyle(.red)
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
