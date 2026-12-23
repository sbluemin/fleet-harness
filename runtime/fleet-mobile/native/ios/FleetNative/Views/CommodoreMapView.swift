import SwiftUI

/// Commodore "Network" (신경망) screen — a native port of what 6272638ac showed on phones:
/// `CommodoreMapScreen` with `showPanel` (panel under the stage), the orbit renderer, search with
/// results, chips (four branches · description · objectives · links), the fresh/stale status filter,
/// fit view, tap detail, connection walking, the review draft and opening an objective.
///
/// The host (detail screen) owns the navigation title and back button, and the memory store lifecycle.
struct CommodoreMapView: View {
  let commodore: CommodoreSummary
  @ObservedObject var profile: CommodoreProfileStore
  @ObservedObject var memory: CommodoreMemoryStore
  let isKorean: Bool
  let onRequest: (OwnerConversationRequest) -> Void

  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.commodoreDetailAvatarBook) private var avatarBook
  @Environment(\.objectiveReferenceModes) private var referenceModes

  @State private var cache = CommodoreMapCache()
  @State private var picks: Set<CommodoreMapChip> = []
  @State private var statusFilter: MemoryStatusFilter?
  @State private var query = ""
  @State private var searchOpen = false
  @State private var searchDetailOpen = false
  @State private var selectedId: String?
  @State private var command = CommodoreMapStageCommand()
  @State private var legendOpen = false
  @State private var swarmObjectiveIds: Set<String> = []
  @State private var modeSubscriptions: [String: SwarmSubscriptionHolder] = [:]
  @FocusState private var searchFocused: Bool

  init(
    commodore: CommodoreSummary,
    profile: CommodoreProfileStore,
    memory: CommodoreMemoryStore,
    isKorean: Bool,
    onRequest: @escaping (OwnerConversationRequest) -> Void
  ) {
    self.commodore = commodore
    self.profile = profile
    self.memory = memory
    self.isKorean = isKorean
    self.onRequest = onRequest
  }

  private var strings: CommodoreMapStrings { CommodoreMapStrings(isKorean: isKorean) }
  private var memoryStrings: MemoryStrings { MemoryStrings(isKorean: isKorean) }
  private var searching: Bool { !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

  private var name: String {
    if let alias = profile.view?.state.alias?.trimmingCharacters(in: .whitespacesAndNewlines), !alias.isEmpty { return alias }
    return commodore.displayName
  }

  private var look: (base: Int, tone: String)? {
    guard let spec = MongleSpec.shared else { return nil }
    let look = spec.resolveLook(forCommodoreId: commodore.commodoreId, in: avatarBook ?? [:])
    return (look.base, look.tone ?? spec.preset(forBase: look.base).tone)
  }

  var body: some View {
    let derived = cache.derive(CommodoreMapCache.Input(
      alias: name,
      descriptionText: profile.view?.state.descriptionText ?? "",
      descriptionUpdatedAt: profile.view?.state.descriptionUpdatedAt,
      entries: memory.entries,
      isKorean: isKorean,
      dark: colorScheme == .dark,
      tone: look?.tone,
      picks: picks,
      query: query,
      statusFilter: statusFilter
    ))
    GeometryReader { geo in
      VStack(spacing: 0) {
        stage(derived)
          .frame(height: min(460, max(340, geo.size.height * 0.54),
                             profile.editingDescription ? max(100, geo.size.height - 310) : .infinity))
          .padding(.horizontal, 12)
          .padding(.top, 8)
        ScrollView {
          panel(derived)
            .padding(.horizontal, 12)
            .padding(.top, 10)
            .padding(.bottom, 16)
        }
        .scrollDismissesKeyboard(.interactively)
        .id(selectedId)
      }
    }
    .background(Color(.systemGroupedBackground).ignoresSafeArea())
    .environment(\.commodoreMapCoreColor, Color(cgColor: derived.layout.palette.core.cg()))
    .onAppear {
      memory.start()
      syncMapObjectiveModes(derived.fullGraph)
    }
    .onChange(of: derived.fullGraph.nodes.compactMap(\.objectiveId)) { _, _ in
      syncMapObjectiveModes(derived.fullGraph)
    }
    .onDisappear {
      for holder in modeSubscriptions.values { holder.cancel() }
      modeSubscriptions.removeAll()
    }
    .onChange(of: query) { _, _ in
      searchDetailOpen = false
      selectedId = nil
    }
    .onChange(of: selectedId) { _, next in
      if next != "desc" { profile.closeDescription() }
    }
    .navigationBarBackButtonHidden(hasPanelBack)
    .toolbar {
      if hasPanelBack {
        ToolbarItem(placement: .topBarLeading) {
          Button(action: stepBack) {
            Image(systemName: "chevron.left").frame(width: 44, height: 44)
          }
          .accessibilityLabel(isKorean ? "뒤로" : "Back")
        }
      }
    }
    .onChange(of: derived.fullGraph.branchOrder) { _, order in
      let valid = Set(order)
      let pruned = picks.filter { chip in
        if case .branch(let b) = chip { return valid.contains(b) }
        return true
      }
      if pruned != picks { picks = pruned }
    }
    .onChange(of: picks) { _, _ in dropHiddenSelection(derived) }
    .onChange(of: statusFilter) { _, _ in dropHiddenSelection(derived) }
    .accessibilityIdentifier("commodoreMapView")
  }

  private var hasPanelBack: Bool {
    selectedId != nil || searchOpen || searching || legendOpen
  }

  private func stepBack() {
    if selectedId != nil {
      closePanel()
    } else if searchOpen || searching {
      searchFocused = false
      searchOpen = false
      query = ""
    } else {
      legendOpen = false
    }
  }

  private func syncMapObjectiveModes(_ graph: CommodoreMapGraph) {
    let ids = Set(graph.nodes.compactMap { $0.kind == .objective ? $0.objectiveId : nil })
    for (id, holder) in modeSubscriptions where !ids.contains(id) {
      holder.cancel()
      modeSubscriptions.removeValue(forKey: id)
      swarmObjectiveIds.remove(id)
    }
    guard let store = referenceModes else { return }
    for id in ids where modeSubscriptions[id] == nil {
      if ObjectiveExecutionMode.isSwarm(store.knownMode(for: id)) {
        swarmObjectiveIds.insert(id)
      }
      let holder = SwarmSubscriptionHolder()
      holder.replace(
        store.subscribe(id) { nextMode in
          if ObjectiveExecutionMode.isSwarm(nextMode) {
            swarmObjectiveIds.insert(id)
          } else {
            swarmObjectiveIds.remove(id)
          }
        }
      )
      modeSubscriptions[id] = holder
    }
  }

  // MARK: Stage

  @ViewBuilder
  private func stage(_ derived: CommodoreMapCache.Derived) -> some View {
    let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
    ZStack(alignment: .top) {
      CommodoreMapStageBackdrop(palette: derived.layout.palette)
      switch memory.phase {
      case .loading:
        stateMessage(strings.loading, progress: true)
      case .failed:
        stateMessage(strings.memoryFailed) {
          Button(strings.retry) { memory.refresh() }
            .fleetFont(.subheadline, weight: .semibold)
            .accessibilityIdentifier("commodoreMapRetry")
        }
      case .blocked(let reason):
        stateMessage("\(memoryStrings.blockedTitle(reason))\n\(memoryStrings.blockedBody(reason))")
      case .loaded:
        CommodoreMapStage(
          layout: derived.layout,
          visible: derived.visible,
          selection: canvasSelection(derived),
          swarmObjectiveIds: swarmObjectiveIds,
          command: command,
          topInset: 58,
          strings: strings,
          onTap: { id in stageTap(id) }
        )
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(strings.title)
        .accessibilityValue(canvasSelection(derived).flatMap { derived.graph.node($0) }.map(strings.nodeAccessibility) ?? "")
        .accessibilityIdentifier("commodoreMapStage")
        .accessibilityAction(named: Text(isKorean ? "확대" : "Zoom in")) { command.zoomSteps += 1 }
        .accessibilityAction(named: Text(isKorean ? "축소" : "Zoom out")) { command.zoomSteps -= 1 }
        .accessibilityAction(named: Text(strings.fit)) { command.fitToken += 1 }
        topBar(derived)
        overlays(derived)
      }
    }
    .clipShape(shape)
    .overlay(shape.stroke(Color(.separator).opacity(0.6), lineWidth: 0.5))
  }

  private func stateMessage(_ text: String, progress: Bool = false) -> some View {
    stateMessage(text, progress: progress) { EmptyView() }
  }

  private func stateMessage<Action: View>(_ text: String, progress: Bool = false, @ViewBuilder action: () -> Action) -> some View {
    VStack(spacing: 10) {
      if progress { ProgressView() }
      Text(text)
        .fleetFont(.subheadline)
        .foregroundStyle(.secondary)
        .multilineTextAlignment(.center)
      action()
    }
    .padding(24)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  private func topBar(_ derived: CommodoreMapCache.Derived) -> some View {
    HStack(spacing: 6) {
      searchField(derived)
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 5) { chips(derived) }
          .padding(.vertical, 1)
      }
      .accessibilityElement(children: .contain)
      .accessibilityLabel(strings.chips)
      Button {
        command.fitToken += 1
      } label: {
        Image(systemName: "viewfinder")
          .font(.system(size: 14, weight: .semibold))
          .frame(width: 30, height: 30)
          .background(.ultraThinMaterial, in: Circle())
          .overlay(Circle().stroke(Color(.separator).opacity(0.6), lineWidth: 0.5))
          .frame(width: 44, height: 44)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .foregroundStyle(.secondary)
      .accessibilityLabel(strings.fit)
      .accessibilityIdentifier("commodoreMapFit")
    }
    .padding(.leading, 12)
    .padding(.trailing, 4)
    .padding(.top, 5)
  }

  @ViewBuilder
  private func searchField(_ derived: CommodoreMapCache.Derived) -> some View {
    if searchOpen || searching {
      HStack(spacing: 4) {
        Image(systemName: "magnifyingglass").font(.system(size: 12, weight: .semibold)).foregroundStyle(.secondary)
        TextField(strings.search, text: $query)
          .focused($searchFocused)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled()
          .submitLabel(.search)
          .onSubmit { if let first = derived.searchMatches.first { selectFromPanel(first) } }
          .fleetFont(.footnote)
          .frame(width: 96)
          .accessibilityIdentifier("commodoreMapSearchField")
        if searching {
          if !derived.searchMatches.isEmpty {
            Text(strings.matches(derived.searchMatches.count)).fleetFont(.caption2).foregroundStyle(.secondary).lineLimit(1).fixedSize()
          }
          Button {
            query = ""
            searchDetailOpen = false
            searchFocused = true
          } label: {
            Image(systemName: "xmark.circle.fill").font(.system(size: 13)).frame(width: 28, height: 28).contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .foregroundStyle(.secondary)
          .accessibilityLabel(strings.clearSearch)
        }
      }
      .padding(.horizontal, 8)
      .frame(height: 30)
      .background(.ultraThinMaterial, in: Capsule())
      .overlay(Capsule().stroke(Color(.separator).opacity(0.6), lineWidth: 0.5))
      .onChange(of: searchFocused) { _, focused in if !focused && !searching { searchOpen = false } }
    } else {
      Button {
        searchOpen = true
        searchFocused = true
      } label: {
        Image(systemName: "magnifyingglass")
          .font(.system(size: 13, weight: .semibold))
          .frame(width: 30, height: 30)
          .background(.ultraThinMaterial, in: Circle())
          .overlay(Circle().stroke(Color(.separator).opacity(0.6), lineWidth: 0.5))
          .frame(width: 44, height: 44)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .foregroundStyle(.secondary)
      .padding(.leading, -7)
      .accessibilityLabel(strings.search)
      .accessibilityIdentifier("commodoreMapSearchButton")
    }
  }

  @ViewBuilder
  private func chips(_ derived: CommodoreMapCache.Derived) -> some View {
    if let statusFilter {
      chip(label: strings.status(statusFilter), count: nil, swatch: .status(statusFilter), pressed: true, trailingClose: true) {
        self.statusFilter = nil
      }
    }
    ForEach(derived.fullGraph.memoryBranches.map(CommodoreMapBranch.init) + [.description], id: \.self) { branch in
      chip(
        label: branch == .description ? strings.descriptionLabel : memoryStrings.branchLabel(branch.memoryBranch ?? .person),
        count: derived.chipCounts[branch] ?? 0,
        swatch: branch == .description ? .diamond : .dot(branch),
        pressed: picks.contains(.branch(branch))
      ) { toggle(.branch(branch)) }
    }
    chip(label: strings.goals, count: derived.fullGraph.objectiveCount, swatch: .ring, pressed: picks.contains(.objective)) {
      toggle(.objective)
    }
    chip(label: strings.chipLink, count: derived.fullGraph.linkCount, swatch: .line, pressed: picks.contains(.link)) {
      toggle(.link)
    }
  }

  private func chip(
    label: String,
    count: Int?,
    swatch: CommodoreMapSwatch.Shape,
    pressed: Bool,
    trailingClose: Bool = false,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack(spacing: 5) {
        CommodoreMapSwatch(shape: swatch, size: 8)
        Text(label).fleetFont(.caption1, weight: .bold).lineLimit(1)
        if let count { Text("\(count)").fleetFont(.caption2).foregroundStyle(.secondary).monospacedDigit() }
        if trailingClose { Image(systemName: "xmark").font(.system(size: 9, weight: .bold)).foregroundStyle(.secondary) }
      }
      .padding(.leading, 7)
      .padding(.trailing, 8)
      .frame(height: 26)
      .background(pressed ? AnyShapeStyle(Color.accentColor.opacity(0.18)) : AnyShapeStyle(.ultraThinMaterial), in: Capsule())
      .overlay(Capsule().stroke(pressed ? Color.accentColor.opacity(0.7) : Color(.separator).opacity(0.6), lineWidth: pressed ? 1 : 0.5))
      .foregroundStyle(pressed ? Color.primary : Color.secondary)
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(pressed ? .isSelected : [])
  }

  @ViewBuilder
  private func overlays(_ derived: CommodoreMapCache.Derived) -> some View {
    ZStack(alignment: .bottom) {
      Color.clear.allowsHitTesting(false)
      HStack(alignment: .bottom, spacing: 8) {
        if let notice = notice(derived) {
          Text(notice)
            .fleetFont(.footnote)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .accessibilityAddTraits(.updatesFrequently)
            .accessibilityIdentifier("commodoreMapNotice")
        }
        Spacer(minLength: 0)
        legend
      }
      .padding(12)
    }
  }

  private func notice(_ derived: CommodoreMapCache.Derived) -> String? {
    if searching && derived.searchMatches.isEmpty { return strings.noMatch }
    if statusFilter != nil && derived.visibleMemoryCount == 0 { return strings.filterEmpty }
    return derived.isEmpty ? strings.empty : nil
  }

  private var legend: some View {
    VStack(alignment: .leading, spacing: 5) {
      Button {
        legendOpen.toggle()
      } label: {
        Text(strings.legendTitle).fleetFont(.caption1, weight: .bold).frame(minHeight: 24)
      }
      .buttonStyle(.plain)
      .accessibilityAddTraits(legendOpen ? .isSelected : [])
      .accessibilityIdentifier("commodoreMapLegend")
      if legendOpen {
        legendRow(.core, strings.legendCore)
        legendRow(.diamond, strings.legendDescription)
        legendRow(.dot(.memory(.theater)), strings.legendEntry)
        legendRow(.ring, strings.legendObjective)
        legendRow(.line, strings.legendLink)
        legendRow(.line, strings.legendShared, dashed: true)
        legendRow(.status(.fresh), strings.legendFresh)
        legendRow(.status(.stale), strings.legendStale)
      }
    }
    .foregroundStyle(.secondary)
    .padding(.horizontal, 10)
    .padding(.vertical, 6)
    .frame(maxWidth: legendOpen ? 250 : nil, alignment: .leading)
    .fixedSize(horizontal: !legendOpen, vertical: true)
    .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(Color(.separator).opacity(0.6), lineWidth: 0.5))
  }

  private func legendRow(_ shape: CommodoreMapSwatch.Shape, _ text: String, dashed: Bool = false) -> some View {
    HStack(spacing: 6) {
      if dashed {
        Line().stroke(style: StrokeStyle(lineWidth: 1.2, dash: [2.5, 3.5])).frame(width: 9, height: 2)
      } else {
        CommodoreMapSwatch(shape: shape, size: 9)
      }
      Text(text).fleetFont(.caption2)
    }
  }

  private struct Line: Shape {
    func path(in rect: CGRect) -> Path {
      Path { path in
        path.move(to: CGPoint(x: rect.minX, y: rect.midY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
      }
    }
  }

  // MARK: Panel

  @ViewBuilder
  private func panel(_ derived: CommodoreMapCache.Derived) -> some View {
    if memory.phase == .loaded {
      let node = (searching && !searchDetailOpen) ? nil : selectedId.flatMap {
        CommodoreMapGraphBuilder.resolveDetailNode(derived.graph, id: $0, entries: memory.entries)
      }
      CommodoreMapPanel(
        profile: profile,
        context: CommodoreMapPanelContext(
          strings: strings,
          memoryStrings: memoryStrings,
          name: name,
          facts: CommodoreMapPanelFacts(profile: profile.view),
          descriptionText: profile.view?.state.descriptionText ?? "",
          descriptionRev: profile.view?.state.descriptionRev ?? 0,
          entries: memory.entries,
          graph: derived.graph,
          fullGraph: derived.fullGraph,
          query: query,
          searchMatches: derived.searchMatches,
          statusFilter: statusFilter,
          nowMs: derived.nowMs
        ),
        node: node,
        avatar: { summaryAvatar },
        onSelect: selectFromPanel,
        onAddDescription: {
          picks = []
          statusFilter = nil
          selectFromPanel("desc")
          profile.beginDescription()
        },
        onClose: closePanel,
        onStatusFilter: { statusFilter = $0 },
        onRequestReview: { entry in onRequest(OwnerConversationRequest(draft: memoryStrings.reviewDraft(for: entry))) },
        onOpenObjective: { id in onRequest(OwnerConversationRequest(objectiveId: id)) }
      )
      if let inline = memory.inlineError {
        Label(inline, systemImage: "exclamationmark.triangle")
          .fleetFont(.footnote)
          .foregroundStyle(.secondary)
          .padding(.top, 8)
      }
    }
  }

  /// The summary avatar holds still ("fresh", as the look sheet grid and archive search do) so an idle
  /// map never keeps a Metal render loop running.
  @ViewBuilder
  private var summaryAvatar: some View {
    if let look {
      MongleAvatarView(input: MongleAvatarInput(
        baseId: look.base, tone: look.tone, role: "commodore", state: "fresh", activity: nil, size: 52
      ))
    } else {
      Circle().fill(Color(cgColor: CommodoreMapPalette.resolve(dark: colorScheme == .dark, tone: nil).core.cg()))
    }
  }

  // MARK: Selection (`selectNode` · `selectFromPanel` · `handlePanelClose`)

  /// While searching the canvas keeps no selection dimming so hits stay bright.
  private func canvasSelection(_ derived: CommodoreMapCache.Derived) -> String? {
    guard !searching, let selectedId, derived.graph.contains(selectedId) else { return nil }
    return selectedId
  }

  private func stageTap(_ id: String?) {
    let next = (id == selectedId && (!searching || searchDetailOpen)) ? nil : id
    selectedId = next
    if next != nil {
      if searching { searchDetailOpen = true }
    } else {
      searchDetailOpen = false
    }
  }

  private func selectFromPanel(_ id: String) {
    selectedId = id
    if searching { searchDetailOpen = true }
    command.focusId = id
    command.focusToken += 1
  }

  private func closePanel() {
    if profile.editingDescription {
      profile.closeDescription()
      return
    }
    searchDetailOpen = false
    selectedId = nil
  }

  private func toggle(_ chip: CommodoreMapChip) {
    if picks.contains(chip) { picks.remove(chip) } else { picks.insert(chip) }
  }

  /// Chips or the status filter hiding the selected dot clear the selection so nothing stays dimmed.
  private func dropHiddenSelection(_ stale: CommodoreMapCache.Derived) {
    guard !(picks.isEmpty && statusFilter == nil), let selectedId, !searching else { return }
    let derived = cache.current ?? stale
    let kept: Bool
    if derived.graph.contains(selectedId) {
      kept = derived.visible.contains(selectedId)
    } else if selectedId.hasPrefix("obj:") {
      kept = statusFilter == nil && (picks.isEmpty || picks.contains(.objective))
    } else {
      kept = false
    }
    if !kept { self.selectedId = nil }
  }
}

/// Memoises graph → layout → visibility so typing, selection and panel state never rebuild the orbit,
/// and pan/zoom (inside the UIKit stage) never touch SwiftUI at all.
final class CommodoreMapCache {
  struct Input: Equatable {
    let alias: String
    let descriptionText: String
    let descriptionUpdatedAt: Double?
    let entries: [MemoryEntry]
    let isKorean: Bool
    let dark: Bool
    let tone: String?
    let picks: Set<CommodoreMapChip>
    let query: String
    let statusFilter: MemoryStatusFilter?
  }

  struct Derived {
    let fullGraph: CommodoreMapGraph
    let graph: CommodoreMapGraph
    let layout: CommodoreMapLayout
    let visible: Set<String>
    let searchMatches: [String]
    let visibleMemoryCount: Int
    let chipCounts: [CommodoreMapBranch: Int]
    let isEmpty: Bool
    let nowMs: Double
  }

  private struct DataKey: Equatable {
    let alias: String
    let descriptionText: String
    let descriptionUpdatedAt: Double?
    let entries: [MemoryEntry]
    let isKorean: Bool
  }

  private var dataKey: DataKey?
  private var fullGraph: CommodoreMapGraph?
  private var linklessGraph: CommodoreMapGraph?
  private var nowMs: Double = 0
  private var layoutKey: (graph: ObjectIdentifier, dark: Bool, tone: String?)?
  private var layout: CommodoreMapLayout?
  private var lastInput: Input?
  private(set) var current: Derived?

  func derive(_ input: Input) -> Derived {
    if let current, input == lastInput { return current }
    let key = DataKey(
      alias: input.alias, descriptionText: input.descriptionText,
      descriptionUpdatedAt: input.descriptionUpdatedAt, entries: input.entries, isKorean: input.isKorean
    )
    if key != dataKey || fullGraph == nil {
      dataKey = key
      nowMs = MemoryProjection.nowMs()
      fullGraph = CommodoreMapGraphBuilder.build(graphInput(input, links: true))
      linklessGraph = nil
    }
    let full = fullGraph!
    let validBranches = Set(full.branchOrder)
    let activePicks = input.picks.filter { chip in
      if case .branch(let b) = chip { return validBranches.contains(b) }
      return true
    }
    let showLinks = activePicks.isEmpty || activePicks.contains(.link)
    let graph: CommodoreMapGraph
    if showLinks {
      graph = full
    } else {
      if linklessGraph == nil { linklessGraph = CommodoreMapGraphBuilder.build(graphInput(input, links: false)) }
      graph = linklessGraph!
    }
    if layoutKey?.graph != ObjectIdentifier(graph) || layoutKey?.dark != input.dark || layoutKey?.tone != input.tone || layout == nil {
      layout = CommodoreMapLayout(graph: graph, palette: CommodoreMapPalette.resolve(dark: input.dark, tone: input.tone))
      layoutKey = (ObjectIdentifier(graph), input.dark, input.tone)
    }
    let hits = CommodoreMapGraphBuilder.match(graph, query: input.query)
    let visible = CommodoreMapGraphBuilder.visibleIds(graph, picks: activePicks, hits: hits, statusFilter: input.statusFilter)
    var chipCounts: [CommodoreMapBranch: Int] = [.description: input.descriptionText.isEmpty ? 0 : 1]
    for entry in input.entries { chipCounts[CommodoreMapBranch(entry.branch), default: 0] += 1 }
    let derived = Derived(
      fullGraph: full,
      graph: graph,
      layout: layout!,
      visible: visible,
      searchMatches: CommodoreMapGraphBuilder.orderedMatches(graph, hits: hits, visible: visible),
      visibleMemoryCount: graph.nodes.reduce(0) { $0 + ($1.kind == .memory && visible.contains($1.id) ? 1 : 0) },
      chipCounts: chipCounts,
      isEmpty: input.descriptionText.isEmpty && input.entries.isEmpty,
      nowMs: nowMs
    )
    lastInput = input
    current = derived
    return derived
  }

  private func graphInput(_ input: Input, links: Bool) -> CommodoreMapGraphBuilder.Input {
    let memoryStrings = MemoryStrings(isKorean: input.isKorean)
    return CommodoreMapGraphBuilder.Input(
      alias: input.alias,
      descriptionText: input.descriptionText,
      descriptionUpdatedAt: input.descriptionUpdatedAt,
      entries: input.entries,
      nowMs: nowMs,
      links: links,
      descriptionLabel: CommodoreMapStrings(isKorean: input.isKorean).descriptionLabel,
      branchLabel: memoryStrings.branchLabel
    )
  }
}
