import SwiftUI

struct OwnerConversationRequest: Equatable {
  var draft: String? = nil
  var objectiveId: String? = nil
  var showsMail = false
}

extension EnvironmentValues {
  /// Optional avatar book for drawing the detail hero at full resolution. Without it the hero
  /// enlarges the conversation header's own avatar, which already carries the real look.
  @Entry var commodoreDetailAvatarBook: [String: MongleLook]? = nil
  // The detail and Home must show the same pending requests and open them in the same login.
  @Entry var commodoreAttentionProjection: AttentionProjection? = nil
  @Entry var openCommodoreAttention: (AttentionRow) -> Void = { _ in }
  @Entry var openCommodoreBoard: (String) -> Void = { _ in }
  @Entry var commodoreSessionBoard: ObjectiveBrowserStore? = nil
  @Entry var commodoreArchive: ArchiveSearchHomeAssembler? = nil
}

/// Tapping the conversation avatar opens the Commodore detail screen (6272638ac `CommodoreMobileProfile`):
/// a large avatar, the name and status, then grouped section rows each with its current value. Each row
/// opens its section one step further; back goes section → detail → conversation. The cover keeps the
/// conversation, its scroll position and its unsent draft mounted underneath.
struct CommodoreToolsMenu<LabelView: View, AvatarView: View>: View {
  let session: ConsoleSessionHandle
  let commodore: CommodoreSummary
  let isKorean: Bool
  @Binding var request: OwnerConversationRequest?
  let avatar: () -> AvatarView
  @ViewBuilder let label: () -> LabelView
  @State private var isPresented = false
  @Environment(\.horizontalSizeClass) private var horizontalSizeClass
  @Environment(\.openConversationList) private var openConversationList

  var body: some View {
    Button {
      if session.isValid { isPresented = true }
    } label: { label() }
    .buttonStyle(.plain)
    .accessibilityAddTraits(.isButton)
    .accessibilityHint(isKorean ? "사령관 세부 열기" : "Open Commodore details")
    .modifier(CommodoreDetailPresentation(isPresented: $isPresented, asSheet: horizontalSizeClass == .regular) {
      CommodoreDetailScreen(
        session: session,
        commodore: commodore,
        isKorean: isKorean,
        avatar: avatar,
        onClose: { isPresented = false },
        onRequest: { next in
          isPresented = false
          request = next
        }
      )
      .environment(\.locale, Locale(identifier: isKorean ? "ko" : "en"))
      .environment(\.openConversationList, openConversationList.map { open in { isPresented = false; open() } })
    })
  }
}

/// Phones get a full page like the web detail; the iPad split keeps the conversation visible beside a sheet.
private struct CommodoreDetailPresentation<Detail: View>: ViewModifier {
  @Binding var isPresented: Bool
  let asSheet: Bool
  @ViewBuilder let detail: () -> Detail

  func body(content: Content) -> some View {
    if asSheet {
      content.sheet(isPresented: $isPresented, content: detail)
    } else {
      content.fullScreenCover(isPresented: $isPresented, content: detail)
    }
  }
}

// MARK: - Detail

/// The detail rows in 6272638ac `CommodoreMobileProfile` order: the first card is map · sessions · theaters ·
/// routines, the second info · settings.
enum CommodoreDetailSection: String, Hashable, CaseIterable {
  case map, sessions, theaters, routines, info, settings

  static let firstCard: [CommodoreDetailSection] = [.map, .sessions, .theaters, .routines]
  static let secondCard: [CommodoreDetailSection] = [.info, .settings]

  var icon: String {
    switch self {
    case .map: "point.3.connected.trianglepath.dotted"
    case .sessions: "scope"
    case .theaters: "folder"
    case .routines: "clock"
    case .info: "info.circle"
    case .settings: "gearshape"
    }
  }

  /// 6272638ac i18n: `commodore.edge.network`, `commodore.tabs.*`, `commodore.mobile.theaters`.
  func title(_ ko: Bool) -> String {
    switch self {
    case .map: ko ? "신경망" : "Network"
    case .sessions: ko ? "지휘관 세션" : "Commander sessions"
    case .theaters: ko ? "작전 구역" : "Theaters"
    case .routines: ko ? "루틴" : "Routines"
    case .info: ko ? "정보" : "Info"
    case .settings: ko ? "설정" : "Settings"
    }
  }

