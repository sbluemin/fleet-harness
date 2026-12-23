import SwiftUI
import UIKit

/// Native mobile Admiral Operation Planning screen.
/// Keeps Console's planning contract, rules, and KO/EN copy without the WebGL harbor stage,
/// custom fonts, audio, or 3D scene — one judgment per screen, wave-grouped fleet first,
/// primary Launch CTA at the bottom with strict keyboard & compact-landscape guards.
struct AdmiralPlanView: View {
  let session: ConsoleSessionHandle
  @ObservedObject var store: AdmiralStore
  let plan: AdmiralPlan
  let avatarBook: [String: MongleLook]
  let onLeave: () -> Void

  @ObservedObject private var draft: AdmiralDraft
  @ObservedObject private var attachmentStore: AttachmentComposerStore
  @StateObject private var editorState: ReferenceEditorState
  @State private var isGoalExpanded: Bool = false
  @State private var nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)

  // Subordinate sheets (strictly one active sheet at a time, never auto-opened on appear)
  private enum ActiveSheet: Identifiable {
    case shipDetail(String)
    case proposalPreview(proposalId: String, option: AdmiralPlanOption, isRecommended: Bool, seenRev: Int)
    case journal
    case launchConfirm(seenRev: Int)
    case closeConfirm
    case createCommodore

    var id: String {
      switch self {
      case .shipDetail(let id): return "ship:\(id)"
      case .proposalPreview(let pid, let opt, _, _): return "proposal:\(pid):\(opt.id)"
      case .journal: return "journal"
      case .launchConfirm(let rev): return "launch:\(rev)"
      case .closeConfirm: return "close"
      case .createCommodore: return "createCommodore"
      }
    }
  }

  @State private var activeSheet: ActiveSheet?

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.verticalSizeClass) private var verticalSizeClass
  @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
  @Environment(\.fleetAppLightMotion) private var appLightMotion
  @Environment(\.fleetFontScale) private var fontScale

  private var reduceMotion: Bool { systemReduceMotion || appLightMotion }
  private var strings: AdmiralStrings { AdmiralStrings() }

  init(
    session: ConsoleSessionHandle,
    store: AdmiralStore,
    plan: AdmiralPlan,
    avatarBook: [String: MongleLook],
    onLeave: @escaping () -> Void
  ) {
    self.session = session
    self.store = store
    self.plan = plan
    self.avatarBook = avatarBook
    self.onLeave = onLeave
    self.draft = store.draft
    self.attachmentStore = store.draft.attachments
    let editor = ReferenceEditorState()
    editor.allowsCommands = false
    _editorState = StateObject(wrappedValue: editor)
  }

  private var crewCount: Int {
    (store.state?.commodores.count ?? 0) + (store.state?.taskforces.count ?? 0)
  }

  private var hasPendingConsults: Bool {
    plan.consults.contains(where: { $0.status == .pending })
  }

  private var needsWaitClock: Bool {
    store.planWaitingSinceMs != nil || store.run.phase == .turn || store.sending || hasPendingConsults
  }

  private var dialogSummary: AdmiralPlanDialogSummary {
    AdmiralProjections.planDialogSummary(
      planId: plan.id,
      transcript: store.transcript,
      liveText: store.liveText,
      livePlanId: store.livePlanId,
      liveReportDelegationIds: store.liveReportDelegationIds,
      isTurning: store.run.phase == .turn,
      isSending: store.sending,
      waitingSinceMs: store.planWaitingSinceMs
    )
  }

  private var effectiveError: String? {
    if let err = store.planError, !err.isEmpty { return err }
    if let turnErr = dialogSummary.turnError, !turnErr.isEmpty {
      return strings.errorMessage(code: turnErr, context: .plan)
    }
    return nil
  }

  private var waitingState: AdmiralPlanWaitingState? {
    AdmiralProjections.computePlanWaitingState(
      plan: plan,
      state: store.state,
      isTurning: store.run.phase == .turn,
      isSending: store.sending,
      hasLiveForPlan: dialogSummary.isStreamingSpeech,
      hasError: effectiveError != nil,
      waitingSinceMs: store.planWaitingSinceMs,
      nowMs: nowMs
    )
  }

  private var headerTitle: String {
    let trimmed = plan.name.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? strings.planDefaultTitle : "〈\(trimmed)〉"
  }

  private var referenceCandidates: [ComposerCandidate] {
    var list: [ComposerCandidate] = []
    for c in store.state?.commodores ?? [] {
      list.append(ComposerCandidate(.commodore(c.commodoreId), title: c.displayName))
      for obj in c.objectives where !obj.isArchived {
        list.append(ComposerCandidate(
          .peerObjective(id: obj.objectiveId, commodoreId: c.commodoreId),
          title: obj.title,
          executionMode: obj.executionMode
        ))
      }
    }
    for tf in store.state?.taskforces ?? [] {
      list.append(ComposerCandidate(.taskforce(tf.taskforceId), title: tf.name))
    }
    return list
  }

  private var hasComposerContent: Bool {
    let trimmed = draft.document.text.trimmingCharacters(in: .whitespacesAndNewlines)
    return !trimmed.isEmpty || !attachmentStore.items.isEmpty
  }

  private var canSend: Bool {
    let trimmed = draft.document.outgoing().text.trimmingCharacters(in: .whitespacesAndNewlines)
    return !trimmed.isEmpty
      && !store.sending
      && !attachmentStore.isUploading
      && !attachmentStore.hasFailedUploads
  }

  private var showStopButton: Bool {
    store.run.phase == .turn && !hasComposerContent
  }

  var body: some View {
    let accent = store.style.tone.color(for: colorScheme)
    let isKeyboardOpen = editorState.isFocused

    GeometryReader { proxy in
      let availableHeight = proxy.size.height
      let isCompactVertical = verticalSizeClass == .compact
      let isCompactHeight = isCompactVertical || (availableHeight > 0 && availableHeight < 440)
      let showPinnedLaunch = AdmiralProjections.canShowPinnedLaunchButton(
        shipCount: plan.ships.count,
        isKeyboardOpen: isKeyboardOpen,
        availableHeight: availableHeight,
        isCompactVertical: isCompactVertical
      )

      VStack(spacing: 0) {
        planHeaderBar(accent: accent)

        // Single scrollable body so compact landscape and IME stay clear and inspectable
        ScrollView {
          VStack(alignment: .leading, spacing: 14) {
            if let err = effectiveError {
              planErrorBanner(err)
            }

            // While keyboard is open, keep goal compact so the fleet roster is immediately visible above IME (E1)
            if !isKeyboardOpen {
              goalSummaryCard(accent: accent)
            }

            // Briefing / 4-stage waiting / Empty turn / No Commodores
            if !isKeyboardOpen || waitingState != nil || dialogSummary.isStreamingSpeech {
              briefingCard(accent: accent)
            }

            // Proposal options right below briefing so options are visible before scrolling to launch (2-step preview before apply)
            if let proposal = plan.proposal, !proposal.options.isEmpty && !isKeyboardOpen {
              proposalOptionsSection(proposal, accent: accent)
            }

            // Primary core content: Wave-grouped fleet roster
            waveRosterSection(accent: accent)

            // Commodore consults (when present)
            let consults = AdmiralProjections.latestConsultsByCommodore(plan.consults)
            if !consults.isEmpty && !isKeyboardOpen {
              consultsSection(consults, accent: accent)
            }

            // Compact landscape fallback (E2): only after scrolling through the fleet with keyboard closed,
            // open the full scrollable launch confirmation sheet to verify name + departing ships.
            if isCompactHeight && !isKeyboardOpen && !plan.ships.isEmpty {
              launchButton(accent: accent)
                .padding(.top, 4)
            }

            Spacer(minLength: 8)
          }
          .padding(.horizontal, 14)
          .padding(.vertical, 10)
        }
        .scrollDismissesKeyboard(.interactively)
        .frame(maxWidth: .infinity, maxHeight: .infinity)

        bottomDock(accent: accent, showPinnedLaunch: showPinnedLaunch)
      }
      .frame(width: proxy.size.width, height: proxy.size.height)
    }
    .background(FleetPalette.canvas.ignoresSafeArea())
    .tint(accent)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("admiralPlanScreen")
    .task(id: needsWaitClock) {
      guard needsWaitClock else { return }
      nowMs = Int64(Date().timeIntervalSince1970 * 1000)
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(5))
        guard !Task.isCancelled else { break }
        nowMs = Int64(Date().timeIntervalSince1970 * 1000)
      }
    }
    .onChange(of: store.planning?.id) { _, newId in
      if newId == nil {
        activeSheet = nil
      }
    }
    .sheet(item: $activeSheet) { sheet in
      switch sheet {
      case .shipDetail(let shipId):
        AdmiralPlanShipDetailSheet(
          shipId: shipId,
          store: store,
          style: store.style,
          avatarBook: avatarBook,
          onDismiss: { activeSheet = nil }
        )
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)

      case .proposalPreview(let proposalId, let option, let isRecommended, let seenRev):
        AdmiralPlanProposalPreviewSheet(
          proposalId: proposalId,
          option: option,
          isRecommended: isRecommended,
          seenRev: seenRev,
          store: store,
          style: store.style,
          avatarBook: avatarBook,
          onDismiss: { activeSheet = nil }
        )
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)

      case .journal:
        AdmiralPlanJournalSheet(
          store: store,
          style: store.style,
          avatarBook: avatarBook,
          onRequestCloseConfirm: {
            activeSheet = nil
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
              if store.planning != nil {
                activeSheet = .closeConfirm
              }
            }
          },
          onDismiss: { activeSheet = nil }
        )
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)

      case .launchConfirm(let seenRev):
        AdmiralPlanLaunchConfirmSheet(
          initialRev: seenRev,
          store: store,
          style: store.style,
          avatarBook: avatarBook,
          onDismiss: { activeSheet = nil }
        )
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)

      case .closeConfirm:
        AdmiralPlanCloseConfirmSheet(
          store: store,
          style: store.style,
          avatarBook: avatarBook,
          onDismiss: { activeSheet = nil }
        )
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)

      case .createCommodore:
        MobileHomeCreateSheetView(
          request: MobileHomeCreateRequest(kind: .commodore),
          session: session,
          commodores: [],
          onCreatedCommodore: { _ in
            activeSheet = nil
            store.refreshAll()
          },
          onCreatedTaskForce: { _ in
            activeSheet = nil
            store.refreshAll()
          },
          onClose: { activeSheet = nil },
          avatar: { _ in EmptyView() }
        )
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
      }
    }
  }

  // MARK: - 1-Line Narrow-Safe Header (< 대화로 · 〈이름〉 · 일지 N)

  private func planHeaderBar(accent: Color) -> some View {
    HStack(spacing: 8) {
      Button {
        editorState.view?.resignFirstResponder()
        onLeave()
      } label: {
        HStack(spacing: 4) {
          Image(systemName: "chevron.backward")
            .font(.system(size: 13, weight: .semibold))
          Text(strings.planBackToChat)
            .fleetFont(.caption1, weight: .semibold)
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: false)
        }
        .foregroundStyle(FleetPalette.text)
        .padding(.horizontal, 10)
        .frame(minHeight: 34)
        .background(FleetPalette.capsule, in: Capsule())
        .overlay(Capsule().strokeBorder(MobileHomePalette.hairline, lineWidth: 1))
      }
      .buttonStyle(MobileHomePressScaleStyle())
      .accessibilityIdentifier("admiralPlanLeaveButton")

      Text(headerTitle)
        .fleetFont(.subheadline, weight: .bold)
        .foregroundStyle(FleetPalette.text)
        .lineLimit(1)
        .truncationMode(.tail)
        .frame(maxWidth: .infinity, alignment: .center)
        .accessibilityIdentifier("admiralPlanHeaderTitle")

      Button {
        editorState.view?.resignFirstResponder()
        activeSheet = .journal
      } label: {
        HStack(spacing: 5) {
          Image(systemName: "book.closed")
            .font(.system(size: 12, weight: .medium))
          Text(strings.planJournal)
            .fleetFont(.caption1, weight: .semibold)
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: false)
          Text("\(plan.moves.count)")
            .fleetFont(.caption2, weight: .bold)
            .monospacedDigit()
            .foregroundStyle(plan.moves.isEmpty ? FleetPalette.secondary : accent)
        }
        .foregroundStyle(FleetPalette.secondary)
        .padding(.horizontal, 10)
        .frame(minHeight: 34)
        .background(FleetPalette.panel, in: Capsule())
        .overlay(Capsule().strokeBorder(MobileHomePalette.hairline, lineWidth: 1))
      }
      .buttonStyle(MobileHomePressScaleStyle())
      .accessibilityIdentifier("admiralPlanJournalButton")
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .background(FleetPalette.canvas)
    .overlay(alignment: .bottom) {
      Rectangle().fill(MobileHomePalette.hairline).frame(height: 1)
    }
  }

  // MARK: - Error Banner

  private func planErrorBanner(_ message: String) -> some View {
    HStack(alignment: .top, spacing: 8) {
      Image(systemName: "exclamationmark.triangle.fill")
        .font(.system(size: 13, weight: .semibold))
        .foregroundStyle(FleetPalette.coral)
        .padding(.top, 1)
      Text(message)
        .fleetFont(.caption1, weight: .medium)
        .foregroundStyle(FleetPalette.coral)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
      if store.planError != nil {
        Button {
          store.clearPlanError()
        } label: {
          Image(systemName: "xmark")
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(FleetPalette.coral)
        }
        .buttonStyle(.plain)
      }
    }
    .padding(12)
    .background(FleetPalette.coral.opacity(0.12), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .strokeBorder(FleetPalette.coral.opacity(0.32), lineWidth: 1)
    )
    .accessibilityIdentifier("admiralPlanErrorBanner")
  }

  // MARK: - Goal Summary Card (`aim` + optional `due`, `win`)

  @ViewBuilder
  private func goalSummaryCard(accent: Color) -> some View {
    let aim = plan.aim.trimmingCharacters(in: .whitespacesAndNewlines)
    let due = plan.due?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let win = plan.win?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let isLong = aim.count > 120 || win.count > 120

    if !aim.isEmpty || !due.isEmpty || !win.isEmpty {
      VStack(alignment: .leading, spacing: 8) {
        if !aim.isEmpty {
          Text(aim)
            .fleetFont(.subheadline, weight: .medium)
            .foregroundStyle(FleetPalette.text)
            .lineLimit(isLong && !isGoalExpanded ? 3 : nil)
            .fixedSize(horizontal: false, vertical: true)
        }

        if !due.isEmpty {
          HStack(alignment: .top, spacing: 6) {
            Text(strings.planDueLabel)
              .fleetFont(.caption2, weight: .bold)
              .foregroundStyle(accent)
              .fixedSize(horizontal: true, vertical: false)
            Text(due)
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.secondary)
              .fixedSize(horizontal: false, vertical: true)
          }
        }

        if !win.isEmpty {
          HStack(alignment: .top, spacing: 6) {
            Text(strings.planWinLabel)
              .fleetFont(.caption2, weight: .bold)
              .foregroundStyle(FleetPalette.positive)
              .fixedSize(horizontal: true, vertical: false)
            Text(win)
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.secondary)
              .lineLimit(isLong && !isGoalExpanded ? 2 : nil)
              .fixedSize(horizontal: false, vertical: true)
          }
        }

        if isLong {
          Button {
            withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) {
              isGoalExpanded.toggle()
            }
          } label: {
            Text(isGoalExpanded ? strings.planShowLess : strings.planShowMore)
              .fleetFont(.caption2, weight: .semibold)
              .foregroundStyle(accent)
          }
          .buttonStyle(.plain)
        }
      }
      .padding(12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 14, style: .continuous)
          .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
      )
      .accessibilityIdentifier("admiralPlanGoalSummary")
    }
  }

  // MARK: - Admiral Briefing / 4-Stage Waiting / Empty / No Commodores

  @ViewBuilder
  private func briefingCard(accent: Color) -> some View {
    let summary = dialogSummary
    let waiting = waitingState
    let noCommodores = crewCount == 0 && plan.ships.isEmpty
    let emptyRetry = !noCommodores
      && summary.admiralSpeech == nil
      && waiting == nil
      && effectiveError == nil
      && plan.ships.isEmpty
      && crewCount > 0

    if noCommodores || summary.admiralSpeech != nil || waiting != nil || emptyRetry {
      VStack(alignment: .leading, spacing: 10) {
        HStack(alignment: .top, spacing: 10) {
          AdmiralStarAvatarView(
            style: store.style,
            starState: waiting != nil ? .working : store.star.state,
            activity: store.run.step,
            attentionIsError: effectiveError != nil,
            size: 32
          )

          VStack(alignment: .leading, spacing: 6) {
            Text(strings.admiralName)
              .fleetFont(.caption1, weight: .bold)
              .foregroundStyle(accent)

            if noCommodores {
              Text(strings.planNoCommodores)
                .fleetFont(.subheadline)
                .foregroundStyle(FleetPalette.text)
                .fixedSize(horizontal: false, vertical: true)
              Button {
                activeSheet = .createCommodore
              } label: {
                Text(strings.planCreateCommodore)
                  .fleetFont(.caption1, weight: .bold)
                  .foregroundStyle(FleetPalette.inverse)
                  .padding(.horizontal, 12)
                  .padding(.vertical, 7)
                  .background(accent, in: Capsule())
              }
              .buttonStyle(.plain)
              .accessibilityIdentifier("admiralPlanCreateCommodoreButton")
            } else if let speech = summary.admiralSpeech, !speech.isEmpty {
              Text(verbatim: speech)
                .fleetFont(.subheadline)
                .foregroundStyle(FleetPalette.text)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)

              if let waiting {
                waitingRow(waiting, accent: accent)
              } else if summary.isStreamingSpeech {
                HStack(spacing: 6) {
                  Circle().fill(accent).frame(width: 6, height: 6)
                  Text(strings.planWaitingBriefing)
                    .fleetFont(.caption2)
                    .foregroundStyle(FleetPalette.secondary)
                }
              }
            } else if let waiting {
              waitingRow(waiting, accent: accent)
            } else if emptyRetry {
              Text(strings.planEmptyTurnRetry)
                .fleetFont(.subheadline)
                .foregroundStyle(FleetPalette.secondary)
                .fixedSize(horizontal: false, vertical: true)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }

        // Last user message chip (shown while waiting, matching Console)
        if waiting != nil, let lastUser = summary.lastUserText, !lastUser.isEmpty {
          HStack(spacing: 6) {
            Image(systemName: "text.quote")
              .font(.system(size: 11, weight: .medium))
              .foregroundStyle(accent)
            Text(lastUser)
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.secondary)
              .lineLimit(2)
              .fixedSize(horizontal: false, vertical: true)
          }
          .padding(.horizontal, 10)
          .padding(.vertical, 6)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(FleetPalette.raised, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
          .accessibilityIdentifier("admiralPlanLastUserChip")
        }
      }
      .padding(12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 14, style: .continuous)
          .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
      )
      .accessibilityIdentifier("admiralPlanBriefingCard")
    }
  }

  private func waitingRow(_ waiting: AdmiralPlanWaitingState, accent: Color) -> some View {
    let title: String
    let detail: String?
    switch waiting {
    case .consulting(let names):
      title = strings.planWaitingConsulting
      detail = names.isEmpty ? nil : strings.planWaitingConsultingDetail(names: names.joined(separator: ", "))
    case .thinking:
      title = strings.planWaitingThinking
      detail = nil
    case .briefing:
      title = strings.planWaitingBriefing
      detail = nil
    case .slow(let consultingNames):
      title = strings.planWaitingSlow
      detail = consultingNames.isEmpty ? nil : strings.planWaitingConsultingDetail(names: consultingNames.joined(separator: ", "))
    }

    return VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 7) {
        ProgressView()
          .controlSize(.small)
          .tint(accent)
        Text(title)
          .fleetFont(.caption1, weight: .medium)
          .foregroundStyle(FleetPalette.text)
          .fixedSize(horizontal: false, vertical: true)
      }
      if let detail, !detail.isEmpty {
        Text(detail)
          .fleetFont(.caption2)
          .foregroundStyle(FleetPalette.secondary)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .accessibilityIdentifier("admiralPlanWaitingIndicator")
  }

  // MARK: - Wave-Grouped Fleet Roster (Core Priority Content)

  @ViewBuilder
  private func waveRosterSection(accent: Color) -> some View {
    let waveGroups = AdmiralProjections.groupUpcomingWaves(plan.ships)
    let taskforces = store.state?.taskforces ?? []

    if !waveGroups.isEmpty {
      VStack(alignment: .leading, spacing: 14) {
        ForEach(waveGroups, id: \.wave) { group in
          VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
              Text(strings.waveHeader(group.wave))
                .fleetFont(.caption1, weight: .bold)
                .foregroundStyle(accent)
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(accent.opacity(0.15), in: Capsule())
              Text(strings.planWaveDescription(wave: group.wave, totalWaves: waveGroups.count))
                .fleetFont(.caption1, weight: .semibold)
                .foregroundStyle(FleetPalette.secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.85)
              Spacer(minLength: 0)
            }

            ForEach(group.ships) { ship in
              let crewName = AdmiralProjections.resolveCrewName(
                commodoreId: ship.commodoreId,
                taskforceId: ship.taskforceId,
                state: store.state
              )
              let hasFallback = !(ship.fallback?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)

              Button {
                editorState.view?.resignFirstResponder()
                MobileHomeHaptics.selection()
                activeSheet = .shipDetail(ship.id)
              } label: {
                HStack(alignment: .top, spacing: 12) {
                  AdmiralTargetAvatarView(
                    commodoreId: ship.commodoreId,
                    taskforceId: ship.taskforceId,
                    taskforces: taskforces,
                    avatarBook: avatarBook,
                    size: 38
                  )
                  .padding(.top, 1)

                  VStack(alignment: .leading, spacing: 4) {
                    Text(ship.goal)
                      .fleetFont(.subheadline, weight: .semibold)
                      .foregroundStyle(FleetPalette.text)
                      .multilineTextAlignment(.leading)
                      .fixedSize(horizontal: false, vertical: true)

                    HStack(spacing: 6) {
                      Text(strings.planShipSub(name: crewName, itemCount: ship.items.count))
                        .fleetFont(.caption1)
                        .foregroundStyle(FleetPalette.secondary)
                        .lineLimit(1)
                      if hasFallback {
                        Text(strings.planShipFallbackBadge)
                          .fleetFont(.caption2, weight: .semibold)
                          .foregroundStyle(FleetPalette.warn)
                          .padding(.horizontal, 6)
                          .padding(.vertical, 2)
                          .background(FleetPalette.warn.opacity(0.14), in: Capsule())
                      }
                    }
                  }
                  .frame(maxWidth: .infinity, alignment: .leading)

                  Image(systemName: "chevron.right")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(FleetPalette.tertiary)
                    .padding(.top, 4)
                }
                .padding(12)
                .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(
                  RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
                )
              }
              .buttonStyle(MobileHomePressScaleStyle())
              .accessibilityIdentifier("admiralPlanShipRow_\(ship.id)")
            }
          }
        }
      }
      .accessibilityIdentifier("admiralPlanWaveRoster")
    }
  }

  // MARK: - Commodore Consults Section (Latest 1 Per Commodore, 3-Row Answered Layout)

  private func consultsSection(_ consults: [AdmiralPlanConsult], accent: Color) -> some View {
    let taskforces = store.state?.taskforces ?? []
    return VStack(alignment: .leading, spacing: 8) {
      Text(strings.planConsultsHeading)
        .fleetFont(.caption1, weight: .bold)
        .foregroundStyle(FleetPalette.secondary)

      ForEach(consults) { consult in
        let name = AdmiralProjections.resolveCrewName(
          commodoreId: consult.commodoreId,
          taskforceId: nil,
          state: store.state
        )

        VStack(alignment: .leading, spacing: 8) {
          HStack(spacing: 8) {
            AdmiralTargetAvatarView(
              commodoreId: consult.commodoreId,
              taskforceId: nil,
              taskforces: taskforces,
              avatarBook: avatarBook,
              state: consult.status == .pending ? "running" : "idle",
              size: 28
            )
            Text(name)
              .fleetFont(.caption1, weight: .bold)
              .foregroundStyle(FleetPalette.text)
              .lineLimit(1)
            Spacer(minLength: 0)
          }

          switch consult.status {
          case .pending:
            HStack(spacing: 6) {
              ProgressView().controlSize(.mini).tint(accent)
              Text(strings.planConsultPending)
                .fleetFont(.caption1)
                .foregroundStyle(FleetPalette.secondary)
            }
          case .failed:
            HStack(spacing: 6) {
              Image(systemName: "exclamationmark.circle.fill")
                .font(.system(size: 12))
                .foregroundStyle(FleetPalette.coral)
              Text(strings.planConsultFailed)
                .fleetFont(.caption1)
                .foregroundStyle(FleetPalette.coral)
            }
          case .answered:
            let rows: [(String, String)] = [
              (strings.planConsultApproach, consult.approach?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""),
              (strings.planConsultFallback, consult.fallback?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""),
              (strings.planConsultCheck, consult.check?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""),
            ].filter { !$0.1.isEmpty }

            if rows.isEmpty {
              Text(consult.question)
                .fleetFont(.caption1)
                .foregroundStyle(FleetPalette.secondary)
                .fixedSize(horizontal: false, vertical: true)
            } else {
              VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                  HStack(alignment: .top, spacing: 8) {
                    Text(row.0)
                      .fleetFont(.caption2, weight: .bold)
                      .foregroundStyle(accent)
                      .frame(minWidth: 44, alignment: .leading)
                      .fixedSize(horizontal: true, vertical: false)
                    Text(row.1)
                      .fleetFont(.caption1)
                      .foregroundStyle(FleetPalette.text)
                      .fixedSize(horizontal: false, vertical: true)
                      .frame(maxWidth: .infinity, alignment: .leading)
                  }
                }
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
        .accessibilityIdentifier("admiralPlanConsultCard_\(consult.commodoreId)")
      }
    }
  }

  // MARK: - Proposal Options Section (First Marked Recommended, Tap Opens Preview Sheet)

  private func proposalOptionsSection(_ proposal: AdmiralPlanProposal, accent: Color) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(strings.planProposalsHeading)
        .fleetFont(.caption1, weight: .bold)
        .foregroundStyle(FleetPalette.secondary)

      ForEach(Array(proposal.options.enumerated()), id: \.element.id) { index, option in
        let isRecommended = index == 0
        Button {
          editorState.view?.resignFirstResponder()
          MobileHomeHaptics.selection()
          activeSheet = .proposalPreview(
            proposalId: proposal.id,
            option: option,
            isRecommended: isRecommended,
            seenRev: plan.rev
          )
        } label: {
          HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 5) {
              if isRecommended {
                Text(strings.planRecommendedPrefix.trimmingCharacters(in: .whitespaces))
                  .fleetFont(.caption2, weight: .bold)
                  .foregroundStyle(accent)
                  .padding(.horizontal, 7)
                  .padding(.vertical, 2)
                  .background(accent.opacity(0.16), in: Capsule())
              }
              Text(option.label)
                .fleetFont(.subheadline, weight: .semibold)
                .foregroundStyle(FleetPalette.text)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
              if let detail = option.detail?.trimmingCharacters(in: .whitespacesAndNewlines),
                 !detail.isEmpty {
                Text(detail)
                  .fleetFont(.caption1)
                  .foregroundStyle(FleetPalette.secondary)
                  .multilineTextAlignment(.leading)
                  .fixedSize(horizontal: false, vertical: true)
              }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            Image(systemName: "chevron.right")
              .font(.system(size: 12, weight: .semibold))
              .foregroundStyle(isRecommended ? accent : FleetPalette.tertiary)
              .padding(.top, 4)
          }
          .padding(12)
          .background(
            isRecommended ? accent.opacity(0.08) : FleetPalette.panel,
            in: RoundedRectangle(cornerRadius: 14, style: .continuous)
          )
          .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
              .strokeBorder(isRecommended ? accent.opacity(0.45) : MobileHomePalette.hairline, lineWidth: 1)
          )
        }
        .buttonStyle(MobileHomePressScaleStyle())
        .accessibilityIdentifier("admiralPlanOption_\(option.id)")
      }
    }
    .accessibilityIdentifier("admiralPlanProposalsSection")
  }

  // MARK: - Bottom Fixed Dock (Voice-Edit Composer + Single Primary Launch CTA)

  private func bottomDock(accent: Color, showPinnedLaunch: Bool) -> some View {
    let taskforces = store.state?.taskforces ?? []

    return VStack(alignment: .leading, spacing: 8) {
      AdmiralPlanReferenceDeck(
        editor: editorState,
        store: store,
        document: draft.document,
        avatarBook: avatarBook,
        strings: strings
      )
      .padding(.horizontal, 12)

      AttachmentDraftStripView(store: attachmentStore)

      HStack(alignment: .bottom, spacing: 8) {
        AttachmentPickerButton(store: attachmentStore, isEnabled: !store.sending)

        ZStack(alignment: .leading) {
          if draft.document.text.isEmpty {
            Text(strings.composerPlaceholderStage)
              .fleetFont(.body)
              .foregroundStyle(FleetPalette.tertiary)
              .allowsHitTesting(false)
          }
          ReferenceTextView(
            document: $draft.document,
            state: editorState,
            candidates: referenceCandidates,
            avatar: { candidateId in
              let ref = referenceCandidates.first(where: { $0.id == candidateId })?.reference
              return AnyView(planReferenceAvatar(ref, taskforces: taskforces, size: 16))
            },
            fontSize: fontScale.scaledSize(16),
            foreground: UIColor(FleetPalette.text),
            identifier: "admiralPlanComposerInput",
            label: strings.composerAria,
            onSend: {
              if canSend { submitPlanMessage() }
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
          .accessibilityIdentifier("admiralPlanStopButton")
        } else {
          Button(action: submitPlanMessage) {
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
          .accessibilityIdentifier("admiralPlanSendButton")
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

      // Single primary action at bottom: hidden completely when keyboard is open or compact height obscures roster (E1/E2)
      if showPinnedLaunch {
        launchButton(accent: accent)
          .padding(.horizontal, 12)
      }
    }
    .padding(.top, 6)
    .padding(.bottom, 8)
    .background(FleetPalette.canvas)
    .overlay(alignment: .top) {
      Rectangle().fill(MobileHomePalette.hairline).frame(height: 1)
    }
  }

  private func launchButton(accent: Color) -> some View {
    Button {
      editorState.view?.resignFirstResponder()
      MobileHomeHaptics.selection()
      activeSheet = .launchConfirm(seenRev: plan.rev)
    } label: {
      HStack(spacing: 8) {
        Image(systemName: "paperplane.fill")
          .font(.system(size: 14, weight: .bold))
        Text(strings.planLaunchButton)
          .fleetFont(.subheadline, weight: .bold)
      }
      .foregroundStyle(FleetPalette.inverse)
      .frame(maxWidth: .infinity)
      .padding(.vertical, 13)
      .background(accent, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
    .buttonStyle(MobileHomePressScaleStyle())
    .disabled(store.launchingPlan || plan.ships.isEmpty || editorState.isFocused)
    .accessibilityIdentifier("admiralPlanLaunchButton")
  }

  @ViewBuilder
  private func planReferenceAvatar(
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

  private func submitPlanMessage() {
    let finalized = editorState.finalizeForSend() ?? draft.document
    let outgoing = finalized.outgoing()
    guard !outgoing.text.isEmpty else { return }
    draft.document = finalized
    let attachmentIds = attachmentStore.uploadedIds
    editorState.view?.resignFirstResponder()
    Task {
      let ok = await store.sendMessage(
        text: outgoing.text,
        references: outgoing.references,
        attachmentIds: attachmentIds,
        plan: true
      )
      if ok {
        draft.clearSent(finalized, attachmentIds: attachmentIds)
      }
    }
  }
}

// MARK: - `@` Reference Deck for Planning Composer

private struct AdmiralPlanReferenceDeck: View {
  @ObservedObject var editor: ReferenceEditorState
  @ObservedObject var store: AdmiralStore
  let document: ComposerDocument
  let avatarBook: [String: MongleLook]
  let strings: AdmiralStrings

  var body: some View {
    if let token = editor.token, !token.isCommand {
      let sections = referenceSections(token.query).filter { !$0.items.isEmpty }
      if !sections.isEmpty {
        ComposerDeckView(sections: sections, maxHeight: 180)
          .accessibilityIdentifier("admiralPlanReferenceDeck")
      }
    }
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
          id: "admiralPlanRef:\(cRef.key)",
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
            id: "admiralPlanRef:\(oRef.key)",
            label: obj.title,
            detail: obj.missionsTotal > 0 ? strings.missionProgress(done: obj.missionsDone, total: obj.missionsTotal) : nil,
            value: taken.contains(oRef.key) ? strings.deckTaken : nil,
            indented: true,
            enabled: document.canInsert(oRef),
            isSwarm: ObjectiveExecutionMode.isSwarm(obj.executionMode),
            swarmReferenceId: obj.executionMode == nil ? obj.objectiveId : nil,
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
            editor.select(ComposerCandidate(oRef, title: obj.title, executionMode: obj.executionMode))
          }
        )
      }
    }

    let tfItems: [ComposerDeckItem] = taskforces
      .filter { matches($0.name, $0.topic) }
      .map { tf in
        let ref = ComposerReference.taskforce(tf.taskforceId)
        return ComposerDeckItem(
          id: "admiralPlanRef:\(ref.key)",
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
}
