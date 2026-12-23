package com.dotobokuri.fleet.nativeapp.ui.home

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.memory.CommodoreMemoryController
import com.dotobokuri.fleet.nativeapp.memory.MemoryBranch
import com.dotobokuri.fleet.nativeapp.memory.MemoryEntry
import com.dotobokuri.fleet.nativeapp.memory.MemoryExcerptField
import com.dotobokuri.fleet.nativeapp.memory.MemoryPhase
import com.dotobokuri.fleet.nativeapp.memory.MemoryProjection
import com.dotobokuri.fleet.nativeapp.memory.MemoryStatusFilter
import com.dotobokuri.fleet.nativeapp.memory.MemoryStrings
import com.dotobokuri.fleet.nativeapp.profile.ProfileCommodoreView
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme

/** The orbit stage stays fixed while its detail panel scrolls independently. */
@Composable
internal fun CommodoreMapScreen(
  session: ConsoleSessionHandle,
  commodore: CommodoreItem,
  profile: ProfileCommodoreView?,
  korean: Boolean,
  onRequest: (OwnerConversationRequest) -> Unit,
  editor: DescriptionEditor,
  onSave: () -> Unit,
  coreTone: String? = null,
  avatar: (@Composable () -> Unit)? = null,
) {
  val strings = remember(korean) { CommodoreMapStrings(korean) }
  val memoryStrings = remember(korean) { MemoryStrings(korean) }
  val memory = remember(session.sessionKey, commodore.id, korean) {
    CommodoreMemoryController(session = session, commodoreId = commodore.id, strings = memoryStrings)
  }
  DisposableEffect(memory) {
    memory.start()
    onDispose { memory.dispose() }
  }
  val memoryState by memory.state.collectAsState()
  val ui = rememberHomePalette()
  val dark = LocalFleetDarkTheme.current
  val palette = remember(dark, coreTone) { commodoreMapPalette(dark, coreTone) }
  BoxWithConstraints(Modifier.fillMaxSize().testTag("commodore-map")) {
    // Leave room for the panel when the keyboard or a short landscape window constrains the stage.
    val stageHeight = minOf(rememberMapStageHeight(), maxOf(maxHeight * 0.5f, maxHeight - 144.dp))
    Column(Modifier.fillMaxSize()) {
      Spacer(Modifier.height(8.dp))
      when (val phase = memoryState.phase) {
        MemoryPhase.Loading -> MapStageMessage(ui, stageHeight, strings.loading)
        is MemoryPhase.Failed -> MapStageMessage(ui, stageHeight, phase.message, strings.retry) { memory.refresh(quiet = false) }
        is MemoryPhase.Blocked -> {
          MapStageMessage(ui, stageHeight, "${memoryStrings.blockedTitle(phase.reason)}\n${memoryStrings.blockedBody(phase.reason)}")
          if (session.accessGrade != ConsoleEntry.ACCESS_FULL) {
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(12.dp)) {
              CommodoreDetailDescription(editor, profile?.state?.descriptionUpdatedAt, korean, canEdit = false, onSave = {})
            }
          }
        }
        MemoryPhase.Loaded -> CommodoreMapLoaded(
          editor = editor,
          canEdit = profile != null && session.isValid && session.accessGrade == ConsoleEntry.ACCESS_FULL,
          onSave = onSave,
          commodore = commodore,
          profile = profile,
          entries = memoryState.entries,
          inlineError = memoryState.inlineError,
          strings = strings,
          memoryStrings = memoryStrings,
          ui = ui,
          palette = palette,
          stageHeight = stageHeight,
          avatar = avatar,
          onRequest = onRequest,
        )
      }
      Spacer(Modifier.height(16.dp))
    }
  }
}

/** Stage height of the old phone: `clamp(340px, 54vh, 460px)`. */
@Composable
private fun rememberMapStageHeight(): androidx.compose.ui.unit.Dp {
  val config = androidx.compose.ui.platform.LocalConfiguration.current
  return (config.screenHeightDp * 0.54f).coerceIn(340f, 460f).dp
}

@Composable
private fun MapStageMessage(ui: HomePalette, height: androidx.compose.ui.unit.Dp, text: String, action: String? = null, onAction: () -> Unit = {}) {
  Box(
    Modifier
      .padding(horizontal = 12.dp)
      .fillMaxWidth()
      .height(height)
      .clip(RoundedCornerShape(16.dp))
      .border(1.dp, ui.hairline, RoundedCornerShape(16.dp))
      .testTag("commodore-map-state"),
    contentAlignment = Alignment.Center,
  ) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(24.dp)) {
      Text(text, style = MaterialTheme.typography.bodyMedium, color = ui.secondaryText)
      if (action != null) {
        Spacer(Modifier.height(10.dp))
        MapPillButton(ui, action, onAction, Modifier.testTag("commodore-map-retry"))
      }
    }
  }
}

