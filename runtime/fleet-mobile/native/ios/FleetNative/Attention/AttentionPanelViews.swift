import SwiftUI

// MARK: - Approval Panel Overlay (Preserves Underlying Screen)

/// Displays pending computer-use and commodore description approvals over the underlying screen.
/// Completed items drop out while remaining items or the empty state stay visible until closed.
/// Every action submits the exact rendered `AttentionSelection` without re-binding by ID.
struct AttentionApprovalPanelView: View {
  let selections: [AttentionSelection]
  var handoffs: [BrowserHandoff] = []
  var handoffSource: (BrowserHandoff) -> String? = { _ in nil }
  var stateForSelection: (AttentionSelection) -> AttentionCardState = { _ in AttentionCardState() }
  var isReadOnly: Bool = false
  var toasts: [AttentionToastMessage] = []
  var strings: AttentionStrings = .current
  var nowMs: Int64? = nil
  let onDecision: (AttentionSelection, AttentionDecision) -> Void
  let onClose: () -> Void
  var returnsToList = false
  @State private var unlocked: [AttentionSelection]?

  enum Dismissal { case outsideTap, closeButton, escape }

  func dismiss(_ source: Dismissal) {
    guard source != .outsideTap else { return }
    onClose()
  }

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  private var computerSelections: [AttentionSelection] {
    selections.filter { $0.request.kind == .computer }.sorted { ($0.deadline ?? .max) < ($1.deadline ?? .max) }
  }

  private var descriptionSelections: [AttentionSelection] {
    selections.filter { $0.request.kind == .description }
  }

  private var totalApprovalCount: Int {
    computerSelections.count + descriptionSelections.count + handoffs.count
  }

  var body: some View {
    ZStack {
      AttentionPalette.scrim
        .ignoresSafeArea()
        .contentShape(Rectangle())
        // Consume the tap above the underlying list without dismissing the panel.
        .onTapGesture { dismiss(.outsideTap) }
        .accessibilityHidden(true)

      VStack(spacing: 0) {
        panelHeader

        if isReadOnly {
          readOnlyBanner
        }

        if !toasts.isEmpty {
          toastStrip
        }

        ScrollView {
          if totalApprovalCount == 0 {
            emptyState
          } else {
            VStack(alignment: .leading, spacing: 18) {
              if !handoffs.isEmpty {
                AttentionClockScope(active: nowMs == nil, overrideNowMs: nowMs) { currentNowMs in
                  ForEach(handoffs) { handoff in
                    LiveBrowserHandoffCard(
                      handoff: handoff, source: handoffSource(handoff), nowMs: currentNowMs, isReadOnly: isReadOnly
                    )
                  }
                }
              }

              if !computerSelections.isEmpty {
                sectionHeader(
                  title: strings.approvalNowSection,
                  note: strings.approvalNowNote
                )

                AttentionClockScope(active: nowMs == nil, overrideNowMs: nowMs) { currentNowMs in
                  ForEach(computerSelections, id: \.self) { selection in
                    AttentionComputerCardView(
                      selection: selection,
                      cardState: effectiveState(for: selection),
                      nowMs: currentNowMs,
                      strings: strings,
                      onDecision: onDecision
                    )
                  }
                }
              }

              if !descriptionSelections.isEmpty {
                sectionHeader(
                  title: strings.approvalWaitingSection,
                  note: strings.approvalWaitingNote
                )

                ForEach(descriptionSelections, id: \.self) { selection in
                  AttentionDescriptionCardView(
                    selection: selection,
                    cardState: effectiveState(for: selection),
                    nowMs: nowMs ?? Int64(Date().timeIntervalSince1970 * 1000),
                    strings: strings,
                    onDecision: onDecision
                  )
                }
              }
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 24)
          }
        }
      }
      .frame(maxWidth: 560, maxHeight: 680)
      .background(
        AttentionPalette.canvas,
        in: RoundedRectangle(cornerRadius: FleetRadius.large, style: .continuous)
      )
      .padding(.horizontal, 14)
      .padding(.vertical, 24)
      .transition(
        reduceMotion
          ? .opacity
          : .scale(scale: 0.96).combined(with: .opacity)
      )
    }
    .task(id: selections) {
      if unlocked != nil {
        do { try await Task.sleep(for: AttentionQueue.guardDuration) } catch { return }
      }
      unlocked = selections
    }
    .accessibilityAction(.escape) { dismiss(.escape) }
    .accessibilityIdentifier("attentionApprovalPanel")
  }

