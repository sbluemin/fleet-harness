package com.dotobokuri.fleet.nativeapp.settings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.PopupProperties
import java.util.Locale
import kotlin.math.roundToInt

/** The routing pool first. Adding models, sign-in, CLI versions and compact timing each open their own screen. */
@Composable
internal fun SettingsModelsDetailContent(
  controller: SettingsConsoleExtrasController,
  strings: SettingsStrings,
  onOpenCatalog: () -> Unit,
  onOpenProviders: () -> Unit,
  onOpenRuntimes: () -> Unit,
  onOpenCompact: () -> Unit,
) {
  val state by controller.state.collectAsState()
  val detail = strings.detail
  val settings = state.agentSettings
  val refreshing = state.agentSettingsLoading || state.modelsLoading || state.quotaLoading

  WatchConsoleExtras(controller, state.sessionEpoch)
  LaunchedEffect(state.sessionEpoch) {
    controller.loadAgentSettings()
    controller.loadModelRoster()
  }
  LaunchedEffect(state.sessionEpoch, state.agentSettingsError) {
    if (state.agentSettingsError != null) controller.loadModelRoster()
  }

  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(14.dp),
  ) {
    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
      Text(
        text = when {
          state.routingPoolSaving -> strings.savingStatus
          settings != null -> {
            val usable = settings.modelPool.models.count { entry ->
              val providerId = settings.providerIdForModel(entry.id) ?: return@count false
              if (!settings.isProviderVisible(providerId)) return@count false
              val scopes = SettingsQuotaRules.quotaScopesForModel(entry.id, state.modelGroups)
              !SettingsQuotaRules.isModelResting(state.quotaSummary?.provider(providerId), scopes)
            }
            strings.routingPoolSummary(settings.modelPool.models.size, usable)
          }
          else -> ""
        },
        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
        color = MaterialTheme.colorScheme.onSurface,
        modifier = Modifier.weight(1f).padding(start = 4.dp),
      )
      RefreshIconButton(
        label = strings.usageRefresh,
        busy = refreshing,
        enabled = !refreshing && !state.routingPoolSaving && !state.compactSaving,
        onClick = {
          controller.loadAgentSettings(force = true)
          controller.loadQuotaSummary(force = true)
          controller.loadModelRoster(force = true)
        },
      )
    }

    Text(
      text = strings.routingPoolLede,
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.padding(horizontal = 4.dp),
    )

    if (state.isReadOnlySession) ExtrasNotice(detail.readOnlyBanner)
    if (state.routingPoolSaveError != null) ExtrasNotice(strings.routingPoolSaveFailed, NoticeTone.ERROR)
    if (state.agentSettingsError != null) {
      ExtrasErrorBanner(
        message = if (settings != null || state.modelGroups.isEmpty()) strings.modelsLoadFailed else detail.rosterFallback,
        retryLabel = strings.retryAction,
        onRetry = { controller.loadAgentSettings(force = true) },
        retryEnabled = !state.agentSettingsLoading,
      )
    }

    if (settings != null) {
      RoutingPoolContent(
        settings = settings,
        quotaSummary = state.quotaSummary,
        modelGroups = state.modelGroups,
        canEdit = state.canWriteSession,
        strings = strings,
        controller = controller,
        onOpenProviders = onOpenProviders,
      )
      Button(onClick = onOpenCatalog, modifier = Modifier.fillMaxWidth()) {
        Icon(Icons.Rounded.Add, contentDescription = null, modifier = Modifier.size(18.dp))
        Text(text = strings.routingPoolAddHead, modifier = Modifier.padding(start = 8.dp))
      }
    } else if (state.agentSettingsLoading || state.agentSettingsError == null) {
      ExtrasNotice(strings.routingPoolLoading)
    } else {
      RosterFallbackContent(state, strings)
    }

    ExtrasCard {
      if (settings != null) {
        val total = settings.catalogProviders.size
        val connected = settings.catalogProviders.count { settings.isProviderVisible(it.id) }
        NavigationRow(detail.providersTitle, detail.connectedCount(connected, total), onOpenProviders)
      } else {
        NavigationRow(detail.providersTitle, null, onOpenProviders)
      }
      HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
      NavigationRow(detail.runtimesTitle, null, onOpenRuntimes)
      if (settings != null) {
        HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
        NavigationRow(detail.compactTitle, detail.compactSummary(settings.compactCeiling), onOpenCompact)
      }
    }
  }
}

