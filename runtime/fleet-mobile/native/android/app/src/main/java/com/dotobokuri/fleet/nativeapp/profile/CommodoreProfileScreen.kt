package com.dotobokuri.fleet.nativeapp.profile

import androidx.compose.foundation.BorderStroke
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
import androidx.compose.foundation.layout.height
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInParent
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
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@Composable
fun CommodoreProfileScreen(
  session: ConsoleSessionHandle,
  commodoreId: String,
  avatarLooks: Map<String, AvatarLook> = emptyMap(),
  showsDescription: Boolean = false,
  focusTheaters: Boolean = false,
  openFolderBrowserOnStart: Boolean = false,
  onDeleted: (() -> Unit)? = null,
) {
  val holder = remember(session, commodoreId) {
    CommodoreProfileStateHolder(session = session, commodoreId = commodoreId)
  }
  val uiState by holder.uiState.collectAsState()
  val scope = rememberCoroutineScope()
  val strings = uiState.strings
  val canEdit = session.isValid && session.accessGrade == ConsoleEntry.ACCESS_FULL

  var showCommodoreModelDialog by remember { mutableStateOf(false) }
  var showCommanderModelDialog by remember { mutableStateOf(false) }
  var showFolderBrowserDialog by remember(openFolderBrowserOnStart) { mutableStateOf(openFolderBrowserOnStart && canEdit) }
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
        avatarLooks = avatarLooks,
        uiState = uiState,
        canEdit = canEdit,
        showsDescription = showsDescription,
        focusTheaters = focusTheaters,
        onRefresh = { scope.launch { holder.reload() } },
        onDescriptionChanged = holder::updateDescriptionDraft,
        onSaveDescription = { scope.launch { holder.saveDescription() } },
        onAddTheater = { if (canEdit) showFolderBrowserDialog = true },
        onRequestRemoveTheater = { if (canEdit) pendingRemovalTheater = it },
        onPickCommodoreModel = { if (canEdit) showCommodoreModelDialog = true },
        onPickCommanderModel = { if (canEdit) showCommanderModelDialog = true },
        onRequestDelete = { if (canEdit) showDeleteDialog = true },
      )
    }
  }

  val currentView = uiState.view
  if (showCommodoreModelDialog && currentView != null && canEdit) {
    val defaultName = ProfileConstants.resolveModelDisplayName(currentView.defaults.model, uiState.agentRoster)
    val defaultEffort = ProfileConstants.effortWord(currentView.defaults.effort)
    ProfileModelPickerDialog(
      title = strings.commodoreModelLabel,
      groups = uiState.agentRoster,
      currentModel = currentView.state.model,
      currentEffort = currentView.state.effort,
      currentSpeed = currentView.state.speed,
      fallbackLabel = "$defaultName · $defaultEffort",
      resetTitle = strings.useDefaultModel,
      strings = strings,
      isSaving = uiState.isSaving,
      roleThreshold = uiState.routingPoolSummary?.thresholds?.overseer,
      onDismiss = { showCommodoreModelDialog = false },
      onApply = { model, effort, speed ->
        scope.launch {
          val ok = holder.saveCommodoreCoordinates(model, effort, speed)
          if (ok) showCommodoreModelDialog = false
        }
      },
    )
  }

  if (showCommanderModelDialog && currentView != null && canEdit) {
    ProfileModelPickerDialog(
      title = strings.commanderModelLabel,
      groups = uiState.launchRoster,
      currentModel = currentView.state.commanderModel,
      currentEffort = currentView.state.commanderEffort,
      currentSpeed = currentView.state.commanderSpeed,
      fallbackLabel = strings.routingHint,
      resetTitle = strings.useAutoRouting,
      strings = strings,
      isSaving = uiState.isSaving,
      roleThreshold = uiState.routingPoolSummary?.thresholds?.lead,
      routingPoolSummary = uiState.routingPoolSummary,
      onDismiss = { showCommanderModelDialog = false },
      onApply = { model, effort, speed ->
        scope.launch {
          val ok = holder.saveCommanderCoordinates(model, effort, speed)
          if (ok) showCommanderModelDialog = false
        }
      },
    )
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

@Composable
private fun ProfileContentBody(
  commodoreId: String,
  avatarLooks: Map<String, AvatarLook>,
  uiState: CommodoreProfileUiState,
  canEdit: Boolean,
  showsDescription: Boolean,
  focusTheaters: Boolean,
  onRefresh: () -> Unit,
  onDescriptionChanged: (String) -> Unit,
  onSaveDescription: () -> Unit,
  onAddTheater: () -> Unit,
  onRequestRemoveTheater: (ProfileTheaterSummary) -> Unit,
  onPickCommodoreModel: () -> Unit,
  onPickCommanderModel: () -> Unit,
  onRequestDelete: () -> Unit,
) {
  val strings = uiState.strings
  val view = uiState.view
  val displayName = uiState.displayName(commodoreId)
  val scrollState = rememberScrollState()
  var theatersOffsetPx by remember { mutableIntStateOf(0) }
  var scrolledToTheaters by remember(commodoreId, focusTheaters) { mutableStateOf(false) }

  LaunchedEffect(focusTheaters, theatersOffsetPx, uiState.view != null) {
    if (focusTheaters && !scrolledToTheaters && theatersOffsetPx > 0) {
      scrolledToTheaters = true
      scrollState.animateScrollTo(theatersOffsetPx)
    }
  }

  Column(
    modifier = Modifier
      .fillMaxSize()
      .verticalScroll(scrollState)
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

    // Profile Header Card (uses actual avatarLooks; no duplicate "이름 편집" button)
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
            avatarLooks = avatarLooks,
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
        }
      }
    }

    // Optional Description Section (off by default — unified in CommodoreDetailInfo)
    if (showsDescription) {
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
          enabled = canEdit && !uiState.isSaving,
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
        if (canEdit && uiState.isDescriptionDirty) {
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
    }

    // Theaters Section (positioned right below header, directly scrolled to when focusTheaters=true)
    Box(
      modifier = Modifier
        .fillMaxWidth()
        .onGloballyPositioned { coords ->
          theatersOffsetPx = coords.positionInParent().y.roundToInt().coerceAtLeast(0)
        },
    ) {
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
              if (canEdit) {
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
        }
        if (canEdit) {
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
      }
    }

    // Model Settings Section
    if (view != null) {
      SectionCard(title = strings.modelSection) {
        ProfileSettingRow(
          title = strings.commodoreModelLabel,
          subtitle = strings.commodoreModelHint,
          value = commodoreModelSummary(view, uiState.agentRoster, strings),
          badge = if (view.state.model == null) strings.defaultTag else null,
          enabled = canEdit && !uiState.isSaving,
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
          value = commanderModelSummary(view, uiState.launchRoster, strings),
          badge = null,
          enabled = canEdit && !uiState.isSaving,
          onClick = onPickCommanderModel,
        )
      }
    }

    // Danger Zone Section (writable only)
    if (canEdit) {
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
          .heightIn(max = 460.dp)
          .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        // Default / Routing reset row
        Column(
          modifier = Modifier
            .fillMaxWidth()
            .clickable { selectedModel = null }
            .padding(vertical = 6.dp),
          verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Row(
            modifier = Modifier.fillMaxWidth(),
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
          if (routingPoolSummary != null && !routingPoolSummary.unavailable) {
            RoutingPoolSummaryNote(
              summary = routingPoolSummary,
              leadThreshold = roleThreshold ?: routingPoolSummary.thresholds?.lead,
              strings = strings,
            )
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
                label = { Text(ProfileConstants.effortWord(effort)) },
              )
            }
          }
          if (selectedRow != null && roleThreshold != null) {
            val scores = selectedRow.intelligenceScores
            val score = scores[selectedEffort]
            val pick = ProfileConstants.lowestQualifyingEffort(scores, selectedRow.effortLadder, roleThreshold)
            if (score != null) {
              val readout = when {
                score >= roleThreshold -> strings.intelScoreOk(score)
                pick != null -> strings.intelScoreBelow(score, ProfileConstants.effortWord(pick.first))
                else -> strings.intelScorePlain(score)
              }
              Text(
                text = readout,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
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
              val displayName = row.label.takeIf { it.isNotBlank() } ?: ProfileConstants.prettyModelId(row.modelId)
              val ladder = row.effortLadder
              val scores = row.intelligenceScores
              val pick = if (roleThreshold != null && scores.isNotEmpty()) {
                ProfileConstants.lowestQualifyingEffort(scores, ladder, roleThreshold)
              } else null
              val onlyTop = pick != null && ladder.indexOf(pick.first) == ladder.lastIndex
              val badgeText = when {
                pick != null -> {
                  val word = ProfileConstants.effortWord(pick.first)
                  if (onlyTop) strings.intelRecOnly(word) else strings.intelRecFrom(word)
                }
                ladder.isNotEmpty() -> strings.intelSupportLevels(ladder.size)
                else -> strings.intelNoEffort
              }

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
                  .padding(vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                  Text(
                    text = displayName,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                  )
                  Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                  ) {
                    Text(
                      text = if (pick != null) "◆ $badgeText" else badgeText,
                      style = MaterialTheme.typography.labelSmall,
                      color = if (pick != null) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                    )
                    if (roleThreshold != null && ladder.isNotEmpty()) {
                      IntelligenceMiniBars(
                        ladder = ladder,
                        scores = scores,
                        threshold = roleThreshold,
                      )
                    }
                  }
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

@Composable
private fun IntelligenceMiniBars(
  ladder: List<String>,
  scores: Map<String, Int>,
  threshold: Int,
) {
  val metColor = MaterialTheme.colorScheme.primary
  val subColor = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.45f)
  val emptyColor = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f)
  Row(
    verticalAlignment = Alignment.Bottom,
    horizontalArrangement = Arrangement.spacedBy(2.dp),
    modifier = Modifier.height(14.dp),
  ) {
    ProfileConstants.EFFORT_BAR_AXIS.forEach { effort ->
      if (effort !in ladder) {
        Box(
          modifier = Modifier
            .width(3.dp)
            .height(2.dp)
            .clip(RoundedCornerShape(1.dp))
            .background(emptyColor),
        )
      } else {
        val score = scores[effort]
        if (score == null) {
          Box(
            modifier = Modifier
              .width(3.dp)
              .height(4.dp)
              .clip(RoundedCornerShape(1.dp))
              .background(emptyColor),
          )
        } else {
          val ratio = ((score.coerceIn(10, 70) - 10) / 60f)
          val h = (2f + ratio * 12f).dp
          Box(
            modifier = Modifier
              .width(3.dp)
              .height(h)
              .clip(RoundedCornerShape(1.dp))
              .background(if (score >= threshold) metColor else subColor),
          )
        }
      }
    }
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
      append("◆ ")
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
  Surface(
    shape = RoundedCornerShape(10.dp),
    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f),
    modifier = Modifier.fillMaxWidth(),
  ) {
    Text(
      text = text,
      style = MaterialTheme.typography.labelSmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
    )
  }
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

  Dialog(
    onDismissRequest = onDismiss,
    properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
  ) {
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
        // Top header bar
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 8.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          IconButton(onClick = onDismiss) {
            Icon(imageVector = Icons.Filled.Close, contentDescription = strings.close)
          }
          Text(
            text = strings.folderBrowserTitle,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
          )
          if (listing != null) {
            Button(
              onClick = { pendingTrustPath = listing.path },
              enabled = !uiState.isSaving && !uiState.isLoadingFolders,
            ) {
              Text(strings.folderUseCurrent)
            }
          }
        }
        HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)

        Column(
          modifier = Modifier
            .weight(1f)
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 12.dp),
          verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          if (uiState.folderErrorMessage != null) {
            Surface(
              shape = RoundedCornerShape(10.dp),
              color = MaterialTheme.colorScheme.errorContainer,
              modifier = Modifier.fillMaxWidth(),
            ) {
              Text(
                text = uiState.folderErrorMessage,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onErrorContainer,
                modifier = Modifier.padding(10.dp),
              )
            }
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
                shape = RoundedCornerShape(12.dp),
                color = MaterialTheme.colorScheme.surfaceContainerLow,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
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
                      .padding(vertical = 10.dp),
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
                  HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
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
              Surface(
                shape = RoundedCornerShape(10.dp),
                color = MaterialTheme.colorScheme.surfaceContainerLow,
                modifier = Modifier.fillMaxWidth(),
              ) {
                Column(
                  modifier = Modifier.padding(10.dp),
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
              Surface(
                shape = RoundedCornerShape(10.dp),
                color = MaterialTheme.colorScheme.surfaceContainerLow,
                modifier = Modifier.fillMaxWidth(),
              ) {
                Column(
                  modifier = Modifier.padding(10.dp),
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
