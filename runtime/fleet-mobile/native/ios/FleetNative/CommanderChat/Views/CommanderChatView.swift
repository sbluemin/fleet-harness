import SwiftUI

/// Root SwiftUI screen for Objective Commander Chat + Mission Graph Dock + Group Composer.
/// Session lifecycle, foreground activation, and board updates are owned by the host container;
/// this view projects `model` state, enforces layer closing order (overlay -> participant ledger -> root),
/// and prevents stale account/session content from remaining visible when unavailable.
struct CommanderChatView: View {
  @ObservedObject var model: CommanderChatModel
  let objective: ObjectiveItem
  let onBack: () -> Void
  let onDetail: (String?) -> Void
  let avatarBook: [String: MongleLook]
  let canSend: Bool
  let inspecting: Bool
  let onArchiveRoot: (() -> Void)?

  @Environment(\.locale) private var locale
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @Environment(\.fleetFontScale) private var fleetFontScale
  @AccessibilityFocusState private var focusedMissionId: String?

  @State private var showParticipantsSheet = false
  @State private var selectedDelegation: CommanderChatDelegationItem?
  @State private var showRecipientPicker = false
  @State private var isAtBottom = true
  @State private var viewportHeight: CGFloat = 0
  @State private var restoringRow: (id: String, offset: CGFloat)?
  @State private var activeLedgerKey: CommanderLedgerKey?
  @State private var pendingRestoreKey: CommanderLedgerKey?
  @State private var lastSavedAnchor: CommanderChatReadingAnchor?
  @State private var lastTailId: String?
  @State private var lastOpenedMissionId: String?
  @State private var lastObjectiveId: String = ""

  private static let bottomAnchorId = "__commander_chat_bottom__"
  private static let bottomThreshold: CGFloat = 32.0
  private static let scrollSpaceName = "commanderChatScrollSpace"

  init(
    model: CommanderChatModel,
    objective: ObjectiveItem,
    onBack: @escaping () -> Void,
    onDetail: @escaping (String?) -> Void,
    avatarBook: [String: MongleLook] = [:],
    canSend: Bool = true,
    inspecting: Bool = false,
    onArchiveRoot: (() -> Void)? = nil
  ) {
    self.inspecting = inspecting
    self.model = model
    self.objective = objective
    self.onBack = onBack
    self.onDetail = onDetail
    self.avatarBook = avatarBook
    self.canSend = canSend
    self.onArchiveRoot = onArchiveRoot
  }

  private var strings: CommanderChatStrings {
    CommanderChatStrings.resolved(from: locale)
  }

  private var activeObjective: ObjectiveItem {
    model.objective
  }

