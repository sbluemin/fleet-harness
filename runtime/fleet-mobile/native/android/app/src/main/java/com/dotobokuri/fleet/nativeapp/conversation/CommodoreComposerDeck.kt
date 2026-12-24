package com.dotobokuri.fleet.nativeapp.conversation

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.Extension
import androidx.compose.material.icons.outlined.FormatQuote
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView
import com.dotobokuri.fleet.nativeapp.mongle.MongleObjectiveAvatarView
import com.dotobokuri.fleet.nativeapp.profile.ProfileCommodoreView
import com.dotobokuri.fleet.nativeapp.profile.ProfileConstants
import com.dotobokuri.fleet.nativeapp.profile.ProfileModelGroup
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectiveItem

internal val COMMODORE_REFERENCE_LIMITS = ReferenceLimits(
  maxTotal = MAX_COMMODORE_REFERENCES,
  maxEntities = MAX_COMMODORE_ENTITY_REFERENCES,
)

internal fun buildCommodoreReferenceCandidates(
  currentCommodoreId: String,
  commodores: List<CommodoreItem>,
  activeObjectives: List<HomeActiveObjectiveItem>,
  installedPlugins: List<String>,
): List<ReferenceCandidate> {
  val out = ArrayList<ReferenceCandidate>()
  val byOwner = activeObjectives.groupBy { it.commodoreId }
  val currentObjectives = byOwner[currentCommodoreId].orEmpty()
  for (obj in currentObjectives) {
    out.add(
      ReferenceCandidate(
        id = obj.id,
        name = obj.title,
        label = obj.title,
        kind = ReferenceCandidateKind.OBJECTIVE,
        ownerCommodoreId = currentCommodoreId,
        subtitle = obj.progressLabel,
        indented = true,
        executionMode = obj.executionMode,
      ),
    )
  }
  for (peer in commodores) {
    if (peer.id == currentCommodoreId) continue
    val subtitle = peer.theaters.mapNotNull { it.label.takeIf(String::isNotBlank) }.joinToString(" · ")
      .takeIf(String::isNotBlank)
    out.add(
      ReferenceCandidate(
        id = peer.id,
        name = peer.name,
        label = peer.name,
        kind = ReferenceCandidateKind.COMMODORE,
        subtitle = subtitle,
      ),
    )
    for (obj in byOwner[peer.id].orEmpty()) {
      out.add(
        ReferenceCandidate(
          id = obj.id,
          name = obj.title,
          label = obj.title,
          kind = ReferenceCandidateKind.PEER_OBJECTIVE,
          ownerCommodoreId = peer.id,
          subtitle = obj.progressLabel,
          indented = true,
          executionMode = obj.executionMode,
        ),
      )
    }
  }
  for (pluginId in installedPlugins) {
    val label = pluginDisplayName(pluginId)
    val marketplace = pluginId.substringAfter('@', "").takeIf(String::isNotBlank)
    out.add(
      ReferenceCandidate(
        id = pluginId,
        name = label,
        label = label,
        kind = ReferenceCandidateKind.PLUGIN,
        subtitle = marketplace,
      ),
    )
  }
  return out
}

internal fun pluginDisplayName(pluginId: String): String {
  val base = pluginId.substringBefore('@')
  return base.substringAfterLast('/').ifBlank { pluginId }
}

@Composable
internal fun ReferenceCandidateAvatar(
  candidate: ReferenceCandidate,
  avatarLooks: Map<String, AvatarLook>,
  commodoresById: Map<String, CommodoreItem>,
  size: Dp,
) {
  when (candidate.kind) {
    ReferenceCandidateKind.COMMODORE -> {
      val item = commodoresById[candidate.id]
      MongleAvatarView(
        commodoreId = candidate.id,
        avatarLooks = avatarLooks,
        runPhase = item?.runPhase,
        runStep = item?.runStep,
        fallbackInitial = candidate.label.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "C",
        size = size,
      )
    }
    ReferenceCandidateKind.OBJECTIVE, ReferenceCandidateKind.PEER_OBJECTIVE -> {
      MongleObjectiveAvatarView(
        objectiveId = candidate.id,
        avatarLooks = avatarLooks,
        fallbackInitial = candidate.label.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "O",
        size = size,
      )
    }
    ReferenceCandidateKind.OPERATION -> OperationEmoji(candidate.emoji.orEmpty(), size)
    ReferenceCandidateKind.PLUGIN -> {
      DeckIconBadge(Icons.Outlined.Extension, size, MaterialTheme.colorScheme.primary)
    }
  }
}

