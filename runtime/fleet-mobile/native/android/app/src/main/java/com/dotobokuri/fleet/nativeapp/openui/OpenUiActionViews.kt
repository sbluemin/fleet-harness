package com.dotobokuri.fleet.nativeapp.openui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

/*
 * 웹 openui-library.tsx의 ActionButton·EntitySurface·FormFields·ChecklistFields를 옮긴 동작 요소.
 * 모든 실행은 [OpenUiBlockState] → [OpenUiActionGate]를 거친다(확정 메시지만, 블록당 전송 1회, 초안은 입력창만).
 * 탭 전환·접기는 이 기기 화면 안의 보기 상태다.
 */

/** 단추 하나. Actions 밖의 내부 대상 열기 단추는 웹처럼 대상 카드로 올린다. */
@Composable
internal fun ButtonView(button: OpenUiNode.Button, key: String, inActions: Boolean) {
  val block = LocalOpenUiBlock.current
  val labels = LocalOpenUiLabels.current
  val label = OpenUiText.withoutUuid(button.label)
  when (val action = button.action) {
    OpenUiAction.Unsupported -> InertLabel(label, labels.actionUnsupported)
    OpenUiAction.Unavailable -> InertLabel(label, labels.unavailable)
    is OpenUiAction.Open -> {
      if (action.target !is OpenUiTarget.Https && !inActions) {
        EntitySurface(raw = action.url, target = action.target, title = label, subtitle = null, badge = null, tone = null)
      } else if (block.gate.route(action.url) == OpenUiOpenRoute.UNAVAILABLE) {
        InertLabel(label, labels.unavailable)
      } else {
        val tail = (action.target as? OpenUiTarget.Https)?.host
        ActionButtonFrame(
          variant = if (button.draft) Variant.DRAFT else Variant.PLAIN,
          enabled = block.gate.buttonEnabled(action),
          onClick = { block.open(action.url) },
        ) {
          Text(if (tail != null) "↗" else "›")
          Text(label, maxLines = 2, overflow = TextOverflow.Ellipsis)
          if (tail != null) Text(tail, style = MaterialTheme.typography.labelSmall, modifier = Modifier.alpha(0.7f))
        }
      }
    }
    is OpenUiAction.Send -> {
      val isSent = block.sentKey == key
      ActionButtonFrame(
        variant = if (button.primary) Variant.PRIMARY else Variant.PLAIN,
        enabled = block.gate.buttonEnabled(action),
        onClick = { block.send(key, action.message, OpenUiCompose.REPLY_MAX) },
        modifier = Modifier.semantics { if (isSent) stateDescription = labels.sent },
      ) {
        Text(if (isSent) "✓" else "➤")
        Text(label, maxLines = 2, overflow = TextOverflow.Ellipsis)
      }
    }
    is OpenUiAction.Draft -> {
      val isDrafted = block.draftedKey == key
      ActionButtonFrame(
        variant = Variant.DRAFT,
        enabled = block.gate.buttonEnabled(action),
        onClick = { block.draft(key, action.message, OpenUiCompose.REPLY_MAX) },
        modifier = Modifier.semantics { if (isDrafted) stateDescription = labels.draftFilled },
      ) {
        Text(if (isDrafted) "✓" else "✎")
        Text(label, maxLines = 2, overflow = TextOverflow.Ellipsis)
      }
    }
  }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ActionsView(buttons: List<OpenUiNode.Button>, key: String) {
  FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
    buttons.forEachIndexed { i, button -> ButtonView(button, "$key.b$i", inActions = true) }
  }
}

internal enum class Variant { PRIMARY, DRAFT, PLAIN }