@Composable
private fun ColumnScope.CommodoreMapLoaded(
  editor: DescriptionEditor,
  canEdit: Boolean,
  onSave: () -> Unit,
  commodore: CommodoreItem,
  profile: ProfileCommodoreView?,
  entries: List<MemoryEntry>,
  inlineError: String?,
  strings: CommodoreMapStrings,
  memoryStrings: MemoryStrings,
  ui: HomePalette,
  palette: CommodoreMapPalette,
  stageHeight: androidx.compose.ui.unit.Dp,
  avatar: (@Composable () -> Unit)?,
  onRequest: (OwnerConversationRequest) -> Unit,
) {
  val descriptionText = profile?.state?.descriptionText.orEmpty()
  val descriptionRev = profile?.state?.descriptionRev ?: 0
  val descriptionUpdatedAt = profile?.state?.descriptionUpdatedAt
  val name = profile?.state?.alias?.trim()?.takeIf { it.isNotEmpty() } ?: commodore.name

  // Chips pick: none picked shows everything.
  var picks by remember(commodore.id) { mutableStateOf<Set<MapChipKey>>(emptySet()) }
  var statusFilter by remember(commodore.id) { mutableStateOf<MemoryStatusFilter?>(null) }
  var query by remember(commodore.id) { mutableStateOf("") }
  var activeSearchId by remember(commodore.id) { mutableStateOf<String?>(null) }
  var searchDetailOpen by remember(commodore.id) { mutableStateOf(false) }
  var searchOpen by remember(commodore.id) { mutableStateOf(false) }
  var selectedId by remember(commodore.id) { mutableStateOf<String?>(null) }
  var legendOpen by remember(commodore.id) { mutableStateOf(false) }

  val branchName: (MapBranchKey) -> String = remember(memoryStrings, strings) {
    { key -> key.memory?.let(memoryStrings::branchLabel) ?: strings.descriptionLabel }
  }
  val now = remember(entries, descriptionUpdatedAt) { System.currentTimeMillis() }
  val fullGraph = remember(entries, descriptionText, descriptionUpdatedAt, name, strings, now) {
    buildMapGraph(
      MapGraphInput(
        alias = name, descriptionText = descriptionText, descriptionUpdatedAt = descriptionUpdatedAt,
        memories = entries, now = now, descriptionLabel = strings.descriptionLabel, branchLabel = memoryStrings::branchLabel,
      ),
    )
  }
  val activePicks = remember(picks, fullGraph.branchOrder) {
    val valid = fullGraph.branchOrder.toHashSet()
    picks.filterTo(HashSet()) { it !is MapChipKey.Branch || it.key in valid }
  }
  LaunchedEffect(fullGraph.branchOrder, activePicks) {
    if (activePicks != picks) picks = activePicks
  }
  val showLinks = activePicks.isEmpty() || MapChipKey.Link in activePicks
  val graph = remember(fullGraph, showLinks) {
    if (showLinks) {
      fullGraph
    } else {
      buildMapGraph(
        MapGraphInput(
          alias = name, descriptionText = descriptionText, descriptionUpdatedAt = descriptionUpdatedAt,
          memories = entries, now = now, links = false, descriptionLabel = strings.descriptionLabel, branchLabel = memoryStrings::branchLabel,
        ),
      )
    }
  }
  val searching = query.trim().isNotEmpty()
  val hits = remember(graph, query) { matchMapQuery(graph, query) }
  val visible = remember(graph, activePicks, hits, statusFilter) { visibleMapIds(graph, activePicks, hits, statusFilter) }
  val points = remember(graph) { placeOrbitGraph(graph) }
  val sectors = remember(graph) { orbitSectors(graph) }
  val scene = remember(graph, points, visible, sectors) { OrbitScene(graph, points, visible, sectors) }
  val searchMatches = remember(graph, hits, visible, searching) { if (searching) orderedMapSearchMatches(graph, hits, visible) else emptyList() }
  val resolvedActiveSearchId = when {
    !searching || searchMatches.isEmpty() -> null
    activeSearchId != null && activeSearchId in searchMatches -> activeSearchId
    else -> searchMatches.first()
  }
  val visibleMemoryCount = remember(visible, graph) { visible.count { graph.byId[it]?.kind == MapNodeKind.MEMORY } }
  val isEmpty = descriptionText.isEmpty() && entries.isEmpty()
  val chipCounts = remember(fullGraph, entries, descriptionText) {
    fullGraph.branchOrder.associateWith { key ->
      if (key == MapBranchKey.DESCRIPTION) (if (descriptionText.isEmpty()) 0 else 1) else entries.count { MapBranchKey.of(it.branch) == key }
    }
  }
  val stats = remember(fullGraph, entries, now) { mapSummaryStats(fullGraph, entries, now) }
  val canvasSelection = selectedId?.takeIf { graph.byId.containsKey(it) }
  val selectedNode = selectedId?.let { resolveMapDetailNode(graph, it, entries) }
  val panelNode = if (searching && !searchDetailOpen) null else selectedNode

  val scope = rememberCoroutineScope()
  val orbit = remember { OrbitController(scope) }
  val reduced = rememberReducedMotionEnabled()
  // The old renderer refit on every model or palette update and kept the view across filter changes.
  val refitKey = remember { arrayOfNulls<Any>(2) }
  SideEffect {
    orbit.reducedMotion = reduced
    orbit.selection = if (searching) null else canvasSelection
    val refit = refitKey[0] !== graph || refitKey[1] !== palette
    refitKey[0] = graph
    refitKey[1] = palette
    orbit.attach(scene, refit)
  }

  fun selectNode(next: String?) {
    if (next != "desc") editor.editing = false
    selectedId = next
    if (next != null) {
      if (searching) searchDetailOpen = true
    } else {
      searchDetailOpen = false
    }
  }
  fun selectFromPanel(id: String) {
    selectNode(id)
    if (id in visible) orbit.focusNode(id)
  }
  fun closePanel() {
    selectNode(null)
  }
  fun clearSearch() {
    query = ""
    activeSearchId = null
    searchDetailOpen = false
  }

  // A chip or status filter that hides the chosen dot clears the choice instead of dimming the whole map.
  LaunchedEffect(activePicks, statusFilter, selectedId, searching, visible) {
    val id = selectedId ?: return@LaunchedEffect
    if ((activePicks.isEmpty() && statusFilter == null) || searching) return@LaunchedEffect
    // A panel link can point to an objective without a visible dot.
    if (id.startsWith("obj:")) return@LaunchedEffect
    if (id !in visible) closePanel()
  }

  BackHandler(enabled = editor.editing || selectedId != null || searching || searchOpen || legendOpen) {
    when {
      editor.editing -> editor.editing = false
      selectedId != null -> closePanel()
      searching || searchOpen -> {
        clearSearch()
        searchOpen = false
      }
      else -> legendOpen = false
    }
  }

  val density = LocalDensity.current
  val mapObjectiveIds = remember(fullGraph) {
    fullGraph.nodes.mapNotNull { it.objectiveId }
  }
  val objectiveModes = com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveModesSnapshot(mapObjectiveIds)
  Box(
    Modifier
      .padding(horizontal = 12.dp)
      .fillMaxWidth()
      .height(stageHeight)
      .clip(RoundedCornerShape(16.dp))
      .border(1.dp, ui.hairline, RoundedCornerShape(16.dp))
      // TalkBack cannot pinch the canvas: zoom and fit are stage actions, and every node's content is
      // reachable through the panel below (summary → description / branch → memory → sources and links).
      .semantics {
        contentDescription = strings.title
        customActions = listOf(
          CustomAccessibilityAction(strings.zoomIn) { orbit.zoomBy(1.5); true },
          CustomAccessibilityAction(strings.zoomOut) { orbit.zoomBy(1 / 1.5); true },
          CustomAccessibilityAction(strings.fit) { orbit.fit(); true },
        )
      }
      .testTag("commodore-map-stage"),
  ) {
    CommodoreMapCanvas(
      scene = scene,
      controller = orbit,
      palette = palette,
      onTap = { id -> selectNode(if (id == selectedId && (!searching || searchDetailOpen)) null else id) },
      modifier = Modifier.fillMaxSize(),
      objectiveModes = objectiveModes,
    )
    Row(
      Modifier
        .align(Alignment.TopStart)
        .fillMaxWidth()
        .padding(12.dp)
        .onSizeChanged { size ->
          orbit.setInsets(MapInsets(top = size.height / density.density + 16f, right = 24f, bottom = 52f, left = 24f))
        },
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      MapSearchField(
        ui = ui,
        strings = strings,
        query = query,
        open = searchOpen || searching,
        matchCount = if (searching) searchMatches.size else 0,
        onOpen = { searchOpen = true },
        onClose = { if (query.isBlank()) searchOpen = false },
        onQuery = {
          closePanel()
          query = it
        },
        onClear = ::clearSearch,
        onSubmit = { resolvedActiveSearchId?.let(::selectFromPanel) },
      )
      Row(
        Modifier
          .weight(1f)
          .horizontalScroll(rememberScrollState())
          .semantics { contentDescription = strings.chips },
        horizontalArrangement = Arrangement.spacedBy(5.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        statusFilter?.let { filter ->
          MapChip(ui, pressed = true, border = if (filter == MemoryStatusFilter.STALE) palette.stale else palette.fresh, onClick = { statusFilter = null }) {
            MapSwatch(if (filter == MemoryStatusFilter.STALE) SwatchShape.STALE else SwatchShape.FRESH, if (filter == MemoryStatusFilter.STALE) palette.stale else palette.fresh)
            Text(strings.status(filter), style = chipText, color = ui.primaryText)
            Text("✕", style = chipText.copy(fontWeight = FontWeight.Normal), color = ui.primaryText)
          }
        }
        for (key in fullGraph.memoryBranches.map(MapBranchKey::of) + MapBranchKey.DESCRIPTION) {
          val chip = MapChipKey.Branch(key)
          MapChip(ui, pressed = chip in picks, onClick = { picks = picks.toggle(chip) }, tag = "commodore-map-chip-${key.wireKey}") {
            MapSwatch(if (key == MapBranchKey.DESCRIPTION) SwatchShape.DIAMOND else SwatchShape.DOT, palette.branch(key))
            Text(branchName(key), style = chipText, color = if (chip in picks) ui.primaryText else ui.secondaryText)
            Text("${chipCounts[key] ?: 0}", style = chipText.copy(fontWeight = FontWeight.Normal), color = if (chip in picks) ui.primaryText else ui.secondaryText)
          }
        }
        MapChip(ui, pressed = MapChipKey.Objective in picks, onClick = { picks = picks.toggle(MapChipKey.Objective) }, tag = "commodore-map-chip-objective") {
          MapSwatch(SwatchShape.RING, palette.objective)
          Text(strings.goals, style = chipText, color = if (MapChipKey.Objective in picks) ui.primaryText else ui.secondaryText)
          Text("${stats.objectives}", style = chipText.copy(fontWeight = FontWeight.Normal), color = ui.secondaryText)
        }
        MapChip(ui, pressed = MapChipKey.Link in picks, onClick = { picks = picks.toggle(MapChipKey.Link) }, tag = "commodore-map-chip-link") {
          MapSwatch(SwatchShape.LINE, palette.link)
          Text(strings.chipLink, style = chipText, color = if (MapChipKey.Link in picks) ui.primaryText else ui.secondaryText)
          Text("${stats.links}", style = chipText.copy(fontWeight = FontWeight.Normal), color = ui.secondaryText)
        }
      }
      MapIconButton(ui, strings.fit, Modifier.testTag("commodore-map-fit"), onClick = orbit::fit) { FitGlyph(ui.secondaryText) }
    }
    val notice = when {
      searching && searchMatches.isEmpty() -> strings.noMatch
      statusFilter != null && visibleMemoryCount == 0 -> strings.filterEmpty
      isEmpty -> strings.empty
      else -> null
    }
    if (notice != null) {
      Surface(
        shape = CircleShape,
        color = ui.floatingSurface.copy(alpha = 0.86f),
        border = BorderStroke(1.dp, ui.hairline),
        modifier = Modifier
          .align(Alignment.BottomStart)
          .padding(start = 12.dp, bottom = 14.dp, end = 108.dp)
          .semantics { liveRegion = LiveRegionMode.Polite }
          .testTag("commodore-map-notice"),
      ) {
        Text(notice, style = MaterialTheme.typography.labelSmall, color = ui.secondaryText, modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp))
      }
    }
    MapLegend(
      ui = ui,
      palette = palette,
      strings = strings,
      open = legendOpen,
      onToggle = { legendOpen = !legendOpen },
      modifier = Modifier.align(Alignment.BottomEnd).padding(12.dp),
    )
  }

  if (inlineError != null) {
    Text(
      inlineError,
      style = MaterialTheme.typography.labelSmall,
      color = ui.statusError,
      modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp).testTag("commodore-map-inline-error"),
    )
  }

  val panelScroll = rememberScrollState()
  LaunchedEffect(panelNode?.id, searching, statusFilter, editor.editing) { panelScroll.scrollTo(0) }
  Surface(
    shape = RoundedCornerShape(16.dp),
    color = (if (ui.isDark) ui.floatingSurface else ui.subtleSurface).copy(alpha = 0.78f),
    border = BorderStroke(1.dp, ui.hairline),
    modifier = Modifier
      .weight(1f)
      .padding(start = 12.dp, end = 12.dp, top = 10.dp)
      .fillMaxWidth()
      .testTag("commodore-map-panel"),
  ) {
    Column(Modifier.verticalScroll(panelScroll).padding(start = 14.dp, end = 14.dp, top = 14.dp, bottom = 18.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
      val ctx = PanelContext(
        strings = strings, memoryStrings = memoryStrings, ui = ui, palette = palette, branchName = branchName,
        entries = entries, now = now, query = query.trim(), statusFilter = statusFilter,
        onStatusFilter = { statusFilter = it }, onSelect = ::selectFromPanel, onClose = ::closePanel,
        crumbTop = if (searching) strings.searchBack(searchMatches.size) else name,
        objectiveModes = objectiveModes,
      )
      val entry = panelNode?.ref?.let { ref -> entries.firstOrNull { it.ref == ref } }
      val nodeMemoryBranch = panelNode?.branch?.memory
      val nodeTopic = panelNode?.topic
      val nodeObjective = panelNode?.objectiveId
      when {
        panelNode != null && entry != null && panelNode.kind == MapNodeKind.MEMORY -> MemoryDetailPanel(
          ctx, entry,
          onRequestReview = { onRequest(OwnerConversationRequest(draft = memoryStrings.reviewDraft(it))) },
        )
        panelNode?.kind == MapNodeKind.BRANCH && nodeMemoryBranch != null -> BranchPanel(ctx, nodeMemoryBranch)
        panelNode?.kind == MapNodeKind.TOPIC && nodeMemoryBranch != null && nodeTopic != null -> TopicPanel(ctx, nodeMemoryBranch, nodeTopic)
        panelNode?.kind == MapNodeKind.DESCRIPTION -> {
          PanelNav(ctx, listOf(Crumb(ctx.crumbTop, home = true), Crumb(strings.descriptionLabel)))
          CommodoreDetailDescription(editor, descriptionUpdatedAt, strings.korean, canEdit, onSave)
        }
        panelNode != null && panelNode.kind == MapNodeKind.OBJECTIVE && nodeObjective != null -> ObjectivePanel(
          ctx, panelNode,
          onOpenObjective = { onRequest(OwnerConversationRequest(objectiveId = it)) },
        )
        searching && panelNode == null -> SearchResultsPanel(ctx, graph, searchMatches, resolvedActiveSearchId, descriptionText)
        else -> SummaryPanel(
          ctx, name = name, profile = profile, stats = stats, descriptionText = descriptionText, descriptionRev = descriptionRev,
          avatar = avatar,
          onAddDescription = if (canEdit && descriptionText.isBlank()) ({
            picks = emptySet()
            statusFilter = null
            selectFromPanel("desc")
            editor.editing = true
          }) else null,
        )
      }
    }
  }
}

