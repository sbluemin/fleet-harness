package com.dotobokuri.fleet.nativeapp.ui.home

import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.material.icons.outlined.FilterList
import androidx.compose.material.icons.outlined.CenterFocusStrong
import androidx.compose.material.icons.automirrored.outlined.HelpOutline
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.TextButton
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.text.style.TextAlign
import com.dotobokuri.fleet.nativeapp.ui.FleetChoiceRow
import com.dotobokuri.fleet.nativeapp.ui.FleetIconButton
import com.dotobokuri.fleet.nativeapp.ui.FleetMenuButton
import com.dotobokuri.fleet.nativeapp.ui.FleetMenuItem
import com.dotobokuri.fleet.nativeapp.ui.FleetShape
import com.dotobokuri.fleet.nativeapp.ui.FleetSheet
import com.dotobokuri.fleet.nativeapp.ui.FleetSpace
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
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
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
              CommodoreDetailDescription(editor, korean, canEdit = false, onSave = {})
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
      .fillMaxWidth()
      .height(height)
      .testTag("commodore-map-state"),
    contentAlignment = Alignment.Center,
  ) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(24.dp)) {
      Text(text, style = MaterialTheme.typography.bodyLarge, color = ui.secondaryText, textAlign = TextAlign.Center)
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
  onRequest: (OwnerConversationRequest) -> Unit,
) {
  val descriptionText = profile?.state?.descriptionText.orEmpty()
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
  var filterOpen by remember(commodore.id) { mutableStateOf(false) }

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

  BackHandler(enabled = editor.editing || selectedId != null || searching || searchOpen) {
    when {
      editor.editing -> editor.editing = false
      selectedId != null -> closePanel()
      else -> {
        clearSearch()
        searchOpen = false
      }
    }
  }

  val density = LocalDensity.current
  val mapObjectiveIds = remember(fullGraph) {
    fullGraph.nodes.mapNotNull { it.objectiveId }
  }
  val objectiveModes = com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveModesSnapshot(mapObjectiveIds)
  Box(
    Modifier
      .fillMaxWidth()
      .height(stageHeight)
      .clip(RectangleShape)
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
        .padding(horizontal = 4.dp)
        .onSizeChanged { size ->
          orbit.setInsets(MapInsets(top = size.height / density.density + 8f, right = 24f, bottom = 48f, left = 24f))
        },
      verticalAlignment = Alignment.CenterVertically,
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
      Spacer(Modifier.weight(1f))
      FleetIconButton(Icons.Outlined.FilterList, strings.filterTitle, { filterOpen = true }, Modifier.testTag("commodore-map-filter"))
      FleetMenuButton(strings.menu, Modifier.testTag("commodore-map-menu")) { dismiss ->
        FleetMenuItem(Icons.Outlined.CenterFocusStrong, strings.fit) {
          dismiss()
          orbit.fit()
        }
        FleetMenuItem(Icons.AutoMirrored.Outlined.HelpOutline, strings.legendTitle) {
          dismiss()
          legendOpen = true
        }
      }
    }
    val notice = when {
      searching && searchMatches.isEmpty() -> strings.noMatch
      statusFilter != null && visibleMemoryCount == 0 -> strings.filterEmpty
      isEmpty -> strings.empty
      else -> null
    }
    val hasFilter = statusFilter != null || picks.isNotEmpty()
    if (notice != null || hasFilter) {
      Row(
        Modifier.align(Alignment.BottomCenter).fillMaxWidth().padding(horizontal = FleetSpace.Page),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center,
      ) {
        if (notice != null) {
          Text(
            notice,
            Modifier.weight(1f, fill = false).semantics { liveRegion = LiveRegionMode.Polite }.testTag("commodore-map-notice"),
            style = MaterialTheme.typography.bodySmall, color = ui.secondaryText,
          )
        }
        if (hasFilter) {
          TextButton({ picks = emptySet(); statusFilter = null }, Modifier.testTag("commodore-map-filter-clear")) {
            Text(strings.filterClear)
          }
        }
      }
    }
  }

  if (legendOpen) MapLegendSheet(ui, palette, strings) { legendOpen = false }
  if (filterOpen) {
    FleetSheet(strings.filterTitle, { filterOpen = false }) {
      MapFilterRow(strings.statStale, stats.stale, SwatchShape.STALE, palette.stale, statusFilter == MemoryStatusFilter.STALE) {
        statusFilter = if (statusFilter == MemoryStatusFilter.STALE) null else MemoryStatusFilter.STALE
      }
      MapFilterRow(strings.statFresh, stats.fresh, SwatchShape.FRESH, palette.fresh, statusFilter == MemoryStatusFilter.FRESH) {
        statusFilter = if (statusFilter == MemoryStatusFilter.FRESH) null else MemoryStatusFilter.FRESH
      }
      HorizontalDivider(Modifier.padding(horizontal = FleetSpace.Page, vertical = 8.dp), color = ui.hairline)
      for (key in fullGraph.memoryBranches.map(MapBranchKey::of) + MapBranchKey.DESCRIPTION) {
        val chip = MapChipKey.Branch(key)
        val shape = if (key == MapBranchKey.DESCRIPTION) SwatchShape.DIAMOND else SwatchShape.DOT
        MapFilterRow(branchName(key), chipCounts[key] ?: 0, shape, palette.branch(key), chip in picks, "commodore-map-chip-${key.wireKey}") {
          picks = picks.toggle(chip)
        }
      }
      MapFilterRow(strings.goals, stats.objectives, SwatchShape.RING, palette.objective, MapChipKey.Objective in picks, "commodore-map-chip-objective") {
        picks = picks.toggle(MapChipKey.Objective)
      }
      MapFilterRow(strings.chipLink, stats.links, SwatchShape.LINE, palette.link, MapChipKey.Link in picks, "commodore-map-chip-link") {
        picks = picks.toggle(MapChipKey.Link)
      }
    }
  }

  if (inlineError != null) {
    Text(
      inlineError,
      style = MaterialTheme.typography.bodySmall,
      color = ui.statusError,
      modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp).testTag("commodore-map-inline-error"),
    )
  }

  val panelScroll = rememberScrollState()
  LaunchedEffect(panelNode?.id, searching, statusFilter, editor.editing) { panelScroll.scrollTo(0) }
  Box(Modifier.weight(1f).fillMaxWidth().testTag("commodore-map-panel")) {
    Column(
      Modifier.verticalScroll(panelScroll).padding(start = FleetSpace.Page, end = FleetSpace.Page, top = 12.dp, bottom = 18.dp),
      verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
      val ctx = PanelContext(
        strings = strings, memoryStrings = memoryStrings, ui = ui, palette = palette, branchName = branchName,
        entries = entries, now = now, query = query.trim(), statusFilter = statusFilter,
        onStatusFilter = { statusFilter = it }, onSelect = ::selectFromPanel, onClose = ::closePanel,
        crumbTop = if (searching) strings.searchBack(searchMatches.size) else name,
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
          CommodoreDetailDescription(editor, strings.korean, canEdit, onSave)
        }
        panelNode != null && panelNode.kind == MapNodeKind.OBJECTIVE && nodeObjective != null -> ObjectivePanel(
          ctx, panelNode,
          onOpenObjective = { onRequest(OwnerConversationRequest(objectiveId = it)) },
        )
        searching && panelNode == null -> SearchResultsPanel(ctx, graph, searchMatches, resolvedActiveSearchId, descriptionText)
        else -> SummaryPanel(
          ctx, stats = stats, descriptionText = descriptionText,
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

// ---------------------------------------------------------------------------------------------------
// Stage controls
// ---------------------------------------------------------------------------------------------------

@Composable
private fun MapFilterRow(
  label: String,
  count: Int,
  shape: SwatchShape,
  color: Color,
  isPicked: Boolean,
  tag: String? = null,
  onClick: () -> Unit,
) {
  FleetChoiceRow(
    title = "$label · $count",
    isSelected = isPicked,
    role = Role.Checkbox,
    onClick = onClick,
    modifier = if (tag != null) Modifier.testTag(tag) else Modifier,
    leading = { Box(Modifier.width(22.dp), contentAlignment = Alignment.Center) { MapSwatch(shape, color) } },
  )
}

internal enum class SwatchShape { DOT, DIAMOND, RING, LINE, DASH, FRESH, STALE }

@Composable
private fun MapSwatch(shape: SwatchShape, color: Color) {
  when (shape) {
    SwatchShape.DOT -> Box(Modifier.size(9.dp).background(color, CircleShape))
    SwatchShape.DIAMOND -> Box(Modifier.padding(horizontal = 1.dp).size(7.dp).rotate(45f).background(color, RoundedCornerShape(1.5.dp)))
    SwatchShape.RING -> Box(Modifier.size(9.dp).border(1.5.dp, color, CircleShape))
    SwatchShape.LINE -> Box(Modifier.width(14.dp).height(2.dp).background(color, RoundedCornerShape(1.dp)))
    SwatchShape.DASH -> Canvas(Modifier.width(14.dp).height(2.dp)) {
      drawLine(
        color, Offset(0f, size.height / 2), Offset(size.width, size.height / 2), 2.dp.toPx(),
        pathEffect = PathEffect.dashPathEffect(floatArrayOf(3.dp.toPx(), 2.dp.toPx())),
      )
    }
    SwatchShape.FRESH -> Box(Modifier.size(9.dp).border(1.5.dp, color, CircleShape))
    SwatchShape.STALE -> Canvas(Modifier.size(9.dp)) {
      drawCircle(color, radius = size.minDimension / 2 - 0.7.dp.toPx(), style = Stroke(1.4.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(2.dp.toPx(), 1.6.dp.toPx()))))
    }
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
    FleetIconButton(Icons.Outlined.Search, strings.search, onOpen, Modifier.testTag("commodore-map-search-open"))
    return
  }
  LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }
  Surface(
    shape = CircleShape,
    color = ui.floatingSurface.copy(alpha = 0.9f),
    border = BorderStroke(1.dp, ui.hairline),
    modifier = Modifier.heightIn(min = 44.dp).widthIn(max = 260.dp),
  ) {
    Row(Modifier.padding(start = 12.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
      Icon(Icons.Outlined.Search, contentDescription = null, tint = ui.secondaryText, modifier = Modifier.size(20.dp))
      Box(Modifier.width(128.dp)) {
        if (query.isEmpty()) Text(strings.search, style = MaterialTheme.typography.bodySmall, color = ui.secondaryText, maxLines = 1, overflow = TextOverflow.Clip)
        BasicTextField(
          value = query,
          onValueChange = onQuery,
          singleLine = true,
          textStyle = MaterialTheme.typography.bodySmall.copy(color = ui.primaryText),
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
        Text(strings.matches(matchCount), style = MaterialTheme.typography.bodySmall, color = ui.secondaryText, maxLines = 1, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
      }
      if (query.isNotEmpty()) {
        FleetIconButton(Icons.Outlined.Close, strings.clearSearch, {
          onClear()
          runCatching { focus.requestFocus() }
        }, Modifier.size(40.dp))
      }
    }
  }
}

@Composable
private fun MapLegendSheet(ui: HomePalette, palette: CommodoreMapPalette, strings: CommodoreMapStrings, onDismiss: () -> Unit) {
  val rows = listOf(
    Triple(SwatchShape.DOT, palette.core, strings.legendCore),
    Triple(SwatchShape.DIAMOND, palette.core, strings.legendDescription),
    Triple(SwatchShape.DOT, palette.lessons, strings.legendEntry),
    Triple(SwatchShape.RING, palette.objective, strings.legendObjective),
    Triple(SwatchShape.LINE, palette.link, strings.legendLink),
    Triple(SwatchShape.DASH, ui.secondaryText, strings.legendShared),
    Triple(SwatchShape.FRESH, palette.fresh, strings.legendFresh),
    Triple(SwatchShape.STALE, palette.stale, strings.legendStale),
  )
  FleetSheet(strings.legendTitle, onDismiss, Modifier.testTag("commodore-map-legend")) {
    rows.forEach { (shape, color, text) ->
      Row(
        Modifier.fillMaxWidth().heightIn(min = 44.dp).padding(horizontal = FleetSpace.Page, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        Box(Modifier.width(22.dp), contentAlignment = Alignment.Center) { MapSwatch(shape, color) }
        Text(text, style = MaterialTheme.typography.bodyLarge, color = ui.primaryText)
      }
    }
  }
}

@Composable
private fun MapPillButton(ui: HomePalette, text: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
  Text(
    text,
    modifier
      .clip(CircleShape)
      .background(ui.subtleSurface)
      .clickable(role = Role.Button, onClick = onClick)
      .heightIn(min = 48.dp)
      .wrapContentHeight()
      .padding(horizontal = 20.dp),
    style = MaterialTheme.typography.bodyMedium, color = ui.primaryText,
  )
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
) {
  fun branch(memory: MemoryBranch) = branchName(MapBranchKey.of(memory))
  fun status(entry: MemoryEntry) = CommodoreMapRules.rowStatus(entry, statusFilter, now)
}

private class Crumb(
  val label: String,
  val target: String? = null,
  val home: Boolean = false,
)

@Composable
private fun PanelNav(ctx: PanelContext, trail: List<Crumb>) {
  Row(verticalAlignment = Alignment.CenterVertically) {
    Row(Modifier.weight(1f).horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
      trail.forEachIndexed { index, crumb ->
        if (index > 0) Text(" / ", style = MaterialTheme.typography.bodySmall, color = ctx.ui.secondaryText)
        val clickable = crumb.home || crumb.target != null
        Text(
          text = crumb.label,
          style = MaterialTheme.typography.bodySmall,
          color = if (clickable) ctx.ui.secondaryText else ctx.ui.secondaryText,
          maxLines = 1,
          modifier = if (clickable) {
            Modifier.heightIn(min = 48.dp).wrapContentHeight().clickable(role = Role.Button) { if (crumb.home) ctx.onClose() else ctx.onSelect(crumb.target!!) }
          } else {
            Modifier
          },
        )
      }
    }
    Box(
      Modifier
        .size(48.dp)
        .clip(CircleShape)
        .clickable(onClickLabel = ctx.strings.closePanel, role = Role.Button, onClick = ctx.onClose)
        .semantics { contentDescription = ctx.strings.closePanel }
        .testTag("commodore-map-panel-close"),
      contentAlignment = Alignment.Center,
    ) {
      Icon(Icons.Outlined.Close, contentDescription = null, tint = ctx.ui.secondaryText, modifier = Modifier.size(20.dp))
    }
  }
}

@Composable
private fun PanelTitle(ctx: PanelContext, text: AnnotatedString) {
  Text(
    text = text,
    style = MaterialTheme.typography.titleMedium,
    color = ctx.ui.primaryText,
    modifier = Modifier.semantics { heading() },
  )
}

@Composable
private fun PanelSection(ctx: PanelContext, title: String?, content: @Composable () -> Unit) {
  Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    if (title != null) Text(title, style = MaterialTheme.typography.bodySmall, color = ctx.ui.secondaryText)
    content()
  }
}

@Composable
private fun PanelText(ctx: PanelContext, text: AnnotatedString, muted: Boolean = false) {
  Text(text, style = MaterialTheme.typography.bodyLarge, color = if (muted) ctx.ui.secondaryText else ctx.ui.primaryText)
}

@Composable
private fun PanelNote(ctx: PanelContext, text: String) {
  Text(text, style = MaterialTheme.typography.bodySmall, color = ctx.ui.secondaryText)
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
    else -> ctx.ui.secondaryText
  }
  Box(Modifier.width(12.dp), contentAlignment = Alignment.Center) { MapSwatch(shape, color) }
}

@Composable
private fun RowBadge(ctx: PanelContext, status: MemoryStatusFilter?) {
  if (status == null) return
  Text(ctx.strings.status(status), style = MaterialTheme.typography.bodySmall, color = ctx.ui.secondaryText, maxLines = 1)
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
  onOpen: () -> Unit,
) {
  Column(
    Modifier
      .fillMaxWidth()
      .clip(FleetShape.Card)
      .background(if (active) ctx.ui.selectedRowBg else Color.Transparent)
      .clickable(role = Role.Button, onClick = onOpen)
      .let { if (tag != null) it.testTag(tag) else it }
      .heightIn(min = 48.dp)
      .padding(vertical = 8.dp),
    verticalArrangement = Arrangement.Center,
  ) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      NodeDot(ctx, branch, shape)
      Text(
        text = title,
        style = MaterialTheme.typography.bodyLarge,
        color = ctx.ui.primaryText,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.weight(1f, fill = false),
      )
      RowBadge(ctx, status)
      Spacer(Modifier.weight(1f, fill = true).widthIn(min = 0.dp))
      if (!sub.isNullOrEmpty()) Text(sub, style = MaterialTheme.typography.bodySmall, color = ctx.ui.secondaryText, maxLines = 1)
    }
    if (excerpt != null) {
      Text(excerpt, style = MaterialTheme.typography.bodySmall, color = ctx.ui.secondaryText, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 20.dp, top = 2.dp))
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
private fun StatusFilterBanner(ctx: PanelContext) {
  val filter = ctx.statusFilter ?: return
  MapPillButton(ctx.ui, "${ctx.strings.status(filter)} · ${ctx.strings.filterClear}", { ctx.onStatusFilter(null) })
}

/** What the map holds. The page title already names the commodore. */
@Composable
private fun SummaryPanel(
  ctx: PanelContext,
  stats: MapSummaryStats,
  descriptionText: String,
  onAddDescription: (() -> Unit)?,
) {
  val filter = ctx.statusFilter
  val filtered = if (filter != null) ctx.entries.filter { CommodoreMapRules.matchesStatus(it, filter, ctx.now) } else ctx.entries

  if (onAddDescription != null) {
    MapPillButton(ctx.ui, ctx.strings.addDescription, onAddDescription, Modifier.testTag("commodore-map-add-description"))
  }
  descriptionText.trim().lineSequence().firstOrNull()?.takeIf { it.isNotEmpty() }?.let { line ->
    // Opens the description node, so its full text is reachable without tapping the canvas.
    Box(Modifier.clickable(onClickLabel = ctx.strings.descriptionLabel, role = Role.Button) { ctx.onSelect("desc") }.testTag("commodore-map-summary-desc")) {
      PanelText(ctx, AnnotatedString(line))
    }
  }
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
  PanelSection(ctx, ctx.strings.totals(stats.memory, stats.objectives, stats.links)) {
    val branches = MemoryBranch.ordered(ctx.entries, includeEmptyBuiltIns = true)
    val counts = branches.associateWith { branch -> filtered.count { it.branch == branch } }
    val maxCount = maxOf(1, counts.values.maxOrNull() ?: 0)
    for (branch in branches) {
      val count = counts[branch] ?: 0
      Row(
        Modifier
          .fillMaxWidth()
          .clip(FleetShape.Card)
          .clickable(role = Role.Button) { ctx.onSelect("mem:${branch.wireValue}") }
          .heightIn(min = 48.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        Text(
          ctx.branch(branch),
          style = MaterialTheme.typography.bodyLarge,
          color = ctx.ui.primaryText,
          maxLines = 1,
          modifier = Modifier.widthIn(min = 88.dp),
        )
        Box(Modifier.weight(1f).height(6.dp).clip(CircleShape).background(ctx.ui.hairline)) {
          Box(Modifier.fillMaxWidth(count.toFloat() / maxCount).height(6.dp).background(ctx.palette.branch(MapBranchKey.of(branch)), CircleShape))
        }
        Text("$count", style = MaterialTheme.typography.bodySmall, color = ctx.ui.secondaryText, modifier = Modifier.widthIn(min = 20.dp))
      }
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
  Text("${ctx.strings.searchResults} · ${matches.size}", style = MaterialTheme.typography.bodySmall, color = ctx.ui.secondaryText)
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
    Text(ctx.memoryStrings.updatedStamp(entry.updated), style = MaterialTheme.typography.bodySmall, color = ctx.ui.secondaryText)
    Text(ctx.memoryStrings.verifiedStamp(entry.verified), style = MaterialTheme.typography.bodySmall, color = ctx.ui.secondaryText)
    if (stale) Text("${ctx.memoryStrings.staleAccessibility}", style = MaterialTheme.typography.bodySmall, color = ctx.ui.secondaryText)
    if (fresh) Text("${ctx.strings.detailFresh}", style = MaterialTheme.typography.bodySmall, color = ctx.ui.secondaryText)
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
  Text(ctx.highlight("commodore/memory/${entry.ref}.md"), style = MaterialTheme.typography.bodySmall, color = ctx.ui.secondaryText)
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
  val linked = MemoryProjection.entriesForSource(objectiveId, ctx.entries)
  PanelNav(ctx, listOf(Crumb(ctx.crumbTop, home = true), Crumb(ctx.strings.goals), Crumb(node.label)))
  PanelTitle(ctx, AnnotatedString(node.label))
  PanelText(ctx, AnnotatedString(ctx.memoryStrings.sourceLead(linked.size)), muted = true)
  MapPillButton(ctx.ui, ctx.memoryStrings.openObjectiveChat, { onOpenObjective(objectiveId) }, Modifier.testTag("commodore-map-open-objective"))
  MemoryRows(ctx, linked) { ctx.branch(it.branch) }
}
