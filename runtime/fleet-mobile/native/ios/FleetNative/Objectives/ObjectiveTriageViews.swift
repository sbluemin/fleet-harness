import SwiftUI

// MARK: - Board Triage List View (B-13)

struct ObjectiveTriageListView: View {
  let snapshot: ObjectiveTriageSnapshot
  let store: ObjectiveBrowserStore
  let searchQuery: String
  let today: String
  let avatarBook: [String: MongleLook]
  let strings: ObjectiveStrings
  let reduceMotion: Bool
  let hasActiveFilter: Bool
  let onStartPacket: (String?) -> Void
  let onSelectObjectiveDetail: (ObjectiveItem) -> Void
  let onOpenCommodoreChat: ((_ commodoreId: String, _ askId: String?) -> Void)?
  let onResetFilters: () -> Void

  @Environment(\.objectiveOwnerPort) private var ownerPort
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    if snapshot.steps.isEmpty {
      emptyState
    } else {
      VStack(alignment: .leading, spacing: 0) {
        Button(strings.triageStartContinuousAction) { onStartPacket(snapshot.steps.first?.key) }
          .buttonStyle(ObjectiveNeutralProminentButtonStyle())
          .padding(.horizontal, FleetSpace.screen)
          .padding(.vertical, FleetSpace.s)
          .accessibilityHint(strings.triageBannerTitle(count: snapshot.filteredTotal))
          .accessibilityIdentifier("objectiveTriageStartPacketButton")

        ForEach(snapshot.asks) { triageAskRow($0) }
        ForEach(snapshot.personHoldObjectives, id: \.targetKey) { triageObjectiveRow($0) }

        if !snapshot.attentionOnlyObjectives.isEmpty {
          Text(strings.triageNeedsAttentionSection)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
            .padding(.horizontal, FleetSpace.screen)
            .padding(.top, FleetSpace.l)
            .padding(.bottom, FleetSpace.xs)
            .accessibilityAddTraits(.isHeader)
          ForEach(snapshot.attentionOnlyObjectives, id: \.targetKey) { triageObjectiveRow($0) }
        }
      }
    }
  }

  private var emptyState: some View {
    FleetEmptyNote(
      title: hasActiveFilter ? strings.filterNoMatchesTitle : strings.triageEmptyTitle,
      detail: hasActiveFilter ? strings.filterNoMatchesDescription(total: snapshot.unfilteredTotal) : strings.triageEmptyDescription,
      actionTitle: hasActiveFilter ? strings.filterResetAction : nil,
      action: onResetFilters
    )
    .accessibilityIdentifier("objectiveTriageEmpty")
  }

  private func triageAskRow(_ entry: ObjectiveTriageAskEntry) -> some View {
    let canReply = canOpenCommodore(entry.ask.commodoreId)
    return Button { onStartPacket(entry.ask.stepKey) } label: {
      FleetRow(title: entry.ask.oneLineSummary, detail: entry.commodoreName, mark: .waiting(strings.triageAskKind)) { EmptyView() }
    }
    .accessibilityValue(entry.objectiveTitle ?? "")
    .buttonStyle(FleetRowPressStyle())
    .padding(.horizontal, FleetSpace.s)
    .contextMenu {
      if let age = strings.formatTimestamp(entry.ask.at) { Text(age) }
      if canReply {
        Button { openCommodore(commodoreId: entry.ask.commodoreId, askId: entry.ask.id) } label: {
          Label(strings.triageAskReplyAction, systemImage: "bubble.left")
        }
      }
    }
    .accessibilityIdentifier("objectiveTriageAskRow_\(entry.ask.commodoreId)_\(entry.ask.id)")
  }

  private func triageObjectiveRow(_ objective: ObjectiveItem) -> some View {
    let ownerName = store.scope?.commodoreName(for: objective.commodoreId) ?? objective.commodoreId
    let review = objective.pendingReview
    let mark: FleetRowMark? = review.map { .waiting($0.title(ko: strings.isKorean)) } ?? (objective.isOverdue(today: today) ? .overdue : nil)
    return Button {
      onStartPacket(ObjectiveTriageStep.objectiveKey(commodoreId: objective.commodoreId, objectiveId: objective.id))
    } label: {
      FleetRow(title: objective.title, detail: ownerName, mark: mark) { EmptyView() }
    }
    .accessibilityValue(review?.summary(ko: strings.isKorean) ?? "")
    .buttonStyle(FleetRowPressStyle())
    .padding(.horizontal, FleetSpace.s)
    .contextMenu {
      if let age = strings.formatTimestamp(objective.effectiveUpdatedAt) { Text(age) }
      Button { onSelectObjectiveDetail(objective) } label: { Label(strings.triageOpenDetail, systemImage: "scope") }
    }
    .accessibilityIdentifier("objectiveTriageObjectiveRow_\(objective.commodoreId)_\(objective.id)")
  }

  private func canOpenCommodore(_ commodoreId: String) -> Bool {
    onOpenCommodoreChat != nil || (ownerPort?.canOpen(commodoreId) ?? false)
  }

  private func openCommodore(commodoreId: String, askId: String?) {
    if let onOpenCommodoreChat {
      onOpenCommodoreChat(commodoreId, askId)
    } else {
      ownerPort?.open(commodoreId)
    }
  }
}

// MARK: - Continuous Decision Packet View (B-13)

struct ObjectiveDecisionPacketView: View {
  @ObservedObject var store: ObjectiveBrowserStore
  @ObservedObject var packetState: ObjectiveDecisionPacketState
  let snapshot: ObjectiveTriageSnapshot
  let filterSignature: String
  let today: String
  let avatarBook: [String: MongleLook]
  let strings: ObjectiveStrings
  let onOpenObjectiveDetail: (ObjectiveItem) -> Void
  let onOpenCommodoreChat: ((_ commodoreId: String, _ askId: String?) -> Void)?
  let onBackToList: () -> Void
  let onBackToBoard: () -> Void

