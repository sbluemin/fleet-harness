import SwiftUI

/// Collapsible, height-resizable bottom mission graph dock placed directly above the composer.
/// Consumes `model.missionNodes` directly (no duplicate state resolution) and updates on board
/// changes without requiring new chat messages. Direction is locked to horizontal on mobile.
struct CommanderMissionDockView: View {
  let objectiveId: String
  let planning: Bool
  let objectiveDone: Bool
  let awaitingReview: Bool
  let nodes: [CommanderChatMissionNode]
  let participantsById: [String: CommanderChatParticipant]
  let availableHeight: CGFloat
  let strings: CommanderChatStrings
  let avatarBook: [String: MongleLook]
  let focusedMissionId: AccessibilityFocusState<String?>.Binding
  let onSelectMission: (String) -> Void

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @Environment(\.fleetFontScale) private var fontScale

  @State private var isCollapsed = false
  @State private var preferredHeight: CGFloat = 196
  @State private var dragStartHeight: CGFloat?
  @State private var pan: CGPoint = .zero
  @State private var panDragStart: CGPoint?
  @State private var isPanning = false
  @State private var canvasSize: CGSize = CGSize(width: 340, height: 152)
  @State private var exitingNodes: [ExitingNodeSnapshot] = []
  @State private var previousNodes: [CommanderChatMissionNode] = []
  @State private var previousLayout: CommanderMissionGraphLayout = .empty
  @State private var lastObjectiveId: String = ""

  private static let minDockHeight: CGFloat = 128
  private static let maxDockHeight: CGFloat = 360
  private static let minChatReserve: CGFloat = 140
  private static let headerHeight: CGFloat = 38

  private struct ExitingNodeSnapshot: Identifiable, Equatable {
    let node: CommanderChatMissionNode
    let box: CommanderMissionNodeBox
    let hasIn: Bool
    let hasOut: Bool
    var isFadingOut: Bool = false

    var id: String { node.id }
  }

  private var clampedDockHeight: CGFloat {
    let maxAllowed = max(Self.minDockHeight, min(Self.maxDockHeight, availableHeight - Self.minChatReserve))
    return min(max(preferredHeight, Self.minDockHeight), maxAllowed)
  }

  private var doneCount: Int { nodes.filter(\.done).count }
  private var totalCount: Int { nodes.count }

  private var headerDotColor: Color {
    if nodes.contains(where: { $0.state == .error }) {
      return CommanderChatPalette.accentError
    }
    if nodes.contains(where: { $0.state == .running }) || planning {
      return CommanderChatPalette.accentLive
    }
    if nodes.contains(where: { $0.state == .awaiting }) || awaitingReview {
      return CommanderChatPalette.accentAwait
    }
    if totalCount > 0 && doneCount == totalCount {
      return CommanderChatPalette.accentDone
    }
    return .secondary
  }

  private var headerSummary: String {
    if totalCount == 0 && planning {
      return strings.planningSummary
    }
    return strings.missionCountSummary(done: doneCount, total: totalCount)
  }

  // Two text rows, each alongside a 16pt badge or avatar, plus spacing and vertical padding.
  private var minimumNodeHeight: CGFloat {
    let title = fontScale.preferredFont(for: .caption1, dynamicTypeSize: dynamicTypeSize)
    let detail = fontScale.preferredFont(for: .caption2, dynamicTypeSize: dynamicTypeSize)
    return max(16, ceil(title.lineHeight)) + max(16, ceil(detail.lineHeight)) + 4 + 12
  }

  private var layout: CommanderMissionGraphLayout {
    CommanderMissionGraphEngine.computeHorizontalLayout(
      nodes: nodes,
      viewWidth: canvasSize.width,
      viewHeight: canvasSize.height,
      minimumNodeHeight: minimumNodeHeight,
      panX: pan.x,
      panY: pan.y
    )
  }

