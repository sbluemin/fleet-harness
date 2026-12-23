import SwiftUI

/// Single-decision-at-a-time docked panel pinned above the Admiral composer.
/// When both pending approvals (`#3737`) and Commodore open asks exist, shows a compact mode
/// switcher and expands only one judgment surface at a time (never stacks both expanded).
struct AdmiralDecisionDockView: View {
  @ObservedObject var store: AdmiralStore
  let style: AdmiralStyle
  let avatarBook: [String: MongleLook]
  var availableHeight: CGFloat = 0
  var isComposerFocused: Bool = false
  let onOpenCommodore: (String) -> Void
  let onOpenTaskForce: (String) -> Void
  let onOpenObjective: (_ commodoreId: String, _ objectiveId: String) -> Void

  @Environment(\.colorScheme) private var colorScheme
  @State private var activeMode: AdmiralDecisionFocus = .approvals
  @State private var approvalIndex: Int = 0
  @State private var approvalErrorById: [String: String] = [:]
  @State private var approvalItemsHeights: [String: CGFloat] = [:]
  @State private var reviewApprovalId: String?
  @State private var askIndex: Int = 0
  @State private var isDecisionSheetPresented: Bool = false
  @State private var submittingAskKey: String?
  @State private var askFeedbackMessage: String?
  @State private var askFeedbackIsError: Bool = false

  private var strings: AdmiralStrings { AdmiralStrings() }

  private var requiresApprovalReviewSheet: Bool {
    availableHeight > 0 && availableHeight < 380
  }

  private var approvalItemsCapHeight: CGFloat {
    if isComposerFocused {
      let scaled = availableHeight > 0 ? (availableHeight * 0.28).rounded() : 112
      return min(136, max(96, scaled))
    }
    if availableHeight > 0 {
      let maxFitting = (availableHeight - 310).rounded()
      return min(190, max(96, maxFitting))
    }
    return 190
  }

  var body: some View {
    let approvals = store.approvals
    let asks = store.openAskItems
    let hasApprovals = !approvals.isEmpty
    let hasAsks = !asks.isEmpty
    let accent = style.tone.color(for: colorScheme)

    if hasApprovals || hasAsks {
      let resolvedMode: AdmiralDecisionFocus = {
        if hasApprovals && hasAsks { return activeMode }
        return hasApprovals ? .approvals : .asks
      }()

      VStack(alignment: .leading, spacing: 8) {
        // Single-decision mode switcher when both approvals and open asks exist
        if hasApprovals && hasAsks {
          HStack(spacing: 8) {
            modeChip(
              mode: .approvals,
              selected: resolvedMode == .approvals,
              title: strings.approvalChipTitle,
              count: approvals.count,
              accent: accent,
              identifier: "admiralDecisionModeChip_approvals"
            )
            modeChip(
              mode: .asks,
              selected: resolvedMode == .asks,
              title: strings.askChipTitle,
              count: asks.count,
              accent: FleetPalette.warn,
              identifier: "admiralDecisionModeChip_asks"
            )
            Spacer(minLength: 0)
          }
          .padding(.horizontal, 12)
        }

        if resolvedMode == .approvals, hasApprovals {
          let safeApprovalIndex = min(max(0, approvalIndex), approvals.count - 1)
          approvalCard(
            approval: approvals[safeApprovalIndex],
            index: safeApprovalIndex,
            total: approvals.count,
            accent: accent
          )
        } else if hasAsks {
          let safeAskIndex = min(max(0, askIndex), asks.count - 1)
          askDockCard(
            item: asks[safeAskIndex],
            index: safeAskIndex,
            total: asks.count,
            accent: accent
          )
        }
      }
      .padding(.bottom, 6)
      .onChange(of: store.preferredDecisionFocus) { _, focus in
        guard let focus else { return }
        activeMode = focus
        if focus == .approvals { approvalIndex = 0 }
        store.preferredDecisionFocus = nil
      }
      .onChange(of: store.focusedAskKey) { _, key in
        guard let key else { return }
        activeMode = .asks
        if let idx = asks.firstIndex(where: { $0.key == key }) {
          askIndex = idx
          isDecisionSheetPresented = true
        }
        store.focusedAskKey = nil
      }
      .onChange(of: approvals.count) { _, newCount in
        if approvalIndex >= newCount { approvalIndex = max(0, newCount - 1) }
        if newCount == 0 && !asks.isEmpty { activeMode = .asks }
        if let reviewId = reviewApprovalId, !store.approvals.contains(where: { $0.id == reviewId }) {
          reviewApprovalId = nil
        }
      }
      .onChange(of: asks.count) { _, newCount in
        if askIndex >= newCount { askIndex = max(0, newCount - 1) }
        if newCount == 0 { isDecisionSheetPresented = false }
        if newCount == 0 && !approvals.isEmpty { activeMode = .approvals }
      }
      .sheet(
        isPresented: Binding(
          get: {
            guard let id = reviewApprovalId else { return false }
            return store.approvals.contains(where: { $0.id == id })
          },
          set: { if !$0 { reviewApprovalId = nil } }
        )
      ) {
        if let id = reviewApprovalId,
           let approval = store.approvals.first(where: { $0.id == id }) {
          AdmiralApprovalDetailSheet(
            approval: approval,
            store: store,
            style: style,
            avatarBook: avatarBook,
            errorText: approvalErrorById[approval.id],
            onSettle: { approve in
              handleApproval(approval: approval, approve: approve)
            },
            onDismiss: { reviewApprovalId = nil }
          )
          .presentationDetents([.medium, .large])
          .presentationDragIndicator(.visible)
        }
      }
      .sheet(isPresented: $isDecisionSheetPresented) {
        if !store.openAskItems.isEmpty {
          AdmiralDecisionDetailSheet(
            items: store.openAskItems,
            selectedIndex: $askIndex,
            store: store,
            style: style,
            avatarBook: avatarBook,
            onOpenCommodore: { id in
              isDecisionSheetPresented = false
              onOpenCommodore(id)
            },
            onOpenTaskForce: { id in
              isDecisionSheetPresented = false
              onOpenTaskForce(id)
            },
            onOpenObjective: { cid, oid in
              isDecisionSheetPresented = false
              onOpenObjective(cid, oid)
            },
            onDismiss: { isDecisionSheetPresented = false }
          )
          .presentationDetents([.medium, .large])
          .presentationDragIndicator(.visible)
        }
      }
    }
  }

