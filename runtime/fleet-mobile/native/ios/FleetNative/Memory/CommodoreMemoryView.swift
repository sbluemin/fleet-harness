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
    .tint(FleetPalette.text)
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
        .padding(.horizontal, FleetSpace.screen)
        .padding(.vertical, 12)
      }
      .background(FleetPalette.canvas)
    } else {
      content
    }
  }

  private var loadingState: some View {
    VStack(spacing: 12) {
      ProgressView()
      Text(store.strings.loading)
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.secondary)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .padding(24)
  }

  private func blockedState(_ reason: MemoryBlockReason) -> some View {
    VStack(spacing: 12) {
      Image(systemName: "lock.shield")
        .font(.system(size: 32))
        .foregroundStyle(FleetPalette.secondary)
      Text(store.strings.blockedTitle(reason))
        .fleetText(.body, weight: .medium)
        .multilineTextAlignment(.center)
      Text(store.strings.blockedBody(reason))
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.secondary)
        .multilineTextAlignment(.center)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .padding(28)
  }

  private func failedState(_ message: String) -> some View {
    VStack(spacing: 14) {
      Image(systemName: "bookmark.slash")
        .font(.system(size: 32))
        .foregroundStyle(FleetPalette.secondary)
      Text(message)
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.secondary)
        .multilineTextAlignment(.center)
      Button { store.refresh(quiet: false) } label: { SettingsPrimaryLabel(title: store.strings.retry) }
        .buttonStyle(.plain)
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
          if let inlineError = store.inlineError {
            inlineErrorBanner(inlineError)
          }
          searchBar
          statusFilterRow
          if store.branchGroups.isEmpty {
            Text(store.strings.noMatch)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
              .frame(maxWidth: .infinity, alignment: .center)
              .padding(.vertical, 28)
          } else {
            ForEach(store.branchGroups) { group in
              branchSection(group)
            }
          }
        }
      }
      .padding(.horizontal, FleetSpace.screen)
      .padding(.vertical, 12)
    }
    .background(FleetPalette.canvas)
    .refreshable {
      await store.refreshAsync()
    }
  }

  private var emptyStateCard: some View {
    VStack(spacing: 12) {
      Image(systemName: "bookmark")
        .font(.system(size: 30))
        .foregroundStyle(FleetPalette.secondary)
      Text(store.strings.empty)
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.secondary)
        .multilineTextAlignment(.center)
    }
    .frame(maxWidth: .infinity)
    .padding(.vertical, 48)
    .padding(.horizontal, 20)
  }

  private func inlineErrorBanner(_ message: String) -> some View {
    HStack(spacing: 8) {
      Text(message)
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.text)
      Spacer()
      Button(store.strings.retry) {
        store.refresh(quiet: true)
      }
      .fleetText(.aux, weight: .medium)
    }
    .padding(12)
    .background(FleetPalette.card, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
  }

  private var searchBar: some View {
    HStack(spacing: 8) {
      Image(systemName: "magnifyingglass")
        .foregroundStyle(FleetPalette.secondary)
      TextField(store.strings.searchPlaceholder, text: $store.query)
        .fleetText(.aux)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
      if !store.query.isEmpty {
        Button {
          store.query = ""
        } label: {
          Image(systemName: "xmark.circle.fill")
            .foregroundStyle(FleetPalette.secondary)
        }
        .accessibilityLabel(store.strings.clearSearch)
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 9)
    .background(FleetPalette.card, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
  }

  private var statusFilterRow: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: FleetSpace.xs) {
        SettingsChip(title: "\(store.strings.filterAll) \(store.entries.count)", isSelected: store.statusFilter == nil) {
          store.statusFilter = nil
        }
        if store.staleCount > 0 {
          SettingsChip(title: "\(store.strings.filterStale) \(store.staleCount)", isSelected: store.statusFilter == .stale) {
            store.toggleStatusFilter(.stale)
          }
        }
        if store.freshCount > 0 {
          SettingsChip(title: "\(store.strings.filterFresh) \(store.freshCount)", isSelected: store.statusFilter == .fresh) {
            store.toggleStatusFilter(.fresh)
          }
        }
      }
    }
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
                .fleetText(.aux, weight: .medium)
                .foregroundStyle(FleetPalette.text)
              Text("\(group.count)")
                .fleetText(.aux, weight: .medium)
                .foregroundStyle(FleetPalette.secondary)
            }
            if let hint = store.strings.branchHint(group.branch) {
              Text(hint)
                .fleetText(.aux)
                .foregroundStyle(FleetPalette.secondary)
            }
          }
          Spacer()
          Image(systemName: "chevron.right")
            .font(.system(size: 12, weight: .semibold))
            .foregroundStyle(FleetPalette.secondary)
            .rotationEffect(.degrees(expanded ? 90 : 0))
        }
        .padding(.horizontal, FleetSpace.xs)
        .frame(minHeight: FleetSpace.touch)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityValue(expanded ? store.strings.expanded : store.strings.collapsed)

      if expanded {
        let nowMs = MemoryProjection.nowMs()
        ForEach(group.topics) { topicGroup in
          VStack(alignment: .leading, spacing: 6) {
            if !topicGroup.topic.isEmpty {
              MemoryHighlightedText(text: topicGroup.topic, query: store.query)
                .fleetText(.aux, weight: .medium)
                .foregroundStyle(FleetPalette.secondary)
                .padding(.horizontal, 6)
                .padding(.top, 2)
            }
            VStack(spacing: 0) {
              ForEach(Array(topicGroup.entries.enumerated()), id: \.element.id) { index, item in
                if index > 0 {
                  SettingsRowLine(inset: FleetSpace.l)
                }
                memoryRow(item, stale: MemoryProjection.isStale(item, nowMs: nowMs))
              }
            }
            .background(FleetPalette.card, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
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
            .fleetText(.aux, weight: .medium)
            .foregroundStyle(FleetPalette.text)
            .multilineTextAlignment(.leading)

          if let excerpt {
            HStack(spacing: 0) {
              Text("\(store.strings.excerptFieldLabel(excerpt.field)) · ")
                .foregroundStyle(FleetPalette.secondary)
              MemoryHighlightedText(text: excerpt.text, query: store.query)
                .foregroundStyle(FleetPalette.secondary)
            }
            .fleetText(.aux)
            .lineLimit(1)
            .multilineTextAlignment(.leading)
          } else if !item.description.isEmpty {
            MemoryHighlightedText(text: item.description, query: store.query)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
              .lineLimit(1)
              .multilineTextAlignment(.leading)
          }
        }
        Spacer(minLength: 6)
        if stale {
          Text(store.strings.filterStale)
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.warn)
            .fixedSize()
            .accessibilityLabel(store.strings.staleAccessibility)
        }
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
                .fleetText(.aux, weight: .medium)
                .lineLimit(1)
            }
          }
          Spacer()
          if previousTitle != nil {
            Button(strings.title, action: onBackToRoot)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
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
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.secondary)

        // Title, description, stamps
        VStack(alignment: .leading, spacing: 8) {
          MemoryHighlightedText(text: entry.title, query: query)
            .fleetText(.title, weight: .medium)
            .foregroundStyle(FleetPalette.text)

          if !entry.description.isEmpty {
            MemoryHighlightedText(text: entry.description, query: query)
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
          }

          HStack(spacing: 10) {
            Text(strings.updatedStamp(entry.updated))
            Text(strings.verifiedStamp(entry.verified))
            if stale {
              Text(strings.dueForCheck)
                .foregroundStyle(FleetPalette.warn)
                .accessibilityLabel(strings.staleAccessibility)
            } else if fresh {
              Text(strings.recentlyUpdated)
            }
          }
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.secondary)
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
                .fleetText(.aux, weight: .medium)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 10)
            .background(FleetPalette.card, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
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
              .fleetText(.aux, weight: .medium)
              .foregroundStyle(FleetPalette.secondary)
              .padding(.horizontal, 4)
            VStack(spacing: 0) {
              ForEach(Array(entry.sources.enumerated()), id: \.element.id) { index, source in
                if index > 0 { SettingsRowLine(inset: FleetSpace.l) }
                Button {
                  onSelectSource(source)
                } label: {
                  HStack(spacing: 10) {
                    Text("◎")
                      .fleetText(.aux)
                      .foregroundStyle(FleetPalette.secondary)
                    Text(source.title)
                      .fleetText(.aux)
                      .foregroundStyle(FleetPalette.text)
                      .multilineTextAlignment(.leading)
                    Spacer()
                    Image(systemName: "chevron.right")
                      .font(.system(size: 12, weight: .semibold))
                      .foregroundStyle(FleetPalette.secondary)
                  }
                  .padding(.horizontal, 14)
                  .padding(.vertical, 12)
                  .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(strings.openObjectiveLabel): \(source.title)")
              }
            }
            .background(FleetPalette.card, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
          }
        }

        if !links.isEmpty {
          linkedEntriesSection(title: strings.linksLabel, items: links, icon: "↗")
        }

        if !shared.isEmpty {
          VStack(alignment: .leading, spacing: 8) {
            linkedEntriesSection(
              title: "\(strings.sharedObjectiveMemoriesLabel) \(shared.count)",
              items: visibleShared,
              icon: "◎"
            )
            if remainingShared > 0 {
              Button {
                showAllShared.toggle()
              } label: {
                Text(showAllShared ? strings.showFewer : strings.showMore(remainingShared))
                  .fleetText(.aux, weight: .medium)
                  .foregroundStyle(FleetPalette.secondary)
                  .padding(.horizontal, 6)
              }
              .buttonStyle(.plain)
            }
          }
        }

        // File path footer
        MemoryHighlightedText(text: "commodore/memory/\(entry.ref).md", query: query)
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.secondary)
          .padding(.top, 4)
      }
      .padding(.horizontal, FleetSpace.screen)
      .padding(.vertical, 12)
    }
    .background(FleetPalette.canvas)
    .onChange(of: entry.ref) { _, _ in
      showAllShared = false
    }
  }

  private func detailCard(title: String, bodyText: String) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(title)
        .fleetText(.aux, weight: .medium)
        .foregroundStyle(FleetPalette.secondary)
        .padding(.horizontal, 4)
      MemoryHighlightedText(text: bodyText, query: query)
        .fleetText(.aux)
        .foregroundStyle(FleetPalette.text)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(FleetPalette.card, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
    }
  }

  private func linkedEntriesSection(title: String, items: [MemoryEntry], icon: String) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(title)
        .fleetText(.aux, weight: .medium)
        .foregroundStyle(FleetPalette.secondary)
        .padding(.horizontal, 4)
      VStack(spacing: 0) {
        ForEach(Array(items.enumerated()), id: \.element.id) { index, linked in
          if index > 0 { SettingsRowLine(inset: FleetSpace.l) }
          Button {
            onSelectEntry(linked.ref)
          } label: {
            HStack(spacing: 10) {
              Text(icon)
                .fleetText(.aux)
                .foregroundStyle(FleetPalette.secondary)
              VStack(alignment: .leading, spacing: 2) {
                Text(linked.title)
                  .fleetText(.aux, weight: .medium)
                  .foregroundStyle(FleetPalette.text)
                  .multilineTextAlignment(.leading)
                Text(strings.branchLabel(linked.branch))
                  .fleetText(.aux)
                  .foregroundStyle(FleetPalette.secondary)
              }
              Spacer()
              Image(systemName: "chevron.right")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(FleetPalette.secondary)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
        }
      }
      .background(FleetPalette.card, in: RoundedRectangle(cornerRadius: FleetRadius.card, style: .continuous))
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
        Group {
          Section {
            Text(strings.sourceLead(entries.count))
              .fleetText(.aux)
              .foregroundStyle(FleetPalette.secondary)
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
                    .fleetText(.aux, weight: .medium)
                    .foregroundStyle(FleetPalette.text)
                  Text("\(strings.branchLabel(entry.branch)) · \(entry.topic)")
                    .fleetText(.aux)
                    .foregroundStyle(FleetPalette.secondary)
                }
              }
            }
          }
        }
        .listRowBackground(FleetPalette.card)
      }
      .fleetFormSurface()
      .navigationTitle(source.title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .principal) {
          Text(source.title)
            .fleetText(.body, weight: .medium)
            .foregroundStyle(FleetPalette.text)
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
        result[attrRange].backgroundColor = FleetPalette.text.opacity(0.12)
      }
    }
    return result
  }
}
