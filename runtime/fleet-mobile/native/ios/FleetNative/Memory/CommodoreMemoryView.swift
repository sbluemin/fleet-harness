import SwiftUI

/// Native iOS Commodore Memory browser and detail view.
/// External host provides close chrome and `NavigationStack` / sheet container.
struct CommodoreMemoryView: View {
  @StateObject private var store: CommodoreMemoryStore
  private let onOpenObjective: ((String) -> Void)?
  private let onRequestReview: ((String) -> Void)?
  /// The detail screen's Info section puts the Commodore description above the memory list.
  private let header: AnyView?
  private let rootTitle: String?

  init(
    session: ConsoleSessionHandle,
    commodoreId: String,
    onOpenObjective: ((String) -> Void)? = nil,
    onRequestReview: ((String) -> Void)? = nil
  ) {
    _store = StateObject(wrappedValue: CommodoreMemoryStore(session: session, commodoreId: commodoreId))
    self.onOpenObjective = onOpenObjective
    self.onRequestReview = onRequestReview
    self.header = nil
    self.rootTitle = nil
  }

  /// The Commodore detail screen owns the store: its row counts entries and its back button walks the trail.
  init(
    store: CommodoreMemoryStore,
    rootTitle: String? = nil,
    header: AnyView? = nil,
    onOpenObjective: ((String) -> Void)? = nil,
    onRequestReview: ((String) -> Void)? = nil
  ) {
    _store = StateObject(wrappedValue: store)
    self.onOpenObjective = onOpenObjective
    self.onRequestReview = onRequestReview
    self.header = header
    self.rootTitle = rootTitle
  }

  var body: some View {
    Group {
      switch store.phase {
      case .loading:
        withHeader(loadingState)
      case .blocked(let reason):
        withHeader(blockedState(reason))
      case .failed(let message):
        withHeader(failedState(message))
      case .loaded:
        if let entry = store.currentEntry {
          MemoryEntryDetailView(
            entry: entry,
            allEntries: store.entries,
            query: store.query,
            previousTitle: store.previousEntryTitle,
            strings: store.strings,
            onBack: { store.popTrail() },
            onBackToRoot: { store.clearTrail() },
            onSelectEntry: { store.openEntry($0) },
            onSelectSource: { store.selectedSource = $0 },
            onRequestReview: onRequestReview.map { handler in
              { entry in handler(store.strings.reviewDraft(for: entry)) }
            }
          )
        } else {
          treeContent
        }
      }
    }
    .navigationTitle(store.currentEntry?.title ?? rootTitle ?? store.strings.title)
    .navigationBarTitleDisplayMode(.inline)
    .onAppear { store.start() }
    .onDisappear { store.stop() }
    .sheet(item: $store.selectedSource) { source in
      MemorySourceSheetView(
        source: source,
        entries: MemoryProjection.entriesForSource(objectiveId: source.objectiveId, in: store.entries),
        strings: store.strings,
        onOpenObjective: onOpenObjective.map { open in
          {
            store.selectedSource = nil
            open(source.objectiveId)
          }
        },
        onSelectEntry: { ref in
          store.selectedSource = nil
          store.openEntry(ref)
        },
        onClose: { store.selectedSource = nil }
      )
    }
  }

  // MARK: - States

