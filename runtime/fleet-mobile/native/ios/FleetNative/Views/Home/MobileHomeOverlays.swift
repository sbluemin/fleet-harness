import SwiftUI

// MARK: - Drawer Avatar Playback Visibility

enum MobileHomeDrawerAvatarVisibility {
  /// Leading inset (10pt row outer + 14pt row inner) + 30pt scaled avatar width.
  static let avatarTrailingInsetInDrawer: CGFloat = 54
  /// Wake the avatar slightly before its trailing edge crosses the leading viewport edge (x = 0).
  static let horizontalPrewarmLead: CGFloat = 64
  /// Small vertical prewarm margin around the scroll clip bounds.
  static let verticalPrewarmMargin: CGFloat = 8

  static func isHorizontallyReady(
    progress: CGFloat,
    drawerWidth: CGFloat,
    reduceMotion: Bool
  ) -> Bool {
    guard progress > 0 else { return false }
    if reduceMotion { return true }
    guard drawerWidth.isFinite, drawerWidth > 0 else { return false }
    let drawerOffsetX = -drawerWidth * (1 - progress)
    let avatarTrailingX = drawerOffsetX + avatarTrailingInsetInDrawer
    return avatarTrailingX >= -horizontalPrewarmLead
  }

  static func isVerticallyVisible(
    minY: CGFloat,
    maxY: CGFloat,
    viewportHeight: CGFloat
  ) -> Bool {
    guard viewportHeight.isFinite, viewportHeight > 0, minY.isFinite, maxY.isFinite else {
      return false
    }
    return maxY > -verticalPrewarmMargin && minY < viewportHeight + verticalPrewarmMargin
  }

  /// Reflects visibility onto an individual avatar without overriding app/panel `scenePhase`.
  /// Never promotes a backgrounded/inactive app back to `.active`.
  static func effectiveScenePhase(
    appPhase: ScenePhase,
    horizontallyReady: Bool,
    verticallyVisible: Bool
  ) -> ScenePhase {
    guard appPhase == .active else { return appPhase }
    return horizontallyReady && verticallyVisible ? .active : .inactive
  }
}

// The moving layer publishes only a threshold crossing. Neither the material nor
// the list hierarchy receives a synthetic app lifecycle transition.
extension EnvironmentValues {
  @Entry var drawerPlaybackReady = false
}

private struct DrawerAvatarPlayback: ViewModifier {
  @Environment(\.scenePhase) private var appPhase
  @Environment(\.drawerPlaybackReady) private var ready
  @State private var inViewport = false

  func body(content: Content) -> some View {
    content
      .environment(\.scenePhase, MobileHomeDrawerAvatarVisibility.effectiveScenePhase(
        appPhase: appPhase, horizontallyReady: ready, verticallyVisible: inViewport
      ))
      .onGeometryChange(for: Bool.self) { geometry in
        guard let clip = geometry.bounds(of: .scrollView) else { return false }
        return MobileHomeDrawerAvatarVisibility.isVerticallyVisible(
          minY: -clip.minY, maxY: geometry.size.height - clip.minY, viewportHeight: clip.height
        )
      } action: { inViewport = $0 }
  }
}

// MARK: - Left Glass Drawer

struct MobileHomeGlassDrawerView<Avatar: View>: View {
  @Environment(\.attentionCounts) private var counts
  let presence: PresenceDeviceListTracker
  let activeTab: MobileHomeTab
  let commodores: [CommodoreSummary]
  let selectedCommodoreId: String?
  let guidesToConversationSelection: Bool
  let accessibilityFocus: AccessibilityFocusState<MobileHomeAccessibilityTarget?>.Binding
  let onSelectTab: (MobileHomeTab) -> Void
  let onSelectCommodore: (CommodoreSummary) -> Void
  var onOpenFlow: (() -> Void)? = nil
  var opensGlobalSearch: Bool = false
  let onOpenSearch: () -> Void
  let onOpenConsoleManager: () -> Void
  let onClose: () -> Void
  let isAccessible: Bool
  var moreCoordinator: MoreCoordinator? = nil
  var onOpenCreate: (() -> Void)? = nil
  var taskForces: [TaskForceSummary] = []
  var taskForceGeneration: UUID = UUID()
  var selectedTaskForceId: String? = nil
  var avatarBook: [String: MongleLook] = [:]
  var onSelectTaskForce: ((_ id: String, _ generation: UUID) -> Void)? = nil
  var admiralEnabled: Bool = false
  var admiralStore: AdmiralStore? = nil
  var isAdmiralSelected: Bool = false
  var onOpenAdmiral: (() -> Void)? = nil
  let avatar: (CommodoreSummary) -> Avatar

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @Environment(\.commodoreSidebar) private var sidebar

  private var searchLabel: String {
    let ko = ArchiveSearchStrings.current.isKorean
    return opensGlobalSearch ? (ko ? "전체 검색" : "Global search") : (ko ? "사령관 검색" : "Search Commodores")
  }