private fun <T> Set<T>.toggle(item: T): Set<T> = if (item in this) this - item else this + item

private val chipText = TextStyle(fontWeight = FontWeight.Bold, fontSize = 11.sp)

// ---------------------------------------------------------------------------------------------------
// Stage controls
// ---------------------------------------------------------------------------------------------------

@Composable
private fun MapChip(
  ui: HomePalette,
  pressed: Boolean,
  onClick: () -> Unit,
  border: Color? = null,
  tag: String? = null,
  content: @Composable () -> Unit,
) {
  Surface(
    onClick = onClick,
    shape = CircleShape,
    color = if (pressed) ui.selectedRowBg else ui.floatingSurface.copy(alpha = 0.82f),
    border = BorderStroke(1.dp, border ?: if (pressed) ui.secondaryText else ui.hairline),
    modifier = Modifier
      .height(26.dp)
      .semantics {
        selected = pressed
        role = Role.Button
      }
      .let { if (tag != null) it.testTag(tag) else it },
  ) {
    Row(
      Modifier.padding(start = 7.dp, end = 8.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) { content() }
  }
}

internal enum class SwatchShape { DOT, DIAMOND, RING, LINE, FRESH, STALE }

@Composable
private fun MapSwatch(shape: SwatchShape, color: Color) {
  when (shape) {
    SwatchShape.DOT -> Box(Modifier.size(9.dp).background(color, CircleShape))
    SwatchShape.DIAMOND -> Box(Modifier.padding(horizontal = 1.dp).size(7.dp).rotate(45f).background(color, RoundedCornerShape(1.5.dp)))
    SwatchShape.RING -> Box(Modifier.size(9.dp).border(1.5.dp, color, CircleShape))
    SwatchShape.LINE -> Box(Modifier.width(14.dp).height(2.dp).background(color, RoundedCornerShape(1.dp)))
    SwatchShape.FRESH -> Box(Modifier.size(9.dp).border(1.5.dp, color, CircleShape))
    SwatchShape.STALE -> Canvas(Modifier.size(9.dp)) {
      drawCircle(color, radius = size.minDimension / 2 - 0.7.dp.toPx(), style = Stroke(1.4.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(2.dp.toPx(), 1.6.dp.toPx()))))
    }
  }
}