  @Environment(\.objectiveOwnerPort) private var ownerPort

  // Preserved per-objective across failed attempts and cancelled confirmation alerts.
  @State private var selectedFollowupsByTarget: [ObjectiveTargetKey: [String: Int]] = [:]
  @State private var expandedFollowupByTarget: [ObjectiveTargetKey: String] = [:]
  @State private var annotationDraftsByProposal: [String: String] = [:]
  @State private var openAnnotationProposals: Set<String> = []
  @State private var annotationErrorByProposal: [String: String] = [:]
  @State private var adoptBatchKeys: [String: String] = [:]
  @State private var actionErrorByStep: [String: String] = [:]
  @State private var showAllMissions = false
  @State private var showAllDecisions = false
  @State private var pendingConfirmation: PacketConfirmation?

  private enum PacketConfirmation: Identifiable {
    case approveProposal(target: ObjectiveTargetKey, stepKey: String, proposalId: String)
    case approveAllProposals(target: ObjectiveTargetKey, stepKey: String, count: Int)
    case complete(target: ObjectiveTargetKey, stepKey: String, followups: [ObjectiveFollowupSelection])
    case discardFollowup(target: ObjectiveTargetKey, stepKey: String, candidateId: String, title: String)
    case returnHold(target: ObjectiveTargetKey, stepKey: String, holdTarget: String)

    var id: String {
      switch self {
      case .approveProposal(let target, _, let id): return "approve-\(target.id)-\(id)"
      case .approveAllProposals(let target, _, _): return "approveAll-\(target.id)"
      case .complete(let target, _, _): return "complete-\(target.id)"
      case .discardFollowup(let target, _, let id, _): return "discard-\(target.id)-\(id)"
      case .returnHold(let target, _, let hold): return "return-\(target.id)-\(hold)"
      }
    }
  }

  private var actionsLocked: Bool {
    packetState.isSubmitting || store.isMutating || packetState.isTransitionGuardActive
  }

  var body: some View {
    let steps = snapshot.steps
    let currentIndex = packetState.currentIndex(in: steps)
    let currentStep = currentIndex.map { steps[$0] }

    Group {
      if let step = currentStep, let index = currentIndex {
        VStack(alignment: .leading, spacing: 14) {
          queueNavBar(index: index, total: steps.count, currentStep: step)

          if packetState.advancedNotice {
            advancedNoticeBanner
          }

          switch step {
          case .ask(let entry):
            askStepCard(entry)
          case .objective(let item):
            objectiveStepCard(item, stepKey: step.key)
          }
        }
        .padding(.horizontal, FleetSpace.screen)
        .padding(.top, 12)
        .padding(.bottom, 28)
      } else {
        allDoneView
      }
    }
    .onChange(of: packetState.activeStepKey) { _, _ in
      showAllMissions = false
      showAllDecisions = false
    }
    .onChange(of: steps) { _, nextSteps in
      packetState.sync(steps: nextSteps, filterSignature: filterSignature)
    }
    .onChange(of: filterSignature) { _, nextSig in
      packetState.sync(steps: steps, filterSignature: nextSig)
    }
    .alert(item: $pendingConfirmation) { confirmation in
      confirmationAlert(for: confirmation)
    }
  }

  // MARK: - Queue Navigation Bar