  private let drawerShape = UnevenRoundedRectangle(
    topLeadingRadius: 0,
    bottomLeadingRadius: 0,
    bottomTrailingRadius: MobileHomeMotionSpec.drawerCornerRadius,
    topTrailingRadius: MobileHomeMotionSpec.drawerCornerRadius,
    style: .continuous
  )

  var body: some View {
    VStack(spacing: 0) {
      // Primary destinations
      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 8) {
          drawerPrimaryRow(tab: .home)

          MobileHomeChromeButton(
            action: onClose,
            drawer: .init(identifier: "mobileHomeDrawerCloseButton", label: FleetAppLanguage.isKorean ? "메뉴 닫기" : "Close menu", onEscape: onClose)
          ) {
            Image(systemName: "xmark")
              .font(.system(size: 16, weight: .medium))
              .foregroundStyle(FleetPalette.text)
              .frame(width: 44, height: 44)
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
        }

        drawerPrimaryRow(tab: .conversation)
        if let onOpenFlow {
          let title = FleetAppLanguage.isKorean ? "플로우" : "Flow"
          MobileHomeChromeButton(
            action: onOpenFlow,
            drawer: .init(identifier: "mobileHomeDrawerFlow", label: title.withAttentionCount(counts.flowAttention), onEscape: onClose)
          ) {
            HStack(spacing: 14) {
              Image(systemName: "rectangle.3.group")
                .font(.system(size: 19, weight: .regular))
                .frame(width: 24)
              Text(title).fleetFont(.title3, weight: .semibold)
              Spacer(minLength: 0)
              AttentionCountBadge(count: counts.flowAttention)
            }
            .foregroundStyle(FleetPalette.text)
            .padding(.horizontal, 10)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
          }
          .buttonStyle(MobileHomeRowPressStyle())
        }
        drawerPrimaryRow(tab: .more)

        if let onOpenCreate {
          let isKorean = ArchiveSearchStrings.current.isKorean
          MobileHomeChromeButton(
            action: onOpenCreate,
            drawer: .init(
              identifier: "mobileHomeDrawerCreateButton",
              label: isKorean ? "새로 만들기" : "New",
              onEscape: onClose
            )
          ) {
            HStack(spacing: 12) {
              Image(systemName: "plus.circle.fill")
                .font(.system(size: 18, weight: .semibold))
                .frame(width: 24, alignment: .center)
                .accessibilityHidden(true)

              Text(isKorean ? "새로 만들기" : "New")
                .fleetFont(.subheadline, weight: .semibold)
                .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)

              Spacer(minLength: 0)
            }
            .foregroundStyle(FleetPalette.text)
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(
              RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(MobileHomePalette.hairline, lineWidth: 0.75)
            )
            .contentShape(Rectangle())
          }
          .buttonStyle(MobileHomeRowPressStyle())
          .padding(.top, 6)
        }
      }
      .padding(.horizontal, 16)
      .padding(.top, 14)
      .padding(.bottom, 12)

      // Real commodores roster
      ScrollViewReader { proxy in
        ScrollView {
          VStack(alignment: .leading, spacing: 4) {
            if admiralEnabled, let admiralStore, let onOpenAdmiral {
              AdmiralDrawerEntryRowHost(
                store: admiralStore,
                isSelected: isAdmiralSelected,
                onOpen: onOpenAdmiral,
                onCloseDrawer: onClose
              )
              .padding(.top, 4)
              .padding(.bottom, 6)
            }

            if !commodores.isEmpty {
              HStack(spacing: 8) {
                Text(FleetAppLanguage.isKorean ? "사령관" : "Commodores")
                  .fleetFont(.footnote, weight: .semibold)
                  .foregroundStyle(FleetPalette.secondary)
                  .accessibilityAddTraits(.isHeader)

                if guidesToConversationSelection {
                  Text(FleetAppLanguage.isKorean ? "대화할 사령관을 선택하세요" : "Select a Commodore to chat with")
                    .fleetFont(.caption1, weight: .medium)
                    .foregroundStyle(FleetPalette.text)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(MobileHomePalette.subtleFill, in: Capsule())
                    .accessibilityFocused(accessibilityFocus, equals: .drawerRosterPrompt)
                    .accessibilityIdentifier("mobileHomeDrawerSelectPrompt")
                }
              }
              .padding(.horizontal, 22)
              .padding(.top, 8)
              .padding(.bottom, 6)
              .id("drawerRosterTop")

              CommodoreSidebarFailureNotice()
              let tfStrings = TaskForceStrings()
              let boundGeneration = taskForceGeneration
              LazyVStack(spacing: 2) {
                CommodoreSidebarRows(faces: sidebar.faces(commodores, onSelectTaskForce == nil ? [] : taskForces), inset: 22) { face in
                  switch face {
                  case .commodore(let commodore):
                    commodoreRow(commodore)
                  case .taskForce(let room):
                    TaskForceHomeRow(
                      room: room,
                      avatarBook: avatarBook,
                      isSelected: selectedTaskForceId == room.id,
                      strings: tfStrings,
                      onOpen: { id in onSelectTaskForce?(id, boundGeneration) }
                    )
                    .commodoreRowMenu(room.id, isCommodore: false)
                    .modifier(DrawerAvatarPlayback())
                    .padding(.horizontal, 10)
                    .padding(.vertical, 2)
                    .accessibilityAction(.escape, onClose)
                    .accessibilityIdentifier("mobileHomeDrawerTaskForce_\(room.id)")
                  }
                }
              }
            } else {
              Text(
            guidesToConversationSelection
              ? (FleetAppLanguage.isKorean ? "대화할 사령관이 아직 없습니다" : "No Commodores available to chat")
              : (FleetAppLanguage.isKorean ? "등록된 사령관이 없습니다" : "No registered Commodores")
          )
                .fleetFont(.subheadline)
                .foregroundStyle(FleetPalette.secondary)
                .padding(.horizontal, 22)
                .padding(.vertical, 16)
                .accessibilityFocused(accessibilityFocus, equals: .drawerRosterPrompt)
                .id("drawerRosterTop")
            }

            if let moreCoordinator {
              MoreDrawerShortcutsFragment(coordinator: moreCoordinator)
                .padding(.top, 8)
            }
          }
          .padding(.bottom, 16)
        }
        .onChange(of: guidesToConversationSelection) { _, guided in
          if guided {
            proxy.scrollTo("drawerRosterTop", anchor: .top)
          }
        }
      }