  var body: some View {
    VStack(spacing: 6) {
      resizeHandle
      dockCard
    }
    .padding(.horizontal, 12)
    .onChange(of: objectiveId, initial: true) { _, newId in
      if lastObjectiveId != newId {
        lastObjectiveId = newId
        pan = .zero
        panDragStart = nil
        isPanning = false
        exitingNodes = []
        previousNodes = nodes
        previousLayout = layout
      }
    }
    .onChange(of: nodes) { oldNodes, newNodes in
      handleNodesChanged(oldNodes: oldNodes, newNodes: newNodes)
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("commanderMissionDock")
  }

  // MARK: - Resize Handle

  private var resizeHandle: some View {
    Capsule()
      .fill(CommanderChatPalette.strongHairline)
      .frame(width: 36, height: 4)
      .padding(.vertical, 4)
      .frame(maxWidth: .infinity)
      .contentShape(Rectangle())
      .gesture(
        DragGesture(minimumDistance: 4)
          .onChanged { value in
            guard !isCollapsed else { return }
            let start = dragStartHeight ?? clampedDockHeight
            if dragStartHeight == nil { dragStartHeight = start }
            let maxAllowed = max(Self.minDockHeight, min(Self.maxDockHeight, availableHeight - Self.minChatReserve))
            preferredHeight = min(max(start - value.translation.height, Self.minDockHeight), maxAllowed)
          }
          .onEnded { _ in
            dragStartHeight = nil
          }
      )
      .accessibilityLabel(strings.resizeDockAccessibility)
      .accessibilityAdjustableAction { direction in
        let maxAllowed = max(Self.minDockHeight, min(Self.maxDockHeight, availableHeight - Self.minChatReserve))
        switch direction {
        case .increment:
          isCollapsed = false
          preferredHeight = min(clampedDockHeight + 32, maxAllowed)
        case .decrement:
          preferredHeight = max(clampedDockHeight - 32, Self.minDockHeight)
        @unknown default:
          break
        }
      }
      .accessibilityIdentifier("commanderMissionDockResizeHandle")
  }

  // MARK: - Dock Card

  private var dockCard: some View {
    VStack(spacing: 0) {
      dockHeader
      if !isCollapsed {
        Divider().overlay(CommanderChatPalette.hairline)
        if dynamicTypeSize.isAccessibilitySize {
          accessibleMissionList
        } else {
          dockCanvas
        }
      }
    }
    .frame(height: isCollapsed ? nil : clampedDockHeight)
    .background(CommanderChatPalette.dockSurface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 16, style: .continuous)
        .strokeBorder(CommanderChatPalette.hairline, lineWidth: 1)
    )
    .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
    .animation(CommanderChatMotion.standardTransition(reduceMotion: reduceMotion), value: isCollapsed)
  }

