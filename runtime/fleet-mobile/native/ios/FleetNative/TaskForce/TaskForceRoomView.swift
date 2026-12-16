import PhotosUI
import SwiftUI
import UIKit

enum TaskForceMotion {
  static let compactEnter = Animation.timingCurve(0.22, 1.0, 0.36, 1.0, duration: 0.26)
  static let compactExit = Animation.timingCurve(0.4, 0.0, 1.0, 1.0, duration: 0.23)
  static let splitEnter = Animation.timingCurve(0.22, 1.0, 0.36, 1.0, duration: 0.21)
  static let reducedFade = Animation.linear(duration: 0.06)

  static func enterAnimation(isSplit: Bool, reduceMotion: Bool) -> Animation {
    reduceMotion ? reducedFade : (isSplit ? splitEnter : compactEnter)
  }

  static func exitAnimation(reduceMotion: Bool) -> Animation {
    reduceMotion ? reducedFade : compactExit
  }
}

struct TaskForcePresentationModifier: ViewModifier {
  let isSplit: Bool
  let enabled: Bool
  let leaving: Bool
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var appeared = false

  func body(content: Content) -> some View {
    if !enabled {
      content
    } else {
      GeometryReader { bounds in
        let visible = appeared && !leaving
        content
          .frame(width: bounds.size.width, height: bounds.size.height)
          .offset(x: visible || reduceMotion ? 0 : (isSplit ? 14 : bounds.size.width))
          .opacity(visible ? 1 : (reduceMotion ? 0 : (isSplit ? 0.72 : 1)))
          .allowsHitTesting(!leaving)
          .onAppear {
            withAnimation(TaskForceMotion.enterAnimation(isSplit: isSplit, reduceMotion: reduceMotion)) {
              appeared = true
            }
          }
      }
    }
  }
}

struct TaskForceRoomView: View {
  enum DetailsTab: String, CaseIterable, Sendable { case info, members }

  @ObservedObject var viewModel: TaskForceRoomViewModel
  let memberNames: [String: String]
  let avatarBook: [String: MongleLook]
  var isSplit = false
  var useOwnTransition = true
  var strings = TaskForceStrings()
  let onClose: () -> Void
  var onOpenDrawer: (() -> Void)? = nil
  var onOpenCommodore: ((String) -> Void)? = nil
  var onOpenObjective: ((_ commodoreId: String, _ objectiveId: String) -> Void)? = nil
  /// 발화 사령관이 해당 목표를 소유하는지 판정(미허용 목표 링크·미리보기 차단용).
  var ownsObjective: ((_ commodoreId: String, _ objectiveId: String) -> Bool)? = nil
  /// 허용된 목표의 제목·부제·배지 미리보기 해석기.
  var resolveObjective: ((_ commodoreId: String, _ objectiveId: String) -> ObjectiveLinkPreview?)? = nil

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @Environment(\.fleetFontScale) private var fleetFontScale

  @State private var leaving = false
  @State private var detailsSheetTab: DetailsTab?
  @State private var showMentionPicker = false
  @State private var isNearBottom = true
  @State private var scrollAnchorSeq: Int?
  @State private var scrollToBottomToken: UInt64 = 0
  @State private var previewImage: TaskForceImagePreviewRequest?

  private struct TaskForceImagePreviewRequest: Identifiable, Equatable {
    let seq: Int
    let image: TaskForceLedgerImage
    var id: String { "\(seq):\(image.id)" }
  }

  private var roomName: String { viewModel.room?.name ?? strings.title }
  private var members: [String] { viewModel.room?.members ?? [] }

  private func resolveName(_ id: String) -> String {
    TaskForceStrings.resolvedName(for: id, directory: memberNames, fallback: strings.commodoreFallback)
  }

  private func disambiguatedName(_ id: String) -> String {
    TaskForceStrings.disambiguatedLabel(
      for: id, memberIds: members, directory: memberNames, fallback: strings.commodoreFallback
    )
  }