  private func effectiveState(for selection: AttentionSelection) -> AttentionCardState {
    var state = stateForSelection(selection)
    if isReadOnly || (unlocked != nil && unlocked != selections) {
      state.isReadOnly = true
    }
    return state
  }

  /// Title in the middle like other sheets. Where both sides leave it no room, it moves below them.
  private var panelHeader: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: FleetSpace.s) {
        returnButton.frame(maxWidth: .infinity, alignment: .leading)
        panelTitle.fixedSize()
        closeButton.frame(maxWidth: .infinity, alignment: .trailing)
      }
      VStack(spacing: 0) {
        HStack(spacing: 0) {
          returnButton
          Spacer(minLength: FleetSpace.s)
          closeButton
        }
        panelTitle
      }
    }
    .padding(.horizontal, FleetSpace.s)
    .padding(.top, FleetSpace.s)
  }

  private var panelTitle: some View {
    Text(strings.approvalTitle)
      .fleetText(.title, weight: .medium)
      .foregroundStyle(FleetPalette.text)
      .accessibilityAddTraits(.isHeader)
      .accessibilityValue(totalApprovalCount > 0 ? strings.approvalHeadCount(totalApprovalCount) : "")
  }

  @ViewBuilder
  private var returnButton: some View {
    if returnsToList {
      Button(action: { dismiss(.closeButton) }) {
        Text(strings.returnToList)
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.text)
          .fixedSize()
          .padding(.horizontal, FleetSpace.m)
          .frame(minHeight: FleetSpace.touch)
          .contentShape(Rectangle())
      }
      .buttonStyle(AttentionPressScaleStyle())
      .accessibilityIdentifier("attentionApprovalPanelReturnButton")
    } else {
      Color.clear.frame(width: FleetSpace.touch, height: FleetSpace.touch).accessibilityHidden(true)
    }
  }

  private var closeButton: some View {
    Button(action: { dismiss(.closeButton) }) { FleetBarIcon(symbol: "xmark") }
      .buttonStyle(AttentionPressScaleStyle())
      .accessibilityLabel(strings.approvalClose)
      .accessibilityIdentifier("attentionApprovalPanelCloseButton")
  }

  private var readOnlyBanner: some View {
    Text(strings.readOnlyNotice)
      .fleetText(.aux)
      .foregroundStyle(FleetPalette.secondary)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, FleetSpace.screen)
      .padding(.vertical, FleetSpace.s)
      .accessibilityIdentifier("attentionApprovalReadOnlyNotice")
  }

  private var toastStrip: some View {
    VStack(spacing: FleetSpace.xs) {
      ForEach(toasts) { toast in
        Text(toast.text)
          .fleetText(.aux)
          .foregroundStyle(toast.isWarning ? FleetPalette.coral : FleetPalette.text)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
    }
    .padding(.horizontal, FleetSpace.screen)
    .padding(.top, FleetSpace.xs)
  }

  private var emptyState: some View {
    VStack(spacing: FleetSpace.s) {
      Text(strings.approvalEmpty)
        .fleetText(.body)
        .foregroundStyle(FleetPalette.text)

      Text(strings.approvalEmptyMore)
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.secondary)
        .frame(maxWidth: 300)
    }
    .multilineTextAlignment(.center)
    .frame(maxWidth: .infinity)
    .padding(.horizontal, FleetSpace.xl)
    .padding(.vertical, 52)
    .accessibilityIdentifier("attentionApprovalPanelEmpty")
  }

  private func sectionHeader(title: String, note: String) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(title)
        .fleetText(.body, weight: .medium)
        .foregroundStyle(FleetPalette.text)
        .accessibilityAddTraits(.isHeader)

      Text(note)
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.secondary)
    }
    .padding(.horizontal, FleetSpace.xs)
  }
}

// MARK: - Computer Use Approval Card

struct AttentionComputerCardView: View {
  let selection: AttentionSelection
  let cardState: AttentionCardState
  let nowMs: Int64
  var strings: AttentionStrings = .current
  let onDecision: (AttentionSelection, AttentionDecision) -> Void

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  static let holdSeconds = 240.0
  static let lowThresholdSeconds = 30