  /// The description stays reachable while memory loads, is blocked or failed.
  @ViewBuilder
  private func withHeader<Content: View>(_ content: Content) -> some View {
    if let header {
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          header
          content.frame(minHeight: 220)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
      }
      .background(Color(uiColor: .systemGroupedBackground))
    } else {
      content
    }
  }

  private var loadingState: some View {
    VStack(spacing: 12) {
      ProgressView()
      Text(store.strings.loading)
        .fleetFont(.subheadline)
        .foregroundStyle(.secondary)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .padding(24)
  }

  private func blockedState(_ reason: MemoryBlockReason) -> some View {
    VStack(spacing: 12) {
      Image(systemName: "lock.shield")
        .font(.system(size: 32))
        .foregroundStyle(.secondary)
      Text(store.strings.blockedTitle(reason))
        .fleetFont(.headline)
        .multilineTextAlignment(.center)
      Text(store.strings.blockedBody(reason))
        .fleetFont(.subheadline)
        .foregroundStyle(.secondary)
        .multilineTextAlignment(.center)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .padding(28)
  }

  private func failedState(_ message: String) -> some View {
    VStack(spacing: 14) {
      Image(systemName: "bookmark.slash")
        .font(.system(size: 32))
        .foregroundStyle(.secondary)
      Text(message)
        .fleetFont(.subheadline)
        .foregroundStyle(.secondary)
        .multilineTextAlignment(.center)
      Button(store.strings.retry) {
        store.refresh(quiet: false)
      }
      .buttonStyle(.borderedProminent)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .padding(28)
  }

  // MARK: - Tree Content

  private var treeContent: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 14) {
        if let header { header }
        if store.entries.isEmpty {
          emptyStateCard
        } else {
          headerRow
          if let inlineError = store.inlineError {
            inlineErrorBanner(inlineError)
          }
          searchBar
          statusFilterRow
          if store.branchGroups.isEmpty {
            Text(store.strings.noMatch)
              .fleetFont(.subheadline)
              .foregroundStyle(.secondary)
              .frame(maxWidth: .infinity, alignment: .center)
              .padding(.vertical, 28)
          } else {
            ForEach(store.branchGroups) { group in
              branchSection(group)
            }
          }
        }
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 12)
    }
    .background(Color(uiColor: .systemGroupedBackground))
    .refreshable {
      await store.refreshAsync()
    }
  }

  private var emptyStateCard: some View {
    VStack(spacing: 12) {
      Image(systemName: "bookmark")
        .font(.system(size: 30))
        .foregroundStyle(.secondary)
      Text(store.strings.empty)
        .fleetFont(.subheadline)
        .foregroundStyle(.secondary)
        .multilineTextAlignment(.center)
    }
    .frame(maxWidth: .infinity)
    .padding(.vertical, 48)
    .padding(.horizontal, 20)
  }

  private var headerRow: some View {
    HStack(spacing: 8) {
      Text(store.strings.meta(count: store.entries.count, latestTimestampMs: store.latestUpdatedMs))
        .fleetFont(.caption1)
        .foregroundStyle(.secondary)
      Spacer()
      if store.isRefreshing {
        ProgressView()
          .controlSize(.small)
      } else {
        Button {
          store.refresh(quiet: true)
        } label: {
          Image(systemName: "arrow.clockwise")
            .font(.system(size: 13, weight: .medium))
        }
        .accessibilityLabel(store.strings.refresh)
      }
    }
  }

  private func inlineErrorBanner(_ message: String) -> some View {
    HStack(spacing: 8) {
      Image(systemName: "exclamationmark.triangle.fill")
        .foregroundStyle(.orange)
      Text(message)
        .fleetFont(.caption1)
        .foregroundStyle(.primary)
      Spacer()
      Button(store.strings.retry) {
        store.refresh(quiet: true)
      }
      .fleetFont(.caption1, weight: .semibold)
    }
    .padding(12)
    .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12))
  }

  private var searchBar: some View {
    HStack(spacing: 8) {
      Image(systemName: "magnifyingglass")
        .foregroundStyle(.secondary)
      TextField(store.strings.searchPlaceholder, text: $store.query)
        .fleetFont(.subheadline)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
      if !store.query.isEmpty {
        Button {
          store.query = ""
        } label: {
          Image(systemName: "xmark.circle.fill")
            .foregroundStyle(.secondary)
        }
        .accessibilityLabel(store.strings.clearSearch)
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 9)
    .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12))
  }

  private var statusFilterRow: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 8) {
        filterChip(
          label: "\(store.strings.filterAll) \(store.entries.count)",
          selected: store.statusFilter == nil,
          tint: .primary
        ) {
          store.statusFilter = nil
        }
        if store.staleCount > 0 {
          filterChip(
            label: "\(store.strings.filterStale) \(store.staleCount)",
            selected: store.statusFilter == .stale,
            tint: .orange
          ) {
            store.toggleStatusFilter(.stale)
          }
        }
        if store.freshCount > 0 {
          filterChip(
            label: "\(store.strings.filterFresh) \(store.freshCount)",
            selected: store.statusFilter == .fresh,
            tint: .green
          ) {
            store.toggleStatusFilter(.fresh)
          }
        }
      }
    }
  }

  private func filterChip(label: String, selected: Bool, tint: Color, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(label)
        .fleetFont(.caption1, weight: selected ? .semibold : .regular)
        .foregroundStyle(selected ? Color(uiColor: .systemBackground) : tint)
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(
          selected ? tint : Color(uiColor: .secondarySystemGroupedBackground),
          in: Capsule()
        )
    }
    .buttonStyle(.plain)
  }

  private func branchSection(_ group: MemoryBranchGroup) -> some View {
    let expanded = store.isBranchOpen(group.branch)
    return VStack(alignment: .leading, spacing: 8) {
      Button {
        withAnimation(.easeInOut(duration: 0.18)) {
          store.toggleBranch(group.branch)
        }
      } label: {
        HStack(spacing: 8) {
          VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
              Text(store.strings.branchLabel(group.branch))
                .fleetFont(.subheadline, weight: .semibold)
                .foregroundStyle(.primary)
              Text("\(group.count)")
                .fleetFont(.caption2, weight: .semibold)
                .foregroundStyle(.secondary)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(Color(uiColor: .tertiarySystemFill), in: Capsule())
            }
            if let hint = store.strings.branchHint(group.branch) {
              Text(hint)
                .fleetFont(.caption1)
                .foregroundStyle(.secondary)
            }
          }
          Spacer()
          Image(systemName: "chevron.right")
            .font(.system(size: 12, weight: .semibold))
            .foregroundStyle(.secondary)
            .rotationEffect(.degrees(expanded ? 90 : 0))
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14))
      }
      .buttonStyle(.plain)

      if expanded {
        let nowMs = MemoryProjection.nowMs()
        ForEach(group.topics) { topicGroup in
          VStack(alignment: .leading, spacing: 6) {
            if !topicGroup.topic.isEmpty {
              MemoryHighlightedText(text: topicGroup.topic, query: store.query)
                .fleetFont(.caption1, weight: .semibold)
                .foregroundStyle(.secondary)
                .padding(.horizontal, 6)
                .padding(.top, 2)
            }
            VStack(spacing: 0) {
              ForEach(Array(topicGroup.entries.enumerated()), id: \.element.id) { index, item in
                if index > 0 {
                  Divider().padding(.leading, 14)
                }
                memoryRow(item, stale: MemoryProjection.isStale(item, nowMs: nowMs))
              }
            }
            .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14))
          }
        }
      }
    }
  }

  private func memoryRow(_ item: MemoryEntry, stale: Bool) -> some View {
    let excerpt = MemoryProjection.rowExcerpt(for: item, query: store.query)
    return Button {
      store.openEntry(item.ref)
    } label: {
      HStack(alignment: .top, spacing: 10) {
        VStack(alignment: .leading, spacing: 4) {
          MemoryHighlightedText(text: item.title, query: store.query)
            .fleetFont(.subheadline, weight: .semibold)
            .foregroundStyle(.primary)
            .multilineTextAlignment(.leading)

          if let excerpt {
            HStack(spacing: 0) {
              Text("\(store.strings.excerptFieldLabel(excerpt.field)) · ")
                .foregroundStyle(.secondary)
              MemoryHighlightedText(text: excerpt.text, query: store.query)
                .foregroundStyle(.secondary)
            }
            .fleetFont(.caption1)
            .lineLimit(2)
            .multilineTextAlignment(.leading)
          } else if !item.description.isEmpty {
            MemoryHighlightedText(text: item.description, query: store.query)
              .fleetFont(.caption1)
              .foregroundStyle(.secondary)
              .lineLimit(2)
              .multilineTextAlignment(.leading)
          }
        }
        Spacer(minLength: 6)
        HStack(spacing: 6) {
          if stale {
            Circle()
              .fill(Color.orange)
              .frame(width: 7, height: 7)
              .accessibilityLabel(store.strings.staleAccessibility)
          }
          Text(MemoryProjection.formatDay(item.updated))
            .fleetFont(.caption2)
            .foregroundStyle(.secondary)
            .monospacedDigit()
        }
        .padding(.top, 3)
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 12)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }
}