      MobileHomePresence(tracker: presence, onClose: onClose)
        .id(ObjectIdentifier(presence))

      // Search & Console Manager
      HStack(spacing: 10) {
        MobileHomeChromeButton(
          action: onOpenSearch,
          drawer: .init(identifier: "mobileHomeDrawerSearchButton", label: searchLabel, onEscape: onClose)
        ) {
          HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
              .font(.system(size: 15, weight: .medium))
              .accessibilityHidden(true)
            Text(searchLabel)
              .fleetFont(.subheadline, weight: .medium)
              .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
          }
          .foregroundStyle(FleetPalette.text)
          .padding(.horizontal, 12)
          .padding(.vertical, 8)
          .frame(maxWidth: .infinity, minHeight: 44)
          .background(FleetPalette.capsule.opacity(0.9), in: Capsule())
          .overlay(
            Capsule()
              .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
          )
        }
        .buttonStyle(MobileHomePressScaleStyle())

        MobileHomeChromeButton(
          action: onOpenConsoleManager,
          drawer: .init(identifier: "mobileHomeDrawerConsoleButton", label: FleetAppLanguage.isKorean ? "콘솔 관리" : "Manage consoles", onEscape: onClose)
        ) {
          Image(systemName: "server.rack")
            .font(.system(size: 16, weight: .medium))
            .foregroundStyle(FleetPalette.text)
            .frame(width: 44, height: 44)
            .background(FleetPalette.capsule.opacity(0.9), in: Circle())
            .overlay(
              Circle()
                .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
            )
        }
        .buttonStyle(MobileHomePressScaleStyle())
      }
      .padding(.horizontal, 18)
      .padding(.top, 10)
      .padding(.bottom, 16)
    }
    .environment(\.mobileHomeAccessibilityOccluded, !isAccessible)
    .frame(maxHeight: .infinity, alignment: .top)
    .background {
      ZStack {
        drawerShape
          .fill(.regularMaterial)
        drawerShape
          .fill(FleetPalette.glass)
      }
      // Shadow the panel silhouette, not the live Metal views and text in front of it.
      .shadow(color: Color.black.opacity(0.14), radius: 22, x: 6, y: 0)
      .ignoresSafeArea(edges: [.top, .bottom, .leading])
    }
    .overlay {
      drawerShape
        .strokeBorder(FleetPalette.glassRim, lineWidth: 0.75)
        .ignoresSafeArea(edges: [.top, .bottom, .leading])
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("mobileHomeGlassDrawer")
  }

  private func commodoreRow(_ commodore: CommodoreSummary) -> some View {
    let count = counts.byOwnerId[commodore.id, default: 0]
    let isSelected = selectedTaskForceId == nil && selectedCommodoreId == commodore.commodoreId
    return Button {
      onSelectCommodore(commodore)
    } label: {
      HStack(spacing: 14) {
        avatar(commodore)
          .frame(width: 44, height: 44)
          .scaleEffect(30.0 / 44.0)
          .frame(width: 30, height: 30)
          .modifier(DrawerAvatarPlayback())
          .accessibilityHidden(true)

        Text(commodore.displayName)
          .fleetFont(.body, weight: isSelected ? .semibold : .regular)
          .foregroundStyle(FleetPalette.text)
          .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)

        Spacer(minLength: 8)

        AttentionCountBadge(count: count)
        if isSelected {
          Circle()
            .fill(Color.primary)
            .frame(width: 6, height: 6)
            .accessibilityHidden(true)
        }
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 9)
      .background(
        isSelected
          ? RoundedRectangle(cornerRadius: 14, style: .continuous).fill(MobileHomePalette.subtleFill)
          : nil
      )
      .contentShape(Rectangle())
    }
    .buttonStyle(MobileHomeRowPressStyle())
    .commodoreRowMenu(commodore.commodoreId)
    .padding(.horizontal, 10)
    .accessibilityLabel(commodore.displayName.withAttentionCount(count))
    .accessibilityHint(FleetAppLanguage.isKorean ? "대화를 엽니다" : "Opens conversation")
    .accessibilityAction(.escape, onClose)
    .accessibilityAddTraits(isSelected ? [.isSelected] : [])
    .accessibilityFocused(accessibilityFocus, equals: .drawerCommodore(commodore.commodoreId))
    .accessibilityIdentifier("mobileHomeDrawerCommodore_\(commodore.commodoreId)")
  }

  private func drawerPrimaryRow(tab: MobileHomeTab) -> some View {
    let isActive = activeTab == tab
    let count = tab == .more ? counts.approvalsOnly : 0
    return MobileHomeChromeButton(
      action: { onSelectTab(tab) },
      drawer: .init(
        identifier: "mobileHomeDrawerNav_\(tab.rawValue)",
        label: tab.koreanTitle.withAttentionCount(count),
        isSelected: isActive,
        headerFocus: tab == .home ? accessibilityFocus : nil,
        onEscape: onClose
      )
    ) {
      HStack(spacing: 14) {
        Image(systemName: isActive ? tab.activeSymbolName : tab.symbolName)
          .font(.system(size: 19, weight: isActive ? .semibold : .regular))
          .frame(width: 24, alignment: .center)
          .accessibilityHidden(true)

        Text(tab.koreanTitle)
          .fleetFont(.title3, weight: isActive ? .bold : .semibold)
          .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)

        Spacer(minLength: 0)
        AttentionCountBadge(count: count)
      }
      .foregroundStyle(FleetPalette.text)
      .padding(.horizontal, 10)
      .padding(.vertical, 10)
      .background(
        isActive
          ? RoundedRectangle(cornerRadius: 14, style: .continuous).fill(MobileHomePalette.subtleFill)
          : nil
      )
      .contentShape(Rectangle())
    }
    .buttonStyle(MobileHomeRowPressStyle())
  }
}

