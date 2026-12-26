import SwiftUI

/// This Commodore's questions, approvals and handed-over reviews, one line above the composer.
/// Order, transition guard and answer drafts are the attention list's `AttentionQueue`, limited to one owner.
/// The card opens only when asked for: by tapping the line, or by arriving from that question.
struct ConversationDecisionBar: View {
  let ownerId: String
  let projection: AttentionProjection
  let attentionStore: AttentionStore
  let objectiveStore: ObjectiveBrowserStore?
  let requestedAskId: String?
  let cardSpace: CGFloat
  let avatarBook: [String: MongleLook]
  let strings: ConversationStrings
  let onOpenObjective: ((String) -> Void)?

  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var queue: AttentionQueue?
  @State private var isOpen = false
  @State private var openedRequest: String?
  @State private var cardHeight: CGFloat = 0

  private var rows: [AttentionRow] { projection.rows(for: ownerId) }
  private var motion: Animation { AttentionMotion.standardAnimation(reducedMotion: reduceMotion) }

  var body: some View {
    // A stack, not a group: it must exist to notice the first decision while it is still empty.
    VStack(spacing: 0) {
      if let queue, let index = rows.firstIndex(where: { $0.id == queue.row.id }) {
        line(queue, index: index)
          .overlay(alignment: .top) {
            // The guide belongs to a view that stays: a conditional one would drop it.
            VStack(spacing: 0) {
              if isOpen { card(queue).transition(.opacity) }
            }
            .alignmentGuide(.top) { $0[.bottom] + 6 }
          }
          .padding(.horizontal, 16)
          .padding(.top, 6)
          .padding(.bottom, 4)
      }
    }
    .onChange(of: ObjectIdentifier(projection), initial: true) { _, _ in sync() }
    .onChange(of: requestedAskId) { _, _ in sync() }
    .task(id: scenePhase == .active ? queue?.guardToken : nil) {
      guard scenePhase == .active, let token = queue?.guardToken else { return }
      do { try await Task.sleep(for: AttentionQueue.guardDuration) } catch { return }
      queue?.unlock(token)
    }
  }

  // MARK: Queue

  private func sync(result: AttentionSubmitResult? = nil) {
    if var current = queue {
      let update = current.reconcile(projection, result: result)
      withAnimation(motion) {
        queue = update == .finish ? nil : current
        // The next decision may take this place, but only the person opens it.
        if update != .stay { isOpen = false }
      }
    }
    if queue == nil, let first = rows.first {
      queue = AttentionQueue(row: first, projection: projection, ownerId: ownerId)
      isOpen = false
    }
    if let requestedAskId, openedRequest != requestedAskId,
       let row = rows.first(where: { $0.destination == .question(ownerId: ownerId, askId: requestedAskId) }) {
      openedRequest = requestedAskId
      if queue?.row.id != row.id { queue = AttentionQueue(row: row, projection: projection, ownerId: ownerId) }
      isOpen = true
    }
  }

  private func move(from index: Int, by step: Int) {
    let next = rows[(index + step + rows.count) % rows.count]
    withAnimation(motion) { queue = AttentionQueue(row: next, projection: projection, ownerId: ownerId) }
  }

  private func decide(_ selection: AttentionSelection, _ decision: AttentionDecision) {
    guard scenePhase == .active, selection.scope == attentionStore.scope, attentionStore.access == .full,
          queue?.start(selection) == true, let visit = queue?.visit else { return }
    Task { @MainActor in
      let result = await attentionStore.submit(selection, decision: decision)
      guard queue?.visit == visit else { return }
      sync(result: result)
    }
  }

  private func cardState(_ selection: AttentionSelection, _ queue: AttentionQueue) -> AttentionCardState {
    var state = projection.cardState(selection)
    if queue.submitting { state.isSubmitting = true }
    if queue.guardToken != nil, selection.request.kind != .ask { state.isReadOnly = true }
    if queue.failed { state.errorMessage = AttentionStrings.current.submitFailure }
    return state
  }

  // MARK: Line

  private func summary(_ row: AttentionRow) -> String {
    if case .question = row.destination { return row.detail }
    return row.title + " · " + row.detail
  }

