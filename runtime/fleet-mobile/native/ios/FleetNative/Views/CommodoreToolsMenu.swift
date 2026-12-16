import SwiftUI

struct OwnerConversationRequest: Equatable {
  var draft: String? = nil
  var objectiveId: String? = nil
}

extension EnvironmentValues {
  /// Optional avatar book for drawing the detail hero at full resolution. Without it the hero
  /// enlarges the conversation header's own avatar, which already carries the real look.
  @Entry var commodoreDetailAvatarBook: [String: MongleLook]? = nil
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

enum CommodoreDetailSection: String, Hashable, CaseIterable {
  case theaters, routines, memory, profile

  var icon: String {
    switch self {
    case .theaters: "folder"
    case .routines: "clock"
    case .memory: "books.vertical"
    case .profile: "gearshape"
    }
  }

  func title(_ ko: Bool) -> String {
    switch self {
    case .theaters: ko ? "작전 구역" : "Theaters"
    case .routines: ko ? "루틴" : "Routines"
    case .memory: ko ? "기억" : "Memory"
    case .profile: ko ? "프로필" : "Profile"
    }
  }

  var accessibilityIdentifier: String { "commodoreDetailRow.\(rawValue)" }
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
  @State private var showAliasSheet = false
  @Environment(\.commodoreDetailAvatarBook) private var avatarBook
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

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
    .onDisappear { memory.stop() }
  }

  // MARK: Root