  var body: some View {
    Group {
      if viewModel.isVisible { roomContent } else { unavailableView }
    }
    .background(Color(uiColor: .systemBackground).ignoresSafeArea())
    .modifier(TaskForcePresentationModifier(isSplit: isSplit, enabled: useOwnTransition, leaving: leaving))
    .task(id: viewModel.roomId) { await viewModel.load() }
    .onChange(of: viewModel.isVisible) { _, visible in
      if !visible {
        detailsSheetTab = nil
        showMentionPicker = false
        previewImage = nil
      }
    }
    .onChange(of: viewModel.roomId) { _, _ in
      previewImage = nil
    }
    .sheet(item: $previewImage) { req in
      TaskForceImagePreviewSheet(
        title: req.image.name,
        loadData: { await viewModel.loadImage(seq: req.seq, imageId: req.image.id) },
        onClose: { previewImage = nil }
      )
    }
    .onChange(of: scenePhase) { _, phase in
      if phase == .active { viewModel.refreshVisibility() }
    }
    .sheet(item: Binding(
      get: { detailsSheetTab.map(SheetTabItem.init) },
      set: { detailsSheetTab = $0?.tab }
    )) { item in
      TaskForceDetailsSheet(
        selectedTab: Binding(get: { detailsSheetTab ?? item.tab }, set: { detailsSheetTab = $0 }),
        room: viewModel.room,
        judging: Set(viewModel.judging),
        hasMore: viewModel.hasMore,
        isLoadingOlder: viewModel.isLoadingOlder,
        memberNames: memberNames,
        avatarBook: avatarBook,
        strings: strings,
        onLoadOlder: {
          detailsSheetTab = nil
          Task { await viewModel.loadOlder() }
        },
        onOpenCommodore: { memberId in
          detailsSheetTab = nil
          onOpenCommodore?(memberId)
        },
        onClose: { detailsSheetTab = nil }
      )
      .presentationDetents([.medium, .large])
      .presentationDragIndicator(.visible)
    }
  }

  func handleBackAction() {
    if showMentionPicker { showMentionPicker = false; return }
    if detailsSheetTab != nil { detailsSheetTab = nil; return }
    guard useOwnTransition && !isSplit else { onClose(); return }
    guard !leaving else { return }
    withAnimation(TaskForceMotion.exitAnimation(reduceMotion: reduceMotion)) {
      leaving = true
    } completion: {
      onClose()
    }
  }

  private var unavailableView: some View {
    VStack(spacing: 16) {
      Image(systemName: "lock.slash").font(.largeTitle).foregroundStyle(.secondary)
      Text(strings.unavailableRoom)
        .fleetFont(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
      if !isSplit {
        Button(strings.close) { onClose() }.fleetFont(.body).buttonStyle(.borderedProminent)
      }
    }
    .padding(24)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  // Full bleed (6272638ac taskforce.css): the ledger runs behind the floating header
  // up through the status bar and down behind the composer dock.
  private var roomContent: some View {
    ledgerArea
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .mobileHomeFloatingHeader(veil: Color(uiColor: .systemBackground)) { headerBar }
      .mobileHomeFloatingDock(veil: Color(uiColor: .systemBackground)) {
        TaskForceComposerView(
          viewModel: viewModel,
          memberNames: memberNames,
          avatarBook: avatarBook,
          strings: strings,
          showMentionPicker: $showMentionPicker,
          onDidSend: { scrollToBottomToken &+= 1 }
        )
      }
  }

  private var headerBar: some View {
    HStack(spacing: 8) {
      Button {
        if isSplit { onOpenDrawer?() } else { handleBackAction() }
      } label: {
        Image(systemName: isSplit ? "line.3.horizontal" : "chevron.backward")
          .font(.body.weight(.semibold))
          .frame(width: 44, height: 44)
      }
      .accessibilityLabel(isSplit ? strings.menu : strings.back)
      .accessibilityIdentifier(isSplit ? "taskforceMenuButton" : "taskforceBackButton")

      Spacer(minLength: 4)

      Button { detailsSheetTab = .members } label: {
        VStack(spacing: 4) {
          TaskForceAvatarStack(
            members: members, avatarBook: avatarBook, judging: Set(viewModel.judging), size: 46
          )
          HStack(spacing: 4) {
            Text(roomName).fleetFont(.subheadline, weight: .semibold).foregroundStyle(.primary).lineLimit(1)
            if !members.isEmpty {
              Text("· \(strings.memberCount(members.count))")
                .fleetFont(.caption1).foregroundStyle(.secondary).lineLimit(1)
            }
          }
          .padding(.horizontal, 10).padding(.vertical, 3)
          .background(Color(uiColor: .secondarySystemBackground), in: Capsule())
        }
      }
      .buttonStyle(.plain)
      .accessibilityLabel(strings.portraitAccessibilityLabel(name: roomName, memberCount: members.count))
      .accessibilityIdentifier("taskforcePortraitButton")

      Spacer(minLength: 4)

      Button { detailsSheetTab = .info } label: {
        Image(systemName: "info.circle").font(.body.weight(.semibold)).frame(width: 44, height: 44)
      }
      .accessibilityLabel(strings.overview)
      .accessibilityIdentifier("taskforceInfoButton")
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 8)
  }

  private var ledgerArea: some View {
    ScrollViewReader { proxy in
      ZStack(alignment: .bottomTrailing) {
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 12) {
            if viewModel.hasMore { earlierButton }
            if !viewModel.isLoaded && viewModel.entries.isEmpty && !viewModel.loadError {
              ProgressView(strings.loadingRoom).frame(maxWidth: .infinity).padding(.vertical, 32)
            } else if viewModel.loadError && viewModel.entries.isEmpty {
              VStack(spacing: 12) {
                Text(strings.loadFailed).fleetFont(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
                Button(strings.retry) { Task { await viewModel.load() } }.fleetFont(.body).buttonStyle(.borderedProminent)
              }
              .frame(maxWidth: .infinity).padding(.vertical, 32)
            } else if viewModel.entries.isEmpty && viewModel.pendingSend == nil {
              Text(strings.emptyRoom).fleetFont(.subheadline).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity).padding(.vertical, 36)
            } else {
              ForEach(viewModel.entries, id: \.seq) { entry in
                entryRow(entry).id(entry.seq)
              }
            }

            if let pending = viewModel.pendingSend {
              pendingBubble(pending).id("pending-\(pending.clientSendId.uuidString)")
            }
            if !viewModel.judging.isEmpty {
              judgingCapsule.id("judging-capsule")
            }

            Color.clear.frame(height: 1).id("bottom-anchor")
              .onAppear { isNearBottom = true }
              .onDisappear { isNearBottom = false }
          }
          .padding(.horizontal, 14)
          .padding(.vertical, 12)
        }
        .accessibilityLabel(strings.logAccessibilityLabel)
        .onChange(of: viewModel.entries.count) { oldCount, newCount in
          if let anchor = scrollAnchorSeq {
            scrollAnchorSeq = nil
            proxy.scrollTo(anchor, anchor: .top)
          } else if newCount > oldCount && (oldCount == 0 || isNearBottom) {
            scrollToBottom(proxy: proxy, animated: oldCount > 0)
          }
        }
        .onChange(of: scrollToBottomToken) { _, _ in
          scrollToBottom(proxy: proxy, animated: true)
        }

        if !isNearBottom && !viewModel.entries.isEmpty {
          Button { scrollToBottom(proxy: proxy, animated: true) } label: {
            Image(systemName: "arrow.down")
              .font(.footnote.weight(.semibold))
              .foregroundStyle(.primary)
              .frame(width: 36, height: 36)
              .background(.regularMaterial, in: Circle())
              .shadow(color: .black.opacity(0.14), radius: 4, y: 2)
          }
          .padding(14)
          .accessibilityLabel(strings.jumpToBottom)
          .transition(reduceMotion ? .opacity : .scale.combined(with: .opacity))
        }
      }
    }
  }