@Composable
private fun MapIconButton(ui: HomePalette, label: String, modifier: Modifier = Modifier, onClick: () -> Unit, glyph: @Composable () -> Unit) {
  Surface(
    onClick = onClick,
    shape = CircleShape,
    color = ui.floatingSurface.copy(alpha = 0.82f),
    border = BorderStroke(1.dp, ui.hairline),
    modifier = modifier.size(28.dp).semantics { contentDescription = label },
  ) {
    Box(contentAlignment = Alignment.Center) { glyph() }
  }
}

/** Fit glyph of the old map: four corner brackets around a dot. */
@Composable
private fun FitGlyph(color: Color) {
  Canvas(Modifier.size(16.dp)) {
    val u = size.width / 16f
    val stroke = 1.5f * u
    fun l(x0: Float, y0: Float, x1: Float, y1: Float) = drawLine(color, Offset(x0 * u, y0 * u), Offset(x1 * u, y1 * u), stroke, StrokeCap.Round)
    l(2.5f, 5.5f, 2.5f, 2.5f); l(2.5f, 2.5f, 5.5f, 2.5f)
    l(10.5f, 2.5f, 13.5f, 2.5f); l(13.5f, 2.5f, 13.5f, 5.5f)
    l(13.5f, 10.5f, 13.5f, 13.5f); l(13.5f, 13.5f, 10.5f, 13.5f)
    l(5.5f, 13.5f, 2.5f, 13.5f); l(2.5f, 13.5f, 2.5f, 10.5f)
    drawCircle(color, radius = 1.6f * u, center = Offset(8f * u, 8f * u))
  }
}

/** On the phone only the magnifier shows; tapping opens the field (it stays open while there is a query). */
@Composable
private fun MapSearchField(
  ui: HomePalette,
  strings: CommodoreMapStrings,
  query: String,
  open: Boolean,
  matchCount: Int,
  onOpen: () -> Unit,
  onClose: () -> Unit,
  onQuery: (String) -> Unit,
  onClear: () -> Unit,
  onSubmit: () -> Unit,
) {
  val focus = remember { FocusRequester() }
  // Plain flag, not state: the first focus callback reports "unfocused" before the field takes focus.
  val hadFocus = remember { BooleanArray(1) }
  if (!open) {
    hadFocus[0] = false
    MapIconButton(ui, strings.search, Modifier.testTag("commodore-map-search-open"), onClick = onOpen) {
      Icon(Icons.Outlined.Search, contentDescription = null, tint = ui.secondaryText, modifier = Modifier.size(15.dp))
    }
    return
  }
  LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }
  Surface(
    shape = CircleShape,
    color = ui.floatingSurface.copy(alpha = 0.9f),
    border = BorderStroke(1.dp, ui.hairline),
    modifier = Modifier.height(28.dp).widthIn(max = 210.dp),
  ) {
    Row(Modifier.padding(start = 8.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
      Icon(Icons.Outlined.Search, contentDescription = null, tint = ui.secondaryText, modifier = Modifier.size(14.dp))
      Box(Modifier.width(92.dp)) {
        if (query.isEmpty()) Text(strings.search, style = MaterialTheme.typography.labelMedium, color = ui.mutedText, maxLines = 1, overflow = TextOverflow.Clip)
        BasicTextField(
          value = query,
          onValueChange = onQuery,
          singleLine = true,
          textStyle = MaterialTheme.typography.labelMedium.copy(color = ui.primaryText),
          cursorBrush = SolidColor(ui.primaryText),
          keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
          keyboardActions = KeyboardActions(onSearch = { onSubmit() }),
          modifier = Modifier
            .fillMaxWidth()
            .focusRequester(focus)
            .onFocusChanged {
              if (it.isFocused) hadFocus[0] = true else if (hadFocus[0]) onClose()
            }
            .semantics { contentDescription = strings.search }
            .testTag("commodore-map-search"),
        )
      }
      if (matchCount > 0) {
        Text(strings.matches(matchCount), style = MaterialTheme.typography.labelSmall, color = ui.mutedText, maxLines = 1, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
      }
      if (query.isNotEmpty()) {
        Box(
          Modifier
            .size(22.dp)
            .clip(CircleShape)
            .clickable(onClickLabel = strings.clearSearch, role = Role.Button) {
              onClear()
              runCatching { focus.requestFocus() }
            }
            .semantics { contentDescription = strings.clearSearch },
          contentAlignment = Alignment.Center,
        ) {
          Icon(Icons.Outlined.Close, contentDescription = null, tint = ui.secondaryText, modifier = Modifier.size(13.dp))
        }
      }
    }
  }
}

@Composable
private fun MapLegend(ui: HomePalette, palette: CommodoreMapPalette, strings: CommodoreMapStrings, open: Boolean, onToggle: () -> Unit, modifier: Modifier) {
  Surface(
    shape = RoundedCornerShape(8.dp),
    color = ui.floatingSurface.copy(alpha = 0.86f),
    border = BorderStroke(1.dp, ui.hairline),
    modifier = modifier.widthIn(max = 250.dp).testTag("commodore-map-legend"),
  ) {
    Column(Modifier.padding(horizontal = 10.dp, vertical = 6.dp)) {
      Text(
        strings.legendTitle,
        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
        color = ui.secondaryText,
        modifier = Modifier.clickable(role = Role.Button, onClick = onToggle),
      )
      if (open) {
        Spacer(Modifier.height(8.dp))
        val rows = listOf(
          Triple(SwatchShape.DOT, palette.core, strings.legendCore),
          Triple(SwatchShape.DIAMOND, palette.core, strings.legendDescription),
          Triple(SwatchShape.DOT, palette.lessons, strings.legendEntry),
          Triple(SwatchShape.RING, palette.objective, strings.legendObjective),
          Triple(SwatchShape.LINE, palette.link, strings.legendLink),
          Triple(SwatchShape.STALE, ui.mutedText, strings.legendShared),
          Triple(SwatchShape.FRESH, palette.fresh, strings.legendFresh),
          Triple(SwatchShape.STALE, palette.stale, strings.legendStale),
        )
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
          rows.forEachIndexed { index, (shape, color, text) ->
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
              Box(Modifier.width(22.dp), contentAlignment = Alignment.Center) {
                if (index == 5) {
                  // "From the same objective": a dashed line, as the old legend drew it.
                  Canvas(Modifier.width(14.dp).height(2.dp)) {
                    drawLine(color, Offset(0f, size.height / 2), Offset(size.width, size.height / 2), 2.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(3.dp.toPx(), 2.dp.toPx())))
                  }
                } else {
                  MapSwatch(shape, color)
                }
              }
              Text(text, style = MaterialTheme.typography.labelSmall, color = ui.secondaryText)
            }
          }
        }
        Spacer(Modifier.height(2.dp))
      }
    }
  }
}