@Composable
internal fun OperationEmoji(emoji: String, size: Dp) {
  Box(Modifier.size(size), contentAlignment = Alignment.Center) {
    Text(emoji, fontSize = with(LocalDensity.current) { (size * 0.72f).toSp() }, maxLines = 1, softWrap = false)
  }
}

@Composable
internal fun DeckIconBadge(icon: ImageVector, size: Dp, tint: Color) {
  Box(
    modifier = Modifier
      .size(size)
      .clip(CircleShape)
      .background(tint.copy(alpha = 0.14f)),
    contentAlignment = Alignment.Center,
  ) {
    Icon(icon, contentDescription = null, modifier = Modifier.size(size * 0.62f), tint = tint)
  }
}

internal fun buildCommodoreAtDeckSections(
  query: String,
  document: ReferenceDocument,
  currentCommodoreId: String,
  currentCommodoreName: String,
  commodores: List<CommodoreItem>,
  activeObjectives: List<HomeActiveObjectiveItem>,
  installedPlugins: List<String>,
  avatarLooks: Map<String, AvatarLook>,
  strings: ConversationStrings,
  canAttachImage: Boolean,
  onAttachImage: () -> Unit,
  canPasteQuote: Boolean,
  onPasteQuote: () -> Unit,
  onPickCandidate: (ReferenceCandidate) -> Unit,
): List<ComposerDeckSection> {
  val needle = query.trim()
  val searching = needle.isNotEmpty()
  val takenKeys = document.keys.toSet()
  val totalFull = document.chips.size >= MAX_COMMODORE_REFERENCES
  val entityFull = document.entityCount >= MAX_COMMODORE_ENTITY_REFERENCES
  val commodoresById = commodores.associateBy { it.id }
  val byOwner = activeObjectives.groupBy { it.commodoreId }
  val sections = ArrayList<ComposerDeckSection>(4)

  // 1. Add section (Attach image, Paste quote)
  val addItems = ArrayList<ComposerDeckAction>(2)
  if (canAttachImage) {
    addItems.add(
      ComposerDeckAction(
        id = "add:image",
        label = strings.menuAttachImage,
        subtitle = strings.menuAttachImageDesc,
        searchText = "image photo 첨부 사진 이미지",
        icon = { DeckIconBadge(Icons.Outlined.Image, 24.dp, Color(0xFF1E8E4E)) },
        onSelect = onAttachImage,
      ),
    )
  }
  if (canPasteQuote) {
    addItems.add(
      ComposerDeckAction(
        id = "add:quote",
        label = strings.menuPasteQuote,
        subtitle = strings.menuPasteQuoteDesc,
        searchText = "quote excerpt 인용 붙이기",
        icon = { DeckIconBadge(Icons.Outlined.FormatQuote, 24.dp, Color(0xFF337975)) },
        onSelect = onPasteQuote,
      ),
    )
  }
  if (addItems.isNotEmpty()) {
    sections.add(ComposerDeckSection(id = "add", title = strings.deckSectionAdd, items = addItems))
  }

  // 2. Installed plugins section
  if (installedPlugins.isNotEmpty()) {
    val pluginActions = installedPlugins.map { pluginId ->
      val label = pluginDisplayName(pluginId)
      val marketplace = pluginId.substringAfter('@', "").takeIf(String::isNotBlank)
      val candidate = ReferenceCandidate(
        id = pluginId,
        name = label,
        label = label,
        kind = ReferenceCandidateKind.PLUGIN,
        subtitle = marketplace,
      )
      val isTaken = candidate.key in takenKeys
      ComposerDeckAction(
        id = candidate.key,
        label = label,
        subtitle = marketplace,
        value = if (isTaken) strings.deckTaken else null,
        searchText = pluginId,
        disabled = isTaken || totalFull,
        checked = isTaken,
        icon = { DeckIconBadge(Icons.Outlined.Extension, 24.dp, MaterialTheme.colorScheme.primary) },
        onSelect = { onPickCandidate(candidate) },
      )
    }
    sections.add(ComposerDeckSection(id = "plugins", title = strings.deckSectionPlugins, items = pluginActions))
  }

  // 3. Commodores & Objectives section (current commodore as disabled context header + its objectives, then peers + peer objectives)
  val entityItems = ArrayList<ComposerDeckAction>()
  val orderedOwners = buildList {
    val current = commodoresById[currentCommodoreId]
    if (current != null) add(current)
    for (peer in commodores) {
      if (peer.id != currentCommodoreId) add(peer)
    }
  }
  val maxOwners = if (searching) orderedOwners.size else minOf(orderedOwners.size, 4)
  val maxObjectivesPerOwner = if (searching) Int.MAX_VALUE else 3
  for (owner in orderedOwners.take(maxOwners)) {
    val isCurrent = owner.id == currentCommodoreId
    val ownerName = owner.name.ifBlank { if (isCurrent) currentCommodoreName else strings.defaultCommodoreName }
    val ownerSubtitle = owner.theaters.mapNotNull { it.label.takeIf(String::isNotBlank) }.joinToString(" · ")
      .ifBlank { strings.defaultCommodoreName }
    val ownerObjectives = byOwner[owner.id].orEmpty()
    val ownerMatches = !searching ||
      ownerName.contains(needle, ignoreCase = true) ||
      ownerSubtitle.contains(needle, ignoreCase = true) ||
      owner.id.contains(needle, ignoreCase = true)
    val matchingObjectives = if (!searching) {
      ownerObjectives.take(maxObjectivesPerOwner)
    } else {
      ownerObjectives.filter {
        it.title.contains(needle, ignoreCase = true) || it.id.startsWith(needle, ignoreCase = true)
      }
    }
    if (searching && !ownerMatches && matchingObjectives.isEmpty()) continue

    val ownerCandidate = ReferenceCandidate(
      id = owner.id,
      name = ownerName,
      label = ownerName,
      kind = ReferenceCandidateKind.COMMODORE,
      subtitle = ownerSubtitle,
      disabled = isCurrent,
    )
    val ownerTaken = ownerCandidate.key in takenKeys
    val ownerDisabled = isCurrent || (searching && !ownerMatches) || ownerTaken || totalFull || entityFull
    entityItems.add(
      ComposerDeckAction(
        id = "commodore:${owner.id}",
        label = ownerName,
        subtitle = ownerSubtitle,
        value = when {
          isCurrent -> strings.deckCurrentCommodore
          ownerTaken -> strings.deckTaken
          else -> null
        },
        disabled = ownerDisabled,
        checked = ownerTaken,
        icon = {
          MongleAvatarView(
            commodoreId = owner.id,
            avatarLooks = avatarLooks,
            runPhase = owner.runPhase,
            runStep = owner.runStep,
            fallbackInitial = ownerName.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "C",
            size = 24.dp,
          )
        },
        onSelect = { onPickCandidate(ownerCandidate) },
      ),
    )

    for (obj in matchingObjectives) {
      val objCandidate = ReferenceCandidate(
        id = obj.id,
        name = obj.title,
        label = obj.title,
        kind = if (isCurrent) ReferenceCandidateKind.OBJECTIVE else ReferenceCandidateKind.PEER_OBJECTIVE,
        ownerCommodoreId = owner.id,
        subtitle = obj.progressLabel,
        indented = true,
        executionMode = obj.executionMode,
      )
      val objTaken = objCandidate.key in takenKeys
      entityItems.add(
        ComposerDeckAction(
          id = objCandidate.key,
          label = obj.title,
          subtitle = obj.progressLabel,
          value = if (objTaken) strings.deckTaken else null,
          indented = true,
          disabled = objTaken || totalFull || entityFull,
          checked = objTaken,
          executionMode = obj.executionMode,
          icon = {
            MongleObjectiveAvatarView(
              objectiveId = obj.id,
              avatarLooks = avatarLooks,
              fallbackInitial = obj.title.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "O",
              size = 22.dp,
            )
          },
          onSelect = { onPickCandidate(objCandidate) },
        ),
      )
    }
  }
  if (entityItems.isNotEmpty()) {
    sections.add(
      ComposerDeckSection(
        id = "commodores",
        title = strings.deckSectionCommodores,
        items = entityItems,
        prefiltered = true,
      ),
    )
  }
  return sections
}