  private func scrollToBottom(proxy: ScrollViewProxy, animated: Bool) {
    if animated && !reduceMotion {
      withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo("bottom-anchor", anchor: .bottom) }
    } else {
      proxy.scrollTo("bottom-anchor", anchor: .bottom)
    }
  }

  private var earlierButton: some View {
    HStack {
      Spacer()
      Button {
        scrollAnchorSeq = viewModel.entries.first?.seq
        Task { await viewModel.loadOlder() }
      } label: {
        HStack(spacing: 6) {
          if viewModel.isLoadingOlder { ProgressView().controlSize(.small) }
          Text(viewModel.isLoadingOlder ? strings.loadingOlder : strings.earlierUtterances)
            .fleetFont(.footnote, weight: .medium)
        }
        .padding(.horizontal, 12).padding(.vertical, 6)
        .background(Color(uiColor: .secondarySystemBackground), in: Capsule())
      }
      .disabled(viewModel.isLoadingOlder)
      .accessibilityIdentifier("taskforceLoadOlderButton")
      Spacer()
    }
  }

  @ViewBuilder
  private func entryRow(_ entry: TaskForceEntry) -> some View {
    switch entry.kind {
    case "system": systemEntryRow(entry)
    case "person": personEntryRow(entry)
    default: commodoreEntryRow(entry)
    }
  }

  private func systemEntryRow(_ entry: TaskForceEntry) -> some View {
    let text = strings.systemText(code: entry.code, text: entry.text, mentions: entry.mentions, resolveName: resolveName)
    let isWarn = entry.code == "chain-paused"
    return HStack {
      Spacer(minLength: 16)
      Text(text)
        .fleetFont(.caption1)
        .foregroundStyle(isWarn ? Color.orange : Color.secondary)
        .multilineTextAlignment(.center)
        .padding(.horizontal, 12).padding(.vertical, 5)
        .background((isWarn ? Color.orange.opacity(0.14) : Color(uiColor: .secondarySystemBackground)), in: Capsule())
      Spacer(minLength: 16)
    }
  }

  private func personEntryRow(_ entry: TaskForceEntry) -> some View {
    let ink = colorScheme == .dark ? Color(white: 0.12) : Color.white
    let fill = colorScheme == .dark ? Color(white: 0.92) : Color(white: 0.14)
    return HStack {
      Spacer(minLength: 48)
      VStack(alignment: .trailing, spacing: 4) {
        if !entry.mentions.isEmpty { recipientTag(entry.mentions, trailing: true) }
        VStack(alignment: .leading, spacing: 6) {
          Text(verbatim: entry.text).fleetFont(.body).foregroundStyle(ink).textSelection(.enabled)
          if !entry.images.isEmpty {
            taskForceEntryImages(entry, foreground: ink)
          }
        }
        .padding(.horizontal, 13).padding(.vertical, 9)
        .background(fill, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        let clock = strings.clockTime(ms: entry.at)
        if !clock.isEmpty {
          Text(clock).fleetFont(.caption2).foregroundStyle(.secondary).monospacedDigit()
        }
      }
    }
  }

  private func commodoreEntryRow(_ entry: TaskForceEntry) -> some View {
    let speakerId = entry.commodoreId ?? ""
    let speakerName = speakerId.isEmpty ? strings.commodoreFallback : disambiguatedName(speakerId)
    return HStack(alignment: .top, spacing: 10) {
      if !speakerId.isEmpty {
        TaskForceMemberAvatar(commodoreId: speakerId, avatarBook: avatarBook, size: 30)
      }
      VStack(alignment: .leading, spacing: 5) {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          Text(speakerName).fleetFont(.caption1, weight: .semibold).foregroundStyle(.primary)
          let clock = strings.clockTime(ms: entry.at)
          if !clock.isEmpty {
            Text(clock).fleetFont(.caption2).foregroundStyle(.secondary).monospacedDigit()
          }
        }
        if !entry.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
          // 사령관 대화와 같은 공통 마크다운 렌더러(제목·목록·표·코드·OpenUI·이미지·링크 포트)를 쓴다.
          let entryPorts = OpenUIPorts(
            canOpen: { raw in
              guard !speakerId.isEmpty, onOpenObjective != nil,
                    case .objective(let objectiveId) = ConversationOpenUITarget.parse(raw) else { return false }
              return ownsObjective?(speakerId, objectiveId)
                ?? entry.actions.contains(where: { $0.objectiveId == objectiveId })
            },
            open: { raw in
              guard !speakerId.isEmpty,
                    case .objective(let objectiveId) = ConversationOpenUITarget.parse(raw) else { return }
              let allowed = ownsObjective?(speakerId, objectiveId)
                ?? entry.actions.contains(where: { $0.objectiveId == objectiveId })
              guard allowed else { return }
              onOpenObjective?(speakerId, objectiveId)
            },
            resolveObjective: { objectiveId in
              if let resolved = resolveObjective?(speakerId, objectiveId) {
                return resolved
              }
              guard let action = entry.actions.first(where: { $0.objectiveId == objectiveId }),
                    !action.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
              return ObjectiveLinkPreview(title: action.title)
            },
            imageLoader: viewModel.markdownImageLoader
          )
          FleetMessageBodyView(
            raw: entry.text, isStreaming: false, openui: true, isKorean: strings.isKorean,
            fontSize: fleetFontScale.preferredFont(for: .body, dynamicTypeSize: dynamicTypeSize).pointSize,
            ports: entryPorts
          )
          .padding(.horizontal, 12).padding(.vertical, 8)
          .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        if !entry.images.isEmpty {
          taskForceEntryImages(entry, foreground: .secondary)
        }
        let others = Set(members).subtracting([speakerId])
        if !entry.mentions.isEmpty && Set(entry.mentions) != others {
          recipientTag(entry.mentions, trailing: false)
        }
        ForEach(Array(entry.actions.enumerated()), id: \.offset) { _, action in
          Button {
            if !speakerId.isEmpty { onOpenObjective?(speakerId, action.objectiveId) }
          } label: {
            HStack(spacing: 8) {
              Image(systemName: "flag.fill").font(.caption).foregroundStyle(Color.accentColor)
              Text(action.title.isEmpty ? action.objectiveId : action.title)
                .fleetFont(.footnote, weight: .medium).foregroundStyle(.primary).lineLimit(2).multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
              Spacer(minLength: 4)
              Text(strings.openObjective).fleetFont(.caption1, weight: .semibold).foregroundStyle(Color.accentColor)
            }
            .padding(.horizontal, 10).padding(.vertical, 8)
            .background(
              RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(Color.accentColor.opacity(0.35), lineWidth: 1)
                .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.accentColor.opacity(0.08)))
            )
          }
          .buttonStyle(.plain)
        }
      }
      Spacer(minLength: 24)
    }
  }

  private func recipientTag(_ ids: [String], trailing: Bool) -> some View {
    let names = ids.map { "@\(disambiguatedName($0))" }.joined(separator: ", ")
    return HStack(spacing: 4) {
      if trailing { Spacer(minLength: 0) }
      Text("→ \(names)").fleetFont(.caption2, weight: .medium).foregroundStyle(.secondary).lineLimit(2)
      if !trailing { Spacer(minLength: 0) }
    }
  }

  private func pendingBubble(_ pending: TaskForceRoomViewModel.PendingSend) -> some View {
    let ink = colorScheme == .dark ? Color(white: 0.12) : Color.white
    let fill = (colorScheme == .dark ? Color(white: 0.92) : Color(white: 0.14)).opacity(0.72)
    return HStack {
      Spacer(minLength: 48)
      VStack(alignment: .trailing, spacing: 4) {
        if !pending.mentions.isEmpty { recipientTag(pending.mentions, trailing: true) }
        HStack(spacing: 8) {
          Text(verbatim: pending.text).fleetFont(.body).foregroundStyle(ink)
          ProgressView().controlSize(.mini).tint(ink)
        }
        .padding(.horizontal, 13).padding(.vertical, 9)
        .background(fill, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
      }
    }
  }

  private var judgingCapsule: some View {
    HStack(spacing: 8) {
      if reduceMotion {
        Image(systemName: "ellipsis.circle").font(.footnote).foregroundStyle(.secondary)
      } else {
        ProgressView().controlSize(.small)
      }
      Text(strings.judgingLabel(names: viewModel.judging.map(disambiguatedName)))
        .fleetFont(.footnote).foregroundStyle(.secondary).lineLimit(2)
    }
    .padding(.horizontal, 12).padding(.vertical, 7)
    .background(Color(uiColor: .secondarySystemBackground), in: Capsule())
    .accessibilityIdentifier("taskforceJudgingCapsule")
  }

  private func taskForceEntryImages(_ entry: TaskForceEntry, foreground: Color) -> some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 6) {
        ForEach(entry.images) { img in
          Button {
            if !img.id.isEmpty, !img.id.hasPrefix("legacy-") {
              previewImage = TaskForceImagePreviewRequest(seq: entry.seq, image: img)
            }
          } label: {
            HStack(spacing: 4) {
              Image(systemName: "photo")
                .font(.caption)
              Text(img.name)
                .fleetFont(.caption1)
                .lineLimit(1)
            }
            .foregroundStyle(foreground)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(foreground.opacity(0.12), in: Capsule())
          }
          .buttonStyle(.plain)
          .accessibilityIdentifier("taskforceEntryImage_\(entry.seq)_\(img.id)")
        }
      }
    }
  }
}