// MARK: - Detail View

private struct MemoryEntryDetailView: View {
  let entry: MemoryEntry
  let allEntries: [MemoryEntry]
  let query: String
  let previousTitle: String?
  let strings: MemoryStrings
  let onBack: () -> Void
  let onBackToRoot: () -> Void
  let onSelectEntry: (String) -> Void
  let onSelectSource: (MemorySource) -> Void
  let onRequestReview: ((MemoryEntry) -> Void)?

  @State private var showAllShared = false
  private let sharedInitialLimit = 8

  var body: some View {
    let nowMs = MemoryProjection.nowMs()
    let stale = MemoryProjection.isStale(entry, nowMs: nowMs)
    let fresh = MemoryProjection.isFresh(entry, nowMs: nowMs)
    let links = MemoryProjection.relatedLinks(for: entry, in: allEntries)
    let linkedRefs = Set(links.map(\.ref))
    let shared = MemoryProjection.sharedObjectiveEntries(for: entry, in: allEntries, excluding: linkedRefs)
    let visibleShared = showAllShared ? shared : Array(shared.prefix(sharedInitialLimit))
    let remainingShared = max(0, shared.count - sharedInitialLimit)

    ScrollView {
      VStack(alignment: .leading, spacing: 16) {
        // Inline trail back control (never replaces host close button)
        HStack(spacing: 12) {
          Button(action: onBack) {
            HStack(spacing: 4) {
              Image(systemName: "chevron.left")
                .font(.system(size: 13, weight: .semibold))
              Text(previousTitle ?? strings.title)
                .fleetFont(.subheadline, weight: .medium)
                .lineLimit(1)
            }
          }
          Spacer()
          if previousTitle != nil {
            Button(strings.title, action: onBackToRoot)
              .fleetFont(.caption1)
              .foregroundStyle(.secondary)
          }
        }

        // Breadcrumb: Memory / Branch / Topic
        HStack(spacing: 4) {
          Text(strings.title)
          Text("/")
          Text(strings.branchLabel(entry.branch))
          if !entry.topic.isEmpty {
            Text("/")
            Text(entry.topic)
          }
        }
        .fleetFont(.caption1)
        .foregroundStyle(.secondary)

        // Title, description, stamps
        VStack(alignment: .leading, spacing: 8) {
          MemoryHighlightedText(text: entry.title, query: query)
            .fleetFont(.title3, weight: .bold)
            .foregroundStyle(.primary)

          if !entry.description.isEmpty {
            MemoryHighlightedText(text: entry.description, query: query)
              .fleetFont(.subheadline)
              .foregroundStyle(.secondary)
          }

          HStack(spacing: 10) {
            Text(strings.updatedStamp(entry.updated))
            Text(strings.verifiedStamp(entry.verified))
            if stale {
              HStack(spacing: 4) {
                Circle()
                  .fill(Color.orange)
                  .frame(width: 7, height: 7)
                Text(strings.dueForCheck)
              }
              .foregroundStyle(.orange)
              .accessibilityLabel(strings.staleAccessibility)
            } else if fresh {
              HStack(spacing: 4) {
                Circle()
                  .fill(Color.green)
                  .frame(width: 7, height: 7)
                Text(strings.recentlyUpdated)
              }
              .foregroundStyle(.green)
            }
          }
          .fleetFont(.caption1)
          .foregroundStyle(.secondary)
        }

        // Review draft button (read-only policy: fills chat draft, never runs consolidate)
        if let onRequestReview {
          Button {
            onRequestReview(entry)
          } label: {
            HStack(spacing: 6) {
              Image(systemName: "text.bubble")
                .font(.system(size: 13, weight: .medium))
              Text(strings.requestReviewButton)
                .fleetFont(.subheadline, weight: .medium)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 10)
            .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12))
          }
          .buttonStyle(.plain)
        }

        if !entry.why.isEmpty {
          detailCard(title: strings.whyLabel, bodyText: entry.why)
        }

        if !entry.how.isEmpty {
          detailCard(title: strings.howLabel, bodyText: entry.how)
        }

        if !entry.sources.isEmpty {
          VStack(alignment: .leading, spacing: 8) {
            Text(strings.sourcesLabel)
              .fleetFont(.caption1, weight: .semibold)
              .foregroundStyle(.secondary)
              .padding(.horizontal, 4)
            VStack(spacing: 0) {
              ForEach(Array(entry.sources.enumerated()), id: \.element.id) { index, source in
                if index > 0 { Divider().padding(.leading, 14) }
                Button {
                  onSelectSource(source)
                } label: {
                  HStack(spacing: 10) {
                    Text("◎")
                      .fleetFont(.subheadline)
                      .foregroundStyle(.secondary)
                    SwarmTitleView(source.title, referenceId: source.objectiveId, textStyle: .subheadline)
                      .fleetFont(.subheadline)
                      .foregroundStyle(.primary)
                      .multilineTextAlignment(.leading)
                    Spacer()
                    Image(systemName: "chevron.right")
                      .font(.system(size: 12, weight: .semibold))
                      .foregroundStyle(.tertiary)
                  }
                  .padding(.horizontal, 14)
                  .padding(.vertical, 12)
                  .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(strings.openObjectiveLabel): \(source.title)")
              }
            }
            .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14))
          }
        }

