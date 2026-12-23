import SwiftUI

// Detail panel under the phone stage — a native port of 6272638ac `commodore-map/map-panel.tsx`
// with an inline description editor: the selected node, search results while searching,
// or the Commodore summary. Missing values drop out instead of showing "none".

struct CommodoreMapPanelFacts: Equatable {
  let model: String?
  let session: Int?
  let actions: Int?

  /// `mapPanelFacts` — the native profile carries the configured model, else the console default.
  init(profile: ProfileCommodoreView?) {
    model = profile.map { $0.state.model ?? $0.defaults.model }
    let run = profile?.run
    session = run.flatMap { $0.sessionCount > 0 ? $0.sessionCount : nil }
    actions = run.flatMap { $0.actions > 0 ? $0.actions : nil }
  }
}

struct CommodoreMapPanelContext {
  let strings: CommodoreMapStrings
  let memoryStrings: MemoryStrings
  let name: String
  let facts: CommodoreMapPanelFacts
  let descriptionText: String
  let descriptionRev: Int
  let entries: [MemoryEntry]
  let graph: CommodoreMapGraph
  let fullGraph: CommodoreMapGraph
  let query: String
  let searchMatches: [String]
  let statusFilter: MemoryStatusFilter?
  let nowMs: Double
}

struct CommodoreMapPanel<Avatar: View>: View {
  @ObservedObject var profile: CommodoreProfileStore
  let context: CommodoreMapPanelContext
  let node: CommodoreMapNode?
  let avatar: () -> Avatar
  let onSelect: (String) -> Void
  let onAddDescription: () -> Void
  let onClose: () -> Void
  let onStatusFilter: (MemoryStatusFilter?) -> Void
  let onRequestReview: (MemoryEntry) -> Void
  let onOpenObjective: (String) -> Void

  @State private var showAllShared = false
  @Environment(\.colorScheme) private var colorScheme

  private var dark: Bool { colorScheme == .dark }

