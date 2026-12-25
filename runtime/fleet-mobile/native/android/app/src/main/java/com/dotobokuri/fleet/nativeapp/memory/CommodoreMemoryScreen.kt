package com.dotobokuri.fleet.nativeapp.memory

import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.stateDescription
import com.dotobokuri.fleet.nativeapp.ui.FleetGroup
import com.dotobokuri.fleet.nativeapp.ui.FleetGroupDivider
import com.dotobokuri.fleet.nativeapp.ui.FleetGroupNote
import com.dotobokuri.fleet.nativeapp.ui.FleetGroupRow
import com.dotobokuri.fleet.nativeapp.ui.FleetSectionLabel
import com.dotobokuri.fleet.nativeapp.ui.FleetShape
import com.dotobokuri.fleet.nativeapp.ui.FleetSheet
import com.dotobokuri.fleet.nativeapp.ui.FleetSheetAction
import com.dotobokuri.fleet.nativeapp.ui.FleetSpace
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.ChatBubbleOutline
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle

private val HighlightYellow = Color(0x52FACC15)

/**
 * Native Android Commodore Memory browser and detail screen.
 * External host provides close chrome and sheet/navigation container.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CommodoreMemoryScreen(
  session: ConsoleSessionHandle,
  commodoreId: String,
  modifier: Modifier = Modifier,
  onOpenObjective: ((String) -> Unit)? = null,
  onRequestReview: ((String) -> Unit)? = null,
  /** Stands above the memory list in one scroll (the detail screen's description). Hidden while an entry is open. */
  header: (@Composable () -> Unit)? = null,
  strings: MemoryStrings = MemoryStrings.current(),
) {
  val controller = remember(session.sessionKey, commodoreId, strings.isKorean) {
    CommodoreMemoryController(session = session, commodoreId = commodoreId, strings = strings)
  }

  DisposableEffect(controller) {
    controller.start()
    onDispose { controller.dispose() }
  }

  val state by controller.state.collectAsState()

  BackHandler(enabled = state.selectedSource != null || state.currentEntry != null) {
    if (state.selectedSource != null) controller.selectSource(null) else controller.popTrail()
  }

  Box(
    modifier = modifier
      .fillMaxSize()
      .background(MaterialTheme.colorScheme.background),
  ) {
    val phaseHeader: @Composable (@Composable () -> Unit) -> Unit = { body ->
      if (header == null) {
        body()
      } else {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
          Box(Modifier.padding(horizontal = FleetSpace.Page, vertical = 12.dp)) { header() }
          body()
        }
      }
    }
    when (val phase = state.phase) {
      MemoryPhase.Loading -> phaseHeader { MemoryLoadingState(strings) }
      is MemoryPhase.Blocked -> phaseHeader { MemoryBlockedState(phase.reason, strings) }
      is MemoryPhase.Failed -> phaseHeader {
        MemoryFailedState(
          message = phase.message,
          strings = strings,
          onRetry = { controller.refresh(quiet = false) },
        )
      }
      MemoryPhase.Loaded -> {
        val currentEntry = state.currentEntry
        if (currentEntry != null) {
          MemoryEntryDetailContent(
            entry = currentEntry,
            allEntries = state.entries,
            query = state.query,
            previousTitle = state.previousEntryTitle,
            strings = strings,
            onBack = controller::popTrail,
            onBackToRoot = controller::clearTrail,
            onSelectEntry = controller::openEntry,
            onSelectSource = controller::selectSource,
            onRequestReview = onRequestReview?.let { handler ->
              { entry -> handler(strings.reviewDraft(entry)) }
            },
          )
        } else {
          MemoryTreeContent(
            state = state,
            strings = strings,
            header = header,
            onRefresh = { controller.refresh(quiet = true) },
            onQueryChange = controller::updateQuery,
            onToggleStatusFilter = controller::toggleStatusFilter,
            onToggleBranch = controller::toggleBranch,
            onOpenEntry = controller::openEntry,
          )
        }
      }
    }
  }

  val selectedSource = state.selectedSource
  if (selectedSource != null) {
    val sourceEntries = remember(selectedSource.objectiveId, state.entries) {
      MemoryProjection.entriesForSource(selectedSource.objectiveId, state.entries)
    }
    FleetSheet(selectedSource.title, { controller.selectSource(null) }) {
      MemorySourceSheetContent(
        source = selectedSource,
        entries = sourceEntries,
        onOpenObjective = onOpenObjective,
        strings = strings,
        onSelectEntry = { ref ->
          controller.selectSource(null)
          controller.openEntry(ref)
        },
      )
    }
  }
}