        if !links.isEmpty {
          linkedEntriesSection(title: strings.linksLabel, items: links, icon: "↗", nowMs: nowMs)
        }

        if !shared.isEmpty {
          VStack(alignment: .leading, spacing: 8) {
            linkedEntriesSection(
              title: "\(strings.sharedObjectiveMemoriesLabel) \(shared.count)",
              items: visibleShared,
              icon: "◎",
              nowMs: nowMs
            )
            if remainingShared > 0 {
              Button {
                showAllShared.toggle()
              } label: {
                Text(showAllShared ? strings.showFewer : strings.showMore(remainingShared))
                  .fleetFont(.caption1, weight: .medium)
                  .foregroundStyle(.secondary)
                  .padding(.horizontal, 6)
              }
              .buttonStyle(.plain)
            }
          }
        }

        // File path footer
        MemoryHighlightedText(text: "commodore/memory/\(entry.ref).md", query: query)
          .font(.system(.caption2, design: .monospaced))
          .foregroundStyle(.tertiary)
          .padding(.top, 4)
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 12)
    }
    .background(Color(uiColor: .systemGroupedBackground))
    .onChange(of: entry.ref) { _, _ in
      showAllShared = false
    }
  }

  private func detailCard(title: String, bodyText: String) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(title)
        .fleetFont(.caption1, weight: .semibold)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 4)
      MemoryHighlightedText(text: bodyText, query: query)
        .fleetFont(.subheadline)
        .foregroundStyle(.primary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14))
    }
  }

  private func linkedEntriesSection(title: String, items: [MemoryEntry], icon: String, nowMs: Double) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(title)
        .fleetFont(.caption1, weight: .semibold)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 4)
      VStack(spacing: 0) {
        ForEach(Array(items.enumerated()), id: \.element.id) { index, linked in
          if index > 0 { Divider().padding(.leading, 14) }
          Button {
            onSelectEntry(linked.ref)
          } label: {
            HStack(spacing: 10) {
              Text(icon)
                .fleetFont(.subheadline)
                .foregroundStyle(.secondary)
              VStack(alignment: .leading, spacing: 2) {
                Text(linked.title)
                  .fleetFont(.subheadline, weight: .medium)
                  .foregroundStyle(.primary)
                  .multilineTextAlignment(.leading)
                Text(strings.branchLabel(linked.branch))
                  .fleetFont(.caption2)
                  .foregroundStyle(.secondary)
              }
              Spacer()
              if MemoryProjection.isStale(linked, nowMs: nowMs) {
                Circle()
                  .fill(Color.orange)
                  .frame(width: 7, height: 7)
              }
              Image(systemName: "chevron.right")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
        }
      }
      .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14))
    }
  }
}