  private var s: CommodoreMapStrings { context.strings }
  private var searching: Bool { !context.query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
  private var crumbTop: Crumb {
    Crumb(label: searching ? s.searchBack(context.searchMatches.count) : context.name, target: .close)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      content
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(EdgeInsets(top: 14, leading: 14, bottom: 18, trailing: 14))
    .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Color(.separator).opacity(0.5), lineWidth: 0.5))
    .onChange(of: node?.id) { _, _ in showAllShared = false }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("commodoreMapPanel")
  }

  @ViewBuilder
  private var content: some View {
    if let node, node.kind == .memory, let ref = node.ref, let entry = context.entries.first(where: { $0.ref == ref }) {
      memoryDetail(entry)
    } else if let node, node.kind == .branch, let branch = node.branch?.memoryBranch {
      branchDetail(branch)
    } else if let node, node.kind == .topic, let branch = node.branch?.memoryBranch, let topic = node.topic {
      topicDetail(branch: branch, topic: topic)
    } else if let node, node.kind == .description {
      descriptionDetail
    } else if let node, node.kind == .objective, let objectiveId = node.objectiveId {
      objectiveDetail(node: node, objectiveId: objectiveId)
    } else if searching && node == nil {
      searchResults
    } else {
      summary
    }
  }

  // MARK: Summary

  private var metaLine: String {
    [
      context.facts.model,
      context.facts.session.map(s.session),
      context.facts.actions.map(s.handled),
    ].compactMap { $0 }.joined(separator: " · ")
  }

  @ViewBuilder
  private var summary: some View {
    let entries = context.entries
    let now = context.nowMs
    let filtered = entries.filter { MemoryProjection.matchesStatus($0, filter: context.statusFilter, nowMs: now) }
    let stale = entries.filter { MemoryProjection.isStale($0, nowMs: now) }.count
    let fresh = entries.filter { MemoryProjection.isFresh($0, nowMs: now) }.count
    let firstLine = context.descriptionText.split(separator: "\n", omittingEmptySubsequences: false).first.map(String.init) ?? ""

    HStack(spacing: 12) {
      avatar().frame(width: 52, height: 52).accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text(context.name)
          .fleetFont(.headline, weight: .bold)
          .lineLimit(2)
          .accessibilityAddTraits(.isHeader)
        if !metaLine.isEmpty {
          Text(metaLine).fleetFont(.caption1).foregroundStyle(.secondary).lineLimit(2)
        }
      }
    }
    if !firstLine.isEmpty {
      Text(firstLine).fleetFont(.subheadline).foregroundStyle(.primary)
    } else if context.descriptionText.isEmpty && profile.canEdit && profile.view != nil {
      Button(s.addDescription, action: onAddDescription)
        .buttonStyle(.bordered)
        .disabled(profile.isSaving)
        .accessibilityIdentifier("commodoreMapAddDescription")
    }
    let stats: [Stat] = [
      Stat(key: "memory", label: s.statMemory, value: entries.count, filter: nil),
      Stat(key: "objectives", label: s.statObjectives, value: context.fullGraph.objectiveCount, filter: nil),
      Stat(key: "links", label: s.statLinks, value: context.fullGraph.linkCount, filter: nil),
      Stat(key: "stale", label: s.statStale, value: stale, filter: .stale),
      Stat(key: "fresh", label: s.statFresh, value: fresh, filter: .fresh),
      Stat(key: "rev", label: s.statRev, value: context.descriptionRev, filter: nil),
    ]
    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 3), spacing: 6) {
      ForEach(stats, id: \.key) { stat in
        if let filter = stat.filter {
          Button {
            onStatusFilter(context.statusFilter == filter ? nil : filter)
          } label: {
            statTile(value: stat.value, label: stat.label, active: context.statusFilter == filter, tint: filter)
          }
          .buttonStyle(.plain)
          .accessibilityAddTraits(context.statusFilter == filter ? .isSelected : [])
          .accessibilityIdentifier("commodoreMapStat.\(stat.key)")
        } else {
          statTile(value: stat.value, label: stat.label, active: false, tint: nil)
        }
      }
    }
    if let statusFilter = context.statusFilter {
      section(title: "\(s.status(statusFilter)) · \(filtered.count)") {
        if filtered.isEmpty {
          note(s.filterEmpty)
        } else {
          entryRows(filtered, sub: { MemoryProjection.formatDay($0.updated) })
        }
        Button(s.filterClear) { onStatusFilter(nil) }
          .fleetFont(.subheadline, weight: .semibold)
          .padding(.top, 4)
      }
    }
    section(title: s.byBranch) {
      let branches = context.fullGraph.memoryBranches
      let counts = branches.map { branch in filtered.filter { $0.branch == branch }.count }
      let maxCount = max(1, counts.max() ?? 1)
      VStack(spacing: 8) {
        ForEach(Array(branches.enumerated()), id: \.element) { index, branch in
          HStack(spacing: 8) {
            Button(context.memoryStrings.branchLabel(branch)) { onSelect("mem:\(branch.rawValue)") }
              .fleetFont(.subheadline)
              .frame(width: 84, alignment: .leading)
            GeometryReader { geo in
              Capsule()
                .fill(CommodoreMapSwatch.color(.branch(CommodoreMapBranch(branch)), dark: dark))
                .frame(width: max(2, geo.size.width * CGFloat(counts[index]) / CGFloat(maxCount)), height: 6)
                .frame(maxHeight: .infinity, alignment: .center)
            }
            .frame(height: 16)
            Text("\(counts[index])").fleetFont(.caption1).foregroundStyle(.secondary).monospacedDigit()
          }
        }
      }
    }
    section(title: s.tour) {
      VStack(alignment: .leading, spacing: 4) {
        ForEach(Array([s.tourHover, s.tourSelect, s.tourChips].enumerated()), id: \.offset) { index, line in
          Text("\(index + 1). \(line)").fleetFont(.footnote).foregroundStyle(.secondary)
        }
      }
    }
  }

  private struct Stat {
    let key: String
    let label: String
    let value: Int
    let filter: MemoryStatusFilter?
  }

  private func statTile(value: Int, label: String, active: Bool, tint: MemoryStatusFilter?) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Text("\(value)").fleetFont(.headline, weight: .bold).monospacedDigit()
      Text(label).fleetFont(.caption2).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.8)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 10)
    .padding(.vertical, 8)
    .background(
      RoundedRectangle(cornerRadius: 10, style: .continuous)
        .fill(active ? CommodoreMapSwatch.status(tint ?? .fresh, dark: dark).opacity(0.16) : Color(.tertiarySystemFill))
    )
    .overlay(
      RoundedRectangle(cornerRadius: 10, style: .continuous)
        .stroke(tint.map { CommodoreMapSwatch.status($0, dark: dark).opacity(active ? 0.9 : 0.35) } ?? .clear, lineWidth: 1)
    )
  }

  // MARK: Search results

  @ViewBuilder
  private var searchResults: some View {
    let byRef = Dictionary(context.entries.map { ($0.ref, $0) }, uniquingKeysWith: { first, _ in first })
    nav([Crumb(label: "\(s.searchResults) · \(context.searchMatches.count)", target: nil)])
    if let statusFilter = context.statusFilter { filterBanner(statusFilter) }
    if context.searchMatches.isEmpty {
      note(s.noMatch)
    } else {
      LazyVStack(alignment: .leading, spacing: 0) {
        ForEach(context.searchMatches, id: \.self) { id in
          if let node = context.fullGraph.node(id) ?? context.graph.node(id) {
            searchRow(node, entry: node.ref.flatMap { byRef[$0] })
          }
        }
      }
    }
  }

  private func searchRow(_ node: CommodoreMapNode, entry: MemoryEntry?) -> some View {
    let dotBranch = node.branch == .description ? nil : node.branch
    let shape: CommodoreMapSwatch.Shape = node.kind == .description ? .diamond : node.kind == .objective ? .ring : .dot(dotBranch)
    let sub: String? = entry.map { context.memoryStrings.branchLabel($0.branch) }
      ?? (node.kind == .topic ? dotBranch?.memoryBranch.map(context.memoryStrings.branchLabel) : nil)
      ?? (node.kind == .objective ? s.goals : nil)
    let excerpt: (label: String?, text: String)? = {
      if let entry { return Self.memoryExcerpt(entry, query: context.query, strings: context.memoryStrings) }
      if (node.kind == .description || node.kind == .core), !context.descriptionText.isEmpty,
         let snippet = MemoryProjection.textExcerpt(context.descriptionText, query: context.query) {
        return (nil, snippet)
      }
      return nil
    }()
    return Button { onSelect(node.id) } label: {
      VStack(alignment: .leading, spacing: 3) {
        HStack(spacing: 8) {
          CommodoreMapSwatch(shape: shape)
          if node.kind == .objective, let objId = node.objectiveId {
            SwarmAttributedTitleView(
              highlighted(node.label),
              plainTitle: node.label,
              referenceId: objId,
              textStyle: .subheadline
            )
              .fleetFont(.subheadline).lineLimit(2)
          } else {
            Text(highlighted(node.label)).fleetFont(.subheadline).lineLimit(2)
          }
          statusBadge(entry.flatMap(rowStatus))
          Spacer(minLength: 4)
          if let sub { Text(sub).fleetFont(.caption1).foregroundStyle(.secondary) }
        }
        if let excerpt {
          (Text(excerpt.label.map { "\($0) · " } ?? "") + Text(highlighted(excerpt.text)))
            .fleetFont(.caption1)
            .foregroundStyle(.secondary)
        }
      }
      .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
      .padding(.vertical, 6)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier("commodoreMapSearchResult")
  }

  /// `memoryExcerpt(entry, query, { includeWhenTitleMatches: true })`.
  static func memoryExcerpt(_ entry: MemoryEntry, query: String, strings: MemoryStrings) -> (label: String?, text: String)? {
    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).localizedLowercase
    guard !needle.isEmpty else { return nil }
    let fields: [(MemoryExcerptField, String)] = [(.summary, entry.description), (.why, entry.why), (.how, entry.how), (.ref, entry.ref)]
    for (field, value) in fields {
      if let snippet = MemoryProjection.textExcerpt(value, query: needle) {
        return (strings.excerptFieldLabel(field), snippet)
      }
    }
    let clean = entry.description.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !clean.isEmpty else { return nil }
    return (strings.summaryLabel, clean.count > 64 ? "\(clean.prefix(64))…" : clean)
  }

  // MARK: Memory detail

  @ViewBuilder
  private func memoryDetail(_ entry: MemoryEntry) -> some View {
    let now = context.nowMs
    let m = context.memoryStrings
    let links = MemoryProjection.relatedLinks(for: entry, in: context.entries)
    let ownSources = Set(entry.sources.map(\.objectiveId))
    let shared = context.entries.filter { candidate in
      candidate.ref != entry.ref && candidate.sources.contains { ownSources.contains($0.objectiveId) }
    }
    let limit = 8
    let shownShared = showAllShared ? shared : Array(shared.prefix(limit))
    nav([
      crumbTop,
      Crumb(label: m.branchLabel(entry.branch), target: .node("mem:\(entry.branch.rawValue)")),
      Crumb(label: entry.topic, target: .node("topic:\(entry.branch.rawValue):\(entry.topic)")),
    ])
    Text(highlighted(entry.title)).fleetFont(.title3, weight: .bold).accessibilityAddTraits(.isHeader)
    if !entry.description.isEmpty {
      Text(highlighted(entry.description)).fleetFont(.subheadline)
    }
    FlowMeta(items: metaItems(entry, now: now))
    actionButton(s.requestReview, id: "commodoreMapRequestReview") { onRequestReview(entry) }
    if !entry.why.isEmpty {
      section(title: m.whyLabel) { Text(highlighted(entry.why)).fleetFont(.subheadline) }
    }
    if !entry.how.isEmpty {
      section(title: m.howLabel) { Text(highlighted(entry.how)).fleetFont(.subheadline) }
    }
    if !entry.sources.isEmpty {
      section(title: m.sourcesLabel) {
        ForEach(entry.sources) { source in
          row(title: source.title, sub: s.goals, shape: .ring, status: nil, objectiveReferenceId: source.objectiveId) {
            onSelect("obj:\(source.objectiveId)")
          }
        }
      }
    }
    if !links.isEmpty {
      section(title: m.linksLabel) {
        entryRows(links, sub: { m.branchLabel($0.branch) })
      }
    }
    if !shared.isEmpty {
      section(title: "\(s.objectiveMemories) \(shared.count)") {
        entryRows(shownShared, sub: { m.branchLabel($0.branch) })
        if shared.count > limit {
          Button(showAllShared ? s.sharedLess : s.sharedMore(shared.count - limit)) { showAllShared.toggle() }
            .fleetFont(.subheadline, weight: .semibold)
        }
      }
    }
    Text(highlighted("commodore/memory/\(entry.ref).md"))
      .fleetFont(.caption1)
      .foregroundStyle(.secondary)
      .textSelection(.enabled)
  }

  private func metaItems(_ entry: MemoryEntry, now: Double) -> [FlowMeta.Item] {
    let m = context.memoryStrings
    var items = [
      FlowMeta.Item(text: m.updatedStamp(entry.updated), color: nil),
      FlowMeta.Item(text: m.verifiedStamp(entry.verified), color: nil),
    ]
    if MemoryProjection.isStale(entry, nowMs: now) {
      items.append(FlowMeta.Item(text: "● \(m.staleAccessibility)", color: CommodoreMapSwatch.status(.stale, dark: dark)))
    }
    if MemoryProjection.isFresh(entry, nowMs: now) {
      items.append(FlowMeta.Item(text: "● \(s.detailFresh)", color: CommodoreMapSwatch.status(.fresh, dark: dark)))
    }
    return items
  }

  // MARK: Branch / topic / description / objective

  @ViewBuilder
  private func branchDetail(_ branch: MemoryBranch) -> some View {
    let now = context.nowMs
    let m = context.memoryStrings
    let all = context.entries.filter { $0.branch == branch }
    let shown = all.filter { MemoryProjection.matchesStatus($0, filter: context.statusFilter, nowMs: now) }
    let topics = Array(Set(shown.map(\.topic))).sorted()
    nav([crumbTop, Crumb(label: m.branchLabel(branch), target: nil)])
    Text(m.branchLabel(branch)).fleetFont(.title3, weight: .bold).accessibilityAddTraits(.isHeader)
    if let hint = m.branchHint(branch) {
      Text(hint).fleetFont(.subheadline).foregroundStyle(.secondary)
    }
    HStack(spacing: 6) {
      statTile(value: all.count, label: s.statMemory, active: false, tint: nil)
      statTile(value: Set(all.map(\.topic)).count, label: s.statTopics, active: false, tint: nil)
      statTile(value: all.filter { MemoryProjection.isStale($0, nowMs: now) }.count, label: s.statStale, active: false, tint: nil)
    }
    if let statusFilter = context.statusFilter { filterBanner(statusFilter) }
    if topics.isEmpty {
      note(context.statusFilter != nil ? s.filterEmpty : m.empty)
    } else {
      ForEach(topics, id: \.self) { topic in
        let inTopic = shown.filter { $0.topic == topic }
        section(title: "\(topic) · \(inTopic.count)") {
          entryRows(inTopic, sub: { MemoryProjection.formatDay($0.updated) })
        }
      }
    }
  }

  @ViewBuilder
  private func topicDetail(branch: MemoryBranch, topic: String) -> some View {
    let now = context.nowMs
    let m = context.memoryStrings
    let inTopic = context.entries.filter {
      $0.branch == branch && $0.topic == topic && MemoryProjection.matchesStatus($0, filter: context.statusFilter, nowMs: now)
    }
    nav([crumbTop, Crumb(label: m.branchLabel(branch), target: .node("mem:\(branch.rawValue)")), Crumb(label: topic, target: nil)])
    Text(topic).fleetFont(.title3, weight: .bold).accessibilityAddTraits(.isHeader)
    if let statusFilter = context.statusFilter { filterBanner(statusFilter) }
    section(title: s.topicEntries) {
      if inTopic.isEmpty {
        note(context.statusFilter != nil ? s.filterEmpty : m.empty)
      } else {
        entryRows(inTopic, sub: { MemoryProjection.formatDay($0.updated) })
      }
    }
  }

  @ViewBuilder
  private var descriptionDetail: some View {
    nav([crumbTop, Crumb(label: s.descriptionLabel, target: nil)])
    CommodoreDescriptionCard(store: profile, isKorean: s.isKorean)
  }

  @ViewBuilder
  private func objectiveDetail(node: CommodoreMapNode, objectiveId: String) -> some View {
    let linked = MemoryProjection.entriesForSource(objectiveId: objectiveId, in: context.entries)
    nav([crumbTop, Crumb(label: s.goals, target: nil), Crumb(label: node.label, target: nil, objectiveReferenceId: objectiveId)])
    SwarmTitleView(node.label, referenceId: objectiveId, textStyle: .title3)
      .fleetFont(.title3, weight: .bold).accessibilityAddTraits(.isHeader)
    Text(context.memoryStrings.sourceLead(linked.count)).fleetFont(.subheadline).foregroundStyle(.secondary)
    actionButton(context.memoryStrings.openConversation, id: "commodoreMapOpenObjective") { onOpenObjective(objectiveId) }
    entryRows(linked, sub: { context.memoryStrings.branchLabel($0.branch) })
  }

  // MARK: Pieces

  private enum CrumbTarget { case close, node(String) }

  private struct Crumb {
    let label: String
    let target: CrumbTarget?
    var objectiveReferenceId: String? = nil
  }

  private func nav(_ trail: [Crumb]) -> some View {
    HStack(alignment: .top, spacing: 8) {
      ViewThatFits(in: .horizontal) {
        crumbs(trail)
        ScrollView(.horizontal, showsIndicators: false) { crumbs(trail) }
      }
      Spacer(minLength: 4)
      if node != nil || trail.first?.target != nil {
        Button(action: onClose) {
          Image(systemName: "xmark")
            .font(.system(size: 13, weight: .semibold))
            .frame(width: 32, height: 32)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(.secondary)
        .accessibilityLabel(s.closePanel)
        .accessibilityIdentifier("commodoreMapPanelClose")
      }
    }
  }

  private func crumbs(_ trail: [Crumb]) -> some View {
    HStack(spacing: 4) {
      ForEach(Array(trail.enumerated()), id: \.offset) { index, crumb in
        if index > 0 { Text("/").foregroundStyle(.tertiary) }
        switch crumb.target {
        case .close:
          Button(crumb.label, action: onClose).buttonStyle(.plain).foregroundStyle(Color.accentColor)
        case .node(let id):
          Button(crumb.label) { onSelect(id) }.buttonStyle(.plain).foregroundStyle(Color.accentColor)
        case nil:
          if let refId = crumb.objectiveReferenceId {
            SwarmTitleView(crumb.label, referenceId: refId, textStyle: .footnote).foregroundStyle(.secondary)
          } else {
            Text(crumb.label).foregroundStyle(.secondary)
          }
        }
      }
    }
    .fleetFont(.footnote, weight: .semibold)
    .lineLimit(1)
  }

  private func section<Content: View>(title: String, @ViewBuilder content: () -> Content) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(title)
        .fleetFont(.caption1, weight: .bold)
        .foregroundStyle(.secondary)
        .textCase(.uppercase)
        .accessibilityAddTraits(.isHeader)
      content()
    }
    .padding(.top, 4)
  }

  private func note(_ text: String) -> some View {
    Text(text).fleetFont(.footnote).foregroundStyle(.secondary)
  }

  private func filterBanner(_ filter: MemoryStatusFilter) -> some View {
    Button { onStatusFilter(nil) } label: {
      Text("\(s.status(filter)) · \(s.filterClear)")
        .fleetFont(.footnote, weight: .semibold)
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(Color(.tertiarySystemFill), in: Capsule())
    }
    .buttonStyle(.plain)
  }

  private func actionButton(_ title: String, id: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(title)
        .fleetFont(.subheadline, weight: .semibold)
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .frame(minHeight: 36)
        .background(Color.accentColor.opacity(0.14), in: Capsule())
    }
    .buttonStyle(.plain)
    .foregroundStyle(Color.accentColor)
    .accessibilityIdentifier(id)
  }

  private func rowStatus(_ entry: MemoryEntry) -> MemoryStatusFilter? {
    let now = context.nowMs
    let stale = MemoryProjection.isStale(entry, nowMs: now)
    let fresh = MemoryProjection.isFresh(entry, nowMs: now)
    if context.statusFilter == .fresh && fresh { return .fresh }
    if context.statusFilter == .stale && stale { return .stale }
    if stale { return .stale }
    if fresh { return .fresh }
    return nil
  }

  @ViewBuilder
  private func statusBadge(_ status: MemoryStatusFilter?) -> some View {
    if let status {
      Text(s.status(status))
        .fleetFont(.caption2, weight: .semibold)
        .foregroundStyle(CommodoreMapSwatch.status(status, dark: dark))
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(CommodoreMapSwatch.status(status, dark: dark).opacity(0.14), in: Capsule())
    }
  }

  private func entryRows(_ entries: [MemoryEntry], sub: @escaping (MemoryEntry) -> String) -> some View {
    LazyVStack(alignment: .leading, spacing: 0) {
      ForEach(entries) { entry in
        row(title: entry.title, sub: sub(entry), shape: .dot(CommodoreMapBranch(entry.branch)), status: rowStatus(entry)) {
          onSelect("mem:\(entry.ref)")
        }
      }
    }
  }

  private func row(
    title: String,
    sub: String?,
    shape: CommodoreMapSwatch.Shape,
    status: MemoryStatusFilter?,
    objectiveReferenceId: String? = nil,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack(spacing: 8) {
        CommodoreMapSwatch(shape: shape)
        if let objectiveReferenceId {
          SwarmTitleView(title, referenceId: objectiveReferenceId, textStyle: .subheadline)
            .fleetFont(.subheadline).foregroundStyle(.primary).lineLimit(2).multilineTextAlignment(.leading)
        } else {
          Text(title).fleetFont(.subheadline).foregroundStyle(.primary).lineLimit(2).multilineTextAlignment(.leading)
        }
        statusBadge(status)
        Spacer(minLength: 4)
        if let sub, !sub.isEmpty { Text(sub).fleetFont(.caption1).foregroundStyle(.secondary).lineLimit(1) }
      }
      .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }

  private func highlighted(_ text: String) -> AttributedString {
    var out = AttributedString(text)
    guard searching else { return out }
    for range in MemoryProjection.highlightRanges(in: text, query: context.query) {
      guard
        let lower = AttributedString.Index(range.lowerBound, within: out),
        let upper = AttributedString.Index(range.upperBound, within: out)
      else { continue }
      out[lower..<upper].backgroundColor = CommodoreMapSwatch.status(.fresh, dark: dark).opacity(0.28)
      out[lower..<upper].inlinePresentationIntent = .stronglyEmphasized
    }
    return out
  }
}