  private var root: some View {
    ScrollView {
      VStack(spacing: 24) {
        hero
        cards
        if let usage {
          Text(usage)
            .fleetFont(.footnote)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .accessibilityIdentifier("commodoreDetailUsage")
        }
      }
      .padding(.horizontal, 16)
      .padding(.top, 8)
      .padding(.bottom, 32)
      .frame(maxWidth: 560)
      .frame(maxWidth: .infinity)
    }
    .background(Color(.systemGroupedBackground).ignoresSafeArea())
    .navigationTitle(name)
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      // The big name below speaks for the screen; the bar keeps only the round back (web detail bar).
      ToolbarItem(placement: .principal) { Color.clear.frame(width: 1, height: 1).accessibilityHidden(true) }
      ToolbarItem(placement: .topBarLeading) {
        Button(action: onClose) {
          Image(systemName: "chevron.left")
            .font(.system(size: 16, weight: .semibold))
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
        }
        .accessibilityLabel(isKorean ? "대화로 돌아가기" : "Back to conversation")
        .accessibilityIdentifier("commodoreDetailBackButton")
      }
    }
    .accessibilityAction(.escape, onClose)
    .accessibilityIdentifier("commodoreDetailView")
    .refreshable { await refresh() }
    .task { await load() }
    .onAppear { memory.start() }
    .sheet(isPresented: $showAliasSheet) {
      ProfileAliasSheet(
        initialAlias: profile.view?.state.alias ?? "",
        strings: strings,
        isSaving: profile.isSaving
      ) { nextAlias in
        if await profile.saveAlias(nextAlias) { showAliasSheet = false }
      }
    }
  }

  private var hero: some View {
    VStack(spacing: 8) {
      heroAvatar
        .frame(width: Self.heroSize, height: Self.heroSize)
        .accessibilityHidden(true)
        .padding(.bottom, 4)

      Text(name)
        .fleetFont(.title2, weight: .bold)
        .foregroundStyle(.primary)
        .multilineTextAlignment(.center)
        .lineLimit(3)
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("commodoreDetailName")

      Text(statusText)
        .fleetFont(.subheadline)
        .foregroundStyle(statusIsError ? Color.red : Color.secondary)
        .multilineTextAlignment(.center)
        .accessibilityIdentifier("commodoreDetailStatus")

      if profile.view == nil, let error = profile.errorMessage {
        Label(error, systemImage: "exclamationmark.triangle")
          .fleetFont(.footnote)
          .foregroundStyle(.secondary)
          .multilineTextAlignment(.center)
      }

      Button {
        showAliasSheet = true
      } label: {
        Text(isKorean ? "편집" : "Edit")
          .fleetFont(.subheadline, weight: .semibold)
          .padding(.horizontal, 18)
          .padding(.vertical, 7)
          .frame(minHeight: 34)
          .background(Color(.tertiarySystemFill), in: Capsule())
      }
      .buttonStyle(.plain)
      .disabled(profile.view == nil || profile.isSaving)
      .padding(.top, 4)
      .accessibilityLabel(isKorean ? "\(name)의 이름 바꾸기" : "Change \(name)'s name")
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

  private var cards: some View {
    VStack(spacing: 16) {
      card([.theaters, .routines])
      card([.memory, .profile])
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(isKorean ? "사령관 구역" : "Commodore sections")
  }

  private func card(_ sections: [CommodoreDetailSection]) -> some View {
    VStack(spacing: 0) {
      ForEach(Array(sections.enumerated()), id: \.element) { index, section in
        if index > 0 {
          Divider().padding(.leading, 56)
        }
        row(section)
      }
    }
    .background(Color(.secondarySystemGroupedBackground))
    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
  }

  private func row(_ section: CommodoreDetailSection) -> some View {
    let value = value(for: section)
    let stacked = dynamicTypeSize.isAccessibilitySize
    return Button {
      guard session.isValid, path.last != section else { return }
      path.append(section)
    } label: {
      HStack(spacing: 12) {
        Image(systemName: section.icon)
          .font(.system(size: 15, weight: .semibold))
          .foregroundStyle(Color.accentColor)
          .frame(width: 30, height: 30)
          .background(Color.accentColor.opacity(0.14), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
          .accessibilityHidden(true)

        if stacked {
          VStack(alignment: .leading, spacing: 2) {
            rowLabel(section)
            if let value { rowValue(value) }
          }
          Spacer(minLength: 8)
        } else {
          rowLabel(section)
          Spacer(minLength: 8)
          if let value { rowValue(value) }
        }

        Image(systemName: "chevron.right")
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(.tertiary)
          .accessibilityHidden(true)
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 11)
      .frame(minHeight: 52)
      .contentShape(Rectangle())
    }
    .buttonStyle(CommodoreDetailRowStyle())
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(section.title(isKorean))
    .accessibilityValue(value ?? "")
    .accessibilityAddTraits(.isButton)
    .accessibilityIdentifier(section.accessibilityIdentifier)
  }

  private func rowLabel(_ section: CommodoreDetailSection) -> some View {
    Text(section.title(isKorean))
      .fleetFont(.body)
      .foregroundStyle(.primary)
      .lineLimit(2)
  }

  private func rowValue(_ value: String) -> some View {
    Text(value)
      .fleetFont(.subheadline)
      .foregroundStyle(.secondary)
      .lineLimit(1)
      .truncationMode(.tail)
  }

  // MARK: Sections

  @ViewBuilder
  private func destination(_ section: CommodoreDetailSection) -> some View {
    Group {
      switch section {
      case .theaters:
        CommodoreProfileView(store: profile, focus: .theaters)
      case .profile:
        CommodoreProfileView(store: profile)
      case .routines:
        CommodoreRoutinesView(store: routines)
      case .memory:
        CommodoreMemoryView(
          store: memory,
          onOpenObjective: { id in onRequest(OwnerConversationRequest(objectiveId: id)) },
          onRequestReview: { draft in onRequest(OwnerConversationRequest(draft: draft)) }
        )
        // An open memory entry steps back to the previous entry first (web `memoryTrail`), then to the detail.
        .navigationBarBackButtonHidden(!memory.trail.isEmpty)
        .toolbar {
          if !memory.trail.isEmpty {
            ToolbarItem(placement: .topBarLeading) {
              Button { memory.popTrail() } label: {
                Image(systemName: "chevron.left")
                  .font(.system(size: 17, weight: .semibold))
                  .frame(width: 44, height: 44)
                  .contentShape(Rectangle())
              }
              .accessibilityLabel(isKorean ? "이전 기억으로" : "Back to previous memory")
              .accessibilityIdentifier("commodoreDetailMemoryBackButton")
            }
          }
        }
      }
    }
    .accessibilityIdentifier("commodoreDetailSection.\(section.rawValue)")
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
    return strings.usageLine(session: run.sessionCount, costUsd: run.costUsd, actions: run.actions)
  }

  /// Values come only from stores this screen already reads; without one the row shows just its chevron.
  private func value(for section: CommodoreDetailSection) -> String? {
    switch section {
    case .theaters:
      let labels = profile.summary.map { $0.theaters.map(\.label) } ?? commodore.theaters.map(\.label)
      if labels.count == 1 { return labels[0] }
      if labels.count > 1 { return count(labels.count) }
      return nil
    case .routines:
      guard let snapshot = routines.snapshot else { return nil }
      return isKorean ? "\(snapshot.enabledCount)개 켜짐" : "\(snapshot.enabledCount) enabled"
    case .memory:
      guard memory.phase == .loaded, !memory.entries.isEmpty else { return nil }
      return count(memory.entries.count)
    case .profile:
      guard let view = profile.view else { return nil }
      return view.state.model ?? view.defaults.model
    }
  }

  private func count(_ n: Int) -> String { isKorean ? "\(n)개" : "\(n)" }

  private func load() async {
    await profile.loadIfNeeded()
    if routines.snapshot == nil, session.accessGrade == .full {
      await routines.load(showLoadingIndicator: false)
    }
  }

  private func refresh() async {
    async let profileReload: Void = profile.reload()
    async let routinesReload: Void = routines.load(showLoadingIndicator: false)
    _ = await (profileReload, routinesReload)
    await memory.refreshAsync()
  }
}

private struct CommodoreDetailRowStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .background(configuration.isPressed ? Color(.systemFill) : Color.clear)
  }
}