// MARK: - Source Objective Sheet

private struct MemorySourceSheetView: View {
  let source: MemorySource
  let entries: [MemoryEntry]
  let strings: MemoryStrings
  let onOpenObjective: (() -> Void)?
  let onSelectEntry: (String) -> Void
  let onClose: () -> Void

  var body: some View {
    NavigationStack {
      List {
        Section {
          Text(strings.sourceLead(entries.count))
            .fleetFont(.subheadline)
            .foregroundStyle(.secondary)
          if let onOpenObjective {
            Button(strings.openConversation, action: onOpenObjective)
              .accessibilityIdentifier("commodoreMemoryOpenObjective")
          }
        }
        Section(strings.title) {
          ForEach(entries) { entry in
            Button {
              onSelectEntry(entry.ref)
            } label: {
              VStack(alignment: .leading, spacing: 2) {
                Text(entry.title)
                  .fleetFont(.subheadline, weight: .medium)
                  .foregroundStyle(.primary)
                Text("\(strings.branchLabel(entry.branch)) · \(entry.topic)")
                  .fleetFont(.caption1)
                  .foregroundStyle(.secondary)
              }
            }
          }
        }
      }
      .navigationTitle(source.title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .principal) {
          SwarmTitleView(source.title, referenceId: source.objectiveId, textStyle: .headline)
            .fleetFont(.headline, weight: .semibold)
            .foregroundStyle(.primary)
            .lineLimit(1)
        }
        ToolbarItem(placement: .topBarTrailing) {
          Button(strings.sourceSheetClose, action: onClose)
        }
      }
    }
    .presentationDetents([.medium, .large])
  }
}

// MARK: - Highlighted Text

private struct MemoryHighlightedText: View {
  let text: String
  let query: String

  var body: some View {
    Text(attributed)
  }

  private var attributed: AttributedString {
    var result = AttributedString(text)
    let ranges = MemoryProjection.highlightRanges(in: text, query: query)
    for range in ranges {
      if let attrRange = Range(range, in: result) {
        result[attrRange].backgroundColor = Color.yellow.opacity(0.32)
      }
    }
    return result
  }
}
