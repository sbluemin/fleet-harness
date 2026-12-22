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
  @Environment(\.horizontalSizeClass) private var horizontalSizeClass
  @Environment(\.fleetFontScale) private var fleetFontScale

  @ScaledMetric(relativeTo: .body) private var messageSize: CGFloat = 16
  private let bubbleRadius: CGFloat = 22

  private var scaledMessageSize: CGFloat { fleetFontScale.scaledSize(messageSize) }
  private var columnMaxWidth: CGFloat { horizontalSizeClass == .regular ? 740 : .infinity }
  private var accent: ConversationAccent { ConversationAccent(tone: nil, dark: colorScheme == .dark) }
  private var agentInk: Color { FleetPalette.text }

  @State private var leaving = false
  @State private var detailsSheetTab: DetailsTab?
  @StateObject private var editor = ReferenceEditorState()
  @State private var jump: TaskForceJump?
  @State private var isNearBottom = true
  @State private var expanded = Set<Int>()
  @State private var highlight: Int?
  @State private var positions = TaskForcePositions.Value()
  @State private var positioned = false
  @State private var scrollAnchorSeq: Int?
  @State private var scrollToBottomToken: UInt64 = 0
  @Environment(\.chatFiles) private var chatFiles
  @State private var chatFile: ChatFileSelection?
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
    .background(ConversationCanvas.color.ignoresSafeArea())
    .modifier(TaskForcePresentationModifier(isSplit: isSplit, enabled: useOwnTransition, leaving: leaving))
    .task(id: viewModel.roomId) { await viewModel.load() }
    .onChange(of: viewModel.isVisible) { _, visible in
      if !visible {
        detailsSheetTab = nil
        editor.dismiss()
        previewImage = nil
        chatFile = nil
      }
    }
    .onChange(of: viewModel.roomId) { _, _ in
      previewImage = nil
      chatFile = nil
    }
    .modifier(ChatFilePresentation(selection: $chatFile, members: viewModel.isVisible ? members : []))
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
    if editor.token != nil { editor.dismiss(); return }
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
      Image(systemName: "lock.slash").font(.largeTitle).foregroundStyle(FleetPalette.secondary)
      Text(strings.unavailableRoom)
        .fleetFont(.subheadline).foregroundStyle(FleetPalette.secondary).multilineTextAlignment(.center)
      if !isSplit {
        Button(strings.close) { onClose() }.fleetFont(.body).buttonStyle(.borderedProminent)
      }
    }
    .padding(24)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  // Full bleed (6272638ac taskforce.css): the ledger runs behind the floating header
  // up through the status bar and fades above the composer.
  private var roomContent: some View {
    ledgerArea
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .mobileHomeFloatingHeader(veil: ConversationCanvas.color) {
        headerBar.taskForcePosition { .init(header: $0.maxY) }
      }
      .safeAreaInset(edge: .bottom, spacing: 0) {
        TaskForceComposerView(
          viewModel: viewModel,
          memberNames: memberNames,
          avatarBook: avatarBook,
          strings: strings,
          editor: editor,
          jumpToUnread: { jump = TaskForceJump(seq: nil) },
          onDidSend: { scrollToBottomToken &+= 1 }
        )
        .frame(maxWidth: columnMaxWidth)
        .frame(maxWidth: .infinity)
        .taskForcePosition { .init(dock: $0.minY) }
        .background(
          ConversationCanvas.color
            .ignoresSafeArea(.container, edges: .bottom)
            .overlay(alignment: .top) {
              LinearGradient(
                stops: [
                  .init(color: ConversationCanvas.color.opacity(0), location: 0),
                  .init(color: ConversationCanvas.color.opacity(0.24), location: 0.38),
                  .init(color: ConversationCanvas.color.opacity(0.72), location: 0.76),
                  .init(color: ConversationCanvas.color, location: 1),
                ],
                startPoint: .top,
                endPoint: .bottom
              )
              .frame(height: MobileHomeBottomVeil.fadeHeight)
              .offset(y: -MobileHomeBottomVeil.fadeHeight)
              .allowsHitTesting(false)
              .accessibilityHidden(true)
            }
        )
      }
      .onPreferenceChange(TaskForcePositions.self) { next in
        positions = next
        observeViewport(next)
      }
      .onChange(of: scenePhase) { _, _ in observeViewport(positions) }
      .onChange(of: detailsSheetTab) { _, _ in observeViewport(positions) }
      .onChange(of: positioned) { _, _ in observeViewport(positions) }
  }

  private func observeViewport(_ frames: TaskForcePositions.Value) {
    guard positioned, scenePhase == .active, detailsSheetTab == nil, previewImage == nil, !leaving,
          let top = frames.header, let bottom = frames.dock, bottom > top else { return }
    let near = frames.bottom.map { $0 <= bottom + 40 } ?? false
    if near != isNearBottom { isNearBottom = near }
    viewModel.followingLatest = near
    if let last = frames.replies.compactMap({ seq, frame in
      frame.maxY > top && frame.minY < bottom ? seq : nil
    }).max() {
      viewModel.markVisible(through: last)
    }
  }

  private var headerBar: some View {
    HStack(alignment: .top, spacing: 10) {
      MobileHomeFloatingCircleButton(
        accessibilityLabel: isSplit ? strings.menu : strings.back,
        accessibilityIdentifier: isSplit ? "taskforceMenuButton" : "taskforceBackButton"
      ) {
        if isSplit { onOpenDrawer?() } else { handleBackAction() }
      } icon: {
        if isSplit {
          MobileHomeMenuGlyph()
        } else {
          Image(systemName: "chevron.left")
            .font(.system(size: 16, weight: .semibold))
            .foregroundStyle(FleetPalette.text)
        }
      }

      Spacer(minLength: 8)

      Button { detailsSheetTab = .members } label: {
        VStack(spacing: 4) {
          TaskForceAvatarStack(
            members: members, avatarBook: avatarBook, judging: Set(viewModel.judging), size: 44
          )
          HStack(spacing: 5) {
            Text(roomName)
              .fleetFont(.subheadline, weight: .semibold)
              .foregroundStyle(FleetPalette.text)
              .lineLimit(1)
            if !members.isEmpty {
              Text("· \(strings.memberCount(members.count))")
                .fleetFont(.caption1)
                .foregroundStyle(FleetPalette.secondary)
                .lineLimit(1)
            }
            Image(systemName: "chevron.right")
              .font(.caption2)
              .foregroundStyle(FleetPalette.secondary)
              .accessibilityHidden(true)
          }
          .padding(.horizontal, 12)
          .padding(.vertical, 5)
          .background(MobileHomePalette.elevatedSurface, in: Capsule())
          .overlay(
            Capsule()
              .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
          )
        }
      }
      .buttonStyle(MobileHomePressScaleStyle())
      .accessibilityLabel(strings.portraitAccessibilityLabel(name: roomName, memberCount: members.count))
      .accessibilityIdentifier("taskforcePortraitButton")

      Spacer(minLength: 8)

      MobileHomeFloatingCircleButton(
        accessibilityLabel: strings.overview,
        accessibilityIdentifier: "taskforceInfoButton"
      ) {
        detailsSheetTab = .info
      } icon: {
        Image(systemName: "info.circle")
          .font(.system(size: 17, weight: .medium))
          .foregroundStyle(FleetPalette.text)
      }
    }
    .padding(.horizontal, 16)
    .padding(.top, 8)
    .padding(.bottom, 8)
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
                Text(strings.loadFailed).fleetFont(.subheadline).foregroundStyle(FleetPalette.secondary).multilineTextAlignment(.center)
                Button(strings.retry) { Task { await viewModel.load() } }.fleetFont(.body).buttonStyle(.borderedProminent)
              }
              .frame(maxWidth: .infinity).padding(.vertical, 32)
            } else if viewModel.entries.isEmpty && viewModel.pendingSend == nil {
              Text(strings.emptyRoom).fleetFont(.subheadline).foregroundStyle(FleetPalette.secondary)
                .frame(maxWidth: .infinity).padding(.vertical, 36)
            } else {
              ForEach(TaskForceTimelineRow.rows(entries: viewModel.entries, folds: viewModel.folds,
                                                expanded: expanded, boundary: viewModel.boundarySeq)) { row in
                timelineRow(row).id(row.id)
              }
            }
            if let pending = viewModel.pendingSend {
              pendingBubble(pending).id("pending-\(pending.id)")
            }
            Color.clear.frame(height: 1).id("bottom-anchor")
              .taskForcePosition { .init(bottom: $0.maxY) }
          }
          .frame(maxWidth: columnMaxWidth)
          .frame(maxWidth: .infinity)
          .padding(.horizontal, horizontalSizeClass == .regular ? 24 : 16)
          .padding(.top, 12)
          .padding(.bottom, 8)
        }
        .scrollDismissesKeyboard(.immediately)
        .accessibilityLabel(strings.logAccessibilityLabel)
        .task(id: viewModel.isLoaded) {
          guard viewModel.isLoaded else { return }
          if viewModel.unreadCount > 0, await viewModel.loadFirstUnread() != nil {
            await Task.yield()
            proxy.scrollTo("unread", anchor: .top)
          } else {
            scrollToBottom(proxy: proxy, animated: false)
          }
          try? await Task.sleep(for: .milliseconds(100))
          guard !Task.isCancelled else { return }
          positioned = true
        }
        .task(id: jump) {
          guard let request = jump else { return }
          let target: Int?
          if let seq = request.seq {
            await viewModel.loadThrough(seq)
            target = seq
          } else {
            target = await viewModel.loadFirstUnread()
          }
          guard let seq = target, viewModel.bySeq[seq] != nil, !Task.isCancelled else { return }
          if let group = viewModel.folds.foldedEntryToTarget[seq] { expanded.insert(group) }
          try? await Task.sleep(for: .milliseconds(40))
          guard !Task.isCancelled else { return }
          proxy.scrollTo("entry-\(seq)", anchor: .center)
          highlight = seq
          try? await Task.sleep(for: .milliseconds(1100))
          if !Task.isCancelled { highlight = nil }
        }
        .onChange(of: viewModel.entries.last?.seq) { _, _ in
          if positioned && isNearBottom { scrollToBottom(proxy: proxy, animated: true) }
        }
        .onChange(of: viewModel.isLoadingOlder) { _, loading in
          if !loading, let anchor = scrollAnchorSeq {
            scrollAnchorSeq = nil
            proxy.scrollTo("entry-\(anchor)", anchor: .top)
          }
        }
        .onChange(of: scrollToBottomToken) { _, _ in
          scrollToBottom(proxy: proxy, animated: true)
        }

        if !isNearBottom && !viewModel.entries.isEmpty {
          Button { scrollToBottom(proxy: proxy, animated: true) } label: {
            Image(systemName: "chevron.down")
              .font(.system(size: 13, weight: .semibold))
              .foregroundStyle(FleetPalette.text)
              .padding(.horizontal, 11)
              .padding(.vertical, 10)
              .background(.regularMaterial, in: Capsule())
              .shadow(color: .black.opacity(colorScheme == .dark ? 0.35 : 0.12), radius: 6, y: 2)
          }
          .buttonStyle(.plain)
          .padding(.trailing, 16)
          .padding(.bottom, 12)
          .accessibilityLabel(strings.jumpToBottom)
          .transition(reduceMotion ? .opacity : .scale(scale: 0.85).combined(with: .opacity))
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
        .background(FleetPalette.panel, in: Capsule())
      }
      .disabled(viewModel.isLoadingOlder)
      .accessibilityIdentifier("taskforceLoadOlderButton")
      Spacer()
    }
  }

  @ViewBuilder
  private func timelineRow(_ row: TaskForceTimelineRow) -> some View {
    switch row {
    case .entry(let entry):
      entryRow(entry)
        .background(Color.accentColor.opacity(highlight == entry.seq ? 0.14 : 0), in: RoundedRectangle(cornerRadius: 18))
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: highlight)
        .taskForcePosition { frame in
          isCountableTaskforceReply(entry) ? .init(replies: [entry.seq: frame]) : .init()
        }
    case .fold(let target):
      let replies = viewModel.folds.groupsByTargetSeq[target] ?? []
      let authors = replies.compactMap(\.commodoreId).reduce(into: [String]()) {
        if !$0.contains($1) { $0.append($1) }
      }
      let open = expanded.contains(target)
      Button {
        if open { expanded.remove(target) } else { expanded.insert(target) }
      } label: {
        HStack(spacing: 6) {
          Text(strings.fold(count: replies.count, expanded: open, authors: authors.map(disambiguatedName).joined(separator: ", ")))
            .fleetFont(.caption1, weight: .medium).lineLimit(2)
          Image(systemName: open ? "chevron.up" : "chevron.down").font(.caption2)
        }
        .foregroundStyle(FleetPalette.secondary)
        .frame(maxWidth: .infinity, minHeight: 40)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityIdentifier("taskforceFold:\(target)")
    case .boundary:
      HStack(spacing: 10) {
        Rectangle().frame(height: 0.5)
        Text(strings.boundary).fleetFont(.caption1, weight: .semibold).fixedSize()
        Rectangle().frame(height: 0.5)
      }
      .foregroundStyle(Color.accentColor)
    }
  }

  private func referenceButton(_ seq: Int, replaces: Bool) -> some View {
    Button { jump = TaskForceJump(seq: seq) } label: {
      Text(strings.reference(seq, text: viewModel.bySeq[seq]?.text, replaces: replaces))
        .fleetFont(.caption1, weight: .medium)
        .foregroundStyle(replaces ? accent.ink.opacity(0.8) : FleetPalette.secondary)
        .lineLimit(1)
        .truncationMode(!replaces && strings.isKorean ? .middle : .tail)
        .padding(.vertical, 4).contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier("taskforceSource:\(seq)")
  }

  @ViewBuilder
  private func personBody(_ text: String, mentions: [String]) -> some View {
    let references = mentions.map { id in
      ComposerCandidate(id: id, name: resolveName(id), label: disambiguatedName(id))
    }
    let document = ComposerDocument.message(text, references: references)
    if document.chips.isEmpty {
      Text(verbatim: text).font(.system(size: scaledMessageSize))
        .lineSpacing(scaledMessageSize * 0.25).foregroundStyle(accent.ink).textSelection(.enabled)
    } else {
      ReferenceTextView(document: .constant(document), candidates: references,
                        avatar: { id in AnyView(TaskForceMemberAvatar(commodoreId: id, avatarBook: avatarBook, size: 16)) },
                        fontSize: scaledMessageSize, foreground: UIColor(accent.ink))
    }
  }

  @ViewBuilder
  private func entryRow(_ entry: TaskForceEntry) -> some View {
    switch entry.kind {
    case "system" where entry.code == "topic-changed": TaskForceTopicChange(entry: entry, strings: strings)
    case "system": systemEntryRow(entry)
    case "person": personEntryRow(entry)
    default: commodoreEntryRow(entry)
    }
  }

  private func systemEntryRow(_ entry: TaskForceEntry) -> some View {
    let text = strings.systemText(code: entry.code, text: entry.text, mentions: entry.mentions, resolveName: resolveName)
    let isWarn = entry.code == "chain-paused"
    return Text(text)
      .fleetFont(.caption1)
      .foregroundStyle(isWarn ? FleetPalette.warn : Color.secondary)
      .multilineTextAlignment(.center)
      .padding(.horizontal, 12)
      .padding(.vertical, 4)
      .frame(maxWidth: .infinity, alignment: .center)
  }

  private func personEntryRow(_ entry: TaskForceEntry) -> some View {
    HStack(spacing: 0) {
      Spacer(minLength: 48)
      VStack(alignment: .trailing, spacing: 4) {
        VStack(alignment: .leading, spacing: 6) {
          if let target = entry.supersedes { referenceButton(target, replaces: true) }
          if !entry.text.isEmpty { personBody(entry.text, mentions: entry.mentions) }
          if !entry.images.isEmpty {
            taskForceEntryImages(entry, foreground: accent.ink)
          }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(accent.bubble, in: RoundedRectangle(cornerRadius: bubbleRadius, style: .continuous))
        .contextMenu {
          if !entry.text.isEmpty {
            Button {
              UIPasteboard.general.string = entry.text
            } label: {
              Label(strings.copyAction, systemImage: "doc.on.doc")
            }
          }
        }
        let clock = strings.clockTime(ms: entry.at)
        if !clock.isEmpty {
          Text(clock)
            .fleetFont(.caption2)
            .foregroundStyle(FleetPalette.secondary)
            .monospacedDigit()
            .padding(.trailing, 4)
        }
      }
      .frame(maxWidth: 680, alignment: .trailing)
    }
  }

  private func commodoreEntryRow(_ entry: TaskForceEntry) -> some View {
    let speakerId = entry.commodoreId ?? ""
    let admiral = entry.kind == "admiral"
    let speakerName = admiral ? strings.admiral : disambiguatedName(speakerId)
    return HStack(alignment: .top, spacing: 10) {
      if admiral {
        Image(systemName: "star.fill").font(.system(size: 18, weight: .bold))
          .foregroundStyle(.orange).frame(width: 30, height: 30)
          .background(Color.orange.opacity(0.12), in: Circle())
      } else if !speakerId.isEmpty {
        TaskForceMemberAvatar(commodoreId: speakerId, avatarBook: avatarBook, size: 30)
      }
      VStack(alignment: .leading, spacing: 5) {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          Text(speakerName).fleetFont(.caption1, weight: .semibold).foregroundStyle(admiral ? FleetPalette.warn : FleetPalette.text)
          let clock = strings.clockTime(ms: entry.at)
          if !clock.isEmpty {
            Text(clock).fleetFont(.caption2).foregroundStyle(FleetPalette.secondary).monospacedDigit()
          }
        }
        VStack(alignment: .leading, spacing: 6) {
          if let source = replySourceSeq(entry) { referenceButton(source, replaces: false) }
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
              imageLoader: viewModel.markdownImageLoader,
              openFile: entry.kind == "commodore" ? chatFiles?.opener(
                for: speakerId, members: { viewModel.currentMemberIds }, selection: $chatFile
              ) : nil
            )
            FleetMessageBodyView(
              raw: entry.text, isStreaming: false, openui: true, isKorean: strings.isKorean,
              fontSize: scaledMessageSize, foreground: agentInk, ports: entryPorts
            )
          }
          if !entry.images.isEmpty { taskForceEntryImages(entry, foreground: .secondary) }
          if shouldShowTaskforceRecipients(entry, members: members) {
            Divider()
            ScrollView(.horizontal, showsIndicators: false) {
              HStack(spacing: 12) {
                ForEach(entry.mentions, id: \.self) { id in
                  HStack(spacing: 4) {
                    TaskForceMemberAvatar(commodoreId: id, avatarBook: avatarBook, size: 16)
                    Text(disambiguatedName(id)).fleetFont(.caption2).foregroundStyle(FleetPalette.secondary)
                  }
                }
              }
            }
            .scrollBounceBehavior(.basedOnSize)
          }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 13)
        .background(FleetPalette.agentBubble, in: RoundedRectangle(cornerRadius: bubbleRadius, style: .continuous))
        .contextMenu {
          if !entry.text.isEmpty {
            Button { UIPasteboard.general.string = entry.text } label: {
              Label(strings.copyAction, systemImage: "doc.on.doc")
            }
          }
        }
        .frame(maxWidth: 680, alignment: .leading)
        ForEach(Array(entry.actions.enumerated()), id: \.offset) { _, action in
          Button {
            if !speakerId.isEmpty { onOpenObjective?(speakerId, action.objectiveId) }
          } label: {
            HStack(spacing: 8) {
              Image(systemName: "flag.fill").font(.caption).foregroundStyle(FleetPalette.text)
              Text(action.title.isEmpty ? action.objectiveId : action.title)
                .fleetFont(.footnote, weight: .medium).foregroundStyle(FleetPalette.text).lineLimit(2).multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
              Spacer(minLength: 4)
              Text(strings.openObjective).fleetFont(.caption1, weight: .semibold).foregroundStyle(FleetPalette.text)
            }
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(MobileHomePalette.elevatedSurface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
              RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
            )
          }
          .buttonStyle(.plain)
        }
      }
      Spacer(minLength: 24)
    }
  }

  private func pendingBubble(_ pending: TaskForceRoomViewModel.PendingSend) -> some View {
    HStack(spacing: 0) {
      Spacer(minLength: 48)
      VStack(alignment: .trailing, spacing: 4) {
        HStack(spacing: 8) {
          personBody(pending.text, mentions: pending.mentions)
          ProgressView().controlSize(.mini).tint(accent.ink)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(accent.bubble.opacity(0.72), in: RoundedRectangle(cornerRadius: bubbleRadius, style: .continuous))
      }
      .frame(maxWidth: 680, alignment: .trailing)
    }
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
                    Text(disambiguatedName(id)).fleetFont(.body, weight: .medium).foregroundStyle(FleetPalette.text)
                    Spacer()
                    if judging.contains(id) {
                      Text(strings.judgingLabel(names: [])).fleetFont(.caption1).foregroundStyle(FleetPalette.secondary)
                    }
                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(FleetPalette.tertiary)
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
        FleetPalette.canvas.ignoresSafeArea()
        if let uiImage = decodedImage {
          Image(uiImage: uiImage)
            .resizable()
            .scaledToFit()
            .padding()
        } else if failed {
          VStack(spacing: 12) {
            Image(systemName: "exclamationmark.triangle")
              .font(.largeTitle)
              .foregroundStyle(FleetPalette.secondary)
            Text(isKorean ? "이미지를 불러오지 못했어요." : "Couldn't load image.")
              .fleetFont(.subheadline)
              .foregroundStyle(FleetPalette.text)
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