// MARK: - Search Overlay

struct MobileHomeSearchOverlayView<Avatar: View>: View {
  @Binding var query: String
  let commodores: [CommodoreSummary]
  let selectedCommodoreId: String?
  let onSelectCommodore: (CommodoreSummary) -> Void
  let onClose: () -> Void
  let avatar: (CommodoreSummary) -> Avatar

  @FocusState private var isSearchFieldFocused: Bool

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 10) {
        HStack(spacing: 8) {
          Image(systemName: "magnifyingglass")
            .font(.system(size: 15, weight: .medium))
            .foregroundStyle(FleetPalette.secondary)
            .accessibilityHidden(true)

          TextField(FleetAppLanguage.isKorean ? "사령관 이름이나 최근 대화 검색" : "Search Commodores or recent messages", text: $query)
            .fleetFont(.body)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .submitLabel(.search)
            .focused($isSearchFieldFocused)
            .accessibilityIdentifier("mobileHomeSearchField")
            .accessibilityAction(.escape, onClose)

          if !query.isEmpty {
            Button {
              query = ""
            } label: {
              Image(systemName: "xmark.circle.fill")
                .font(.system(size: 16))
                .foregroundStyle(FleetPalette.tertiary)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(FleetAppLanguage.isKorean ? "검색어 지우기" : "Clear search")
          }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .frame(minHeight: 44)
        .background(MobileHomePalette.subtleFill, in: Capsule())
        .overlay(
          Capsule()
            .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
        )

        Button(FleetAppLanguage.isKorean ? "취소" : "Cancel", action: onClose)
          .fleetFont(.body, weight: .medium)
          .foregroundStyle(FleetPalette.text)
          .padding(.horizontal, 4)
          .frame(minHeight: 44)
          .accessibilityIdentifier("mobileHomeSearchCancelButton")
          .accessibilityAction(.escape, onClose)
      }
      .padding(.horizontal, 16)
      .padding(.top, 10)
      .padding(.bottom, 10)

      Divider()
        .overlay(MobileHomePalette.hairline)

      if commodores.isEmpty {
        VStack(spacing: 10) {
          Image(systemName: "magnifyingglass")
            .font(.system(size: 28, weight: .light))
            .foregroundStyle(FleetPalette.tertiary)
          Text(FleetAppLanguage.isKorean ? "검색 결과가 없습니다" : "No results")
            .fleetFont(.headline)
            .foregroundStyle(FleetPalette.text)
          Text(FleetAppLanguage.isKorean ? "다른 검색어를 입력해 보세요." : "Try a different search query.")
            .fleetFont(.subheadline)
            .foregroundStyle(FleetPalette.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding(32)
      } else {
        ScrollView {
          LazyVStack(spacing: 2) {
            ForEach(commodores) { commodore in
              MobileHomeCommodoreRow(
                commodore: commodore,
                isSelected: selectedCommodoreId == commodore.commodoreId,
                style: .fullBleed,
                avatar: avatar
              ) {
                isSearchFieldFocused = false
                onSelectCommodore(commodore)
              }
              .accessibilityAction(.escape, onClose)
            }
          }
          .padding(.vertical, 8)
        }
        .scrollDismissesKeyboard(.interactively)
      }
    }
    .background(MobileHomePalette.canvas.ignoresSafeArea())
    .onAppear {
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) {
        isSearchFieldFocused = true
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityAddTraits(.isModal)
    .accessibilityIdentifier("mobileHomeSearchOverlay")
  }
}

// MARK: - Create Commodore / TaskForce Sheet

enum MobileHomeCreateKind: String, CaseIterable, Identifiable, Sendable {
  case commodore
  case taskForce

  var id: String { rawValue }
}

/// Each presentation starts from its own values, so the sheet never opens on the previous ones.
struct MobileHomeCreateRequest: Identifiable {
  let id = UUID()
  var kind: MobileHomeCreateKind = .commodore
  var memberIds: [String] = []
}

enum MobileHomeCreationError: LocalizedError, Sendable {
  case invalidInput(String)
  case server(String)
  case invalidResponse

  var errorDescription: String? {
    let isKorean = ArchiveSearchStrings.current.isKorean
    switch self {
    case .invalidInput(let message):
      return message
    case .server(let code):
      switch code {
      case "commodore_unavailable":
        return isKorean ? "지금은 사령관을 만들 수 없습니다." : "Cannot create a Commodore right now."
      case "invalid_request":
        return isKorean ? "입력 내용을 다시 확인해 주세요." : "Please check your input."
      default:
        return isKorean ? "생성에 실패했습니다 (\(code))." : "Creation failed (\(code))."
      }
    case .invalidResponse:
      return isKorean ? "서버 응답을 해석할 수 없습니다." : "Could not read the server response."
    }
  }
}

enum MobileHomeCreationAPI {
  static let maxTaskForceNameLength = 40
  static let maxTaskForceTopicLength = 4000
  static let minTaskForceMembers = 2
  static let maxTaskForceMembers = 32

  private struct CommodoreCreateRequest: Encodable {
    let alias: String
  }

  private struct CommodoreCreateResponse: Decodable {
    let commodoreId: String
  }

  private struct TaskForceCreateRequest: Encodable {
    let name: String
    let topic: String
    let members: [String]
  }

  private struct TaskForceCreateResponse: Decodable {
    struct CreatedRoom: Decodable { let id: String }
    let taskforce: CreatedRoom
  }

  private struct ErrorPayload: Decodable {
    let error: String?
  }

  @MainActor
  static func createCommodore(session: ConsoleSessionHandle, alias: String) async throws -> String {
    let trimmed = alias.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else {
      let isKorean = ArchiveSearchStrings.current.isKorean
      throw MobileHomeCreationError.invalidInput(isKorean ? "사령관 이름을 입력해 주세요." : "Enter a Commodore name.")
    }
    let body = try JSONEncoder().encode(CommodoreCreateRequest(alias: trimmed))
    let response = try await session.post(.commodoreCreate, body: body)
    guard response.status == 200 else {
      let code = (try? JSONDecoder().decode(ErrorPayload.self, from: response.body))?.error ?? "http_\(response.status)"
      throw MobileHomeCreationError.server(code)
    }
    guard let decoded = try? JSONDecoder().decode(CommodoreCreateResponse.self, from: response.body),
          !decoded.commodoreId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      throw MobileHomeCreationError.invalidResponse
    }
    return decoded.commodoreId
  }

  @MainActor
  static func createTaskForce(
    session: ConsoleSessionHandle,
    name: String,
    topic: String,
    memberIds: [String]
  ) async throws -> String {
    let isKorean = ArchiveSearchStrings.current.isKorean
    let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
    let trimmedTopic = topic.trimmingCharacters(in: .whitespacesAndNewlines)
    var seen = Set<String>()
    let uniqueMembers = memberIds.filter { seen.insert($0).inserted }
    guard !trimmedName.isEmpty, trimmedName.count <= maxTaskForceNameLength else {
      throw MobileHomeCreationError.invalidInput(
        isKorean ? "태스크포스 이름은 1~40자로 입력해 주세요." : "TaskForce name must be 1–40 characters."
      )
    }
    guard !trimmedTopic.isEmpty, trimmedTopic.count <= maxTaskForceTopicLength else {
      throw MobileHomeCreationError.invalidInput(
        isKorean ? "태스크포스 주제를 입력해 주세요." : "Enter a TaskForce topic."
      )
    }
    guard uniqueMembers.count >= minTaskForceMembers, uniqueMembers.count <= maxTaskForceMembers else {
      throw MobileHomeCreationError.invalidInput(
        isKorean ? "참여 사령관을 2명 이상 선택해 주세요." : "Select at least 2 Commodores."
      )
    }
    let body = try JSONEncoder().encode(
      TaskForceCreateRequest(name: trimmedName, topic: trimmedTopic, members: uniqueMembers)
    )
    let response = try await session.post(.taskForceCreate, body: body)
    guard response.status == 200 else {
      let code = (try? JSONDecoder().decode(ErrorPayload.self, from: response.body))?.error ?? "http_\(response.status)"
      throw MobileHomeCreationError.server(code)
    }
    guard let decoded = try? JSONDecoder().decode(TaskForceCreateResponse.self, from: response.body),
          !decoded.taskforce.id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      throw MobileHomeCreationError.invalidResponse
    }
    return decoded.taskforce.id
  }
}

