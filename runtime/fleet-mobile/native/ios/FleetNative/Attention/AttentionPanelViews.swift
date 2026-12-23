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
        in: RoundedRectangle(cornerRadius: 24, style: .continuous)
      )
      .overlay(
        RoundedRectangle(cornerRadius: 24, style: .continuous)
          .strokeBorder(AttentionPalette.strongHairline, lineWidth: 1)
      )
      .shadow(color: AttentionPalette.floatingShadow, radius: 22, x: 0, y: 10)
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

  private var panelHeader: some View {
    HStack(spacing: 10) {
      VStack(alignment: .leading, spacing: 2) {
        Text(strings.approvalTitle)
          .font(.headline)
          .foregroundStyle(FleetPalette.text)
          .accessibilityAddTraits(.isHeader)

        Text(totalApprovalCount > 0 ? strings.approvalHeadCount(totalApprovalCount) : strings.approvalEmpty)
          .font(.caption)
          .foregroundStyle(FleetPalette.secondary)
      }

      Spacer(minLength: 8)

      Button(action: { dismiss(.closeButton) }) {
        HStack(spacing: 6) {
          if returnsToList { Text(strings.returnToList).font(.subheadline.weight(.semibold)) }
          Image(systemName: "xmark")
            .font(.system(size: 13, weight: .bold))
            .frame(width: 32, height: 32)
            .background(AttentionPalette.subtleFill, in: Circle())
        }
        .foregroundStyle(FleetPalette.text)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
      }
      .buttonStyle(AttentionPressScaleStyle())
      .accessibilityLabel(returnsToList ? strings.returnToList : strings.approvalClose)
      .accessibilityIdentifier("attentionApprovalPanelCloseButton")
    }
    .padding(.horizontal, 18)
    .padding(.vertical, 14)
    .overlay(alignment: .bottom) {
      Divider().overlay(AttentionPalette.hairline)
    }
  }

  private var readOnlyBanner: some View {
    HStack(spacing: 8) {
      Image(systemName: "eye")
        .font(.caption.weight(.semibold))
        .foregroundStyle(AttentionPalette.awaitingForeground)
        .accessibilityHidden(true)

      Text(strings.readOnlyNotice)
        .font(.caption)
        .foregroundStyle(FleetPalette.secondary)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 10)
    .background(AttentionPalette.awaitingBackground.opacity(0.6))
    .accessibilityIdentifier("attentionApprovalReadOnlyNotice")
  }

  private var toastStrip: some View {
    VStack(spacing: 6) {
      ForEach(toasts) { toast in
        Text(toast.text)
          .font(.caption.weight(.medium))
          .foregroundStyle(toast.isWarning ? AttentionPalette.urgentForeground : .primary)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 12)
          .padding(.vertical, 8)
          .background(
            toast.isWarning ? AttentionPalette.urgentBackground : AttentionPalette.subtleFill,
            in: RoundedRectangle(cornerRadius: 10, style: .continuous)
          )
      }
    }
    .padding(.horizontal, 16)
    .padding(.top, 10)
  }

  private var emptyState: some View {
    VStack(spacing: 10) {
      Image(systemName: "checkmark.shield")
        .font(.system(size: 32, weight: .light))
        .foregroundStyle(FleetPalette.secondary)
        .accessibilityHidden(true)

      Text(strings.approvalEmpty)
        .font(.subheadline.weight(.semibold))
        .foregroundStyle(FleetPalette.text)
        .multilineTextAlignment(.center)

      Text(strings.approvalEmptyMore)
        .font(.footnote)
        .foregroundStyle(FleetPalette.secondary)
        .multilineTextAlignment(.center)
        .frame(maxWidth: 300)
    }
    .frame(maxWidth: .infinity)
    .padding(.horizontal, 24)
    .padding(.vertical, 52)
    .accessibilityIdentifier("attentionApprovalPanelEmpty")
  }

  private func sectionHeader(title: String, note: String) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(title)
        .font(.footnote.weight(.bold))
        .foregroundStyle(FleetPalette.text)
        .accessibilityAddTraits(.isHeader)

      Text(note)
        .font(.caption)
        .foregroundStyle(FleetPalette.secondary)
    }
    .padding(.horizontal, 2)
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

      VStack(alignment: .leading, spacing: 12) {
        HStack(alignment: .top, spacing: 10) {
          RoundedRectangle(cornerRadius: 10, style: .continuous)
            .fill(isExpired || isLow ? AttentionPalette.urgentBackground : AttentionPalette.awaitingBackground)
            .frame(width: 34, height: 34)
            .overlay {
              Image(systemName: "desktopcomputer")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(
                  isExpired || isLow ? AttentionPalette.urgentForeground : AttentionPalette.awaitingForeground
                )
            }
            .accessibilityHidden(true)

          VStack(alignment: .leading, spacing: 2) {
            Text(strings.computerTitle)
              .font(.subheadline.weight(.bold))
              .foregroundStyle(FleetPalette.text)
              .fixedSize(horizontal: false, vertical: true)

            if let verifiedObjective {
              SwarmTitleView(
                strings.computerFrom(verifiedObjective),
                mode: cardState.objectiveExecutionMode,
                referenceId: cardState.objectiveId,
                textStyle: .caption1
              )
              .font(.caption)
              .foregroundStyle(.secondary)
              .fixedSize(horizontal: false, vertical: true)
            } else {
              Text(cardState.isLoadingDisplay ? strings.targetLoadingLabel : strings.targetUnverifiedLabel)
                .font(.caption)
                .foregroundStyle(AttentionPalette.awaitingForeground)
                .fixedSize(horizontal: false, vertical: true)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)

          countdownBadge(secondsLeft: secondsLeft, isExpired: isExpired, isLow: isLow)
        }

        Text(strings.computerLead)
          .font(.footnote)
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
            .font(.caption)
            .foregroundStyle(FleetPalette.secondary)
        }

        if let error = cardState.errorMessage, !error.isEmpty {
          Text(error)
            .font(.caption.weight(.medium))
            .foregroundStyle(AttentionPalette.urgentForeground)
        }

        Text(strings.computerEffect)
          .font(.caption)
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
      .padding(14)
      .background(
        AttentionPalette.elevatedSurface,
        in: RoundedRectangle(cornerRadius: 18, style: .continuous)
      )
      .overlay(
        RoundedRectangle(cornerRadius: 18, style: .continuous)
          .strokeBorder(
            isExpired || isLow ? AttentionPalette.urgentForeground.opacity(0.45) : AttentionPalette.hairline,
            lineWidth: 1
          )
      )
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("attentionComputerCard_\(selection.request.id)")
      .id(selection)
    }
  }

  private func countdownBadge(secondsLeft: Int, isExpired: Bool, isLow: Bool) -> some View {
    let progress = isExpired ? 0.0 : min(1.0, max(0.0, Double(secondsLeft) / Self.holdSeconds))

    return HStack(spacing: 5) {
      ZStack {
        Circle()
          .stroke(AttentionPalette.hairline, lineWidth: 2)
        Circle()
          .trim(from: 0, to: progress)
          .stroke(
            isExpired || isLow ? AttentionPalette.urgentForeground : AttentionPalette.awaitingForeground,
            style: StrokeStyle(lineWidth: 2, lineCap: .round)
          )
          .rotationEffect(.degrees(-90))
      }
      .frame(width: 14, height: 14)
      .accessibilityHidden(true)

      Text(isExpired ? strings.expiredLabel : strings.remainingCompact(secondsLeft))
        .font(.caption.monospacedDigit().weight(.semibold))
        .foregroundStyle(
          isExpired || isLow ? AttentionPalette.urgentForeground : AttentionPalette.awaitingForeground
        )
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 5)
    .background(
      isExpired || isLow ? AttentionPalette.urgentBackground : AttentionPalette.awaitingBackground,
      in: Capsule()
    )
  }

  private func metadataRow(label: String, values: [String]) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(label)
        .font(.caption2.weight(.semibold))
        .foregroundStyle(FleetPalette.secondary)

      Text(values.joined(separator: ", "))
        .font(.caption)
        .foregroundStyle(FleetPalette.text)
        .lineLimit(nil)
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 10)
    .padding(.vertical, 8)
    .background(AttentionPalette.subtleFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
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

      VStack(alignment: .leading, spacing: 12) {
        HStack(alignment: .top, spacing: 10) {
          RoundedRectangle(cornerRadius: 10, style: .continuous)
            .fill(AttentionPalette.subtleFill)
            .frame(width: 34, height: 34)
            .overlay {
              Image(systemName: "doc.text.magnifyingglass")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(FleetPalette.text)
            }
            .accessibilityHidden(true)

          VStack(alignment: .leading, spacing: 2) {
            Text(strings.descriptionTitle)
              .font(.subheadline.weight(.bold))
              .foregroundStyle(FleetPalette.text)
              .fixedSize(horizontal: false, vertical: true)

            if let verifiedProposer, let verifiedTarget {
              Text(strings.proposerTo(from: verifiedProposer, to: verifiedTarget))
                .font(.caption)
                .foregroundStyle(FleetPalette.secondary)
                .fixedSize(horizontal: false, vertical: true)
            } else {
              Text(cardState.isLoadingDisplay ? strings.targetLoadingLabel : strings.targetUnverifiedLabel)
                .font(.caption)
                .foregroundStyle(AttentionPalette.awaitingForeground)
                .fixedSize(horizontal: false, vertical: true)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }

        if !isTargetVerified {
          unverifiedTargetBanner(
            isLoading: cardState.isLoadingDisplay,
            strings: strings,
            identifier: "attentionDescriptionUnverified_\(selection.request.id)"
          )
        }

        if replaced {
          Text(strings.descriptionReplaced)
            .font(.caption.weight(.medium))
            .foregroundStyle(AttentionPalette.awaitingForeground)
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(AttentionPalette.awaitingBackground, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        }

        if isLoadingBefore {
          HStack(spacing: 8) {
            ProgressView()
              .controlSize(.small)
            Text(strings.descriptionLoading)
              .font(.footnote)
              .foregroundStyle(FleetPalette.secondary)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(12)
          .background(AttentionPalette.subtleFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
          .accessibilityIdentifier("attentionDescriptionLoading_\(selection.request.id)")
        } else if let before {
          let diff = ApprovalDiff(before: before, after: after)
          VStack(alignment: .leading, spacing: 8) {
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
            .font(.caption)
            .foregroundStyle(FleetPalette.secondary)
        }

        if let error = cardState.errorMessage, !error.isEmpty {
          Text(error)
            .font(.caption.weight(.medium))
            .foregroundStyle(AttentionPalette.urgentForeground)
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
      .padding(14)
      .background(
        AttentionPalette.elevatedSurface,
        in: RoundedRectangle(cornerRadius: 18, style: .continuous)
      )
      .overlay(
        RoundedRectangle(cornerRadius: 18, style: .continuous)
          .strokeBorder(AttentionPalette.hairline, lineWidth: 1)
      )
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
    return VStack(alignment: .leading, spacing: 4) {
      Text(label)
        .font(.caption2.weight(.bold))
        .foregroundStyle(isAfter ? AttentionPalette.positiveForeground : .secondary)

      Text(text)
        .font(.footnote)
        .foregroundStyle(FleetPalette.text)
        .fixedSize(horizontal: false, vertical: true)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(10)
    .background(
      isAfter ? AttentionPalette.positiveBackground.opacity(0.55) : AttentionPalette.subtleFill,
      in: RoundedRectangle(cornerRadius: 12, style: .continuous)
    )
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
      HStack(spacing: 10) {
        Button(action: onBack) {
          Image(systemName: "chevron.left")
            .font(.system(size: 16, weight: .semibold))
            .foregroundStyle(FleetPalette.text)
            .frame(width: 44, height: 44)
            .background(AttentionPalette.elevatedSurface, in: Circle())
            .overlay(Circle().strokeBorder(AttentionPalette.hairline, lineWidth: 1))
            .shadow(color: AttentionPalette.floatingShadow, radius: 6, x: 0, y: 2)
        }
        .buttonStyle(AttentionPressScaleStyle())
        .accessibilityLabel(AttentionStrings.current.returnToList)
        .accessibilityIdentifier("attentionQuestionBackButton")

        Spacer(minLength: 4)

        Text(cardState.targetName ?? "")
          .font(.headline)
          .foregroundStyle(FleetPalette.text)
          .lineLimit(2)
          .multilineTextAlignment(.center)
          .accessibilityAddTraits(.isHeader)

        Spacer(minLength: 4)

        Color.clear
          .frame(width: 44, height: 44)
          .accessibilityHidden(true)
      }
      .padding(.horizontal, 16)
      .padding(.top, 8)
      .padding(.bottom, 8)

      ScrollView {
        AttentionQuestionCardView(selection: selection, cardState: cardState,
          onDecision: onDecision, onOpenObjective: onOpenObjective)
          .disabled(guarded)
          .frame(maxWidth: 680)
          .padding()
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

      VStack(alignment: .leading, spacing: 9) {
        HStack(alignment: .top, spacing: 10) {
          RoundedRectangle(cornerRadius: 10, style: .continuous)
            .fill(AttentionPalette.awaitingBackground)
            .frame(width: 34, height: 34)
            .overlay {
              Image(systemName: "questionmark.bubble")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(AttentionPalette.awaitingForeground)
            }
            .accessibilityHidden(true)

          VStack(alignment: .leading, spacing: 2) {
            if let objTitle = cardState.objectiveTitle, !objTitle.isEmpty {
              SwarmTitleView(
                objTitle,
                mode: cardState.objectiveExecutionMode,
                referenceId: cardState.objectiveId,
                textStyle: .subheadline,
                prefix: "\(strings.questionCardTitle) · "
              )
                .font(.subheadline.weight(.bold))
                .foregroundStyle(FleetPalette.warn)
                .accessibilityAddTraits(.isHeader)
            } else {
              Text(strings.questionCardTitle)
                .font(.subheadline.weight(.bold))
                .foregroundStyle(FleetPalette.warn)
                .accessibilityAddTraits(.isHeader)
            }

            if !reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
              Text("\(strings.questionReasonLabel): \(reason)")
                .font(.caption)
                .foregroundStyle(FleetPalette.secondary)
                .fixedSize(horizontal: false, vertical: true)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)

          if let onOpenObjective {
            Button(action: onOpenObjective) {
              Text(strings.questionOpenObjective)
                .font(.caption.weight(.semibold))
                .foregroundStyle(FleetPalette.text)
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(AttentionPalette.subtleFill, in: Capsule())
            }
            .buttonStyle(AttentionPressScaleStyle())
            .accessibilityIdentifier("attentionQuestionOpenObjectiveButton")
          }
        }

        if cardState.isReadOnly {
          Text(strings.readOnlyNotice)
            .font(.caption)
            .foregroundStyle(AttentionPalette.awaitingForeground)
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(AttentionPalette.awaitingBackground, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }

        if questions.contains(where: draft.canFill) {
          Button(strings.fillPrevious) { draft.fill(questions) }
            .font(.subheadline.weight(.semibold))
            .disabled(cardState.isSubmitting || cardState.isReadOnly)
            .accessibilityIdentifier("attentionFillPrevious")
        }

        ForEach(Array(questions.enumerated()), id: \.element.id) { index, question in
          questionBlock(question: question, index: index, total: questions.count)
        }

        if let status = cardState.statusMessage, !status.isEmpty {
          Text(status)
            .font(.caption)
            .foregroundStyle(FleetPalette.secondary)
        }

        if let error = cardState.errorMessage, !error.isEmpty {
          Text(error)
            .font(.caption.weight(.medium))
            .foregroundStyle(AttentionPalette.urgentForeground)
        }

        VStack(alignment: .leading, spacing: 8) {
          HStack {
            Text(strings.questionProgress(answered: answeredCount, total: questions.count))
              .font(.caption.monospacedDigit())
              .foregroundStyle(FleetPalette.secondary)

            Spacer()
          }

          if !canSubmit && !cardState.isSubmitting && !cardState.isReadOnly {
            Text(strings.questionIncompleteHint)
              .font(.caption)
              .foregroundStyle(FleetPalette.secondary)
          }

          Button {
            editingQuestion = nil
            onDecision(selection, .answers(answers))
          } label: {
            Text(cardState.isSubmitting ? strings.submittingLabel : strings.questionSubmitAll)
              .font(.subheadline.weight(.semibold))
              .foregroundStyle(canSubmit ? AttentionPalette.primaryActionText : .secondary)
              .frame(maxWidth: .infinity)
              .frame(minHeight: 44)
              .background(
                canSubmit ? AttentionPalette.primaryActionFill : AttentionPalette.subtleFill,
                in: RoundedRectangle(cornerRadius: 14, style: .continuous)
              )
          }
          .buttonStyle(AttentionPressScaleStyle())
          .disabled(!canSubmit)
          .accessibilityIdentifier("attentionQuestionSubmitButton_\(selection.request.id)")
        }
      }
      .padding(12)
      .background(
        AttentionPalette.elevatedSurface,
        in: RoundedRectangle(cornerRadius: 20, style: .continuous)
      )
      .overlay(
        RoundedRectangle(cornerRadius: 20, style: .continuous)
          .strokeBorder(AttentionPalette.strongHairline, lineWidth: 1)
      )
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("attentionQuestionCard_\(selection.request.id)")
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

    return VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 6) {
        if let header = question.header, !header.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
          Text(header)
            .font(.caption2.weight(.bold))
            .foregroundStyle(AttentionPalette.awaitingForeground)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(AttentionPalette.awaitingBackground, in: Capsule())
        }

        Text("\(index + 1)/\(total)")
          .font(.caption2.monospacedDigit().weight(.semibold))
          .foregroundStyle(FleetPalette.secondary)

        Spacer()

        if !question.options.isEmpty {
          Text(question.multiSelect ? strings.questionMultiHint : strings.questionSingleHint)
            .font(.caption2)
            .foregroundStyle(FleetPalette.secondary)
        }
      }

      Text(question.text)
        .font(.subheadline.weight(.semibold))
        .foregroundStyle(FleetPalette.text)
        .fixedSize(horizontal: false, vertical: true)

      if let evidence = question.evidence {
        let labels = question.options.filter { evidence.selected.contains($0.id) }.map(\.label).joined(separator: ", ")
        Text([strings.previousAnswer, labels, evidence.reason].filter { !$0.isEmpty }.joined(separator: " · "))
          .font(.caption)
          .foregroundStyle(FleetPalette.secondary)
          .lineLimit(1)
      }

      if !question.options.isEmpty {
        VStack(spacing: 6) {
          ForEach(question.options, id: \.id) { option in
            let isSelected = picked.contains(option.id)
            Button {
              toggleOption(optionId: option.id, for: question)
            } label: {
              HStack(alignment: .top, spacing: 10) {
                Image(
                  systemName: question.multiSelect
                    ? (isSelected ? "checkmark.square.fill" : "square")
                    : (isSelected ? "largecircle.fill.circle" : "circle")
                )
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(isSelected ? AttentionPalette.primaryActionFill : .secondary)
                .padding(.top, 1)
                .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: 2) {
                  Text(option.label)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(FleetPalette.text)
                    .fixedSize(horizontal: false, vertical: true)

                  if let desc = option.description, !desc.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Text(desc)
                      .font(.caption)
                      .foregroundStyle(FleetPalette.secondary)
                      .fixedSize(horizontal: false, vertical: true)
                  }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
              }
              .padding(.horizontal, 12)
              .padding(.vertical, 10)
              .frame(minHeight: 44)
              .background(
                isSelected ? AttentionPalette.awaitingBackground.opacity(0.65) : AttentionPalette.subtleFill,
                in: RoundedRectangle(cornerRadius: 12, style: .continuous)
              )
              .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                  .strokeBorder(
                    isSelected ? AttentionPalette.awaitingForeground.opacity(0.55) : Color.clear,
                    lineWidth: 1
                  )
              )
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
          .font(.footnote)
          .lineLimit(1...3)
          .padding(.horizontal, 12)
          .padding(.vertical, 10)
          .background(AttentionPalette.subtleFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
          .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
              .strokeBorder(AttentionPalette.hairline, lineWidth: 1)
          )
          .disabled(isDisabled)
          .accessibilityIdentifier("attentionQuestionInput_\(question.id)")

        if utf16Count >= Self.maxAnswerUTF16Length - 30 {
          Text(strings.characterCount(utf16Count, limit: Self.maxAnswerUTF16Length))
            .font(.caption2.monospacedDigit())
            .foregroundStyle(utf16Count >= Self.maxAnswerUTF16Length ? AttentionPalette.urgentForeground : .secondary)
        }
      }
    }
    .padding(12)
    .background(AttentionPalette.canvas, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 14, style: .continuous)
        .strokeBorder(AttentionPalette.hairline, lineWidth: 1)
    )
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
  HStack(alignment: .top, spacing: 8) {
    if isLoading {
      ProgressView()
        .controlSize(.small)
    } else {
      Image(systemName: "exclamationmark.triangle")
        .font(.caption.weight(.semibold))
        .foregroundStyle(AttentionPalette.awaitingForeground)
        .accessibilityHidden(true)
    }

    Text(isLoading ? strings.targetLoadingNotice : strings.targetUnverifiedNotice)
      .font(.caption)
      .foregroundStyle(isLoading ? .secondary : AttentionPalette.awaitingForeground)
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
  }
  .padding(.horizontal, 10)
  .padding(.vertical, 8)
  .background(
    isLoading ? AttentionPalette.subtleFill : AttentionPalette.awaitingBackground,
    in: RoundedRectangle(cornerRadius: 10, style: .continuous)
  )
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
  HStack(spacing: 10) {
    Button(action: onSecondary) {
      Text(secondaryTitle)
        .font(.footnote.weight(.semibold))
        .foregroundStyle(secondaryEnabled ? .primary : .secondary)
        .frame(maxWidth: .infinity)
        .frame(minHeight: 44)
        .background(AttentionPalette.subtleFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
          RoundedRectangle(cornerRadius: 12, style: .continuous)
            .strokeBorder(AttentionPalette.hairline, lineWidth: 1)
        )
    }
    .buttonStyle(AttentionPressScaleStyle())
    .disabled(!secondaryEnabled)
    .accessibilityIdentifier(secondaryId)

    Button(action: onPrimary) {
      Text(primaryTitle)
        .font(.footnote.weight(.semibold))
        .foregroundStyle(primaryEnabled ? AttentionPalette.primaryActionText : .secondary)
        .frame(maxWidth: .infinity)
        .frame(minHeight: 44)
        .background(
          primaryEnabled ? AttentionPalette.primaryActionFill : AttentionPalette.subtleFill,
          in: RoundedRectangle(cornerRadius: 12, style: .continuous)
        )
    }
    .buttonStyle(AttentionPressScaleStyle())
    .disabled(!primaryEnabled)
    .accessibilityIdentifier(primaryId)
  }
}
