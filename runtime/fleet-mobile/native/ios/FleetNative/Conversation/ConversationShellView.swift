import SwiftUI

/// A Commodore's conversation with its bar: back, who it is, and one menu.
struct MobileHomeConversationShellView<Avatar: View, ConversationContent: View>: View {
  @State private var ownerRequest: OwnerConversationRequest?
  @Environment(\.openCommodoreBoard) private var openBoard
  let profileSession: ConsoleSessionHandle?
  let isKorean: Bool
  let consoleId: String
  let commodore: CommodoreSummary
  let isSplit: Bool
  var showBody = true
  let accessibilityFocus: AccessibilityFocusState<MobileHomeAccessibilityTarget?>.Binding
  let openDrawer: () -> Void
  let onBack: () -> Void
  let avatar: (CommodoreSummary) -> Avatar
  let conversationContent: (_ consoleId: String, _ commodoreId: String, _ onBack: @escaping () -> Void, _ request: Binding<OwnerConversationRequest?>) -> ConversationContent

  var body: some View {
    Group {
      if showBody {
        conversationContent(consoleId, commodore.commodoreId, onBack, $ownerRequest)
      } else {
        Color.clear
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .safeAreaInset(edge: .top, spacing: 0) {
      header.background { ConversationCanvas.color.ignoresSafeArea(.container, edges: .top) }
    }
    .background(ConversationCanvas.color)
  }

  private var title: some View {
    HStack(spacing: FleetSpace.s) {
      // The shared portrait draws at 44pt; scale it so the live look stays the same.
      avatar(commodore)
        .frame(width: 44, height: 44)
        .scaleEffect(28.0 / 44.0)
        .frame(width: 28, height: 28)
        .accessibilityHidden(true)
      Text(commodore.displayName)
        .fleetText(.body, weight: .medium)
        .foregroundStyle(FleetPalette.text)
        .lineLimit(1)
    }
    .frame(minHeight: FleetSpace.touch)
    .contentShape(Rectangle())
    .accessibilityElement(children: .combine)
    .accessibilityLabel("\(commodore.displayName), \(commodore.statusDisplay.text)")
    .accessibilityAddTraits(.isHeader)
    .accessibilityIdentifier("mobileHomeConversationHeaderTitle")
    .accessibilityFocused(accessibilityFocus, equals: .conversationHeader)
    .accessibilityAction(.escape, onBack)
  }

  private var header: some View {
    FleetTopBar {
      MobileHomeChromeButton(
        action: onBack,
        identifier: isSplit ? "mobileHomeConversationOverviewButton" : "mobileHomeConversationBackButton",
        name: isSplit
          ? (isKorean ? "홈 개요로 돌아가기" : "Back to home overview")
          : (isKorean ? "홈으로 돌아가기" : "Back to home")
      ) { FleetBarIcon(symbol: "chevron.left") }
        .buttonStyle(.plain)
    } center: {
      if let profileSession, showBody {
        CommodoreToolsMenu(session: profileSession, commodore: commodore, isKorean: isKorean, request: $ownerRequest, avatar: { avatar(commodore) }) {
          title
        }
        .id(commodore.commodoreId)
      } else {
        title
      }
    } trailing: {
      menu
    }
  }

  private var menu: some View {
    Menu {
      if profileSession != nil {
        Button { openBoard(commodore.commodoreId) } label: { Label(isKorean ? "목표" : "Objectives", systemImage: "scope") }
        Button { ownerRequest = OwnerConversationRequest(showsMail: true) } label: {
          Label(ConversationStrings(language: isKorean ? .ko : .en).mailTitle, systemImage: "envelope")
        }
      }
      if !isSplit {
        Button(action: openDrawer) { Label(isKorean ? "대화 목록" : "Conversations", systemImage: "list.bullet") }
      }
    } label: {
      FleetBarIcon(symbol: "ellipsis")
    }
    .accessibilityLabel(isKorean ? "대화 메뉴" : "Conversation menu")
    .accessibilityIdentifier("mobileHomeConversationMenuButton")
    .accessibilityFocused(accessibilityFocus, equals: .conversationMenuButton)
  }
}