@Composable
private fun MapPillButton(ui: HomePalette, text: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
  Surface(
    onClick = onClick,
    shape = CircleShape,
    color = ui.floatingSurface,
    border = BorderStroke(1.dp, ui.hairline),
    modifier = modifier.heightIn(min = 36.dp),
  ) {
    Box(Modifier.padding(horizontal = 14.dp, vertical = 8.dp), contentAlignment = Alignment.Center) {
      Text(text, style = MaterialTheme.typography.labelLarge, color = ui.primaryText)
    }
  }
}

// ---------------------------------------------------------------------------------------------------
// Detail panel (map-panel.tsx)
// ---------------------------------------------------------------------------------------------------

private class PanelContext(
  val strings: CommodoreMapStrings,
  val memoryStrings: MemoryStrings,
  val ui: HomePalette,
  val palette: CommodoreMapPalette,
  val branchName: (MapBranchKey) -> String,
  val entries: List<MemoryEntry>,
  val now: Long,
  val query: String,
  val statusFilter: MemoryStatusFilter?,
  val onStatusFilter: (MemoryStatusFilter?) -> Unit,
  val onSelect: (String) -> Unit,
  val onClose: () -> Unit,
  val crumbTop: String,
  val objectiveModes: Map<String, String?> = emptyMap(),
) {
  fun branch(memory: MemoryBranch) = branchName(MapBranchKey.of(memory))
  fun status(entry: MemoryEntry) = CommodoreMapRules.rowStatus(entry, statusFilter, now)
  fun isSwarmObjective(objectiveId: String?): Boolean =
    com.dotobokuri.fleet.nativeapp.objectives.isSwarmExecutionMode(objectiveId?.let { objectiveModes[it] })
}

private class Crumb(
  val label: String,
  val target: String? = null,
  val home: Boolean = false,
  val isSwarm: Boolean = false,
)

@Composable
private fun PanelNav(ctx: PanelContext, trail: List<Crumb>) {
  Row(verticalAlignment = Alignment.CenterVertically) {
    Row(Modifier.weight(1f).horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
      trail.forEachIndexed { index, crumb ->
        if (index > 0) Text(" / ", style = MaterialTheme.typography.labelMedium, color = ctx.ui.mutedText)
        val clickable = crumb.home || crumb.target != null
        com.dotobokuri.fleet.nativeapp.objectives.SwarmTitleText(
          title = crumb.label,
          isSwarm = crumb.isSwarm,
          style = MaterialTheme.typography.labelMedium,
          color = if (clickable) ctx.ui.secondaryText else ctx.ui.mutedText,
          maxLines = 1,
          korean = ctx.strings.korean,
          modifier = if (clickable) {
            Modifier.clickable(role = Role.Button) { if (crumb.home) ctx.onClose() else ctx.onSelect(crumb.target!!) }
          } else {
            Modifier
          },
        )
      }
    }
    Box(
      Modifier
        .size(28.dp)
        .clip(CircleShape)
        .clickable(onClickLabel = ctx.strings.closePanel, role = Role.Button, onClick = ctx.onClose)
        .semantics { contentDescription = ctx.strings.closePanel }
        .testTag("commodore-map-panel-close"),
      contentAlignment = Alignment.Center,
    ) {
      Icon(Icons.Outlined.Close, contentDescription = null, tint = ctx.ui.secondaryText, modifier = Modifier.size(15.dp))
    }
  }
}

@Composable
private fun PanelTitle(ctx: PanelContext, text: AnnotatedString, isSwarm: Boolean = false) {
  com.dotobokuri.fleet.nativeapp.objectives.SwarmTitleText(
    title = text,
    isSwarm = isSwarm,
    style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
    color = ctx.ui.primaryText,
    korean = ctx.strings.korean,
    modifier = Modifier.semantics { heading() },
  )
}

@Composable
private fun PanelSection(ctx: PanelContext, title: String?, content: @Composable () -> Unit) {
  Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    if (title != null) Text(title, style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Bold), color = ctx.ui.secondaryText)
    content()
  }
}

@Composable
private fun PanelText(ctx: PanelContext, text: AnnotatedString, muted: Boolean = false) {
  Text(text, style = MaterialTheme.typography.bodyMedium, color = if (muted) ctx.ui.secondaryText else ctx.ui.primaryText)
}

@Composable
private fun PanelNote(ctx: PanelContext, text: String) {
  Text(text, style = MaterialTheme.typography.labelSmall, color = ctx.ui.mutedText)
}

