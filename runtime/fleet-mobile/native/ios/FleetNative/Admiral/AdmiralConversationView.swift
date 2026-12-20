import SwiftUI
import UIKit

/// Full-bleed native Admiral 1:1 conversation screen with welcome hero, live streaming transcript,
/// Markdown/OpenUI/tool/thinking blocks, image attachments, docked Decision Dock, and Activity/Tools sheets.
struct AdmiralConversationView: View {
  let session: ConsoleSessionHandle
  @ObservedObject var store: AdmiralStore
  let isSplit: Bool
  let onBack: () -> Void
  var onOpenDrawer: (() -> Void)? = nil
  let onOpenCommodore: (String) -> Void
  let onOpenTaskForce: (String) -> Void
  let onOpenObjective: (_ commodoreId: String, _ objectiveId: String) -> Void

  @StateObject private var attachmentStore: AttachmentComposerStore
  @State private var draftText: String = ""
  @State private var isActivitySheetPresented = false
  @State private var isToolsSheetPresented = false
  @State private var isLookSheetPresented = false
  @State private var thoughtIndex: Int = 0
  @State private var expandedThinkingSeqs: Set<Int> = []
  @FocusState private var composerFocused: Bool

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
  @Environment(\.fleetAppLightMotion) private var appLightMotion
  @Environment(\.fleetFontScale) private var fontScale
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  private var reduceMotion: Bool { systemReduceMotion || appLightMotion }
  private var strings: AdmiralStrings { AdmiralStrings() }
  private var scaledMessageSize: CGFloat { fontScale.scaledSize(16) }

  init(
    session: ConsoleSessionHandle,
    store: AdmiralStore,
    isSplit: Bool,
    onBack: @escaping () -> Void,
    onOpenDrawer: (() -> Void)? = nil,
    onOpenCommodore: @escaping (String) -> Void,
    onOpenTaskForce: @escaping (String) -> Void,
    onOpenObjective: @escaping (_ commodoreId: String, _ objectiveId: String) -> Void
  ) {
    self.session = session
    self.store = store
    self.isSplit = isSplit
    self.onBack = onBack
    self.onOpenDrawer = onOpenDrawer
    self.onOpenCommodore = onOpenCommodore
    self.onOpenTaskForce = onOpenTaskForce
    self.onOpenObjective = onOpenObjective
    _attachmentStore = StateObject(
      wrappedValue: AttachmentComposerStore(
        limits: .default,
        transport: session,
        strings: AttachmentStrings()
      )
    )
  }

  private var attentionIsError: Bool {
    store.run.phase == .error || store.star.reason == "admiral_turn_error"
  }

  private var isShowingWelcomeHero: Bool {
    !store.hasVisibleTranscript && !store.loading
  }

  private var openUIPorts: OpenUIPorts {
    OpenUIPorts(
      send: { prompt in
        Task { _ = await store.sendMessage(text: prompt) }
      },
      draft: { prompt in
        draftText = prompt
        composerFocused = true
      },
      canOpen: { raw in
        if raw.hasPrefix("taskforce:") {
          let id = String(raw.dropFirst("taskforce:".count))
          return !id.isEmpty
        }
        switch ConversationOpenUITarget.parse(raw) {
        case .commodore: return true
        case .objective(let id): return resolveOwnerForObjective(id) != nil
        case .mission, nil: return false
        }
      },
      open: { raw in
        if raw.hasPrefix("taskforce:") {
          let id = String(raw.dropFirst("taskforce:".count))
          if !id.isEmpty { onOpenTaskForce(id) }
          return
        }
        switch ConversationOpenUITarget.parse(raw) {
        case .commodore(let id):
          onOpenCommodore(id)
        case .objective(let id):
          if let ownerId = resolveOwnerForObjective(id) {
            onOpenObjective(ownerId, id)
          }
        case .mission, nil:
          break
        }
      }
    )
  }

  private func resolveOwnerForObjective(_ objectiveId: String) -> String? {
    for d in store.state?.delegations ?? [] {
      if let obj = d.allObjectives.first(where: { $0.objectiveId == objectiveId }) {
        return obj.commodoreId ?? (d.commodoreId.isEmpty ? nil : d.commodoreId)
      }
    }
    return nil
  }