struct MobileHomeCreateSheetView<Avatar: View>: View {
  let session: ConsoleSessionHandle
  let commodores: [CommodoreSummary]
  let onCreatedCommodore: (String) -> Void
  let onCreatedTaskForce: (String) -> Void
  let onClose: () -> Void
  let avatar: (CommodoreSummary) -> Avatar

  @State private var selectedKind: MobileHomeCreateKind
  @State private var commodoreAlias = ""
  @State private var lookBase: Int
  @State private var lookTone: String? = nil
  @State private var showsLook = true
  /// Set once the Commodore exists: another try only saves its look, never a second Commodore.
  @State private var createdCommodoreId: String? = nil
  @State private var taskForceName = ""
  @State private var taskForceTopic = ""
  @State private var selectedMemberIds: [String]
  @State private var isSubmitting = false
  @State private var errorMessage: String? = nil
  @Environment(\.commodoreAvatarBookSaved) private var bookSaved

  init(
    request: MobileHomeCreateRequest,
    session: ConsoleSessionHandle,
    commodores: [CommodoreSummary],
    onCreatedCommodore: @escaping (String) -> Void,
    onCreatedTaskForce: @escaping (String) -> Void,
    onClose: @escaping () -> Void,
    avatar: @escaping (CommodoreSummary) -> Avatar
  ) {
    self.session = session
    self.commodores = commodores
    self.onCreatedCommodore = onCreatedCommodore
    self.onCreatedTaskForce = onCreatedTaskForce
    self.onClose = onClose
    self.avatar = avatar
    _selectedKind = State(initialValue: request.kind)
    _selectedMemberIds = State(initialValue: request.memberIds)
    _lookBase = State(initialValue: Int.random(in: 1...max(1, MongleSpec.shared?.plainCount ?? 1)))
  }

