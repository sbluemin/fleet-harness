import SwiftUI

// MARK: - Phone Home Summary (1 + 3, See All from 5+)

/// Renders the phone home attention block from concrete `AttentionRow` items:
/// first row as the primary summary card, up to 3 following rows, and "See all" from 5 items.
struct AttentionPhoneHomeSummaryView: View {
  let rows: [AttentionRow]
  var strings: AttentionStrings = .current
  var nowMs: Int64? = nil
  let onSelectRow: (AttentionRow) -> Void
  let onOpenAll: () -> Void

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  private static let followingLimit = 3
  private static let seeAllThreshold = 5

  private var hasTimedRows: Bool {
    rows.contains { $0.expiresAt != nil }
  }

  var body: some View {
    if let top = rows.first {
      AttentionClockScope(active: hasTimedRows && nowMs == nil, overrideNowMs: nowMs) { currentNowMs in
        VStack(alignment: .leading, spacing: 10) {
          primarySummaryCard(row: top, totalCount: rows.count, nowMs: currentNowMs)

          let following = Array(rows.dropFirst().prefix(Self.followingLimit))
          if !following.isEmpty {
            VStack(spacing: 0) {
              ForEach(Array(following.enumerated()), id: \.element.id) { index, row in
                AttentionRowButton(
                  row: row,
                  nowMs: currentNowMs,
                  strings: strings,
                  compact: true,
                  action: { onSelectRow(row) }
                )
                if index < following.count - 1 {
                  Divider()
                    .overlay(AttentionPalette.hairline)
                    .padding(.leading, 56)
                }
              }
            }
            .background(
              AttentionPalette.elevatedSurface,
              in: RoundedRectangle(cornerRadius: 18, style: .continuous)
            )
            .overlay(
              RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(AttentionPalette.hairline, lineWidth: 1)
            )
          }

          if rows.count >= Self.seeAllThreshold {
            Button(action: onOpenAll) {
              HStack(spacing: 6) {
                Text(strings.seeAll)
                  .font(.footnote.weight(.semibold))
                AttentionCountBadge(count: rows.count, strings: strings, emphasized: false)
                Spacer()
                Image(systemName: "chevron.right")
                  .font(.system(size: 12, weight: .semibold))
                  .foregroundStyle(.tertiary)
                  .accessibilityHidden(true)
              }
              .foregroundStyle(.primary)
              .padding(.horizontal, 14)
              .frame(minHeight: 44)
              .background(
                AttentionPalette.subtleFill,
                in: RoundedRectangle(cornerRadius: 14, style: .continuous)
              )
            }
            .buttonStyle(AttentionPressScaleStyle())
            .accessibilityLabel("\(strings.seeAll), \(strings.attentionCountAccessibility(rows.count))")
            .accessibilityIdentifier("attentionPhoneSeeAllButton")
          }
        }
      }
      .accessibilityIdentifier("attentionPhoneHomeSummary")
    }
  }