  var body: some View {
    if case let .computer(_, tools, requestedBy, expiresAt) = selection.request.payload {
      let secondsLeft = AttentionStrings.secondsLeft(expiresAt: expiresAt, nowMs: nowMs)
      let isExpired = expiresAt <= nowMs
      let isLow = !isExpired && secondsLeft <= Self.lowThresholdSeconds
      let verifiedObjective = trimmedNonEmpty(cardState.objectiveTitle)
      let verifiedRequesters = resolveVerifiedNames(for: requestedBy, map: cardState.requesterNames)
      let isTargetVerified = verifiedObjective != nil && verifiedRequesters != nil
      let canAlways = isTargetVerified && !cardState.isSubmitting && !cardState.isReadOnly
        && selection.request.accepts(.always, now: nowMs)
      let canDecline = isTargetVerified && !cardState.isSubmitting && !cardState.isReadOnly
        && selection.request.accepts(.declined, now: nowMs)

      VStack(alignment: .leading, spacing: FleetSpace.m) {
        AttentionCardHead(
          title: strings.computerTitle,
          detail: verifiedObjective.map(strings.computerFrom)
            ?? (cardState.isLoadingDisplay ? strings.targetLoadingLabel : strings.targetUnverifiedLabel),
          warns: verifiedObjective == nil
        ) {
          Text(isExpired ? strings.expiredLabel : strings.remainingCompact(secondsLeft))
            .fleetText(.aux, weight: .medium)
            .monospacedDigit()
            .foregroundStyle(isExpired || isLow ? FleetPalette.coral : FleetPalette.warn)
            .fixedSize()
        }

        Text(strings.computerLead)
          .fleetText(.body)
          .foregroundStyle(FleetPalette.text)
          .fixedSize(horizontal: false, vertical: true)

        metadataRow(label: strings.toolsLabel, values: tools)

        if let verifiedRequesters {
          metadataRow(label: strings.requestedByLabel, values: verifiedRequesters)
        } else {
          unverifiedTargetBanner(
            isLoading: cardState.isLoadingDisplay,
            strings: strings,
            identifier: "attentionComputerUnverified_\(selection.request.id)"
          )
        }

        if verifiedRequesters != nil && verifiedObjective == nil {
          unverifiedTargetBanner(
            isLoading: cardState.isLoadingDisplay,
            strings: strings,
            identifier: "attentionComputerUnverified_\(selection.request.id)"
          )
        }

        if let status = cardState.statusMessage, !status.isEmpty {
          Text(status)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
        }

        if let error = cardState.errorMessage, !error.isEmpty {
          Text(error)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.coral)
        }

        Text(strings.computerEffect)
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.secondary)

        actionButtons(
          secondaryTitle: strings.deny,
          primaryTitle: cardState.isSubmitting ? strings.submittingLabel : strings.alwaysAllow,
          secondaryEnabled: canDecline,
          primaryEnabled: canAlways,
          onSecondary: { onDecision(selection, .declined) },
          onPrimary: { onDecision(selection, .always) },
          secondaryId: "attentionComputerDecline_\(selection.request.id)",
          primaryId: "attentionComputerAlways_\(selection.request.id)"
        )
      }
      .fleetCard()
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("attentionComputerCard_\(selection.request.id)")
      .id(selection)
    }
  }

  private func metadataRow(label: String, values: [String]) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(label)
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.secondary)

      Text(values.joined(separator: ", "))
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.text)
        .fixedSize(horizontal: false, vertical: true)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// What is asked and by whom. The time left keeps its own line at accessibility text sizes.
struct AttentionCardHead<Trailing: View>: View {
  let title: String
  let detail: String
  var warns = false
  @ViewBuilder let trailing: Trailing
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    let layout = dynamicTypeSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: FleetSpace.xs))
      : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: FleetSpace.m))
    layout {
      VStack(alignment: .leading, spacing: 2) {
        Text(title)
          .fleetText(.body, weight: .medium)
          .foregroundStyle(FleetPalette.text)
          .accessibilityAddTraits(.isHeader)
        if !detail.isEmpty {
          Text(detail)
            .fleetText(.aux)
            .foregroundStyle(warns ? FleetPalette.warn : FleetPalette.secondary)
        }
      }
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
      trailing
    }
  }
}

// MARK: - Description Proposal Approval Card

struct ApprovalDiff {
  struct Piece: Equatable {
    var text: String
    let changed: Bool
  }
  var before: [Piece] = []
  var after: [Piece] = []

