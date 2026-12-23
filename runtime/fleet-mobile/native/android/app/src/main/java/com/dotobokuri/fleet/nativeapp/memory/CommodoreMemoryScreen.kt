package com.dotobokuri.fleet.nativeapp.memory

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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.BookmarkBorder
import androidx.compose.material.icons.rounded.ChatBubbleOutline
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle

private val StaleAmber = Color(0xFFD97706)
private val FreshGreen = Color(0xFF15803D)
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
          Box(Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) { header() }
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
    ModalBottomSheet(onDismissRequest = { controller.selectSource(null) }) {
      MemorySourceSheetContent(
        source = selectedSource,
        entries = sourceEntries,
        onOpenObjective = onOpenObjective,
        strings = strings,
        onSelectEntry = { ref ->
          controller.selectSource(null)
          controller.openEntry(ref)
        },
        onClose = { controller.selectSource(null) },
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
  Column(
    modifier = Modifier
      .fillMaxSize()
      .padding(28.dp),
    verticalArrangement = Arrangement.Center,
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    Icon(
      imageVector = Icons.Rounded.Lock,
      contentDescription = null,
      modifier = Modifier.size(32.dp),
      tint = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    Spacer(modifier = Modifier.height(12.dp))
    Text(
      text = strings.blockedTitle(reason),
      style = MaterialTheme.typography.titleMedium,
      fontWeight = FontWeight.SemiBold,
      textAlign = TextAlign.Center,
    )
    Spacer(modifier = Modifier.height(6.dp))
    Text(
      text = strings.blockedBody(reason),
      style = MaterialTheme.typography.bodyMedium,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      textAlign = TextAlign.Center,
    )
  }
}

@Composable
private fun MemoryFailedState(
  message: String,
  strings: MemoryStrings,
  onRetry: () -> Unit,
) {
  Column(
    modifier = Modifier
      .fillMaxSize()
      .padding(28.dp),
    verticalArrangement = Arrangement.Center,
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    Icon(
      imageVector = Icons.Rounded.BookmarkBorder,
      contentDescription = null,
      modifier = Modifier.size(32.dp),
      tint = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    Spacer(modifier = Modifier.height(12.dp))
    Text(
      text = message,
      style = MaterialTheme.typography.bodyMedium,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      textAlign = TextAlign.Center,
    )
    Spacer(modifier = Modifier.height(16.dp))
    Button(onClick = onRetry) {
      Text(strings.retry)
    }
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
      if (header != null) Box(Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) { header() }
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .padding(28.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
      ) {
        Icon(
          imageVector = Icons.Rounded.BookmarkBorder,
          contentDescription = null,
          modifier = Modifier.size(32.dp),
          tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(modifier = Modifier.height(12.dp))
        Text(
          text = strings.empty,
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(14.dp))
        TextButton(onClick = onRefresh) {
          Icon(
            imageVector = Icons.Rounded.Refresh,
            contentDescription = null,
            modifier = Modifier.size(16.dp),
          )
          Spacer(modifier = Modifier.width(6.dp))
          Text(strings.refresh)
        }
      }
    }
    return
  }

  LazyColumn(
    modifier = Modifier.fillMaxSize(),
    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
    verticalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    if (header != null) {
      item(key = "owner-header") { header() }
    }
    item(key = "header") {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = strings.meta(state.entries.size, state.latestUpdatedMs),
          style = MaterialTheme.typography.labelMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(modifier = Modifier.weight(1f))
        if (state.isRefreshing) {
          CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
        } else {
          IconButton(onClick = onRefresh, modifier = Modifier.size(32.dp)) {
            Icon(
              imageVector = Icons.Rounded.Refresh,
              contentDescription = strings.refresh,
              modifier = Modifier.size(18.dp),
            )
          }
        }
      }
    }

    if (state.inlineError != null) {
      item(key = "inline-error") {
        Surface(
          shape = RoundedCornerShape(12.dp),
          color = MaterialTheme.colorScheme.surfaceVariant,
        ) {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Icon(
              imageVector = Icons.Rounded.WarningAmber,
              contentDescription = null,
              tint = StaleAmber,
              modifier = Modifier.size(18.dp),
            )
            Spacer(modifier = Modifier.width(8.dp))
            Text(
              text = state.inlineError,
              style = MaterialTheme.typography.bodySmall,
              modifier = Modifier.weight(1f),
            )
            TextButton(onClick = onRefresh) {
              Text(strings.retry, style = MaterialTheme.typography.labelMedium)
            }
          }
        }
      }
    }

    item(key = "search") {
      OutlinedTextField(
        value = state.query,
        onValueChange = onQueryChange,
        modifier = Modifier.fillMaxWidth(),
        singleLine = true,
        shape = RoundedCornerShape(12.dp),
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
            label = { Text("${strings.filterAll} ${state.entries.size}") },
          )
          if (staleCount > 0) {
            FilterChip(
              selected = state.statusFilter == MemoryStatusFilter.STALE,
              onClick = { onToggleStatusFilter(MemoryStatusFilter.STALE) },
              label = { Text("${strings.filterStale} $staleCount") },
            )
          }
          if (freshCount > 0) {
            FilterChip(
              selected = state.statusFilter == MemoryStatusFilter.FRESH,
              onClick = { onToggleStatusFilter(MemoryStatusFilter.FRESH) },
              label = { Text("${strings.filterFresh} $freshCount") },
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

  Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    Surface(
      shape = RoundedCornerShape(14.dp),
      color = MaterialTheme.colorScheme.surface,
      tonalElevation = 1.dp,
      modifier = Modifier
        .fillMaxWidth()
        .clip(RoundedCornerShape(14.dp))
        .clickable(onClick = onToggle),
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
          Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            Text(
              text = strings.branchLabel(group.branch),
              style = MaterialTheme.typography.titleSmall,
              fontWeight = FontWeight.SemiBold,
            )
            Surface(
              shape = CircleShape,
              color = MaterialTheme.colorScheme.surfaceVariant,
            ) {
              Text(
                text = group.count.toString(),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
              )
            }
          }
          strings.branchHint(group.branch)?.let { hint ->
            Text(
              text = hint,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        }
        Icon(
          imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
          contentDescription = null,
          tint = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.rotate(rotation),
        )
      }
    }

    if (expanded) {
      group.topics.forEach { topicGroup ->
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
          if (topicGroup.topic.isNotEmpty()) {
            Text(
              text = highlightedAnnotatedString(topicGroup.topic, query),
              style = MaterialTheme.typography.labelMedium,
              fontWeight = FontWeight.SemiBold,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
            )
          }
          Surface(
            shape = RoundedCornerShape(14.dp),
            color = MaterialTheme.colorScheme.surface,
            tonalElevation = 1.dp,
          ) {
            Column {
              topicGroup.entries.forEachIndexed { index, entry ->
                if (index > 0) {
                  HorizontalDivider(
                    modifier = Modifier.padding(start = 14.dp),
                    color = MaterialTheme.colorScheme.outlineVariant,
                  )
                }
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
}

@Composable
private fun MemoryEntryRow(
  entry: MemoryEntry,
  query: String,
  stale: Boolean,
  strings: MemoryStrings,
  onClick: () -> Unit,
) {
  val excerpt = remember(entry, query) { MemoryProjection.rowExcerpt(entry, query) }
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .clickable(onClick = onClick)
      .padding(horizontal = 14.dp, vertical = 12.dp),
    verticalAlignment = Alignment.Top,
  ) {
    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
      Text(
        text = highlightedAnnotatedString(entry.title, query),
        style = MaterialTheme.typography.bodyMedium,
        fontWeight = FontWeight.SemiBold,
        color = MaterialTheme.colorScheme.onSurface,
      )
      if (excerpt != null) {
        Text(
          text = buildAnnotatedString {
            append("${strings.excerptFieldLabel(excerpt.field)} · ")
            append(highlightedAnnotatedString(excerpt.text, query))
          },
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
      } else if (entry.description.isNotEmpty()) {
        Text(
          text = highlightedAnnotatedString(entry.description, query),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
    Spacer(modifier = Modifier.width(8.dp))
    Row(
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(6.dp),
      modifier = Modifier.padding(top = 2.dp),
    ) {
      if (stale) {
        Box(
          modifier = Modifier
            .size(7.dp)
            .clip(CircleShape)
            .background(StaleAmber)
            .semantics { contentDescription = strings.staleAccessibility },
        )
      }
      Text(
        text = MemoryProjection.formatDay(entry.updated),
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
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
  val fresh = MemoryProjection.isFresh(entry, nowMs)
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
      .padding(horizontal = 16.dp, vertical = 12.dp),
    verticalArrangement = Arrangement.spacedBy(14.dp),
  ) {
    // Inline trail back control (never replaces host close button)
    Row(
      modifier = Modifier.fillMaxWidth(),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Row(
        modifier = Modifier
          .clip(RoundedCornerShape(8.dp))
          .clickable(onClick = onBack)
          .padding(vertical = 4.dp, horizontal = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Icon(
          imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
          contentDescription = strings.backLabel,
          modifier = Modifier.size(18.dp),
          tint = MaterialTheme.colorScheme.primary,
        )
        Spacer(modifier = Modifier.width(6.dp))
        Text(
          text = previousTitle ?: strings.title,
          style = MaterialTheme.typography.labelLarge,
          color = MaterialTheme.colorScheme.primary,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
      Spacer(modifier = Modifier.weight(1f))
      if (previousTitle != null) {
        TextButton(onClick = onBackToRoot) {
          Text(strings.title, style = MaterialTheme.typography.labelMedium)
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
      style = MaterialTheme.typography.labelMedium,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )

    // Title, description, stamps
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
      Text(
        text = highlightedAnnotatedString(entry.title, query),
        style = MaterialTheme.typography.titleLarge,
        fontWeight = FontWeight.Bold,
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
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
          text = strings.verifiedStamp(entry.verified),
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (stale) {
          Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            modifier = Modifier.semantics { contentDescription = strings.staleAccessibility },
          ) {
            Box(
              modifier = Modifier
                .size(7.dp)
                .clip(CircleShape)
                .background(StaleAmber),
            )
            Text(
              text = strings.dueForCheck,
              style = MaterialTheme.typography.labelSmall,
              color = StaleAmber,
              fontWeight = FontWeight.Medium,
            )
          }
        } else if (fresh) {
          Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
          ) {
            Box(
              modifier = Modifier
                .size(7.dp)
                .clip(CircleShape)
                .background(FreshGreen),
            )
            Text(
              text = strings.recentlyUpdated,
              style = MaterialTheme.typography.labelSmall,
              color = FreshGreen,
              fontWeight = FontWeight.Medium,
            )
          }
        }
      }
    }

    // Review draft action (read-only policy: fills chat draft, never executes consolidate)
    if (onRequestReview != null) {
      Surface(
        shape = RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.surface,
        tonalElevation = 1.dp,
        modifier = Modifier
          .fillMaxWidth()
          .clip(RoundedCornerShape(12.dp))
          .clickable { onRequestReview(entry) },
      ) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 11.dp),
          horizontalArrangement = Arrangement.Center,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Icon(
            imageVector = Icons.Rounded.ChatBubbleOutline,
            contentDescription = null,
            modifier = Modifier.size(16.dp),
            tint = MaterialTheme.colorScheme.primary,
          )
          Spacer(modifier = Modifier.width(8.dp))
          Text(
            text = strings.requestReviewButton,
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.primary,
          )
        }
      }
    }

    if (entry.why.isNotEmpty()) {
      MemoryDetailCard(title = strings.whyLabel, body = entry.why, query = query)
    }

    if (entry.how.isNotEmpty()) {
      MemoryDetailCard(title = strings.howLabel, body = entry.how, query = query)
    }

    if (entry.sources.isNotEmpty()) {
      Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
          text = strings.sourcesLabel,
          style = MaterialTheme.typography.labelMedium,
          fontWeight = FontWeight.SemiBold,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.padding(horizontal = 4.dp),
        )
        Surface(
          shape = RoundedCornerShape(14.dp),
          color = MaterialTheme.colorScheme.surface,
          tonalElevation = 1.dp,
        ) {
          Column {
            entry.sources.forEachIndexed { index, source ->
              val isSwarm = com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(source.objectiveId)
              if (index > 0) {
                HorizontalDivider(
                  modifier = Modifier.padding(start = 14.dp),
                  color = MaterialTheme.colorScheme.outlineVariant,
                )
              }
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .clickable { onSelectSource(source) }
                  .padding(horizontal = 14.dp, vertical = 12.dp)
                  .semantics {
                    val swarmPrefix = if (isSwarm) {
                      "${com.dotobokuri.fleet.nativeapp.objectives.swarmAccessibilityLabel(strings.isKorean)} "
                    } else ""
                    contentDescription = "${strings.openObjectiveLabel}: $swarmPrefix${source.title}"
                  },
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Text(
                  text = "◎",
                  style = MaterialTheme.typography.bodyMedium,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(modifier = Modifier.width(10.dp))
                com.dotobokuri.fleet.nativeapp.objectives.SwarmTitleText(
                  title = source.title,
                  isSwarm = isSwarm,
                  style = MaterialTheme.typography.bodyMedium,
                  korean = strings.isKorean,
                  modifier = Modifier.weight(1f),
                )
                Icon(
                  imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
                  contentDescription = null,
                  tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
              }
            }
          }
        }
      }
    }

    if (links.isNotEmpty()) {
      MemoryLinkedSection(
        title = strings.linksLabel,
        items = links,
        glyph = "↗",
        nowMs = nowMs,
        strings = strings,
        onSelectEntry = onSelectEntry,
      )
    }

    if (shared.isNotEmpty()) {
      Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        MemoryLinkedSection(
          title = "${strings.sharedObjectiveMemoriesLabel} ${shared.size}",
          items = visibleShared,
          glyph = "◎",
          nowMs = nowMs,
          strings = strings,
          onSelectEntry = onSelectEntry,
        )
        if (remainingShared > 0) {
          TextButton(onClick = { showAllShared = !showAllShared }) {
            Text(
              text = if (showAllShared) strings.showFewer else strings.showMore(remainingShared),
              style = MaterialTheme.typography.labelMedium,
            )
          }
        }
      }
    }

    // File path footer
    Text(
      text = highlightedAnnotatedString("commodore/memory/${entry.ref}.md", query),
      style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.padding(top = 4.dp, bottom = 12.dp),
    )
  }
}

@Composable
private fun MemoryDetailCard(title: String, body: String, query: String) {
  Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    Text(
      text = title,
      style = MaterialTheme.typography.labelMedium,
      fontWeight = FontWeight.SemiBold,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.padding(horizontal = 4.dp),
    )
    Surface(
      shape = RoundedCornerShape(14.dp),
      color = MaterialTheme.colorScheme.surface,
      tonalElevation = 1.dp,
      modifier = Modifier.fillMaxWidth(),
    ) {
      Text(
        text = highlightedAnnotatedString(body, query),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurface,
        modifier = Modifier.padding(14.dp),
      )
    }
  }
}

@Composable
private fun MemoryLinkedSection(
  title: String,
  items: List<MemoryEntry>,
  glyph: String,
  nowMs: Long,
  strings: MemoryStrings,
  onSelectEntry: (String) -> Unit,
) {
  Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    Text(
      text = title,
      style = MaterialTheme.typography.labelMedium,
      fontWeight = FontWeight.SemiBold,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.padding(horizontal = 4.dp),
    )
    Surface(
      shape = RoundedCornerShape(14.dp),
      color = MaterialTheme.colorScheme.surface,
      tonalElevation = 1.dp,
    ) {
      Column {
        items.forEachIndexed { index, linked ->
          if (index > 0) {
            HorizontalDivider(
              modifier = Modifier.padding(start = 14.dp),
              color = MaterialTheme.colorScheme.outlineVariant,
            )
          }
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .clickable { onSelectEntry(linked.ref) }
              .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(
              text = glyph,
              style = MaterialTheme.typography.bodyMedium,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(modifier = Modifier.width(10.dp))
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
              Text(
                text = linked.title,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
              )
              Text(
                text = strings.branchLabel(linked.branch),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
            if (MemoryProjection.isStale(linked, nowMs)) {
              Box(
                modifier = Modifier
                  .size(7.dp)
                  .clip(CircleShape)
                  .background(StaleAmber),
              )
              Spacer(modifier = Modifier.width(6.dp))
            }
            Icon(
              imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
              contentDescription = null,
              tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        }
      }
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
  onClose: () -> Unit,
) {
  Column(
    modifier = Modifier
      .fillMaxWidth()
      .verticalScroll(rememberScrollState())
      .padding(horizontal = 16.dp, vertical = 8.dp),
    verticalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    val isSwarm = com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(source.objectiveId)
    Row(
      modifier = Modifier.fillMaxWidth(),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      com.dotobokuri.fleet.nativeapp.objectives.SwarmTitleText(
        title = source.title,
        isSwarm = isSwarm,
        style = MaterialTheme.typography.titleMedium,
        fontWeight = FontWeight.SemiBold,
        korean = strings.isKorean,
        modifier = Modifier.weight(1f),
      )
      TextButton(onClick = onClose) {
        Text(strings.closeLabel)
      }
    }
    Text(
      text = strings.sourceLead(entries.size),
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    if (onOpenObjective != null) {
      TextButton(onClick = { onOpenObjective(source.objectiveId) }) { Text(strings.openObjectiveChat) }
    }
    entries.forEach { entry ->
      Surface(
        shape = RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.surfaceVariant,
        modifier = Modifier
          .fillMaxWidth()
          .clip(RoundedCornerShape(12.dp))
          .clickable { onSelectEntry(entry.ref) },
      ) {
        Column(
          modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
          verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
          Text(
            text = entry.title,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.Medium,
          )
          Text(
            text = "${strings.branchLabel(entry.branch)} · ${entry.topic}",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }
    }
    Spacer(modifier = Modifier.height(16.dp))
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