  private func modeChip(
    mode: AdmiralDecisionFocus,
    selected: Bool,
    title: String,
    count: Int,
    accent: Color,
    identifier: String
  ) -> some View {
    Button {
      activeMode = mode
      MobileHomeHaptics.selection()
    } label: {
      HStack(spacing: 5) {
        Text(title)
          .fleetFont(.caption1, weight: .semibold)
          .lineLimit(1)
        Text("\(count)")
          .fleetFont(.caption2, weight: .bold)
          .monospacedDigit()
      }
      .foregroundStyle(selected ? FleetPalette.inverse : FleetPalette.text)
      .padding(.horizontal, 11)
      .padding(.vertical, 6)
      .background(selected ? accent : FleetPalette.panel, in: Capsule())
      .overlay(
        Capsule()
          .strokeBorder(selected ? Color.clear : MobileHomePalette.strongHairline, lineWidth: 1)
      )
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier(identifier)
  }

  // MARK: - #3737 Approval Card (1 at a time, full request text, distinct Approve/Reject)

  private func approvalCard(
    approval: AdmiralApproval,
    index: Int,
    total: Int,
    accent: Color
  ) -> some View {
    let isBusy = store.busyApprovalIds.contains(approval.id)
    let taskforces = store.state?.taskforces ?? []

    return VStack(alignment: .leading, spacing: 10) {
      // Header: emoji + title + description + Awaiting approval badge + < 1/N > stepper
      HStack(alignment: .top, spacing: 8) {
        if !approval.emoji.isEmpty {
          Text(approval.emoji)
            .font(.system(size: 18))
            .accessibilityHidden(true)
        }
        VStack(alignment: .leading, spacing: 3) {
          HStack(spacing: 6) {
            Text(approval.title.isEmpty ? strings.approvalBadge : approval.title)
              .fleetFont(.subheadline, weight: .bold)
              .foregroundStyle(FleetPalette.text)
              .lineLimit(2)
              .fixedSize(horizontal: false, vertical: true)
            Text(strings.approvalBadge)
              .fleetFont(.caption2, weight: .bold)
              .foregroundStyle(accent)
              .lineLimit(1)
              .fixedSize(horizontal: true, vertical: false)
              .padding(.horizontal, 7)
              .padding(.vertical, 2)
              .background(accent.opacity(0.14), in: Capsule())
          }
          if !approval.description.isEmpty {
            Text(approval.description)
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.secondary)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)

        if total > 1 {
          HStack(spacing: 4) {
            Button {
              approvalIndex = (index - 1 + total) % total
              MobileHomeHaptics.selection()
            } label: {
              Image(systemName: "chevron.left")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(FleetPalette.text)
                .frame(width: 26, height: 26)
                .background(FleetPalette.raised, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(strings.isKorean ? "이전 승인" : "Previous approval")
            .accessibilityIdentifier("admiralApprovalPrevButton")

            Text("\(index + 1)/\(total)")
              .fleetFont(.caption2, weight: .semibold)
              .foregroundStyle(FleetPalette.secondary)
              .monospacedDigit()

            Button {
              approvalIndex = (index + 1) % total
              MobileHomeHaptics.selection()
            } label: {
              Image(systemName: "chevron.right")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(FleetPalette.text)
                .frame(width: 26, height: 26)
                .background(FleetPalette.raised, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(strings.isKorean ? "다음 승인" : "Next approval")
            .accessibilityIdentifier("admiralApprovalNextButton")
          }
        }
      }

      let capHeight = approvalItemsCapHeight
      let measuredHeight = approvalItemsHeights[approval.id] ?? 0

      if requiresApprovalReviewSheet {
        if let errText = approvalErrorById[approval.id], !errText.isEmpty {
          Text(errText)
            .fleetFont(.caption1, weight: .medium)
            .foregroundStyle(FleetPalette.coral)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("admiralApprovalError")
        }

        Button {
          reviewApprovalId = approval.id
          MobileHomeHaptics.selection()
        } label: {
          HStack(spacing: 6) {
            Image(systemName: "doc.text.magnifyingglass")
              .font(.system(size: 13, weight: .semibold))
            Text(strings.approvalReviewAndApprove)
              .fleetFont(.footnote, weight: .bold)
              .lineLimit(1)
          }
          .foregroundStyle(FleetPalette.inverse)
          .frame(maxWidth: .infinity, minHeight: 40)
          .padding(.horizontal, 14)
          .background(accent, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        .buttonStyle(MobileHomePressScaleStyle())
        .accessibilityIdentifier("admiralApprovalReviewSheetButton")
      } else {
        // Items list — fits actual content tightly up to capHeight, and keeps a readable scrollable minimum when keyboard is open
        ScrollView {
          VStack(alignment: .leading, spacing: 8) {
            ForEach(approval.items) { item in
              HStack(alignment: .top, spacing: 8) {
                AdmiralTargetAvatarView(
                  commodoreId: item.commodoreId,
                  taskforceId: item.taskforceId,
                  taskforces: taskforces,
                  avatarBook: avatarBook,
                  size: 26
                )

                VStack(alignment: .leading, spacing: 3) {
                  Text(item.alias)
                    .fleetFont(.caption1, weight: .bold)
                    .foregroundStyle(FleetPalette.text)
                    .lineLimit(1)
                  AdmiralApprovalItemBodyView(item: item, strings: strings)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
              }
              .padding(10)
              .background(FleetPalette.raised.opacity(0.65), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
          }
          .background(
            GeometryReader { proxy in
              Color.clear.preference(key: ApprovalItemsHeightPreferenceKey.self, value: proxy.size.height)
            }
          )
          .id(approval.id)
        }
        .onPreferenceChange(ApprovalItemsHeightPreferenceKey.self) { height in
          guard height > 0 else { return }
          let rounded = ceil(height)
          if abs((approvalItemsHeights[approval.id] ?? 0) - rounded) > 0.5 {
            approvalItemsHeights[approval.id] = rounded
          }
        }
        .frame(
          minHeight: measuredHeight > 0 ? min(measuredHeight, capHeight) : 92,
          idealHeight: measuredHeight > 0 ? min(measuredHeight, capHeight) : nil,
          maxHeight: measuredHeight > 0 ? min(measuredHeight, capHeight) : capHeight
        )
        .scrollBounceBehavior(.basedOnSize)

        if let errText = approvalErrorById[approval.id], !errText.isEmpty {
          Text(errText)
            .fleetFont(.caption1, weight: .medium)
            .foregroundStyle(FleetPalette.coral)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("admiralApprovalError")
        }

        // Distinct Approve (accent filled primary) & Reject (outlined secondary) with clear separation
        HStack(spacing: 12) {
          Button {
            handleApproval(approval: approval, approve: false)
          } label: {
            Text(strings.approvalReject)
              .fleetFont(.footnote, weight: .semibold)
              .foregroundStyle(FleetPalette.text)
              .frame(minHeight: 40)
              .padding(.horizontal, 16)
              .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
              .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                  .strokeBorder(MobileHomePalette.strongHairline, lineWidth: 1)
              )
          }
          .buttonStyle(MobileHomePressScaleStyle())
          .disabled(isBusy)
          .opacity(isBusy ? 0.55 : 1)
          .accessibilityIdentifier("admiralApprovalRejectButton")

          Button {
            handleApproval(approval: approval, approve: true)
          } label: {
            HStack(spacing: 6) {
              if isBusy {
                ProgressView()
                  .controlSize(.small)
                  .tint(FleetPalette.inverse)
              }
              Text(isBusy ? strings.approvalBusy : strings.approvalApprove)
                .fleetFont(.footnote, weight: .bold)
                .lineLimit(1)
            }
            .foregroundStyle(FleetPalette.inverse)
            .frame(maxWidth: .infinity, minHeight: 40)
            .padding(.horizontal, 14)
            .background(accent, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
          }
          .buttonStyle(MobileHomePressScaleStyle())
          .disabled(isBusy)
          .opacity(isBusy ? 0.72 : 1)
          .accessibilityIdentifier("admiralApprovalApproveButton")
        }
      }
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 12)
    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 18, style: .continuous)
        .strokeBorder(accent.opacity(0.42), lineWidth: 1.2)
    )
    .padding(.horizontal, 12)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("admiralApprovalCard")
  }

  private func handleApproval(approval: AdmiralApproval, approve: Bool) {
    guard !store.busyApprovalIds.contains(approval.id) else { return }
    approvalErrorById[approval.id] = nil
    MobileHomeHaptics.selection()
    Task {
      if let err = await store.settleApproval(id: approval.id, approve: approve) {
        approvalErrorById[approval.id] = strings.errorMessage(
          code: err.code,
          retriedBy: err.retriedBy,
          context: .approval
        )
      }
    }
  }

  // MARK: - Open Asks Compact Dock

  private func askDockCard(
    item: AdmiralAskItem,
    index: Int,
    total: Int,
    accent: Color
  ) -> some View {
    let isBusy = submittingAskKey == item.key
    let taskforces = store.state?.taskforces ?? []

    return VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 8) {
        AdmiralTargetAvatarView(
          commodoreId: item.ask.commodoreId ?? (item.delegation.isTaskForce ? nil : item.delegation.commodoreId),
          taskforceId: item.ask.taskforceId ?? item.delegation.taskforceId,
          taskforces: taskforces,
          avatarBook: avatarBook,
          memberIdsFallback: [],
          size: 26
        )

        VStack(alignment: .leading, spacing: 1) {
          HStack(spacing: 6) {
            Text(item.speakerLabel)
              .fleetFont(.caption1, weight: .bold)
              .foregroundStyle(FleetPalette.text)
              .lineLimit(1)
            if let title = item.objectiveTitle, !title.isEmpty {
              SwarmTitleView(
                title,
                mode: item.objectiveExecutionMode,
                referenceId: item.objectiveId,
                textStyle: .caption2,
                prefix: "· "
              )
                .fleetFont(.caption2)
                .foregroundStyle(FleetPalette.secondary)
                .lineLimit(1)
            }
          }
          Text(item.ask.questions.first?.text ?? item.ask.reason)
            .fleetFont(.footnote, weight: .medium)
            .foregroundStyle(FleetPalette.text)
            .lineLimit(2)
            .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)

        if total > 1 {
          HStack(spacing: 4) {
            Button {
              askIndex = (index - 1 + total) % total
              askFeedbackMessage = nil
            } label: {
              Image(systemName: "chevron.left")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(FleetPalette.text)
                .frame(width: 26, height: 26)
                .background(FleetPalette.raised, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(strings.isKorean ? "이전 질문" : "Previous question")

            Text("\(index + 1)/\(total)")
              .fleetFont(.caption2, weight: .semibold)
              .foregroundStyle(FleetPalette.secondary)
              .monospacedDigit()

            Button {
              askIndex = (index + 1) % total
              askFeedbackMessage = nil
            } label: {
              Image(systemName: "chevron.right")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(FleetPalette.text)
                .frame(width: 26, height: 26)
                .background(FleetPalette.raised, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(strings.isKorean ? "다음 질문" : "Next question")
          }
        }

        Button {
          askFeedbackMessage = nil
          isDecisionSheetPresented = true
        } label: {
          Text(strings.decisionExpand)
            .fleetFont(.caption1, weight: .semibold)
            .foregroundStyle(accent)
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(accent.opacity(0.14), in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("admiralDecisionExpandButton")
      }

      if let quick = item.quickSingleQuestion {
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 8) {
            ForEach(quick.options) { option in
              Button {
                submitQuickAnswer(item: item, question: quick, option: option)
              } label: {
                Text(option.label)
                  .fleetFont(.footnote, weight: .semibold)
                  .foregroundStyle(FleetPalette.text)
                  .padding(.horizontal, 12)
                  .padding(.vertical, 8)
                  .background(FleetPalette.raised, in: Capsule())
                  .overlay(
                    Capsule()
                      .strokeBorder(MobileHomePalette.strongHairline, lineWidth: 0.8)
                  )
              }
              .buttonStyle(MobileHomePressScaleStyle())
              .disabled(isBusy)
              .accessibilityIdentifier("admiralQuickOption_\(option.id)")
            }
          }
        }
      }

      if let askFeedbackMessage {
        Text(askFeedbackMessage)
          .fleetFont(.caption1, weight: .medium)
          .foregroundStyle(askFeedbackIsError ? FleetPalette.coral : FleetPalette.secondary)
      }
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 12)
    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 18, style: .continuous)
        .strokeBorder(FleetPalette.warn.opacity(0.38), lineWidth: 1)
    )
    .padding(.horizontal, 12)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("admiralDecisionDock")
  }

  private func submitQuickAnswer(
    item: AdmiralAskItem,
    question: AdmiralAskQuestion,
    option: AdmiralAskOption
  ) {
    guard submittingAskKey == nil else { return }
    submittingAskKey = item.key
    askFeedbackMessage = nil
    MobileHomeHaptics.selection()
    Task {
      let err = await store.answerAsk(
        delegationId: item.delegation.id,
        askId: item.ask.id,
        answers: [
          AdmiralAskAnswerEntry(
            questionId: question.id,
            selectedOptionIds: [option.id],
            text: ""
          ),
        ]
      )
      submittingAskKey = nil
      if let err {
        if AdmiralProjections.endedAskCodes.contains(err) {
          askFeedbackIsError = false
          askFeedbackMessage = strings.askEnded
        } else if err == "monitoring_read_only" {
          askFeedbackIsError = true
          askFeedbackMessage = strings.errorMessage(code: err)
        } else {
          askFeedbackIsError = true
          askFeedbackMessage = strings.askFailed
        }
      }
    }
  }
}

/// C-A05: Full decision sheet with `< 1/N >` stepper across multiple asks, per-question draft cache,
/// first-screen free-text visibility, keyboard-safe submit button, and Mongle avatars.
private struct AdmiralDecisionDetailSheet: View {
  let items: [AdmiralAskItem]
  @Binding var selectedIndex: Int
  @ObservedObject var store: AdmiralStore
  let style: AdmiralStyle
  let avatarBook: [String: MongleLook]
  let onOpenCommodore: (String) -> Void
  let onOpenTaskForce: (String) -> Void
  let onOpenObjective: (_ commodoreId: String, _ objectiveId: String) -> Void
  let onDismiss: () -> Void

  @Environment(\.colorScheme) private var colorScheme
  // Preserves per-ask & per-question selection and free-text drafts when stepping through asks
  @State private var selectedByKey: [String: Set<String>] = [:]
  @State private var textByKey: [String: String] = [:]
  @State private var submitting = false
  @State private var errorMessage: String?

  private var strings: AdmiralStrings { AdmiralStrings() }

  private var safeIndex: Int {
    guard !items.isEmpty else { return 0 }
    return min(max(0, selectedIndex), items.count - 1)
  }

  private var currentItem: AdmiralAskItem? {
    guard !items.isEmpty else { return nil }
    return items[safeIndex]
  }

  private func draftKey(askKey: String, questionId: String) -> String {
    "\(askKey)::\(questionId)"
  }

  private var canSubmit: Bool {
    guard !submitting, let item = currentItem, !item.ask.questions.isEmpty else { return false }
    return item.ask.questions.allSatisfy { q in
      let key = draftKey(askKey: item.key, questionId: q.id)
      let chosen = selectedByKey[key] ?? []
      let text = (textByKey[key] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      return !chosen.isEmpty || !text.isEmpty
    }
  }

  var body: some View {
    let accent = style.tone.color(for: colorScheme)
    let taskforces = store.state?.taskforces ?? []

    NavigationStack {
      Group {
        if let item = currentItem {
          ScrollView {
            VStack(alignment: .leading, spacing: 14) {
              // Top stepper when multiple open asks exist
              if items.count > 1 {
                HStack(spacing: 8) {
                  Button {
                    selectedIndex = (safeIndex - 1 + items.count) % items.count
                    errorMessage = nil
                    MobileHomeHaptics.selection()
                  } label: {
                    Image(systemName: "chevron.left")
                      .font(.system(size: 12, weight: .semibold))
                      .foregroundStyle(FleetPalette.text)
                      .frame(width: 30, height: 30)
                      .background(FleetPalette.raised, in: Circle())
                  }
                  .buttonStyle(.plain)
                  .accessibilityLabel(strings.isKorean ? "이전 질문" : "Previous question")
                  .accessibilityIdentifier("admiralDecisionSheetPrevButton")

                  Text("\(safeIndex + 1) / \(items.count)")
                    .fleetFont(.caption1, weight: .bold)
                    .foregroundStyle(FleetPalette.secondary)
                    .monospacedDigit()
                    .accessibilityIdentifier("admiralDecisionSheetStepperLabel")

                  Button {
                    selectedIndex = (safeIndex + 1) % items.count
                    errorMessage = nil
                    MobileHomeHaptics.selection()
                  } label: {
                    Image(systemName: "chevron.right")
                      .font(.system(size: 12, weight: .semibold))
                      .foregroundStyle(FleetPalette.text)
                      .frame(width: 30, height: 30)
                      .background(FleetPalette.raised, in: Circle())
                  }
                  .buttonStyle(.plain)
                  .accessibilityLabel(strings.isKorean ? "다음 질문" : "Next question")
                  .accessibilityIdentifier("admiralDecisionSheetNextButton")

                  Spacer(minLength: 0)
                }
              }

              // Speaker & context header with real Mongle avatar
              VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 10) {
                  AdmiralTargetAvatarView(
                    commodoreId: item.ask.commodoreId ?? (item.delegation.isTaskForce ? nil : item.delegation.commodoreId),
                    taskforceId: item.ask.taskforceId ?? item.delegation.taskforceId,
                    taskforces: taskforces,
                    avatarBook: avatarBook,
                    memberIdsFallback: [],
                    size: 32
                  )

                  VStack(alignment: .leading, spacing: 2) {
                    Text(item.speakerLabel)
                      .fleetFont(.headline, weight: .bold)
                      .foregroundStyle(FleetPalette.text)
                      .lineLimit(1)
                    if !item.ask.reason.isEmpty {
                      Text(item.ask.reason)
                        .fleetFont(.caption1)
                        .foregroundStyle(FleetPalette.secondary)
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                    }
                  }
                  Spacer(minLength: 4)
                }

                HStack(spacing: 8) {
                  if let oid = item.objectiveId, !oid.isEmpty,
                     let cid = item.ask.commodoreId ?? (item.delegation.commodoreId.isEmpty ? nil : item.delegation.commodoreId) {
                    Button {
                      onOpenObjective(cid, oid)
                    } label: {
                      HStack(spacing: 4) {
                        Image(systemName: "flag")
                        SwarmTitleView(
                          item.objectiveTitle ?? strings.openObjective,
                          mode: item.objectiveExecutionMode,
                          referenceId: oid,
                          textStyle: .caption1
                        )
                      }
                        .fleetFont(.caption1, weight: .semibold)
                        .foregroundStyle(FleetPalette.text)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(FleetPalette.raised, in: Capsule())
                    }
                    .buttonStyle(.plain)
                  }

                  if item.delegation.isTaskForce, let tfId = item.ask.taskforceId ?? item.delegation.taskforceId {
                    Button {
                      onOpenTaskForce(tfId)
                    } label: {
                      Text(strings.openTaskforce)
                        .fleetFont(.caption1, weight: .semibold)
                        .foregroundStyle(FleetPalette.text)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(FleetPalette.raised, in: Capsule())
                    }
                    .buttonStyle(.plain)
                  } else {
                    let cid = item.ask.commodoreId ?? item.delegation.commodoreId
                    if !cid.isEmpty {
                      Button {
                        onOpenCommodore(cid)
                      } label: {
                        Label(strings.openCommodore, systemImage: "bubble.left")
                          .fleetFont(.caption1, weight: .semibold)
                          .foregroundStyle(FleetPalette.text)
                          .padding(.horizontal, 10)
                          .padding(.vertical, 5)
                          .background(FleetPalette.raised, in: Capsule())
                      }
                      .buttonStyle(.plain)
                    }
                  }
                }
              }

              ForEach(Array(item.ask.questions.enumerated()), id: \.element.id) { idx, question in
                questionCard(
                  askKey: item.key,
                  index: idx,
                  total: item.ask.questions.count,
                  question: question,
                  accent: accent
                )
              }

              if let errorMessage {
                Text(errorMessage)
                  .fleetFont(.footnote, weight: .medium)
                  .foregroundStyle(FleetPalette.coral)
              }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
          }
          .scrollDismissesKeyboard(.interactively)
        }
      }
      .background(FleetPalette.canvas)
      .navigationTitle(strings.decisionDockTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.close, action: onDismiss)
            .foregroundStyle(FleetPalette.text)
        }
      }
      .safeAreaInset(edge: .bottom) {
        VStack(spacing: 0) {
          Divider()
          Button(action: submitAll) {
            HStack(spacing: 8) {
              if submitting { ProgressView().tint(FleetPalette.inverse) }
              Text(submitting ? strings.decisionSubmitting : strings.decisionSubmit)
                .fleetFont(.body, weight: .semibold)
            }
            .foregroundStyle(canSubmit ? FleetPalette.inverse : FleetPalette.secondary)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 13)
            .background(
              canSubmit ? accent : FleetPalette.raised,
              in: RoundedRectangle(cornerRadius: 16, style: .continuous)
            )
          }
          .buttonStyle(.plain)
          .disabled(!canSubmit)
          .padding(.horizontal, 16)
          .padding(.vertical, 10)
          .background(FleetPalette.canvas)
          .accessibilityIdentifier("admiralDecisionSubmitButton")
        }
      }
    }
    .tint(accent)
  }

  private func questionCard(
    askKey: String,
    index: Int,
    total: Int,
    question: AdmiralAskQuestion,
    accent: Color
  ) -> some View {
    let key = draftKey(askKey: askKey, questionId: question.id)
    let selected = selectedByKey[key] ?? []
    return VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 6) {
        if let header = question.header, !header.isEmpty {
          Text(header)
            .fleetFont(.caption2, weight: .bold)
            .foregroundStyle(accent)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(accent.opacity(0.14), in: Capsule())
        }
        if total > 1 {
          Text("\(index + 1)/\(total)")
            .fleetFont(.caption2, weight: .semibold)
            .foregroundStyle(FleetPalette.secondary)
        }
        if question.multiSelect {
          Text(strings.multiSelectHint)
            .fleetFont(.caption2)
            .foregroundStyle(FleetPalette.secondary)
        }
      }

      Text(question.text)
        .fleetFont(.subheadline, weight: .semibold)
        .foregroundStyle(FleetPalette.text)
        .fixedSize(horizontal: false, vertical: true)

      if !question.options.isEmpty {
        VStack(spacing: 7) {
          ForEach(question.options) { opt in
            let isSelected = selected.contains(opt.id)
            Button {
              toggleOption(askKey: askKey, question: question, optionId: opt.id)
            } label: {
              HStack(alignment: .top, spacing: 10) {
                Image(
                  systemName: question.multiSelect
                    ? (isSelected ? "checkmark.square.fill" : "square")
                    : (isSelected ? "checkmark.circle.fill" : "circle")
                )
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(isSelected ? accent : FleetPalette.tertiary)
                .padding(.top, 1)

                VStack(alignment: .leading, spacing: 2) {
                  Text(opt.label)
                    .fleetFont(.footnote, weight: .semibold)
                    .foregroundStyle(FleetPalette.text)
                    .multilineTextAlignment(.leading)
                  if let desc = opt.description, !desc.isEmpty {
                    Text(desc)
                      .fleetFont(.caption2)
                      .foregroundStyle(FleetPalette.secondary)
                      .multilineTextAlignment(.leading)
                  }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
              }
              .padding(.horizontal, 11)
              .padding(.vertical, 9)
              .background(
                isSelected ? accent.opacity(0.12) : FleetPalette.raised,
                in: RoundedRectangle(cornerRadius: 12, style: .continuous)
              )
              .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                  .strokeBorder(isSelected ? accent : Color.clear, lineWidth: 1.2)
              )
            }
            .buttonStyle(.plain)
          }
        }
      }

      TextField(
        question.options.isEmpty ? strings.decisionFreeTextOnlyPlaceholder : strings.decisionFreeTextPlaceholder,
        text: Binding(
          get: { textByKey[key] ?? "" },
          set: { textByKey[key] = $0 }
        ),
        axis: .vertical
      )
      .lineLimit(1...4)
      .fleetFont(.subheadline)
      .foregroundStyle(FleetPalette.text)
      .tint(accent)
      .padding(.horizontal, 12)
      .padding(.vertical, 9)
      .background(FleetPalette.raised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 12, style: .continuous)
          .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
      )
      .accessibilityIdentifier("admiralDecisionFreeText_\(question.id)")
    }
    .padding(12)
    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 16, style: .continuous)
        .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
    )
  }