private fun PanelContext.highlight(text: String): AnnotatedString {
  val ranges = MemoryProjection.highlightRanges(text, query)
  if (ranges.isEmpty()) return AnnotatedString(text)
  return buildAnnotatedString {
    append(text)
    for (range in ranges) addStyle(SpanStyle(background = palette.fresh.copy(alpha = 0.28f), color = ui.primaryText), range.first, range.last + 1)
  }
}

@Composable
private fun NodeDot(ctx: PanelContext, branch: MapBranchKey?, shape: SwatchShape = SwatchShape.DOT) {
  val color = when {
    shape == SwatchShape.DIAMOND -> ctx.palette.core
    shape == SwatchShape.RING -> ctx.palette.objective
    branch != null -> ctx.palette.branch(branch)
    else -> ctx.ui.mutedText
  }
  Box(Modifier.width(12.dp), contentAlignment = Alignment.Center) { MapSwatch(shape, color) }
}

@Composable
private fun RowBadge(ctx: PanelContext, status: MemoryStatusFilter?) {
  if (status == null) return
  val color = if (status == MemoryStatusFilter.STALE) ctx.palette.stale else ctx.palette.fresh
  Text(
    ctx.strings.status(status),
    style = MaterialTheme.typography.labelSmall,
    color = color,
    maxLines = 1,
    modifier = Modifier.border(1.dp, color.copy(alpha = 0.6f), CircleShape).padding(horizontal = 6.dp, vertical = 1.dp),
  )
}

@Composable
private fun EntryRow(
  ctx: PanelContext,
  title: AnnotatedString,
  sub: String?,
  branch: MapBranchKey?,
  shape: SwatchShape = SwatchShape.DOT,
  status: MemoryStatusFilter? = null,
  active: Boolean = false,
  excerpt: AnnotatedString? = null,
  tag: String? = null,
  isSwarm: Boolean = false,
  onOpen: () -> Unit,
) {
  Column(
    Modifier
      .fillMaxWidth()
      .clip(RoundedCornerShape(8.dp))
      .background(if (active) ctx.ui.selectedRowBg else Color.Transparent)
      .clickable(role = Role.Button, onClick = onOpen)
      .let { if (tag != null) it.testTag(tag) else it }
      .padding(horizontal = 6.dp, vertical = 7.dp),
  ) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      NodeDot(ctx, branch, shape)
      com.dotobokuri.fleet.nativeapp.objectives.SwarmTitleText(
        title = title,
        isSwarm = isSwarm,
        style = MaterialTheme.typography.bodyMedium,
        color = ctx.ui.primaryText,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        korean = ctx.strings.korean,
        modifier = Modifier.weight(1f, fill = false),
      )
      RowBadge(ctx, status)
      Spacer(Modifier.weight(1f, fill = true).widthIn(min = 0.dp))
      if (!sub.isNullOrEmpty()) Text(sub, style = MaterialTheme.typography.labelSmall, color = ctx.ui.mutedText, maxLines = 1)
    }
    if (excerpt != null) {
      Text(excerpt, style = MaterialTheme.typography.labelSmall, color = ctx.ui.secondaryText, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 20.dp, top = 2.dp))
    }
  }
}

@Composable
private fun MemoryRows(ctx: PanelContext, items: List<MemoryEntry>, sub: (MemoryEntry) -> String) {
  Column {
    for (item in items) {
      EntryRow(
        ctx, AnnotatedString(item.title), sub(item), MapBranchKey.of(item.branch),
        status = ctx.status(item), tag = "commodore-map-row-${item.ref}",
      ) { ctx.onSelect("mem:${item.ref}") }
    }
  }
}

@Composable
private fun StatTile(ctx: PanelContext, value: Int, label: String, modifier: Modifier, pressed: Boolean = false, onClick: (() -> Unit)? = null) {
  Column(
    modifier
      .clip(RoundedCornerShape(10.dp))
      .border(1.dp, if (pressed) ctx.ui.secondaryText else ctx.ui.hairline, RoundedCornerShape(10.dp))
      .background(if (pressed) ctx.ui.selectedRowBg else Color.Transparent)
      .let { if (onClick != null) it.clickable(role = Role.Button, onClick = onClick).semantics { selected = pressed } else it }
      .padding(horizontal = 8.dp, vertical = 8.dp),
  ) {
    Text("$value", style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold), color = ctx.ui.primaryText)
    Text(label, style = MaterialTheme.typography.labelSmall, color = ctx.ui.mutedText, maxLines = 1, overflow = TextOverflow.Ellipsis)
  }
}

@Composable
private fun StatGrid(ctx: PanelContext, tiles: List<@Composable (Modifier) -> Unit>) {
  Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    tiles.chunked(3).forEach { row ->
      Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        row.forEach { tile -> tile(Modifier.weight(1f)) }
        repeat(3 - row.size) { Spacer(Modifier.weight(1f)) }
      }
    }
  }
}

@Composable
private fun StatusFilterBanner(ctx: PanelContext) {
  val filter = ctx.statusFilter ?: return
  MapPillButton(ctx.ui, "${ctx.strings.status(filter)} · ${ctx.strings.filterClear}", { ctx.onStatusFilter(null) })
}

