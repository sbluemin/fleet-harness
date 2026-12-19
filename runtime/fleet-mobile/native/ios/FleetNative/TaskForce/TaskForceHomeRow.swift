import SwiftUI

struct TaskForceHomeRow: View {
  let room: TaskForceSummary
  let avatarBook: [String: MongleLook]
  var isSelected: Bool = false
  var strings: TaskForceStrings = TaskForceStrings()
  var now: Date = Date()
  let onOpen: (String) -> Void

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  private var timestampText: String {
    MobileHomeFormatting.relativeTimestamp(milliseconds: Double(room.preview?.at ?? room.createdAt), now: now)
  }

  private var subtitleText: String {
    TaskForceStrings.homeRowSubtitle(previewText: room.preview?.text, topic: room.topic, strings: strings)
  }

  var body: some View {
    Button { onOpen(room.id) } label: {
      HStack(alignment: .top, spacing: 12) {
        TaskForceAvatarStack(
          members: room.members, avatarBook: avatarBook, judging: Set(room.judging), size: 44
        )
        VStack(alignment: .leading, spacing: 4) {
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(room.name)
              .fleetFont(.body, weight: .semibold)
              .foregroundStyle(FleetPalette.text)
              .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
            Spacer(minLength: 8)
            if !timestampText.isEmpty {
              Text(timestampText)
                .fleetFont(.caption1)
                .foregroundStyle(FleetPalette.secondary)
                .monospacedDigit()
            }
          }
          Text(subtitleText)
            .fleetFont(.footnote)
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(2)
            .multilineTextAlignment(.leading)
        }
      }
      .padding(.vertical, 4)
      .padding(.horizontal, isSelected ? 8 : 0)
      .background(
        isSelected
          ? RoundedRectangle(cornerRadius: 10, style: .continuous).fill(FleetPalette.text.opacity(0.14))
          : nil
      )
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .combine)
    .accessibilityLabel("\(room.name), \(subtitleText)")
    .accessibilityIdentifier("taskforceRow:\(room.id)")
  }
}
