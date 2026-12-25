import SwiftUI

// MARK: - Home Block

struct AttentionInlineList: View {
  let projection: AttentionProjection
  let avatarBook: [String: MongleLook]
  let onSelect: (AttentionRow) -> Void
  let onOpenAll: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack {
        Text(AttentionStrings.current.needsAttention)
          .fleetText(.body, weight: .medium)
          .foregroundStyle(FleetPalette.text)
          .accessibilityAddTraits(.isHeader)
          .accessibilityValue("\(projection.counts.total)")
        Spacer()
        Button(action: onOpenAll) {
          Text(AttentionStrings.current.seeAll)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
            .frame(minHeight: FleetSpace.touch)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
      }
      .padding(.horizontal, FleetSpace.m)
      AttentionClockScope(active: projection.counts.hasUrgent, overrideNowMs: nil) { now in
        VStack(spacing: 0) {
          ForEach(projection.rows.prefix(5)) { row in
            AttentionRowButton(row: row, owner: row.ownerId.flatMap { projection.owners[$0] },
              avatarBook: avatarBook, nowMs: now, strings: .current, action: { onSelect(row) })
          }
        }
      }
    }
  }
}

// MARK: - Full Attention List Screen (Global or Owner-Scoped)

/// Full "Needs attention" screen for phone (with back navigation) or split right pane (`embedded = true`).
/// Opening any row delegates navigation via `onSelectRow` and never answers a request directly.
struct AttentionFullListView: View {
  let rows: [AttentionRow]
  let owners: [String: CommodoreSummary]
  let avatarBook: [String: MongleLook]
  var embedded: Bool = false
  var title: String? = nil
  var strings: AttentionStrings = .current
  var nowMs: Int64? = nil
  let onSelectRow: (AttentionRow) -> Void
  var onBack: (() -> Void)? = nil
  var onOpenMenu: (() -> Void)? = nil

  private var hasTimedRows: Bool {
    rows.contains { $0.expiresAt != nil }
  }

  private var resolvedTitle: String {
    let trimmed = title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return trimmed.isEmpty ? strings.needsAttention : trimmed
  }

  var body: some View {
    VStack(spacing: 0) {
      headerBar

      ComputerUseStatus()
        .padding(.horizontal, 16)
        .padding(.top, 4)

      AttentionClockScope(active: hasTimedRows && nowMs == nil, overrideNowMs: nowMs) { currentNowMs in
        ScrollView {
          if rows.isEmpty {
            Text(strings.listEmpty)
              .fleetText(.body)
              .foregroundStyle(FleetPalette.secondary)
              .multilineTextAlignment(.center)
              .frame(maxWidth: .infinity)
              .padding(.horizontal, FleetSpace.xl)
              .padding(.vertical, 64)
              .accessibilityIdentifier("attentionFullListEmpty")
          } else {
            VStack(alignment: .leading, spacing: FleetSpace.m) {
              VStack(spacing: 0) {
                ForEach(rows) { row in
                  AttentionRowButton(
                    row: row,
                    owner: row.ownerId.flatMap { owners[$0] },
                    avatarBook: avatarBook,
                    nowMs: currentNowMs,
                    strings: strings,
                    action: { onSelectRow(row) }
                  )
                }
              }

              if rows.contains(where: { $0.expiresAt != nil && $0.handoffSpaceId == nil }) {
                Text(strings.listNote)
                  .fleetText(.aux)
                  .foregroundStyle(FleetPalette.secondary)
                  .padding(.horizontal, FleetSpace.m)
              }
            }
            .padding(.horizontal, FleetSpace.s)
            .padding(.top, FleetSpace.xs)
            .padding(.bottom, FleetSpace.xl)
          }
        }
      }
    }
    .background(AttentionPalette.canvas)
    .accessibilityAction(.escape) {
      if !embedded {
        onBack?()
      }
    }
    .accessibilityIdentifier("attentionFullListView")
  }