  private var isKorean: Bool { ArchiveSearchStrings.current.isKorean }

  private var canSubmit: Bool {
    guard !isSubmitting, session.isValid, session.accessGrade == .full else { return false }
    switch selectedKind {
    case .commodore:
      return !commodoreAlias.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    case .taskForce:
      let name = taskForceName.trimmingCharacters(in: .whitespacesAndNewlines)
      let topic = taskForceTopic.trimmingCharacters(in: .whitespacesAndNewlines)
      return !name.isEmpty
        && name.count <= MobileHomeCreationAPI.maxTaskForceNameLength
        && !topic.isEmpty
        && topic.count <= MobileHomeCreationAPI.maxTaskForceTopicLength
        && selectedMemberIds.count >= MobileHomeCreationAPI.minTaskForceMembers
        && selectedMemberIds.count <= MobileHomeCreationAPI.maxTaskForceMembers
    }
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 18) {
          Picker(isKorean ? "만들 대상" : "Create type", selection: $selectedKind) {
            Text(isKorean ? "사령관" : "Commodore").tag(MobileHomeCreateKind.commodore)
            Text(isKorean ? "태스크포스" : "TaskForce").tag(MobileHomeCreateKind.taskForce)
          }
          .pickerStyle(.segmented)
          .disabled(isSubmitting || createdCommodoreId != nil)
          .onChange(of: selectedKind) { _, _ in
            errorMessage = nil
          }

          if let errorMessage, !errorMessage.isEmpty {
            HStack(alignment: .top, spacing: 8) {
              Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(FleetPalette.coral)
                .accessibilityHidden(true)
              Text(errorMessage)
                .fleetFont(.footnote)
                .foregroundStyle(FleetPalette.text)
                .fixedSize(horizontal: false, vertical: true)
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
              RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
            )
            .accessibilityIdentifier("mobileHomeCreateErrorBanner")
          }

          switch selectedKind {
          case .commodore:
            commodoreForm
          case .taskForce:
            taskForceForm
          }
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 16)
        .frame(maxWidth: 560)
        .frame(maxWidth: .infinity)
      }
      .scrollDismissesKeyboard(.interactively)
      .background(MobileHomePalette.canvas)
      .navigationTitle(isKorean ? "새로 만들기" : "New")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(createdCommodoreId == nil ? (isKorean ? "취소" : "Cancel") : (isKorean ? "닫기" : "Close")) {
            onClose()
          }
          .disabled(isSubmitting)
          .accessibilityIdentifier("mobileHomeCreateCancelButton")
        }
        ToolbarItem(placement: .confirmationAction) {
          Button {
            submit()
          } label: {
            if isSubmitting {
              ProgressView()
                .controlSize(.small)
            } else {
              Text(isKorean ? "만들기" : "Create")
                .fontWeight(.semibold)
            }
          }
          .disabled(!canSubmit)
          .accessibilityIdentifier("mobileHomeCreateSubmitButton")
        }
      }
    }
    .interactiveDismissDisabled(isSubmitting)
    .accessibilityIdentifier("mobileHomeCreateSheet")
  }

  private var commodoreForm: some View {
    let nameLimit = CommodoreLookDraft.maxAliasLength
    return VStack(alignment: .leading, spacing: 10) {
      CommodoreLookHero(base: lookBase, tone: lookTone, isKorean: isKorean)
        .padding(.bottom, 6)

      Text(isKorean ? "사령관 이름" : "Commodore name")
        .fleetFont(.footnote, weight: .semibold)
        .foregroundStyle(FleetPalette.secondary)

      TextField(
        isKorean ? "사령관 이름 입력" : "Commodore name",
        text: $commodoreAlias
      )
      .onChange(of: commodoreAlias) { _, next in
        let clamped = CommodoreLookDraft.clamp(next)
        if clamped != next { commodoreAlias = clamped }
      }
      .fleetFont(.body)
      .padding(.horizontal, 14)
      .padding(.vertical, 12)
      .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 14, style: .continuous)
          .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
      )
      .disabled(isSubmitting || createdCommodoreId != nil)
      .submitLabel(.done)
      .onSubmit {
        if canSubmit { submit() }
      }
      .accessibilityIdentifier("mobileHomeCreateCommodoreAliasField")

      Text(
        commodoreAlias.unicodeScalars.count >= nameLimit
          ? (isKorean ? "사령관 이름은 최대 \(nameLimit)자까지 쓸 수 있어요." : "Names can be up to \(nameLimit) characters.")
          : (isKorean ? "만들면 대화가 열리고, 이어서 작전 구역을 추가할 수 있어요." : "Opens its conversation, then lets you add a Theater.")
      )
      .fleetFont(.footnote)
      .foregroundStyle(FleetPalette.secondary)

      DisclosureGroup(isExpanded: $showsLook) {
        CommodoreLookPicker(
          base: lookBase, tone: lookTone, isKorean: isKorean, isDisabled: isSubmitting,
          onBase: { base in
            lookBase = base
            // A promoted Commodore keeps its signature color.
            if MongleSpec.shared?.isPromotedBase(base) == true { lookTone = nil }
          },
          onTone: { lookTone = $0 }
        )
        .padding(.top, 12)
      } label: {
        Text(CommodoreLookStrings(isKorean: isKorean).shape)
          .fleetFont(.body, weight: .semibold)
          .foregroundStyle(FleetPalette.text)
          .frame(minHeight: 44)
          .accessibilityIdentifier("mobileHomeCreateLook")
      }
      .tint(FleetPalette.secondary)
    }
  }

  private var taskForceForm: some View {
    VStack(alignment: .leading, spacing: 16) {
      VStack(alignment: .leading, spacing: 8) {
        HStack {
          Text(isKorean ? "이름" : "Name")
            .fleetFont(.footnote, weight: .semibold)
            .foregroundStyle(FleetPalette.secondary)
          Spacer()
          Text("\(taskForceName.trimmingCharacters(in: .whitespacesAndNewlines).count)/\(MobileHomeCreationAPI.maxTaskForceNameLength)")
            .fleetFont(.caption2)
            .monospacedDigit()
            .foregroundStyle(FleetPalette.tertiary)
        }

        TextField(
          isKorean ? "태스크포스 이름" : "TaskForce name",
          text: $taskForceName
        )
        .fleetFont(.body)
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
          RoundedRectangle(cornerRadius: 14, style: .continuous)
            .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
        )
        .disabled(isSubmitting)
        .accessibilityIdentifier("mobileHomeCreateTaskForceNameField")
      }

      VStack(alignment: .leading, spacing: 8) {
        Text(isKorean ? "주제" : "Topic")
          .fleetFont(.footnote, weight: .semibold)
          .foregroundStyle(FleetPalette.secondary)

        TextField(
          isKorean ? "함께 논의할 주제를 입력하세요" : "What should this TaskForce discuss?",
          text: $taskForceTopic,
          axis: .vertical
        )
        .lineLimit(3...6)
        .fleetFont(.body)
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
          RoundedRectangle(cornerRadius: 14, style: .continuous)
            .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
        )
        .disabled(isSubmitting)
        .accessibilityIdentifier("mobileHomeCreateTaskForceTopicField")
      }

      VStack(alignment: .leading, spacing: 8) {
        HStack {
          Text(isKorean ? "참여 사령관" : "Participating Commodores")
            .fleetFont(.footnote, weight: .semibold)
            .foregroundStyle(FleetPalette.secondary)
          Spacer()
          Text(
            isKorean
              ? "\(selectedMemberIds.count)명 선택 (최소 2명)"
              : "\(selectedMemberIds.count) selected (min 2)"
          )
          .fleetFont(.caption1)
          .foregroundStyle(selectedMemberIds.count >= MobileHomeCreationAPI.minTaskForceMembers ? .secondary : .tertiary)
        }

        if commodores.count < MobileHomeCreationAPI.minTaskForceMembers {
          Text(
            isKorean
              ? "태스크포스를 만들려면 사령관이 2명 이상 필요합니다."
              : "At least 2 Commodores are required to create a TaskForce."
          )
          .fleetFont(.footnote)
          .foregroundStyle(FleetPalette.secondary)
          .padding(12)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        } else {
          VStack(spacing: 4) {
            ForEach(commodores) { commodore in
              let isSelected = selectedMemberIds.contains(commodore.commodoreId)
              Button {
                toggleMember(commodore.commodoreId)
              } label: {
                HStack(spacing: 12) {
                  avatar(commodore)
                    .frame(width: 44, height: 44)
                    .scaleEffect(30.0 / 44.0)
                    .frame(width: 30, height: 30)
                    .accessibilityHidden(true)

                  Text(commodore.displayName)
                    .fleetFont(.body, weight: isSelected ? .semibold : .regular)
                    .foregroundStyle(FleetPalette.text)
                    .lineLimit(1)

                  Spacer(minLength: 8)

                  Image(systemName: isSelected ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 20, weight: .medium))
                    .foregroundStyle(isSelected ? FleetPalette.text : Color.secondary)
                    .accessibilityHidden(true)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .background(
                  isSelected
                    ? RoundedRectangle(cornerRadius: 12, style: .continuous).fill(MobileHomePalette.selectedRowFill)
                    : RoundedRectangle(cornerRadius: 12, style: .continuous).fill(MobileHomePalette.subtleFill)
                )
                .contentShape(Rectangle())
              }
              .buttonStyle(.plain)
              .disabled(isSubmitting)
              .accessibilityAddTraits(isSelected ? [.isSelected] : [])
              .accessibilityIdentifier("mobileHomeCreateTaskForceMember_\(commodore.commodoreId)")
            }
          }
        }
      }
    }
  }

  private func toggleMember(_ id: String) {
    if let index = selectedMemberIds.firstIndex(of: id) {
      selectedMemberIds.remove(at: index)
    } else if selectedMemberIds.count < MobileHomeCreationAPI.maxTaskForceMembers {
      selectedMemberIds.append(id)
    }
    errorMessage = nil
  }

  private func submit() {
    guard canSubmit else { return }
    errorMessage = nil
    isSubmitting = true
    let kind = selectedKind
    let alias = commodoreAlias
    let name = taskForceName
    let topic = taskForceTopic
    let members = selectedMemberIds
    Task { @MainActor in
      defer { isSubmitting = false }
      do {
        switch kind {
        case .commodore:
          let createdId: String
          if let existing = createdCommodoreId {
            createdId = existing
          } else {
            createdId = try await MobileHomeCreationAPI.createCommodore(session: session, alias: alias)
          }
          createdCommodoreId = createdId
          do {
            bookSaved?(try await session.setCommodoreAvatar(commodoreId: createdId, base: lookBase, tone: lookTone))
          } catch is CancellationError {
            return
          } catch {
            errorMessage = isKorean
              ? "사령관은 만들었지만 모양을 저장하지 못했어요. 다시 시도해 주세요."
              : "The Commodore was created, but its look wasn't saved. Try again."
            return
          }
          onCreatedCommodore(createdId)
        case .taskForce:
          let createdId = try await MobileHomeCreationAPI.createTaskForce(
            session: session,
            name: name,
            topic: topic,
            memberIds: members
          )
          onCreatedTaskForce(createdId)
        }
      } catch is CancellationError {
        return
      } catch {
        errorMessage = error.localizedDescription
      }
    }
  }
}
