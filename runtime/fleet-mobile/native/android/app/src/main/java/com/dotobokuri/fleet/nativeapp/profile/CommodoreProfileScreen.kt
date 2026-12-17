package com.dotobokuri.fleet.nativeapp.profile

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView
import kotlinx.coroutines.launch

@Composable
fun CommodoreProfileScreen(
  session: ConsoleSessionHandle,
  commodoreId: String,
) {
  val holder = remember(session, commodoreId) {
    CommodoreProfileStateHolder(session = session, commodoreId = commodoreId)
  }
  val uiState by holder.uiState.collectAsState()
  val scope = rememberCoroutineScope()
  val strings = uiState.strings

  var showAliasDialog by remember { mutableStateOf(false) }
  var showCommodoreModelDialog by remember { mutableStateOf(false) }
  var showCommanderModelDialog by remember { mutableStateOf(false) }
  var showFolderBrowserDialog by remember { mutableStateOf(false) }
  var showDeleteDialog by remember { mutableStateOf(false) }
  var pendingRemovalTheater by remember { mutableStateOf<ProfileTheaterSummary?>(null) }

  LaunchedEffect(holder) {
    holder.loadIfNeeded()
  }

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
        commodoreId = commodoreId,
        uiState = uiState,
        onRefresh = { scope.launch { holder.reload() } },
        onEditAlias = { showAliasDialog = true },
        onDescriptionChanged = holder::updateDescriptionDraft,
        onSaveDescription = { scope.launch { holder.saveDescription() } },
        onAddTheater = { showFolderBrowserDialog = true },
        onRequestRemoveTheater = { pendingRemovalTheater = it },
        onPickCommodoreModel = { showCommodoreModelDialog = true },
        onPickCommanderModel = { showCommanderModelDialog = true },
        onToggleAutoMemory = { next -> scope.launch { holder.setAutoMemory(next) } },
        onRequestDelete = { showDeleteDialog = true },
      )
    }
  }

  if (showAliasDialog) {
    ProfileAliasDialog(
      initialAlias = uiState.view?.state?.alias ?: "",
      strings = strings,
      isSaving = uiState.isSaving,
      onDismiss = { showAliasDialog = false },
      onSave = { nextAlias ->
        scope.launch {
          val ok = holder.saveAlias(nextAlias)
          if (ok) showAliasDialog = false
        }
      },
    )
  }

  val currentView = uiState.view
  if (showCommodoreModelDialog && currentView != null) {
    ProfileModelPickerDialog(
      title = strings.commodoreModelLabel,
      groups = uiState.agentRoster,
      currentModel = currentView.state.model,
      currentEffort = currentView.state.effort,
      currentSpeed = currentView.state.speed,
      fallbackLabel = "${currentView.defaults.model} · ${currentView.defaults.effort}",
      resetTitle = strings.useDefaultModel,
      strings = strings,
      isSaving = uiState.isSaving,
      onDismiss = { showCommodoreModelDialog = false },
      onApply = { model, effort, speed ->
        scope.launch {
          val ok = holder.saveCommodoreCoordinates(model, effort, speed)
          if (ok) showCommodoreModelDialog = false
        }
      },
    )
  }

  if (showCommanderModelDialog && currentView != null) {
    ProfileModelPickerDialog(
      title = strings.commanderModelLabel,
      groups = uiState.launchRoster,
      currentModel = currentView.state.commanderModel,
      currentEffort = currentView.state.commanderEffort,
      currentSpeed = currentView.state.commanderSpeed,
      fallbackLabel = strings.routingLabel,
      resetTitle = strings.useAutoRouting,
      strings = strings,
      isSaving = uiState.isSaving,
      onDismiss = { showCommanderModelDialog = false },
      onApply = { model, effort, speed ->
        scope.launch {
          val ok = holder.saveCommanderCoordinates(model, effort, speed)
          if (ok) showCommanderModelDialog = false
        }
      },
    )
  }

  if (showFolderBrowserDialog) {
    ProfileFolderBrowserDialog(
      holder = holder,
      uiState = uiState,
      onDismiss = { showFolderBrowserDialog = false },
      onLinked = { showFolderBrowserDialog = false },
    )
  }

  val theaterToRemove = pendingRemovalTheater
  if (theaterToRemove != null) {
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

  if (showDeleteDialog) {
    ProfileDeleteDialog(
      holder = holder,
      uiState = uiState,
      onDismiss = { showDeleteDialog = false },
      onDeleted = { showDeleteDialog = false },
    )
  }
}