private struct SheetTabItem: Identifiable {
  let tab: TaskForceRoomView.DetailsTab
  var id: String { tab.rawValue }
}

struct TaskForceComposerView: View {
  @ObservedObject var viewModel: TaskForceRoomViewModel
  let memberNames: [String: String]
  let avatarBook: [String: MongleLook]
  let strings: TaskForceStrings
  @Binding var showMentionPicker: Bool
  let onDidSend: () -> Void

  @State private var expandFailedOriginal = false
  @State private var pickedPhotoItems: [PhotosPickerItem] = []

  private var members: [String] { viewModel.currentMemberIds }

  private func disambiguatedName(_ id: String) -> String {
    TaskForceStrings.disambiguatedLabel(
      for: id, memberIds: members, directory: memberNames, fallback: strings.commodoreFallback
    )
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if let failed = viewModel.failedSend {
        failedBanner(failed)
      } else if let errorText = currentErrorText {
        HStack(alignment: .top, spacing: 6) {
          Image(systemName: "exclamationmark.circle.fill").font(.footnote).foregroundStyle(.red)
          Text(errorText).fleetFont(.footnote).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 14)
        .accessibilityIdentifier("taskforceSendError")
      }

      if !viewModel.canSendPermission {
        Text(strings.readOnlyHint).fleetFont(.footnote).foregroundStyle(.secondary)
          .padding(.horizontal, 14).padding(.bottom, 10)
      } else {
        recipientChipBar
        if showMentionPicker { mentionPickerList }
        inputRow
      }
    }
    .background(Color(uiColor: .systemBackground))
  }

  private var currentErrorText: String? {
    guard let error = viewModel.sendError else { return nil }
    switch error {
    case .staleRecipients(let ids): return strings.staleRecipientBlocked(names: ids.map(disambiguatedName))
    case .uncertain: return strings.unconfirmedSend
    case .failed, .invalid: return strings.sendFailedPreserved
    case .readOnly: return strings.readOnlyHint
    case .unavailable: return strings.unavailableRoom
    }
  }

  private func failedBanner(_ failed: TaskForceRoomViewModel.FailedSend) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text(failed.uncertain ? strings.unconfirmedSend : strings.sendFailedPreserved)
          .fleetFont(.footnote).foregroundStyle(.red)
        Spacer(minLength: 8)
        Button(expandFailedOriginal ? strings.close : strings.viewOriginal) {
          expandFailedOriginal.toggle()
        }
        .fleetFont(.footnote, weight: .medium)
      }
      if expandFailedOriginal {
        Text(verbatim: failed.text)
          .fleetFont(.footnote).textSelection(.enabled).padding(8)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 8))
        HStack(spacing: 12) {
          Button(strings.sendAgain) {
            expandFailedOriginal = false
            Task { await viewModel.retryFailedSend(); onDidSend() }
          }
          .fleetFont(.footnote, weight: .semibold)
          .disabled(viewModel.pendingSend != nil)
          Button(strings.discardOriginal, role: .destructive) {
            expandFailedOriginal = false
            viewModel.discardFailedSend()
          }
          .fleetFont(.footnote)
        }
      }
    }
    .padding(.horizontal, 14)
  }

  private var recipientChipBar: some View {
    let staleSet = Set(viewModel.staleMentionIds)
    return ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 6) {
        Text("\(strings.recipients):").fleetFont(.caption1).foregroundStyle(.secondary)
        if viewModel.selectedMentionIds.isEmpty {
          Text(strings.allRecipients)
            .fleetFont(.caption1, weight: .medium).foregroundStyle(.primary)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(Color(uiColor: .secondarySystemBackground), in: Capsule())
        } else {
          ForEach(viewModel.selectedMentionIds, id: \.self) { id in
            let isStale = staleSet.contains(id)
            Button { viewModel.removeMention(id: id) } label: {
              HStack(spacing: 4) {
                Text("@\(disambiguatedName(id))").fleetFont(.caption1, weight: .medium)
                if isStale { Text("(\(strings.departedBadge))").fleetFont(.caption2, weight: .semibold) }
                Image(systemName: "xmark").font(.caption2)
              }
              .foregroundStyle(isStale ? Color.red : Color.accentColor)
              .padding(.horizontal, 8).padding(.vertical, 3)
              .background((isStale ? Color.red : Color.accentColor).opacity(0.14), in: Capsule())
            }
            .buttonStyle(.plain)
          }
          Button(strings.clearRecipients) { viewModel.clearMentions() }
            .fleetFont(.caption1).foregroundStyle(.secondary)
        }
      }
      .padding(.horizontal, 14)
    }
  }

  private var mentionPickerList: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text(strings.mentionPickerTitle).fleetFont(.caption1, weight: .semibold)
        Spacer()
        Button(strings.close) { showMentionPicker = false }.fleetFont(.caption1)
      }
      Text(strings.mentionPickerHint).fleetFont(.caption2).foregroundStyle(.secondary)
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 8) {
          ForEach(members, id: \.self) { id in
            let selected = viewModel.selectedMentionIds.contains(id)
            Button { viewModel.toggleMention(id: id) } label: {
              HStack(spacing: 6) {
                TaskForceMemberAvatar(commodoreId: id, avatarBook: avatarBook, size: 22)
                Text(disambiguatedName(id))
                  .fleetFont(.footnote, weight: selected ? .semibold : .regular).foregroundStyle(.primary)
                if selected {
                  Image(systemName: "checkmark").font(.caption2.weight(.bold)).foregroundStyle(Color.accentColor)
                }
              }
              .padding(.horizontal, 10).padding(.vertical, 6)
              .background(
                selected ? Color.accentColor.opacity(0.15) : Color(uiColor: .secondarySystemBackground),
                in: Capsule()
              )
            }
            .buttonStyle(.plain)
          }
        }
      }
    }
    .padding(.horizontal, 14).padding(.vertical, 8)
    .background(Color(uiColor: .secondarySystemGroupedBackground))
  }

  private var inputRow: some View {
    VStack(alignment: .leading, spacing: 6) {
      if let imgErr = viewModel.imageError, !imgErr.isEmpty {
        Text(imgErr)
          .fleetFont(.caption1)
          .foregroundStyle(.red)
          .padding(.horizontal, 14)
          .accessibilityIdentifier("taskforceImageError")
      }
      if !viewModel.draftImages.isEmpty {
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 8) {
            ForEach(viewModel.draftImages) { item in
              ZStack(alignment: .topTrailing) {
                if let uiImage = UIImage(data: item.data) {
                  Image(uiImage: uiImage)
                    .resizable()
                    .scaledToFill()
                    .frame(width: 56, height: 56)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                } else {
                  RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(Color(uiColor: .secondarySystemBackground))
                    .frame(width: 56, height: 56)
                    .overlay(Image(systemName: "photo").foregroundStyle(.secondary))
                }
                Button {
                  viewModel.removeDraftImage(id: item.id)
                } label: {
                  Image(systemName: "xmark.circle.fill")
                    .font(.system(size: 18))
                    .foregroundStyle(.white, Color.black.opacity(0.65))
                }
                .offset(x: 4, y: -4)
                .accessibilityLabel(FleetAppLanguage.isKorean ? "이미지 제거" : "Remove image")
              }
            }
          }
          .padding(.horizontal, 14)
          .padding(.top, 4)
        }
        .accessibilityIdentifier("taskforceDraftImagesStrip")
      }
      HStack(alignment: .bottom, spacing: 8) {
        if viewModel.canSendPermission {
          let remaining = max(0, AttachmentLimits.default.maxCount - viewModel.draftImages.count)
          PhotosPicker(
            selection: $pickedPhotoItems,
            maxSelectionCount: max(1, remaining),
            matching: .images
          ) {
            Image(systemName: "photo.badge.plus")
              .fleetFont(.body, weight: .semibold)
              .frame(minWidth: 34, minHeight: 34)
              .background(Color(uiColor: .secondarySystemBackground), in: Circle())
          }
          .disabled(remaining == 0 || viewModel.pendingSend != nil)
          .accessibilityLabel(AttachmentStrings(isKorean: FleetAppLanguage.isKorean).addImageLabel)
          .accessibilityIdentifier("taskforceAttachButton")
        }

        Button { showMentionPicker.toggle() } label: {
        Text("@")
          .fleetFont(.body, weight: .semibold)
          .frame(minWidth: 34, minHeight: 34)
          .background(
            showMentionPicker ? Color.accentColor.opacity(0.18) : Color(uiColor: .secondarySystemBackground),
            in: Circle()
          )
      }
      .disabled(members.isEmpty || viewModel.pendingSend != nil)
      .accessibilityLabel(strings.mentionPickerTitle)
      .accessibilityIdentifier("taskforceMentionButton")

      TextField(
        strings.composerPlaceholder(memberNames: members.map(disambiguatedName)),
        text: $viewModel.draftText,
        axis: .vertical
      )
      .fleetFont(.body)
      .lineLimit(1...5)
      .padding(.horizontal, 12).padding(.vertical, 8)
      .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
      .accessibilityLabel(strings.composerAccessibilityLabel)
      .accessibilityIdentifier("taskforceComposerField")

      Button {
        showMentionPicker = false
        Task { await viewModel.send(); onDidSend() }
      } label: {
        Group {
          if viewModel.pendingSend != nil {
            ProgressView().controlSize(.small)
          } else {
            Image(systemName: "arrow.up").font(.body.weight(.semibold))
          }
        }
        .foregroundStyle(viewModel.canSubmitDraft ? Color.white : Color.secondary)
        .frame(width: 36, height: 36)
        .background(
          viewModel.canSubmitDraft ? Color.accentColor : Color(uiColor: .tertiarySystemFill),
          in: Circle()
        )
      }
      .disabled(!viewModel.canSubmitDraft)
      .accessibilityLabel(strings.send)
      .accessibilityIdentifier("taskforceSendButton")
      }
      .padding(.horizontal, 12)
      .padding(.bottom, 10)
    }
    .padding(.top, 8)
    .onChange(of: pickedPhotoItems) { _, newItems in
      guard !newItems.isEmpty else { return }
      let itemsToLoad = newItems
      let expectedRoomId = viewModel.roomId
      pickedPhotoItems = []
      Task {
        var loaded: [(data: Data, fileName: String?)] = []
        for item in itemsToLoad {
          if let data = try? await item.loadTransferable(type: Data.self) {
            loaded.append((data: data, fileName: nil))
          }
        }
        await MainActor.run {
          guard viewModel.roomId == expectedRoomId,
                viewModel.isVisible,
                !viewModel.isUnavailable else { return }
          viewModel.addDraftImages(loaded)
        }
      }
    }
    .onChange(of: viewModel.roomId) { _, _ in
      pickedPhotoItems = []
    }
  }
}