  var accessibilityIdentifier: String { "commodoreDetailRow.\(rawValue)" }
}

/// Row values and the usage line, from the stores the detail screen already reads (6272638ac wording).
enum CommodoreDetailValues {
  static func theaters(_ labels: [String], isKorean: Bool) -> String? {
    if labels.count == 1 { return labels[0] }
    if labels.count > 1 { return count(labels.count, isKorean: isKorean) }
    return nil
  }

  static func routines(enabled: Int, isKorean: Bool) -> String {
    isKorean ? "\(enabled)개 켜짐" : "\(enabled) enabled"
  }

  static func count(_ n: Int, isKorean: Bool) -> String { isKorean ? "\(n)개" : "\(n)" }

  /// `사용 · 세션 N · 누적 $X.XX` — the foot shows sessions and cost only..
  static func usage(sessionCount: Int, costUsd: Double, isKorean: Bool) -> String {
    let cost = String(format: "%.2f", costUsd)
    return isKorean
      ? "사용 · 세션 \(sessionCount) · 누적 $\(cost)"
      : "Usage · session \(sessionCount) · total $\(cost)"
  }
}

private struct CommodoreDetailScreen<AvatarView: View>: View {
  let session: ConsoleSessionHandle
  let commodore: CommodoreSummary
  let isKorean: Bool
  let avatar: () -> AvatarView
  let onClose: () -> Void
  let onRequest: (OwnerConversationRequest) -> Void

  @StateObject private var profile: CommodoreProfileStore
  @StateObject private var memory: CommodoreMemoryStore
  @StateObject private var routines: CommodoreRoutinesStore
  @State private var path: [CommodoreDetailSection] = []
  @State private var showLookSheet = false
  @State private var sessionsValue: String?
  @Environment(\.commodoreAttentionProjection) private var attentionProjection
  @Environment(\.openCommodoreBoard) private var openBoard
  @Environment(\.commodoreArchive) private var archive
  @State private var showArchive = false
  @State private var modelTarget: ProfileModelTarget?
  @State private var confirmsClear = false
  @State private var clearedNotice = false
  @State private var showsContextDetail = false
  @Environment(\.commodoreDetailAvatarBook) private var avatarBook
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @Environment(\.scenePhase) private var scenePhase

  private static var heroSize: CGFloat { 104 }

  init(
    session: ConsoleSessionHandle,
    commodore: CommodoreSummary,
    isKorean: Bool,
    avatar: @escaping () -> AvatarView,
    onClose: @escaping () -> Void,
    onRequest: @escaping (OwnerConversationRequest) -> Void
  ) {
    self.session = session
    self.commodore = commodore
    self.isKorean = isKorean
    self.avatar = avatar
    self.onClose = onClose
    self.onRequest = onRequest
    _profile = StateObject(wrappedValue: CommodoreProfileStore(session: session, commodoreId: commodore.commodoreId))
    _memory = StateObject(wrappedValue: CommodoreMemoryStore(session: session, commodoreId: commodore.commodoreId))
    _routines = StateObject(wrappedValue: CommodoreRoutinesStore(session: session, commodoreId: commodore.commodoreId))
  }

  private var strings: ProfileStrings { ProfileStrings(languageCode: isKorean ? "ko" : "en") }

  var body: some View {
    NavigationStack(path: $path) {
      root
        .navigationDestination(for: CommodoreDetailSection.self) { section in
          destination(section)
        }
    }
    .onDisappear {
      memory.stop()
      routines.stop()
    }
  }

  // MARK: Root

