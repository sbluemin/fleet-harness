package com.dotobokuri.fleet.nativeapp.settings

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ArrowDownward
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens
import java.util.Locale
import kotlin.math.roundToInt

private data class PoolEntryDisplay(
  val entry: RoutingPoolEntry,
  val providerId: String,
  val name: String,
  val contextWindow: Int?,
  val ladder: List<String>,
  val fastSupported: Boolean,
  val ultrafastSupported: Boolean,
  val waitingForLogin: Boolean,
  val resting: Boolean,
)

/** Keeps the undo offer above the scrolling pool or catalog, where the removal happened. */
@Composable
internal fun WithPoolUndo(
  controller: SettingsConsoleExtrasController,
  strings: SettingsStrings,
  content: @Composable () -> Unit,
) {
  val state by controller.state.collectAsState()
  Box(modifier = Modifier.fillMaxSize()) {
    ScrollableSectionBody(content)
    state.routingPoolUndo?.let { removal ->
      UndoBar(
        text = strings.detail.removed(removal.modelName),
        actionLabel = strings.detail.undo,
        onUndo = controller::undoPoolRemoval,
        modifier = Modifier.align(Alignment.BottomCenter).imePadding().padding(16.dp),
      )
    }
  }
}

/** The pool itself, grouped by provider in Console's order. Adding and connecting happen on their own screens. */
@Composable
internal fun RoutingPoolContent(
  settings: SettingsAgentSettings,
  quotaSummary: SettingsQuotaSummary?,
  modelGroups: List<SettingsModelGroup>,
  canEdit: Boolean,
  strings: SettingsStrings,
  controller: SettingsConsoleExtrasController,
  onOpenProviders: () -> Unit,
) {
  val poolEntries = settings.modelPool.models.mapNotNull { entry ->
    val found = settings.findCatalogModel(entry.id)
    val providerId = found?.first?.id ?: settings.providerIdForModel(entry.id) ?: return@mapNotNull null
    val model = found?.second
    val waitingForLogin = !settings.isProviderVisible(providerId)
    val scopes = SettingsQuotaRules.quotaScopesForModel(entry.id, modelGroups)
    val resting = !waitingForLogin && SettingsQuotaRules.isModelResting(quotaSummary?.provider(providerId), scopes)
    PoolEntryDisplay(
      entry = entry,
      providerId = providerId,
      name = model?.name ?: entry.id,
      contextWindow = model?.contextWindow,
      ladder = model?.effortLevels ?: emptyList(),
      fastSupported = model?.fastSupported == true,
      ultrafastSupported = model?.ultrafastSupported == true,
      waitingForLogin = waitingForLogin,
      resting = resting,
    )
  }
  val groupedPool = poolEntries
    .groupBy { it.providerId }
    .entries
    .sortedBy { SettingsRoutingPoolCodec.providerRank(it.key) }
  val activePriority = settings.modelPool.providerPriority.filter { id -> poolEntries.any { it.providerId == id } }
  val waiting = poolEntries.filter { it.waitingForLogin }

  if (waiting.isNotEmpty()) {
    ExtrasNotice(
      text = strings.detail.waiting(
        count = waiting.size,
        providers = waiting.map { it.providerId }.distinct().joinToString(", ") { strings.providerDisplayName(it) },
      ),
      tone = NoticeTone.WARNING,
      actionLabel = strings.detail.openProviders,
      onAction = onOpenProviders,
    )
  }

  if (activePriority.isNotEmpty()) {
    val order = activePriority.withIndex().joinToString(" · ") { "${it.index + 1} ${strings.providerDisplayName(it.value)}" }
    Text(
      text = "${strings.routingPoolPreferFirst}: $order",
      style = MaterialTheme.typography.labelMedium,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.padding(horizontal = 4.dp),
    )
  }

  if (groupedPool.isEmpty()) {
    ExtrasCard {
      Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(
          text = strings.routingPoolEmptyTitle,
          style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
          color = MaterialTheme.colorScheme.onSurface,
        )
        Text(
          text = strings.routingPoolEmptyBody,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
    }
    return
  }

  groupedPool.forEach { (providerId, items) ->
    val priorityIndex = activePriority.indexOf(providerId)
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
      ProviderHeader(providerId, quotaSummary, strings) {
        PreferFirstChip(
          label = strings.routingPoolPreferFirst,
          rank = if (priorityIndex >= 0) priorityIndex + 1 else null,
          enabled = canEdit,
          onClick = { controller.togglePoolProviderPriority(providerId) },
        )
      }
      ExtrasCard {
        items.forEachIndexed { index, item ->
          if (index > 0) HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
          PoolModelRow(
            item = item,
            canMoveUp = index > 0,
            canMoveDown = index < items.lastIndex,
            showMoveControls = items.size > 1,
            controlsEnabled = canEdit,
            strings = strings,
            onMoveUp = { controller.movePoolModel(item.entry.id, RoutingPoolMoveDirection.UP) },
            onMoveDown = { controller.movePoolModel(item.entry.id, RoutingPoolMoveDirection.DOWN) },
            onRemove = { controller.removePoolModel(item.entry.id) },
            onToggleEffort = { level -> controller.togglePoolEffort(item.entry.id, level) },
            onSelectSpeed = { speed -> controller.selectPoolSpeed(item.entry.id, speed) },
          )
        }
      }
    }
  }

  Text(
    text = strings.routingPoolEffortsBaseHint,
    style = MaterialTheme.typography.bodySmall,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
    modifier = Modifier.padding(horizontal = 4.dp),
  )
}

