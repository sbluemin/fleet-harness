import SwiftUI

struct TaskForceHomeRow: View {
  let room: TaskForceSummary
  let avatarBook: [String: MongleLook]
  var isSelected: Bool = false
  var strings: TaskForceStrings = TaskForceStrings()
  var identifier = "taskforceRow:"
  let onOpen: (String) -> Void

  var body: some View {
    Button { onOpen(room.id) } label: {
      FleetRow(title: room.name, mark: room.unreadCount > 0 ? .unread : nil, isSelected: isSelected) {
        let judging = room.chainPaused ? [] : Set(room.judging)
        TaskForceAvatarStack(members: room.members, avatarBook: avatarBook, judging: judging, size: 40)
          .environment(\.fleetStillAvatars, judging.isEmpty)
      }
    }
    .buttonStyle(FleetRowPressStyle())
    .accessibilityElement(children: .combine)
    .accessibilityLabel(room.name)
    .accessibilityValue(room.unreadCount > 0 ? strings.unread(room.unreadCount) : "")
    .accessibilityAddTraits(isSelected ? [.isSelected] : [])
    .accessibilityIdentifier(identifier + room.id)
  }
}