  private func primarySummaryCard(row: AttentionRow, totalCount: Int, nowMs: Int64) -> some View {
    let remaining = row.expiresAt.map { AttentionStrings.secondsLeft(expiresAt: $0, nowMs: nowMs) }
    let isLow = remaining.map { $0 <= 30 } ?? false

    return ZStack(alignment: .bottom) {
      if totalCount > 1 {
        RoundedRectangle(cornerRadius: 20, style: .continuous)
          .fill(AttentionPalette.subtleFill)
          .overlay(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
              .strokeBorder(AttentionPalette.hairline, lineWidth: 1)
          )
          .padding(.horizontal, 10)
          .offset(y: 6)
          .accessibilityHidden(true)
      }

      Button {
        onSelectRow(row)
      } label: {
        HStack(spacing: 14) {
          RoundedRectangle(cornerRadius: 12, style: .continuous)
            .fill(isLow ? AttentionPalette.urgentBackground : AttentionPalette.awaitingBackground)
            .frame(width: 44, height: 44)
            .overlay {
              Image(systemName: row.destination.symbolName)
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(isLow ? AttentionPalette.urgentForeground : AttentionPalette.awaitingForeground)
            }
            .accessibilityHidden(true)

          VStack(alignment: .leading, spacing: 3) {
            Text(row.title)
              .font(.subheadline.weight(.bold))
              .foregroundStyle(.primary)
              .lineLimit(dynamicTypeSize.isAccessibilitySize ? 3 : 1)

            HStack(spacing: 6) {
              Text(row.detail)
                .font(.footnote)
                .foregroundStyle(isLow ? AttentionPalette.urgentForeground : AttentionPalette.awaitingForeground)
                .lineLimit(dynamicTypeSize.isAccessibilitySize ? 3 : 1)

              if let remaining {
                Text("· \(strings.remainingCompact(remaining))")
                  .font(.footnote.monospacedDigit().weight(.medium))
                  .foregroundStyle(isLow ? AttentionPalette.urgentForeground : .secondary)
                  .lineLimit(1)
              }
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)

          if totalCount > 1 {
            AttentionCountBadge(count: totalCount, strings: strings)
          }

          Image(systemName: "chevron.right")
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(.tertiary)
            .accessibilityHidden(true)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .background(
          AttentionPalette.elevatedSurface,
          in: RoundedRectangle(cornerRadius: 20, style: .continuous)
        )
        .overlay(
          RoundedRectangle(cornerRadius: 20, style: .continuous)
            .strokeBorder(AttentionPalette.strongHairline, lineWidth: 1)
        )
        .shadow(color: AttentionPalette.floatingShadow, radius: 8, x: 0, y: 2)
      }
      .buttonStyle(AttentionPressScaleStyle())
      .accessibilityElement(children: .combine)
      .accessibilityLabel(rowAccessibilityLabel(row: row, remaining: remaining, totalCount: totalCount))
      .accessibilityIdentifier("attentionPrimarySummaryCard")
    }
    .padding(.bottom, totalCount > 1 ? 6 : 0)
  }

  private func rowAccessibilityLabel(row: AttentionRow, remaining: Int?, totalCount: Int) -> String {
    var parts = [strings.needsAttention, row.title, row.detail]
    if let remaining {
      parts.append(strings.remainingCompact(remaining))
    }
    if totalCount > 1 {
      parts.append(strings.attentionCountAccessibility(totalCount))
    }
    return parts.joined(separator: ", ")
  }
}

// MARK: - Split Home Summary (Up to 5 Rows)

/// Renders up to 5 attention rows in the split-view home overview, with "See all" when more exist.
struct AttentionSplitHomeSummaryView: View {
  let rows: [AttentionRow]
  var strings: AttentionStrings = .current
  var nowMs: Int64? = nil
  let onSelectRow: (AttentionRow) -> Void
  let onOpenAll: () -> Void

  private static let maxVisibleRows = 5

  private var hasTimedRows: Bool {
    rows.contains { $0.expiresAt != nil }
  }

  var body: some View {
    if !rows.isEmpty {
      AttentionClockScope(active: hasTimedRows && nowMs == nil, overrideNowMs: nowMs) { currentNowMs in
        VStack(alignment: .leading, spacing: 8) {
          HStack(spacing: 8) {
            Text(strings.needsAttention)
              .font(.footnote.weight(.semibold))
              .foregroundStyle(.secondary)
              .accessibilityAddTraits(.isHeader)

            AttentionCountBadge(count: rows.count, strings: strings)

            Spacer()

            if rows.count > Self.maxVisibleRows {
              Button(action: onOpenAll) {
                Text(strings.seeAll)
                  .font(.footnote.weight(.semibold))
                  .foregroundStyle(.primary)
                  .padding(.horizontal, 8)
                  .padding(.vertical, 4)
              }
              .buttonStyle(.plain)
              .accessibilityIdentifier("attentionSplitSeeAllButton")
            }
          }
          .padding(.horizontal, 4)

          let visible = Array(rows.prefix(Self.maxVisibleRows))
          VStack(spacing: 0) {
            ForEach(Array(visible.enumerated()), id: \.element.id) { index, row in
              AttentionRowButton(
                row: row,
                nowMs: currentNowMs,
                strings: strings,
                compact: false,
                action: { onSelectRow(row) }
              )
              if index < visible.count - 1 {
                Divider()
                  .overlay(AttentionPalette.hairline)
                  .padding(.leading, 56)
              }
            }
          }
          .background(
            AttentionPalette.elevatedSurface,
            in: RoundedRectangle(cornerRadius: 18, style: .continuous)
          )
          .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
              .strokeBorder(AttentionPalette.hairline, lineWidth: 1)
          )
        }
      }
      .accessibilityIdentifier("attentionSplitHomeSummary")
    }
  }
}

// MARK: - Full Attention List Screen (Global or Owner-Scoped)

/// Full "Needs attention" screen for phone (with back navigation) or split right pane (`embedded = true`).
/// Opening any row delegates navigation via `onSelectRow` and never answers a request directly.
struct AttentionFullListView: View {
  let rows: [AttentionRow]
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