internal fun buildCommodoreSlashDeckSections(
  strings: ConversationStrings,
  commodoreView: ProfileCommodoreView?,
  agentRoster: List<ProfileModelGroup>,
  isLoadingModels: Boolean,
  canClear: Boolean,
  onClear: () -> Unit,
  onSelectModel: (modelId: String, defaultEffort: String?) -> Unit,
  onSelectEffort: (effort: String) -> Unit,
): List<ComposerDeckSection> {
  val sections = ArrayList<ComposerDeckSection>(2)
  if (canClear) {
    sections.add(
      ComposerDeckSection(
        id = "commands",
        title = strings.deckSectionCommands,
        items = listOf(
          ComposerDeckAction(
            id = "cmd:clear",
            label = "/clear",
            subtitle = strings.slashClearDesc,
            searchText = "clear 지우기 비우기 초기화",
            icon = { DeckIconBadge(Icons.Outlined.DeleteOutline, 24.dp, MaterialTheme.colorScheme.error) },
            onSelect = onClear,
          ),
        ),
      ),
    )
  }

  val currentModelId = commodoreView?.let { it.state.model?.takeIf(String::isNotBlank) ?: it.defaults.model }
  val currentEffort = commodoreView?.let { it.state.effort?.takeIf(String::isNotBlank) ?: it.defaults.effort }
  val allRows = agentRoster.flatMap { group -> group.rows.map { row -> group.label to row } }
  val currentRow = currentModelId?.let { cur ->
    allRows.firstOrNull { (_, row) -> row.modelId == cur || row.id == cur }?.second
  }

  val settingItems = ArrayList<ComposerDeckAction>(2)
  val modelChildren = allRows.map { (groupLabel, row) ->
    val checked = currentModelId != null && (row.modelId == currentModelId || row.id == currentModelId)
    ComposerDeckAction(
      id = "model:${row.modelId}",
      label = row.label,
      subtitle = groupLabel,
      searchText = "${row.modelId} $groupLabel",
      checked = checked,
      icon = { DeckIconBadge(Icons.Outlined.AutoAwesome, 22.dp, Color(0xFFB7791F)) },
      onSelect = { onSelectModel(row.modelId, row.defaultEffort ?: row.chips.firstOrNull()?.effort) },
    )
  }
  settingItems.add(
    ComposerDeckAction(
      id = "set:model",
      label = "/model",
      subtitle = if (isLoadingModels && modelChildren.isEmpty()) strings.slashLoadingModels else strings.slashModelDesc,
      value = currentRow?.label ?: currentModelId,
      searchText = "model 모델 변경",
      disabled = modelChildren.isEmpty(),
      icon = { DeckIconBadge(Icons.Outlined.Tune, 24.dp, MaterialTheme.colorScheme.primary) },
      children = modelChildren,
    ),
  )

  val supportedEfforts = currentRow?.chips?.map { it.effort }?.distinct()?.takeIf { it.isNotEmpty() }
    ?: ProfileConstants.DEFAULT_EFFORTS
  val effortChildren = supportedEfforts.map { level ->
    ComposerDeckAction(
      id = "effort:$level",
      label = strings.effortLabel(level),
      subtitle = strings.effortDesc(level).takeIf(String::isNotBlank),
      checked = currentEffort == level,
      icon = { DeckIconBadge(Icons.Outlined.Tune, 22.dp, MaterialTheme.colorScheme.primary) },
      onSelect = { onSelectEffort(level) },
    )
  }
  settingItems.add(
    ComposerDeckAction(
      id = "set:effort",
      label = "/effort",
      subtitle = strings.slashEffortDesc,
      value = currentEffort?.let(strings::effortLabel),
      searchText = "effort reasoning 강도 추론",
      disabled = currentModelId == null,
      icon = { DeckIconBadge(Icons.Outlined.Tune, 24.dp, MaterialTheme.colorScheme.primary) },
      children = effortChildren,
    ),
  )

  sections.add(
    ComposerDeckSection(
      id = "settings",
      title = strings.deckSectionSettings,
      items = settingItems,
    ),
  )
  return sections
}
