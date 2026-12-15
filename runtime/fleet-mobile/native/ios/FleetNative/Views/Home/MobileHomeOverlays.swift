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

private struct DrawerAvatarSlot<Avatar: View>: View {
  @Environment(\.scenePhase) private var appPhase
  @Environment(\.drawerPlaybackReady) private var ready
  @State private var inViewport = false
  @ViewBuilder let avatar: Avatar

  var body: some View {
    avatar
      .environment(\.scenePhase, MobileHomeDrawerAvatarVisibility.effectiveScenePhase(
        appPhase: appPhase, horizontallyReady: ready, verticallyVisible: inViewport
      ))
      .frame(width: 44, height: 44)
      .scaleEffect(30.0 / 44.0)
      .frame(width: 30, height: 30)
      .onGeometryChange(for: Bool.self) { geometry in
        guard let clip = geometry.bounds(of: .scrollView) else { return false }
        return MobileHomeDrawerAvatarVisibility.isVerticallyVisible(
          minY: -clip.minY, maxY: geometry.size.height - clip.minY, viewportHeight: clip.height
        )
      } action: { inViewport = $0 }
      .accessibilityHidden(true)
  }
}

// MARK: - Left Glass Drawer

struct MobileHomeGlassDrawerView<Avatar: View>: View {
  let activeTab: MobileHomeTab
  let commodores: [CommodoreSummary]
  let selectedCommodoreId: String?
  let guidesToConversationSelection: Bool
  let accessibilityFocus: AccessibilityFocusState<MobileHomeAccessibilityTarget?>.Binding
  let onSelectTab: (MobileHomeTab) -> Void
  let onSelectCommodore: (CommodoreSummary) -> Void
  var opensGlobalSearch: Bool = false
  let onOpenSearch: () -> Void
  let onOpenConsoleManager: () -> Void
  let onClose: () -> Void
  let isAccessible: Bool
  var moreCoordinator: MoreCoordinator? = nil
  let avatar: (CommodoreSummary) -> Avatar

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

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
      // Primary 3 destinations
      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 8) {
          drawerPrimaryRow(tab: .home)

          MobileHomeChromeButton(
            action: onClose,
            drawer: .init(identifier: "mobileHomeDrawerCloseButton", label: "메뉴 닫기", onEscape: onClose)
          ) {
            Image(systemName: "xmark")
              .font(.system(size: 16, weight: .medium))
              .foregroundStyle(.primary)
              .frame(width: 44, height: 44)
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
        }

        drawerPrimaryRow(tab: .conversation)
        drawerPrimaryRow(tab: .more)
      }
      .padding(.horizontal, 16)
      .padding(.top, 14)
      .padding(.bottom, 12)

      // Real commodores roster
      ScrollViewReader { proxy in
        ScrollView {
          VStack(alignment: .leading, spacing: 4) {
            if !commodores.isEmpty {
              HStack(spacing: 8) {
                Text("사령관")
                  .fleetFont(.footnote, weight: .semibold)
                  .foregroundStyle(.secondary)
                  .accessibilityAddTraits(.isHeader)

                if guidesToConversationSelection {
                  Text("대화할 사령관을 선택하세요")
                    .fleetFont(.caption1, weight: .medium)
                    .foregroundStyle(.primary)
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

              LazyVStack(spacing: 2) {
                ForEach(commodores) { commodore in
                  let isSelected = selectedCommodoreId == commodore.commodoreId
                  Button {
                    onSelectCommodore(commodore)
                  } label: {
                    HStack(spacing: 14) {
                      DrawerAvatarSlot { avatar(commodore) }

                      Text(commodore.displayName)
                        .fleetFont(.body, weight: isSelected ? .semibold : .regular)
                        .foregroundStyle(.primary)
                        .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)

                      Spacer(minLength: 8)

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
                  .padding(.horizontal, 10)
                  .accessibilityLabel(commodore.displayName)
                  .accessibilityHint("대화를 엽니다")
                  .accessibilityAction(.escape, onClose)
                  .accessibilityAddTraits(isSelected ? [.isSelected] : [])
                  .accessibilityFocused(accessibilityFocus, equals: .drawerCommodore(commodore.commodoreId))
                  .accessibilityIdentifier("mobileHomeDrawerCommodore_\(commodore.commodoreId)")
                }
              }
            } else {
              Text(guidesToConversationSelection ? "대화할 사령관이 아직 없습니다" : "등록된 사령관이 없습니다")
                .fleetFont(.subheadline)
                .foregroundStyle(.secondary)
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

      // Footer with real actions only (Search & Console Manager)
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
          .foregroundStyle(.primary)
          .padding(.horizontal, 12)
          .padding(.vertical, 8)
          .frame(maxWidth: .infinity, minHeight: 44)
          .background(MobileHomePalette.elevatedSurface.opacity(0.9), in: Capsule())
          .overlay(
            Capsule()
              .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
          )
        }
        .buttonStyle(MobileHomePressScaleStyle())

        MobileHomeChromeButton(
          action: onOpenConsoleManager,
          drawer: .init(identifier: "mobileHomeDrawerConsoleButton", label: "콘솔 관리", onEscape: onClose)
        ) {
          Image(systemName: "server.rack")
            .font(.system(size: 16, weight: .medium))
            .foregroundStyle(.primary)
            .frame(width: 44, height: 44)
            .background(MobileHomePalette.elevatedSurface.opacity(0.9), in: Circle())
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
          .fill(MobileHomePalette.canvas.opacity(0.68))
      }
      // Shadow the panel silhouette, not the live Metal views and text in front of it.
      .shadow(color: Color.black.opacity(0.14), radius: 22, x: 6, y: 0)
      .ignoresSafeArea(edges: [.top, .bottom, .leading])
    }
    .overlay {
      drawerShape
        .strokeBorder(MobileHomePalette.hairline, lineWidth: 0.75)
        .ignoresSafeArea(edges: [.top, .bottom, .leading])
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("mobileHomeGlassDrawer")
  }

  private func drawerPrimaryRow(tab: MobileHomeTab) -> some View {
    let isActive = activeTab == tab
    return MobileHomeChromeButton(
      action: { onSelectTab(tab) },
      drawer: .init(
        identifier: "mobileHomeDrawerNav_\(tab.rawValue)",
        label: tab.koreanTitle,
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
      }
      .foregroundStyle(.primary)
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
            .foregroundStyle(.secondary)
            .accessibilityHidden(true)

          TextField("사령관 이름이나 최근 대화 검색", text: $query)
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
                .foregroundStyle(.tertiary)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("검색어 지우기")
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

        Button("취소", action: onClose)
          .fleetFont(.body, weight: .medium)
          .foregroundStyle(.primary)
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
            .foregroundStyle(.tertiary)
          Text("검색 결과가 없습니다")
            .fleetFont(.headline)
            .foregroundStyle(.primary)
          Text("다른 검색어를 입력해 보세요.")
            .fleetFont(.subheadline)
            .foregroundStyle(.secondary)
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
