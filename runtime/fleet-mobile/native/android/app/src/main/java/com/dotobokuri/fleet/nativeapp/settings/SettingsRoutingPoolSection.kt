package com.dotobokuri.fleet.nativeapp.settings

import androidx.compose.foundation.layout.heightIn
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.SwapVert
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import com.dotobokuri.fleet.nativeapp.ui.FleetChoiceRow
import com.dotobokuri.fleet.nativeapp.ui.FleetGroupDivider
import com.dotobokuri.fleet.nativeapp.ui.FleetGroupNote
import com.dotobokuri.fleet.nativeapp.ui.FleetGroupRow
import com.dotobokuri.fleet.nativeapp.ui.FleetSectionLabel
import com.dotobokuri.fleet.nativeapp.ui.FleetSheet
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ArrowDownward
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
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

  var openId by rememberSaveable { mutableStateOf<String?>(null) }
  groupedPool.forEach { (providerId, items) ->
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
      ProviderHeader(providerId, quotaSummary, strings)
      ExtrasCard {
        items.forEachIndexed { index, item ->
          if (index > 0) FleetGroupDivider()
          PoolModelRow(
            item = item,
            canMoveUp = canEdit && index > 0,
            canMoveDown = canEdit && index < items.lastIndex,
            canRemove = canEdit,
            strings = strings,
            onMove = { controller.movePoolModel(item.entry.id, it) },
            onRemove = { controller.removePoolModel(item.entry.id) },
            onOpen = { openId = item.entry.id },
          )
        }
      }
    }
  }

  // The sheet reads the live entry, so every change shows at once. A removed model closes it.
  val open = poolEntries.firstOrNull { it.entry.id == openId } ?: return
  val siblings = groupedPool.first { it.key == open.providerId }.value
  val position = siblings.indexOf(open)
  PoolModelSheet(
    item = open,
    canEdit = canEdit,
    canMoveUp = position > 0,
    canMoveDown = position < siblings.lastIndex,
    strings = strings,
    onMove = { controller.movePoolModel(open.entry.id, it) },
    onRemove = {
      openId = null
      controller.removePoolModel(open.entry.id)
    },
    onToggleEffort = { controller.togglePoolEffort(open.entry.id, it) },
    onSelectSpeed = { controller.selectPoolSpeed(open.entry.id, it) },
    onDismiss = { openId = null },
  )
}

/** Which providers routing tries first. Each tap adds or removes one, and the value shows the order. */
@Composable
internal fun PreferredProvidersRow(
  settings: SettingsAgentSettings,
  canEdit: Boolean,
  strings: SettingsStrings,
  controller: SettingsConsoleExtrasController,
) {
  val providers = settings.modelPool.models
    .mapNotNull { settings.findCatalogModel(it.id)?.first?.id ?: settings.providerIdForModel(it.id) }
    .distinct()
    .sortedBy(SettingsRoutingPoolCodec::providerRank)
  if (providers.isEmpty()) return
  val order = settings.modelPool.providerPriority.filter { it in providers }
  var open by rememberSaveable { mutableStateOf(false) }
  FleetGroupDivider(start = 50.dp)
  FleetGroupRow(
    title = strings.detail.preferTitle,
    icon = Icons.Rounded.SwapVert,
    value = order.joinToString(" · ") { strings.providerDisplayName(it) }.ifEmpty { strings.detail.preferNone },
    onClick = { open = true },
  )
  if (!open) return
  FleetSheet(strings.detail.preferTitle, { open = false }) {
    providers.forEach { id ->
      val rank = order.indexOf(id)
      FleetChoiceRow(
        title = strings.providerDisplayName(id),
        subtitle = if (rank >= 0 && order.size > 1) "${rank + 1}" else null,
        isSelected = rank >= 0,
        enabled = canEdit,
        role = Role.Checkbox,
        onClick = { controller.togglePoolProviderPriority(id) },
      )
    }
    FleetGroupNote(strings.detail.preferNote, Modifier.padding(horizontal = 4.dp, vertical = 8.dp))
  }
}

