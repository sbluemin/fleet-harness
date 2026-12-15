import SwiftUI

struct OwnerConversationRequest: Equatable {
  var draft: String? = nil
  var objectiveId: String? = nil
}

/// A sheet keeps the conversation, its scroll position and its unsent draft mounted.
struct CommodoreToolsMenu<LabelView: View>: View {
  let session: ConsoleSessionHandle
  let commodoreId: String
  let isKorean: Bool
  @Binding var request: OwnerConversationRequest?
  @ViewBuilder let label: () -> LabelView
  @State private var selection: Destination?

  private enum Destination: String, CaseIterable, Identifiable {
    case profile, memory, routines
    var id: String { rawValue }
    var icon: String {
      switch self {
      case .profile: "person.crop.circle"
      case .memory: "books.vertical"
      case .routines: "calendar.badge.clock"
      }
    }
    func title(_ ko: Bool) -> String {
      switch self {
      case .profile: ko ? "프로필" : "Profile"
      case .memory: ko ? "기억" : "Memory"
      case .routines: ko ? "루틴" : "Routines"
      }
    }
  }

  var body: some View {
    Menu {
      ForEach(Destination.allCases) { item in
        Button {
          if session.isValid { selection = item }
        } label: {
          Label(item.title(isKorean), systemImage: item.icon)
        }
      }
    } label: { label() }
    .accessibilityHint(isKorean ? "프로필, 기억, 루틴 열기" : "Open profile, memory or routines")
    .sheet(item: $selection) { item in
      NavigationStack {
        Group {
          switch item {
          case .profile: CommodoreProfileView(session: session, commodoreId: commodoreId)
          case .memory:
            CommodoreMemoryView(
              session: session, commodoreId: commodoreId,
              onOpenObjective: { id in
                selection = nil
                request = OwnerConversationRequest(objectiveId: id)
              },
              onRequestReview: { draft in
                selection = nil
                request = OwnerConversationRequest(draft: draft)
              }
            )
          case .routines: CommodoreRoutinesView(session: session, commodoreId: commodoreId)
          }
        }
        .navigationTitle(item.title(isKorean))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button(isKorean ? "닫기" : "Close") { selection = nil }
          }
        }
      }
      .environment(\.locale, Locale(identifier: isKorean ? "ko" : "en"))
    }
  }
}
