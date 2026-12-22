import SwiftUI

// MARK: - Highlighted Search Match Text

enum ObjectiveHighlightedText {
  static func make(
    _ text: String,
    query: String,
    highlightColor: Color = FleetPalette.apex
  ) -> AttributedString {
    var attributed = AttributedString(text)
    let ranges = ObjectiveSearchMatch.matchRanges(in: text, query: query)
    guard !ranges.isEmpty else { return attributed }
    for range in ranges {
      if let attrRange = Range(range, in: attributed) {
        attributed[attrRange].backgroundColor = highlightColor.opacity(0.22)
        attributed[attrRange].foregroundColor = FleetPalette.text
      }
    }
    return attributed
  }
}

// MARK: - Active Filter Chips Bar

struct ObjectiveActiveFiltersBar: View {
  let filter: ObjectiveBoardFilter
  let commodores: [CommodoreSummary]
  let shownCount: Int
  let totalCount: Int
  let strings: ObjectiveStrings
  let onRemoveCommodore: (String) -> Void
  let onClearAttention: () -> Void
  let onClearDue: () -> Void
  let onClearOverdue: () -> Void
  let onClearSearch: () -> Void
  let onClearAll: () -> Void

  private var selectedCommodores: [CommodoreSummary] {
    commodores.filter { filter.selectedCommodoreIds.contains($0.commodoreId) }
  }

  var body: some View {
    HStack(spacing: 8) {
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 6) {
          Text(strings.filterScopeSummary(shown: shownCount, total: totalCount))
            .fleetFont(.caption1, weight: .semibold)
            .monospacedDigit()
            .foregroundStyle(FleetPalette.secondary)
            .padding(.trailing, 2)
            .accessibilityIdentifier("objectiveFilterScopeSummary")

          ForEach(selectedCommodores) { owner in
            filterChip(
              label: owner.displayName,
              tint: FleetPalette.text,
              id: "objectiveActiveChip_commodore_\(owner.commodoreId)"
            ) {
              onRemoveCommodore(owner.commodoreId)
            }
          }

          if filter.onlyAttention {
            filterChip(
              label: strings.filterOnlyAttention,
              tint: FleetPalette.apex,
              id: "objectiveActiveChip_attention"
            ) {
              onClearAttention()
            }
          }

          if filter.onlyDue {
            filterChip(
              label: strings.filterOnlyDue,
              tint: FleetPalette.aurora,
              id: "objectiveActiveChip_due"
            ) {
              onClearDue()
            }
          }

          if filter.onlyOverdue {
            filterChip(
              label: strings.filterOnlyOverdue,
              tint: FleetPalette.coral,
              id: "objectiveActiveChip_overdue"
            ) {
              onClearOverdue()
            }
          }

          if !filter.trimmedSearchQuery.isEmpty {
            filterChip(
              label: "\"\(filter.trimmedSearchQuery)\"",
              tint: FleetPalette.text,
              id: "objectiveActiveChip_search"
            ) {
              onClearSearch()
            }
          }
        }
        .padding(.vertical, 2)
      }

      Button(strings.filterClearAll, action: onClearAll)
        .fleetFont(.caption1, weight: .semibold)
        .foregroundStyle(FleetPalette.aurora)
        .buttonStyle(.plain)
        .fixedSize()
        .accessibilityIdentifier("objectiveActiveFiltersClearAll")
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 6)
    .background(MobileHomePalette.canvas)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(strings.filterActiveLabel)
    .accessibilityIdentifier("objectiveActiveFiltersBar")
  }

  private func filterChip(
    label: String,
    tint: Color,
    id: String,
    onRemove: @escaping () -> Void
  ) -> some View {
    Button(action: onRemove) {
      HStack(spacing: 4) {
        Text(label)
          .fleetFont(.caption1, weight: .medium)
          .foregroundStyle(tint)
          .lineLimit(1)
        Image(systemName: "xmark")
          .font(.system(size: 10, weight: .semibold))
          .foregroundStyle(tint.opacity(0.75))
      }
      .padding(.horizontal, 9)
      .padding(.vertical, 5)
      .background(tint.opacity(0.11), in: Capsule())
      .contentShape(Capsule())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(strings.filterRemoveChipAccessibility(label))
    .accessibilityIdentifier(id)
  }
}