@Composable
private fun SummaryPanel(
  ctx: PanelContext,
  name: String,
  profile: ProfileCommodoreView?,
  stats: MapSummaryStats,
  descriptionText: String,
  descriptionRev: Int,
  onAddDescription: (() -> Unit)?,
  avatar: (@Composable () -> Unit)?,
) {
  val run = profile?.run
  val model = profile?.let { it.state.model?.takeIf(String::isNotBlank) ?: it.defaults.model.takeIf(String::isNotBlank) }
  val meta = listOfNotNull(
    model,
    run?.sessionCount?.takeIf { it > 0 }?.let(ctx.strings::session),
    run?.actions?.takeIf { it > 0 }?.let(ctx.strings::handled),
  ).joinToString(" · ")
  val filter = ctx.statusFilter
  val filtered = if (filter != null) ctx.entries.filter { CommodoreMapRules.matchesStatus(it, filter, ctx.now) } else ctx.entries

  Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.testTag("commodore-map-summary")) {
    if (avatar != null) Box(Modifier.size(52.dp)) { avatar() }
    Column(Modifier.weight(1f)) {
      PanelTitle(ctx, AnnotatedString(name))
      if (meta.isNotEmpty()) Text(meta, style = MaterialTheme.typography.labelSmall, color = ctx.ui.mutedText)
    }
  }
  if (onAddDescription != null) {
    MapPillButton(ctx.ui, ctx.strings.addDescription, onAddDescription, Modifier.testTag("commodore-map-add-description"))
  }
  descriptionText.trim().lineSequence().firstOrNull()?.takeIf { it.isNotEmpty() }?.let { line ->
    // Opens the description node, so its revision and full text are reachable without tapping the canvas.
    Box(Modifier.clickable(onClickLabel = ctx.strings.descriptionLabel, role = Role.Button) { ctx.onSelect("desc") }.testTag("commodore-map-summary-desc")) {
      PanelText(ctx, AnnotatedString(line))
    }
  }
  StatGrid(
    ctx,
    listOf<@Composable (Modifier) -> Unit>(
      { m -> StatTile(ctx, stats.memory, ctx.strings.statMemory, m) },
      { m -> StatTile(ctx, stats.objectives, ctx.strings.statObjectives, m) },
      { m -> StatTile(ctx, stats.links, ctx.strings.statLinks, m) },
      { m ->
        StatTile(ctx, stats.stale, ctx.strings.statStale, m.testTag("commodore-map-stat-stale"), pressed = filter == MemoryStatusFilter.STALE) {
          ctx.onStatusFilter(if (filter == MemoryStatusFilter.STALE) null else MemoryStatusFilter.STALE)
        }
      },
      { m ->
        StatTile(ctx, stats.fresh, ctx.strings.statFresh, m.testTag("commodore-map-stat-fresh"), pressed = filter == MemoryStatusFilter.FRESH) {
          ctx.onStatusFilter(if (filter == MemoryStatusFilter.FRESH) null else MemoryStatusFilter.FRESH)
        }
      },
      { m -> StatTile(ctx, descriptionRev, ctx.strings.statRev, m) },
    ),
  )
  if (filter != null) {
    PanelSection(ctx, "${ctx.strings.status(filter)} · ${filtered.size}") {
      if (filtered.isEmpty()) {
        PanelNote(ctx, ctx.strings.filterEmpty)
      } else {
        MemoryRows(ctx, filtered) { MemoryProjection.formatDay(it.updated) }
      }
      MapPillButton(ctx.ui, ctx.strings.filterClear, { ctx.onStatusFilter(null) })
    }
  }
  PanelSection(ctx, ctx.strings.byBranch) {
    val branches = MemoryBranch.ordered(ctx.entries, includeEmptyBuiltIns = true)
    val counts = branches.associateWith { branch -> filtered.count { it.branch == branch } }
    val maxCount = maxOf(1, counts.values.maxOrNull() ?: 0)
    for (branch in branches) {
      val count = counts[branch] ?: 0
      Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
          ctx.branch(branch),
          style = MaterialTheme.typography.labelMedium,
          color = ctx.ui.secondaryText,
          maxLines = 1,
          modifier = Modifier.width(72.dp).clickable(role = Role.Button) { ctx.onSelect("mem:${branch.wireValue}") },
        )
        Box(Modifier.weight(1f).height(6.dp).clip(CircleShape).background(ctx.ui.hairline)) {
          Box(Modifier.fillMaxWidth(count.toFloat() / maxCount).height(6.dp).background(ctx.palette.branch(MapBranchKey.of(branch)), CircleShape))
        }
        Text("$count", style = MaterialTheme.typography.labelSmall, color = ctx.ui.mutedText, modifier = Modifier.widthIn(min = 20.dp))
      }
    }
  }
  PanelSection(ctx, ctx.strings.tour) {
    listOf(ctx.strings.tourHover, ctx.strings.tourSelect, ctx.strings.tourChips).forEachIndexed { index, line ->
      Text("${index + 1}. $line", style = MaterialTheme.typography.labelSmall, color = ctx.ui.secondaryText)
    }
  }
}

@Composable
private fun SearchResultsPanel(
  ctx: PanelContext,
  graph: MapGraph,
  matches: List<String>,
  activeId: String?,
  descriptionText: String,
) {
  Text("${ctx.strings.searchResults} · ${matches.size}", style = MaterialTheme.typography.labelMedium, color = ctx.ui.secondaryText)
  StatusFilterBanner(ctx)
  if (matches.isEmpty()) {
    PanelNote(ctx, ctx.strings.noMatch)
    return
  }
  val byRef = remember(ctx.entries) { ctx.entries.associateBy { it.ref } }
  Column(Modifier.testTag("commodore-map-search-results")) {
    for (id in matches) {
      val node = graph.byId[id] ?: continue
      val entry = node.ref?.let(byRef::get)
      val dotBranch = node.branch?.takeIf { it != MapBranchKey.DESCRIPTION }
      val shape = when (node.kind) {
        MapNodeKind.DESCRIPTION -> SwatchShape.DIAMOND
        MapNodeKind.OBJECTIVE -> SwatchShape.RING
        else -> SwatchShape.DOT
      }
      val sub = when {
        entry != null -> ctx.branch(entry.branch)
        node.kind == MapNodeKind.TOPIC && dotBranch != null -> ctx.branchName(dotBranch)
        node.kind == MapNodeKind.OBJECTIVE -> ctx.strings.goals
        else -> null
      }
      val excerpt = if (entry != null) {
        mapMemoryExcerpt(entry, ctx.query)?.let { (field, text) ->
          buildAnnotatedString {
            append("${ctx.memoryStrings.excerptFieldLabel(field)} · ")
            append(ctx.highlight(text))
          }
        }
      } else if ((node.kind == MapNodeKind.DESCRIPTION || node.kind == MapNodeKind.CORE) && descriptionText.isNotEmpty()) {
        MemoryProjection.textExcerpt(descriptionText, ctx.query)?.let { ctx.highlight(it) }
      } else {
        null
      }
      EntryRow(
        ctx, ctx.highlight(node.label), sub, dotBranch, shape,
        status = entry?.let(ctx::status), active = id == activeId, excerpt = excerpt,
        tag = "commodore-map-result-$id",
        isSwarm = node.kind == MapNodeKind.OBJECTIVE && ctx.isSwarmObjective(node.objectiveId),
      ) { ctx.onSelect(id) }
    }
  }
}

/** `memoryExcerpt(entry, query, { includeWhenTitleMatches: true })`. */
private fun mapMemoryExcerpt(entry: MemoryEntry, query: String): Pair<MemoryExcerptField, String>? {
  if (query.isEmpty()) return null
  val fields = listOf(
    MemoryExcerptField.SUMMARY to entry.description,
    MemoryExcerptField.WHY to entry.why,
    MemoryExcerptField.HOW to entry.how,
    MemoryExcerptField.REF to entry.ref,
  )
  for ((field, value) in fields) MemoryProjection.textExcerpt(value, query)?.let { return field to it }
  val clean = entry.description.trim()
  if (clean.isEmpty()) return null
  return MemoryExcerptField.SUMMARY to if (clean.length > 64) "${clean.take(64)}…" else clean
}