  private func toggleOption(askKey: String, question: AdmiralAskQuestion, optionId: String) {
    let key = draftKey(askKey: askKey, questionId: question.id)
    var set = selectedByKey[key] ?? []
    if question.multiSelect {
      if set.contains(optionId) { set.remove(optionId) } else { set.insert(optionId) }
    } else {
      set = set.contains(optionId) ? [] : [optionId]
    }
    selectedByKey[key] = set
    MobileHomeHaptics.selection()
  }

  private func submitAll() {
    guard canSubmit, let item = currentItem else { return }
    submitting = true
    errorMessage = nil
    let answers = item.ask.questions.map { q -> AdmiralAskAnswerEntry in
      let key = draftKey(askKey: item.key, questionId: q.id)
      return AdmiralAskAnswerEntry(
        questionId: q.id,
        selectedOptionIds: Array(selectedByKey[key] ?? []),
        text: (textByKey[key] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      )
    }
    Task {
      let err = await store.answerAsk(
        delegationId: item.delegation.id,
        askId: item.ask.id,
        answers: answers
      )
      submitting = false
      if let err {
        if AdmiralProjections.endedAskCodes.contains(err) {
          if items.count <= 1 { onDismiss() }
        } else if err == "monitoring_read_only" {
          errorMessage = strings.errorMessage(code: err)
        } else {
          errorMessage = strings.askFailed
        }
      } else {
        // Clear cached drafts for the answered ask; dismiss if no more asks remain.
        for q in item.ask.questions {
          let key = draftKey(askKey: item.key, questionId: q.id)
          selectedByKey.removeValue(forKey: key)
          textByKey.removeValue(forKey: key)
        }
        if store.openAskItems.isEmpty {
          onDismiss()
        }
      }
    }
  }
}

private struct ApprovalItemsHeightPreferenceKey: PreferenceKey {
  static var defaultValue: CGFloat = 0
  static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
    let next = nextValue()
    if next > 0 { value = next }
  }
}

