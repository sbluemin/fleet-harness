import SwiftUI

// MARK: - Home Summary

struct AttentionHomeSummaryView: View {
  @Environment(\.attentionCounts) private var counts
  let rows: [AttentionRow]
  var strings: AttentionStrings = .current
  let onOpenAll: () -> Void

  var body: some View {
    let deadline = rows.first?.expiresAt
    Button(action: onOpenAll) {
      HStack(spacing: 10) {
        Image(systemName: "bell.badge")
          .foregroundStyle(FleetPalette.warn)
        VStack(alignment: .leading, spacing: 4) {
          HStack {
            Text(strings.needsAttention).font(.subheadline.weight(.semibold))
            AttentionCountBadge(count: counts.total, strings: strings)
          }
          if let first = rows.first {
            SwarmTitleView(
              first.title,
              mode: first.objectiveExecutionMode,
              referenceId: first.objectiveId,
              textStyle: .footnote,
              prefix: first.kind.map { "\($0) · " },
              suffix: " · \(first.detail)"
            )
              .font(.footnote)
              .lineLimit(2)
              .foregroundStyle(FleetPalette.secondary)
              .multilineTextAlignment(.leading)
          }
        }
        Spacer()
        if let deadline {
          AttentionClockScope(active: true, overrideNowMs: nil) { now in
            let remaining = AttentionStrings.secondsLeft(expiresAt: deadline, nowMs: now)
            Text(strings.remainingCompact(remaining))
              .font(.caption.monospacedDigit())
              .foregroundStyle(remaining <= 30 ? FleetPalette.coral : FleetPalette.warn)
          }
        }
        Image(systemName: "chevron.right").foregroundStyle(FleetPalette.secondary)
      }
      .foregroundStyle(FleetPalette.text)
      .padding(14)
      .background(FleetPalette.panel, in: RoundedRectangle(cornerRadius: 16))
      .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(FleetPalette.hairline))
    }
    .buttonStyle(AttentionPressScaleStyle())
    .accessibilityIdentifier("attentionPhoneHomeSummary")
  }
}

struct AttentionInlineList: View {
  let projection: AttentionProjection
  let avatarBook: [String: MongleLook]
  let onSelect: (AttentionRow) -> Void
  let onOpenAll: () -> Void

  var body: some View {
    VStack(spacing: 0) {
      HStack {
        Text(AttentionStrings.current.needsAttention).font(.headline)
        AttentionCountBadge(count: projection.counts.total)
        Spacer()
        Button(AttentionStrings.current.seeAll, action: onOpenAll).frame(minHeight: 44)
      }
      .padding(.horizontal, 14)
      AttentionClockScope(active: projection.counts.hasUrgent, overrideNowMs: nil) { now in
        ForEach(projection.rows.prefix(5)) { row in
          Divider().padding(.leading, 14)
          AttentionRowButton(row: row, owner: row.ownerId.flatMap { projection.owners[$0] },
            avatarBook: avatarBook, nowMs: now, strings: .current, action: { onSelect(row) })
        }
      }
    }
    .background(AttentionPalette.elevatedSurface, in: RoundedRectangle(cornerRadius: 18))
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
            VStack(spacing: 12) {
              Image(systemName: "checkmark.circle")
                .font(.system(size: 32, weight: .light))
                .foregroundStyle(FleetPalette.secondary)
                .accessibilityHidden(true)

              Text(strings.listEmpty)
                .font(.subheadline)
                .foregroundStyle(FleetPalette.secondary)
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
                    owner: row.ownerId.flatMap { owners[$0] },
                    avatarBook: avatarBook,
                    nowMs: currentNowMs,
                    strings: strings,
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

              if rows.contains(where: { $0.expiresAt != nil && $0.handoffSpaceId == nil }) {
                Text(strings.listNote)
                  .font(.footnote)
                  .foregroundStyle(FleetPalette.secondary)
                  .padding(.horizontal, 8)
              }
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
          MobileHomeFloatingCircleButton(
            accessibilityLabel: strings.openMenu,
            accessibilityIdentifier: "attentionListMenuButton",
            action: onOpenMenu
          ) {
            MobileHomeMenuGlyph()
          }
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
          .foregroundStyle(FleetPalette.text)
          .lineLimit(2)
          .multilineTextAlignment(.center)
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
        .foregroundStyle(FleetPalette.text)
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
      HStack(spacing: 12) {
        if let owner {
          MongleAvatarView(input: ObjectiveAvatarResolver.commodoreInput(for: owner, book: avatarBook, size: 36))
            .accessibilityHidden(true)
        } else {
          Image(systemName: row.symbolName)
            .foregroundStyle(isLow ? FleetPalette.coral : FleetPalette.warn)
            .frame(width: 36, height: 36)
            .accessibilityHidden(true)
        }

        VStack(alignment: .leading, spacing: 2) {
          if let kind = row.kind {
            Label(kind, systemImage: row.symbolName)
              .font(.caption.weight(.semibold))
              .foregroundStyle(row.isReview ? FleetPalette.apex : FleetPalette.warn)
          }
          SwarmTitleView(
            row.title,
            mode: row.objectiveExecutionMode,
            referenceId: row.objectiveId,
            textStyle: .subheadline
          )
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(FleetPalette.text)
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? 3 : 1)

          Text(row.detail)
            .font(.footnote)
            .foregroundStyle(row.kind == nil ? FleetPalette.warn : FleetPalette.secondary)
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
          .foregroundStyle(FleetPalette.tertiary)
          .accessibilityHidden(true)
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 12)
      .frame(minHeight: 48)
      .contentShape(Rectangle())
    }
    .buttonStyle(AttentionPressScaleStyle())
    .accessibilityElement(children: .combine)
    .accessibilityLabel(accessibilityLabel(remaining: remaining))
    .accessibilityIdentifier("attentionRow_\(row.id)")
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