  private static func tokens(_ text: String) -> [String] {
    var result = [""]
    var space = false
    for character in text {
      if character.isWhitespace != space {
        result.append("")
        space.toggle()
      }
      result[result.count - 1].append(character)
    }
    if space { result.append("") }
    return result
  }

  init(before: String, after: String) {
    let left = Self.tokens(before), right = Self.tokens(after)
    func append(_ text: String, changed: Bool, to pieces: inout [Piece]) {
      guard !text.isEmpty else { return }
      if pieces.last?.changed == changed { pieces[pieces.count - 1].text += text }
      else { pieces.append(Piece(text: text, changed: changed)) }
    }
    if left.count > 160_000 / right.count {
      // Bound memory for long descriptions by preserving the common prefix and suffix.
      let prefix = zip(left, right).prefix { $0 == $1 }.count
      let suffix = zip(left.dropFirst(prefix).reversed(), right.dropFirst(prefix).reversed()).prefix { $0 == $1 }.count
      for (index, token) in left.enumerated() {
        append(token, changed: index >= prefix && index < left.count - suffix, to: &self.before)
      }
      for (index, token) in right.enumerated() {
        append(token, changed: index >= prefix && index < right.count - suffix, to: &self.after)
      }
      return
    }
    let width = right.count + 1
    var scores = Array(repeating: 0, count: (left.count + 1) * width)
    for i in left.indices.reversed() {
      for j in right.indices.reversed() {
        let k = i * width + j
        scores[k] = left[i] == right[j] ? scores[k + width + 1] + 1 : max(scores[k + width], scores[k + 1])
      }
    }
    var i = 0, j = 0
    while i < left.count || j < right.count {
      let k = i * width + j
      if i < left.count, j < right.count, left[i] == right[j] {
        append(left[i], changed: false, to: &self.before)
        append(right[j], changed: false, to: &self.after)
        i += 1
        j += 1
      } else if j == right.count || (i < left.count && scores[k + width] >= scores[k + 1]) {
        append(left[i], changed: !left[i].allSatisfy(\.isWhitespace), to: &self.before)
        i += 1
      } else {
        append(right[j], changed: !right[j].allSatisfy(\.isWhitespace), to: &self.after)
        j += 1
      }
    }
  }
}

struct AttentionDescriptionCardView: View {
  let selection: AttentionSelection
  let cardState: AttentionCardState
  let nowMs: Int64
  var strings: AttentionStrings = .current
  let onDecision: (AttentionSelection, AttentionDecision) -> Void

