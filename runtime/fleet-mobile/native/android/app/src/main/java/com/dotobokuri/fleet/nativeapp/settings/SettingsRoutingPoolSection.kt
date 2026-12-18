package com.dotobokuri.fleet.nativeapp.settings

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ArrowDownward
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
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
)

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun RoutingPoolManagementContent(
  settings: SettingsAgentSettings,
  quotaSummary: SettingsQuotaSummary?,
  canEdit: Boolean,
  saving: Boolean,
  strings: SettingsStrings,
  onAddModel: (String) -> Unit,
  onRemoveModel: (String) -> Unit,
  onToggleEffort: (String, String) -> Unit,
  onSelectSpeed: (String, RoutingPoolSpeed) -> Unit,
  onToggleProviderPriority: (String) -> Unit,
  onMoveModel: (String, RoutingPoolMoveDirection) -> Unit,
) {
  val controlsEnabled = canEdit && !saving
  val catalogById = settings.catalogProviders
    .flatMap { provider -> provider.models.map { model -> model.id to (provider.id to model) } }
    .toMap()

  val poolEntries = settings.modelPool.models.mapNotNull { entry ->
    val found = catalogById[entry.id]
    val providerId = found?.first ?: settings.providerIdForModel(entry.id) ?: return@mapNotNull null
    val model = found?.second
    PoolEntryDisplay(
      entry = entry,
      providerId = providerId,
      name = model?.name ?: entry.id,
      contextWindow = model?.contextWindow,
      ladder = model?.effortLevels ?: emptyList(),
      fastSupported = model?.fastSupported == true,
      ultrafastSupported = model?.ultrafastSupported == true,
      waitingForLogin = !settings.isProviderVisible(providerId),
    )
  }

  val groupedPool = poolEntries
    .groupBy { it.providerId }
    .entries
    .sortedBy { SettingsRoutingPoolCodec.providerRank(it.key) }

  val poolModelIds = settings.modelPool.models.mapTo(hashSetOf()) { it.id }
  val poolProviderIds = poolEntries.mapTo(hashSetOf()) { it.providerId }
  val activePriority = settings.modelPool.providerPriority.filter { it in poolProviderIds }
  val usableCount = poolEntries.count { !it.waitingForLogin }

  val quotaBadgeByProvider = buildProviderQuotaBadges(quotaSummary, strings)

  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(16.dp),
  ) {
    // Summary & section lede
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = strings.routingPoolHead,
          style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.onSurface,
          modifier = Modifier.weight(1f),
        )
        if (saving) {
          CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp)
          Spacer(modifier = Modifier.width(6.dp))
          Text(
            text = strings.savingStatus,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        } else {
          Text(
            text = strings.routingPoolSummary(poolEntries.size, usableCount),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }
      Text(
        text = strings.routingPoolLede,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }

    // Active pool grouped by provider
    if (groupedPool.isEmpty()) {
      ExtrasCard {
        Column(
          modifier = Modifier
            .fillMaxWidth()
            .padding(16.dp),
          verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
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
    } else {
      groupedPool.forEach { (providerId, items) ->
        val priorityIndex = activePriority.indexOf(providerId)
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Text(
              text = strings.providerDisplayName(providerId),
              style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            quotaBadgeByProvider[providerId]?.let { badge ->
              SmallInfoPill(
                text = badge,
                containerColor = MaterialTheme.colorScheme.surfaceVariant,
                contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
            Spacer(modifier = Modifier.weight(1f))
            PreferFirstChip(
              label = strings.routingPoolPreferFirst,
              rank = if (priorityIndex >= 0) priorityIndex + 1 else null,
              enabled = controlsEnabled,
              onClick = { onToggleProviderPriority(providerId) },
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
                controlsEnabled = controlsEnabled,
                strings = strings,
                onMoveUp = { onMoveModel(item.entry.id, RoutingPoolMoveDirection.UP) },
                onMoveDown = { onMoveModel(item.entry.id, RoutingPoolMoveDirection.DOWN) },
                onRemove = { onRemoveModel(item.entry.id) },
                onToggleEffort = { level -> onToggleEffort(item.entry.id, level) },
                onSelectSpeed = { speed -> onSelectSpeed(item.entry.id, speed) },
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

    // Catalog / Add models section
    Spacer(modifier = Modifier.height(2.dp))
    Text(
      text = strings.routingPoolAddHead,
      style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
      color = MaterialTheme.colorScheme.onSurface,
    )

    val visibleCatalogProviders = settings.catalogProviders
      .filter { settings.isProviderVisible(it.id) && it.models.isNotEmpty() }

    if (visibleCatalogProviders.isEmpty()) {
      ExtrasCard {
        Text(
          text = strings.routingPoolCatalogEmpty,
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.padding(16.dp),
        )
      }
    } else {
      visibleCatalogProviders.forEach { provider ->
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(
              text = strings.providerDisplayName(provider.id),
              style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.weight(1f),
            )
            Text(
              text = strings.modelsCountLabel(provider.models.size),
              style = MaterialTheme.typography.labelSmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }

          ExtrasCard {
            provider.models.forEachIndexed { index, model ->
              if (index > 0) HorizontalDivider(modifier = Modifier.padding(start = 16.dp))
              val isInPool = model.id in poolModelIds
              CatalogModelRow(
                model = model,
                isInPool = isInPool,
                controlsEnabled = controlsEnabled,
                strings = strings,
                onToggle = {
                  if (isInPool) onRemoveModel(model.id) else onAddModel(model.id)
                },
              )
            }
          }
        }
      }
    }
  }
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
            SmallInfoPill(
              text = formatContextWindow(ctx),
              containerColor = MaterialTheme.colorScheme.surfaceVariant,
              contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
          if (item.waitingForLogin) {
            SmallInfoPill(
              text = strings.routingPoolWaitingLogin,
              containerColor = MaterialTheme.colorScheme.tertiaryContainer,
              contentColor = MaterialTheme.colorScheme.onTertiaryContainer,
            )
          }
        }
      }

      if (showMoveControls) {
        IconButton(
          onClick = onMoveUp,
          enabled = controlsEnabled && canMoveUp,
          modifier = Modifier.size(32.dp),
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
          modifier = Modifier.size(32.dp),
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
        modifier = Modifier.size(32.dp),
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
        FlowRow(
          horizontalArrangement = Arrangement.spacedBy(6.dp),
          verticalArrangement = Arrangement.spacedBy(6.dp),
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
          SmallInfoPill(
            text = formatContextWindow(ctx),
            containerColor = MaterialTheme.colorScheme.surfaceVariant,
            contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
          )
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
      modifier = Modifier
        .alpha(if (controlsEnabled) 1f else 0.45f)
        .clip(CircleShape)
        .clickable(enabled = controlsEnabled, role = Role.Button, onClick = onToggle),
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

@Composable
private fun SmallInfoPill(
  text: String,
  containerColor: Color,
  contentColor: Color,
) {
  Surface(
    shape = CircleShape,
    color = containerColor,
  ) {
    Text(
      text = text,
      style = MaterialTheme.typography.labelSmall,
      color = contentColor,
      modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
    )
  }
}

private fun formatContextWindow(contextWindow: Int): String =
  if (contextWindow >= 1_000_000) "${contextWindow / 1_000_000}M" else "${(contextWindow / 1000.0).roundToInt()}K"

private fun buildProviderQuotaBadges(
  summary: SettingsQuotaSummary?,
  strings: SettingsStrings,
): Map<String, String> {
  if (summary == null) return emptyMap()
  val result = linkedMapOf<String, String>()
  for (provider in summary.providers) {
    if (!provider.hasReadableWindows) continue
    val maxUsed = provider.windows.mapNotNull { it.usedPercent }.maxOrNull() ?: continue
    result[provider.id] = strings.usageUsedPercent(maxUsed.coerceIn(0.0, 100.0).roundToInt())
  }
  return result
}