@Composable
private fun ActionButtonFrame(
  variant: Variant,
  enabled: Boolean,
  onClick: () -> Unit,
  modifier: Modifier = Modifier,
  content: @Composable () -> Unit,
) {
  val padding = PaddingValues(horizontal = 12.dp, vertical = 6.dp)
  val inner: @Composable () -> Unit = {
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) { content() }
  }
  val m = modifier.widthIn(max = 280.dp)
  when (variant) {
    Variant.PRIMARY -> Button(onClick = onClick, enabled = enabled, contentPadding = padding, modifier = m) { inner() }
    Variant.DRAFT -> FilledTonalButton(onClick = onClick, enabled = enabled, contentPadding = padding, modifier = m) { inner() }
    Variant.PLAIN -> OutlinedButton(onClick = onClick, enabled = enabled, contentPadding = padding, modifier = m) { inner() }
  }
}

/** 누를 수 없는 라벨 + 짧은 꼬리표(웹 openui-inert). */
@Composable
private fun InertLabel(label: String, tag: String) {
  Row(
    Modifier
      .clip(RoundedCornerShape(8.dp))
      .border(BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant), RoundedCornerShape(8.dp))
      .padding(horizontal = 10.dp, vertical = 6.dp)
      .semantics(mergeDescendants = true) { disabled() },
    horizontalArrangement = Arrangement.spacedBy(6.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Text("⊘", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    Text(label, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
    TagText(tag)
  }
}

@Composable
private fun TagText(tag: String) {
  Text(
    tag,
    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
    color = MaterialTheme.colorScheme.onSurfaceVariant,
    maxLines = 1,
    softWrap = false,
    overflow = TextOverflow.Ellipsis,
    modifier = Modifier.clip(RoundedCornerShape(50)).background(MaterialTheme.colorScheme.surfaceVariant).padding(horizontal = 6.dp, vertical = 2.dp),
  )
}

@Composable
internal fun EntityCardView(node: OpenUiNode.EntityCard) {
  EntitySurface(node.raw, node.target, node.title, node.subtitle, node.badge, node.tone)
}

/**
 * 웹 EntitySurface. 열 수 없으면 "열 수 없음" 표시만, 열 수 있으면 누르면 여는 카드(확정 메시지만).
 * 화면에는 UUID를 쓰지 않는다 — 제목이 없으면 종류 라벨을 쓴다.
 */
@Composable
private fun EntitySurface(raw: String, target: OpenUiTarget?, title: String?, subtitle: String?, badge: String?, tone: OpenUiTone?) {
  val block = LocalOpenUiBlock.current
  val labels = LocalOpenUiLabels.current
  // TaskForces share the commodore preview and avatar ports, addressed by their raw `taskforce:<uuid>` id.
  val targetId = if (target == OpenUiTarget.TaskForce) raw else raw.substringAfter(':', "").trim()
  val hasCrewPorts = target == OpenUiTarget.Commodore || target == OpenUiTarget.TaskForce
  val resolvedCommodore = if (hasCrewPorts && targetId.isNotEmpty()) {
    runCatching { block.ports.resolveCommodore(targetId) }.getOrNull()
  } else null
  val resolvedObjective = if (target == OpenUiTarget.Objective && targetId.isNotEmpty()) {
    runCatching { block.ports.resolveObjective(targetId) }.getOrNull()
  } else null
  val objectiveIsSwarm = if (target == OpenUiTarget.Objective && targetId.isNotEmpty()) {
    com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
      objectiveId = targetId,
      explicitMode = resolvedObjective?.executionMode,
    )
  } else false
  val cleanedTitle = title?.let { OpenUiText.withoutUuid(it) }?.takeIf { it.isNotBlank() && it != "…" }
  val shownTitle = cleanedTitle
    ?: resolvedCommodore?.title?.takeIf { it.isNotBlank() }
    ?: resolvedObjective?.title?.takeIf { it.isNotBlank() }
    ?: labels.targetTitle(target)
  val shownSubtitle = subtitle?.takeIf { it.isNotBlank() }
    ?: resolvedCommodore?.subtitle?.takeIf { it.isNotBlank() }
    ?: resolvedObjective?.subtitle?.takeIf { it.isNotBlank() }
  val shownBadge = badge?.takeIf { it.isNotBlank() }
    ?: resolvedCommodore?.badge?.takeIf { it.isNotBlank() }
    ?: resolvedObjective?.badge?.takeIf { it.isNotBlank() }
  val shownTone = tone ?: resolvedCommodore?.badgeTone?.takeIf { badge.isNullOrBlank() }
  val route = block.gate.route(raw)
  if (route == OpenUiOpenRoute.UNAVAILABLE) {
    Row(
      Modifier
        .fillMaxWidth()
        .clip(RoundedCornerShape(8.dp))
        .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f))
        .padding(horizontal = 10.dp, vertical = 8.dp)
        .semantics(mergeDescendants = true) { disabled() },
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      EntityAvatar("⊘")
      Column(Modifier.weight(1f)) {
        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.spacedBy(6.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          com.dotobokuri.fleet.nativeapp.objectives.SwarmTitleText(
            title = OpenUiText.withoutUuid(shownTitle),
            isSwarm = objectiveIsSwarm,
            modifier = Modifier.weight(1f, fill = false),
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.Medium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          TagText(labels.unavailable)
        }
        shownSubtitle?.let { MutedText(it) }
      }
    }
    return
  }
  val defaultSub = labels.targetTitle(target)
  val goLabel = (target as? OpenUiTarget.Https)?.host ?: labels.open
  val enabled = block.final
  val commodoreAvatarSlot = if (hasCrewPorts && targetId.isNotEmpty()) block.ports.commodoreAvatar else null
  Row(
    Modifier
      .fillMaxWidth()
      .clip(RoundedCornerShape(8.dp))
      .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f))
      .clickable(enabled = enabled, role = Role.Button) { block.open(raw) }
      .padding(horizontal = 10.dp, vertical = 8.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    if (commodoreAvatarSlot != null) {
      commodoreAvatarSlot(targetId, shownTitle.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "C", 28.dp)
    } else {
      EntityAvatar(
        when (target) {
          OpenUiTarget.Commodore -> "◉"
          OpenUiTarget.Objective -> "◎"
          is OpenUiTarget.Mission -> "⚑"
          else -> "🌐"
        },
      )
    }
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        com.dotobokuri.fleet.nativeapp.objectives.SwarmTitleText(
          title = OpenUiText.withoutUuid(shownTitle),
          isSwarm = objectiveIsSwarm,
          modifier = Modifier.weight(1f, fill = false),
          style = MaterialTheme.typography.bodyMedium,
          fontWeight = FontWeight.Medium,
          color = MaterialTheme.colorScheme.onSurface,
        )
        shownBadge?.let { b ->
          val color = if (shownTone == null) MaterialTheme.colorScheme.onSurfaceVariant else toneColor(shownTone)
          Text(
            OpenUiText.withoutUuid(b),
            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
            color = color,
            maxLines = 1,
            softWrap = false,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.clip(RoundedCornerShape(50)).background(color.copy(alpha = 0.12f)).padding(horizontal = 6.dp, vertical = 2.dp),
          )
        }
      }
      MutedText(shownSubtitle ?: defaultSub)
    }
    Text(
      "$goLabel ${if (target is OpenUiTarget.Https) "↗" else "›"}",
      style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
      color = if (enabled) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier.widthIn(max = 120.dp),
    )
  }
}