  private var root: some View {
    ScrollView {
      VStack(spacing: 24) {
        hero
        contextCard
        modelCard
        cards
        clearCard
      }
      .padding(.horizontal, FleetSpace.screen)
      .padding(.top, FleetSpace.s)
      .padding(.bottom, 32)
      .frame(maxWidth: 560)
      .frame(maxWidth: .infinity)
    }
    .background(FleetPalette.canvas.ignoresSafeArea())
    .tint(FleetPalette.text)
    .navigationTitle(name)
    .navigationBarTitleDisplayMode(.inline)
    .accessibilityAction(.escape, onClose)
    .accessibilityIdentifier("commodoreDetailView")
    .fleetPushedBar {
      CommodoreBar(title: isKorean ? "사령관" : "Commodore", backLabel: isKorean ? "대화로 돌아가기" : "Back to conversation",
                   backId: "commodoreDetailBackButton", onBack: onClose)
    }
    .refreshable { await refresh() }
    .task { await load() }
    .onAppear {
      memory.start()
      routines.start()
    }
    // A finished turn moves the context figure; the roster already hears about it.
    .onChange(of: commodore.run.phase) { _, _ in Task { await profile.refreshState() } }
    .task(id: attentionProjection?.rows(for: commodore.commodoreId)) { await loadSessionsValue() }
    .modifier(ProfileModelSheets(store: profile, target: $modelTarget))
    .modifier(CommodoreLookEditing(store: profile, isPresented: $showLookSheet))
    .alert(clearStrings.clearHistoryConfirmTitle, isPresented: $confirmsClear) {
      Button(strings.cancel, role: .cancel) {}
      Button(clearStrings.clearHistoryConfirmAction, role: .destructive) {
        Task { clearedNotice = await profile.clearTranscript() }
      }
    } message: {
      Text(clearStrings.clearHistoryConfirmMessage)
    }
  }

  private var clearStrings: ConversationStrings { ConversationStrings(language: isKorean ? .ko : .en) }

  /// The editor opens only on loaded values: the stored alias (profile) and the stored avatar book. Before
  /// either arrives the button stays disabled, so a fallback name or look never stands in for the real one.
  private var canEditLook: Bool {
    profile.view != nil && avatarBook != nil && MongleSpec.shared != nil
      && !profile.isSaving && session.accessGrade == .full
  }

  private var hero: some View {
    VStack(spacing: 8) {
      heroAvatar
        .frame(width: Self.heroSize, height: Self.heroSize)
        .accessibilityHidden(true)
        .padding(.bottom, 4)

      Text(name)
        .fleetText(.title, weight: .medium)
        .foregroundStyle(FleetPalette.text)
        .multilineTextAlignment(.center)
        .lineLimit(3)
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("commodoreDetailName")

      if statusIsError {
        Text(statusText)
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.coral)
          .multilineTextAlignment(.center)
          .accessibilityIdentifier("commodoreDetailStatus")
      }

      if profile.view == nil, let error = profile.errorMessage {
        Label(error, systemImage: "exclamationmark.triangle")
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.secondary)
          .multilineTextAlignment(.center)
      }