  private var dockHeader: some View {
    HStack(spacing: 8) {
      Circle()
        .fill(headerDotColor)
        .frame(width: 8, height: 8)
        .accessibilityHidden(true)

      if !dynamicTypeSize.isAccessibilitySize {
        Text(strings.missionGraphTitle)
          .fleetFont(.subheadline, weight: .semibold)
          .foregroundStyle(.primary)
          .lineLimit(1)
      }

      Text(headerSummary)
        .fleetFont(.caption1)
        .monospacedDigit()
        .foregroundStyle(.secondary)
        .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
        .accessibilityLabel(dynamicTypeSize.isAccessibilitySize ? "\(strings.missionGraphTitle), \(headerSummary)" : headerSummary)
        .layoutPriority(1)

      Spacer(minLength: 4)

      Button {
        withAnimation(CommanderChatMotion.standardTransition(reduceMotion: reduceMotion)) {
          isCollapsed.toggle()
        }
      } label: {
        Image(systemName: isCollapsed ? "chevron.up" : "chevron.down")
          .font(.caption.weight(.semibold))
          .foregroundStyle(.secondary)
          .frame(width: 28, height: 28)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(isCollapsed ? strings.expandDock : strings.collapseDock)
      .accessibilityIdentifier("commanderMissionDockToggle")
    }
    .padding(.horizontal, 13)
    .padding(.vertical, 6)
    .frame(minHeight: Self.headerHeight)
    .background(CommanderChatPalette.dockHeaderSurface)
  }

  private var accessibleMissionList: some View {
    ScrollView {
      if nodes.isEmpty {
        emptyStateView
      } else {
        LazyVStack(alignment: .leading, spacing: 8) {
          ForEach(nodes) { node in
            accessibleMissionRow(node)
          }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
      }
    }
    .accessibilityIdentifier("commanderMissionDockCanvas")
  }

  private func nodeSubtitle(_ node: CommanderChatMissionNode) -> String {
    let detail = node.text.trimmingCharacters(in: .whitespacesAndNewlines)
    if !detail.isEmpty && detail != node.title.trimmingCharacters(in: .whitespacesAndNewlines) {
      return "\(node.assigneeName) · \(detail)"
    }
    return node.assigneeName
  }

  // Keep prerequisites available when a fixed graph box cannot hold accessibility text.
  private func accessibleMissionRow(_ node: CommanderChatMissionNode) -> some View {
    let prerequisites = nodes.filter { node.prerequisites.contains($0.id) }.map { "#\($0.number)" }
    return Button {
      focusedMissionId.wrappedValue = node.id
      onSelectMission(node.id)
    } label: {
      VStack(alignment: .leading, spacing: 4) {
        Text("\(node.number) · \(strings.missionStateLabel(node.state))")
          .fleetFont(.caption1, weight: .semibold)
          .foregroundStyle(CommanderChatPalette.stateColor(node.state))
        Text(node.title)
          .fleetFont(.subheadline, weight: .semibold)
        Text(nodeSubtitle(node))
          .fleetFont(.footnote)
          .foregroundStyle(.secondary)
        if !prerequisites.isEmpty {
          Text((strings.isKorean ? "선행 임무: " : "Prerequisites: ") + prerequisites.joined(separator: ", "))
            .fleetFont(.caption1)
        }
      }
      .multilineTextAlignment(.leading)
      .fixedSize(horizontal: false, vertical: true)
      .padding(12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(CommanderChatPalette.elevatedSurface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("commanderMissionNode_\(node.id)")
    .accessibilityFocused(focusedMissionId, equals: node.id)
  }

  // MARK: - Dotted Canvas, Edges & Nodes

  private var dockCanvas: some View {
    GeometryReader { proxy in
      let currentLayout = CommanderMissionGraphEngine.computeHorizontalLayout(
        nodes: nodes,
        viewWidth: proxy.size.width,
        viewHeight: proxy.size.height,
        minimumNodeHeight: minimumNodeHeight,
        panX: pan.x,
        panY: pan.y
      )
      let inSet = Set(currentLayout.edges.map(\.to))
      let outSet = Set(currentLayout.edges.map(\.from))

      ZStack(alignment: .topLeading) {
        dotGridLayer

        if nodes.isEmpty && exitingNodes.isEmpty {
          emptyStateView
        } else {
          edgesLayer(layout: currentLayout)

          // Exiting nodes (200ms fade/scale out, non-interactive and hidden from accessibility)
          ForEach(exitingNodes) { snapshot in
            nodeCard(
              node: snapshot.node,
              box: snapshot.box,
              hasIn: snapshot.hasIn,
              hasOut: snapshot.hasOut,
              isExiting: true
            )
            .scaleEffect(snapshot.isFadingOut ? 0.88 : 1.0)
            .opacity(snapshot.isFadingOut ? 0.0 : snapshot.node.state.restingOpacity)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
          }

          // Active nodes
          ForEach(nodes) { node in
            if let box = currentLayout.nodes[node.id] {
              nodeCard(
                node: node,
                box: box,
                hasIn: inSet.contains(node.id),
                hasOut: outSet.contains(node.id),
                isExiting: false
              )
              .opacity(node.state.restingOpacity)
              .animation(
                isPanning ? nil : CommanderChatMotion.moveAnimation(reduceMotion: reduceMotion),
                value: box
              )
            }
          }
        }
      }
      .frame(width: proxy.size.width, height: proxy.size.height, alignment: .topLeading)
      .contentShape(Rectangle())
      .mask(edgeFadeMask(fadeStart: currentLayout.fadeStart, fadeEnd: currentLayout.fadeEnd))
      .simultaneousGesture(panGesture(for: currentLayout))
      .onTapGesture(count: 2) {
        guard currentLayout.isPannable, (pan.x != 0 || pan.y != 0) else { return }
        withAnimation(CommanderChatMotion.moveAnimation(reduceMotion: reduceMotion)) {
          pan = .zero
        }
      }
      .onAppear {
        updateCanvasSize(proxy.size)
        previousLayout = currentLayout
      }
      .onChange(of: proxy.size) { _, newSize in
        updateCanvasSize(newSize)
      }
    }
    .clipped()
    .accessibilityIdentifier("commanderMissionDockCanvas")
  }

  private var dotGridLayer: some View {
    Canvas { context, size in
      let step: CGFloat = 18
      let dotSize: CGFloat = 2
      var y: CGFloat = 9
      while y < size.height {
        var x: CGFloat = 9
        while x < size.width {
          let rect = CGRect(x: x - 1, y: y - 1, width: dotSize, height: dotSize)
          context.fill(Path(ellipseIn: rect), with: .color(CommanderChatPalette.dotGrid))
          x += step
        }
        y += step
      }
    }
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }

  private func edgesLayer(layout: CommanderMissionGraphLayout) -> some View {
    Canvas { context, _ in
      for edge in layout.edges {
        guard let fromBox = layout.nodes[edge.from], let toBox = layout.nodes[edge.to] else { continue }
        let curve = CommanderMissionGraphEngine.bezierCurve(from: fromBox, to: toBox)
        var path = Path()
        path.move(to: curve.p0)
        path.addCurve(to: curve.p3, control1: curve.p1, control2: curve.p2)
        let color = CommanderChatPalette.edgeColor(edge.state)
        let lineWidth: CGFloat = (edge.state == .running || edge.state == .error) ? 2.0 : 1.5
        context.stroke(path, with: .color(color), style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
      }
    }
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }

  @ViewBuilder
  private func nodeCard(
    node: CommanderChatMissionNode,
    box: CommanderMissionNodeBox,
    hasIn: Bool,
    hasOut: Bool,
    isExiting: Bool
  ) -> some View {
    let stateColor = CommanderChatPalette.stateColor(node.state)
    let stateLabel = strings.missionStateLabel(node.state)
    let ownerId = node.memberId ?? objectiveId
    let participant = participantsById[ownerId]
    let avatarState = participant.map {
      CommanderChatAvatar.avatarState(for: $0.activity, isFailed: $0.isFailed)
    } ?? (node.done ? "done" : "fresh")
    Button {
      guard !isExiting, !isPanning else { return }
      handleNodeTap(node: node)
    } label: {
      ZStack {
        VStack(alignment: .leading, spacing: 4) {
          HStack(spacing: 5) {
            Text("\(node.number)")
              .fleetFont(.caption2, weight: .bold)
              .monospacedDigit()
              .foregroundStyle(stateColor)
              .frame(minWidth: 16, minHeight: 16)
              .background(stateColor.opacity(0.14), in: Circle())

            Text(node.title)
              .fleetFont(.caption1, weight: .semibold)
              .foregroundStyle(.primary)
              .lineLimit(1)
              .truncationMode(.tail)

            Spacer(minLength: 2)

            Text(stateLabel)
              .fleetFont(.caption2, weight: .medium)
              .foregroundStyle(stateColor)
              .lineLimit(1)
          }

          HStack(spacing: 5) {
            MongleAvatarView(
              input: CommanderChatAvatar.input(
                objectiveId: ownerId,
                role: node.memberId == nil ? "commander" : "member",
                state: avatarState,
                size: 16,
                avatarBook: avatarBook
              )
            )

            Text(nodeSubtitle(node))
              .fleetFont(.caption2)
              .foregroundStyle(.secondary)
              .lineLimit(1)
              .truncationMode(.tail)
          }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .frame(width: box.width, height: box.height, alignment: .leading)
        .background(CommanderChatPalette.elevatedSurface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(
          RoundedRectangle(cornerRadius: 10, style: .continuous)
            .strokeBorder(
              node.state == .running || node.state == .error || node.state == .awaiting
                ? stateColor.opacity(0.65)
                : CommanderChatPalette.hairline,
              lineWidth: node.state == .running || node.state == .error ? 1.5 : 1
            )
        )
        .overlay(alignment: .leading) {
          if hasIn {
            Circle()
              .fill(CommanderChatPalette.elevatedSurface)
              .overlay(Circle().strokeBorder(stateColor, lineWidth: 1.5))
              .frame(width: 8, height: 8)
              .offset(x: -4)
              .accessibilityHidden(true)
          }
        }
        .overlay(alignment: .trailing) {
          if hasOut {
            Circle()
              .fill(stateColor)
              .frame(width: 8, height: 8)
              .offset(x: 4)
              .accessibilityHidden(true)
          }
        }
      }
      .scaleEffect(box.scale, anchor: .topLeading)
      .frame(width: box.scaledWidth, height: box.scaledHeight, alignment: .topLeading)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(isExiting)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(
      strings.missionNodeAccessibility(
        number: node.number,
        title: node.title,
        owner: node.assigneeName,
        state: node.state
      )
    )
    .accessibilityIdentifier("commanderMissionNode_\(node.id)")
    .accessibilityFocused(focusedMissionId, equals: node.id)
    .position(x: box.x + box.scaledWidth / 2, y: box.y + box.scaledHeight / 2)
  }

  private var emptyStateView: some View {
    let message = planning
      ? strings.emptyMissionsPlanning
      : (objectiveDone ? strings.emptyMissionsDone : strings.emptyMissions)
    return Text(message)
      .fleetFont(.footnote)
      .foregroundStyle(.secondary)
      .multilineTextAlignment(.center)
      .padding(.horizontal, 16)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  // MARK: - Pan vs Tap & Edge Reveal

  private func panGesture(for currentLayout: CommanderMissionGraphLayout) -> some Gesture {
    DragGesture(minimumDistance: 8)
      .onChanged { value in
        guard currentLayout.isPannable else { return }
        if panDragStart == nil {
          panDragStart = CGPoint(x: currentLayout.panX, y: currentLayout.panY)
          isPanning = true
        }
        guard let start = panDragStart else { return }
        let nextX = currentLayout.overflowX > 2
          ? min(currentLayout.panMaxX, max(currentLayout.panMinX, start.x + value.translation.width))
          : 0
        let nextY = currentLayout.overflowY > 2
          ? min(currentLayout.panMaxY, max(currentLayout.panMinY, start.y + value.translation.height))
          : 0
        pan = CGPoint(x: nextX, y: nextY)
      }
      .onEnded { _ in
        panDragStart = nil
        // Delay clearing isPanning by one runloop tick so an ending drag never triggers a button tap.
        DispatchQueue.main.async {
          isPanning = false
        }
      }
  }

  private func handleNodeTap(node: CommanderChatMissionNode) {
    let currentLayout = layout
    if let revealPan = CommanderMissionGraphEngine.targetPanToReveal(
      nodeId: node.id,
      in: currentLayout,
      viewportSize: canvasSize
    ) {
      withAnimation(CommanderChatMotion.moveAnimation(reduceMotion: reduceMotion)) {
        pan = revealPan
      }
    }
    focusedMissionId.wrappedValue = node.id
    onSelectMission(node.id)
  }

  @ViewBuilder
  private func edgeFadeMask(fadeStart: Bool, fadeEnd: Bool) -> some View {
    if !fadeStart && !fadeEnd {
      Rectangle()
    } else {
      LinearGradient(
        stops: [
          .init(color: fadeStart ? .clear : .black, location: 0.0),
          .init(color: .black, location: fadeStart ? 0.08 : 0.0),
          .init(color: .black, location: fadeEnd ? 0.92 : 1.0),
          .init(color: fadeEnd ? .clear : .black, location: 1.0),
        ],
        startPoint: .leading,
        endPoint: .trailing
      )
    }
  }

  private func updateCanvasSize(_ newSize: CGSize) {
    guard newSize.width > 0, newSize.height > 0 else { return }
    if abs(canvasSize.width - newSize.width) > 0.5 || abs(canvasSize.height - newSize.height) > 0.5 {
      canvasSize = newSize
    }
  }

  private func handleNodesChanged(oldNodes: [CommanderChatMissionNode], newNodes: [CommanderChatMissionNode]) {
    let newIds = Set(newNodes.map(\.id))
    let prevIn = Set(previousLayout.edges.map(\.to))
    let prevOut = Set(previousLayout.edges.map(\.from))

    if !reduceMotion {
      let removed = oldNodes.compactMap { old -> ExitingNodeSnapshot? in
        guard !newIds.contains(old.id), let box = previousLayout.nodes[old.id] else { return nil }
        return ExitingNodeSnapshot(
          node: old,
          box: box,
          hasIn: prevIn.contains(old.id),
          hasOut: prevOut.contains(old.id)
        )
      }
      if !removed.isEmpty {
        let removedIds = Set(removed.map(\.id))
        exitingNodes = exitingNodes.filter { !newIds.contains($0.id) && !removedIds.contains($0.id) } + removed
        withAnimation(CommanderChatMotion.exitAnimation(reduceMotion: false)) {
          for idx in exitingNodes.indices where removedIds.contains(exitingNodes[idx].id) {
            exitingNodes[idx].isFadingOut = true
          }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.22) {
          exitingNodes.removeAll { removedIds.contains($0.id) }
        }
      } else {
        exitingNodes.removeAll { newIds.contains($0.id) }
      }
    } else {
      exitingNodes = []
    }

    previousNodes = newNodes
    previousLayout = layout
  }
}