@Composable
private fun EntityAvatar(glyph: String) {
  Box(
    Modifier.size(28.dp).clip(CircleShape).background(MaterialTheme.colorScheme.secondaryContainer),
    contentAlignment = Alignment.Center,
  ) {
    Text(glyph, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSecondaryContainer)
  }
}

@Composable
internal fun TabsView(node: OpenUiNode.Tabs, key: String) {
  var selected by rememberSaveable(node.items.map { it.label }) { mutableIntStateOf(0) }
  val index = selected.coerceIn(0, node.items.lastIndex)
  Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
      node.items.forEachIndexed { i, tab ->
        val active = i == index
        Surface(
          shape = RoundedCornerShape(50),
          color = if (active) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surface,
          border = if (active) null else BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
          modifier = Modifier
            .clip(RoundedCornerShape(50))
            .clickable(role = Role.Tab) { selected = i }
            .semantics { this.selected = active },
        ) {
          Text(
            OpenUiText.withoutUuid(tab.label),
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal),
            color = if (active) MaterialTheme.colorScheme.onSecondaryContainer else MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
          )
        }
      }
    }
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
      node.items[index].children.forEachIndexed { i, child -> OpenUiNodeView(child, "$key.t$index.c$i") }
    }
  }
}

@Composable
internal fun CollapsibleView(node: OpenUiNode.Collapsible, key: String) {
  var open by rememberSaveable(node.label) { mutableStateOf(node.open) }
  Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    Row(
      Modifier
        .fillMaxWidth()
        .clickable(role = Role.Button) { open = !open }
        .padding(vertical = 2.dp)
        .semantics { stateDescription = if (open) "expanded" else "collapsed" },
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      Text(if (open) "▾" else "▸", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
      BodyText(node.label, weight = FontWeight.Medium)
    }
    if (open) {
      Column(Modifier.padding(start = 14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        node.children.forEachIndexed { i, child -> OpenUiNodeView(child, "$key.c$i") }
      }
    }
  }
}

/** 웹 FormFields: 입력 80자, Select 첫 선택지 기본, 완성 시 미리보기, 초안(입력창만)·제출(전송 1회) 단추. 최대 480자. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun FormView(node: OpenUiNode.Form, key: String) {
  val block = LocalOpenUiBlock.current
  val labels = LocalOpenUiLabels.current
  val values = remember(node) { mutableStateMapOf<String, String>().apply { putAll(OpenUiCompose.initialFormValues(node)) } }
  val gate = block.gate
  val inputsEnabled = gate.inputsEnabled
  val snapshot = values.toMap()
  val draft = OpenUiCompose.composeDraft(node.template, snapshot)
  val complete = OpenUiCompose.formComplete(node, snapshot)
  val sendKey = "$key.send"
  val draftKey = "$key.draft"
  Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    node.fields.forEach { field ->
      Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
        MutedText(field.label, small = true)
        when (field) {
          is OpenUiNode.Input -> {
            val value = values[field.name].orEmpty()
            Box(
              Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(6.dp))
                .border(BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant), RoundedCornerShape(6.dp))
                .padding(horizontal = 10.dp, vertical = 8.dp)
                .alpha(if (inputsEnabled) 1f else 0.6f),
            ) {
              if (value.isEmpty()) field.placeholder?.let { MutedText(it) }
              BasicTextField(
                value = value,
                onValueChange = { next -> values[field.name] = next.replace('\n', ' ').take(80) },
                enabled = inputsEnabled,
                singleLine = true,
                textStyle = MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurface),
                cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                modifier = Modifier.fillMaxWidth(),
              )
            }
          }
          is OpenUiNode.Select -> FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            field.options.forEach { option ->
              val active = values[field.name] == option
              Surface(
                shape = RoundedCornerShape(50),
                color = if (active) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surface,
                border = if (active) null else BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier
                  .clip(RoundedCornerShape(50))
                  .clickable(enabled = inputsEnabled, role = Role.RadioButton) { values[field.name] = option }
                  .semantics { selected = active }
                  .alpha(if (inputsEnabled) 1f else 0.6f),
              ) {
                Text(
                  OpenUiText.withoutUuid(option),
                  style = MaterialTheme.typography.labelMedium,
                  color = if (active) MaterialTheme.colorScheme.onSecondaryContainer else MaterialTheme.colorScheme.onSurfaceVariant,
                  modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                )
              }
            }
          }
        }
      }
    }
    if (complete && draft != null) Preview(labels.previewLabel, draft)
    SubmitRow(
      key = key,
      submit = node.submit,
      canDraft = gate.canDraft && complete && draft != null,
      canSend = inputsEnabled && complete && draft != null,
      onDraft = { if (complete && draft != null) block.draft(draftKey, draft, OpenUiCompose.DRAFT_MAX) },
      onSend = { if (complete && draft != null) block.send(sendKey, draft, OpenUiCompose.DRAFT_MAX) },
    )
  }
}

/** 웹 ChecklistFields: 고른 값을 {selected}에 넣는다. 고른 것이 없으면 안내만, 초안·제출 단추 비활성. 최대 480자. */
@Composable
internal fun ChecklistView(node: OpenUiNode.Checklist, key: String) {
  val block = LocalOpenUiBlock.current
  val labels = LocalOpenUiLabels.current
  val checked = remember(node) { mutableStateListOf<Boolean>().apply { addAll(node.items.map { it.checked }) } }
  val gate = block.gate
  val inputsEnabled = gate.inputsEnabled
  val selected = OpenUiCompose.checklistSelection(node, checked.toList())
  val draft = OpenUiCompose.composeChecklistDraft(node.template, selected)
  Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    node.items.forEachIndexed { i, item ->
      val on = checked.getOrNull(i) == true
      Row(
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        modifier = Modifier
          .fillMaxWidth()
          .clip(RoundedCornerShape(6.dp))
          .clickable(enabled = inputsEnabled, role = Role.Checkbox) { checked[i] = !on },
      ) {
        Checkbox(checked = on, onCheckedChange = null, enabled = inputsEnabled, modifier = Modifier.size(32.dp))
        Column(Modifier.weight(1f).padding(top = 6.dp)) {
          BodyText(item.label)
          item.note?.let { MutedText(it) }
        }
      }
    }
    Preview(labels.selectedCount(selected.size), draft ?: labels.selectOneHint)
    SubmitRow(
      key = key,
      submit = node.submit,
      canDraft = gate.canDraft && draft != null,
      canSend = inputsEnabled && draft != null,
      onDraft = { if (draft != null) block.draft("$key.draft", draft, OpenUiCompose.DRAFT_MAX) },
      onSend = { if (draft != null) block.send("$key.send", draft, OpenUiCompose.DRAFT_MAX) },
    )
  }
}

