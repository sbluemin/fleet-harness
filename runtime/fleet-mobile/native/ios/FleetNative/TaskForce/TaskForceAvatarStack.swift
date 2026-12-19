import SwiftUI

struct TaskForceAvatarStack: View {
  let members: [String]
  let avatarBook: [String: MongleLook]
  var judging: Set<String> = []
  var size: CGFloat = 44

  private var shown: [String] { Array(members.prefix(4)) }
  private var avatarSize: CGFloat { shown.count <= 1 ? size : (size * 0.6).rounded() }

  var body: some View {
    ZStack(alignment: .topLeading) {
      if shown.isEmpty {
        Circle()
          .fill(Color.secondary.opacity(0.16))
          .overlay(
            Image(systemName: "person.2.fill")
              .font(.system(size: max(12, size * 0.38)))
              .foregroundStyle(FleetPalette.secondary)
          )
      } else {
        ForEach(Array(shown.enumerated()), id: \.element) { index, commodoreId in
          let offset = avatarOffset(index: index, count: shown.count)
          TaskForceMemberAvatar(
            commodoreId: commodoreId,
            avatarBook: avatarBook,
            isJudging: judging.contains(commodoreId),
            size: avatarSize
          )
          .offset(x: offset.x, y: offset.y)
          .zIndex(Double(index + 1))
        }
      }
    }
    .frame(width: size, height: size, alignment: .topLeading)
    .clipped()
    .accessibilityHidden(true)
  }

  private func avatarOffset(index: Int, count: Int) -> CGPoint {
    let inset = size * 0.05
    let rightX = size - inset - avatarSize
    let bottomY = size - inset - avatarSize
    switch count {
    case 1: return .zero
    case 2: return index == 0 ? CGPoint(x: inset, y: inset) : CGPoint(x: rightX, y: bottomY)
    case 3:
      if index == 0 { return CGPoint(x: inset, y: inset) }
      if index == 1 { return CGPoint(x: rightX, y: inset) }
      return CGPoint(x: size * 0.2, y: bottomY)
    default:
      switch index {
      case 0: return CGPoint(x: inset, y: inset)
      case 1: return CGPoint(x: rightX, y: inset)
      case 2: return CGPoint(x: inset, y: bottomY)
      default: return CGPoint(x: rightX, y: bottomY)
      }
    }
  }
}

struct TaskForceMemberAvatar: View {
  let commodoreId: String
  let avatarBook: [String: MongleLook]
  var isJudging: Bool = false
  var size: CGFloat = 28

  private var input: MongleAvatarInput {
    let state = isJudging ? "running" : "idle"
    let look = MongleSpec.shared?.resolveLook(forCommodoreId: commodoreId, in: avatarBook)
    return MongleAvatarInput(
      baseId: look?.base ?? 1,
      tone: look?.tone,
      role: "commodore",
      state: state,
      activity: nil,
      size: size
    )
  }

  var body: some View { MongleAvatarView(input: input) }
}