@Composable
private fun MemoryDetailPanel(ctx: PanelContext, entry: MemoryEntry, onRequestReview: (MemoryEntry) -> Unit) {
  var showAllShared by remember(entry.ref) { mutableStateOf(false) }
  val links = remember(entry, ctx.entries) { MemoryProjection.relatedLinks(entry, ctx.entries) }
  val shared = remember(entry, ctx.entries) { MemoryProjection.sharedObjectiveEntries(entry, ctx.entries, emptySet()) }
  val stale = CommodoreMapRules.isStale(entry, ctx.now)
  val fresh = CommodoreMapRules.isFresh(entry, ctx.now)
  PanelNav(
    ctx,
    listOf(
      Crumb(ctx.crumbTop, home = true),
      Crumb(ctx.branch(entry.branch), "mem:${entry.branch.wireValue}"),
      Crumb(entry.topic, "topic:${entry.branch.wireValue}:${entry.topic}"),
    ),
  )
  PanelTitle(ctx, ctx.highlight(entry.title))
  if (entry.description.isNotEmpty()) PanelText(ctx, ctx.highlight(entry.description))
  Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.horizontalScroll(rememberScrollState())) {
    Text(ctx.memoryStrings.updatedStamp(entry.updated), style = MaterialTheme.typography.labelSmall, color = ctx.ui.mutedText)
    Text(ctx.memoryStrings.verifiedStamp(entry.verified), style = MaterialTheme.typography.labelSmall, color = ctx.ui.mutedText)
    if (stale) Text("● ${ctx.memoryStrings.staleAccessibility}", style = MaterialTheme.typography.labelSmall, color = ctx.palette.stale)
    if (fresh) Text("● ${ctx.strings.detailFresh}", style = MaterialTheme.typography.labelSmall, color = ctx.palette.fresh)
  }
  MapPillButton(ctx.ui, ctx.memoryStrings.requestReviewButton, { onRequestReview(entry) }, Modifier.testTag("commodore-map-request-review"))
  if (entry.why.isNotEmpty()) PanelSection(ctx, ctx.memoryStrings.whyLabel) { PanelText(ctx, ctx.highlight(entry.why)) }
  if (entry.how.isNotEmpty()) PanelSection(ctx, ctx.memoryStrings.howLabel) { PanelText(ctx, ctx.highlight(entry.how)) }
  if (entry.sources.isNotEmpty()) {
    PanelSection(ctx, ctx.memoryStrings.sourcesLabel) {
      Column {
        for (source in entry.sources) {
          EntryRow(
            ctx,
            AnnotatedString(source.title),
            ctx.strings.goals,
            null,
            SwatchShape.RING,
            tag = "commodore-map-source-${source.objectiveId}",
            isSwarm = ctx.isSwarmObjective(source.objectiveId),
          ) {
            ctx.onSelect("obj:${source.objectiveId}")
          }
        }
      }
    }
  }
  if (links.isNotEmpty()) PanelSection(ctx, ctx.memoryStrings.linksLabel) { MemoryRows(ctx, links) { ctx.branch(it.branch) } }
  if (shared.isNotEmpty()) {
    PanelSection(ctx, "${ctx.strings.objectiveMemories} ${shared.size}") {
      MemoryRows(ctx, if (showAllShared) shared else shared.take(8)) { ctx.branch(it.branch) }
      val remaining = shared.size - 8
      if (remaining > 0) {
        MapPillButton(ctx.ui, if (showAllShared) ctx.strings.sharedLess else ctx.strings.sharedMore(remaining), { showAllShared = !showAllShared })
      }
    }
  }
  Text(ctx.highlight("commodore/memory/${entry.ref}.md"), style = MaterialTheme.typography.labelSmall, color = ctx.ui.mutedText)
}

@Composable
private fun BranchPanel(ctx: PanelContext, branch: MemoryBranch) {
  val all = ctx.entries.filter { it.branch == branch }
  val shown = ctx.statusFilter?.let { filter -> all.filter { CommodoreMapRules.matchesStatus(it, filter, ctx.now) } } ?: all
  val topics = shown.map { it.topic }.distinct().sorted()
  PanelNav(ctx, listOf(Crumb(ctx.crumbTop, home = true), Crumb(ctx.branch(branch))))
  PanelTitle(ctx, AnnotatedString(ctx.branch(branch)))
  ctx.memoryStrings.branchHint(branch)?.let { hint ->
    PanelText(ctx, AnnotatedString(hint), muted = true)
  }
  StatGrid(
    ctx,
    listOf<@Composable (Modifier) -> Unit>(
      { m -> StatTile(ctx, all.size, ctx.strings.statMemory, m) },
      { m -> StatTile(ctx, all.map { it.topic }.distinct().size, ctx.strings.statTopics, m) },
      { m -> StatTile(ctx, all.count { CommodoreMapRules.isStale(it, ctx.now) }, ctx.strings.statStale, m) },
    ),
  )
  StatusFilterBanner(ctx)
  if (topics.isEmpty()) {
    PanelNote(ctx, if (ctx.statusFilter != null) ctx.strings.filterEmpty else ctx.memoryStrings.empty)
  } else {
    for (topic in topics) {
      val inTopic = shown.filter { it.topic == topic }
      PanelSection(ctx, "$topic · ${inTopic.size}") { MemoryRows(ctx, inTopic) { MemoryProjection.formatDay(it.updated) } }
    }
  }
}

@Composable
private fun TopicPanel(ctx: PanelContext, branch: MemoryBranch, topic: String) {
  val all = ctx.entries.filter { it.branch == branch && it.topic == topic }
  val shown = ctx.statusFilter?.let { filter -> all.filter { CommodoreMapRules.matchesStatus(it, filter, ctx.now) } } ?: all
  PanelNav(ctx, listOf(Crumb(ctx.crumbTop, home = true), Crumb(ctx.branch(branch), "mem:${branch.wireValue}"), Crumb(topic)))
  PanelTitle(ctx, AnnotatedString(topic))
  StatusFilterBanner(ctx)
  PanelSection(ctx, ctx.strings.topicEntries) {
    if (shown.isEmpty()) {
      PanelNote(ctx, if (ctx.statusFilter != null) ctx.strings.filterEmpty else ctx.memoryStrings.empty)
    } else {
      MemoryRows(ctx, shown) { MemoryProjection.formatDay(it.updated) }
    }
  }
}

@Composable
private fun ObjectivePanel(ctx: PanelContext, node: MapNode, onOpenObjective: (String) -> Unit) {
  val objectiveId = node.objectiveId ?: return
  val isSwarm = ctx.isSwarmObjective(objectiveId)
  val linked = MemoryProjection.entriesForSource(objectiveId, ctx.entries)
  PanelNav(ctx, listOf(Crumb(ctx.crumbTop, home = true), Crumb(ctx.strings.goals), Crumb(node.label, isSwarm = isSwarm)))
  PanelTitle(ctx, AnnotatedString(node.label), isSwarm = isSwarm)
  PanelText(ctx, AnnotatedString(ctx.memoryStrings.sourceLead(linked.size)), muted = true)
  MapPillButton(ctx.ui, ctx.memoryStrings.openObjectiveChat, { onOpenObjective(objectiveId) }, Modifier.testTag("commodore-map-open-objective"))
  MemoryRows(ctx, linked) { ctx.branch(it.branch) }
}