@Composable
private fun NavigationRow(title: String, value: String?, onClick: () -> Unit) {
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .clickable(role = Role.Button, onClick = onClick)
      .defaultMinSize(minHeight = 52.dp)
      .padding(horizontal = 16.dp, vertical = 8.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Text(
      text = title,
      style = MaterialTheme.typography.bodyLarge,
      color = MaterialTheme.colorScheme.onSurface,
      modifier = Modifier.weight(1f),
    )
    if (value != null) {
      Text(text = value, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    Icon(
      imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
      contentDescription = null,
      tint = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.size(18.dp),
    )
  }
}

/** Launchable models only, read-only, while Console cannot return its routing settings. */
@Composable
private fun RosterFallbackContent(state: SettingsConsoleExtrasState, strings: SettingsStrings) {
  if (state.modelGroups.isEmpty()) {
    ExtrasNotice(if (state.modelsLoading) strings.modelsLoading else strings.modelsEmpty)
    return
  }
  state.modelGroups.forEach { group ->
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
      Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = group.label,
          style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.weight(1f),
        )
        Text(
          text = strings.modelsCountLabel(group.rows.size),
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
      ExtrasCard {
        group.rows.forEachIndexed { index, row ->
          if (index > 0) HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
          Column(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
          ) {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
              Text(
                text = row.label,
                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.weight(1f),
              )
              row.contextWindow?.takeIf { it > 0 }?.let { InfoPill(formatContextWindow(it)) }
            }
            if (row.efforts.isNotEmpty()) {
              Text(
                text = row.efforts.joinToString(" · "),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
          }
        }
      }
    }
  }
}

@Composable
internal fun SettingsCompactContent(controller: SettingsConsoleExtrasController, strings: SettingsStrings) {
  val state by controller.state.collectAsState()
  val settings = state.agentSettings ?: return
  val detail = strings.detail
  val ceiling = settings.compactCeiling
  val enabled = state.canWriteSession && !state.compactSaving
  // The slider moves on screen only. Letting go saves once.
  var dragged by remember(ceiling) { mutableStateOf<Int?>(null) }
  val shown = dragged?.let(CompactCeiling::Percent) ?: ceiling

  val previews = settings.modelPool.models.mapNotNull { entry ->
    settings.findCatalogModel(entry.id)?.let { (provider, model) -> CompactPreviewModel(provider.id, model) }
  }
    .ifEmpty {
      settings.catalogProviders.flatMap { provider ->
        provider.models.map { model -> CompactPreviewModel(provider.id, model) }
      }
    }
    .filter { (it.model.contextWindow ?: 0) > 0 }
  var previewId by rememberSaveable { mutableStateOf<String?>(null) }
  val preview = previews.firstOrNull { it.model.id == previewId } ?: previews.firstOrNull()
  val window = preview?.model?.contextWindow ?: CompactCeiling.DEFAULT_WINDOW
  val trigger = shown.triggerTokens(window)
  val percent = CompactCeiling.shownPercent(window, trigger)
  val autoTrigger = CompactCeiling.Auto.triggerTokens(window)

  Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
    Text(
      text = detail.compactHelp,
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.padding(horizontal = 4.dp),
    )
    if (state.isReadOnlySession) ExtrasNotice(strings.readOnlyHint)
    if (state.compactSaveFailed) ExtrasNotice(detail.compactSaveFailed, NoticeTone.ERROR)

    ExtrasCard {
      Column(modifier = Modifier.selectableGroup()) {
        CompactOption(detail.compactAuto, detail.compactAutoDetail, ceiling == CompactCeiling.Auto, enabled) {
          controller.saveCompactCeiling(CompactCeiling.Auto)
        }
        HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
        CompactOption(detail.compactEarly, null, ceiling == CompactCeiling.Early, enabled) {
          controller.saveCompactCeiling(CompactCeiling.Early)
        }
        HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
        CompactOption(detail.compactLate, null, ceiling == CompactCeiling.Late, enabled) {
          controller.saveCompactCeiling(CompactCeiling.Late)
        }
        HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
        CompactOption(
          title = detail.compactCustom,
          value = (shown as? CompactCeiling.Percent)?.let { "${it.value}%" } ?: "70–99%",
          selected = ceiling is CompactCeiling.Percent,
          enabled = enabled,
        ) {
          controller.saveCompactCeiling(CompactCeiling.Percent(ceiling.percent ?: 94))
        }
      }
      if (ceiling is CompactCeiling.Percent) {
        Slider(
          value = (dragged ?: ceiling.value).toFloat(),
          onValueChange = { dragged = it.roundToInt() },
          onValueChangeFinished = { dragged?.let { controller.saveCompactCeiling(CompactCeiling.Percent(it)) } },
          valueRange = CompactCeiling.MIN_PERCENT.toFloat()..CompactCeiling.MAX_PERCENT.toFloat(),
          enabled = enabled,
          modifier = Modifier
            .padding(horizontal = 16.dp)
            .semantics {
              contentDescription = detail.compactCustom
              stateDescription = "${dragged ?: ceiling.value}%"
            },
        )
      }
    }

    if (previews.isNotEmpty()) {
      PreviewPicker(previews, preview, strings) { previewId = it }
    }
    ExtrasCard {
      ReadoutRow(detail.compactAt, formatTokens(trigger))
      HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
      ReadoutRow(detail.compactRatio, "$percent%")
      HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
      ReadoutRow(if (preview == null) detail.compactDefaultPreview else detail.compactWindow, formatTokens(window))
    }
    when {
      CompactCeiling.isCrowded(window, trigger) -> ExtrasNotice(detail.compactCrowded, NoticeTone.WARNING)
      shown.percent == CompactCeiling.Late.percent && trigger < autoTrigger ->
        ExtrasNotice(detail.compactLateBeforeAuto(formatTokens(trigger), formatTokens(autoTrigger)))
    }
  }
}

@Composable
private fun CompactOption(title: String, value: String?, selected: Boolean, enabled: Boolean, onSelect: () -> Unit) {
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .selectable(selected = selected, enabled = enabled, role = Role.RadioButton, onClick = onSelect)
      .defaultMinSize(minHeight = 52.dp)
      .padding(horizontal = 16.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    RadioButton(selected = selected, onClick = null, enabled = enabled)
    Text(
      text = title,
      style = MaterialTheme.typography.bodyLarge,
      color = MaterialTheme.colorScheme.onSurface,
      modifier = Modifier.weight(1f),
    )
    if (value != null) {
      Text(text = value, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
  }
}

private data class CompactPreviewModel(
  val providerId: String,
  val model: RoutingCatalogModel,
)

/** Changes only what this screen calculates with, never a saved setting. */
@Composable
private fun PreviewPicker(
  models: List<CompactPreviewModel>,
  selected: CompactPreviewModel?,
  strings: SettingsStrings,
  onSelect: (String) -> Unit,
) {
  var open by remember { mutableStateOf(false) }
  val duplicateNames = remember(models) {
    models.groupingBy { it.model.name }.eachCount().filterValues { it > 1 }.keys
  }
  fun labelFor(item: CompactPreviewModel): String =
    if (item.model.name in duplicateNames) {
      "${item.model.name} (${strings.providerDisplayName(item.providerId)})"
    } else {
      item.model.name
    }

  Row(
    modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Text(
      text = strings.detail.compactPreviewModel,
      style = MaterialTheme.typography.bodyMedium,
      color = MaterialTheme.colorScheme.onSurface,
      modifier = Modifier.weight(1f),
    )
    Column {
      OutlinedButton(onClick = { open = true }) {
        Text(selected?.let(::labelFor).orEmpty())
        Icon(Icons.Rounded.ExpandMore, contentDescription = null, modifier = Modifier.size(18.dp))
      }
      DropdownMenu(
        expanded = open,
        onDismissRequest = { open = false },
        properties = PopupProperties(focusable = false),
      ) {
        models.forEach { item ->
          DropdownMenuItem(
            text = { Text("${labelFor(item)} · ${formatContextWindow(item.model.contextWindow ?: 0)}") },
            onClick = {
              onSelect(item.model.id)
              open = false
            },
          )
        }
      }
    }
  }
}

@Composable
private fun ReadoutRow(label: String, value: String) {
  Row(
    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 13.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Text(
      text = label,
      style = MaterialTheme.typography.bodyMedium,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.weight(1f),
    )
    Text(
      text = value,
      style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
      color = MaterialTheme.colorScheme.onSurface,
    )
  }
}

private fun formatTokens(tokens: Int): String =
  if (tokens >= 1_000_000) {
    String.format(Locale.US, "%.2f", tokens / 1_000_000.0).trimEnd('0').trimEnd('.') + "M"
  } else {
    "${(tokens / 1000.0).roundToInt()}K"
  }