private struct AdmiralApprovalItemBodyView: View {
  let item: AdmiralApprovalItem
  let strings: AdmiralStrings

  var body: some View {
    let sections = item.fields?.nonEmptySections ?? []
    if !sections.isEmpty {
      VStack(alignment: .leading, spacing: 6) {
        ForEach(sections, id: \.key) { section in
          VStack(alignment: .leading, spacing: 2) {
            Text(strings.delegationFieldTitle(section.key))
              .fleetFont(.caption2, weight: .bold)
              .foregroundStyle(FleetPalette.secondary)
            Text(verbatim: section.value)
              .fleetFont(.footnote)
              .foregroundStyle(FleetPalette.text)
              .fixedSize(horizontal: false, vertical: true)
              .textSelection(.enabled)
          }
        }
      }
      .padding(.top, 2)
    } else {
      Text(verbatim: item.request)
        .fleetFont(.footnote)
        .foregroundStyle(FleetPalette.text)
        .fixedSize(horizontal: false, vertical: true)
        .textSelection(.enabled)
    }
  }
}

/// Full approval review sheet opened when available viewport height is too short to display
/// both the request body and Approve/Reject actions inline (e.g. landscape or compact keyboard).
private struct AdmiralApprovalDetailSheet: View {
  let approval: AdmiralApproval
  @ObservedObject var store: AdmiralStore
  let style: AdmiralStyle
  let avatarBook: [String: MongleLook]
  let errorText: String?
  let onSettle: (Bool) -> Void
  let onDismiss: () -> Void