  var body: some View {
    VStack(spacing: 0) {
      topHeaderBar

      ZStack {
        if isShowingWelcomeHero {
          welcomeHeroView
        } else {
          transcriptScrollView
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)

      // Docked Open Asks above composer
      AdmiralDecisionDockView(
        store: store,
        style: store.style,
        onOpenCommodore: onOpenCommodore,
        onOpenTaskForce: onOpenTaskForce,
        onOpenObjective: onOpenObjective
      )

      composerDock
    }
    .background(FleetPalette.canvas.ignoresSafeArea())
    .onAppear {
      store.setConversationVisible(true)
    }
    .onDisappear {
      store.setConversationVisible(false)
    }
    .sheet(isPresented: $isActivitySheetPresented) {
      AdmiralActivitySheetView(
        store: store,
        style: store.style,
        onDecideAsk: { delId, askId in
          isActivitySheetPresented = false
          store.focusedAskKey = "\(delId):\(askId)"
        },
        onOpenCommodore: { cid in
          isActivitySheetPresented = false
          onOpenCommodore(cid)
        },
        onOpenTaskForce: { tfId in
          isActivitySheetPresented = false
          onOpenTaskForce(tfId)
        },
        onOpenObjective: { cid, oid in
          isActivitySheetPresented = false
          onOpenObjective(cid, oid)
        },
        onDismiss: { isActivitySheetPresented = false }
      )
      .presentationDetents([.medium, .large])
      .presentationDragIndicator(.visible)
    }
    .sheet(isPresented: $isToolsSheetPresented) {
      AdmiralToolsSheetView(
        store: store,
        style: store.style,
        onDismiss: { isToolsSheetPresented = false }
      )
      .presentationDetents([.medium, .large])
      .presentationDragIndicator(.visible)
    }
    .sheet(isPresented: $isLookSheetPresented) {
      AdmiralLookSheetView(
        store: store,
        onDismiss: { isLookSheetPresented = false }
      )
      .presentationDetents([.large])
      .presentationDragIndicator(.visible)
    }
    .task(id: reduceMotion || store.hasVisibleTranscript) {
      guard !reduceMotion, !store.hasVisibleTranscript else { return }
      while !Task.isCancelled {
        try? await Task.sleep(for: .milliseconds(4200))
        guard !Task.isCancelled else { break }
        withAnimation(.easeInOut(duration: 0.24)) {
          thoughtIndex = (thoughtIndex + 1) % max(1, strings.welcomeThoughts.count)
        }
      }
    }
  }

  // MARK: - Floating Top Bar

  private var topHeaderBar: some View {
    let attentionCount = max(store.star.attentionCount, store.openAskItems.count)
    let hasActivityDot = attentionCount == 0
      && (store.star.activeTasks > 0 || store.star.state == .working || store.star.state == .complete)

    return HStack(spacing: 10) {
      if isSplit, let onOpenDrawer {
        MobileHomeFloatingCircleButton(
          accessibilityLabel: strings.isKorean ? "메뉴 열기" : "Open menu",
          accessibilityIdentifier: "admiralDrawerButton",
          action: onOpenDrawer
        ) {
          MobileHomeMenuGlyph()
        }
      } else {
        MobileHomeFloatingCircleButton(
          accessibilityLabel: strings.back,
          accessibilityIdentifier: "admiralBackButton",
          action: onBack
        ) {
          Image(systemName: "chevron.backward")
            .font(.system(size: 16, weight: .semibold))
            .foregroundStyle(FleetPalette.text)
        }
      }

      if isShowingWelcomeHero {
        Spacer(minLength: 0)
      } else {
        Button {
          composerFocused = false
          isLookSheetPresented = true
        } label: {
          HStack(spacing: 10) {
            AdmiralStarAvatarView(
              style: store.style,
              starState: store.star.state,
              activity: store.run.step,
              attentionIsError: attentionIsError,
              size: 36
            )
            VStack(alignment: .leading, spacing: 1) {
              Text(strings.admiralName)
                .fleetFont(.subheadline, weight: .bold)
                .foregroundStyle(FleetPalette.text)
                .lineLimit(1)
              Text(strings.starSubtitle(star: store.star, run: store.run))
                .fleetFont(.caption2, weight: .medium)
                .foregroundStyle(
                  store.star.state == .attention
                    ? (attentionIsError ? FleetPalette.coral : FleetPalette.warn)
                    : FleetPalette.secondary
                )
                .lineLimit(1)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(strings.admiralName)
        .accessibilityHint(strings.lookTapHint)
        .accessibilityIdentifier("admiralHeaderAvatarButton")
        .transition(.opacity.combined(with: .move(edge: .top)))
      }

      // Activity button with badge/dot
      Button {
        composerFocused = false
        isActivitySheetPresented = true
      } label: {
        ZStack(alignment: .topTrailing) {
          HStack(spacing: 5) {
            Image(systemName: "waveform.path.ecg")
              .font(.system(size: 13, weight: .semibold))
            Text(strings.activityTitle)
              .fleetFont(.caption1, weight: .semibold)
              .lineLimit(1)
          }
          .foregroundStyle(FleetPalette.text)
          .padding(.horizontal, 12)
          .frame(minHeight: 38)
          .background(FleetPalette.capsule, in: Capsule())
          .overlay(Capsule().strokeBorder(MobileHomePalette.strongHairline, lineWidth: 1))

          if attentionCount > 0 {
            Text("\(attentionCount)")
              .font(.system(size: 10, weight: .bold))
              .foregroundStyle(FleetPalette.inverse)
              .padding(.horizontal, 5)
              .padding(.vertical, 2)
              .background(attentionIsError ? FleetPalette.coral : FleetPalette.warn, in: Capsule())
              .offset(x: 4, y: -4)
          } else if hasActivityDot {
            Circle()
              .fill(store.star.state == .complete ? FleetPalette.positive : FleetPalette.aurora)
              .frame(width: 8, height: 8)
              .offset(x: 2, y: -2)
          }
        }
      }
      .buttonStyle(MobileHomePressScaleStyle())
      .accessibilityLabel(strings.activityTitle)
      .accessibilityIdentifier("admiralActivityButton")

      // Tools button
      MobileHomeFloatingCircleButton(
        accessibilityLabel: strings.toolsTitle,
        accessibilityIdentifier: "admiralToolsButton",
        action: {
          composerFocused = false
          isToolsSheetPresented = true
        }
      ) {
        Image(systemName: "slider.horizontal.3")
          .font(.system(size: 15, weight: .semibold))
          .foregroundStyle(FleetPalette.text)
      }
    }
    .padding(.horizontal, 14)
    .padding(.top, 8)
    .padding(.bottom, 8)
    .background(FleetPalette.canvas.opacity(0.96))
    .animation(reduceMotion ? nil : .easeInOut(duration: 0.24), value: isShowingWelcomeHero)
  }

  // MARK: - Welcome Hero (5 rotating thought bubbles)

  private var welcomeHeroView: some View {
    let thoughts = strings.welcomeThoughts
    let safeIndex = reduceMotion ? 0 : (thoughtIndex % max(1, thoughts.count))
    let activeThought = thoughts[safeIndex]
    let accent = store.style.tone.color(for: colorScheme)

    return ScrollView {
      VStack(spacing: 18) {
        Spacer(minLength: 24)

        // Rotating thought bubble button
        Button {
          draftText = activeThought.prompt
          composerFocused = true
          MobileHomeHaptics.selection()
        } label: {
          VStack(spacing: 4) {
            Text(activeThought.thought)
              .fleetFont(.subheadline, weight: .semibold)
              .foregroundStyle(FleetPalette.text)
              .multilineTextAlignment(.center)
              .fixedSize(horizontal: false, vertical: true)
            Text(strings.welcomeThoughtHint)
              .fleetFont(.caption2)
              .foregroundStyle(accent)
          }
          .padding(.horizontal, 18)
          .padding(.vertical, 12)
          .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
          .overlay(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
              .strokeBorder(accent.opacity(0.32), lineWidth: 1)
          )
          .shadow(color: MobileHomePalette.floatingShadow, radius: 12, x: 0, y: 4)
        }
        .buttonStyle(MobileHomePressScaleStyle())
        .id(activeThought.id)
        .transition(.opacity)
        .accessibilityIdentifier("admiralWelcomeThoughtBubble")

        Button {
          composerFocused = false
          isLookSheetPresented = true
        } label: {
          AdmiralStarAvatarView(
            style: store.style,
            starState: store.star.state,
            activity: store.run.step,
            attentionIsError: attentionIsError,
            size: 112
          )
          .contentShape(Circle())
        }
        .buttonStyle(MobileHomePressScaleStyle())
        .accessibilityLabel(strings.lookTitle)
        .accessibilityHint(strings.lookTapHint)
        .accessibilityIdentifier("admiralWelcomeAvatarButton")

        VStack(spacing: 8) {
          Text(strings.welcomeTitle)
            .fleetFont(.title2, weight: .bold)
            .foregroundStyle(FleetPalette.text)
            .multilineTextAlignment(.center)

          Text(strings.welcomeBody)
            .fleetFont(.subheadline)
            .foregroundStyle(FleetPalette.secondary)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 24)

        // Quick pill dots showing all 5 thoughts can be tapped/cycled
        HStack(spacing: 6) {
          ForEach(Array(thoughts.enumerated()), id: \.element.id) { idx, _ in
            Button {
              withAnimation(.easeInOut(duration: 0.2)) {
                thoughtIndex = idx
              }
            } label: {
              Capsule()
                .fill(idx == safeIndex ? accent : FleetPalette.tertiary.opacity(0.35))
                .frame(width: idx == safeIndex ? 18 : 6, height: 6)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(idx + 1)/\(thoughts.count)")
          }
        }
        .padding(.top, 4)

        Spacer(minLength: 24)
      }
      .frame(maxWidth: .infinity)
      .padding(.horizontal, 16)
    }
    .scrollDismissesKeyboard(.interactively)
    .accessibilityIdentifier("admiralWelcomeHero")
  }

  // MARK: - Transcript Stream

  private var transcriptScrollView: some View {
    ScrollViewReader { proxy in
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 12) {
          if store.hasMoreTranscript {
            Button {
              Task { await store.loadOlderTranscript() }
            } label: {
              HStack(spacing: 6) {
                if store.loadingOlder { ProgressView().controlSize(.small) }
                Text(store.loadingOlder ? strings.loadingOlder : strings.loadOlder)
                  .fleetFont(.caption1, weight: .semibold)
                  .foregroundStyle(FleetPalette.secondary)
              }
              .padding(.horizontal, 14)
              .padding(.vertical, 8)
              .background(FleetPalette.panel, in: Capsule())
              .overlay(Capsule().strokeBorder(MobileHomePalette.hairline, lineWidth: 1))
            }
            .buttonStyle(.plain)
            .disabled(store.loadingOlder)
            .frame(maxWidth: .infinity, alignment: .center)
            .padding(.top, 6)
            .accessibilityIdentifier("admiralLoadOlderButton")
          }

          ForEach(store.visibleTranscript) { entry in
            transcriptRow(entry)
              .id(entry.seq)
          }

          // Live streaming blocks
          if !store.liveThinking.isEmpty {
            thinkingRow(seq: -1, text: store.liveThinking, isStreaming: true)
          }
          ForEach(store.liveTools) { tool in
            toolRow(name: tool.name, detail: tool.detail, ok: tool.ok, error: nil)
          }
          if !store.liveText.isEmpty {
            assistantBubble(
              text: store.liveText,
              reportDelegationIds: store.liveReportDelegationIds,
              isStreaming: true
            )
            .id("admiralLiveTail")
          } else if store.run.phase == .turn {
            HStack(spacing: 8) {
              ProgressView().controlSize(.small)
              Text(strings.localizedStep(store.run.step) ?? strings.thinking)
                .fleetFont(.caption1)
                .foregroundStyle(FleetPalette.secondary)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .id("admiralLiveTail")
          }

          Color.clear.frame(height: 8).id("admiralBottomAnchor")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
      }
      .defaultScrollAnchor(.bottom)
      .scrollDismissesKeyboard(.interactively)
      .onAppear {
        proxy.scrollTo("admiralBottomAnchor", anchor: .bottom)
      }
      .onChange(of: store.visibleTranscript.last?.seq, initial: true) { _, _ in
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) {
          proxy.scrollTo("admiralBottomAnchor", anchor: .bottom)
        }
      }
      .onChange(of: store.liveText.count) { _, _ in
        proxy.scrollTo("admiralBottomAnchor", anchor: .bottom)
      }
    }
  }

  @ViewBuilder
  private func transcriptRow(_ entry: AdmiralTranscriptEntry) -> some View {
    let accent = ConversationAccent(tone: store.style.tone.rawValue, dark: colorScheme == .dark)
    switch entry.kind {
    case .message(let text, let images):
      HStack {
        Spacer(minLength: 42)
        VStack(alignment: .trailing, spacing: 6) {
          if let images, !images.attachmentIds.isEmpty {
            let targets = images.attachmentIds.map {
              AttachmentPreviewTarget.admiral(messageId: images.messageId, attachmentId: $0)
            }
            HStack(spacing: 0) {
              Spacer(minLength: 0)
              AttachmentMessageStripView(targets: targets, transport: session)
                .fixedSize(horizontal: targets.count <= 2, vertical: false)
            }
          }
          if !text.isEmpty {
            Text(verbatim: text)
              .font(.system(size: scaledMessageSize))
              .lineSpacing(scaledMessageSize * 0.24)
              .foregroundStyle(accent.ink)
              .textSelection(.enabled)
              .padding(.horizontal, 15)
              .padding(.vertical, 11)
              .background(accent.bubble, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
          }
        }
      }

    case .text(let text, let reportDelegationIds):
      assistantBubble(text: text, reportDelegationIds: reportDelegationIds, isStreaming: false)

    case .thinking(let text):
      thinkingRow(seq: entry.seq, text: text, isStreaming: false)

    case .tool(let name, let detail, let ok, let error, _):
      toolRow(name: name, detail: detail, ok: ok, error: error)

    case .delegation(let delegationId, let commodoreId, let alias, let taskforceId, let status, let summary, let objectiveId):
      delegationStrip(
        delegationId: delegationId,
        commodoreId: commodoreId,
        alias: alias,
        taskforceId: taskforceId,
        status: status,
        summary: summary,
        objectiveId: objectiveId
      )

    case .result(let outcome, let error, let detail):
      if outcome == "cancelled" {
        Text(strings.turnCancelled)
          .fleetFont(.caption1)
          .foregroundStyle(FleetPalette.secondary)
          .frame(maxWidth: .infinity, alignment: .center)
          .padding(.vertical, 4)
      } else if outcome == "error" {
        Text(error ?? detail ?? (strings.isKorean ? "오류가 발생했어요." : "An error occurred."))
          .fleetFont(.caption1, weight: .medium)
          .foregroundStyle(FleetPalette.coral)
          .padding(.horizontal, 12)
          .padding(.vertical, 8)
          .background(FleetPalette.coral.opacity(0.12), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      }

    case .clear:
      EmptyView()
    }
  }

  private func assistantBubble(
    text: String,
    reportDelegationIds: [String],
    isStreaming: Bool
  ) -> some View {
    let toneColor = store.style.tone.color(for: colorScheme)
    let linkedDelegations = reportDelegationIds.compactMap { store.delegation(byId: $0) }

    return HStack {
      VStack(alignment: .leading, spacing: 8) {
        if !reportDelegationIds.isEmpty {
          HStack(spacing: 6) {
            Image(systemName: "sparkles")
              .font(.system(size: 11, weight: .semibold))
              .foregroundStyle(toneColor)
            Text(isStreaming ? strings.reportStreaming : strings.reportBadge)
              .fleetFont(.caption2, weight: .bold)
              .foregroundStyle(toneColor)
          }
        }

        if !text.isEmpty {
          FleetMessageBodyView(
            raw: text,
            isStreaming: isStreaming,
            openui: true,
            isKorean: strings.isKorean,
            fontSize: scaledMessageSize,
            foreground: FleetPalette.text,
            ports: openUIPorts
          )
        }

        if !linkedDelegations.isEmpty && !isStreaming {
          VStack(alignment: .leading, spacing: 6) {
            ForEach(linkedDelegations) { del in
              linkedDelegationPill(del)
            }
          }
          .padding(.top, 2)
        }

        if isStreaming {
          HStack(spacing: 5) {
            Circle().fill(FleetPalette.aurora).frame(width: 6, height: 6)
            Text(strings.isKorean ? "작성 중…" : "Writing…")
              .fleetFont(.caption2)
              .foregroundStyle(FleetPalette.secondary)
          }
        }
      }
      .padding(.horizontal, 15)
      .padding(.vertical, 12)
      .background(FleetPalette.agentBubble, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
      .frame(maxWidth: 680, alignment: .leading)
      Spacer(minLength: 28)
    }
  }

  private func linkedDelegationPill(_ del: AdmiralDelegation) -> some View {
    HStack(spacing: 6) {
      Button {
        if let firstObj = del.allObjectives.first {
          onOpenObjective(firstObj.commodoreId ?? del.commodoreId, firstObj.objectiveId)
        } else if del.isTaskForce, let tfId = del.taskforceId {
          onOpenTaskForce(tfId)
        } else if !del.commodoreId.isEmpty {
          onOpenCommodore(del.commodoreId)
        }
      } label: {
        HStack(spacing: 5) {
          Image(systemName: del.isTaskForce ? "person.3" : "arrow.up.right.square")
            .font(.system(size: 11, weight: .semibold))
          Text(del.allObjectives.first?.title ?? del.displayTargetName)
            .fleetFont(.caption1, weight: .semibold)
            .lineLimit(1)
        }
        .foregroundStyle(FleetPalette.text)
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(FleetPalette.raised, in: Capsule())
      }
      .buttonStyle(.plain)

      if let ask = del.openAsks.first {
        Button {
          store.focusedAskKey = "\(del.id):\(ask.id)"
        } label: {
          Text(strings.decideShort)
            .fleetFont(.caption2, weight: .bold)
            .foregroundStyle(FleetPalette.inverse)
            .padding(.horizontal, 9)
            .padding(.vertical, 5)
            .background(FleetPalette.warn, in: Capsule())
        }
        .buttonStyle(.plain)
      }
    }
  }

  private func delegationStrip(
    delegationId: String,
    commodoreId: String,
    alias: String,
    taskforceId: String?,
    status: AdmiralDelegationStatus,
    summary: String,
    objectiveId: String?
  ) -> some View {
    let live = store.delegation(byId: delegationId)
    let resolvedStatus = live?.status ?? status
    let firstAsk = live?.openAsks.first
    let resolvedObjId = live?.allObjectives.first?.objectiveId ?? objectiveId

    return VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 8) {
        Image(systemName: taskforceId != nil ? "person.3.fill" : "arrow.triangle.branch")
          .font(.system(size: 12, weight: .semibold))
          .foregroundStyle(FleetPalette.aurora)
        Text(strings.delegationLabel(alias: live?.displayTargetName ?? alias))
          .fleetFont(.caption1, weight: .bold)
          .foregroundStyle(FleetPalette.text)
          .lineLimit(1)
        Text(strings.delegationStatusLabel(resolvedStatus))
          .fleetFont(.caption2, weight: .semibold)
          .foregroundStyle(FleetPalette.secondary)
          .padding(.horizontal, 7)
          .padding(.vertical, 2)
          .background(FleetPalette.raised, in: Capsule())
        Spacer(minLength: 4)
      }

      if !summary.isEmpty {
        Text(summary)
          .fleetFont(.caption1)
          .foregroundStyle(FleetPalette.secondary)
          .lineLimit(2)
      }

      HStack(spacing: 8) {
        if let firstAsk {
          Button {
            store.focusedAskKey = "\(delegationId):\(firstAsk.id)"
          } label: {
            Text(strings.decideShort)
              .fleetFont(.caption2, weight: .bold)
              .foregroundStyle(FleetPalette.inverse)
              .padding(.horizontal, 10)
              .padding(.vertical, 5)
              .background(FleetPalette.warn, in: Capsule())
          }
          .buttonStyle(.plain)
        }
        if let oid = resolvedObjId, !oid.isEmpty, !commodoreId.isEmpty {
          Button {
            onOpenObjective(commodoreId, oid)
          } label: {
            Label(strings.openObjective, systemImage: "flag")
              .fleetFont(.caption2, weight: .semibold)
              .foregroundStyle(FleetPalette.text)
              .padding(.horizontal, 9)
              .padding(.vertical, 5)
              .background(FleetPalette.raised, in: Capsule())
          }
          .buttonStyle(.plain)
        }
        if let tfId = taskforceId, !tfId.isEmpty {
          Button {
            onOpenTaskForce(tfId)
          } label: {
            Label(strings.openTaskforce, systemImage: "person.3")
              .fleetFont(.caption2, weight: .semibold)
              .foregroundStyle(FleetPalette.text)
              .padding(.horizontal, 9)
              .padding(.vertical, 5)
              .background(FleetPalette.raised, in: Capsule())
          }
          .buttonStyle(.plain)
        } else if !commodoreId.isEmpty {
          Button {
            onOpenCommodore(commodoreId)
          } label: {
            Label(strings.openCommodore, systemImage: "bubble.left")
              .fleetFont(.caption2, weight: .semibold)
              .foregroundStyle(FleetPalette.text)
              .padding(.horizontal, 9)
              .padding(.vertical, 5)
              .background(FleetPalette.raised, in: Capsule())
          }
          .buttonStyle(.plain)
        }
      }
    }
    .padding(12)
    .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 14, style: .continuous)
        .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
    )
  }

  private func thinkingRow(seq: Int, text: String, isStreaming: Bool) -> some View {
    let expanded = isStreaming || expandedThinkingSeqs.contains(seq)
    return VStack(alignment: .leading, spacing: 6) {
      Button {
        guard !isStreaming else { return }
        if expandedThinkingSeqs.contains(seq) {
          expandedThinkingSeqs.remove(seq)
        } else {
          expandedThinkingSeqs.insert(seq)
        }
      } label: {
        HStack(spacing: 6) {
          Image(systemName: "brain")
            .font(.system(size: 11, weight: .semibold))
          Text(isStreaming ? strings.thinking : strings.thinkingLabel)
            .fleetFont(.caption1, weight: .semibold)
          Spacer(minLength: 0)
          if !isStreaming {
            Image(systemName: expanded ? "chevron.up" : "chevron.down")
              .font(.system(size: 10, weight: .semibold))
          }
        }
        .foregroundStyle(FleetPalette.secondary)
      }
      .buttonStyle(.plain)

      if expanded {
        Text(verbatim: text)
          .fleetFont(.caption1)
          .foregroundStyle(FleetPalette.secondary)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 9)
    .background(FleetPalette.raised.opacity(0.5), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
  }

  private func toolRow(name: String, detail: String?, ok: Bool?, error: String?) -> some View {
    HStack(spacing: 8) {
      if ok == nil {
        ProgressView().controlSize(.mini)
      } else {
        Image(systemName: ok == true ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
          .font(.system(size: 12))
          .foregroundStyle(ok == true ? FleetPalette.positive : FleetPalette.coral)
      }
      Text(name)
        .fleetFont(.caption1, weight: .semibold)
        .foregroundStyle(FleetPalette.text)
        .lineLimit(1)
      if let detail = error ?? detail, !detail.isEmpty {
        Text(detail)
          .fleetFont(.caption2)
          .foregroundStyle(error != nil ? FleetPalette.coral : FleetPalette.secondary)
          .lineLimit(1)
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 7)
    .background(FleetPalette.raised.opacity(0.45), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
  }

  // MARK: - Composer Dock

  private var canSend: Bool {
    let trimmed = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
    return !trimmed.isEmpty
      && !store.sending
      && !attachmentStore.isUploading
      && !attachmentStore.hasFailedUploads
  }

  private var composerDock: some View {
    let isRunning = store.run.phase == .turn
    let accent = store.style.tone.color(for: colorScheme)

    return VStack(alignment: .leading, spacing: 6) {
      if let err = store.error, !err.isEmpty {
        Text(err)
          .fleetFont(.caption1, weight: .medium)
          .foregroundStyle(FleetPalette.coral)
          .padding(.horizontal, 16)
      }

      AttachmentDraftStripView(store: attachmentStore)

      HStack(alignment: .bottom, spacing: 8) {
        AttachmentPickerButton(store: attachmentStore, isEnabled: !store.sending)

        TextField(strings.composerPlaceholder, text: $draftText, axis: .vertical)
          .lineLimit(1...5)
          .fleetFont(.body)
          .focused($composerFocused)
          .padding(.vertical, 10)
          .accessibilityLabel(strings.composerAria)
          .accessibilityIdentifier("admiralComposerInput")

        if isRunning {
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
          .accessibilityIdentifier("admiralStopButton")
        } else {
          Button(action: submitDraft) {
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
                .background(canSend ? FleetPalette.text : FleetPalette.raised, in: Circle())
            }
          }
          .buttonStyle(MobileHomePressScaleStyle())
          .disabled(!canSend)
          .accessibilityLabel(strings.send)
          .accessibilityIdentifier("admiralSendButton")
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
      .padding(.bottom, 8)
    }
    .background(FleetPalette.canvas)
  }

  private func submitDraft() {
    guard canSend else { return }
    let text = draftText
    let attachmentIds = attachmentStore.uploadedIds
    Task {
      let ok = await store.sendMessage(text: text, attachmentIds: attachmentIds)
      if ok {
        draftText = ""
        attachmentStore.clearAfterSend()
      }
    }
  }
}