  private var participantsById: [String: CommanderChatParticipant] {
    Dictionary(model.participants.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
  }

  private var activeParticipant: CommanderChatParticipant? {
    guard case let .participant(id) = model.scope else { return nil }
    return participantsById[id]
  }

  private var currentLedgerKey: CommanderLedgerKey {
    CommanderLedgerKey(objectiveId: activeObjective.id, scope: model.scope)
  }

  private var shouldShowMissionDock: Bool {
    !model.isSessionUnavailable && (!model.missionNodes.isEmpty || activeObjective.planning)
  }

  var body: some View {
    GeometryReader { proxy in
      // Full bleed (6272638ac commander-flow): the ledger runs behind the floating
      // top chrome up through the status bar and down behind the mission/composer dock.
      Group {
        if model.isSessionUnavailable {
          unavailableBarrier
        } else {
          timelineSection
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .mobileHomeFloatingHeader(veil: CommanderChatPalette.canvas) { topChrome }
      .mobileHomeFloatingDock(veil: CommanderChatPalette.canvas) {
        if !model.isSessionUnavailable {
          VStack(spacing: 0) {
            if shouldShowMissionDock {
              CommanderMissionDockView(
                objectiveId: activeObjective.id,
                planning: activeObjective.planning,
                objectiveDone: activeObjective.isDone,
                awaitingReview: activeObjective.awaitingReview,
                nodes: model.missionNodes,
                participantsById: participantsById,
                availableHeight: max(220, proxy.size.height - 140),
                strings: strings,
                avatarBook: avatarBook,
                focusedMissionId: $focusedMissionId,
                onSelectMission: { missionId in
                  lastOpenedMissionId = missionId
                  onDetail(missionId)
                }
              )
              .id(activeObjective.id)
            }

            CommanderChatComposerView(
              model: model,
              objective: activeObjective,
              canSend: canSend,
              strings: strings,
              showRecipientPicker: $showRecipientPicker
            )
          }
        }
      }
      .background(CommanderChatPalette.canvas.ignoresSafeArea())
    }
    .onChange(of: activeObjective.id, initial: true) { _, newId in
      if lastObjectiveId != newId {
        lastObjectiveId = newId
        resetTransientOverlays()
        lastOpenedMissionId = nil
      }
    }
    .onChange(of: model.isSessionUnavailable) { _, unavailable in
      if unavailable {
        resetTransientOverlays()
      }
    }
    .onChange(of: inspecting) { _, visible in
      if !visible { restoreFocusAfterDetailReturn() }
    }
    .sheet(isPresented: $showParticipantsSheet) {
      participantsSheet
    }
    .sheet(item: delegationBinding) { wrapper in
      delegationDetailSheet(wrapper.item)
    }
    .accessibilityAction(.escape) {
      handleBackAction()
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("commanderChatRoot")
  }

  // MARK: - Layer Closing Order (Overlay -> Participant Ledger -> Root)

  private func handleBackAction() {
    if selectedDelegation != nil {
      selectedDelegation = nil
      return
    }
    if showParticipantsSheet {
      showParticipantsSheet = false
      return
    }
    if showRecipientPicker {
      withAnimation(CommanderChatMotion.standardTransition(reduceMotion: reduceMotion)) {
        showRecipientPicker = false
      }
      return
    }
    if case .participant = model.scope {
      model.selectScope(.group)
      return
    }
    onBack()
  }

  private func resetTransientOverlays() {
    selectedDelegation = nil
    showParticipantsSheet = false
    showRecipientPicker = false
  }

  private func restoreFocusAfterDetailReturn() {
    guard let missionId = lastOpenedMissionId,
          model.missionNodes.contains(where: { $0.id == missionId }) else {
      lastOpenedMissionId = nil
      return
    }
    DispatchQueue.main.async {
      focusedMissionId = missionId
    }
  }

  // MARK: - Top Floating Chrome

  private var topChrome: some View {
    let isParticipantLedger: Bool = {
      if case .participant = model.scope { return true }
      return false
    }()
    let headerAvatarId = activeParticipant?.id ?? activeObjective.id
    let headerRole = activeParticipant?.speaker.kind == .member ? "member" : "commander"
    let headerAvatarState: String = {
      if let p = activeParticipant {
        return CommanderChatAvatar.avatarState(for: p.activity, isFailed: p.isFailed)
      }
      if let cmd = participantsById[activeObjective.id] {
        return CommanderChatAvatar.avatarState(for: cmd.activity, isFailed: cmd.isFailed)
      }
      return activeObjective.avatarStateName
    }()

    return HStack(spacing: 10) {
      Button(action: handleBackAction) {
        Group {
          if isParticipantLedger {
            Image(systemName: "chevron.left")
              .font(.system(size: 16, weight: .semibold))
          } else {
            Image(systemName: "chevron.left")
              .font(.system(size: 16, weight: .semibold))
          }
        }
        .foregroundStyle(.primary)
        .frame(width: 40, height: 40)
        .background(CommanderChatPalette.elevatedSurface, in: Circle())
        .overlay(Circle().strokeBorder(CommanderChatPalette.hairline, lineWidth: 1))
        .shadow(color: CommanderChatPalette.floatingShadow, radius: 6, x: 0, y: 2)
      }
      .buttonStyle(.plain)
      .accessibilityLabel(isParticipantLedger ? strings.backToGroup : strings.backToOrigin)
      .accessibilityIdentifier("commanderChatBackButton")

      Spacer(minLength: 4)

      Button {
        guard !model.isSessionUnavailable else { return }
        onDetail(nil)
      } label: {
        VStack(spacing: 3) {
          MongleAvatarView(
            input: CommanderChatAvatar.input(
              objectiveId: headerAvatarId,
              role: headerRole,
              state: headerAvatarState,
              size: 30,
              avatarBook: avatarBook
            )
          )

          HStack(spacing: 5) {
            Text(activeParticipant?.speaker.name ?? activeObjective.title)
              .fleetFont(.subheadline, weight: .semibold)
              .foregroundStyle(.primary)
              .lineLimit(1)
              .truncationMode(.tail)

            Circle()
              .fill(headerStatusDotColor)
              .frame(width: 7, height: 7)
              .accessibilityHidden(true)
          }
          .padding(.horizontal, 12)
          .padding(.vertical, 5)
          .background(CommanderChatPalette.elevatedSurface, in: Capsule())
          .overlay(Capsule().strokeBorder(CommanderChatPalette.hairline, lineWidth: 1))
          .shadow(color: CommanderChatPalette.floatingShadow, radius: 6, x: 0, y: 2)
        }
      }
      .buttonStyle(.plain)
      .accessibilityLabel("\(activeObjective.title), \(strings.openObjectiveInfo)")
      .accessibilityIdentifier("commanderChatTitlePill")

      Spacer(minLength: 4)

      HStack(spacing: 8) {
        if !model.isSessionUnavailable && !isParticipantLedger, let onArchiveRoot {
          Menu {
            Button(action: onArchiveRoot) {
              Label(strings.isKorean ? "보관" : "Archive", systemImage: "archivebox")
            }
          } label: {
            Image(systemName: "ellipsis")
              .font(.system(size: 15, weight: .medium))
              .foregroundStyle(.primary)
              .frame(width: 40, height: 40)
              .background(CommanderChatPalette.elevatedSurface, in: Circle())
              .overlay(Circle().strokeBorder(CommanderChatPalette.hairline, lineWidth: 1))
              .shadow(color: CommanderChatPalette.floatingShadow, radius: 6, x: 0, y: 2)
          }
          .accessibilityLabel(strings.isKorean ? "작업 메뉴" : "Objective menu")
          .accessibilityIdentifier("commanderChatOverflowMenu")
        }

        Button {
          guard !model.isSessionUnavailable else { return }
          showParticipantsSheet = true
        } label: {
          Image(systemName: "person.2")
            .font(.system(size: 15, weight: .medium))
            .foregroundStyle(.primary)
            .frame(width: 40, height: 40)
            .background(CommanderChatPalette.elevatedSurface, in: Circle())
            .overlay(Circle().strokeBorder(CommanderChatPalette.hairline, lineWidth: 1))
            .shadow(color: CommanderChatPalette.floatingShadow, radius: 6, x: 0, y: 2)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(strings.openParticipants)
        .accessibilityIdentifier("commanderChatParticipantsButton")
      }
    }
    .padding(.horizontal, 14)
    .padding(.top, 6)
    .padding(.bottom, 8)
  }

  private var headerStatusDotColor: Color {
    if !model.workingSpeakers.isEmpty { return CommanderChatPalette.accentLive }
    if activeObjective.awaitingReview { return CommanderChatPalette.accentAwait }
    if activeObjective.isDone { return CommanderChatPalette.accentDone }
    return CommanderChatPalette.accentLive.opacity(0.65)
  }

  // MARK: - Timeline Section

  private var timelineSection: some View {
    let ledgerKey = currentLedgerKey
    return ScrollViewReader { proxy in
      ZStack(alignment: .bottomTrailing) {
        GeometryReader { viewportGeo in
          ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
              if model.isTruncated {
                noticeBanner(strings.truncatedBanner, icon: "ellipsis.circle", tint: .secondary)
                  .accessibilityIdentifier("commanderTruncatedBanner")
              }

              if let cliFailure = model.cliFailure {
                let msg = model.cliFailurePrompt ?? (cliFailure == .missing ? strings.cliMissingBanner : strings.cliSignedOutBanner)
                noticeBanner(msg, icon: "exclamationmark.triangle.fill", tint: CommanderChatPalette.accentError)
                  .accessibilityIdentifier("commanderCliFailureBanner")
              }

              if model.isLoading && model.ledgerEntries.isEmpty {
                HStack(spacing: 8) {
                  ProgressView().controlSize(.small)
                  Text(strings.loadingConversation)
                    .fleetFont(.subheadline)
                    .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 32)
              } else if model.ledgerEntries.isEmpty {
                let emptyText = activeParticipant.map {
                  strings.emptyParticipantConversation(name: $0.speaker.name)
                } ?? strings.emptyGroupConversation
                Text(emptyText)
                  .fleetFont(.subheadline)
                  .foregroundStyle(.secondary)
                  .multilineTextAlignment(.center)
                  .frame(maxWidth: .infinity)
                  .padding(.horizontal, 24)
                  .padding(.vertical, 36)
              } else {
                ForEach(model.ledgerEntries) { entry in
                  timelineRow(entry)
                    .id(entry.id)
                    .background(
                      GeometryReader { rowGeo in
                        Color.clear.preference(
                          key: CommanderVisibleRowPreferenceKey.self,
                          value: CommanderVisibleRowSnapshot(
                            ledgerKey: ledgerKey,
                            frames: [entry.id: rowGeo.frame(in: .named(Self.scrollSpaceName))]
                          )
                        )
                      }
                    )
                }
              }

              if !model.workingSpeakers.isEmpty {
                HStack(spacing: 6) {
                  ProgressView().controlSize(.mini)
                  Text(strings.workingSummary(names: model.workingSpeakers.map(\.name)))
                    .fleetFont(.caption1)
                    .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 16)
                .padding(.top, 4)
                .accessibilityIdentifier("commanderWorkingIndicator")
              }

              Color.clear
                .frame(height: 1)
                .id(Self.bottomAnchorId)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
          }
          .scrollDismissesKeyboard(.interactively)
          .simultaneousGesture(DragGesture(minimumDistance: 1).onChanged { drag in
            if abs(drag.translation.height) > abs(drag.translation.width) {
              restoringRow = nil
              pendingRestoreKey = nil
            }
          })
          .onAppear {
            viewportHeight = viewportGeo.size.height
            beginLedgerRestore(for: ledgerKey, proxy: proxy)
          }
          .onChange(of: viewportGeo.size.height) { _, newHeight in
            guard abs(viewportHeight - newHeight) > 0.5 else { return }
            viewportHeight = newHeight
            handleViewportHeightChange(proxy: proxy)
          }
          .onChange(of: ledgerKey) { _, newKey in
            beginLedgerRestore(for: newKey, proxy: proxy)
          }
          .onChange(of: model.isLoading) { _, _ in
            attemptPendingRestore(proxy: proxy)
          }
          .onChange(of: model.ledgerEntries.map(\.id)) { _, ids in
            handleEntriesChanged(ids: ids, proxy: proxy)
          }
          .onPreferenceChange(CommanderVisibleRowPreferenceKey.self) { snapshot in
            handleScroll(snapshot, proxy: proxy)
          }
        }
        // The scroll view runs behind the floating chrome and dock (full bleed), so
        // row frames are measured against this reader: the band between them.
        .coordinateSpace(name: Self.scrollSpaceName)

        if !isAtBottom && !model.ledgerEntries.isEmpty {
          Button {
            pendingRestoreKey = nil
            isAtBottom = true
            restoringRow = (Self.bottomAnchorId, 0)
            saveAnchorIfChanged(.bottom)
            scrollToBottom(proxy: proxy, animated: !reduceMotion)
          } label: {
            Image(systemName: "arrow.down")
              .font(.system(size: 14, weight: .semibold))
              .foregroundStyle(.primary)
              .frame(width: 36, height: 36)
              .background(CommanderChatPalette.elevatedSurface, in: Circle())
              .overlay(Circle().strokeBorder(CommanderChatPalette.hairline, lineWidth: 1))
              .shadow(color: CommanderChatPalette.floatingShadow, radius: 5, x: 0, y: 2)
          }
          .buttonStyle(.plain)
          .padding(.trailing, 14)
          .padding(.bottom, 10)
          .accessibilityLabel(strings.jumpToBottom)
          .accessibilityIdentifier("commanderJumpToBottom")
        }
      }
    }
  }

  private func beginLedgerRestore(for key: CommanderLedgerKey, proxy: ScrollViewProxy) {
    activeLedgerKey = key
    pendingRestoreKey = key
    restoringRow = nil
    lastSavedAnchor = nil
    lastTailId = model.ledgerEntries.last?.id
    attemptPendingRestore(proxy: proxy)
  }

  private func attemptPendingRestore(proxy: ScrollViewProxy) {
    guard pendingRestoreKey == currentLedgerKey, !model.isSessionUnavailable else { return }
    let entries = model.ledgerEntries
    let saved = model.readingAnchor()

    if let saved, !saved.isAtBottom, let itemId = saved.anchorItemId {
      if entries.contains(where: { $0.id == itemId }) {
        pendingRestoreKey = nil
        isAtBottom = false
        restoringRow = abs(saved.offsetPt) > 1 ? (itemId, saved.offsetPt) : nil
        lastSavedAnchor = saved
        lastTailId = entries.last?.id
        proxy.scrollTo(itemId, anchor: .top)
        return
      }
      // Wait for replay/history load to finish before falling back to bottom.
      if model.isLoading { return }
    } else if model.isLoading {
      // No saved non-bottom anchor: keep pinning to bottom across replay batches without
      // letting initial layout measurements overwrite the anchor with the first row.
      isAtBottom = true
      lastTailId = entries.last?.id
      if !entries.isEmpty {
        restoringRow = (Self.bottomAnchorId, 0)
        scrollToBottom(proxy: proxy, animated: false)
      }
      return
    }

    pendingRestoreKey = nil
    isAtBottom = true
    lastTailId = entries.last?.id
    if !entries.isEmpty {
      restoringRow = (Self.bottomAnchorId, 0)
      scrollToBottom(proxy: proxy, animated: false)
      DispatchQueue.main.async {
        guard activeLedgerKey == currentLedgerKey,
              restoringRow?.id == Self.bottomAnchorId,
              !model.ledgerEntries.isEmpty else { return }
        scrollToBottom(proxy: proxy, animated: false)
      }
    } else {
      restoringRow = nil
    }
  }

  private func handleEntriesChanged(ids: [String], proxy: ScrollViewProxy) {
    if pendingRestoreKey == currentLedgerKey {
      attemptPendingRestore(proxy: proxy)
      return
    }
    let newTail = ids.last
    defer { lastTailId = newTail }
    if newTail != nil && newTail != lastTailId && isAtBottom {
      restoringRow = (Self.bottomAnchorId, 0)
      scrollToBottom(proxy: proxy, animated: !reduceMotion)
    }
  }

  private func handleViewportHeightChange(proxy: ScrollViewProxy) {
    guard !model.isSessionUnavailable, !model.ledgerEntries.isEmpty else { return }
    if pendingRestoreKey == currentLedgerKey {
      attemptPendingRestore(proxy: proxy)
      return
    }
    if isAtBottom {
      restoringRow = (Self.bottomAnchorId, 0)
      proxy.scrollTo(Self.bottomAnchorId, anchor: .bottom)
    } else if let saved = lastSavedAnchor ?? model.readingAnchor(),
              !saved.isAtBottom,
              let itemId = saved.anchorItemId,
              model.ledgerEntries.contains(where: { $0.id == itemId }) {
      restoringRow = abs(saved.offsetPt) > 1 ? (itemId, saved.offsetPt) : nil
      proxy.scrollTo(itemId, anchor: .top)
    }
  }

  private func handleScroll(_ snapshot: CommanderVisibleRowSnapshot, proxy: ScrollViewProxy) {
    // Drop stale preference updates from a previous objective or participant ledger.
    guard snapshot.ledgerKey == currentLedgerKey,
          activeLedgerKey == currentLedgerKey,
          pendingRestoreKey == nil,
          !model.isSessionUnavailable,
          viewportHeight > 0,
          let last = model.ledgerEntries.last,
          !snapshot.frames.isEmpty else { return }

    if let target = restoringRow {
      if target.id == Self.bottomAnchorId {
        if let bottom = snapshot.frames[last.id], bottom.maxY - viewportHeight <= Self.bottomThreshold {
          restoringRow = nil
          if !isAtBottom { isAtBottom = true }
          saveAnchorIfChanged(.bottom)
        } else if target.offset < 3 {
          restoringRow = (Self.bottomAnchorId, target.offset + 1)
          proxy.scrollTo(Self.bottomAnchorId, anchor: .bottom)
        } else {
          restoringRow = nil
        }
        return
      }
      guard let frame = snapshot.frames[target.id] else { return }
      restoringRow = nil
      let space = viewportHeight - frame.height
      if abs(space) > 1, abs(frame.minY - target.offset) > 1 {
        proxy.scrollTo(target.id, anchor: UnitPoint(x: 0.5, y: target.offset / space))
        return
      }
    }

    // LazyVStack drops off-screen rows; only treat as bottom when the last row is measured near the bottom.
    if let bottom = snapshot.frames[last.id], bottom.maxY - viewportHeight <= Self.bottomThreshold {
      if !isAtBottom { isAtBottom = true }
      saveAnchorIfChanged(.bottom)
      return
    }

    let topCandidate = snapshot.frames
      .filter { $0.value.maxY > 4 && $0.value.minY < viewportHeight }
      .min { $0.value.minY < $1.value.minY }

    if let (topId, frame) = topCandidate,
       model.ledgerEntries.contains(where: { $0.id == topId }) {
      if isAtBottom { isAtBottom = false }
      saveAnchorIfChanged(
        CommanderChatReadingAnchor(anchorItemId: topId, offsetPt: frame.minY, isAtBottom: false)
      )
    }
  }

  private func saveAnchorIfChanged(_ anchor: CommanderChatReadingAnchor) {
    if let previous = lastSavedAnchor,
       previous.isAtBottom == anchor.isAtBottom,
       previous.anchorItemId == anchor.anchorItemId,
       abs(previous.offsetPt - anchor.offsetPt) <= 1.0 {
      return
    }
    lastSavedAnchor = anchor
    model.saveReadingAnchor(anchor)
  }

  private func scrollToBottom(proxy: ScrollViewProxy, animated: Bool) {
    if animated {
      withAnimation(.easeOut(duration: 0.20)) {
        proxy.scrollTo(Self.bottomAnchorId, anchor: .bottom)
      }
    } else {
      proxy.scrollTo(Self.bottomAnchorId, anchor: .bottom)
    }
  }

  // MARK: - Timeline Entry Rows

  @ViewBuilder
  private func timelineRow(_ entry: CommanderChatTimelineEntry) -> some View {
    switch entry.kind {
    case let .message(item):
      messageRow(item, at: entry.at)
    case let .delegation(item):
      delegationRow(item, at: entry.at)
    case let .pluginNotice(item):
      systemEventRow(title: item.recipient.name, body: strings.pluginNotice(item), at: entry.at, icon: "info.circle")
    case let .boardAction(item):
      let label = strings.boardAction(item.actionKind, count: item.count)
      let detail = item.text.isEmpty ? label : "\(label) · \(item.text)"
      systemEventRow(title: item.speaker.name, body: detail, at: entry.at, icon: "checklist")
    case let .membership(item):
      let status = item.joined ? strings.memberJoined : strings.memberLeft
      systemEventRow(title: item.speaker.name, body: status, at: entry.at, icon: item.joined ? "person.badge.plus" : "person.badge.minus")
    case let .decisionAnswer(item):
      let answer = item.declined ? strings.decisionDeclined : item.answerText
      let header = item.questionHeader ?? strings.decisionTitle
      systemEventRow(title: "\(item.speaker.name) · \(header)", body: "\(item.questionText)\n→ \(answer)", at: entry.at, icon: "checkmark.seal")
    case let .consultation(item):
      let label = item.isReply ? strings.consultationReplyTitle : strings.consultationTitle
      systemEventRow(title: "\(item.speaker.name) → \(item.recipient.name) · \(label)", body: item.text, at: entry.at, icon: "bubble.left.and.bubble.right")
    case let .sessionError(item):
      noticeBanner("\(item.speaker.name) · \(strings.sessionError)", icon: "exclamationmark.octagon.fill", tint: CommanderChatPalette.accentError)
    }
  }

  /// Web group RootConversation + objectiveOpenUIPort: replies go to the speaker through the
  /// composer's send path, drafts fill the composer, and `@Open` takes a mission of this
  /// objective (or the objective itself). Other objectives have no route here and stay inert.
  private func openUIPorts(replyingTo speakerKind: CommanderChatSpeakerKind) -> OpenUIPorts {
    let model = model
    let objectiveId = activeObjective.id
    let missions = activeObjective.missions
    let detail = onDetail
    let canOpen: (String) -> Bool = { raw in
      !model.isSessionUnavailable
        && ConversationOpenUIRouting.commanderAccepts(raw, objectiveId: objectiveId, missionCount: missions.count)
    }
    return OpenUIPorts(
      send: model.canSendOpenUIReply(to: speakerKind)
        ? { text in Task { await model.sendOpenUIReply(text, speakerKind: speakerKind) } }
        : nil,
      draft: model.canFillOpenUIDraft ? { model.fillOpenUIDraft($0) } : nil,
      canOpen: canOpen,
      open: { raw in
        guard canOpen(raw) else { return }
        switch ConversationOpenUITarget.parse(raw) {
        case .mission(let number):
          let missionId = missions[number - 1].id
          lastOpenedMissionId = missionId
          detail(missionId)
        case .objective:
          detail(nil)
        case .commodore, nil:
          break
        }
      }
    )
  }

  private func messageText(_ text: String, isHuman: Bool) -> some View {
    Text(text)
      .fleetFont(.body)
      .foregroundStyle(isHuman ? CommanderChatPalette.humanBubbleInk : .primary)
      .textSelection(.enabled)
      .fixedSize(horizontal: false, vertical: true)
  }

  private func messageRow(_ item: CommanderChatMessageItem, at: Double?) -> some View {
    let isHuman = item.speaker.kind == .human
    return VStack(alignment: isHuman ? .trailing : .leading, spacing: 4) {
      if !isHuman {
        HStack(spacing: 6) {
          if let speakerObjId = item.speaker.objectiveId {
            MongleAvatarView(
              input: CommanderChatAvatar.input(
                objectiveId: speakerObjId,
                role: item.speaker.kind == .member ? "member" : (item.speaker.kind == .commodore ? "commodore" : "commander"),
                state: "idle",
                size: 18,
                avatarBook: avatarBook
              )
            )
          }

          Text(item.speaker.name)
            .fleetFont(.caption1, weight: .semibold)
            .foregroundStyle(CommanderChatPalette.accentIndigo)

          if let recipient = item.recipient {
            Text("→ \(recipient.name)")
              .fleetFont(.caption1)
              .foregroundStyle(.secondary)
          }

          if let via = item.via {
            Text(strings.viaLabel(via))
              .fleetFont(.caption2, weight: .medium)
              .foregroundStyle(.secondary)
              .padding(.horizontal, 6)
              .padding(.vertical, 1)
              .background(CommanderChatPalette.incomingBubble, in: Capsule())
          }

          if item.isCopied {
            Text(strings.copiedBadge)
              .fleetFont(.caption2)
              .foregroundStyle(.secondary)
          }

          if let at {
            Text(strings.clockTime(ms: at))
              .fleetFont(.caption2)
              .monospacedDigit()
              .foregroundStyle(.secondary)
          }
        }
      }

      VStack(alignment: .leading, spacing: 4) {
        // OpenUI renders only for the AI commodore/commander; people and members stay plain.
        if item.speaker.kind == .commander || item.speaker.kind == .commodore {
          // 사령관 대화와 같은 공통 마크다운 렌더러(제목·목록·표·코드·OpenUI)를 쓴다.
          FleetMessageBodyView(
            raw: item.text, isStreaming: item.isStreaming, openui: true, isKorean: strings.isKorean,
            fontSize: fleetFontScale.preferredFont(for: .body, dynamicTypeSize: dynamicTypeSize).pointSize,
            ports: openUIPorts(replyingTo: item.speaker.kind)
          )
        } else {
          messageText(item.text, isHuman: isHuman)
        }

        if item.isPending || item.isStreaming {
          Text(item.isStreaming ? strings.streamingBadge : strings.pendingBadge)
            .fleetFont(.caption2)
            .foregroundStyle(isHuman ? CommanderChatPalette.humanBubbleInk.opacity(0.8) : .secondary)
        }
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 10)
      .background(
        isHuman ? CommanderChatPalette.humanBubble : CommanderChatPalette.incomingBubble,
        in: RoundedRectangle(cornerRadius: 18, style: .continuous)
      )

      if isHuman {
        HStack(spacing: 5) {
          if item.isCopied {
            Text(strings.copiedBadge)
              .fleetFont(.caption2)
              .foregroundStyle(.secondary)
          }
          if let recipient = item.recipient {
            Text("→ \(recipient.name)")
              .fleetFont(.caption2)
              .foregroundStyle(.secondary)
          }
          if let at {
            Text(strings.clockTime(ms: at))
              .fleetFont(.caption2)
              .monospacedDigit()
              .foregroundStyle(.secondary)
          }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: isHuman ? .trailing : .leading)
  }

  private func delegationRow(_ item: CommanderChatDelegationItem, at: Double?) -> some View {
    let targets = item.recipients.map(\.name).joined(separator: ", ")
    return Button {
      selectedDelegation = item
    } label: {
      VStack(alignment: .leading, spacing: 4) {
        HStack(spacing: 6) {
          Image(systemName: "paperplane.fill")
            .font(.caption2)
            .foregroundStyle(CommanderChatPalette.accentIndigo)
          Text("\(item.sender.name) → \(targets)")
            .fleetFont(.caption1, weight: .semibold)
            .foregroundStyle(.primary)
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
          Spacer(minLength: 4)
          if let at {
            Text(strings.clockTime(ms: at))
              .fleetFont(.caption2)
              .monospacedDigit()
              .foregroundStyle(.secondary)
          }
        }
        Text(item.text)
          .fleetFont(.footnote)
          .foregroundStyle(.secondary)
          .lineLimit(2)
          .multilineTextAlignment(.leading)
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(CommanderChatPalette.dockSurface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 12, style: .continuous)
          .strokeBorder(CommanderChatPalette.hairline, lineWidth: 1)
      )
    }
    .buttonStyle(.plain)
  }

  private func systemEventRow(title: String, body: String, at: Double?, icon: String) -> some View {
    HStack(alignment: .top, spacing: 8) {
      Image(systemName: icon)
        .font(.caption)
        .foregroundStyle(.secondary)
        .padding(.top, 2)
        .accessibilityHidden(true)

      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 6) {
          Text(title)
            .fleetFont(.caption1, weight: .semibold)
            .foregroundStyle(.secondary)
          if let at {
            Text(strings.clockTime(ms: at))
              .fleetFont(.caption2)
              .monospacedDigit()
              .foregroundStyle(.tertiary)
          }
        }
        if !body.isEmpty {
          Text(body)
            .fleetFont(.footnote)
            .foregroundStyle(.primary)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 6)
    .background(CommanderChatPalette.dockSurface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
  }

  private func noticeBanner(_ text: String, icon: String, tint: Color) -> some View {
    HStack(spacing: 8) {
      Image(systemName: icon)
        .font(.footnote)
        .foregroundStyle(tint)
        .accessibilityHidden(true)
      Text(text)
        .fleetFont(.footnote)
        .foregroundStyle(tint == .secondary ? .secondary : tint)
        .fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .background(
      (tint == .secondary ? CommanderChatPalette.dockSurface : tint.opacity(0.10)),
      in: RoundedRectangle(cornerRadius: 10, style: .continuous)
    )
  }

  // MARK: - Unavailable Barrier (Hides Stale Previous Session/Account Content)

  private var unavailableBarrier: some View {
    VStack(spacing: 14) {
      Image(systemName: "exclamationmark.triangle")
        .font(.title2)
        .foregroundStyle(.secondary)
      Text(strings.sessionUnavailableBanner)
        .fleetFont(.subheadline)
        .foregroundStyle(.secondary)
        .multilineTextAlignment(.center)
        .padding(.horizontal, 24)
      Button(strings.backToOrigin, action: onBack)
        .fleetFont(.body)
        .buttonStyle(.borderedProminent)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .accessibilityIdentifier("commanderSessionUnavailableBarrier")
  }

  // MARK: - Participants Sheet & Delegation Detail Sheet

  private var participantsSheet: some View {
    NavigationStack {
      List {
        Section {
          Button {
            model.selectScope(.group)
            showParticipantsSheet = false
          } label: {
            HStack {
              Label(strings.allParticipantsLedger, systemImage: "person.2.fill")
                .fleetFont(.body)
                .foregroundStyle(.primary)
              Spacer()
              if case .group = model.scope {
                Image(systemName: "checkmark")
                  .foregroundStyle(CommanderChatPalette.accentIndigo)
              }
            }
          }
        }

        Section(strings.participantsTitle) {
          ForEach(model.participants) { participant in
            let isSelected = model.scope == .participant(objectiveId: participant.id)
            Button {
              model.selectScope(.participant(objectiveId: participant.id))
              showParticipantsSheet = false
            } label: {
              HStack(spacing: 10) {
                MongleAvatarView(
                  input: CommanderChatAvatar.input(
                    objectiveId: participant.id,
                    role: participant.speaker.kind == .member ? "member" : "commander",
                    state: CommanderChatAvatar.avatarState(for: participant.activity, isFailed: participant.isFailed),
                    size: 26,
                    avatarBook: avatarBook
                  )
                )

                VStack(alignment: .leading, spacing: 2) {
                  Text(participant.speaker.name)
                    .fleetFont(.body, weight: .medium)
                    .foregroundStyle(.primary)
                  Text(participantStatusLabel(participant))
                    .fleetFont(.caption1)
                    .foregroundStyle(participant.isFailed ? CommanderChatPalette.accentError : .secondary)
                }

                Spacer()

                if isSelected {
                  Image(systemName: "checkmark")
                    .foregroundStyle(CommanderChatPalette.accentIndigo)
                }
              }
            }
            .accessibilityIdentifier("commanderParticipantRow_\(participant.id)")
          }
        }
      }
      .navigationTitle(strings.participantsTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.close) { showParticipantsSheet = false }
        }
      }
    }
    .presentationDetents(dynamicTypeSize.isAccessibilitySize ? [.large] : [.medium, .large])
  }

  private func participantStatusLabel(_ participant: CommanderChatParticipant) -> String {
    if participant.isFailed { return strings.failedBadge }
    if participant.isDormant { return strings.dormantBadge }
    switch participant.activity {
    case .running, .background: return strings.runningBadge
    case .awaiting: return strings.awaitingBadge
    default: return participant.isChatActive ? strings.liveBadge : strings.inactiveBadge
    }
  }

  private struct DelegationSheetItem: Identifiable {
    let id: String
    let item: CommanderChatDelegationItem
  }

  private var delegationBinding: Binding<DelegationSheetItem?> {
    Binding(
      get: {
        selectedDelegation.map { item in
          DelegationSheetItem(id: "\(item.sourceObjectiveId)-\(item.turnId ?? item.text)", item: item)
        }
      },
      set: { newValue in
        if newValue == nil { selectedDelegation = nil }
      }
    )
  }

  private func delegationDetailSheet(_ item: CommanderChatDelegationItem) -> some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          Text("\(item.sender.name) → \(item.recipients.map(\.name).joined(separator: ", "))")
            .fleetFont(.subheadline, weight: .semibold)
            .foregroundStyle(CommanderChatPalette.accentIndigo)

          Text(item.text)
            .fleetFont(.body)
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)

          if !item.result.isEmpty {
            Divider()
            Text(item.result)
              .fleetFont(.footnote)
              .foregroundStyle(item.ok == false ? CommanderChatPalette.accentError : .secondary)
              .textSelection(.enabled)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
        .padding()
      }
      .navigationTitle(strings.delegationTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(strings.close) { selectedDelegation = nil }
        }
      }
    }
    .presentationDetents(dynamicTypeSize.isAccessibilitySize ? [.large] : [.medium, .large])
  }
}

// MARK: - Visible Row Measurement & Ledger Guard

private struct CommanderLedgerKey: Equatable {
  let objectiveId: String
  let scope: CommanderChatLedgerScope
}

private struct CommanderVisibleRowSnapshot: Equatable {
  let ledgerKey: CommanderLedgerKey?
  let frames: [String: CGRect]

  static let empty = CommanderVisibleRowSnapshot(ledgerKey: nil, frames: [:])
}

private struct CommanderVisibleRowPreferenceKey: PreferenceKey {
  static var defaultValue: CommanderVisibleRowSnapshot = .empty

  static func reduce(value: inout CommanderVisibleRowSnapshot, nextValue: () -> CommanderVisibleRowSnapshot) {
    let next = nextValue()
    guard let nextKey = next.ledgerKey else { return }
    if value.ledgerKey != nextKey {
      value = next
    } else {
      var merged = value.frames
      merged.merge(next.frames, uniquingKeysWith: { _, latest in latest })
      value = CommanderVisibleRowSnapshot(ledgerKey: nextKey, frames: merged)
    }
  }
}