@Composable
private fun ProviderHeader(
  providerId: String,
  quotaSummary: SettingsQuotaSummary?,
  strings: SettingsStrings,
  trailing: @Composable () -> Unit,
) {
  Row(
    modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Text(
      text = strings.providerDisplayName(providerId),
      style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    SettingsQuotaRules.badge(quotaSummary?.provider(providerId))?.let { QuotaBadgePill(it, strings) }
    Spacer(modifier = Modifier.weight(1f))
    trailing()
  }
}

/** Search, narrow by provider, and tap a row to add or remove it. */
@Composable
internal fun SettingsCatalogContent(
  controller: SettingsConsoleExtrasController,
  strings: SettingsStrings,
  onOpenProviders: () -> Unit,
) {
  val state by controller.state.collectAsState()
  WatchConsoleExtras(controller, state.sessionEpoch)
  val settings = state.agentSettings ?: return
  val detail = strings.detail
  var query by rememberSaveable { mutableStateOf("") }
  var providerFilter by rememberSaveable { mutableStateOf<String?>(null) }
  val poolIds = settings.modelPool.models.mapTo(hashSetOf()) { it.id }
  val available = settings.catalogProviders.filter { settings.isProviderVisible(it.id) && it.models.isNotEmpty() }
  val activeFilter = providerFilter?.takeIf { id -> available.any { it.id == id } }
  val visible = available
    .filter { activeFilter == null || it.id == activeFilter }
    .map { provider ->
      provider to provider.models.filter {
        catalogMatches(query, provider.id, strings.providerDisplayName(provider.id), it.name, it.id)
      }
    }
    .filter { it.second.isNotEmpty() }

  Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
    if (state.isReadOnlySession) ExtrasNotice(detail.readOnlyBanner)
    if (state.routingPoolSaveError != null) ExtrasNotice(strings.routingPoolSaveFailed, NoticeTone.ERROR)
    if (available.isEmpty()) {
      ExtrasNotice(strings.routingPoolCatalogEmpty, actionLabel = detail.openProviders, onAction = onOpenProviders)
      return@Column
    }

    OutlinedTextField(
      value = query,
      onValueChange = { query = it },
      placeholder = { Text(detail.searchPlaceholder) },
      leadingIcon = { Icon(Icons.Rounded.Search, contentDescription = null) },
      trailingIcon = {
        if (query.isNotEmpty()) {
          IconButton(onClick = { query = "" }) { Icon(Icons.Rounded.Close, contentDescription = strings.searchClearLabel) }
        }
      },
      singleLine = true,
      shape = RoundedCornerShape(16.dp),
      keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
      modifier = Modifier.fillMaxWidth(),
    )

    Row(
      modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      FilterChip(
        selected = activeFilter == null,
        onClick = { providerFilter = null },
        label = { Text(detail.filterAll) },
      )
      available.forEach { provider ->
        FilterChip(
          selected = activeFilter == provider.id,
          onClick = { providerFilter = provider.id },
          label = { Text(strings.providerDisplayName(provider.id)) },
        )
      }
    }

    if (visible.isEmpty()) ExtrasNotice(detail.searchEmpty)
    visible.forEach { (provider, models) ->
      Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        ProviderHeader(provider.id, state.quotaSummary, strings) {
          Text(
            text = strings.modelsCountLabel(models.size),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
        ExtrasCard {
          models.forEachIndexed { index, model ->
            if (index > 0) HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
            val isInPool = model.id in poolIds
            CatalogModelRow(
              model = model,
              isInPool = isInPool,
              controlsEnabled = state.canWriteSession,
              strings = strings,
              onToggle = { if (isInPool) controller.removePoolModel(model.id) else controller.addPoolModel(model.id) },
            )
          }
        }
      }
    }
  }
}

/** Every space-separated word must appear somewhere in the provider, name or id. */
internal fun catalogMatches(query: String, vararg fields: String): Boolean {
  val text = fields.joinToString(" ").lowercase(Locale.ROOT)
  return query.trim().lowercase(Locale.ROOT).split(Regex("\\s+")).all { it in text }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PoolModelRow(
  item: PoolEntryDisplay,
  canMoveUp: Boolean,
  canMoveDown: Boolean,
  showMoveControls: Boolean,
  controlsEnabled: Boolean,
  strings: SettingsStrings,
  onMoveUp: () -> Unit,
  onMoveDown: () -> Unit,
  onRemove: () -> Unit,
  onToggleEffort: (String) -> Unit,
  onSelectSpeed: (RoutingPoolSpeed) -> Unit,
) {
  Column(
    modifier = Modifier
      .fillMaxWidth()
      .padding(horizontal = 16.dp, vertical = 12.dp),
    verticalArrangement = Arrangement.spacedBy(10.dp),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth(),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      Column(
        modifier = Modifier.weight(1f),
        verticalArrangement = Arrangement.spacedBy(4.dp),
      ) {
        FlowRow(
          horizontalArrangement = Arrangement.spacedBy(6.dp),
          verticalArrangement = Arrangement.spacedBy(4.dp),
          itemVerticalAlignment = Alignment.CenterVertically,
        ) {
          Text(
            text = item.name,
            style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
            color = MaterialTheme.colorScheme.onSurface,
          )
          item.contextWindow?.takeIf { it > 0 }?.let { ctx ->
            InfoPill(formatContextWindow(ctx))
          }
          if (item.waitingForLogin) {
            InfoPill(
              text = strings.routingPoolWaitingLogin,
              container = LocalFleetTokens.current.warnGlow,
              content = LocalFleetTokens.current.warnInk,
            )
          } else if (item.resting) {
            InfoPill(
              text = strings.detail.routingPoolResting,
              container = LocalFleetTokens.current.coralGlow,
              content = LocalFleetTokens.current.coralInk,
            )
          }
        }
      }

      if (showMoveControls) {
        IconButton(
          onClick = onMoveUp,
          enabled = controlsEnabled && canMoveUp,
          modifier = Modifier.size(40.dp),
        ) {
          Icon(
            imageVector = Icons.Rounded.ArrowUpward,
            contentDescription = strings.routingPoolMoveUpLabel,
            modifier = Modifier.size(16.dp),
          )
        }
        IconButton(
          onClick = onMoveDown,
          enabled = controlsEnabled && canMoveDown,
          modifier = Modifier.size(40.dp),
        ) {
          Icon(
            imageVector = Icons.Rounded.ArrowDownward,
            contentDescription = strings.routingPoolMoveDownLabel,
            modifier = Modifier.size(16.dp),
          )
        }
      }

      IconButton(
        onClick = onRemove,
        enabled = controlsEnabled,
        modifier = Modifier.size(40.dp),
      ) {
        Icon(
          imageVector = Icons.Rounded.Close,
          contentDescription = strings.routingPoolRemoveLabel,
          modifier = Modifier.size(16.dp),
        )
      }
    }

    if (item.ladder.isNotEmpty()) {
      val exposed = item.entry.efforts ?: item.ladder
      Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
          text = strings.routingPoolEffortsLabel,
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Row(
          modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          item.ladder.forEach { level ->
            val isBase = level in SettingsRoutingPoolCodec.baseEfforts
            val isSelected = isBase || level in exposed
            SelectablePill(
              text = level.uppercase(Locale.ROOT),
              selected = isSelected,
              locked = isBase,
              enabled = controlsEnabled && !isBase,
              onClick = { onToggleEffort(level) },
            )
          }
        }
      }
    }

    if (item.fastSupported || item.ultrafastSupported) {
      val speedOptions = buildList {
        add(RoutingPoolSpeed.STANDARD)
        if (item.fastSupported) add(RoutingPoolSpeed.FAST)
        if (item.ultrafastSupported) add(RoutingPoolSpeed.ULTRAFAST)
      }
      Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
          text = strings.routingPoolSpeedLabel,
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        FlowRow(
          horizontalArrangement = Arrangement.spacedBy(6.dp),
          verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          speedOptions.forEach { option ->
            SelectablePill(
              text = strings.routingPoolSpeedText(option),
              selected = item.entry.speed == option,
              locked = false,
              enabled = controlsEnabled,
              onClick = { onSelectSpeed(option) },
            )
          }
        }
      }
    }
  }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CatalogModelRow(
  model: RoutingCatalogModel,
  isInPool: Boolean,
  controlsEnabled: Boolean,
  strings: SettingsStrings,
  onToggle: () -> Unit,
) {
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .toggleable(value = isInPool, enabled = controlsEnabled, role = Role.Checkbox, onValueChange = { onToggle() })
      .padding(horizontal = 16.dp, vertical = 12.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Column(
      modifier = Modifier.weight(1f),
      verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
      FlowRow(
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
        itemVerticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = model.name,
          style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
          color = MaterialTheme.colorScheme.onSurface,
        )
        model.contextWindow?.takeIf { it > 0 }?.let { ctx ->
          InfoPill(formatContextWindow(ctx))
        }
      }
      if (!model.description.isNullOrBlank()) {
        Text(
          text = model.description,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
      } else if (model.effortLevels.isNotEmpty()) {
        Text(
          text = model.effortLevels.joinToString(" · "),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
    }

    Surface(
      shape = CircleShape,
      color = if (isInPool) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.primaryContainer,
      modifier = Modifier.alpha(if (controlsEnabled) 1f else 0.45f),
    ) {
      Text(
        text = if (isInPool) strings.routingPoolAddedButton else strings.routingPoolAddButton,
        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
        color = if (isInPool) MaterialTheme.colorScheme.onSecondaryContainer else MaterialTheme.colorScheme.onPrimaryContainer,
        modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
      )
    }
  }
}

@Composable
private fun PreferFirstChip(
  label: String,
  rank: Int?,
  enabled: Boolean,
  onClick: () -> Unit,
) {
  val active = rank != null
  Surface(
    shape = CircleShape,
    color = if (active) MaterialTheme.colorScheme.primaryContainer else Color.Transparent,
    border = if (active) null else BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    modifier = Modifier
      .alpha(if (enabled) 1f else 0.45f)
      .clip(CircleShape)
      .clickable(enabled = enabled, role = Role.Button, onClick = onClick),
  ) {
    Row(
      modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
      if (rank != null) {
        Text(
          text = rank.toString(),
          style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
          color = MaterialTheme.colorScheme.onPrimaryContainer,
        )
      }
      Text(
        text = label,
        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
        color = if (active) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
  }
}

@Composable
private fun SelectablePill(
  text: String,
  selected: Boolean,
  locked: Boolean,
  enabled: Boolean,
  onClick: () -> Unit,
) {
  val container = when {
    selected && locked -> MaterialTheme.colorScheme.surfaceVariant
    selected -> MaterialTheme.colorScheme.primaryContainer
    else -> Color.Transparent
  }
  val content = when {
    selected && locked -> MaterialTheme.colorScheme.onSurfaceVariant
    selected -> MaterialTheme.colorScheme.onPrimaryContainer
    else -> MaterialTheme.colorScheme.onSurfaceVariant
  }
  val border = if (selected) null else BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
  val alpha = if (enabled || locked) 1f else 0.45f

  Surface(
    shape = RoundedCornerShape(8.dp),
    color = container,
    border = border,
    modifier = Modifier
      .alpha(alpha)
      .clip(RoundedCornerShape(8.dp))
      .then(
        if (!locked) {
          Modifier.clickable(enabled = enabled, role = Role.Button, onClick = onClick)
        } else {
          Modifier
        },
      ),
  ) {
    Box(
      modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
      contentAlignment = Alignment.Center,
    ) {
      Text(
        text = text,
        style = MaterialTheme.typography.labelSmall.copy(
          fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
        ),
        color = content,
      )
    }
  }
}

internal fun formatContextWindow(contextWindow: Int): String =
  if (contextWindow >= 1_000_000) "${contextWindow / 1_000_000}M" else "${(contextWindow / 1000.0).roundToInt()}K"