@Composable
private fun MemoryLoadingState(strings: MemoryStrings) {
  Column(
    modifier = Modifier
      .fillMaxSize()
      .padding(24.dp),
    verticalArrangement = Arrangement.Center,
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    CircularProgressIndicator(modifier = Modifier.size(28.dp), strokeWidth = 2.5.dp)
    Spacer(modifier = Modifier.height(12.dp))
    Text(
      text = strings.loading,
      style = MaterialTheme.typography.bodyMedium,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
  }
}

@Composable
private fun MemoryBlockedState(reason: MemoryBlockReason, strings: MemoryStrings) {
  MemoryMessage(strings.blockedTitle(reason), strings.blockedBody(reason))
}

@Composable
private fun MemoryFailedState(
  message: String,
  strings: MemoryStrings,
  onRetry: () -> Unit,
) {
  MemoryMessage(message) { TextButton(onClick = onRetry) { Text(strings.retry) } }
}

@Composable
private fun MemoryMessage(title: String, body: String? = null, action: (@Composable () -> Unit)? = null) {
  val tokens = LocalFleetTokens.current
  Column(
    modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 32.dp),
    verticalArrangement = Arrangement.spacedBy(8.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    Text(title, style = MaterialTheme.typography.bodyLarge, color = tokens.textPrimary, textAlign = TextAlign.Center)
    if (body != null) {
      Text(body, style = MaterialTheme.typography.bodySmall, color = tokens.textSecondary, textAlign = TextAlign.Center)
    }
    action?.invoke()
  }
}

@Composable
private fun MemoryTreeContent(
  state: CommodoreMemoryUiState,
  strings: MemoryStrings,
  header: (@Composable () -> Unit)?,
  onRefresh: () -> Unit,
  onQueryChange: (String) -> Unit,
  onToggleStatusFilter: (MemoryStatusFilter?) -> Unit,
  onToggleBranch: (MemoryBranch) -> Unit,
  onOpenEntry: (String) -> Unit,
) {
  val nowMs = remember(state.entries, state.query, state.statusFilter) { System.currentTimeMillis() }
  val staleCount = remember(state.entries, nowMs) {
    state.entries.count { MemoryProjection.isStale(it, nowMs) }
  }
  val freshCount = remember(state.entries, nowMs) {
    state.entries.count { MemoryProjection.isFresh(it, nowMs) }
  }
  val branchGroups = remember(state.entries, state.query, state.statusFilter, nowMs) {
    MemoryProjection.groupBranches(
      entries = state.entries,
      query = state.query,
      statusFilter = state.statusFilter,
      nowMs = nowMs,
    )
  }

  if (state.entries.isEmpty()) {
    // Without a header the empty state stays centered; with one, both scroll together.
    Column(
      Modifier.fillMaxSize().then(if (header != null) Modifier.verticalScroll(rememberScrollState()) else Modifier),
      verticalArrangement = if (header == null) Arrangement.Center else Arrangement.Top,
    ) {
      if (header != null) Box(Modifier.padding(horizontal = FleetSpace.Page, vertical = 12.dp)) { header() }
      Text(
        strings.empty, Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 32.dp),
        style = MaterialTheme.typography.bodySmall, color = LocalFleetTokens.current.textSecondary, textAlign = TextAlign.Center,
      )
    }
    return
  }

  LazyColumn(
    modifier = Modifier.fillMaxSize(),
    contentPadding = PaddingValues(horizontal = FleetSpace.Page, vertical = 12.dp),
    verticalArrangement = Arrangement.spacedBy(16.dp),
  ) {
    if (header != null) {
      item(key = "owner-header") { header() }
    }
    if (state.inlineError != null) {
      item(key = "inline-error") {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
          Text(
            state.inlineError, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall,
            color = LocalFleetTokens.current.coralInk,
          )
          TextButton(onClick = onRefresh) { Text(strings.retry) }
        }
      }
    }

    item(key = "search") {
      OutlinedTextField(
        value = state.query,
        onValueChange = onQueryChange,
        modifier = Modifier.fillMaxWidth(),
        singleLine = true,
        shape = CircleShape,
        colors = OutlinedTextFieldDefaults.colors(
          unfocusedContainerColor = LocalFleetTokens.current.surfaceCapsule,
          focusedContainerColor = LocalFleetTokens.current.surfaceCapsule,
          unfocusedBorderColor = LocalFleetTokens.current.surfaceCapsuleRim,
          focusedBorderColor = LocalFleetTokens.current.surfaceCapsuleRim,
        ),
        placeholder = { Text(strings.searchPlaceholder) },
        leadingIcon = {
          Icon(
            imageVector = Icons.Rounded.Search,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        },
        trailingIcon = if (state.query.isNotEmpty()) {
          {
            IconButton(onClick = { onQueryChange("") }) {
              Icon(imageVector = Icons.Rounded.Close, contentDescription = strings.clearSearch)
            }
          }
        } else {
          null
        },
      )
    }

    if (staleCount > 0 || freshCount > 0) {
      item(key = "filters") {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState()),
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          FilterChip(
            selected = state.statusFilter == null,
            onClick = { onToggleStatusFilter(null) },
            label = { Text(strings.filterAll) },
          )
          if (staleCount > 0) {
            FilterChip(
              selected = state.statusFilter == MemoryStatusFilter.STALE,
              onClick = { onToggleStatusFilter(MemoryStatusFilter.STALE) },
              label = { Text(strings.filterStale) },
            )
          }
          if (freshCount > 0) {
            FilterChip(
              selected = state.statusFilter == MemoryStatusFilter.FRESH,
              onClick = { onToggleStatusFilter(MemoryStatusFilter.FRESH) },
              label = { Text(strings.filterFresh) },
            )
          }
        }
      }
    }

    if (branchGroups.isEmpty()) {
      item(key = "no-match") {
        Text(
          text = strings.noMatch,
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          textAlign = TextAlign.Center,
          modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 28.dp),
        )
      }
    } else {
      items(branchGroups, key = { it.branch.wireValue }) { group ->
        MemoryBranchSection(
          group = group,
          expanded = state.isBranchOpen(group.branch),
          query = state.query,
          nowMs = nowMs,
          strings = strings,
          onToggle = { onToggleBranch(group.branch) },
          onOpenEntry = onOpenEntry,
        )
      }
    }
  }
}