  private func queueNavBar(index: Int, total: Int, currentStep: ObjectiveTriageStep) -> some View {
    // At large text sizes the words take their own line instead of breaking.
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 0) {
        queueSteps(index: index, total: total)
        Spacer(minLength: FleetSpace.s)
        queueLinks(currentStep)
      }
      VStack(alignment: .leading, spacing: 0) {
        queueSteps(index: index, total: total)
        queueLinks(currentStep)
      }
      VStack(alignment: .leading, spacing: 0) {
        queueSteps(index: index, total: total)
        VStack(alignment: .leading, spacing: 0) { queueLinkButtons(currentStep) }
      }
    }
  }

  private func queueSteps(index: Int, total: Int) -> some View {
    HStack(spacing: 0) {
      queueButton("chevron.left", label: strings.triagePrevStep, id: "objectivePacketPrevButton", delta: -1, total: total)
      Text(strings.triageProgressLabel(current: index + 1, total: total))
        .fleetText(.aux)
        .monospacedDigit()
        .foregroundStyle(FleetPalette.secondary)
        .lineLimit(1)
        .fixedSize()
        .accessibilityIdentifier("objectivePacketProgress")
      queueButton("chevron.right", label: strings.triageNextStep, id: "objectivePacketNextButton", delta: 1, total: total)
    }
    // The arrow, not its touch area, stands on the screen's edge.
    .padding(.leading, -FleetSpace.l)
  }

  private func queueLinks(_ currentStep: ObjectiveTriageStep) -> some View {
    HStack(spacing: FleetSpace.l) { queueLinkButtons(currentStep) }
  }

  @ViewBuilder
  private func queueLinkButtons(_ currentStep: ObjectiveTriageStep) -> some View {
    Group {
      if case .objective(let item) = currentStep {
        Button(strings.triageOpenDetail) { onOpenObjectiveDetail(item) }
          .accessibilityIdentifier("objectivePacketOpenDetailButton")
      }
      Button(strings.triageBackToList, action: onBackToList)
        .accessibilityIdentifier("objectivePacketBackToListButton")
    }
    .buttonStyle(.plain)
    .fleetText(.aux, weight: .medium)
    .foregroundStyle(FleetPalette.text)
    .lineLimit(1)
    .fixedSize()
    .frame(minHeight: FleetSpace.touch)
  }

  private func queueButton(_ symbol: String, label: String, id: String, delta: Int, total: Int) -> some View {
    let isOff = total < 2 || packetState.isSubmitting
    return Button { packetState.go(delta: delta, in: snapshot.steps, filterSignature: filterSignature) } label: {
      Image(systemName: symbol)
        .font(.system(size: 14, weight: .medium))
        .foregroundStyle(isOff ? FleetPalette.secondary : FleetPalette.text)
        .frame(width: FleetSpace.touch, height: FleetSpace.touch)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(isOff)
    .accessibilityLabel(label)
    .accessibilityIdentifier(id)
  }

  private var advancedNoticeBanner: some View {
    HStack(spacing: 8) {
      Image(systemName: "checkmark.circle.fill")
        .foregroundStyle(FleetPalette.secondary)
        .font(.system(size: 14))
      Text(strings.triageAdvancedNotice)
        .fleetText(.aux, weight: .medium)
        .foregroundStyle(FleetPalette.text)
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 9)
    .background(FleetPalette.secondary.opacity(0.11), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    .accessibilityIdentifier("objectivePacketAdvancedNotice")
  }

  // MARK: - Ask Step Card (1-line summary + Commodore conversation deep link, Attention/* untouched)

  private func askStepCard(_ entry: ObjectiveTriageAskEntry) -> some View {
    let owner = store.scope?.commodore(for: entry.ask.commodoreId)
    let linkedObjective = entry.ask.objectiveId.flatMap { oid in
      store.objective(for: ObjectiveTargetKey(commodoreId: entry.ask.commodoreId, objectiveId: oid))
    }
    let canReply = canOpenCommodore(entry.ask.commodoreId)

    return VStack(alignment: .leading, spacing: FleetSpace.m) {
      HStack(spacing: FleetSpace.s) {
        if let owner {
          MongleAvatarView(
            input: ObjectiveAvatarResolver.commodoreInput(for: owner, book: avatarBook, size: 20)
          )
        }
        Text([entry.commodoreName, entry.ask.questions.count > 1 ? strings.triageAskQuestionCount(entry.ask.questions.count) : nil]
          .compactMap { $0 }.joined(separator: " · "))
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.secondary)
          .lineLimit(1)
      }

      Text(entry.ask.oneLineSummary)
        .fleetText(.title, weight: .medium)
        .foregroundStyle(FleetPalette.text)
        .fixedSize(horizontal: false, vertical: true)

      if let reason = entry.ask.distinctReason {
        Text(reason)
          .fleetText(.body)
          .foregroundStyle(FleetPalette.secondary)
          .fixedSize(horizontal: false, vertical: true)
      }

      if let linkedObjective {
        Button {
          onOpenObjectiveDetail(linkedObjective)
        } label: {
          HStack(spacing: 6) {
            Image(systemName: "target")
              .font(.system(size: 12, weight: .medium))
            ObjectiveTitleView(linkedObjective.title, mode: linkedObjective.executionMode, textStyle: .subheadline)
              .lineLimit(1)
            Image(systemName: "chevron.right")
              .font(.system(size: 11, weight: .semibold))
          }
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.text)
        }
        .buttonStyle(.plain)
      }

      if canReply {
        Button {
          openCommodore(commodoreId: entry.ask.commodoreId, askId: entry.ask.id)
        } label: {
          Text(strings.triageAskReplyAction)
        }
        .buttonStyle(ObjectiveNeutralProminentButtonStyle(compact: false))
        .accessibilityIdentifier("objectivePacketAskReplyButton")
      } else {
        Text(strings.triageAskUnavailableHint)
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.secondary)
      }
    }
    .padding(.vertical, FleetSpace.s)
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("objectivePacketAskCard_\(entry.ask.id)")
  }

  // MARK: - Objective Step Card (4-section vertical mobile flow)

  private func objectiveStepCard(_ objective: ObjectiveItem, stepKey: String) -> some View {
    let owner = store.scope?.commodore(for: objective.commodoreId)
    let ownerName = store.scope?.commodoreName(for: objective.commodoreId) ?? objective.commodoreId
    let overdue = objective.isOverdue(today: today)
    let activeHolds = livePersonHoldEntries(for: objective)
    let linkedAsks = snapshot.asks.filter { $0.ask.objectiveId == objective.id && $0.ask.commodoreId == objective.commodoreId }

    return VStack(alignment: .leading, spacing: 14) {
      // Header
      VStack(alignment: .leading, spacing: 8) {
        HStack(spacing: 6) {
          if let owner {
            MongleAvatarView(
              input: ObjectiveAvatarResolver.commodoreInput(for: owner, book: avatarBook, size: 20)
            )
          }
          Text(ownerName)
            .fleetText(.aux, weight: .medium)
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(1)

          if objective.hasDueDate, let due = objective.trimmedDueDate {
            let short = ObjectiveDueDate.shortLabel(due)
            Text(overdue ? strings.dueOverdueBadge(short) : strings.dueShortBadge(short))
              .fleetText(.aux)
              .foregroundStyle(overdue ? FleetPalette.coral : FleetPalette.secondary)
          }

          Spacer(minLength: 4)

          if let age = strings.formatTimestamp(objective.effectiveUpdatedAt) {
            Text(age)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
          }
        }

        ObjectiveTitleView(objective.title, mode: objective.executionMode, textStyle: .title3)
          .fleetText(.title, weight: .medium)
          .foregroundStyle(FleetPalette.text)
          .fixedSize(horizontal: false, vertical: true)

        if !objective.trimmedNote.isEmpty {
          Text(objective.trimmedNote)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(4)
        }
      }

      // 1. Reason section
      packetSection(title: strings.triageReasonSection) {
        VStack(alignment: .leading, spacing: 8) {
          if !activeHolds.isEmpty {
            ForEach(Array(activeHolds.enumerated()), id: \.offset) { _, hold in
              VStack(alignment: .leading, spacing: 4) {
                Text(strings.personHoldTargetLabel(hold.target))
                  .fleetText(.aux, weight: .medium)
                  .foregroundStyle(FleetPalette.warn)
                if !hold.reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                  Text(hold.reason)
                    .fleetText(.body)
                    .foregroundStyle(FleetPalette.text)
                }
              }
            }
          } else {
            let fallbackText: String = {
              if let review = objective.pendingReview {
                return review.summary(ko: strings.isKorean)
              }
              if overdue, let due = objective.trimmedDueDate {
                return strings.dueOverdueBadge(ObjectiveDueDate.shortLabel(due))
              }
              return strings.triageAttentionKind
            }()
            Text(fallbackText)
              .fleetText(.body)
              .foregroundStyle(FleetPalette.text)
          }

          ForEach(linkedAsks) { linked in
            HStack(spacing: 8) {
              Text(strings.triageAskLinkedBadge)
                .fleetText(.aux, weight: .medium)
                .foregroundStyle(FleetPalette.warn)
              Text(linked.ask.oneLineSummary)
                .fleetText(.aux)
                .foregroundStyle(FleetPalette.text)
                .lineLimit(1)
              Spacer(minLength: 4)
              if canOpenCommodore(linked.ask.commodoreId) {
                Button(strings.triageAskReplyAction) {
                  openCommodore(commodoreId: linked.ask.commodoreId, askId: linked.ask.id)
                }
                .fleetText(.aux, weight: .medium)
                .foregroundStyle(FleetPalette.text)
                .buttonStyle(.plain)
              }
            }
            .padding(10)
            .background(FleetPalette.card, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
          }
        }
      }

      // 2. Context section (missions, criteria, sealed results)
      packetSection(title: strings.triageContextSection) {
        VStack(alignment: .leading, spacing: 12) {
          if !objective.isVoyage {
            missionsSummaryBlock(objective)
            Divider()
          }
          criteriaSummaryBlock(objective)
          Divider()
          resultsSummaryBlock(objective)
        }
      }

      // 3. Decisions section (when present)
      if !objective.decisions.isEmpty {
        packetSection(title: strings.triageDecisionsSection) {
          decisionsSummaryBlock(objective.decisions)
        }
      }

      // 4. In-place Decision Actions section
      packetSection(title: strings.triageActionSection) {
        decisionActionsBlock(objective, stepKey: stepKey)
      }
    }
    .padding(.vertical, FleetSpace.s)
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("objectivePacketCard_\(objective.commodoreId)_\(objective.id)")
  }

  private func packetSection<Content: View>(
    title: String,
    @ViewBuilder content: () -> Content
  ) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(title)
        .fleetText(.aux, weight: .medium)
        .foregroundStyle(FleetPalette.secondary)
      content()
    }
    .padding(.top, FleetSpace.m)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  // MARK: - Context Sub-blocks

  private func missionsSummaryBlock(_ objective: ObjectiveItem) -> some View {
    let ordered = objective.missions.filter { !$0.done } + objective.missions.filter(\.done)
    let visible = showAllMissions ? ordered : Array(ordered.prefix(4))
    return VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text(strings.missionsTitle)
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.text)
        Spacer()
        if !objective.missions.isEmpty {
          Text(strings.missionsDoneSummary(done: objective.completedMissionCount, total: objective.totalMissionCount))
            .fleetText(.aux)
            .monospacedDigit()
            .foregroundStyle(FleetPalette.secondary)
        }
      }
      if visible.isEmpty {
        Text(strings.triageNoMissions)
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.secondary)
      } else {
        ForEach(visible) { mission in
          HStack(alignment: .top, spacing: 8) {
            Image(systemName: mission.done ? "checkmark.circle.fill" : "circle")
              .font(.system(size: 13))
              .foregroundStyle(mission.done ? FleetPalette.secondary : FleetPalette.secondary)
              .padding(.top, 2)
            VStack(alignment: .leading, spacing: 2) {
              Text(mission.displayTitle)
                .fleetText(.aux, weight: .medium)
                .foregroundStyle(mission.done ? FleetPalette.secondary : FleetPalette.text)
              if let latest = mission.latestRecordLine {
                Text(latest)
                  .fleetText(.aux)
                  .foregroundStyle(FleetPalette.secondary)
                  .lineLimit(1)
              }
            }
          }
        }
        if ordered.count > 4 {
          Button(showAllMissions ? strings.showLess : strings.triageShowAllMissions(ordered.count)) {
            showAllMissions.toggle()
          }
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.text)
          .buttonStyle(.plain)
        }
      }
    }
  }

  private func criteriaSummaryBlock(_ objective: ObjectiveItem) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text(strings.criteriaTitle)
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.text)
        Spacer()
        if !objective.criteria.isEmpty {
          Text(objective.isVoyage
            ? strings.voyageSealedSummary(sealed: objective.metCriteriaCount, total: objective.totalCriteriaCount)
            : strings.criteriaMetSummary(met: objective.metCriteriaCount, total: objective.totalCriteriaCount))
            .fleetText(.aux)
            .monospacedDigit()
            .foregroundStyle(FleetPalette.secondary)
        }
      }
      if objective.criteria.isEmpty {
        Text(strings.triageNoCriteria)
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.secondary)
      } else {
        ForEach(Array(objective.criteria.enumerated()), id: \.element.id) { idx, criterion in
          HStack(alignment: .top, spacing: 8) {
            Text("\(idx + 1)")
              .fleetText(.aux, weight: .medium)
              .monospacedDigit()
              .foregroundStyle(criterion.isMet ? FleetPalette.secondary : FleetPalette.secondary)
              .frame(width: 16, alignment: .leading)
            VStack(alignment: .leading, spacing: 2) {
              Text(criterion.text)
                .fleetText(.aux)
                .foregroundStyle(FleetPalette.text)
              if objective.isVoyage {
                Text([strings.voyageCriterionState(criterion.voyageState), criterion.returned?.reason ?? criterion.seal?.summary]
                  .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                  .fleetText(.aux)
                  .foregroundStyle(criterion.voyageState == .returned ? FleetPalette.warn : FleetPalette.secondary)
                  .lineLimit(2)
              } else if let evidence = criterion.trimmedEvidence {
                Text(strings.criterionEvidence(evidence))
                  .fleetText(.aux)
                  .foregroundStyle(FleetPalette.secondary)
                  .lineLimit(2)
              }
            }
          }
        }
      }
    }
  }

  private func resultsSummaryBlock(_ objective: ObjectiveItem) -> some View {
    HStack {
      Text(strings.resultsTitle)
        .fleetText(.aux, weight: .medium)
        .foregroundStyle(FleetPalette.text)
      Spacer()
      if objective.results.isEmpty {
        Text(strings.triageNoResults)
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.secondary)
      } else {
        Button {
          onOpenObjectiveDetail(objective)
        } label: {
          HStack(spacing: 4) {
            Text("\(objective.results.count)")
              .monospacedDigit()
            Text(strings.triageOpenDetail)
            Image(systemName: "chevron.right")
              .font(.system(size: 10, weight: .semibold))
          }
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.text)
        }
        .buttonStyle(.plain)
      }
    }
  }

  private func decisionsSummaryBlock(_ decisions: [ObjectiveDecision]) -> some View {
    let visible = showAllDecisions ? decisions : Array(decisions.suffix(3))
    return VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text(strings.decisionsTitle)
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.text)
        Spacer()
        Text("\(decisions.count)")
          .fleetText(.aux)
          .monospacedDigit()
          .foregroundStyle(FleetPalette.secondary)
      }
      ForEach(visible) { decision in
        VStack(alignment: .leading, spacing: 2) {
          Text(decision.question.text)
            .fleetText(.aux, weight: .medium)
            .foregroundStyle(FleetPalette.text)
            .lineLimit(2)
          let answer = decision.formattedAnswer(declinedLabel: strings.declinedAnswer)
          if !answer.isEmpty {
            Text(answer)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
              .lineLimit(2)
          }
        }
      }
      if decisions.count > 3 {
        Button(showAllDecisions ? strings.showLess : strings.triageShowAllDecisions(decisions.count)) {
          showAllDecisions.toggle()
        }
        .fleetText(.aux, weight: .medium)
        .foregroundStyle(FleetPalette.text)
        .buttonStyle(.plain)
      }
    }
  }

  // MARK: - Section 4: In-place Decision Actions

  @ViewBuilder
  private func decisionActionsBlock(_ objective: ObjectiveItem, stepKey: String) -> some View {
    let canWrite = store.canWriteToSession && !objective.isArchived
    let touchable = canWrite && !objective.isDone
    let hasCriteriaHold = objective.livePersonHoldTargets.contains("criteria")
    let hasReviewHold = objective.livePersonHoldTargets.contains("review")
    let hasFollowupHold = objective.livePersonHoldTargets.contains("followup")
    let showCriteriaBlock = !objective.isDone && !objective.criteriaProposals.isEmpty
    let showReviewBlock = !objective.isDone && objective.awaitingReview
    let showFollowupOnlyBlock = (hasFollowupHold || objective.isDone) && objective.followups.contains { $0.state == "open" }
    let hasInlineAction = showCriteriaBlock || showReviewBlock || showFollowupOnlyBlock

    VStack(alignment: .leading, spacing: 12) {
      if packetState.isTransitionGuardActive && hasInlineAction && canWrite {
        Text(strings.triageGuardHint)
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.secondary)
          .accessibilityIdentifier("objectivePacketTransitionGuardActive")
      }

      if let error = actionErrorByStep[stepKey] {
        Label(error, systemImage: "exclamationmark.triangle.fill")
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.coral)
          .accessibilityIdentifier("objectivePacketActionError")
      }

      if !canWrite {
        Text(strings.readOnlyBadge)
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.secondary)
      }

      if showCriteriaBlock {
        criteriaActionBlock(
          objective: objective,
          stepKey: stepKey,
          canAct: touchable,
          hasHold: hasCriteriaHold
        )
      }

      if showReviewBlock {
        reviewCompleteActionBlock(
          objective: objective,
          stepKey: stepKey,
          canAct: touchable,
          hasHold: hasReviewHold
        )
      }

      if showFollowupOnlyBlock && !showReviewBlock {
        followupAdoptionActionBlock(
          objective: objective,
          stepKey: stepKey,
          canAct: canWrite && (objective.awaitingReview || objective.isDone),
          hasHold: hasFollowupHold
        )
      }

      if !hasInlineAction {
        VStack(alignment: .leading, spacing: 10) {
          Text(strings.triageNonHoldHint)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
          HStack(spacing: 8) {
            Button(strings.triageOpenDetail) {
              onOpenObjectiveDetail(objective)
            }
            .buttonStyle(ObjectiveNeutralProminentButtonStyle(compact: true))

            if snapshot.steps.count > 1 {
              Button(strings.triageSkipNext) {
                packetState.go(delta: 1, in: snapshot.steps, filterSignature: filterSignature)
              }
              .buttonStyle(.bordered)
              .tint(.primary)
              .controlSize(.small)
            }
          }
        }
      }
    }
  }

  private func criteriaActionBlock(
    objective: ObjectiveItem,
    stepKey: String,
    canAct: Bool,
    hasHold: Bool
  ) -> some View {
    let proposals = objective.criteriaProposals
    return VStack(alignment: .leading, spacing: 10) {
      ForEach(proposals) { proposal in
        let targetCriterion = proposal.target.flatMap { tid in objective.criteria.first { $0.id == tid } }
        let draftKey = "\(objective.targetKey.id):\(proposal.id)"
        let draftBinding = Binding<String>(
          get: { annotationDraftsByProposal[draftKey] ?? proposal.trimmedAnnotation ?? "" },
          set: { annotationDraftsByProposal[draftKey] = $0 }
        )
        let editorOpenBinding = Binding<Bool>(
          get: { openAnnotationProposals.contains(draftKey) },
          set: { isOpen in
            if isOpen {
              openAnnotationProposals.insert(draftKey)
            } else {
              openAnnotationProposals.remove(draftKey)
            }
          }
        )
        ObjectiveCriterionProposalCard(
          proposal: proposal,
          targetCriterion: targetCriterion,
          canAct: canAct,
          isBusy: actionsLocked,
          pairedConsoleOrigin: store.detailSession?.consoleOrigin,
          strings: strings,
          annotationDraft: draftBinding,
          isAnnotationEditorOpen: editorOpenBinding,
          annotationError: annotationErrorByProposal[draftKey],
          onSaveAnnotation: { text in
            saveProposalAnnotation(
              target: objective.targetKey,
              stepKey: stepKey,
              proposalId: proposal.id,
              draftKey: draftKey,
              annotation: text
            )
          },
          onReject: {
            runPacketMutation(stepKey: stepKey) {
              try await store.rejectCriterionProposal(target: objective.targetKey, proposalId: proposal.id)
            }
          },
          onApprove: {
            pendingConfirmation = .approveProposal(
              target: objective.targetKey,
              stepKey: stepKey,
              proposalId: proposal.id
            )
          }
        )
      }

      if canAct {
        HStack(spacing: 8) {
          if hasHold {
            Button(strings.returnToCommodoreAction) {
              pendingConfirmation = .returnHold(target: objective.targetKey, stepKey: stepKey, holdTarget: "criteria")
            }
            .buttonStyle(ObjectiveSecondaryActionButtonStyle())
            .disabled(actionsLocked)
          }
          Spacer(minLength: 4)
          if proposals.count > 1 {
            Button(strings.approveAllProposals) {
              pendingConfirmation = .approveAllProposals(
                target: objective.targetKey,
                stepKey: stepKey,
                count: proposals.count
              )
            }
            .buttonStyle(ObjectiveNeutralProminentButtonStyle())
            .disabled(actionsLocked)
            .accessibilityIdentifier("objectivePacketApproveAllProposals")
          }
        }
      }
    }
  }

  private func reviewCompleteActionBlock(
    objective: ObjectiveItem,
    stepKey: String,
    canAct: Bool,
    hasHold: Bool
  ) -> some View {
    let openCandidates = objective.followups.filter { $0.state == "open" }
    let blockedByProposals = !objective.criteriaProposals.isEmpty
    let blockedByEdits = objective.hasPendingEdits
    let completeBlocked = blockedByProposals || blockedByEdits
    let chosenSelections = selectedFollowups(for: objective, candidates: openCandidates)

    return VStack(alignment: .leading, spacing: 10) {
      Text(strings.triageDirectReviewHint)
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.secondary)

      if !openCandidates.isEmpty {
        followupSelectableRows(
          objective: objective,
          candidates: openCandidates,
          stepKey: stepKey,
          canAct: canAct,
          allowDiscard: true
        )
      }

      if blockedByProposals {
        Text(strings.criteriaPendingReason)
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.warn)
      } else if blockedByEdits {
        Text(strings.steerRequiredReason)
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.warn)
      }

      if canAct {
        HStack(spacing: 8) {
          if hasHold {
            Button(strings.returnToCommodoreAction) {
              pendingConfirmation = .returnHold(target: objective.targetKey, stepKey: stepKey, holdTarget: "review")
            }
            .buttonStyle(ObjectiveSecondaryActionButtonStyle())
            .disabled(actionsLocked)
          }

          Spacer(minLength: 4)

          let buttonLabel = chosenSelections.isEmpty
            ? strings.completeAction
            : strings.triageCompleteWithFollowupsAction(chosenSelections.count)
          Button(buttonLabel) {
            pendingConfirmation = .complete(
              target: objective.targetKey,
              stepKey: stepKey,
              followups: chosenSelections
            )
          }
          .buttonStyle(ObjectiveNeutralProminentButtonStyle())
          .disabled(actionsLocked || completeBlocked)
          .accessibilityIdentifier("objectivePacketCompleteButton")
        }
      }
    }
  }

  private func followupAdoptionActionBlock(
    objective: ObjectiveItem,
    stepKey: String,
    canAct: Bool,
    hasHold: Bool
  ) -> some View {
    let openCandidates = objective.followups.filter { $0.state == "open" }
    let chosenSelections = selectedFollowups(for: objective, candidates: openCandidates)

    return VStack(alignment: .leading, spacing: 10) {
      followupSelectableRows(
        objective: objective,
        candidates: openCandidates,
        stepKey: stepKey,
        canAct: canAct,
        allowDiscard: true
      )

      if canAct {
        HStack(spacing: 8) {
          if hasHold {
            Button(strings.returnToCommodoreAction) {
              pendingConfirmation = .returnHold(target: objective.targetKey, stepKey: stepKey, holdTarget: "followup")
            }
            .buttonStyle(ObjectiveSecondaryActionButtonStyle())
            .disabled(actionsLocked)
          }

          Spacer(minLength: 4)

          Button(strings.triageAdoptSelectedAction) {
            let selectionKey = adoptKey(for: objective.targetKey, selections: chosenSelections)
            let batchId = adoptBatchKeys[selectionKey] ?? UUID().uuidString
            adoptBatchKeys[selectionKey] = batchId
            runPacketMutation(stepKey: stepKey) {
              do {
                try await store.adoptFollowups(
                  target: objective.targetKey,
                  batchId: batchId,
                  followups: chosenSelections
                )
                adoptBatchKeys.removeValue(forKey: selectionKey)
                selectedFollowupsByTarget.removeValue(forKey: objective.targetKey)
              } catch let error as ObjectiveActionError {
                if case .serverCode("followup_changed") = error {
                  adoptBatchKeys.removeValue(forKey: selectionKey)
                }
                throw error
              }
            }
          }
          .buttonStyle(ObjectiveNeutralProminentButtonStyle())
          .disabled(actionsLocked || chosenSelections.isEmpty)
          .accessibilityIdentifier("objectivePacketAdoptFollowupsButton")
        }
      }
    }
  }

  private func followupSelectableRows(
    objective: ObjectiveItem,
    candidates: [ObjectiveFollowupSummary],
    stepKey: String,
    canAct: Bool,
    allowDiscard: Bool
  ) -> some View {
    let picks = selectedFollowupsByTarget[objective.targetKey] ?? [:]
    let expandedId = expandedFollowupByTarget[objective.targetKey]
    return VStack(alignment: .leading, spacing: 8) {
      ForEach(Array(candidates.enumerated()), id: \.offset) { index, candidate in
        let title = (candidate.title?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
          ?? (strings.isKorean ? "후속 후보 \(index + 1)" : "Follow-up \(index + 1)")
        let candidateId = candidate.id
        let rev = candidate.rev
        let isChecked = candidateId.flatMap { cid in rev.map { picks[cid] == $0 } } ?? false
        let expandKey = candidateId ?? "idx-\(index)"

        ObjectiveFollowupCandidateRow(
          candidate: candidate,
          fallbackIndex: index,
          selectable: canAct && candidateId != nil && rev != nil,
          isSelected: isChecked,
          isExpanded: expandedId == expandKey,
          allowDiscard: canAct && allowDiscard && candidateId != nil,
          isBusy: actionsLocked,
          pairedConsoleOrigin: store.detailSession?.consoleOrigin,
          strings: strings,
          onToggleSelect: {
            guard let candidateId, let rev else { return }
            toggleFollowupPick(target: objective.targetKey, candidateId: candidateId, rev: rev)
          },
          onToggleExpand: {
            if expandedId == expandKey {
              expandedFollowupByTarget.removeValue(forKey: objective.targetKey)
            } else {
              expandedFollowupByTarget[objective.targetKey] = expandKey
            }
          },
          onDiscard: candidateId.map { cid in
            {
              pendingConfirmation = .discardFollowup(
                target: objective.targetKey,
                stepKey: stepKey,
                candidateId: cid,
                title: title
              )
            }
          }
        )
      }
    }
  }

  // MARK: - All Done State

  private var allDoneView: some View {
    VStack(spacing: 0) {
      FleetEmptyNote(
        title: strings.triageAllDoneTitle,
        detail: packetState.resolvedCount > 0 ? strings.triageResolvedCountLabel(packetState.resolvedCount) : strings.triageAllDoneDescription,
        actionTitle: strings.triageBackToBoard,
        action: onBackToBoard
      )
    }
    .accessibilityIdentifier("objectivePacketAllDone")
  }

  // MARK: - Confirmations & Mutations

  private func confirmationAlert(for confirmation: PacketConfirmation) -> Alert {
    switch confirmation {
    case .approveProposal(let target, let stepKey, let proposalId):
      return Alert(
        title: Text(strings.approveProposalConfirmTitle),
        message: Text(strings.approveProposalConfirmMessage),
        primaryButton: .default(Text(strings.approveProposal)) {
          runPacketMutation(stepKey: stepKey) {
            try await store.approveCriterionProposal(target: target, proposalId: proposalId)
          }
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
      )
    case .approveAllProposals(let target, let stepKey, let count):
      return Alert(
        title: Text(strings.approveAllProposalsConfirmTitle),
        message: Text(strings.approveAllProposalsConfirmMessage(count)),
        primaryButton: .default(Text(strings.approveAllProposals)) {
          runPacketMutation(stepKey: stepKey) {
            try await store.approveAllCriterionProposals(target: target)
          }
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
      )
    case .complete(let target, let stepKey, let followups):
      let message = followups.isEmpty
        ? strings.completeConfirmMessage
        : strings.triageCompleteWithFollowupsMessage(followups.count)
      return Alert(
        title: Text(strings.completeConfirmTitle),
        message: Text(message),
        primaryButton: .default(Text(strings.completeAction)) {
          let selectionKey = adoptKey(for: target, selections: followups)
          let batchId: String?
          if followups.isEmpty {
            batchId = nil
          } else {
            let existing = adoptBatchKeys[selectionKey] ?? UUID().uuidString
            adoptBatchKeys[selectionKey] = existing
            batchId = existing
          }
          runPacketMutation(stepKey: stepKey) {
            do {
              try await store.completeObjective(
                target: target,
                batchId: batchId,
                followups: followups.isEmpty ? nil : followups
              )
              if !followups.isEmpty {
                adoptBatchKeys.removeValue(forKey: selectionKey)
              }
              selectedFollowupsByTarget.removeValue(forKey: target)
            } catch let error as ObjectiveActionError {
              if case .serverCode("followup_changed") = error, !followups.isEmpty {
                adoptBatchKeys.removeValue(forKey: selectionKey)
              }
              throw error
            }
          }
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
      )
    case .discardFollowup(let target, let stepKey, let candidateId, let title):
      return Alert(
        title: Text(strings.discardFollowupConfirmTitle),
        message: Text("\(title)\n\(strings.discardFollowupConfirmMessage)"),
        primaryButton: .destructive(Text(strings.triageDiscardFollowupAction)) {
          runPacketMutation(stepKey: stepKey) {
            try await store.discardFollowup(target: target, candidateId: candidateId)
            selectedFollowupsByTarget[target]?.removeValue(forKey: candidateId)
          }
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
      )
    case .returnHold(let target, let stepKey, let holdTarget):
      return Alert(
        title: Text(strings.returnHoldConfirmTitle),
        message: Text(strings.returnHoldConfirmMessage),
        primaryButton: .default(Text(strings.returnToCommodoreAction)) {
          runPacketMutation(stepKey: stepKey) {
            try await store.returnPersonHold(target: target, holdTarget: holdTarget)
          }
        },
        secondaryButton: .cancel(Text(strings.cancelButton))
      )
    }
  }

  private func saveProposalAnnotation(
    target: ObjectiveTargetKey,
    stepKey: String,
    proposalId: String,
    draftKey: String,
    annotation: String
  ) {
    guard !actionsLocked else { return }
    annotationErrorByProposal.removeValue(forKey: draftKey)
    packetState.isSubmitting = true
    Task {
      do {
        try await store.annotateCriterionProposal(
          target: target,
          proposalId: proposalId,
          annotation: annotation
        )
        await MainActor.run {
          packetState.isSubmitting = false
          let trimmed = annotation.trimmingCharacters(in: .whitespacesAndNewlines)
          if trimmed.isEmpty {
            annotationDraftsByProposal.removeValue(forKey: draftKey)
          } else {
            annotationDraftsByProposal[draftKey] = String(trimmed.prefix(ObjectiveCriterionAnnotateRequest.maxAnnotationLength))
          }
          openAnnotationProposals.remove(draftKey)
        }
      } catch let actionError as ObjectiveActionError {
        await MainActor.run {
          packetState.isSubmitting = false
          if ObjectiveTriageQueue.isAlreadyResolvedError(actionError) {
            annotationErrorByProposal.removeValue(forKey: draftKey)
            store.refresh(reason: .manual)
            packetState.skipStaleStep(in: snapshot.steps, filterSignature: filterSignature)
          } else {
            // Preserve the user's annotation draft on failure.
            annotationErrorByProposal[draftKey] = strings.describeActionError(actionError)
          }
        }
      } catch is CancellationError {
        await MainActor.run { packetState.isSubmitting = false }
      } catch {
        await MainActor.run {
          packetState.isSubmitting = false
          annotationErrorByProposal[draftKey] = strings.describeTransientError(.client(.unreachable))
        }
      }
    }
  }

  private func runPacketMutation(stepKey: String, _ work: @escaping () async throws -> Void) {
    guard !actionsLocked else { return }
    actionErrorByStep.removeValue(forKey: stepKey)
    packetState.isSubmitting = true
    Task {
      do {
        try await work()
        await MainActor.run {
          packetState.isSubmitting = false
          packetState.sync(steps: snapshot.steps, filterSignature: filterSignature)
        }
      } catch let actionError as ObjectiveActionError {
        await MainActor.run {
          packetState.isSubmitting = false
          if ObjectiveTriageQueue.isAlreadyResolvedError(actionError) {
            actionErrorByStep.removeValue(forKey: stepKey)
            store.refresh(reason: .manual)
            packetState.skipStaleStep(in: snapshot.steps, filterSignature: filterSignature)
          } else {
            // Stay on the exact same step and preserve all selections/text on failure.
            actionErrorByStep[stepKey] = strings.describeActionError(actionError)
          }
        }
      } catch is CancellationError {
        await MainActor.run {
          packetState.isSubmitting = false
        }
      } catch {
        await MainActor.run {
          packetState.isSubmitting = false
          actionErrorByStep[stepKey] = strings.describeTransientError(.client(.unreachable))
        }
      }
    }
  }

  // MARK: - Helpers

  private func livePersonHoldEntries(for objective: ObjectiveItem) -> [ObjectivePersonHold] {
    let liveTargets = Set(objective.livePersonHoldTargets)
    var seen = Set<String>()
    return objective.personHolds.filter { hold in
      hold.isUnsettled && liveTargets.contains(hold.target) && seen.insert(hold.target).inserted
    }
  }

  private func toggleFollowupPick(target: ObjectiveTargetKey, candidateId: String, rev: Int) {
    var picks = selectedFollowupsByTarget[target] ?? [:]
    if picks[candidateId] == rev {
      picks.removeValue(forKey: candidateId)
    } else {
      picks[candidateId] = rev
    }
    selectedFollowupsByTarget[target] = picks
  }

  private func selectedFollowups(
    for objective: ObjectiveItem,
    candidates: [ObjectiveFollowupSummary]
  ) -> [ObjectiveFollowupSelection] {
    let picks = selectedFollowupsByTarget[objective.targetKey] ?? [:]
    return candidates.compactMap { candidate in
      guard let cid = candidate.id, let rev = candidate.rev, picks[cid] == rev else { return nil }
      return ObjectiveFollowupSelection(id: cid, rev: rev)
    }
  }

  private func adoptKey(for target: ObjectiveTargetKey, selections: [ObjectiveFollowupSelection]) -> String {
    let joined = selections.map { "\($0.id):\($0.rev)" }.sorted().joined(separator: ",")
    return "\(target.id)|\(joined)"
  }

  private func canOpenCommodore(_ commodoreId: String) -> Bool {
    onOpenCommodoreChat != nil || (ownerPort?.canOpen(commodoreId) ?? false)
  }

  private func openCommodore(commodoreId: String, askId: String?) {
    if let onOpenCommodoreChat {
      onOpenCommodoreChat(commodoreId, askId)
    } else {
      ownerPort?.open(commodoreId)
    }
  }
}