/// Small meta line that wraps (updated · verified · stale · fresh).
private struct FlowMeta: View {
  struct Item {
    let text: String
    let color: Color?
  }

  let items: [Item]

  var body: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 10) { cells }
      VStack(alignment: .leading, spacing: 2) { cells }
    }
  }

  private var cells: some View {
    ForEach(Array(items.enumerated()), id: \.offset) { _, item in
      Text(item.text).fleetFont(.caption1).foregroundStyle(item.color.map { AnyShapeStyle($0) } ?? AnyShapeStyle(.secondary))
    }
  }
}

/// Chip/legend/row swatches — dot per branch, diamond for the description, ring for objectives, line for links.
struct CommodoreMapSwatch: View {
  enum Shape: Equatable {
    case dot(CommodoreMapBranch?)
    case diamond
    case ring
    case line
    case status(MemoryStatusFilter)
    case core
  }

  let shape: Shape
  var size: CGFloat = 9
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.commodoreMapCoreColor) private var coreColor

  var body: some View {
    Group {
      switch shape {
      case .dot(let branch):
        Circle().fill(branch.map { Self.color(.branch($0), dark: colorScheme == .dark) } ?? Color.secondary)
      case .core:
        Circle().fill(coreColor)
      case .diamond:
        Rectangle().fill(coreColor).rotationEffect(.degrees(45)).scaleEffect(0.78)
      case .ring:
        Circle().strokeBorder(Self.color(.objective, dark: colorScheme == .dark), lineWidth: 1.5)
      case .line:
        Capsule().fill(Self.color(.link, dark: colorScheme == .dark)).frame(height: 2)
      case .status(let filter):
        Circle()
          .strokeBorder(Self.status(filter, dark: colorScheme == .dark), style: StrokeStyle(lineWidth: 1.5, dash: filter == .stale ? [2, 1.6] : []))
      }
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }

  enum Token { case branch(CommodoreMapBranch), objective, link }

  static func color(_ token: Token, dark: Bool = true) -> Color {
    let palette = CommodoreMapPalette.resolve(dark: dark, tone: nil)
    let rgb: CommodoreMapRGB
    switch token {
    case .branch(let branch): rgb = palette.branch(branch)
    case .objective: rgb = palette.objective
    case .link: rgb = palette.link
    }
    return Color(cgColor: rgb.cg())
  }

  static func status(_ filter: MemoryStatusFilter, dark: Bool = true) -> Color {
    let palette = CommodoreMapPalette.resolve(dark: dark, tone: nil)
    return Color(cgColor: (filter == .stale ? palette.stale : palette.fresh).cg())
  }
}

extension EnvironmentValues {
  /// The Commodore's identity tone, used by core/description swatches next to the map.
  @Entry var commodoreMapCoreColor: Color = .teal
}