struct TaskForceDetailsSheet: View {
  @Binding var selectedTab: TaskForceRoomView.DetailsTab
  let room: TaskForceSummary?
  let judging: Set<String>
  let hasMore: Bool
  let isLoadingOlder: Bool
  let memberNames: [String: String]
  let avatarBook: [String: MongleLook]
  let strings: TaskForceStrings
  let onLoadOlder: () -> Void
  let onOpenCommodore: (String) -> Void
  let onClose: () -> Void

  private var members: [String] { room?.members ?? [] }

  private func disambiguatedName(_ id: String) -> String {
    TaskForceStrings.disambiguatedLabel(
      for: id, memberIds: members, directory: memberNames, fallback: strings.commodoreFallback
    )
  }

  var body: some View {
    NavigationStack {
      VStack(spacing: 0) {
        Picker(strings.overview, selection: $selectedTab) {
          Text(strings.infoTab).tag(TaskForceRoomView.DetailsTab.info)
          Text(strings.members).tag(TaskForceRoomView.DetailsTab.members)
        }
        .pickerStyle(.segmented)
        .padding(.horizontal, 16).padding(.vertical, 10)

        List {
          if selectedTab == .info {
            Section(strings.topic) {
              let topic = room?.topic.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
              Text(topic.isEmpty ? strings.noTopic : topic)
                .fleetFont(.body)
                .foregroundStyle(topic.isEmpty ? .secondary : .primary)
            }
            if hasMore {
              Section {
                Button(action: onLoadOlder) {
                  HStack {
                    Text(strings.earlierUtterances)
                      .fleetFont(.body)
                    if isLoadingOlder { Spacer(); ProgressView() }
                  }
                }
                .disabled(isLoadingOlder)
              }
            }
          } else {
            Section("\(strings.members) (\(members.count))") {
              ForEach(members, id: \.self) { id in
                Button { onOpenCommodore(id) } label: {
                  HStack(spacing: 12) {
                    TaskForceMemberAvatar(
                      commodoreId: id, avatarBook: avatarBook, isJudging: judging.contains(id), size: 32
                    )
                    Text(disambiguatedName(id)).fleetFont(.body, weight: .medium).foregroundStyle(.primary)
                    Spacer()
                    if judging.contains(id) {
                      Text(strings.judgingLabel(names: [])).fleetFont(.caption1).foregroundStyle(.secondary)
                    }
                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
                  }
                }
                .buttonStyle(.plain)
              }
            }
          }
        }
        .listStyle(.insetGrouped)
      }
      .navigationTitle(room?.name ?? strings.overview)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarTrailing) {
          Button(strings.close, action: onClose)
        }
      }
    }
  }
}

