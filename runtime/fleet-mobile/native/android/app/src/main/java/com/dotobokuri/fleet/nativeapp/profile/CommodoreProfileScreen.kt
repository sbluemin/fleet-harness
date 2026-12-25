package com.dotobokuri.fleet.nativeapp.profile

import androidx.compose.ui.platform.LocalDensity
import com.dotobokuri.fleet.nativeapp.ui.KeepTextSize
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import com.dotobokuri.fleet.nativeapp.ui.FleetChoiceRow
import com.dotobokuri.fleet.nativeapp.ui.FleetGroup
import com.dotobokuri.fleet.nativeapp.ui.FleetGroupDivider
import com.dotobokuri.fleet.nativeapp.ui.FleetGroupGap
import com.dotobokuri.fleet.nativeapp.ui.FleetGroupNote
import com.dotobokuri.fleet.nativeapp.ui.FleetGroupRow
import com.dotobokuri.fleet.nativeapp.ui.FleetIconButton
import com.dotobokuri.fleet.nativeapp.ui.FleetSectionLabel
import com.dotobokuri.fleet.nativeapp.ui.FleetShape
import com.dotobokuri.fleet.nativeapp.ui.FleetSheet
import com.dotobokuri.fleet.nativeapp.ui.FleetSpace
import com.dotobokuri.fleet.nativeapp.ui.FleetTitle
import com.dotobokuri.fleet.nativeapp.ui.FleetTopBar
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens
import com.dotobokuri.fleet.nativeapp.ui.card
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@Composable
fun CommodoreProfileScreen(
  session: ConsoleSessionHandle,
  commodoreId: String,
  avatarLooks: Map<String, AvatarLook> = emptyMap(),
  @Suppress("UNUSED_PARAMETER") showsDescription: Boolean = false,
  focusTheaters: Boolean = false,
  openFolderBrowserOnStart: Boolean = false,
  /** Raised by the host's refresh menu. */
  reloadKey: Int = 0,
  onDeleted: (() -> Unit)? = null,
) {
  val language = if (isAppKorean()) "ko" else "en"
  val holder = remember(session, commodoreId, language) {
    CommodoreProfileStateHolder(session = session, commodoreId = commodoreId, language = language)
  }
  val uiState by holder.uiState.collectAsState()
  val scope = rememberCoroutineScope()
  val strings = uiState.strings
  val canEdit = session.isValid && session.accessGrade == ConsoleEntry.ACCESS_FULL

  var showFolderBrowserDialog by remember(openFolderBrowserOnStart) { mutableStateOf(openFolderBrowserOnStart && canEdit) }
  var showDeleteDialog by remember { mutableStateOf(false) }
  var pendingRemovalTheater by remember { mutableStateOf<ProfileTheaterSummary?>(null) }

  LaunchedEffect(holder) {
    holder.loadIfNeeded()
  }
  LaunchedEffect(holder, reloadKey) { if (reloadKey > 0) holder.reload() }

  when {
    uiState.isDeleted -> {
      Box(
        modifier = Modifier.fillMaxSize().padding(24.dp),
        contentAlignment = Alignment.Center,
      ) {
        Column(
          horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
          Icon(
            imageVector = Icons.Filled.CheckCircle,
            contentDescription = null,
            modifier = Modifier.size(44.dp),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          Text(
            text = strings.deletedBanner,
            style = MaterialTheme.typography.titleMedium,
          )
        }
      }
    }

    uiState.isLoading && uiState.view == null -> {
      Box(
        modifier = Modifier.fillMaxSize().padding(24.dp),
        contentAlignment = Alignment.Center,
      ) {
        Column(
          horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
          CircularProgressIndicator()
          Text(
            text = strings.loading,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }
    }

    uiState.view == null && uiState.errorMessage != null -> {
      Box(
        modifier = Modifier.fillMaxSize().padding(24.dp),
        contentAlignment = Alignment.Center,
      ) {
        Column(
          horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
          Icon(
            imageVector = Icons.Filled.Warning,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.error,
          )
          Text(
            text = uiState.errorMessage ?: "",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          Button(onClick = { scope.launch { holder.reload() } }) {
            Text(strings.retry)
          }
        }
      }
    }

    else -> {
      ProfileContentBody(
        uiState = uiState,
        canEdit = canEdit,
        onlyTheaters = focusTheaters,
        onAddTheater = { if (canEdit) showFolderBrowserDialog = true },
        onRequestRemoveTheater = { if (canEdit) pendingRemovalTheater = it },
        onRequestDelete = { if (canEdit) showDeleteDialog = true },
      )
    }
  }

  if (showFolderBrowserDialog && canEdit) {
    ProfileFolderBrowserSheet(
      holder = holder,
      uiState = uiState,
      onDismiss = { showFolderBrowserDialog = false },
      onLinked = { showFolderBrowserDialog = false },
    )
  }

  val theaterToRemove = pendingRemovalTheater
  if (theaterToRemove != null && canEdit) {
    AlertDialog(
      onDismissRequest = { pendingRemovalTheater = null },
      title = { Text(strings.removeTheaterTitle) },
      text = { Text(strings.removeTheaterMessage(theaterToRemove.label)) },
      confirmButton = {
        TextButton(
          onClick = {
            val id = theaterToRemove.theaterId
            pendingRemovalTheater = null
            scope.launch { holder.removeTheater(id) }
          },
          colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
        ) {
          Text(strings.removeTheater)
        }
      },
      dismissButton = {
        TextButton(onClick = { pendingRemovalTheater = null }) {
          Text(strings.cancel)
        }
      },
    )
  }

  if (showDeleteDialog && canEdit) {
    CommodoreDeleteDialog(
      session = session,
      commodoreId = commodoreId,
      fallbackName = uiState.displayName(commodoreId),
      avatarLooks = avatarLooks,
      isKorean = strings.isKorean,
      onDismiss = { showDeleteDialog = false },
      onDeleted = {
        showDeleteDialog = false
        onDeleted?.invoke()
      },
    )
  }
}

/** Theaters, usage and deletion. Name, look, state and models live one level up in the detail. */
@Composable
private fun ProfileContentBody(
  uiState: CommodoreProfileUiState,
  canEdit: Boolean,
  onlyTheaters: Boolean,
  onAddTheater: () -> Unit,
  onRequestRemoveTheater: (ProfileTheaterSummary) -> Unit,
  onRequestDelete: () -> Unit,
) {
  val strings = uiState.strings
  val tokens = LocalFleetTokens.current
  Column(
    modifier = Modifier
      .fillMaxSize()
      .verticalScroll(rememberScrollState())
      .padding(horizontal = FleetSpace.Page, vertical = 12.dp),
    verticalArrangement = Arrangement.spacedBy(FleetGroupGap),
  ) {
    val notice = uiState.errorMessage ?: uiState.statusNotice
    if (notice != null) {
      Text(
        notice, Modifier.padding(horizontal = 16.dp).semantics { liveRegion = LiveRegionMode.Polite },
        style = MaterialTheme.typography.bodySmall,
        color = if (uiState.errorMessage != null) tokens.coralInk else tokens.textSecondary,
      )
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
      if (!onlyTheaters) FleetSectionLabel(strings.theatersSection, Modifier.padding(horizontal = 16.dp))
      FleetGroup {
        uiState.theaters.forEachIndexed { index, theater ->
          if (index > 0) FleetGroupDivider()
          FleetGroupRow(
            theater.label,
            value = strings.theaterMissing.takeIf { theater.isMissing },
            valueColor = tokens.coralInk,
            trailing = if (canEdit) {
              {
                TextButton({ onRequestRemoveTheater(theater) }, enabled = !uiState.isSaving) {
                  Text(strings.removeTheater, color = tokens.textSecondary)
                }
              }
            } else {
              null
            },
          )
        }
        if (uiState.theaters.isEmpty()) FleetGroupRow(strings.theatersEmpty, titleColor = tokens.textSecondary)
        if (canEdit) {
          FleetGroupDivider()
          FleetGroupRow(
            strings.addTheater, icon = Icons.Filled.Add, chevron = false, enabled = !uiState.isSaving, onClick = onAddTheater,
          )
        }
      }
      FleetGroupNote(strings.theatersHint)
    }
    if (onlyTheaters) return@Column

    val view = uiState.view
    if (canEdit) {
      FleetGroup {
        FleetGroupRow(
          strings.deleteCommodore, titleColor = tokens.coralInk, chevron = false, enabled = !uiState.isSaving,
          onClick = onRequestDelete,
        )
      }
    }
    if (view != null) FleetGroupNote(strings.usageLine(view.run.sessionCount, view.run.costUsd, view.run.actions))
  }
}

internal fun commodoreModelSummary(
  view: ProfileCommodoreView,
  roster: List<ProfileModelGroup>,
  strings: ProfileStrings,
): String {
  val rawModel = view.state.model ?: view.defaults.model
  val model = ProfileConstants.resolveModelDisplayName(rawModel, roster)
  val effort = ProfileConstants.effortWord(view.state.effort ?: view.defaults.effort)
  val parts = mutableListOf(model, effort)
  val speed = view.state.speed
  if (speed == "fast") parts.add(strings.speedFast)
  else if (speed == "ultrafast") parts.add(strings.speedUltrafast)
  return parts.joinToString(" · ")
}

internal fun commanderModelSummary(
  view: ProfileCommodoreView,
  roster: List<ProfileModelGroup>,
  strings: ProfileStrings,
): String {
  val rawModel = view.state.commanderModel ?: return strings.routingLabel
  val model = ProfileConstants.resolveModelDisplayName(rawModel, roster)
  val parts = mutableListOf(model)
  view.state.commanderEffort?.let { parts.add(ProfileConstants.effortWord(it)) }
  val speed = view.state.commanderSpeed
  if (speed == "fast") parts.add(strings.speedFast)
  else if (speed == "ultrafast") parts.add(strings.speedUltrafast)
  return parts.joinToString(" · ")
}

// MARK: - Model Picker Dialog

@Composable
internal fun ProfileModelPickerDialog(
  title: String,
  groups: List<ProfileModelGroup>,
  currentModel: String?,
  currentEffort: String?,
  currentSpeed: String?,
  fallbackLabel: String,
  resetTitle: String,
  strings: ProfileStrings,
  isSaving: Boolean,
  roleThreshold: Int? = null,
  routingPoolSummary: ProfileRoutingPoolSummary? = null,
  note: String? = null,
  onDismiss: () -> Unit,
  onApply: (String?, String?, String?) -> Unit,
) {
  var selectedModel by remember(currentModel) { mutableStateOf(currentModel) }
  var selectedEffort by remember(currentEffort) { mutableStateOf(currentEffort ?: "high") }
  var selectedSpeed by remember(currentSpeed) { mutableStateOf(currentSpeed ?: "standard") }

  val selectedRow = remember(selectedModel, groups) {
    val target = selectedModel ?: return@remember null
    groups.asSequence().flatMap { it.rows.asSequence() }
      .firstOrNull { it.modelId == target || it.id == target }
  }
  val availableEfforts = remember(selectedRow) {
    val chips = selectedRow?.chips.orEmpty()
    if (chips.isNotEmpty()) chips.map { it.effort } else ProfileConstants.DEFAULT_EFFORTS
  }

  val apply = {
    val model = selectedModel
    if (model != null) {
      val hasSpeed = selectedRow != null && (selectedRow.fastSupported || selectedRow.ultrafastSupported)
      onApply(model, selectedEffort, selectedSpeed.takeIf { hasSpeed })
    } else {
      onApply(null, null, null)
    }
  }
  val label = Modifier.padding(start = FleetSpace.Page, end = FleetSpace.Page, top = 16.dp, bottom = 4.dp)

  FleetSheet(
    title = title,
    onDismiss = { if (!isSaving) onDismiss() },
    footer = {
      Button(
        onClick = apply,
        enabled = !isSaving,
        shape = CircleShape,
        modifier = Modifier.fillMaxWidth().padding(horizontal = FleetSpace.Page, vertical = 8.dp).heightIn(min = 52.dp),
      ) { Text(strings.save, style = MaterialTheme.typography.bodyLarge) }
    },
  ) {
    if (note != null) FleetGroupNote(note, Modifier.padding(start = 4.dp, end = 4.dp, bottom = 8.dp))
    FleetChoiceRow(resetTitle, isSelected = selectedModel == null, subtitle = fallbackLabel, onClick = { selectedModel = null })
    if (routingPoolSummary != null && !routingPoolSummary.unavailable) {
      RoutingPoolSummaryNote(
        summary = routingPoolSummary,
        leadThreshold = roleThreshold ?: routingPoolSummary.thresholds?.lead,
        strings = strings,
      )
    }
    if (groups.isEmpty()) FleetGroupNote(strings.rosterEmpty, Modifier.padding(horizontal = 4.dp, vertical = 8.dp))
    groups.forEach { group ->
      FleetSectionLabel(group.label, label)
      group.rows.forEach { row ->
        val isSelected = selectedModel == row.modelId || selectedModel == row.id
        FleetChoiceRow(
          title = row.label.takeIf { it.isNotBlank() } ?: ProfileConstants.prettyModelId(row.modelId),
          subtitle = modelFact(row, roleThreshold, strings),
          isSelected = isSelected,
          onClick = {
            selectedModel = row.modelId
            val nextEffort = row.chips.firstOrNull { it.effort == selectedEffort }?.effort
              ?: row.defaultEffort
              ?: row.chips.firstOrNull()?.effort
            if (nextEffort != null) selectedEffort = nextEffort
            if ((selectedSpeed == "ultrafast" && !row.ultrafastSupported) || (selectedSpeed == "fast" && !row.fastSupported)) {
              selectedSpeed = "standard"
            }
          },
        )
        // The choices of a model open under it, so they are never far from what they belong to.
        if (isSelected) {
          PickerChips(strings.effortLabel, availableEfforts.map { it to ProfileConstants.effortWord(it) }, selectedEffort) {
            selectedEffort = it
          }
          scoreReadout(row, selectedEffort, roleThreshold, strings)?.let {
            FleetGroupNote(it, Modifier.padding(horizontal = 4.dp, vertical = 4.dp))
          }
          if (row.fastSupported || row.ultrafastSupported) {
            val speeds = buildList {
              add("standard" to strings.speedStandard)
              if (row.fastSupported) add("fast" to strings.speedFast)
              if (row.ultrafastSupported) add("ultrafast" to strings.speedUltrafast)
            }
            PickerChips(strings.speedLabel, speeds, selectedSpeed) { selectedSpeed = it }
          }
        }
      }
    }
  }
}

@Composable
private fun PickerChips(label: String, options: List<Pair<String, String>>, selected: String, onSelect: (String) -> Unit) {
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .horizontalScroll(rememberScrollState())
      .padding(horizontal = FleetSpace.Page)
      .semantics { contentDescription = label },
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    options.forEach { (value, text) ->
      FilterChip(selected = selected == value, onClick = { onSelect(value) }, label = { Text(text) })
    }
  }
}

/** The weakest effort that fits the role, or how many efforts there are. */
private fun modelFact(row: ProfileModelRow, threshold: Int?, strings: ProfileStrings): String {
  val ladder = row.effortLadder
  val pick = threshold?.let { ProfileConstants.lowestQualifyingEffort(row.intelligenceScores, ladder, it) }
  return when {
    pick != null -> {
      val word = ProfileConstants.effortWord(pick.first)
      if (ladder.indexOf(pick.first) == ladder.lastIndex) strings.intelRecOnly(word) else strings.intelRecFrom(word)
    }
    ladder.isNotEmpty() -> strings.intelSupportLevels(ladder.size)
    else -> strings.intelNoEffort
  }
}

private fun scoreReadout(row: ProfileModelRow, effort: String, threshold: Int?, strings: ProfileStrings): String? {
  if (threshold == null) return null
  val score = row.intelligenceScores[effort] ?: return null
  val pick = ProfileConstants.lowestQualifyingEffort(row.intelligenceScores, row.effortLadder, threshold)
  return when {
    score >= threshold -> strings.intelScoreOk(score)
    pick != null -> strings.intelScoreBelow(score, ProfileConstants.effortWord(pick.first))
    else -> strings.intelScorePlain(score)
  }
}

@Composable
private fun RoutingPoolSummaryNote(
  summary: ProfileRoutingPoolSummary,
  leadThreshold: Int?,
  strings: ProfileStrings,
) {
  val text = when {
    summary.totalModels == 0 -> strings.intelJudgeEmpty
    summary.recommendedModels.isEmpty() -> buildString {
      if (leadThreshold != null) append(strings.intelJudgeNone(leadThreshold))
      else append(strings.intelJudgeSome(0, summary.totalModels))
      if (summary.waitingCount > 0) {
        append(" · ")
        append(strings.intelJudgeWaiting(summary.waitingCount))
      }
    }
    else -> buildString {
      append(strings.intelJudgeSome(summary.recommendedModels.size, summary.totalModels))
      summary.recommendedModels.take(3).forEach { rec ->
        append(" · ")
        append(rec.name)
        append(" ")
        append(strings.intelFromShort(ProfileConstants.effortWord(rec.fromEffort)))
      }
      if (summary.waitingCount > 0) {
        append(" · ")
        append(strings.intelJudgeWaiting(summary.waitingCount))
      }
    }
  }
  FleetGroupNote(text, Modifier.padding(horizontal = 4.dp, vertical = 4.dp))
}

// MARK: - Full-Screen Folder Browser Sheet with Clickable Breadcrumbs & Path Jump (C-P03)

@Composable
private fun ProfileFolderBrowserSheet(
  holder: CommodoreProfileStateHolder,
  uiState: CommodoreProfileUiState,
  onDismiss: () -> Unit,
  onLinked: () -> Unit,
) {
  val scope = rememberCoroutineScope()
  val strings = uiState.strings
  var filterText by remember { mutableStateOf("") }
  var editingPath by remember { mutableStateOf(false) }
  var jumpPath by remember { mutableStateOf("") }
  var pendingTrustPath by remember { mutableStateOf<String?>(null) }
  val breadcrumbScroll = rememberScrollState()

  LaunchedEffect(Unit) {
    holder.loadFolders(null)
  }

  val listing = uiState.folderListing
  val breadcrumbs = remember(listing?.path) {
    listing?.path?.let(ProfileConstants::buildFolderBreadcrumbs).orEmpty()
  }
  LaunchedEffect(listing?.path) {
    if (!editingPath) {
      breadcrumbScroll.scrollTo(breadcrumbScroll.maxValue)
    }
  }
  val filteredEntries = remember(listing, filterText) {
    val entries = listing?.entries.orEmpty()
    val needle = filterText.trim().lowercase()
    if (needle.isEmpty()) entries else entries.filter { it.name.lowercase().contains(needle) }
  }

  val density = LocalDensity.current
  Dialog(
    onDismissRequest = onDismiss,
    properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
  ) {
    KeepTextSize(density) {
    Surface(
      modifier = Modifier.fillMaxSize(),
      color = MaterialTheme.colorScheme.background,
    ) {
      Column(
        modifier = Modifier
          .fillMaxSize()
          .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal + WindowInsetsSides.Bottom))
          .imePadding(),
      ) {
        FleetTopBar(
          leading = { FleetIconButton(Icons.Filled.Close, strings.close, onDismiss) },
          trailing = {
            if (listing != null) {
              TextButton(
                onClick = { pendingTrustPath = listing.path },
                enabled = !uiState.isSaving && !uiState.isLoadingFolders,
              ) { Text(strings.folderUseCurrent) }
            } else {
              Spacer(Modifier.width(48.dp))
            }
          },
        ) { FleetTitle(strings.folderBrowserTitle, Modifier.semantics { heading() }) }

        Column(
          modifier = Modifier
            .weight(1f)
            .fillMaxWidth()
            .padding(horizontal = FleetSpace.Page, vertical = 12.dp),
          verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
          if (uiState.folderErrorMessage != null) {
            Text(uiState.folderErrorMessage, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
          }

          if (uiState.isLoadingFolders && listing == null) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
              Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
              ) {
                CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                Text(strings.loading, style = MaterialTheme.typography.bodyMedium)
              }
            }
          } else if (listing != null) {
            // Clickable breadcrumb path bar OR direct path input jump
            if (editingPath) {
              Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                OutlinedTextField(
                  value = jumpPath,
                  onValueChange = { jumpPath = it },
                  singleLine = true,
                  placeholder = { Text(strings.folderPathPlaceholder) },
                  keyboardOptions = KeyboardOptions(imeAction = ImeAction.Go),
                  keyboardActions = KeyboardActions(
                    onGo = {
                      val target = jumpPath.trim()
                      if (target.isNotEmpty() && !uiState.isLoadingFolders) {
                        filterText = ""
                        editingPath = false
                        scope.launch { holder.loadFolders(target) }
                      }
                    },
                  ),
                  modifier = Modifier.weight(1f),
                )
                Button(
                  onClick = {
                    val target = jumpPath.trim()
                    if (target.isNotEmpty()) {
                      filterText = ""
                      editingPath = false
                      scope.launch { holder.loadFolders(target) }
                    }
                  },
                  enabled = jumpPath.trim().isNotEmpty() && !uiState.isLoadingFolders,
                ) {
                  Text(strings.folderGo)
                }
                IconButton(onClick = { editingPath = false }) {
                  Icon(imageVector = Icons.Filled.Close, contentDescription = strings.cancel)
                }
              }
            } else {
              Surface(
                shape = FleetShape.Card,
                color = LocalFleetTokens.current.card,
                modifier = Modifier.fillMaxWidth(),
              ) {
                Row(
                  modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 10.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
                  verticalAlignment = Alignment.CenterVertically,
                ) {
                  Row(
                    modifier = Modifier
                      .weight(1f)
                      .horizontalScroll(breadcrumbScroll),
                    verticalAlignment = Alignment.CenterVertically,
                  ) {
                    breadcrumbs.forEachIndexed { idx, segment ->
                      val isLast = idx == breadcrumbs.lastIndex
                      if (idx > 0) {
                        Icon(
                          imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                          contentDescription = null,
                          tint = MaterialTheme.colorScheme.onSurfaceVariant,
                          modifier = Modifier.size(16.dp),
                        )
                      }
                      TextButton(
                        onClick = {
                          if (!isLast && !uiState.isLoadingFolders) {
                            filterText = ""
                            scope.launch { holder.loadFolders(segment.path) }
                          }
                        },
                        enabled = !isLast && !uiState.isLoadingFolders,
                      ) {
                        Text(
                          text = segment.label,
                          style = MaterialTheme.typography.labelMedium.copy(
                            fontFamily = FontFamily.Monospace,
                            fontWeight = if (isLast) FontWeight.SemiBold else FontWeight.Normal,
                          ),
                          color = if (isLast) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.primary,
                          maxLines = 1,
                        )
                      }
                    }
                  }
                  TextButton(
                    onClick = {
                      jumpPath = listing.path
                      editingPath = true
                    },
                    enabled = !uiState.isLoadingFolders,
                  ) {
                    Icon(imageVector = Icons.Filled.Edit, contentDescription = null, modifier = Modifier.size(15.dp))
                    Spacer(modifier = Modifier.width(4.dp))
                    Text(strings.folderEnterPath)
                  }
                }
              }
            }

            // Toolbar: filter + Up button
            Row(
              modifier = Modifier.fillMaxWidth(),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              OutlinedTextField(
                value = filterText,
                onValueChange = { filterText = it },
                singleLine = true,
                placeholder = { Text(strings.folderFilterPlaceholder) },
                modifier = Modifier.weight(1f),
              )
              if (listing.parentPath != null) {
                OutlinedButton(
                  onClick = {
                    filterText = ""
                    scope.launch { holder.loadFolders(listing.parentPath) }
                  },
                  enabled = !uiState.isLoadingFolders,
                ) {
                  Icon(imageVector = Icons.Filled.ArrowUpward, contentDescription = null, modifier = Modifier.size(16.dp))
                  Spacer(modifier = Modifier.width(4.dp))
                  Text(strings.folderUp)
                }
              }
            }

            if (listing.roots.size > 1) {
              Row(
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
              ) {
                listing.roots.forEach { root ->
                  FilterChip(
                    selected = listing.path == root,
                    onClick = {
                      filterText = ""
                      scope.launch { holder.loadFolders(root) }
                    },
                    label = { Text(root) },
                  )
                }
              }
            }

            if (uiState.isLoadingFolders) {
              Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                Text(strings.loading, style = MaterialTheme.typography.bodySmall)
              }
            }

            if (filteredEntries.isEmpty()) {
              Text(
                text = strings.folderNoSubfolders,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(vertical = 12.dp),
              )
            } else {
              LazyColumn(
                modifier = Modifier.fillMaxWidth().weight(1f),
              ) {
                items(filteredEntries, key = { it.path }) { entry ->
                  Row(
                    modifier = Modifier
                      .fillMaxWidth()
                      .clickable(enabled = entry.accessible && !uiState.isLoadingFolders) {
                        filterText = ""
                        scope.launch { holder.loadFolders(entry.path) }
                      }
                      .heightIn(min = 52.dp),
                    verticalAlignment = Alignment.CenterVertically,
                  ) {
                    Icon(
                      imageVector = Icons.Filled.Folder,
                      contentDescription = null,
                      tint = if (entry.accessible) {
                        MaterialTheme.colorScheme.onSurface
                      } else {
                        MaterialTheme.colorScheme.onSurfaceVariant
                      },
                      modifier = Modifier.size(20.dp),
                    )
                    Spacer(modifier = Modifier.width(10.dp))
                    Column(modifier = Modifier.weight(1f)) {
                      Text(
                        text = entry.name,
                        style = MaterialTheme.typography.bodyLarge,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                      )
                      if (!entry.accessible) {
                        Text(
                          text = strings.folderInaccessible,
                          style = MaterialTheme.typography.labelSmall,
                          color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                      }
                    }
                    if (entry.accessible) {
                      IconButton(
                        onClick = { pendingTrustPath = entry.path },
                        enabled = !uiState.isSaving,
                      ) {
                        Icon(imageVector = Icons.Filled.Add, contentDescription = strings.addTheater)
                      }
                    }
                  }
                }
              }
            }

            if (listing.truncated) {
              Text(
                text = strings.folderTruncated,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
          }
        }
      }
    }
    }
  }

  val trustPath = pendingTrustPath
  if (trustPath != null) {
    AlertDialog(
      onDismissRequest = { pendingTrustPath = null },
      title = { Text(strings.trustConfirmTitle) },
      text = { Text(strings.trustConfirmMessage(trustPath)) },
      confirmButton = {
        Button(
          onClick = {
            val selected = trustPath
            pendingTrustPath = null
            scope.launch {
              val ok = holder.linkTheater(selected)
              if (ok) onLinked()
            }
          },
          enabled = !uiState.isSaving,
        ) {
          Text(strings.trustConfirmAction)
        }
      },
      dismissButton = {
        TextButton(onClick = { pendingTrustPath = null }) {
          Text(strings.cancel)
        }
      },
    )
  }
}