// MARK: - Board Filter Bottom Sheet

struct ObjectiveFilterSheet: View {
  @Binding var filter: ObjectiveBoardFilter
  let commodores: [CommodoreSummary]
  let commodoreCounts: [String: Int]
  let quickCounts: (attention: Int, due: Int, overdue: Int)
  let avatarBook: [String: MongleLook]
  let strings: ObjectiveStrings
  let onClearAll: () -> Void

  @Environment(\.dismiss) private var dismiss
  @State private var commodoreSearchQuery = ""

  private var filteredCommodores: [CommodoreSummary] {
    let q = commodoreSearchQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !q.isEmpty else { return commodores }
    return commodores.filter { $0.displayName.lowercased().contains(q) }
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 20) {
          quickConditionsSection
          commodoresSection
        }
        .padding(.horizontal, 16)
        .padding(.top, 12)
        .padding(.bottom, 28)
      }
      .background(MobileHomePalette.canvas)
      .navigationTitle(strings.filterSheetTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          if filter.isActive {
            Button(strings.filterClearAll) {
              onClearAll()
            }
            .fleetFont(.subheadline, weight: .medium)
            .accessibilityIdentifier("objectiveFilterSheetClearAll")
          }
        }
        ToolbarItem(placement: .topBarTrailing) {
          Button(strings.filterDone) {
            dismiss()
          }
          .fleetFont(.subheadline, weight: .semibold)
          .accessibilityIdentifier("objectiveFilterSheetDone")
        }
      }
    }
    .presentationDetents([.medium, .large])
    .presentationDragIndicator(.visible)
  }

  // MARK: - Quick Conditions (3 toggles)

  private var quickConditionsSection: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(strings.filterQuickSectionTitle)
        .fleetFont(.caption1, weight: .semibold)
        .foregroundStyle(FleetPalette.secondary)

      VStack(spacing: 0) {
        quickConditionRow(
          title: strings.filterOnlyAttention,
          count: quickCounts.attention,
          isSelected: filter.onlyAttention,
          tint: FleetPalette.apex,
          id: "objectiveFilterQuick_attention"
        ) {
          filter.onlyAttention.toggle()
        }

        Divider().padding(.leading, 44)

        quickConditionRow(
          title: strings.filterOnlyDue,
          count: quickCounts.due,
          isSelected: filter.onlyDue,
          tint: FleetPalette.aurora,
          id: "objectiveFilterQuick_due"
        ) {
          filter.onlyDue.toggle()
        }

        Divider().padding(.leading, 44)

        quickConditionRow(
          title: strings.filterOnlyOverdue,
          count: quickCounts.overdue,
          isSelected: filter.onlyOverdue,
          tint: FleetPalette.coral,
          id: "objectiveFilterQuick_overdue"
        ) {
          filter.onlyOverdue.toggle()
        }
      }
      .background(MobileHomePalette.elevatedSurface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 12, style: .continuous)
          .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
      )
    }
  }

  private func quickConditionRow(
    title: String,
    count: Int,
    isSelected: Bool,
    tint: Color,
    id: String,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack(spacing: 12) {
        checkboxGlyph(isSelected: isSelected, tint: tint)
        Text(title)
          .fleetFont(.body, weight: isSelected ? .semibold : .regular)
          .foregroundStyle(isSelected ? tint : FleetPalette.text)
        Spacer(minLength: 8)
        Text("\(count)")
          .fleetFont(.subheadline, weight: .medium)
          .monospacedDigit()
          .foregroundStyle(FleetPalette.secondary)
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(isSelected ? .isSelected : [])
    .accessibilityLabel("\(title), \(count)")
    .accessibilityIdentifier(id)
  }

  // MARK: - Commodores Multi-Select + Search

  private var commodoresSection: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Text(strings.filterCommodoreSectionTitle(commodores.count))
          .fleetFont(.caption1, weight: .semibold)
          .foregroundStyle(FleetPalette.secondary)
        Spacer()
        if !filter.selectedCommodoreIds.isEmpty {
          Text(strings.filterSelectedCount(filter.selectedCommodoreIds.count))
            .fleetFont(.caption1, weight: .semibold)
            .foregroundStyle(FleetPalette.aurora)
        }
      }

      HStack(spacing: 8) {
        Image(systemName: "magnifyingglass")
          .font(.system(size: 14, weight: .medium))
          .foregroundStyle(FleetPalette.secondary)
        TextField(strings.filterCommodoreSearchPlaceholder, text: $commodoreSearchQuery)
          .fleetFont(.subheadline)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled(true)
          .accessibilityIdentifier("objectiveFilterSheetCommodoreSearch")
        if !commodoreSearchQuery.isEmpty {
          Button {
            commodoreSearchQuery = ""
          } label: {
            Image(systemName: "xmark.circle.fill")
              .font(.system(size: 15))
              .foregroundStyle(FleetPalette.secondary)
          }
          .buttonStyle(.plain)
          .accessibilityLabel(strings.clearSearchAccessibility)
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 9)
      .background(MobileHomePalette.subtleFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))

      if filteredCommodores.isEmpty {
        Text(strings.filterCommodoreNoMatch)
          .fleetFont(.footnote)
          .foregroundStyle(FleetPalette.secondary)
          .frame(maxWidth: .infinity, alignment: .center)
          .padding(.vertical, 18)
      } else {
        VStack(spacing: 0) {
          ForEach(Array(filteredCommodores.enumerated()), id: \.element.commodoreId) { index, owner in
            let isSelected = filter.selectedCommodoreIds.contains(owner.commodoreId)
            let count = commodoreCounts[owner.commodoreId] ?? 0
            Button {
              if isSelected {
                filter.selectedCommodoreIds.remove(owner.commodoreId)
              } else {
                filter.selectedCommodoreIds.insert(owner.commodoreId)
              }
            } label: {
              HStack(spacing: 12) {
                checkboxGlyph(isSelected: isSelected, tint: FleetPalette.text)
                MongleAvatarView(
                  input: ObjectiveAvatarResolver.commodoreInput(for: owner, book: avatarBook, size: 28)
                )
                .frame(width: 28, height: 28)
                Text(owner.displayName)
                  .fleetFont(.body, weight: isSelected ? .semibold : .regular)
                  .foregroundStyle(FleetPalette.text)
                  .lineLimit(1)
                Spacer(minLength: 8)
                Text("\(count)")
                  .fleetFont(.subheadline, weight: .medium)
                  .monospacedDigit()
                  .foregroundStyle(FleetPalette.secondary)
              }
              .padding(.horizontal, 14)
              .padding(.vertical, 11)
              .frame(maxWidth: .infinity, alignment: .leading)
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(isSelected ? .isSelected : [])
            .accessibilityLabel("\(owner.displayName), \(count)")
            .accessibilityIdentifier("objectiveFilterSheetCommodore_\(owner.commodoreId)")

            if index < filteredCommodores.count - 1 {
              Divider().padding(.leading, 44)
            }
          }
        }
        .background(MobileHomePalette.elevatedSurface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
          RoundedRectangle(cornerRadius: 12, style: .continuous)
            .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
        )
      }
    }
  }

  private func checkboxGlyph(isSelected: Bool, tint: Color) -> some View {
    ZStack {
      RoundedRectangle(cornerRadius: 5, style: .continuous)
        .fill(isSelected ? tint : Color.clear)
        .frame(width: 20, height: 20)
      RoundedRectangle(cornerRadius: 5, style: .continuous)
        .strokeBorder(isSelected ? tint : FleetPalette.secondary.opacity(0.45), lineWidth: 1.5)
        .frame(width: 20, height: 20)
      if isSelected {
        Image(systemName: "checkmark")
          .font(.system(size: 11, weight: .bold))
          .foregroundStyle(FleetPalette.canvas)
      }
    }
    .accessibilityHidden(true)
  }
}
