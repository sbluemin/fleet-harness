import SwiftUI

struct TaskForceJump: Equatable {
  let seq: Int?
  private let request = UUID()
}

/// A separate lazy row for every destination keeps scrollTo stable when folding.
enum TaskForceTimelineRow: Identifiable {
  case entry(TaskForceEntry)
  case fold(Int)
  case boundary

  var id: String {
    switch self {
    case .entry(let item): return "entry-\(item.seq)"
    case .fold(let seq): return "fold-\(seq)"
    case .boundary: return "unread"
    }
  }

  static func rows(entries: [TaskForceEntry], folds: TaskForceSupersedes, expanded: Set<Int>,
                   boundary: Int?) -> [Self] {
    var rows: [Self] = []
    let boundaryTarget = boundary.flatMap { folds.foldedEntryToTarget[$0] }
    for entry in entries {
      if let target = folds.anchorBeforeSeq[entry.seq] {
        if boundaryTarget == target && !expanded.contains(target) { rows.append(.boundary) }
        rows.append(.fold(target))
        if expanded.contains(target) {
          for reply in folds.groupsByTargetSeq[target] ?? [] {
            if reply.seq == boundary { rows.append(.boundary) }
            rows.append(.entry(reply))
          }
        }
      }
      guard folds.foldedEntryToTarget[entry.seq] == nil, isShownInTaskforceRoom(entry) else { continue }
      if entry.seq == boundary { rows.append(.boundary) }
      rows.append(.entry(entry))
    }
    return rows
  }
}

struct TaskForcePositions: PreferenceKey {
  struct Value: Equatable {
    var header: CGFloat?
    var dock: CGFloat?
    var bottom: CGFloat?
    var replies: [Int: CGRect] = [:]
  }

  static let defaultValue = Value()
  static func reduce(value: inout Value, nextValue: () -> Value) {
    let next = nextValue()
    value.header = next.header ?? value.header
    value.dock = next.dock ?? value.dock
    value.bottom = next.bottom ?? value.bottom
    value.replies.merge(next.replies) { _, new in new }
  }
}

extension View {
  func taskForcePosition(_ value: @escaping (CGRect) -> TaskForcePositions.Value) -> some View {
    background {
      GeometryReader { proxy in
        Color.clear.preference(key: TaskForcePositions.self, value: value(proxy.frame(in: .global)))
      }
    }
  }
}

struct TaskForceTopicChange: View {
  let entry: TaskForceEntry
  let strings: TaskForceStrings
  @State private var expanded = false

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Button { expanded.toggle() } label: {
        HStack(spacing: 5) {
          Text(strings.changedTopic + " · " + extractTaskforceExcerpt(entry.text, maxChars: 52))
            .lineLimit(1).truncationMode(.tail)
          Image(systemName: expanded ? "chevron.up" : "chevron.down").font(.caption2)
        }
        .frame(minHeight: 36)
      }
      .buttonStyle(.plain)
      if expanded {
        Text(strings.currentTopic).bold()
        Text(entry.text).textSelection(.enabled)
        if let previous = entry.previousTopic {
          Text(strings.previousTopic).bold()
          Text(previous).textSelection(.enabled)
        }
      }
    }
    .fleetFont(.caption1)
    .foregroundStyle(FleetPalette.secondary)
    .frame(maxWidth: .infinity)
    .padding(.horizontal, 10)
  }
}
