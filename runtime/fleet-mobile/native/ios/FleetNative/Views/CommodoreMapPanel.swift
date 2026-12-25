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

struct CommodoreMapPanel: View {
  @ObservedObject var profile: CommodoreProfileStore
  let context: CommodoreMapPanelContext
  let node: CommodoreMapNode?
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
    .fleetCard()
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

  @ViewBuilder
  private var summary: some View {
    let entries = context.entries
    let now = context.nowMs
    let filtered = entries.filter { MemoryProjection.matchesStatus($0, filter: context.statusFilter, nowMs: now) }
    let firstLine = context.descriptionText.split(separator: "\n", omittingEmptySubsequences: false).first.map(String.init) ?? ""

    if !firstLine.isEmpty {
      Text(firstLine).fleetText(.aux).foregroundStyle(FleetPalette.text)
    } else if context.descriptionText.isEmpty && profile.canEdit && profile.view != nil {
      Button(s.addDescription, action: onAddDescription)
        .buttonStyle(.plain)
        .fleetText(.body, weight: .medium)
        .foregroundStyle(FleetPalette.text)
        .frame(minHeight: FleetSpace.touch)
        .disabled(profile.isSaving)
        .accessibilityIdentifier("commodoreMapAddDescription")
    }
    if let statusFilter = context.statusFilter {
      section(title: "\(s.status(statusFilter)) · \(filtered.count)") {
        if filtered.isEmpty {
          note(s.filterEmpty)
        } else {
          entryRows(filtered, sub: { MemoryProjection.formatDay($0.updated) })
        }
      }
    }
    section(title: s.byBranch) {
      let branches = context.fullGraph.memoryBranches
      let counts = branches.map { branch in filtered.filter { $0.branch == branch }.count }
      let maxCount = max(1, counts.max() ?? 1)
      VStack(spacing: 0) {
        ForEach(Array(branches.enumerated()), id: \.element) { index, branch in
          HStack(spacing: 8) {
            Button(context.memoryStrings.branchLabel(branch)) { onSelect("mem:\(branch.rawValue)") }
              .fleetText(.aux)
              .buttonStyle(.plain)
              .foregroundStyle(FleetPalette.text)
              .frame(width: 96, alignment: .leading)
              .frame(minHeight: 44)
            GeometryReader { geo in
              Capsule()
                .fill(CommodoreMapSwatch.color(.branch(CommodoreMapBranch(branch)), dark: dark))
                .frame(width: max(2, geo.size.width * CGFloat(counts[index]) / CGFloat(maxCount)), height: 6)
                .frame(maxHeight: .infinity, alignment: .center)
            }
            .frame(height: 16)
            Text("\(counts[index])").fleetText(.aux).foregroundStyle(FleetPalette.secondary).monospacedDigit()
          }
        }
      }
    }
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
          Text(highlighted(node.label)).fleetText(.body).foregroundStyle(FleetPalette.text).lineLimit(2)
          statusBadge(entry.flatMap(rowStatus))
          Spacer(minLength: 4)
          if let sub { Text(sub).fleetText(.aux).foregroundStyle(FleetPalette.secondary) }
        }
        if let excerpt {
          (Text(excerpt.label.map { "\($0) · " } ?? "") + Text(highlighted(excerpt.text)))
            .fleetText(.aux)
            .foregroundStyle(FleetPalette.secondary)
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
    Text(highlighted(entry.title)).fleetText(.title, weight: .medium).accessibilityAddTraits(.isHeader)
    if !entry.description.isEmpty {
      Text(highlighted(entry.description)).fleetText(.aux)
    }
    FlowMeta(items: metaItems(entry, now: now))
    actionButton(s.requestReview, id: "commodoreMapRequestReview") { onRequestReview(entry) }
    if !entry.why.isEmpty {
      section(title: m.whyLabel) { Text(highlighted(entry.why)).fleetText(.aux) }
    }
    if !entry.how.isEmpty {
      section(title: m.howLabel) { Text(highlighted(entry.how)).fleetText(.aux) }
    }
    if !entry.sources.isEmpty {
      section(title: m.sourcesLabel) {
        ForEach(entry.sources) { source in
          row(title: source.title, sub: s.goals, shape: .ring, status: nil) {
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
            .fleetText(.aux, weight: .medium)
        }
      }
    }
    Text(highlighted("commodore/memory/\(entry.ref).md"))
      .fleetText(.aux)
      .foregroundStyle(FleetPalette.secondary)
      .textSelection(.enabled)
  }

  private func metaItems(_ entry: MemoryEntry, now: Double) -> [FlowMeta.Item] {
    let m = context.memoryStrings
    var items = [
      FlowMeta.Item(text: m.updatedStamp(entry.updated), color: nil),
      FlowMeta.Item(text: m.verifiedStamp(entry.verified), color: nil),
    ]
    if MemoryProjection.isStale(entry, nowMs: now) {
      items.append(FlowMeta.Item(text: m.staleAccessibility, color: FleetPalette.warn))
    }
    if MemoryProjection.isFresh(entry, nowMs: now) {
      items.append(FlowMeta.Item(text: s.detailFresh, color: nil))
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
    Text(m.branchLabel(branch)).fleetText(.title, weight: .medium).accessibilityAddTraits(.isHeader)
    if let hint = m.branchHint(branch) {
      Text(hint).fleetText(.aux).foregroundStyle(FleetPalette.secondary)
    }
    Text([
      "\(s.statMemory) \(all.count)",
      "\(s.statTopics) \(Set(all.map(\.topic)).count)",
      "\(s.statStale) \(all.filter { MemoryProjection.isStale($0, nowMs: now) }.count)",
    ].joined(separator: " · "))
      .fleetText(.aux)
      .foregroundStyle(FleetPalette.secondary)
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
    Text(topic).fleetText(.title, weight: .medium).accessibilityAddTraits(.isHeader)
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
    nav([crumbTop, Crumb(label: s.goals, target: nil), Crumb(label: node.label, target: nil)])
    Text(node.label)
      .fleetText(.title, weight: .medium).accessibilityAddTraits(.isHeader)
    Text(context.memoryStrings.sourceLead(linked.count)).fleetText(.aux).foregroundStyle(FleetPalette.secondary)
    actionButton(context.memoryStrings.openConversation, id: "commodoreMapOpenObjective") { onOpenObjective(objectiveId) }
    entryRows(linked, sub: { context.memoryStrings.branchLabel($0.branch) })
  }

  // MARK: Pieces

  private enum CrumbTarget { case close, node(String) }

  private struct Crumb {
    let label: String
    let target: CrumbTarget?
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
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(FleetPalette.secondary)
        .accessibilityLabel(s.closePanel)
        .accessibilityIdentifier("commodoreMapPanelClose")
      }
    }
  }