  var body: some View {
    if case let .description(_, before, after, replaced) = selection.request.payload {
      let isLoadingBefore = before == nil
      let verifiedProposer = trimmedNonEmpty(cardState.proposerName)
      let verifiedTarget = trimmedNonEmpty(cardState.targetName)
      let isTargetVerified = verifiedProposer != nil && verifiedTarget != nil
      let canApprove = isTargetVerified && !cardState.isSubmitting && !cardState.isReadOnly
        && selection.request.accepts(.approve, now: nowMs)
      let canReject = isTargetVerified && !cardState.isSubmitting && !cardState.isReadOnly
        && selection.request.accepts(.reject, now: nowMs)

      VStack(alignment: .leading, spacing: FleetSpace.m) {
        AttentionCardHead(
          title: strings.descriptionTitle,
          detail: verifiedProposer.flatMap { from in verifiedTarget.map { strings.proposerTo(from: from, to: $0) } }
            ?? (cardState.isLoadingDisplay ? strings.targetLoadingLabel : strings.targetUnverifiedLabel),
          warns: !isTargetVerified
        ) { EmptyView() }

        if !isTargetVerified {
          unverifiedTargetBanner(
            isLoading: cardState.isLoadingDisplay,
            strings: strings,
            identifier: "attentionDescriptionUnverified_\(selection.request.id)"
          )
        }

        if replaced {
          Text(strings.descriptionReplaced)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.warn)
        }

        if isLoadingBefore {
          HStack(spacing: 8) {
            ProgressView()
              .controlSize(.small)
            Text(strings.descriptionLoading)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .accessibilityIdentifier("attentionDescriptionLoading_\(selection.request.id)")
        } else if let before {
          let diff = ApprovalDiff(before: before, after: after)
          VStack(alignment: .leading, spacing: FleetSpace.m) {
            descriptionBlock(
              label: strings.descriptionNowLabel,
              pieces: diff.before,
              isAfter: false
            )
            descriptionBlock(
              label: strings.descriptionAfterLabel,
              pieces: diff.after,
              isAfter: true
            )
          }
        }

        if let status = cardState.statusMessage, !status.isEmpty {
          Text(status)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
        }

        if let error = cardState.errorMessage, !error.isEmpty {
          Text(error)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.coral)
        }

        actionButtons(
          secondaryTitle: strings.reject,
          primaryTitle: cardState.isSubmitting ? strings.submittingLabel : strings.approve,
          secondaryEnabled: canReject,
          primaryEnabled: canApprove,
          onSecondary: { onDecision(selection, .reject) },
          onPrimary: { onDecision(selection, .approve) },
          secondaryId: "attentionDescriptionReject_\(selection.request.id)",
          primaryId: "attentionDescriptionApprove_\(selection.request.id)"
        )
      }
      .fleetCard()
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("attentionDescriptionCard_\(selection.request.id)")
      .id(selection)
    }
  }

  private func descriptionBlock(label: String, pieces: [ApprovalDiff.Piece], isAfter: Bool) -> some View {
    var text = AttributedString()
    for piece in pieces {
      var span = AttributedString(piece.text)
      if piece.changed {
        span.foregroundColor = isAfter ? AttentionPalette.positiveForeground : AttentionPalette.urgentForeground
        if isAfter { span.underlineStyle = .single } else { span.strikethroughStyle = .single }
      }
      text.append(span)
    }
    if text.characters.allSatisfy(\.isWhitespace) { text = AttributedString(strings.descriptionNone) }
    return VStack(alignment: .leading, spacing: 2) {
      Text(label)
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.secondary)

      Text(text)
        .fleetText(.body)
        .foregroundStyle(FleetPalette.text)
        .fixedSize(horizontal: false, vertical: true)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

extension EnvironmentValues {
  @Entry var queuedQuestionDraft: AttentionQuestionDraft?
}

struct AttentionQueuedQuestionView: View {
  let selection: AttentionSelection
  let cardState: AttentionCardState
  let guarded: Bool
  let onDecision: (AttentionSelection, AttentionDecision) -> Void
  let onBack: () -> Void
  let onOpenObjective: (() -> Void)?

  var body: some View {
    VStack(spacing: 0) {
      FleetTopBar {
        Button(action: onBack) { FleetBarIcon(symbol: "chevron.left") }
          .buttonStyle(.plain)
          .accessibilityLabel(AttentionStrings.current.returnToList)
          .accessibilityIdentifier("attentionQuestionBackButton")
      } center: {
        Text(cardState.targetName ?? "")
          .fleetText(.body, weight: .medium)
          .foregroundStyle(FleetPalette.text)
          .lineLimit(2)
          .multilineTextAlignment(.center)
          .accessibilityAddTraits(.isHeader)
      } trailing: {
        Color.clear.frame(width: FleetSpace.touch, height: FleetSpace.touch).accessibilityHidden(true)
      }

      ScrollView {
        AttentionQuestionCardView(selection: selection, cardState: cardState,
          onDecision: onDecision, onOpenObjective: onOpenObjective)
          .disabled(guarded)
          .frame(maxWidth: 680)
          .padding(.horizontal, FleetSpace.screen)
          .padding(.vertical, FleetSpace.s)
      }
      .scrollDismissesKeyboard(.interactively)
      .id(selection.request.id)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(AttentionPalette.canvas.ignoresSafeArea())
    .accessibilityAction(.escape, onBack)
  }
}

// MARK: - Commodore Question Card

/// Owner-scoped question card that collects answers for all questions (1...4) and submits them once
/// with the exact rendered selection. Keep drafts across retries of an unchanged request only.
struct AttentionQuestionCardView: View {
  let selection: AttentionSelection
  var cardState: AttentionCardState = AttentionCardState()
  var strings: AttentionStrings = .current
  var nowMs: Int64? = nil
  let onDecision: (AttentionSelection, AttentionDecision) -> Void
  var onOpenObjective: (() -> Void)? = nil

  var body: some View {
    AttentionQuestionCardBody(
      selection: selection,
      cardState: cardState,
      strings: strings,
      nowMs: nowMs,
      onDecision: onDecision,
      onOpenObjective: onOpenObjective
    )
    .id(selection.request)
    .id(selection.scope)
  }

  static func clampUTF16(_ value: String, limit: Int) -> String {
    guard value.utf16.count > limit else { return value }
    var result = ""
    var count = 0
    for character in value {
      let units = character.utf16.count
      if count + units > limit { break }
      result.append(character)
      count += units
    }
    return result
  }
}

private struct AttentionQuestionCardBody: View {
  let selection: AttentionSelection
  let cardState: AttentionCardState
  let strings: AttentionStrings
  let nowMs: Int64?
  let onDecision: (AttentionSelection, AttentionDecision) -> Void
  let onOpenObjective: (() -> Void)?

  @Environment(\.queuedQuestionDraft) private var queuedDraft
  @State private var localDraft = AttentionQuestionDraft()
  @FocusState private var editingQuestion: String?
  /// Set above a composer: the questions scroll in what the send button leaves of this height.
  @Environment(\.questionCardSpace) private var space
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @State private var questionsHeight: CGFloat = 0
  @State private var footerHeight: CGFloat = 0
  private var draft: AttentionQuestionDraft { queuedDraft ?? localDraft }

  private static let maxOptionsPerQuestion = 4
  private static let maxAnswerUTF16Length = 150

  var body: some View {
    if case let .ask(reason, questions) = selection.request.payload {
      let currentNowMs = nowMs ?? Int64(Date().timeIntervalSince1970 * 1000)
      let answers = buildAnswers(for: questions)
      let answeredCount = questions.indices.filter { index in
        let answer = answers[index]
        return !answer.selectedOptionIds.isEmpty
          || !answer.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      }.count
      let canSubmit = !cardState.isSubmitting
        && !cardState.isReadOnly
        && selection.request.accepts(.answers(answers), now: currentNowMs)

      let content = Group {
        AttentionCardHead(
          title: strings.questionCardTitle,
          detail: [cardState.objectiveTitle, reason.trimmingCharacters(in: .whitespacesAndNewlines)]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "\n")
        ) {
          if let onOpenObjective {
            Button(action: onOpenObjective) {
              Text(strings.questionOpenObjective)
                .fleetText(.aux, weight: .medium)
                .foregroundStyle(FleetPalette.text)
                .fixedSize()
                .frame(minHeight: FleetSpace.touch)
                .contentShape(Rectangle())
            }
            .buttonStyle(AttentionPressScaleStyle())
            .accessibilityIdentifier("attentionQuestionOpenObjectiveButton")
          }
        }

        if cardState.isReadOnly {
          Text(strings.readOnlyNotice)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.warn)
            .frame(maxWidth: .infinity, alignment: .leading)
        }

        if questions.contains(where: draft.canFill) {
          Button(strings.fillPrevious) { draft.fill(questions) }
            .fleetText(.aux, weight: .medium)
            .tint(FleetPalette.text)
            .frame(minHeight: FleetSpace.touch)
            .disabled(cardState.isSubmitting || cardState.isReadOnly)
            .accessibilityIdentifier("attentionFillPrevious")
        }

        ForEach(Array(questions.enumerated()), id: \.element.id) { index, question in
          questionBlock(question: question, index: index, total: questions.count)
        }
      }
      let footer = Group {
        if let status = cardState.statusMessage, !status.isEmpty {
          Text(status)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
        }

        if let error = cardState.errorMessage, !error.isEmpty {
          Text(error)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.coral)
        }

        VStack(alignment: .leading, spacing: FleetSpace.s) {
          if !canSubmit && !cardState.isSubmitting && !cardState.isReadOnly && !(space != nil && editingQuestion != nil) {
            Text(questions.count > 1
              ? strings.questionProgress(answered: answeredCount, total: questions.count)
              : strings.questionIncompleteHint)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
              .fixedSize(horizontal: false, vertical: true)
          }

          Button {
            editingQuestion = nil
            onDecision(selection, .answers(answers))
          } label: {
            SettingsPrimaryLabel(
              title: cardState.isSubmitting ? strings.submittingLabel : strings.questionSubmitAll,
              isBusy: cardState.isSubmitting, fills: true
            )
          }
          .buttonStyle(AttentionPressScaleStyle())
          .disabled(!canSubmit)
          .accessibilityIdentifier("attentionQuestionSubmitButton_\(selection.request.id)")
        }
      }

      Group {
        if let space {
          VStack(alignment: .leading, spacing: FleetSpace.m) {
            questionScroll(content, height: space - footerHeight - FleetSpace.l * 2 - FleetSpace.m)
            VStack(alignment: .leading, spacing: FleetSpace.l) { footer }
              .frame(maxWidth: .infinity, alignment: .leading)
              .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { footerHeight = $0 }
          }
        } else {
          VStack(alignment: .leading, spacing: FleetSpace.l) {
            content
            footer
          }
        }
      }
      .fleetCard()
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("attentionQuestionCard_\(selection.request.id)")
    }
  }

  private func questionScroll(_ content: some View, height: CGFloat) -> some View {
    let shown = min(max(questionsHeight, 1), max(FleetSpace.touch, height))
    return ScrollViewReader { proxy in
      ScrollView {
        VStack(alignment: .leading, spacing: FleetSpace.l) { content }
          .frame(maxWidth: .infinity, alignment: .leading)
          .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { questionsHeight = $0 }
      }
      .scrollBounceBehavior(.basedOnSize)
      .scrollDismissesKeyboard(.interactively)
      .frame(height: shown)
      // The keyboard, another line of words and another field each move what is being typed.
      .onChange(of: [editingQuestion ?? "", "\(shown)", "\(questionsHeight)"]) { _, _ in
        if let editingQuestion { proxy.scrollTo("input:" + editingQuestion, anchor: .bottom) }
      }
    }
  }

  private func questionBlock(question: AttentionQuestion, index: Int, total: Int) -> some View {
    let picked = draft.selected[question.id] ?? []
    let textBinding = Binding<String>(
      get: { draft.texts[question.id] ?? "" },
      set: { newValue in
        draft.texts[question.id] = AttentionQuestionCardView.clampUTF16(
          newValue,
          limit: Self.maxAnswerUTF16Length
        )
      }
    )
    let utf16Count = (draft.texts[question.id] ?? "").utf16.count
    let isDisabled = cardState.isSubmitting || cardState.isReadOnly

    let hint = question.options.isEmpty ? nil : (question.multiSelect ? strings.questionMultiHint : strings.questionSingleHint)
    let lead = [total > 1 ? "\(index + 1)/\(total)" : nil,
                question.header?.trimmingCharacters(in: .whitespacesAndNewlines), hint]
      .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")

    return VStack(alignment: .leading, spacing: FleetSpace.s) {
      if !lead.isEmpty {
        Text(lead)
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.secondary)
      }

      Text(question.text)
        .fleetText(.body, weight: .medium)
        .foregroundStyle(FleetPalette.text)
        .fixedSize(horizontal: false, vertical: true)

      if let evidence = question.evidence {
        let labels = question.options.filter { evidence.selected.contains($0.id) }.map(\.label).joined(separator: ", ")
        Text([strings.previousAnswer, labels, evidence.reason].filter { !$0.isEmpty }.joined(separator: " · "))
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.secondary)
          .lineLimit(1)
      }

      if !question.options.isEmpty {
        VStack(spacing: 0) {
          ForEach(question.options, id: \.id) { option in
            let isSelected = picked.contains(option.id)
            Button {
              toggleOption(optionId: option.id, for: question)
            } label: {
              HStack(alignment: .firstTextBaseline, spacing: FleetSpace.m) {
                Image(
                  systemName: question.multiSelect
                    ? (isSelected ? "checkmark.square.fill" : "square")
                    : (isSelected ? "largecircle.fill.circle" : "circle")
                )
                .font(.system(size: 18))
                .foregroundStyle(isSelected ? FleetPalette.text : FleetPalette.secondary)
                .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: 2) {
                  Text(option.label)
                    .fleetText(.body, weight: isSelected ? .medium : .regular)
                    .foregroundStyle(FleetPalette.text)

                  if let desc = option.description, !desc.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Text(desc)
                      .fleetText(.aux)
                      .foregroundStyle(FleetPalette.secondary)
                  }
                }
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
              }
              .padding(.vertical, FleetSpace.s)
              .frame(minHeight: FleetSpace.touch)
              .contentShape(Rectangle())
            }
            .buttonStyle(AttentionPressScaleStyle())
            .disabled(isDisabled)
            .accessibilityAddTraits(isSelected ? .isSelected : [])
            .accessibilityIdentifier("attentionQuestionOption_\(question.id)_\(option.id)")
          }
        }
      }

      VStack(alignment: .trailing, spacing: 4) {
        TextField(strings.questionCustomPlaceholder, text: textBinding, axis: .vertical)
          .focused($editingQuestion, equals: question.id)
          .fleetText(.body)
          .lineLimit(1...(space != nil && dynamicTypeSize.isAccessibilitySize ? 2 : 3))
          .padding(.horizontal, FleetSpace.l)
          .padding(.vertical, FleetSpace.m)
          .fleetComposerSurface()
          .disabled(isDisabled)
          .accessibilityIdentifier("attentionQuestionInput_\(question.id)")

        if utf16Count >= Self.maxAnswerUTF16Length - 30 {
          Text(strings.characterCount(utf16Count, limit: Self.maxAnswerUTF16Length))
            .fleetText(.aux)
            .monospacedDigit()
            .foregroundStyle(utf16Count >= Self.maxAnswerUTF16Length ? AttentionPalette.urgentForeground : .secondary)
        }
      }
      .id("input:" + question.id)
    }
  }

  private func toggleOption(optionId: String, for question: AttentionQuestion) {
    var current = draft.selected[question.id] ?? []
    if question.multiSelect {
      if let existingIndex = current.firstIndex(of: optionId) {
        current.remove(at: existingIndex)
      } else if current.count < Self.maxOptionsPerQuestion {
        current.append(optionId)
      }
    } else {
      current = current == [optionId] ? [] : [optionId]
    }
    draft.selected[question.id] = current
  }

  private func buildAnswers(for questions: [AttentionQuestion]) -> [AttentionAnswer] {
    let optionsByQuestion = draft.selected
    let textsByQuestion = draft.texts
    return questions.map { question in
      AttentionAnswer(
        questionId: question.id,
        selectedOptionIds: optionsByQuestion[question.id] ?? [],
        text: AttentionQuestionCardView.clampUTF16(
          textsByQuestion[question.id] ?? "",
          limit: Self.maxAnswerUTF16Length
        )
      )
    }
  }
}