@Composable
private fun Preview(label: String, text: String) {
  Column(
    Modifier
      .fillMaxWidth()
      .clip(RoundedCornerShape(6.dp))
      .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f))
      .padding(horizontal = 10.dp, vertical = 6.dp),
    verticalArrangement = Arrangement.spacedBy(2.dp),
  ) {
    MutedText(label, small = true)
    BodyText(text)
  }
}

/** 초안 단추(초안 포트가 있을 때만)와 제출 단추. 제출은 블록당 한 번이다. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SubmitRow(key: String, submit: String, canDraft: Boolean, canSend: Boolean, onDraft: () -> Unit, onSend: () -> Unit) {
  val block = LocalOpenUiBlock.current
  val labels = LocalOpenUiLabels.current
  val isSent = block.sentKey == "$key.send"
  val isDrafted = block.draftedKey == "$key.draft"
  FlowRow(
    modifier = Modifier.fillMaxWidth(),
    horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.End),
    verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    if (block.gate.hasDraft) {
      ActionButtonFrame(variant = Variant.DRAFT, enabled = canDraft, onClick = onDraft) {
        Text(if (isDrafted) "✓" else "✎")
        Text(if (isDrafted) labels.draftFilled else labels.fillDraft)
      }
    }
    ActionButtonFrame(
      variant = Variant.PRIMARY,
      enabled = canSend,
      onClick = onSend,
      modifier = Modifier.semantics { if (isSent) stateDescription = labels.sent },
    ) {
      Text(if (isSent) "✓" else "➤")
      Text(OpenUiText.withoutUuid(submit))
    }
  }
}