  private func line(_ queue: AttentionQueue, index: Int) -> some View {
    let row = queue.row
    return ConversationDecisionLine(
      kind: row.kind ?? strings.decisionKind, summary: summary(row), index: index, count: rows.count,
      isOpen: isOpen, stepDisabled: queue.submitting, strings: strings,
      objectiveMode: row.objectiveExecutionMode, objectiveReferenceId: row.objectiveId,
      onStep: { move(from: index, by: $0) }, onToggle: { withAnimation(motion) { isOpen.toggle() } }
    ) {
      if !isOpen, let target = objectiveTarget(row), let objectiveStore {
        ConversationObjectiveQuickAction(store: objectiveStore, target: target, guarded: queue.guardToken != nil)
      }
    }
  }

  private func objectiveTarget(_ row: AttentionRow) -> ObjectiveTargetKey? {
    switch row.destination {
    case .information(let owner, let id), .commander(let owner, let id):
      return ObjectiveTargetKey(commodoreId: owner, objectiveId: id)
    case .question, .approvals, .entry: return nil
    }
  }

  // MARK: Card

  private func card(_ queue: AttentionQueue) -> some View {
    let space = max(160, cardSpace - 6)
    return Group {
      if queue.selection?.request.kind == .ask {
        // It scrolls its own questions, so the field being typed in and the send button stay above the keyboard.
        cardContent(queue).environment(\.questionCardSpace, space).fixedSize(horizontal: false, vertical: true)
      } else {
        // An overlay is offered only the line's own height, so the card brings its measured one.
        ScrollView {
          cardContent(queue).onGeometryChange(for: CGFloat.self) { $0.size.height } action: { cardHeight = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .scrollDismissesKeyboard(.interactively)
        .frame(height: min(max(cardHeight, 1), space))
      }
    }
    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
    .shadow(color: .black.opacity(0.12), radius: 10, y: 2)
    .id(queue.visit)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("conversationDecisionCard")
  }

  @ViewBuilder
  private func cardContent(_ queue: AttentionQueue) -> some View {
    if let selection = queue.selection {
      switch selection.request.kind {
      case .ask:
        AttentionQuestionCardView(
          selection: selection, cardState: cardState(selection, queue), onDecision: decide,
          onOpenObjective: selection.request.questionObjectiveId.flatMap { id in onOpenObjective.map { open in { open(id) } } }
        )
        .environment(\.queuedQuestionDraft, queue.draft)
        .disabled(queue.guardToken != nil)
      case .computer:
        AttentionClockScope(active: true, overrideNowMs: nil) { now in
          AttentionComputerCardView(selection: selection, cardState: cardState(selection, queue), nowMs: now, onDecision: decide)
        }
      case .description:
        AttentionClockScope(active: false, overrideNowMs: nil) { now in
          AttentionDescriptionCardView(selection: selection, cardState: cardState(selection, queue), nowMs: now, onDecision: decide)
        }
      }
    } else if let handoff = projection.handoff(for: queue.row) {
      AttentionClockScope(active: true, overrideNowMs: nil) { now in
        LiveBrowserHandoffCard(handoff: handoff, source: projection.remoteNames.source(of: handoff), nowMs: now)
      }
    } else if let target = objectiveTarget(queue.row), let objectiveStore {
      ConversationObjectiveDecisionCard(
        store: objectiveStore, target: target, row: queue.row, guarded: queue.guardToken != nil,
        avatarBook: avatarBook, strings: strings, onOpen: onOpenObjective.map { open in { open(target.objectiveId) } }
      )
    }
  }
}

/// The one line above a composer for something that waits on the person. It never opens by itself.
struct ConversationDecisionLine<Trailing: View>: View {
  let kind: String
  let summary: String
  let index: Int
  let count: Int
  let isOpen: Bool
  let stepDisabled: Bool
  let strings: ConversationStrings
  var objectiveMode: String? = nil
  var objectiveReferenceId: String? = nil
  let onStep: (Int) -> Void
  let onToggle: () -> Void
  @ViewBuilder let trailing: () -> Trailing

  var body: some View {
    HStack(spacing: 2) {
      if count > 1 {
        step("chevron.left", label: strings.previousDecision, id: "conversationDecisionPrevious") { onStep(-1) }
        Text("\(index + 1)/\(count)").monospacedDigit().foregroundStyle(FleetPalette.secondary).fixedSize()
        step("chevron.right", label: strings.nextDecision, id: "conversationDecisionNext") { onStep(1) }
      }
      Button(action: onToggle) {
        HStack(spacing: 6) {
          Text(kind).foregroundStyle(FleetPalette.warn).fixedSize()
          if isOpen {
            Text(strings.collapseDecision).foregroundStyle(FleetPalette.text).lineLimit(1)
          } else {
            ObjectiveTitleView(
              summary,
              mode: objectiveMode,
              referenceId: objectiveReferenceId,
              textStyle: .subheadline
            )
              .foregroundStyle(FleetPalette.text).lineLimit(1)
          }
          Spacer(minLength: 0)
          Image(systemName: isOpen ? "chevron.down" : "chevron.up")
            .font(.caption2.weight(.semibold)).foregroundStyle(FleetPalette.tertiary)
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .padding(.leading, count > 1 ? 2 : 12)
      .accessibilityLabel("\(kind), \(summary)")
      .accessibilityValue(isOpen ? strings.decisionExpanded : strings.decisionCollapsed)
      .accessibilityIdentifier("conversationDecisionToggle")
      trailing()
    }
    .fleetText(.aux, weight: .medium)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("conversationDecisionBar")
  }

  private func step(_ symbol: String, label: String, id: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Image(systemName: symbol).font(.caption.weight(.semibold)).foregroundStyle(FleetPalette.secondary)
        .frame(width: 32, height: 44).contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(stepDisabled)
    .accessibilityLabel(label)
    .accessibilityIdentifier(id)
  }
}

/// What the board lets the person settle in one step (web `HandedInboxQuick`).
private enum ConversationObjectiveAction {
  case approve(ObjectiveCriterionProposal), approveAll, complete

  init?(_ objective: ObjectiveItem) {
    guard !objective.isDone else { return nil }
    if objective.livePersonHoldTargets.contains("criteria") {
      self = objective.criteriaProposals.count == 1 ? .approve(objective.criteriaProposals[0]) : .approveAll
    } else if objective.awaitingReview, objective.criteriaProposals.isEmpty, !objective.hasPendingEdits,
              !objective.followups.contains(where: { $0.state == "open" }) {
      self = .complete
    } else { return nil }
  }

  func label(_ strings: ObjectiveStrings) -> String {
    switch self {
    case .approve: return strings.approveProposal
    case .approveAll: return strings.approveAllProposals
    case .complete: return strings.completeAction
    }
  }

  @MainActor
  func run(_ store: ObjectiveBrowserStore, _ target: ObjectiveTargetKey) async throws {
    switch self {
    case .approve(let proposal): try await store.approveCriterionProposal(target: target, proposalId: proposal.id)
    case .approveAll: try await store.approveAllCriterionProposals(target: target)
    case .complete: try await store.completeObjective(target: target)
    }
  }
}

/// Completing an objective cannot be taken back by the same tap, so it asks once.
private struct ConversationObjectiveActionButton: View {
  @ObservedObject var store: ObjectiveBrowserStore
  let target: ObjectiveTargetKey
  let action: ConversationObjectiveAction
  let guarded: Bool
  let onError: (String) -> Void
  @State private var confirming = false

  private func run() {
    Task {
      do { try await action.run(store, target) }
      catch let error as ObjectiveActionError { onError(store.strings.describeActionError(error)) }
      catch is CancellationError {}
      catch { onError(store.strings.describeServerErrorCode("request_failed")) }
    }
  }

  var body: some View {
    Button(action.label(store.strings)) {
      if case .complete = action { confirming = true } else { run() }
    }
    .disabled(guarded || store.isMutating || !store.canWriteToSession)
    .accessibilityIdentifier("conversationDecisionApprove")
    .alert(store.strings.completeConfirmTitle, isPresented: $confirming) {
      Button(ConversationStrings().cancel, role: .cancel) {}
      Button(store.strings.completeAction, action: run)
    } message: { Text(store.strings.completeConfirmMessage) }
  }
}

private struct ConversationObjectiveQuickAction: View {
  @ObservedObject var store: ObjectiveBrowserStore
  let target: ObjectiveTargetKey
  let guarded: Bool
  @State private var error: String?

  var body: some View {
    if let action = store.objective(for: target).flatMap(ConversationObjectiveAction.init) {
      ConversationObjectiveActionButton(store: store, target: target, action: action, guarded: guarded) { error = $0 }
        .buttonStyle(.borderedProminent)
        .tint(FleetPalette.text)
        .foregroundStyle(FleetPalette.inverse)
        .controlSize(.small)
        .padding(.trailing, 6)
        .alert(error ?? "", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {}
    }
  }
}

private struct ConversationObjectiveDecisionCard: View {
  @ObservedObject var store: ObjectiveBrowserStore
  let target: ObjectiveTargetKey
  let row: AttentionRow
  let guarded: Bool
  let avatarBook: [String: MongleLook]
  let strings: ConversationStrings
  let onOpen: (() -> Void)?
  @State private var error: String?

  var body: some View {
    let objective = store.objective(for: target)
    let action = objective.flatMap(ConversationObjectiveAction.init)
    VStack(alignment: .leading, spacing: 12) {
      HStack(spacing: 10) {
        ConversationReferenceMark(reference: .objective(target.objectiveId), avatarBook: avatarBook, size: 28)
          .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 2) {
          ObjectiveTitleView(
            row.title,
            mode: objective?.executionMode ?? row.objectiveExecutionMode,
            referenceId: target.objectiveId,
            textStyle: .subheadline
          )
            .fleetText(.body, weight: .medium).foregroundStyle(FleetPalette.text)
          Text(row.detail).fleetText(.aux).foregroundStyle(FleetPalette.secondary)
        }
        Spacer(minLength: 0)
      }
      if let objective, case .some = action, !objective.criteriaProposals.isEmpty {
        ForEach(objective.criteriaProposals) { proposal(for: $0, in: objective) }
      }
      if let error {
        Text(error).fleetText(.aux).foregroundStyle(FleetPalette.coral)
      }
      HStack(spacing: 8) {
        if let onOpen {
          Button(strings.openObjective, action: onOpen)
            .buttonStyle(.bordered).tint(.primary).controlSize(.small)
            .accessibilityIdentifier("conversationDecisionOpenObjective")
        }
        Spacer(minLength: 0)
        if let action {
          ConversationObjectiveActionButton(store: store, target: target, action: action, guarded: guarded) { error = $0 }
            .buttonStyle(ObjectiveNeutralProminentButtonStyle())
        }
      }
    }
    .fixedSize(horizontal: false, vertical: true)
    .padding(14)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  @ViewBuilder
  private func proposal(for item: ObjectiveCriterionProposal, in objective: ObjectiveItem) -> some View {
    let existing = objective.criteria.first { $0.id == item.target }?.text
    VStack(alignment: .leading, spacing: 6) {
      Text(item.text ?? existing ?? "")
        .strikethrough(item.kind == "retire")
        .fleetText(.body).foregroundStyle(FleetPalette.text)
      if let reason = item.reason, !reason.isEmpty {
        Text(reason).fleetText(.aux).foregroundStyle(FleetPalette.secondary)
      }
      HStack(spacing: 8) {
        Button(store.strings.rejectProposal) {
          Task {
            do { try await store.rejectCriterionProposal(target: target, proposalId: item.id) }
            catch let failure as ObjectiveActionError { error = store.strings.describeActionError(failure) }
            catch {}
          }
        }
        .buttonStyle(.bordered).tint(.primary)
        .disabled(guarded || store.isMutating || !store.canWriteToSession)
        // With one proposal the card's own button approves it.
        if objective.criteriaProposals.count > 1 {
          ConversationObjectiveActionButton(store: store, target: target, action: .approve(item), guarded: guarded) { error = $0 }
            .buttonStyle(.bordered).tint(.primary)
        }
      }
      .controlSize(.small)
    }
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(FleetPalette.raised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
  }
}

extension EnvironmentValues {
  /// Height a question card may take above the composer. Nil where the screen itself scrolls the card.
  @Entry var questionCardSpace: CGFloat? = nil
}