// MARK: - Verified Display Helpers & Shared Action Bar

private func trimmedNonEmpty(_ value: String?) -> String? {
  guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
    return nil
  }
  return trimmed
}

private func resolveVerifiedNames(for ids: [String], map: [String: String]) -> [String]? {
  guard !ids.isEmpty else { return nil }
  var resolved: [String] = []
  resolved.reserveCapacity(ids.count)
  for id in ids {
    guard let name = trimmedNonEmpty(map[id]) else { return nil }
    resolved.append(name)
  }
  return resolved
}

@ViewBuilder
private func unverifiedTargetBanner(
  isLoading: Bool,
  strings: AttentionStrings,
  identifier: String
) -> some View {
  HStack(alignment: .top, spacing: FleetSpace.s) {
    if isLoading { ProgressView().controlSize(.small) }

    Text(isLoading ? strings.targetLoadingNotice : strings.targetUnverifiedNotice)
      .fleetText(.aux)
      .foregroundStyle(isLoading ? FleetPalette.secondary : FleetPalette.warn)
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
  }
  .accessibilityIdentifier(identifier)
}

@ViewBuilder
private func actionButtons(
  secondaryTitle: String,
  primaryTitle: String,
  secondaryEnabled: Bool,
  primaryEnabled: Bool,
  onSecondary: @escaping () -> Void,
  onPrimary: @escaping () -> Void,
  secondaryId: String,
  primaryId: String
) -> some View {
  HStack(spacing: FleetSpace.s) {
    Button(action: onSecondary) {
      Text(secondaryTitle)
        .fleetText(.body, weight: .medium)
        .foregroundStyle(secondaryEnabled ? FleetPalette.text : FleetPalette.secondary)
        .frame(maxWidth: .infinity, minHeight: 44)
        .background(FleetPalette.capsule, in: Capsule())
        .overlay(Capsule().strokeBorder(FleetPalette.capsuleRim, lineWidth: 1))
    }
    .buttonStyle(AttentionPressScaleStyle())
    .disabled(!secondaryEnabled)
    .accessibilityIdentifier(secondaryId)

    Button(action: onPrimary) {
      SettingsPrimaryLabel(title: primaryTitle, fills: true)
    }
    .buttonStyle(AttentionPressScaleStyle())
    .disabled(!primaryEnabled)
    .accessibilityIdentifier(primaryId)
  }
}