  @Environment(\.colorScheme) private var colorScheme
  private var strings: AdmiralStrings { AdmiralStrings() }

  var body: some View {
    let accent = style.tone.color(for: colorScheme)
    let isBusy = store.busyApprovalIds.contains(approval.id)
    let taskforces = store.state?.taskforces ?? []

    NavigationStack {
      VStack(spacing: 0) {
        ScrollView {
          VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .top, spacing: 10) {
              if !approval.emoji.isEmpty {
                Text(approval.emoji)
                  .font(.system(size: 24))
                  .accessibilityHidden(true)
              }
              VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                  Text(approval.title.isEmpty ? strings.approvalBadge : approval.title)
                    .fleetFont(.headline, weight: .bold)
                    .foregroundStyle(FleetPalette.text)
                    .fixedSize(horizontal: false, vertical: true)
                  Text(strings.approvalBadge)
                    .fleetFont(.caption2, weight: .bold)
                    .foregroundStyle(accent)
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(accent.opacity(0.14), in: Capsule())
                }
                if !approval.description.isEmpty {
                  Text(approval.description)
                    .fleetFont(.subheadline)
                    .foregroundStyle(FleetPalette.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                }
              }
              .frame(maxWidth: .infinity, alignment: .leading)
            }

            VStack(alignment: .leading, spacing: 10) {
              ForEach(approval.items) { item in
                HStack(alignment: .top, spacing: 10) {
                  AdmiralTargetAvatarView(
                    commodoreId: item.commodoreId,
                    taskforceId: item.taskforceId,
                    taskforces: taskforces,
                    avatarBook: avatarBook,
                    size: 28
                  )
                  VStack(alignment: .leading, spacing: 4) {
                    Text(item.alias)
                      .fleetFont(.subheadline, weight: .bold)
                      .foregroundStyle(FleetPalette.text)
                    AdmiralApprovalItemBodyView(item: item, strings: strings)
                  }
                  .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(12)
                .background(FleetPalette.raised.opacity(0.75), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
              }
            }

            if let errorText, !errorText.isEmpty {
              Text(errorText)
                .fleetFont(.caption1, weight: .medium)
                .foregroundStyle(FleetPalette.coral)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("admiralApprovalSheetError")
            }
          }
          .padding(16)
        }

        Divider().overlay(MobileHomePalette.hairline)

        HStack(spacing: 12) {
          Button {
            onSettle(false)
          } label: {
            Text(strings.approvalReject)
              .fleetFont(.footnote, weight: .semibold)
              .foregroundStyle(FleetPalette.text)
              .frame(minHeight: 44)
              .padding(.horizontal, 18)
              .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
              .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                  .strokeBorder(MobileHomePalette.strongHairline, lineWidth: 1)
              )
          }
          .buttonStyle(MobileHomePressScaleStyle())
          .disabled(isBusy)
          .opacity(isBusy ? 0.55 : 1)
          .accessibilityIdentifier("admiralApprovalSheetRejectButton")

          Button {
            onSettle(true)
          } label: {
            HStack(spacing: 6) {
              if isBusy {
                ProgressView()
                  .controlSize(.small)
                  .tint(FleetPalette.inverse)
              }
              Text(isBusy ? strings.approvalBusy : strings.approvalApprove)
                .fleetFont(.footnote, weight: .bold)
                .lineLimit(1)
            }
            .foregroundStyle(FleetPalette.inverse)
            .frame(maxWidth: .infinity, minHeight: 44)
            .padding(.horizontal, 14)
            .background(accent, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
          }
          .buttonStyle(MobileHomePressScaleStyle())
          .disabled(isBusy)
          .opacity(isBusy ? 0.72 : 1)
          .accessibilityIdentifier("admiralApprovalSheetApproveButton")
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(FleetPalette.canvas)
      }
      .background(FleetPalette.canvas)
      .navigationTitle(strings.approvalSheetTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.close, action: onDismiss)
            .foregroundStyle(FleetPalette.text)
        }
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("admiralApprovalDetailSheet")
  }
}