// MARK: - 2-Step Delete Commodore Confirmation Dialog (C-P02 & A3)

@Composable
internal fun CommodoreDeleteDialog(
  session: ConsoleSessionHandle,
  commodoreId: String,
  fallbackName: String,
  avatarLooks: Map<String, AvatarLook>,
  isKorean: Boolean,
  onDismiss: () -> Unit,
  onDeleted: () -> Unit,
) {
  val scope = rememberCoroutineScope()
  val api = remember(session) { ProfileApi(session) }
  val strings = remember(isKorean) { ProfileStrings(if (isKorean) "ko" else "en") }

  var step by remember(commodoreId) { mutableIntStateOf(1) }
  var preview by remember(commodoreId) { mutableStateOf<ProfileDeletePreview?>(null) }
  var loading by remember(commodoreId) { mutableStateOf(true) }
  var loadFailed by remember(commodoreId) { mutableStateOf(false) }
  var blocked by remember(commodoreId) { mutableStateOf(false) }
  var busy by remember(commodoreId) { mutableStateOf(false) }
  var errorText by remember(commodoreId) { mutableStateOf<String?>(null) }
  var typedAlias by remember(commodoreId) { mutableStateOf("") }
  var attempt by remember(commodoreId) { mutableIntStateOf(0) }

  LaunchedEffect(commodoreId, attempt) {
    loading = true
    loadFailed = false
    errorText = null
    try {
      preview = api.previewDelete(commodoreId, strings.languageParam)
      blocked = false
    } catch (e: CancellationException) {
      throw e
    } catch (e: Throwable) {
      val code = (e as? ProfileApiException)?.serverCode
      if (code == "unknown_commodore") {
        onDeleted()
        return@LaunchedEffect
      }
      if (code == "commodore_deleting") {
        blocked = true
        errorText = strings.deleteInProgress
      } else {
        errorText = strings.errorMessage(e)
      }
      loadFailed = true
    } finally {
      loading = false
    }
  }

  val expectedName = preview?.confirmationAlias?.takeIf { it.isNotBlank() } ?: fallbackName
  val matched = preview != null && !loading && !loadFailed && !blocked &&
    ProfileConstants.matchesDeleteConfirmationAlias(typedAlias, preview!!.confirmationAlias)

  val submitDelete: () -> Unit = submit@{
    val current = preview ?: return@submit
    if (!matched || busy || blocked) return@submit
    busy = true
    errorText = null
    scope.launch {
      try {
        api.deleteCommodore(commodoreId, current.confirmationAlias, strings.languageParam)
        busy = false
        onDeleted()
      } catch (e: CancellationException) {
        busy = false
        throw e
      } catch (e: Throwable) {
        busy = false
        val code = (e as? ProfileApiException)?.serverCode
        when (code) {
          "unknown_commodore" -> onDeleted()
          "commodore_deleting" -> {
            blocked = true
            errorText = strings.deleteInProgress
          }
          "confirmation_mismatch" -> {
            typedAlias = ""
            errorText = strings.deleteRenamed
            attempt += 1
          }
          else -> errorText = strings.errorMessage(e)
        }
      }
    }
  }

  AlertDialog(
    onDismissRequest = { if (!busy) onDismiss() },
    title = { Text(strings.deleteTitle) },
    text = {
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
          MongleAvatarView(
            commodoreId = commodoreId,
            avatarLooks = avatarLooks,
            runPhase = null,
            runStep = null,
            fallbackInitial = expectedName.take(1).uppercase(),
            size = 40.dp,
          )
          Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
              text = strings.deleteQuestion(expectedName),
              style = MaterialTheme.typography.titleSmall,
              fontWeight = FontWeight.SemiBold,
            )
            if (step == 1) {
              Text(
                text = strings.deleteLead,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
            Text(
              text = strings.deleteIrreversible,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.error,
            )
          }
        }

        if (step == 1) {
          when {
            loading -> {
              Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                Text(strings.deletePreviewLoading, style = MaterialTheme.typography.bodySmall)
              }
            }
            loadFailed -> {
              Text(
                text = errorText ?: strings.errorMessage(IllegalStateException()),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
              )
              if (!blocked) {
                TextButton(onClick = { attempt += 1 }) { Text(strings.retry) }
              }
            }
            preview != null -> {
              val p = preview!!
              if (p.activeTurn) {
                Text(
                  text = "• ${strings.deleteActiveTurnWarning}",
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.error,
                )
              }
              if (p.runningSessions > 0) {
                Text(
                  text = "• ${strings.deleteRunningSessionsWarning(p.runningSessions)}",
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.error,
                )
              }
              if (p.legacyWarning) {
                Text(
                  text = "• ${strings.deleteLegacyWarning}",
                  style = MaterialTheme.typography.labelSmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
              }
              Box(Modifier.fillMaxWidth()) {
                Column(
                  modifier = Modifier.fillMaxWidth(),
                  verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                  Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(
                      text = strings.deleteDeletesHeading,
                      style = MaterialTheme.typography.labelMedium,
                      fontWeight = FontWeight.SemiBold,
                    )
                    if (p.diskBytes > 0L) {
                      Text(
                        text = strings.deleteImpactSize(p),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                      )
                    }
                  }
                  if (p.objectivesTotal > 0) {
                    val meta = buildList {
                      if (p.objectivesActive > 0) add(strings.deleteObjectivesActive(p.objectivesActive))
                      if (p.objectivesArchived > 0) add(strings.deleteObjectivesArchived(p.objectivesArchived))
                    }.joinToString(" · ")
                    val line = if (meta.isNotEmpty()) "${strings.deleteObjectivesRow(p.objectivesTotal)} ($meta)" else strings.deleteObjectivesRow(p.objectivesTotal)
                    Text("• $line", style = MaterialTheme.typography.bodySmall)
                    Text("• ${strings.deleteClaudeLogsRow}", style = MaterialTheme.typography.bodySmall)
                  }
                  Text("• ${strings.deleteCoreRow}", style = MaterialTheme.typography.bodySmall)
                  if (p.memoryEntries > 0) {
                    Text("• ${strings.deleteMemoryRow(p.memoryEntries)}", style = MaterialTheme.typography.bodySmall)
                  }
                }
              }
              Box(Modifier.fillMaxWidth()) {
                Column(
                  modifier = Modifier.fillMaxWidth(),
                  verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                  Text(
                    text = strings.deleteKeepsHeading,
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                  )
                  Text(
                    text = strings.deleteKeepLine,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                  )
                  if (p.theaterLabels.isNotEmpty()) {
                    Text(
                      text = strings.deleteKeepTheaters(p.theaterLabels),
                      style = MaterialTheme.typography.labelSmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                  }
                }
              }
            }
          }
        } else {
          // Step 2: Trimmed + Unicode NFC alias confirmation
          Text(
            text = strings.deleteConfirmPrompt(expectedName),
            style = MaterialTheme.typography.bodySmall,
          )
          OutlinedTextField(
            value = typedAlias,
            onValueChange = { typedAlias = it },
            singleLine = true,
            placeholder = { Text(expectedName) },
            enabled = !busy,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { submitDelete() }),
            modifier = Modifier.fillMaxWidth(),
          )
          if (errorText != null) {
            Text(
              text = errorText.orEmpty(),
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.error,
            )
          }
          if (loading) {
            Text(
              text = strings.deletePreviewLoading,
              style = MaterialTheme.typography.labelSmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        }
      }
    },
    confirmButton = {
      if (step == 1) {
        Button(
          onClick = {
            typedAlias = ""
            errorText = null
            step = 2
          },
          enabled = preview != null && !loading && !loadFailed && !blocked,
        ) {
          Text(strings.deleteNext)
        }
      } else {
        Button(
          onClick = submitDelete,
          enabled = matched && !busy && !blocked,
          colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error),
        ) {
          Text(if (busy) strings.deleteDeleting else strings.deleteConfirmButton)
        }
      }
    },
    dismissButton = {
      if (step == 1) {
        TextButton(onClick = onDismiss, enabled = !busy) {
          Text(strings.cancel)
        }
      } else {
        TextButton(
          onClick = {
            typedAlias = ""
            errorText = null
            step = 1
          },
          enabled = !busy,
        ) {
          Text(strings.deleteBack)
        }
      }
    },
  )
}