@Composable
private fun MemoryBranchSection(
  group: MemoryBranchGroup,
  expanded: Boolean,
  query: String,
  nowMs: Long,
  strings: MemoryStrings,
  onToggle: () -> Unit,
  onOpenEntry: (String) -> Unit,
) {
  val rotation by animateFloatAsState(
    targetValue = if (expanded) 90f else 0f,
    label = "branch-chevron",
  )

  val tokens = LocalFleetTokens.current
  Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .clip(FleetShape.Card)
        .clickable(role = Role.Button, onClick = onToggle)
        .semantics { strings.branchHint(group.branch)?.let { stateDescription = it } }
        .heightIn(min = 48.dp)
        .padding(horizontal = 16.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Text(
        strings.branchLabel(group.branch), Modifier.weight(1f),
        style = MaterialTheme.typography.bodyLarge, color = tokens.textPrimary,
      )
      Text(group.count.toString(), style = MaterialTheme.typography.bodySmall, color = tokens.textSecondary)
      Icon(
        Icons.AutoMirrored.Rounded.KeyboardArrowRight, null,
        Modifier.size(20.dp).rotate(rotation), tint = tokens.textSecondary,
      )
    }

    if (expanded) {
      group.topics.forEach { topicGroup ->
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          if (topicGroup.topic.isNotEmpty()) {
            Text(
              highlightedAnnotatedString(topicGroup.topic, query), Modifier.padding(horizontal = 16.dp),
              style = MaterialTheme.typography.bodySmall, color = tokens.textSecondary,
            )
          }
          FleetGroup {
            topicGroup.entries.forEachIndexed { index, entry ->
              if (index > 0) FleetGroupDivider()
              MemoryEntryRow(
                entry = entry,
                query = query,
                stale = MemoryProjection.isStale(entry, nowMs),
                strings = strings,
                onClick = { onOpenEntry(entry.ref) },
              )
            }
          }
        }
      }
    }
  }
}

/** A title, the line that matched or describes it, and a word when it is due for a check. */
@Composable
private fun MemoryEntryRow(
  entry: MemoryEntry,
  query: String,
  stale: Boolean,
  strings: MemoryStrings,
  onClick: () -> Unit,
) {
  val excerpt = remember(entry, query) { MemoryProjection.rowExcerpt(entry, query) }
  val second = if (excerpt != null) {
    buildAnnotatedString {
      append("${strings.excerptFieldLabel(excerpt.field)} · ")
      append(highlightedAnnotatedString(excerpt.text, query))
    }
  } else {
    highlightedAnnotatedString(entry.description, query)
  }
  MemoryRow(highlightedAnnotatedString(entry.title, query), second, if (stale) strings.dueForCheck else null, onClick)
}