  private var headerBar: some View {
    FleetTopBar {
      if embedded {
        if let onOpenMenu {
          barButton("line.3.horizontal", strings.openMenu, "attentionListMenuButton", onOpenMenu)
        } else {
          emptySlot
        }
      } else if let onBack {
        barButton("chevron.left", strings.back, "attentionListBackButton", onBack)
      } else {
        emptySlot
      }
    } center: {
      Text(resolvedTitle)
        .fleetText(.body, weight: .medium)
        .foregroundStyle(FleetPalette.text)
        .lineLimit(2)
        .multilineTextAlignment(.center)
        .accessibilityAddTraits(.isHeader)
        .accessibilityValue(rows.isEmpty ? "" : strings.attentionCountAccessibility(rows.count))
    } trailing: {
      emptySlot
    }
  }

  private var emptySlot: some View {
    Color.clear.frame(width: FleetSpace.touch, height: FleetSpace.touch).accessibilityHidden(true)
  }

  private func barButton(_ symbol: String, _ label: String, _ identifier: String, _ action: @escaping () -> Void) -> some View {
    Button(action: action) { FleetBarIcon(symbol: symbol) }
      .buttonStyle(.plain)
      .accessibilityLabel(label)
      .accessibilityIdentifier(identifier)
  }
}

// MARK: - Reusable Row & Clock Helper

struct AttentionRowButton: View {
  let row: AttentionRow
  let owner: CommodoreSummary?
  let avatarBook: [String: MongleLook]
  let nowMs: Int64
  let strings: AttentionStrings
  let action: () -> Void

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    let remaining = row.expiresAt.map { AttentionStrings.secondsLeft(expiresAt: $0, nowMs: nowMs) }
    let isLow = remaining.map { $0 <= 30 } ?? false

    Button(action: action) {
      HStack(spacing: FleetSpace.m) {
        if let owner {
          MongleAvatarView(input: ObjectiveAvatarResolver.commodoreInput(for: owner, book: avatarBook, size: 36))
            .accessibilityHidden(true)
        } else {
          Image(systemName: row.symbolName)
            .font(.system(size: 18))
            .foregroundStyle(FleetPalette.text)
            .frame(width: 36, height: 36)
            .accessibilityHidden(true)
        }

        VStack(alignment: .leading, spacing: 2) {
          Text(row.title)
            .fleetText(.body)
            .foregroundStyle(FleetPalette.text)
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? 3 : 1)

          Text([row.kind, row.detail].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? 3 : 1)

          if let remaining, dynamicTypeSize.isAccessibilitySize { remainingText(remaining, isLow: isLow) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)

        if let remaining, !dynamicTypeSize.isAccessibilitySize { remainingText(remaining, isLow: isLow) }
      }
      .padding(.horizontal, FleetSpace.m)
      .padding(.vertical, FleetSpace.s)
      .frame(minHeight: 52)
      .contentShape(Rectangle())
    }
    .buttonStyle(FleetRowPressStyle())
    .accessibilityElement(children: .combine)
    .accessibilityLabel(accessibilityLabel(remaining: remaining))
    .accessibilityIdentifier("attentionRow_\(row.id)")
  }

  private func remainingText(_ remaining: Int, isLow: Bool) -> some View {
    Text(strings.remainingCompact(remaining))
      .fleetText(.aux, weight: .medium)
      .monospacedDigit()
      .foregroundStyle(isLow ? FleetPalette.coral : FleetPalette.warn)
      .lineLimit(1)
      .fixedSize()
  }

  private func accessibilityLabel(remaining: Int?) -> String {
    var parts = [row.kind, row.title, row.detail, owner?.displayName == row.title ? nil : owner?.displayName].compactMap { $0 }
    if let remaining { parts.append(strings.remainingCompact(remaining)) }
    return parts.joined(separator: ", ")
  }
}

struct AttentionClockScope<Content: View>: View {
  let active: Bool
  let overrideNowMs: Int64?
  @ViewBuilder let content: (Int64) -> Content

  var body: some View {
    if let overrideNowMs {
      content(overrideNowMs)
    } else if active {
      TimelineView(.periodic(from: .now, by: 1.0)) { context in
        content(Int64(context.date.timeIntervalSince1970 * 1000))
      }
    } else {
      content(Int64(Date().timeIntervalSince1970 * 1000))
    }
  }
}