      AttentionClockScope(active: hasTimedRows && nowMs == nil, overrideNowMs: nowMs) { currentNowMs in
        ScrollView {
          if rows.isEmpty {
            VStack(spacing: 12) {
              Image(systemName: "checkmark.circle")
                .font(.system(size: 32, weight: .light))
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)

              Text(strings.listEmpty)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            }
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 24)
            .padding(.vertical, 64)
            .accessibilityIdentifier("attentionFullListEmpty")
          } else {
            VStack(alignment: .leading, spacing: 12) {
              VStack(spacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                  AttentionRowButton(
                    row: row,
                    nowMs: currentNowMs,
                    strings: strings,
                    compact: false,
                    action: { onSelectRow(row) }
                  )
                  if index < rows.count - 1 {
                    Divider()
                      .overlay(AttentionPalette.hairline)
                      .padding(.leading, 56)
                  }
                }
              }
              .background(
                AttentionPalette.elevatedSurface,
                in: RoundedRectangle(cornerRadius: 20, style: .continuous)
              )
              .overlay(
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                  .strokeBorder(AttentionPalette.hairline, lineWidth: 1)
              )

              Text(strings.listNote)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .padding(.horizontal, 8)
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 28)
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
    HStack(spacing: 10) {
      if embedded {
        if let onOpenMenu {
          circularHeaderButton(
            symbol: "line.3.horizontal",
            label: strings.openMenu,
            identifier: "attentionListMenuButton",
            action: onOpenMenu
          )
        } else {
          Color.clear.frame(width: 44, height: 44).accessibilityHidden(true)
        }
      } else if let onBack {
        circularHeaderButton(
          symbol: "chevron.left",
          label: strings.back,
          identifier: "attentionListBackButton",
          action: onBack
        )
      } else {
        Color.clear.frame(width: 44, height: 44).accessibilityHidden(true)
      }

      Spacer(minLength: 4)

      HStack(spacing: 6) {
        Text(resolvedTitle)
          .font(.headline)
          .foregroundStyle(.primary)
          .lineLimit(1)
          .accessibilityAddTraits(.isHeader)

        AttentionCountBadge(count: rows.count, strings: strings)
      }

      Spacer(minLength: 4)

      Color.clear
        .frame(width: 44, height: 44)
        .accessibilityHidden(true)
    }
    .padding(.horizontal, 16)
    .padding(.top, 8)
    .padding(.bottom, 8)
  }

  private func circularHeaderButton(
    symbol: String,
    label: String,
    identifier: String,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      Image(systemName: symbol)
        .font(.system(size: 16, weight: .semibold))
        .foregroundStyle(.primary)
        .frame(width: 44, height: 44)
        .background(AttentionPalette.elevatedSurface, in: Circle())
        .overlay(Circle().strokeBorder(AttentionPalette.hairline, lineWidth: 1))
        .shadow(color: AttentionPalette.floatingShadow, radius: 6, x: 0, y: 2)
    }
    .buttonStyle(AttentionPressScaleStyle())
    .accessibilityLabel(label)
    .accessibilityIdentifier(identifier)
  }
}

// MARK: - Reusable Row & Clock Helper

struct AttentionRowButton: View {
  let row: AttentionRow
  let nowMs: Int64
  let strings: AttentionStrings
  let compact: Bool
  let action: () -> Void

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    let remaining = row.expiresAt.map { AttentionStrings.secondsLeft(expiresAt: $0, nowMs: nowMs) }
    let isLow = remaining.map { $0 <= 30 } ?? false

    Button(action: action) {
      HStack(spacing: 12) {
        RoundedRectangle(cornerRadius: 10, style: .continuous)
          .fill(
            isLow
              ? AttentionPalette.urgentBackground
              : (row.destination.isUrgentCategory ? AttentionPalette.awaitingBackground : AttentionPalette.subtleFill)
          )
          .frame(width: compact ? 32 : 36, height: compact ? 32 : 36)
          .overlay {
            Image(systemName: row.destination.symbolName)
              .font(.system(size: compact ? 14 : 16, weight: .semibold))
              .foregroundStyle(
                isLow
                  ? AttentionPalette.urgentForeground
                  : (row.destination.isUrgentCategory ? AttentionPalette.awaitingForeground : .primary)
              )
          }
          .accessibilityHidden(true)

        VStack(alignment: .leading, spacing: 2) {
          Text(row.title)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.primary)
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? 3 : 1)

          Text(row.detail)
            .font(.footnote)
            .foregroundStyle(isLow ? AttentionPalette.urgentForeground : AttentionPalette.awaitingForeground)
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? 3 : 1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)

        if let remaining {
          Text(strings.remainingCompact(remaining))
            .font(.caption.monospacedDigit().weight(.semibold))
            .foregroundStyle(isLow ? AttentionPalette.urgentForeground : .secondary)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(
              isLow ? AttentionPalette.urgentBackground : AttentionPalette.subtleFill,
              in: Capsule()
            )
            .lineLimit(1)
        }

        Image(systemName: "chevron.right")
          .font(.system(size: 12, weight: .semibold))
          .foregroundStyle(.tertiary)
          .accessibilityHidden(true)
      }
      .padding(.horizontal, 14)
      .padding(.vertical, compact ? 10 : 12)
      .frame(minHeight: 48)
      .contentShape(Rectangle())
    }
    .buttonStyle(AttentionPressScaleStyle())
    .accessibilityElement(children: .combine)
    .accessibilityLabel(accessibilityLabel(remaining: remaining))
    .accessibilityIdentifier("attentionRow_\(row.id)")
  }

  private func accessibilityLabel(remaining: Int?) -> String {
    if let remaining {
      return "\(row.title), \(row.detail), \(strings.remainingCompact(remaining))"
    }
    return "\(row.title), \(row.detail)"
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