@Composable
private fun ProviderHeader(providerId: String, quotaSummary: SettingsQuotaSummary?, strings: SettingsStrings) {
  Row(
    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.SpaceBetween,
  ) {
    FleetSectionLabel(strings.providerDisplayName(providerId))
    SettingsQuotaRules.badge(quotaSummary?.provider(providerId))?.let { QuotaBadgeText(it, strings) }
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

  Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(24.dp)) {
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
        ProviderHeader(provider.id, state.quotaSummary, strings)
        ExtrasCard {
          models.forEachIndexed { index, model ->
            if (index > 0) FleetGroupDivider()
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

private fun PoolEntryDisplay.exposedEfforts(): List<String> {
  val exposed = entry.efforts ?: ladder
  return ladder.filter { it in SettingsRoutingPoolCodec.baseEfforts || it in exposed }
}

/** The name and the strongest effort in use. A model that cannot run right now says why instead. */
@Composable
private fun PoolModelRow(
  item: PoolEntryDisplay,
  canMoveUp: Boolean,
  canMoveDown: Boolean,
  canRemove: Boolean,
  strings: SettingsStrings,
  onMove: (RoutingPoolMoveDirection) -> Unit,
  onRemove: () -> Unit,
  onOpen: () -> Unit,
) {
  val tokens = LocalFleetTokens.current
  val (value, color) = when {
    item.waitingForLogin -> strings.routingPoolWaitingLogin to tokens.warnInk
    item.resting -> strings.detail.routingPoolResting to tokens.coralInk
    else -> listOfNotNull(
      item.exposedEfforts().lastOrNull()?.uppercase(Locale.ROOT),
      item.entry.speed.takeIf { it != RoutingPoolSpeed.STANDARD }?.let(strings::routingPoolSpeedText),
    ).joinToString(" · ") to tokens.textSecondary
  }
  FleetGroupRow(
    title = item.name,
    value = value,
    valueColor = color,
    onClick = onOpen,
    modifier = Modifier.semantics {
      customActions = buildList {
        if (canMoveUp) add(CustomAccessibilityAction(strings.routingPoolMoveUpLabel) { onMove(RoutingPoolMoveDirection.UP); true })
        if (canMoveDown) add(CustomAccessibilityAction(strings.routingPoolMoveDownLabel) { onMove(RoutingPoolMoveDirection.DOWN); true })
        if (canRemove) add(CustomAccessibilityAction(strings.routingPoolRemoveLabel) { onRemove(); true })
      }
    },
  )
}

@Composable
private fun PoolModelSheet(
  item: PoolEntryDisplay,
  canEdit: Boolean,
  canMoveUp: Boolean,
  canMoveDown: Boolean,
  strings: SettingsStrings,
  onMove: (RoutingPoolMoveDirection) -> Unit,
  onRemove: () -> Unit,
  onToggleEffort: (String) -> Unit,
  onSelectSpeed: (RoutingPoolSpeed) -> Unit,
  onDismiss: () -> Unit,
) {
  val label = Modifier.padding(start = 20.dp, end = 20.dp, top = 16.dp, bottom = 4.dp)
  val window = item.contextWindow?.takeIf { it > 0 }?.let { " · ${formatContextWindow(it)}" }.orEmpty()
  FleetSheet(item.name + window, onDismiss) {
    if (item.ladder.isNotEmpty()) {
      val exposed = item.exposedEfforts()
      FleetSectionLabel(strings.routingPoolEffortsLabel, label)
      item.ladder.forEach { level ->
        FleetChoiceRow(
          title = level.uppercase(Locale.ROOT),
          isSelected = level in exposed,
          enabled = canEdit && level !in SettingsRoutingPoolCodec.baseEfforts,
          role = Role.Checkbox,
          onClick = { onToggleEffort(level) },
        )
      }
      FleetGroupNote(strings.routingPoolEffortsBaseHint, Modifier.padding(horizontal = 4.dp, vertical = 4.dp))
    }
    if (item.fastSupported || item.ultrafastSupported) {
      FleetSectionLabel(strings.routingPoolSpeedLabel, label)
      val speeds = buildList {
        add(RoutingPoolSpeed.STANDARD)
        if (item.fastSupported) add(RoutingPoolSpeed.FAST)
        if (item.ultrafastSupported) add(RoutingPoolSpeed.ULTRAFAST)
      }
      speeds.forEach { speed ->
        FleetChoiceRow(
          title = strings.routingPoolSpeedText(speed),
          isSelected = item.entry.speed == speed,
          enabled = canEdit,
          onClick = { onSelectSpeed(speed) },
        )
      }
    }
    if (canEdit) {
      if (canMoveUp || canMoveDown) {
        FleetSectionLabel(strings.detail.orderLabel, label)
        SheetAction(Icons.Rounded.ArrowUpward, strings.routingPoolMoveUpLabel, canMoveUp) { onMove(RoutingPoolMoveDirection.UP) }
        SheetAction(Icons.Rounded.ArrowDownward, strings.routingPoolMoveDownLabel, canMoveDown) { onMove(RoutingPoolMoveDirection.DOWN) }
      }
      SheetAction(Icons.Rounded.Close, strings.routingPoolRemoveLabel, danger = true, onClick = onRemove)
    }
  }
}

@Composable
private fun SheetAction(icon: ImageVector, label: String, enabled: Boolean = true, danger: Boolean = false, onClick: () -> Unit) {
  val tokens = LocalFleetTokens.current
  val ink = (if (danger) tokens.coralInk else tokens.textPrimary).copy(alpha = if (enabled) 1f else 0.38f)
  Row(
    Modifier
      .fillMaxWidth()
      .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
      .heightIn(min = 52.dp)
      .padding(horizontal = 20.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Icon(icon, null, Modifier.size(22.dp), tint = ink)
    Text(label, style = MaterialTheme.typography.bodyLarge, color = ink)
  }
}

@Composable
private fun CatalogModelRow(
  model: RoutingCatalogModel,
  isInPool: Boolean,
  controlsEnabled: Boolean,
  strings: SettingsStrings,
  onToggle: () -> Unit,
) {
  val tokens = LocalFleetTokens.current
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .toggleable(value = isInPool, enabled = controlsEnabled, role = Role.Checkbox, onValueChange = { onToggle() })
      .semantics { stateDescription = if (isInPool) strings.detail.addedState else strings.detail.addState }
      .alpha(if (controlsEnabled) 1f else 0.5f)
      .heightIn(min = 54.dp)
      .padding(horizontal = 16.dp, vertical = 8.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Column(Modifier.weight(1f)) {
      Text(model.name, style = MaterialTheme.typography.bodyLarge, color = tokens.textPrimary)
      val fact = model.description?.takeIf { it.isNotBlank() }
        ?: model.contextWindow?.takeIf { it > 0 }?.let(::formatContextWindow)
      if (fact != null) {
        Text(
          fact, style = MaterialTheme.typography.bodySmall, color = tokens.textSecondary,
          maxLines = 1, overflow = TextOverflow.Ellipsis,
        )
      }
    }
    Icon(
      if (isInPool) Icons.Rounded.Check else Icons.Rounded.Add, null, Modifier.size(22.dp),
      tint = if (isInPool) tokens.textPrimary else tokens.textSecondary,
    )
  }
}

internal fun formatContextWindow(contextWindow: Int): String =
  if (contextWindow >= 1_000_000) "${contextWindow / 1_000_000}M" else "${(contextWindow / 1000.0).roundToInt()}K"