private struct TaskForceImagePreviewSheet: View {
  let title: String
  let loadData: @MainActor () async -> Data?
  let onClose: () -> Void

  @State private var decodedImage: UIImage?
  @State private var failed = false
  @Environment(\.locale) private var locale

  private var isKorean: Bool { locale.identifier.lowercased().hasPrefix("ko") }

  var body: some View {
    NavigationStack {
      ZStack {
        Color(uiColor: .systemBackground).ignoresSafeArea()
        if let uiImage = decodedImage {
          Image(uiImage: uiImage)
            .resizable()
            .scaledToFit()
            .padding()
        } else if failed {
          VStack(spacing: 12) {
            Image(systemName: "exclamationmark.triangle")
              .font(.largeTitle)
              .foregroundStyle(.secondary)
            Text(isKorean ? "이미지를 불러오지 못했어요." : "Couldn't load image.")
              .fleetFont(.subheadline)
              .foregroundStyle(.primary)
          }
        } else {
          ProgressView()
        }
      }
      .navigationTitle(title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarTrailing) {
          Button(isKorean ? "닫기" : "Close", action: onClose)
        }
      }
      .task {
        let loaded = await loadData()
        guard !Task.isCancelled else { return }
        guard let loaded, !loaded.isEmpty else {
          failed = true
          return
        }
        let decoded = await Task.detached(priority: .userInitiated) {
          AttachmentWire.decodeDownsampledImage(
            from: loaded,
            maxPixelSize: AttachmentWire.lightboxMaxPixelSize
          )
        }.value
        guard !Task.isCancelled else { return }
        if let decoded {
          decodedImage = decoded
        } else {
          failed = true
        }
      }
    }
  }
}