@Composable
private fun MemoryRow(title: AnnotatedString, second: AnnotatedString, mark: String?, onClick: () -> Unit) {
  val tokens = LocalFleetTokens.current
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .clickable(role = Role.Button, onClick = onClick)
      .heightIn(min = 54.dp)
      .padding(horizontal = 16.dp, vertical = 8.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Column(Modifier.weight(1f)) {
      Text(title, style = MaterialTheme.typography.bodyLarge, color = tokens.textPrimary, maxLines = 2, overflow = TextOverflow.Ellipsis)
      if (second.isNotEmpty()) {
        Text(second, style = MaterialTheme.typography.bodySmall, color = tokens.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
      }
    }
    if (mark != null) Text(mark, style = MaterialTheme.typography.bodySmall, color = tokens.textSecondary)
    Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, null, Modifier.size(20.dp), tint = tokens.textSecondary)
  }
}

@Composable
private fun MemoryEntryDetailContent(
  entry: MemoryEntry,
  allEntries: List<MemoryEntry>,
  query: String,
  previousTitle: String?,
  strings: MemoryStrings,
  onBack: () -> Unit,
  onBackToRoot: () -> Unit,
  onSelectEntry: (String) -> Unit,
  onSelectSource: (MemorySource) -> Unit,
  onRequestReview: ((MemoryEntry) -> Unit)?,
) {
  var showAllShared by remember(entry.ref) { mutableStateOf(false) }
  val sharedInitialLimit = 8

  val nowMs = remember(entry.ref, allEntries) { System.currentTimeMillis() }
  val stale = MemoryProjection.isStale(entry, nowMs)
  val links = remember(entry, allEntries) { MemoryProjection.relatedLinks(entry, allEntries) }
  val shared = remember(entry, allEntries, links) {
    val linkedRefs = links.mapTo(HashSet()) { it.ref }
    MemoryProjection.sharedObjectiveEntries(entry, allEntries, excludingRefs = linkedRefs)
  }
  val visibleShared = if (showAllShared) shared else shared.take(sharedInitialLimit)
  val remainingShared = (shared.size - sharedInitialLimit).coerceAtLeast(0)

  val scrollState = rememberScrollState()
  LaunchedEffect(entry.ref) {
    scrollState.scrollTo(0)
  }

  Column(
    modifier = Modifier
      .fillMaxSize()
      .verticalScroll(scrollState)
      .padding(horizontal = FleetSpace.Page, vertical = 12.dp),
    verticalArrangement = Arrangement.spacedBy(24.dp),
  ) {
    // Inline trail back control (never replaces host close button)
    Row(
      modifier = Modifier.fillMaxWidth(),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Row(
        modifier = Modifier
          .offset(x = (-8).dp)
          .clip(CircleShape)
          .clickable(role = Role.Button, onClick = onBack)
          .heightIn(min = 48.dp)
          .padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Icon(
          imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
          contentDescription = strings.backLabel,
          modifier = Modifier.size(18.dp),
          tint = MaterialTheme.colorScheme.onSurface,
        )
        Spacer(modifier = Modifier.width(6.dp))
        Text(
          text = previousTitle ?: strings.title,
          style = MaterialTheme.typography.labelLarge,
          color = MaterialTheme.colorScheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
      Spacer(modifier = Modifier.weight(1f))
      if (previousTitle != null) {
        TextButton(onClick = onBackToRoot) {
          Text(strings.title, style = MaterialTheme.typography.bodySmall)
        }
      }
    }

    // Breadcrumb
    val crumbs = buildList {
      add(strings.title)
      add(strings.branchLabel(entry.branch))
      if (entry.topic.isNotEmpty()) add(entry.topic)
    }.joinToString(" / ")
    Text(
      text = crumbs,
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )

    // Title, description, stamps
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
      Text(
        text = highlightedAnnotatedString(entry.title, query),
        style = MaterialTheme.typography.titleLarge,
      )
      if (entry.description.isNotEmpty()) {
        Text(
          text = highlightedAnnotatedString(entry.description, query),
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
      Row(
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = strings.updatedStamp(entry.updated),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
          text = strings.verifiedStamp(entry.verified),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (stale) {
          Text(strings.dueForCheck, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
      }
    }

    // Review draft action (read-only policy: fills chat draft, never executes consolidate)
    if (onRequestReview != null) {
      FleetGroup {
        FleetGroupRow(strings.requestReviewButton, icon = Icons.Rounded.ChatBubbleOutline, onClick = { onRequestReview(entry) })
      }
    }

    if (entry.why.isNotEmpty()) {
      MemoryDetailCard(title = strings.whyLabel, body = entry.why, query = query)
    }

    if (entry.how.isNotEmpty()) {
      MemoryDetailCard(title = strings.howLabel, body = entry.how, query = query)
    }

    if (entry.sources.isNotEmpty()) {
      MemorySection(strings.sourcesLabel) {
        entry.sources.forEachIndexed { index, source ->
          if (index > 0) FleetGroupDivider()
          MemoryRow(AnnotatedString(source.title), AnnotatedString(""), null) { onSelectSource(source) }
        }
      }
    }

    if (links.isNotEmpty()) {
      MemoryLinkedSection(
        title = strings.linksLabel,
        items = links,
        nowMs = nowMs,
        strings = strings,
        onSelectEntry = onSelectEntry,
      )
    }

    if (shared.isNotEmpty()) {
      Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        MemoryLinkedSection(
          title = strings.sharedObjectiveMemoriesLabel,
          items = visibleShared,
          nowMs = nowMs,
          strings = strings,
          onSelectEntry = onSelectEntry,
        )
        if (remainingShared > 0) {
          TextButton({ showAllShared = !showAllShared }, Modifier.padding(start = 4.dp)) {
            Text(
              text = if (showAllShared) strings.showFewer else strings.showMore(remainingShared),
              style = MaterialTheme.typography.bodySmall,
            )
          }
        }
      }
    }

    // File path footer
    Text(
      text = highlightedAnnotatedString("commodore/memory/${entry.ref}.md", query),
      style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.padding(top = 4.dp, bottom = 12.dp),
    )
  }
}

@Composable
private fun MemorySection(title: String, content: @Composable ColumnScope.() -> Unit) {
  Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    FleetSectionLabel(title, Modifier.padding(horizontal = 16.dp))
    FleetGroup(content = content)
  }
}

/** Reading text sits on the page itself, without a card. */
@Composable
private fun MemoryDetailCard(title: String, body: String, query: String) {
  Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
    FleetSectionLabel(title)
    Text(
      highlightedAnnotatedString(body, query),
      style = MaterialTheme.typography.bodyLarge, color = LocalFleetTokens.current.textPrimary,
    )
  }
}

@Composable
private fun MemoryLinkedSection(
  title: String,
  items: List<MemoryEntry>,
  nowMs: Long,
  strings: MemoryStrings,
  onSelectEntry: (String) -> Unit,
) {
  MemorySection(title) {
    items.forEachIndexed { index, linked ->
      if (index > 0) FleetGroupDivider()
      MemoryRow(
        AnnotatedString(linked.title), AnnotatedString(strings.branchLabel(linked.branch)),
        strings.dueForCheck.takeIf { MemoryProjection.isStale(linked, nowMs) },
      ) { onSelectEntry(linked.ref) }
    }
  }
}

@Composable
private fun MemorySourceSheetContent(
  source: MemorySource,
  entries: List<MemoryEntry>,
  strings: MemoryStrings,
  onOpenObjective: ((String) -> Unit)?,
  onSelectEntry: (String) -> Unit,
) {
  FleetGroupNote(strings.sourceLead(entries.size), Modifier.padding(start = 4.dp, end = 4.dp, bottom = 8.dp))
  if (onOpenObjective != null) {
    FleetSheetAction(Icons.Rounded.ChatBubbleOutline, strings.openObjectiveChat) { onOpenObjective(source.objectiveId) }
  }
  entries.forEach { entry ->
    MemoryRow(
      AnnotatedString(entry.title),
      AnnotatedString(listOf(strings.branchLabel(entry.branch), entry.topic).filter { it.isNotBlank() }.joinToString(" · ")),
      null,
    ) { onSelectEntry(entry.ref) }
  }
}

private fun highlightedAnnotatedString(text: String, query: String): AnnotatedString {
  val ranges = MemoryProjection.highlightRanges(text, query)
  if (ranges.isEmpty()) return AnnotatedString(text)
  return buildAnnotatedString {
    append(text)
    for (range in ranges) {
      addStyle(
        style = SpanStyle(background = HighlightYellow),
        start = range.first,
        end = range.last + 1,
      )
    }
  }
}