      Button {
        showLookSheet = true
      } label: {
        Text(isKorean ? "편집" : "Edit")
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.text)
          .padding(.horizontal, FleetSpace.l)
          .frame(minHeight: 36)
          .background(FleetPalette.raised, in: Capsule())
          .frame(minHeight: FleetSpace.touch)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(!canEditLook)
      .accessibilityLabel(isKorean ? "\(name)의 이름·모양 바꾸기" : "Change \(name)'s name and look")
      .accessibilityIdentifier("commodoreDetailEditButton")
    }
    .frame(maxWidth: .infinity)
    .padding(.top, 8)
  }

  @ViewBuilder
  private var heroAvatar: some View {
    if let avatarBook, let spec = MongleSpec.shared {
      let look = spec.resolveLook(forCommodoreId: commodore.commodoreId, in: avatarBook)
      let preset = spec.preset(forBase: look.base)
      MongleAvatarView(input: MongleAvatarInput(
        baseId: look.base,
        tone: look.tone,
        role: "commodore",
        state: spec.stateName(for: commodore.run.phase),
        activity: spec.activityName(for: commodore.run, isQuaker: preset.morph > 0),
        size: Self.heroSize
      ))
    } else {
      // The header avatar is drawn at 44pt; enlarge it so the hero keeps the real look and live state.
      avatar()
        .frame(width: 44, height: 44)
        .scaleEffect(Self.heroSize / 44)
        .frame(width: Self.heroSize, height: Self.heroSize)
    }
  }

  // MARK: Context, models, history

  @ViewBuilder
  private var contextCard: some View {
    if let view = profile.view {
      let context = view.run.context
      let title = isKorean ? "컨텍스트" : "Context"
      Button { showsContextDetail.toggle() } label: {
        VStack(alignment: .leading, spacing: FleetSpace.s) {
          ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline) { contextHeading(title, context) }
            VStack(alignment: .leading, spacing: 2) { contextHeading(title, context) }
          }
          if let context {
            ProgressView(value: min(1, context.ratio))
              .tint(context.tone == .critical ? FleetPalette.coral : context.tone == .warning ? FleetPalette.warn : FleetPalette.aurora)
              .accessibilityHidden(true)
          }
          if showsContextDetail {
            let notes = (context.map(contextNotes)
              ?? [isKorean ? "이 세션은 아직 한 턴도 돌지 않았어요." : "This session has not run a turn."]) + [usage].compactMap { $0 }
            ForEach(notes, id: \.self) { note in
              Text(note)
                .fleetText(.aux)
                .foregroundStyle(FleetPalette.secondary)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
            }
          }
        }
        .fleetCard()
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityElement(children: .combine)
      .accessibilityHint(showsContextDetail ? (isKorean ? "자세한 내용 접기" : "Hide details") : (isKorean ? "자세한 내용 보기" : "Show details"))
      .accessibilityIdentifier("commodoreDetailContext")
    }
  }

  @ViewBuilder
  private func contextHeading(_ title: String, _ context: ProfileContextUsage?) -> some View {
    Text(title).fleetText(.body).foregroundStyle(FleetPalette.text)
    Spacer(minLength: 8)
    if context == nil {
      Text(isKorean ? "측정 전" : "Not measured yet").fleetText(.aux).foregroundStyle(FleetPalette.secondary)
    }
    if let context {
      let sizes = "\(ProfileContextUsage.tokens(context.occupied)) / \(ProfileContextUsage.tokens(context.window))"
      let estimate = context.estimated ? (isKorean ? "추정 " : "Estimate ") : ""
      Text("\(context.percent)% · \(estimate)\(sizes)")
        .fleetText(.aux, weight: .medium)
        .monospacedDigit()
        .foregroundStyle(context.tone == .critical ? FleetPalette.coral : context.tone == .warning ? FleetPalette.warn : FleetPalette.secondary)
    }
  }

  private func contextNotes(_ context: ProfileContextUsage) -> [String] {
    var notes: [String] = []
    let top = context.slices.sorted { $0.tokens > $1.tokens }.prefix(3)
    if !top.isEmpty {
      let names = isKorean
        ? ["Messages": "대화", "Conversation and other": "대화와 기타", "MCP tools": "MCP 도구", "System prompt": "시스템 프롬프트",
           "Skills": "스킬", "System tools": "시스템 도구", "Memory files": "메모리 파일"] : [:]
      notes.append(top.map { "\(names[$0.name] ?? $0.name) \(ProfileContextUsage.tokens($0.tokens))" }.joined(separator: " · "))
    }
    if let percent = context.compactPercent {
      notes.append(isKorean
        ? "대화가 창의 \(percent)%에 닿으면 사령관이 같은 세션에서 대화 요약을 요청해요. 값은 마지막 턴 기준이에요."
        : "When the conversation reaches \(percent)% of the window, the Commodore requests a summary in the same session. Figures are from the last turn.")
    }
    return notes
  }

  /// The two models change from here in one step (the Console keeps them on its context rail).
  @ViewBuilder
  private var modelCard: some View {
    if let view = profile.view {
      VStack(spacing: 0) {
        actionRow(strings.commodoreModelLabel, icon: "cpu", value: profile.commodoreModelSummary(view), id: "commodoreDetailModel") {
          modelTarget = .commodore
        }
        SettingsRowLine(inset: 52)
        actionRow(strings.commanderModelLabel, icon: "arrow.triangle.branch", value: profile.commanderModelSummary(view),
                  id: "commodoreDetailCommanderModel") {
          modelTarget = .commander
        }
      }
      .background(FleetPalette.card)
      .clipShape(RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
      .disabled(profile.isSaving || !profile.canEdit)
    }
  }

  @ViewBuilder
  private var clearCard: some View {
    if profile.view != nil, profile.canEdit {
      VStack(alignment: .leading, spacing: 8) {
        Button(role: .destructive) {
          clearedNotice = false
          confirmsClear = true
        } label: {
          rowBody(icon: "eraser", label: isKorean ? "대화 기록 지우기" : "Clear conversation", value: nil, tint: FleetPalette.coral) {
            if profile.isSaving { ProgressView() }
          }
        }
        .buttonStyle(CommodoreDetailRowStyle())
        .background(FleetPalette.card)
        .clipShape(RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
        .disabled(profile.isSaving)
        .accessibilityIdentifier("commodoreDetailClear")
        if clearedNotice {
          Label(isKorean ? "대화 기록을 지웠어요." : "Conversation cleared.", systemImage: "checkmark.circle.fill")
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
        } else if let error = profile.errorMessage {
          Label(error, systemImage: "exclamationmark.triangle.fill").fleetText(.aux).foregroundStyle(FleetPalette.coral)
        }
      }
    }
  }

  private func actionRow(_ label: String, icon: String, value: String, id: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      rowBody(icon: icon, label: label, value: value) { rowChevron }
    }
    .buttonStyle(CommodoreDetailRowStyle())
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(label)
    .accessibilityValue(value)
    .accessibilityAddTraits(.isButton)
    .accessibilityIdentifier(id)
  }

  private var cards: some View {
    VStack(spacing: 16) {
      card(CommodoreDetailSection.firstCard)
      card(CommodoreDetailSection.secondCard)
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(isKorean ? "사령관 구역" : "Commodore sections")
  }

  private func card(_ sections: [CommodoreDetailSection]) -> some View {
    VStack(spacing: 0) {
      ForEach(Array(sections.enumerated()), id: \.element) { index, section in
        if index > 0 {
          SettingsRowLine(inset: 52)
        }
        row(section)
      }
    }
    .background(FleetPalette.card)
    .clipShape(RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
  }

  private func row(_ section: CommodoreDetailSection) -> some View {
    let value = value(for: section)
    return Button {
      guard session.isValid, path.last != section else { return }
      path.append(section)
    } label: {
      rowBody(icon: section.icon, label: section.title(isKorean), value: value) { rowChevron }
    }
    .buttonStyle(CommodoreDetailRowStyle())
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(section.title(isKorean))
    .accessibilityValue(value ?? "")
    .accessibilityAddTraits(.isButton)
    .accessibilityIdentifier(section.accessibilityIdentifier)
  }

  private func rowBody<Trailing: View>(
    icon: String, label: String, value: String?, tint: Color = FleetPalette.text, @ViewBuilder trailing: () -> Trailing
  ) -> some View {
    let stacked = dynamicTypeSize.isAccessibilitySize
    return HStack(spacing: 12) {
      Image(systemName: icon)
        .font(.system(size: 18))
        .foregroundStyle(tint)
        .frame(width: 24)
        .accessibilityHidden(true)

      if stacked {
        VStack(alignment: .leading, spacing: 2) {
          rowLabel(label, tint: tint)
          if let value { rowValue(value) }
        }
        Spacer(minLength: 8)
      } else {
        rowLabel(label, tint: tint)
        Spacer(minLength: 8)
        if let value { rowValue(value) }
      }
      trailing()
    }
    .padding(.horizontal, FleetSpace.l)
    .padding(.vertical, FleetSpace.s)
    .frame(minHeight: 54)
    .contentShape(Rectangle())
  }

  private var rowChevron: some View {
    Image(systemName: "chevron.right")
      .font(.system(size: 13, weight: .semibold))
      .foregroundStyle(FleetPalette.secondary)
      .accessibilityHidden(true)
  }

  private func rowLabel(_ text: String, tint: Color) -> some View {
    Text(text)
      .fleetText(.body)
      .foregroundStyle(tint)
      .lineLimit(2)
  }

  private func rowValue(_ value: String) -> some View {
    Text(value)
      .fleetText(.aux)
      .foregroundStyle(FleetPalette.secondary)
      .lineLimit(1)
      .truncationMode(.tail)
  }

  // MARK: Sections

  @ViewBuilder
  private func destination(_ section: CommodoreDetailSection) -> some View {
    if section == .map {
      sectionBody(section) // brings its own bar, whose back closes a panel first
    } else {
      // The bar comes after the identifier, or its buttons would carry the screen's.
      let stepBack = section == .info ? infoStepBack : nil
      sectionBody(section)
        .accessibilityIdentifier("commodoreDetailSection.\(section.rawValue)")
        .fleetPushedBar(onSwipeBack: stepBack) {
          CommodoreBar(title: section.title(isKorean), backLabel: isKorean ? "뒤로" : "Back") {
            if let stepBack { stepBack() } else if path.last == section { path.removeLast() }
          }
        }
    }
  }

  /// An open edit, then an open memory entry, closes before the screen does (web `memoryTrail`).
  private var infoStepBack: (() -> Void)? {
    if profile.editingDescription { return { profile.closeDescription() } }
    return memory.trail.isEmpty ? nil : { memory.popTrail() }
  }

  private func sectionBody(_ section: CommodoreDetailSection) -> some View {
    Group {
      switch section {
      case .map:
        CommodoreMapView(
          commodore: commodore,
          profile: profile,
          memory: memory,
          isKorean: isKorean,
          onRequest: onRequest
        )
      case .sessions:
        CommodoreSessionsView(
          session: session, commodore: commodore, isKorean: isKorean, onRequest: onRequest,
          onTheaters: { path.append(.theaters) },
          onBoard: {
            guard session.isValid, session.accessGrade == .full else { return }
            onClose()
            openBoard(commodore.commodoreId)
          },
          onArchive: { showArchive = true }
        )
        .navigationDestination(isPresented: $showArchive) {
          Group {
            if let archive, session.isValid, session.accessGrade == .full {
              ScrollView {
                ArchiveSearchArchivedFinishedSlotView(
                  assembler: archive, commodoreId: commodore.commodoreId,
                  avatarBook: avatarBook ?? [:], objectiveStrings: .current
                )
                .environment(\.archivedFinishedSaysEmpty, true)
              }
            } else {
              FleetEmptyNote(title: isKorean ? "보관함에 연결할 수 없어요." : "Archive unavailable.")
            }
          }
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .background(FleetPalette.canvas.ignoresSafeArea())
          .fleetPushedBar {
            CommodoreBar(title: isKorean ? "보관한 완료 목표" : "Archived completed", backLabel: isKorean ? "뒤로" : "Back") {
              showArchive = false
            }
          }
        }
      case .theaters:
        CommodoreProfileView(store: profile, focus: .theaters, showsDescription: false, title: section.title(isKorean))
      case .settings:
        CommodoreProfileView(store: profile, showsDescription: false, title: section.title(isKorean))
      case .routines:
        CommodoreRoutinesView(store: routines)
      case .info:
        CommodoreMemoryView(
          store: memory,
          rootTitle: section.title(isKorean),
          header: AnyView(CommodoreDescriptionCard(store: profile, isKorean: isKorean)),
          onOpenObjective: { id in onRequest(OwnerConversationRequest(objectiveId: id)) },
          onRequestReview: { draft in onRequest(OwnerConversationRequest(draft: draft)) }
        )
        .onChange(of: memory.trail) { _, trail in
          if !trail.isEmpty { profile.closeDescription() }
        }
      }
    }
    .task {
      if section == .info || section == .map {
        if profile.view == nil {
          if !profile.isLoading { await profile.reload() }
        } else {
          await profile.refreshState()
        }
      }
    }
    .onChange(of: scenePhase) { _, phase in
      if phase == .active && (section == .info || section == .map) {
        Task { await profile.refreshState() }
      }
    }
    .onDisappear {
      if section == .info || section == .map { profile.closeDescription() }
    }
  }

  // MARK: Values

  private var name: String {
    if let label = profile.summary?.label.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty {
      return label
    }
    return commodore.displayName
  }

  private var statusIsError: Bool {
    if let view = profile.view { return !view.boardReady || view.run.phase == "error" }
    return commodore.statusDisplay.tone == .error
  }

  private var statusText: String {
    guard let view = profile.view else { return commodore.statusDisplay.text }
    if !view.boardReady { return strings.boardUnavailable }
    let mode = view.active ? strings.statusAutonomous : strings.statusInactive
    switch view.run.phase {
    case "turn": return "\(mode) · \(strings.statusTurn)"
    case "retrying": return "\(mode) · \(strings.statusRetrying)"
    case "error": return "\(mode) · \(strings.statusError)"
    default: return mode
    }
  }

  private var usage: String? {
    guard let run = profile.view?.run else { return nil }
    return CommodoreDetailValues.usage(sessionCount: run.sessionCount, costUsd: run.costUsd, isKorean: isKorean)
  }

  /// Values come only from stores this screen already reads; without one the row shows just its chevron.
  private func value(for section: CommodoreDetailSection) -> String? {
    switch section {
    case .map, .settings: // the models already stand in their own card
      return nil
    case .sessions:
      return sessionsValue
    case .theaters:
      let labels = profile.summary.map { $0.theaters.map(\.label) } ?? commodore.theaters.map(\.label)
      return CommodoreDetailValues.theaters(labels, isKorean: isKorean)
    case .routines:
      guard let snapshot = routines.snapshot else { return nil }
      return CommodoreDetailValues.routines(enabled: snapshot.enabledCount, isKorean: isKorean)
    case .info:
      guard memory.phase == .loaded, !memory.entries.isEmpty else { return nil }
      return CommodoreDetailValues.count(memory.entries.count, isKorean: isKorean)
    }
  }

  private func loadSessionsValue() async {
    guard session.isValid, session.accessGrade == .full else { return }
    let attention = attentionProjection?.rows(for: commodore.commodoreId) ?? []
    let value = await commodoreSessionsValue(session: session, commodore: commodore, isKorean: isKorean, attention: attention)
    guard !Task.isCancelled, session.isValid, attention == (attentionProjection?.rows(for: commodore.commodoreId) ?? []) else { return }
    sessionsValue = value
  }

  private func load() async {
    await profile.loadIfNeeded()
    if routines.snapshot == nil, session.accessGrade == .full {
      await routines.load(showLoadingIndicator: false)
    }
  }

  private func refresh() async {
    async let profileReload: Void = profile.reload()
    async let routinesReload: Void = routines.load(showLoadingIndicator: false)
    async let sessionsReload: Void = loadSessionsValue()
    _ = await (profileReload, routinesReload, sessionsReload)
    await memory.refreshAsync()
  }
}

/// Both Info and the Network description node edit the same per-commodore draft.
struct CommodoreDescriptionCard: View {
  @ObservedObject var store: CommodoreProfileStore
  let isKorean: Bool
  private var strings: CommodoreMapStrings { CommodoreMapStrings(isKorean: isKorean) }

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 8) {
        Text(strings.descriptionLabel)
          .fleetText(.body, weight: .medium)
          .accessibilityAddTraits(.isHeader)
        Spacer(minLength: 8)
        if store.view?.state != nil && store.canEdit && store.editingDescription {
          let draft = store.descriptionState
          Button(isKorean ? "취소" : "Cancel") {
            store.loadLatestDescription()
            store.closeDescription()
          }
          .buttonStyle(.plain)
          .fleetText(.aux, weight: .medium)
          .foregroundStyle(FleetPalette.secondary)
          .padding(.horizontal, FleetSpace.s)
          .frame(minHeight: FleetSpace.touch)
          .disabled(store.isSaving)
          .accessibilityIdentifier("commodoreDetailDescriptionCancel")
          Button {
            Task { await store.saveDescription() }
          } label: {
            SettingsPrimaryLabel(
              title: draft.conflict ? (isKorean ? "내 내용으로 저장" : "Save my version") : (isKorean ? "저장" : "Save"),
              isBusy: store.isSaving
            )
          }
          .buttonStyle(.plain)
          .disabled(!draft.dirty || store.isSaving || !store.canEdit)
          .accessibilityIdentifier("commodoreDetailDescriptionSave")
        }
      }
      if let state = store.view?.state {
        if store.canEdit && store.editingDescription {
          editor
        } else {
          let empty = state.descriptionText.isEmpty
          let bodyText = Text(empty ? strings.descriptionPlaceholder : state.descriptionText)
            .fleetText(.body)
            .foregroundStyle(empty ? FleetPalette.secondary : FleetPalette.text)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
          if store.canEdit {
            Button(action: store.beginDescription) { bodyText }
              .buttonStyle(.plain)
          } else {
            bodyText.textSelection(.enabled)
          }
          if !empty {
            Text(strings.descriptionRev(state.descriptionRev, MemoryProjection.formatDay(state.descriptionUpdatedAt ?? 0)))
              .fleetText(.aux).foregroundStyle(FleetPalette.secondary)
          }
          if store.canEdit {
            Button(empty ? strings.addDescription : (isKorean ? "편집" : "Edit"), action: store.beginDescription)
              .buttonStyle(.plain)
              .fleetText(.aux, weight: .medium)
              .foregroundStyle(FleetPalette.text)
              .frame(minHeight: FleetSpace.touch)
              .disabled(store.isSaving)
              .accessibilityIdentifier("commodoreDetailDescriptionEdit")
          }
        }
      } else if !store.canEdit {
        Text(strings.descriptionPlaceholder).fleetText(.body).foregroundStyle(FleetPalette.secondary)
      } else if store.isLoading {
        ProgressView()
      } else if let error = store.errorMessage {
        Text(error).fleetText(.aux).foregroundStyle(FleetPalette.secondary)
        Button(strings.retry) { Task { await store.reload() } }
      }
    }
    .padding(.bottom, 6)
  }

  @ViewBuilder
  private var editor: some View {
    let draft = store.descriptionState
    if draft.conflict {
      VStack(alignment: .leading, spacing: 6) {
        Text(isKorean
          ? "다른 곳에서 설명이 수정되었어요(개정 \(draft.revision)). 쓰던 내용은 그대로 남아 있어요."
          : "Description was updated elsewhere (rev \(draft.revision)). Your draft is kept.")
        Button(isKorean ? "최신 값 불러오기" : "Load latest", action: store.loadLatestDescription)
          .disabled(store.isSaving)
      }
      .fleetText(.aux)
      .foregroundStyle(FleetPalette.warn)
    }
    TextEditor(text: $store.descriptionDraft)
      .fleetText(.body)
      .frame(minHeight: 92, maxHeight: 160)
      .scrollContentBackground(.hidden)
      .padding(8)
      .fleetComposerSurface()
      .overlay(alignment: .topLeading) {
        if draft.text.isEmpty {
          Text(strings.descriptionPlaceholder)
            .fleetText(.body).foregroundStyle(FleetPalette.secondary)
            .padding(.top, 16).padding(.leading, 13)
            .allowsHitTesting(false)
        }
      }
      .disabled(store.isSaving)
      .accessibilityLabel(strings.descriptionLabel)
      .accessibilityIdentifier("commodoreDetailDescription")
    Text(strings.descriptionRev(draft.revision, "\(draft.text.count)/8,000"))
      .fleetText(.aux).foregroundStyle(FleetPalette.secondary)
    if let error = store.descriptionError {
      Label(error, systemImage: "exclamationmark.triangle.fill")
        .fleetText(.aux).foregroundStyle(FleetPalette.coral)
    }
  }
}

/// Back and a short name: the bar of every screen under the Commodore detail.
struct CommodoreBar: View {
  let title: String
  let backLabel: String
  var backId = "commodoreScreenBackButton"
  let onBack: () -> Void

  var body: some View {
    FleetTopBar {
      Button(action: onBack) { FleetBarIcon(symbol: "chevron.left") }
        .buttonStyle(.plain)
        .accessibilityLabel(backLabel)
        .accessibilityIdentifier(backId)
    } center: {
      Text(title)
        .fleetText(.body, weight: .medium)
        .foregroundStyle(FleetPalette.text)
        .lineLimit(1)
        .accessibilityAddTraits(.isHeader)
    } trailing: {
      Color.clear.frame(width: FleetSpace.touch, height: FleetSpace.touch).accessibilityHidden(true)
    }
  }
}

private struct CommodoreDetailRowStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .background(configuration.isPressed ? FleetPalette.text.opacity(0.08) : Color.clear)
  }
}