  private func crumbs(_ trail: [Crumb]) -> some View {
    HStack(spacing: 4) {
      ForEach(Array(trail.enumerated()), id: \.offset) { index, crumb in
        if index > 0 { Text("/").foregroundStyle(FleetPalette.secondary) }
        switch crumb.target {
        case .close:
          Button(crumb.label, action: onClose).buttonStyle(.plain).foregroundStyle(FleetPalette.text)
        case .node(let id):
          Button(crumb.label) { onSelect(id) }.buttonStyle(.plain).foregroundStyle(FleetPalette.text)
        case nil:
          Text(crumb.label).foregroundStyle(FleetPalette.secondary)
        }
      }
    }
    .fleetText(.aux, weight: .medium)
    .lineLimit(1)
  }

  private func section<Content: View>(title: String, @ViewBuilder content: () -> Content) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(title)
        .fleetText(.aux, weight: .medium)
        .foregroundStyle(FleetPalette.secondary)
        .accessibilityAddTraits(.isHeader)
      content()
    }
    .padding(.top, 4)
  }

  private func note(_ text: String) -> some View {
    Text(text).fleetText(.aux).foregroundStyle(FleetPalette.secondary)
  }

  private func filterBanner(_ filter: MemoryStatusFilter) -> some View {
    Button { onStatusFilter(nil) } label: {
      Text("\(s.status(filter)) · \(s.filterClear)")
        .fleetText(.aux, weight: .medium)
        .foregroundStyle(FleetPalette.text)
        .frame(minHeight: FleetSpace.touch)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }

  private func actionButton(_ title: String, id: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(title)
        .fleetText(.aux, weight: .medium)
        .frame(minHeight: FleetSpace.touch)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .foregroundStyle(FleetPalette.text)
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
    // Recently written is the normal state; only what is due for a check stands out.
    if status == .stale {
      Text(s.status(.stale)).fleetText(.aux).foregroundStyle(FleetPalette.warn).fixedSize()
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
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack(spacing: 8) {
        CommodoreMapSwatch(shape: shape)
        Text(title).fleetText(.body).foregroundStyle(FleetPalette.text).lineLimit(2).multilineTextAlignment(.leading)
        statusBadge(status)
        Spacer(minLength: 4)
        if let sub, !sub.isEmpty { Text(sub).fleetText(.aux).foregroundStyle(FleetPalette.secondary).lineLimit(1) }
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
      out[lower..<upper].backgroundColor = FleetPalette.text.opacity(0.12)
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
      Text(item.text).fleetText(.aux).foregroundStyle(item.color ?? FleetPalette.secondary)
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