@Composable
private fun ProfileContentBody(
  commodoreId: String,
  uiState: CommodoreProfileUiState,
  onRefresh: () -> Unit,
  onEditAlias: () -> Unit,
  onDescriptionChanged: (String) -> Unit,
  onSaveDescription: () -> Unit,
  onAddTheater: () -> Unit,
  onRequestRemoveTheater: (ProfileTheaterSummary) -> Unit,
  onPickCommodoreModel: () -> Unit,
  onPickCommanderModel: () -> Unit,
  onToggleAutoMemory: (Boolean) -> Unit,
  onRequestDelete: () -> Unit,
) {
  val strings = uiState.strings
  val view = uiState.view
  val displayName = uiState.displayName(commodoreId)

  Column(
    modifier = Modifier
      .fillMaxSize()
      .verticalScroll(rememberScrollState())
      .padding(horizontal = 16.dp, vertical = 12.dp),
    verticalArrangement = Arrangement.spacedBy(16.dp),
  ) {
    if (uiState.errorMessage != null) {
      Surface(
        shape = RoundedCornerShape(14.dp),
        color = MaterialTheme.colorScheme.errorContainer,
        modifier = Modifier.fillMaxWidth(),
      ) {
        Row(
          modifier = Modifier.padding(12.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Icon(
            imageVector = Icons.Filled.Warning,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onErrorContainer,
          )
          Text(
            text = uiState.errorMessage,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onErrorContainer,
          )
        }
      }
    } else if (uiState.statusNotice != null) {
      Surface(
        shape = RoundedCornerShape(14.dp),
        color = MaterialTheme.colorScheme.secondaryContainer,
        modifier = Modifier.fillMaxWidth(),
      ) {
        Row(
          modifier = Modifier.padding(12.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Icon(
            imageVector = Icons.Filled.CheckCircle,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSecondaryContainer,
          )
          Text(
            text = uiState.statusNotice,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSecondaryContainer,
          )
        }
      }
    }

    // Profile Header Card
    ProfileCard {
      Box(modifier = Modifier.fillMaxWidth()) {
        IconButton(
          onClick = onRefresh,
          enabled = !uiState.isLoading && !uiState.isSaving,
          modifier = Modifier
            .align(Alignment.TopEnd)
            .padding(4.dp),
        ) {
          Icon(
            imageVector = Icons.Filled.Refresh,
            contentDescription = strings.refresh,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }

        Column(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 20.dp),
          horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          MongleAvatarView(
            commodoreId = commodoreId,
            avatarLooks = emptyMap(),
            runPhase = view?.run?.phase,
            runStep = view?.run?.step,
            fallbackInitial = displayName.take(1).uppercase(),
            size = 84.dp,
          )

          Text(
            text = displayName,
            style = MaterialTheme.typography.titleLarge,
            fontWeight = FontWeight.SemiBold,
          )

          if (view != null) {
            Text(
              text = statusLabel(view, strings),
              style = MaterialTheme.typography.bodySmall,
              color = if (view.run.phase == "error") {
                MaterialTheme.colorScheme.error
              } else {
                MaterialTheme.colorScheme.onSurfaceVariant
              },
            )
            Text(
              text = strings.usageLine(view.run.sessionCount, view.run.costUsd, view.run.actions),
              style = MaterialTheme.typography.labelSmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }

          OutlinedButton(
            onClick = onEditAlias,
            enabled = !uiState.isSaving,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
          ) {
            Icon(
              imageVector = Icons.Filled.Edit,
              contentDescription = null,
              modifier = Modifier.size(16.dp),
            )
            Spacer(modifier = Modifier.width(6.dp))
            Text(strings.editName)
          }
        }
      }
    }

    // Description Section
    SectionCard(
      title = strings.descriptionSection,
      footer = strings.descriptionFooter(
        rev = view?.state?.descriptionRev ?: 0,
        count = uiState.descriptionDraft.length,
        max = ProfileConstants.MAX_DESCRIPTION_LENGTH,
      ),
    ) {
      BasicTextField(
        value = uiState.descriptionDraft,
        onValueChange = onDescriptionChanged,
        enabled = !uiState.isSaving,
        textStyle = MaterialTheme.typography.bodyLarge.copy(
          color = MaterialTheme.colorScheme.onSurface,
        ),
        cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
        modifier = Modifier
          .fillMaxWidth()
          .heightIn(min = 110.dp),
        decorationBox = { innerTextField ->
          Box(modifier = Modifier.fillMaxWidth()) {
            if (uiState.descriptionDraft.isEmpty()) {
              Text(
                text = strings.descriptionPlaceholder,
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
            innerTextField()
          }
        },
      )
      if (uiState.isDescriptionDirty) {
        HorizontalDivider(
          modifier = Modifier.padding(top = 12.dp, bottom = 8.dp),
          thickness = 0.5.dp,
          color = MaterialTheme.colorScheme.outlineVariant,
        )
        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.End,
        ) {
          Button(
            onClick = onSaveDescription,
            enabled = !uiState.isSaving,
          ) {
            Text(strings.save)
          }
        }
      }
    }

    // Theaters Section
    SectionCard(title = strings.theatersSection, footer = strings.theatersHint) {
      if (uiState.theaters.isEmpty()) {
        Text(
          text = strings.theatersEmpty,
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      } else {
        uiState.theaters.forEachIndexed { idx, theater ->
          if (idx > 0) {
            HorizontalDivider(
              modifier = Modifier.padding(vertical = 8.dp),
              thickness = 0.5.dp,
              color = MaterialTheme.colorScheme.outlineVariant,
            )
          }
          Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Column(modifier = Modifier.weight(1f)) {
              Text(
                text = theater.label,
                style = MaterialTheme.typography.bodyMedium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
              if (theater.isMissing) {
                Text(
                  text = strings.theaterMissing,
                  style = MaterialTheme.typography.labelSmall,
                  color = MaterialTheme.colorScheme.error,
                )
              }
            }
            TextButton(
              onClick = { onRequestRemoveTheater(theater) },
              enabled = !uiState.isSaving,
              colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
            ) {
              Text(strings.removeTheater)
            }
          }
        }
      }
      Spacer(modifier = Modifier.height(8.dp))
      OutlinedButton(
        onClick = onAddTheater,
        enabled = !uiState.isSaving,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(),
      ) {
        Icon(imageVector = Icons.Filled.Add, contentDescription = null, modifier = Modifier.size(18.dp))
        Spacer(modifier = Modifier.width(6.dp))
        Text(strings.addTheater)
      }
    }

    // Model Settings Section
    if (view != null) {
      SectionCard(title = strings.modelSection) {
        ProfileSettingRow(
          title = strings.commodoreModelLabel,
          subtitle = strings.commodoreModelHint,
          value = commodoreModelSummary(view),
          badge = if (view.state.model == null) strings.defaultTag else null,
          enabled = !uiState.isSaving,
          onClick = onPickCommodoreModel,
        )
        HorizontalDivider(
          modifier = Modifier.padding(vertical = 8.dp),
          thickness = 0.5.dp,
          color = MaterialTheme.colorScheme.outlineVariant,
        )
        ProfileSettingRow(
          title = strings.commanderModelLabel,
          subtitle = strings.commanderModelHint,
          value = commanderModelSummary(view, strings),
          badge = null,
          enabled = !uiState.isSaving,
          onClick = onPickCommanderModel,
        )
      }

      // Session Settings Section
      SectionCard(title = strings.sessionSection) {
        Row(
          modifier = Modifier.fillMaxWidth(),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Column(modifier = Modifier.weight(1f).padding(end = 12.dp)) {
            Text(
              text = strings.autoMemoryLabel,
              style = MaterialTheme.typography.bodyMedium,
              fontWeight = FontWeight.Medium,
            )
            Text(
              text = if (view.state.autoMemoryEnabled) strings.autoMemoryOnHint else strings.autoMemoryOffHint,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
          Switch(
            checked = view.state.autoMemoryEnabled,
            onCheckedChange = onToggleAutoMemory,
            enabled = !uiState.isSaving,
          )
        }
      }
    }

    // Danger Zone Section
    SectionCard(title = strings.dangerSection) {
      OutlinedButton(
        onClick = onRequestDelete,
        enabled = !uiState.isSaving,
        modifier = Modifier.fillMaxWidth(),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.error.copy(alpha = 0.35f)),
        colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error),
      ) {
        Icon(imageVector = Icons.Filled.Delete, contentDescription = null, modifier = Modifier.size(18.dp))
        Spacer(modifier = Modifier.width(6.dp))
        Text(strings.deleteCommodore)
      }
    }

    Spacer(modifier = Modifier.height(16.dp))
  }
}

@Composable
private fun ProfileCard(
  modifier: Modifier = Modifier,
  content: @Composable () -> Unit,
) {
  Surface(
    modifier = modifier.fillMaxWidth(),
    shape = RoundedCornerShape(16.dp),
    color = MaterialTheme.colorScheme.surfaceContainerLow,
    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
  ) {
    content()
  }
}

@Composable
private fun SectionCard(
  title: String,
  footer: String? = null,
  content: @Composable () -> Unit,
) {
  Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    Text(
      text = title,
      style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.padding(horizontal = 4.dp),
    )
    ProfileCard {
      Column(modifier = Modifier.fillMaxWidth().padding(14.dp)) {
        content()
      }
    }
    if (footer != null) {
      Text(
        text = footer,
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(horizontal = 4.dp),
      )
    }
  }
}

@Composable
private fun ProfileSettingRow(
  title: String,
  subtitle: String,
  value: String,
  badge: String?,
  enabled: Boolean,
  onClick: () -> Unit,
) {
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .clickable(enabled = enabled, onClick = onClick)
      .padding(vertical = 4.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Column(modifier = Modifier.weight(1f).padding(end = 8.dp)) {
      Text(text = title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
      Text(
        text = subtitle,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
    Column(horizontalAlignment = Alignment.End) {
      Text(
        text = value,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
      if (badge != null) {
        Text(
          text = badge,
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
    }
    Spacer(modifier = Modifier.width(4.dp))
    Icon(
      imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
      contentDescription = null,
      tint = MaterialTheme.colorScheme.onSurfaceVariant,
    )
  }
}

private fun statusLabel(view: ProfileCommodoreView, strings: ProfileStrings): String {
  if (!view.boardReady) return strings.boardUnavailable
  val mode = if (view.active) strings.statusAutonomous else strings.statusInactive
  return when (view.run.phase) {
    "turn" -> "$mode · ${strings.statusTurn}"
    "retrying" -> "$mode · ${strings.statusRetrying}"
    "error" -> "$mode · ${strings.statusError}"
    else -> mode
  }
}

private fun commodoreModelSummary(view: ProfileCommodoreView): String {
  val model = view.state.model ?: view.defaults.model
  val effort = view.state.effort ?: view.defaults.effort
  val parts = mutableListOf(model, effort)
  val speed = view.state.speed
  if (speed != null && speed != "standard") parts.add(speed)
  return parts.joinToString(" · ")
}

private fun commanderModelSummary(view: ProfileCommodoreView, strings: ProfileStrings): String {
  val model = view.state.commanderModel ?: return strings.routingLabel
  val parts = mutableListOf(model)
  view.state.commanderEffort?.let(parts::add)
  val speed = view.state.commanderSpeed
  if (speed != null && speed != "standard") parts.add(speed)
  return parts.joinToString(" · ")
}

// MARK: - Alias Edit Dialog

@Composable
private fun ProfileAliasDialog(
  initialAlias: String,
  strings: ProfileStrings,
  isSaving: Boolean,
  onDismiss: () -> Unit,
  onSave: (String?) -> Unit,
) {
  var draft by remember(initialAlias) { mutableStateOf(initialAlias) }

  AlertDialog(
    onDismissRequest = onDismiss,
    title = { Text(strings.editName) },
    text = {
      Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(
          value = draft,
          onValueChange = { draft = it },
          singleLine = true,
          placeholder = { Text(strings.nameFieldPlaceholder) },
          modifier = Modifier.fillMaxWidth(),
          enabled = !isSaving,
        )
        Text(
          text = strings.nameEditHint,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (draft.isNotEmpty()) {
          TextButton(
            onClick = { onSave(null) },
            enabled = !isSaving,
            colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
          ) {
            Text(strings.clearName)
          }
        }
      }
    },
    confirmButton = {
      Button(
        onClick = {
          val trimmed = draft.trim()
          onSave(trimmed.takeIf { it.isNotEmpty() })
        },
        enabled = !isSaving,
      ) {
        Text(strings.save)
      }
    },
    dismissButton = {
      TextButton(onClick = onDismiss, enabled = !isSaving) {
        Text(strings.cancel)
      }
    },
  )
}

// MARK: - Model Picker Dialog

@Composable
private fun ProfileModelPickerDialog(
  title: String,
  groups: List<ProfileModelGroup>,
  currentModel: String?,
  currentEffort: String?,
  currentSpeed: String?,
  fallbackLabel: String,
  resetTitle: String,
  strings: ProfileStrings,
  isSaving: Boolean,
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

  AlertDialog(
    onDismissRequest = onDismiss,
    title = { Text(title) },
    text = {
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .heightIn(max = 440.dp)
          .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        // Default / Routing reset row
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .clickable { selectedModel = null }
            .padding(vertical = 6.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Column(modifier = Modifier.weight(1f)) {
            Text(text = resetTitle, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
            Text(
              text = fallbackLabel,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
          if (selectedModel == null) {
            Icon(imageVector = Icons.Filled.Check, contentDescription = null)
          }
        }

        if (selectedModel != null) {
          HorizontalDivider()
          Text(
            text = strings.effortLabel,
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          Row(
            modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            availableEfforts.forEach { effort ->
              FilterChip(
                selected = selectedEffort == effort,
                onClick = { selectedEffort = effort },
                label = { Text(effort) },
              )
            }
          }

          if (selectedRow != null && (selectedRow.fastSupported || selectedRow.ultrafastSupported)) {
            Text(
              text = strings.speedLabel,
              style = MaterialTheme.typography.labelMedium,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Row(
              modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
              horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
              FilterChip(
                selected = selectedSpeed == "standard",
                onClick = { selectedSpeed = "standard" },
                label = { Text(strings.speedStandard) },
              )
              if (selectedRow.fastSupported) {
                FilterChip(
                  selected = selectedSpeed == "fast",
                  onClick = { selectedSpeed = "fast" },
                  label = { Text(strings.speedFast) },
                )
              }
              if (selectedRow.ultrafastSupported) {
                FilterChip(
                  selected = selectedSpeed == "ultrafast",
                  onClick = { selectedSpeed = "ultrafast" },
                  label = { Text(strings.speedUltrafast) },
                )
              }
            }
          }
        }

        HorizontalDivider()

        if (groups.isEmpty()) {
          Text(
            text = strings.rosterEmpty,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        } else {
          groups.forEach { group ->
            Text(
              text = group.label,
              style = MaterialTheme.typography.labelMedium,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            group.rows.forEach { row ->
              val isSelected = selectedModel == row.modelId || selectedModel == row.id
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .clickable {
                    selectedModel = row.modelId
                    val nextEffort = row.chips.firstOrNull { it.effort == selectedEffort }?.effort
                      ?: row.defaultEffort
                      ?: row.chips.firstOrNull()?.effort
                    if (nextEffort != null) selectedEffort = nextEffort
                    if (!row.fastSupported && !row.ultrafastSupported) {
                      selectedSpeed = "standard"
                    } else if (selectedSpeed == "ultrafast" && !row.ultrafastSupported) {
                      selectedSpeed = "standard"
                    } else if (selectedSpeed == "fast" && !row.fastSupported) {
                      selectedSpeed = "standard"
                    }
                  }
                  .padding(vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Column(modifier = Modifier.weight(1f)) {
                  Text(text = row.label, style = MaterialTheme.typography.bodyMedium)
                  Text(
                    text = row.modelId,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                  )
                }
                if (isSelected) {
                  Icon(imageVector = Icons.Filled.Check, contentDescription = null)
                }
              }
            }
          }
        }
      }
    },
    confirmButton = {
      Button(
        onClick = {
          val model = selectedModel
          if (model != null) {
            val speedToSend = if (selectedRow != null && (selectedRow.fastSupported || selectedRow.ultrafastSupported)) {
              selectedSpeed
            } else {
              null
            }
            onApply(model, selectedEffort, speedToSend)
          } else {
            onApply(null, null, null)
          }
        },
        enabled = !isSaving,
      ) {
        Text(strings.save)
      }
    },
    dismissButton = {
      TextButton(onClick = onDismiss, enabled = !isSaving) {
        Text(strings.cancel)
      }
    },
  )
}

// MARK: - Folder Browser Dialog with Explicit Trust Confirmation

@Composable
private fun ProfileFolderBrowserDialog(
  holder: CommodoreProfileStateHolder,
  uiState: CommodoreProfileUiState,
  onDismiss: () -> Unit,
  onLinked: () -> Unit,
) {
  val scope = rememberCoroutineScope()
  val strings = uiState.strings
  var filterText by remember { mutableStateOf("") }
  var pendingTrustPath by remember { mutableStateOf<String?>(null) }

  LaunchedEffect(Unit) {
    holder.loadFolders(null)
  }

  val listing = uiState.folderListing
  val filteredEntries = remember(listing, filterText) {
    val entries = listing?.entries.orEmpty()
    val needle = filterText.trim().lowercase()
    if (needle.isEmpty()) entries else entries.filter { it.name.lowercase().contains(needle) }
  }

  AlertDialog(
    onDismissRequest = onDismiss,
    title = { Text(strings.folderBrowserTitle) },
    text = {
      Column(
        modifier = Modifier.fillMaxWidth().heightIn(max = 440.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        if (uiState.folderErrorMessage != null) {
          Text(
            text = uiState.folderErrorMessage,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.error,
          )
        }

        if (uiState.isLoadingFolders && listing == null) {
          Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
            Text(strings.loading, style = MaterialTheme.typography.bodySmall)
          }
        } else if (listing != null) {
          Text(
            text = listing.path,
            style = MaterialTheme.typography.labelSmall,
            fontFamily = FontFamily.Monospace,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )

          Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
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
            Button(
              onClick = { pendingTrustPath = listing.path },
              enabled = !uiState.isSaving,
            ) {
              Text(strings.folderUseCurrent)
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

          OutlinedTextField(
            value = filterText,
            onValueChange = { filterText = it },
            singleLine = true,
            placeholder = { Text(strings.folderFilterPlaceholder) },
            modifier = Modifier.fillMaxWidth(),
          )

          if (filteredEntries.isEmpty()) {
            Text(
              text = strings.folderNoSubfolders,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          } else {
            LazyColumn(
              modifier = Modifier.fillMaxWidth().weight(1f, fill = false),
            ) {
              items(filteredEntries, key = { it.path }) { entry ->
                Row(
                  modifier = Modifier
                    .fillMaxWidth()
                    .clickable(enabled = entry.accessible) {
                      filterText = ""
                      scope.launch { holder.loadFolders(entry.path) }
                    }
                    .padding(vertical = 8.dp),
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
                    modifier = Modifier.size(18.dp),
                  )
                  Spacer(modifier = Modifier.width(8.dp))
                  Column(modifier = Modifier.weight(1f)) {
                    Text(
                      text = entry.name,
                      style = MaterialTheme.typography.bodyMedium,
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
    },
    confirmButton = {
      TextButton(onClick = onDismiss) {
        Text(strings.close)
      }
    },
  )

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

// MARK: - Delete Commodore Confirmation Dialog

@Composable
private fun ProfileDeleteDialog(
  holder: CommodoreProfileStateHolder,
  uiState: CommodoreProfileUiState,
  onDismiss: () -> Unit,
  onDeleted: () -> Unit,
) {
  val scope = rememberCoroutineScope()
  val strings = uiState.strings
  var typedAlias by remember { mutableStateOf("") }

  LaunchedEffect(Unit) {
    holder.loadDeletePreview()
  }

  val preview = uiState.deletePreview
  val canConfirm = preview != null && !uiState.isSaving && typedAlias == preview.confirmationAlias

  AlertDialog(
    onDismissRequest = onDismiss,
    title = { Text(strings.deleteTitle) },
    text = {
      Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(
          text = strings.deletePreservesTheaters,
          style = MaterialTheme.typography.bodySmall,
        )

        if (uiState.deleteErrorMessage != null) {
          Text(
            text = uiState.deleteErrorMessage,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.error,
          )
        }

        if (uiState.isLoadingDeletePreview) {
          Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
            Text(strings.deletePreviewLoading, style = MaterialTheme.typography.bodySmall)
          }
        } else if (preview != null) {
          Text(
            text = strings.deleteImpactSummary(preview),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          if (preview.activeTurn) {
            Text(
              text = strings.deleteActiveTurnWarning,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.error,
            )
          }
          if (preview.legacyWarning) {
            Text(
              text = strings.deleteLegacyWarning,
              style = MaterialTheme.typography.labelSmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
          OutlinedTextField(
            value = typedAlias,
            onValueChange = { typedAlias = it },
            singleLine = true,
            placeholder = { Text(preview.confirmationAlias) },
            modifier = Modifier.fillMaxWidth(),
            enabled = !uiState.isSaving,
          )
          Text(
            text = strings.deleteConfirmPrompt(preview.confirmationAlias),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }
    },
    confirmButton = {
      Button(
        onClick = {
          scope.launch {
            val ok = holder.confirmDelete(typedAlias)
            if (ok) onDeleted()
          }
        },
        enabled = canConfirm,
        colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error),
      ) {
        Text(strings.deleteConfirmButton)
      }
    },
    dismissButton = {
      TextButton(onClick = onDismiss, enabled = !uiState.isSaving) {
        Text(strings.cancel)
      }
    },
  )
}
