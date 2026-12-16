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
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

/*
 * 웹에서 동작하는 요소의 읽기 전용 표시. 이 파일의 어떤 것도 메시지를 보내거나 입력창을 채우거나 대상을 열지 않는다.
 * 단추는 눌리는 모양(채운 배경·물결)을 쓰지 않고 옅은 테두리와 "보낼 말 · …" 같은 설명 줄로 무엇을 하는지만 알린다.
 * 탭 전환과 접기·펼치기는 이 기기 화면 안에서만 바뀌는 보기 상태라 허용한다.
 */

@Composable
private fun InertBox(content: @Composable () -> Unit) {
  Box(
    Modifier
      .clip(RoundedCornerShape(8.dp))
      .border(BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant), RoundedCornerShape(8.dp))
      .padding(horizontal = 10.dp, vertical = 6.dp)
      .semantics { disabled() },
  ) { content() }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ActionsView(buttons: List<OpenUiNode.Button>) {
  val labels = LocalOpenUiLabels.current
  FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
    buttons.forEach { button ->
      InertBox {
        Column(Modifier.widthIn(max = 260.dp), verticalArrangement = Arrangement.spacedBy(1.dp)) {
          Text(
            OpenUiText.withoutUuid(button.label),
            style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Medium),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
          )
          MutedText(labels.actionCaption(button.action), small = true)
        }
      }
    }
  }
}

@Composable
internal fun EntityCardView(node: OpenUiNode.EntityCard) {
  val labels = LocalOpenUiLabels.current
  val kind = labels.targetLabel(node.target)
  // 사람이 읽을 이름이 없으면 종류 라벨을 제목으로 쓴다 — 원 대상의 UUID는 화면에 쓰지 않는다.
  val title = node.title?.let { OpenUiText.withoutUuid(it) }?.takeIf { it.isNotBlank() && it != "…" } ?: kind
  Row(
    Modifier
      .fillMaxWidth()
      .clip(RoundedCornerShape(8.dp))
      .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f))
      .padding(horizontal = 10.dp, vertical = 8.dp)
      .semantics { disabled() },
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
      MutedText(kind, small = true)
      BodyText(title, weight = FontWeight.Medium)
      node.subtitle?.let { MutedText(it) }
    }
    node.badge?.let { badge ->
      val color = if (node.tone == null) MaterialTheme.colorScheme.onSurfaceVariant else toneColor(node.tone)
      Text(
        OpenUiText.withoutUuid(badge),
        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
        color = color,
        modifier = Modifier.clip(RoundedCornerShape(50)).background(color.copy(alpha = 0.12f)).padding(horizontal = 6.dp, vertical = 2.dp),
      )
    }
  }
}

@Composable
internal fun TabsView(node: OpenUiNode.Tabs) {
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
      node.items[index].children.forEach { OpenUiNodeView(it) }
    }
  }
}

@Composable
internal fun CollapsibleView(node: OpenUiNode.Collapsible) {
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
        node.children.forEach { OpenUiNodeView(it) }
      }
    }
  }
}

@Composable
internal fun ChecklistView(node: OpenUiNode.Checklist) {
  val labels = LocalOpenUiLabels.current
  Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    node.items.forEach { item ->
      Row(
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.semantics {
          disabled()
          if (item.checked) stateDescription = labels.selectHint
        },
      ) {
        Text(if (item.checked) "☑" else "☐", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.width(18.dp))
        Column(Modifier.weight(1f)) {
          BodyText(item.label)
          item.note?.let { MutedText(it) }
        }
      }
    }
    SubmitLabel(node.submit)
  }
}

@Composable
internal fun FormView(node: OpenUiNode.Form) {
  Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    node.fields.forEach { field ->
      Column(verticalArrangement = Arrangement.spacedBy(3.dp), modifier = Modifier.semantics { disabled() }) {
        MutedText(field.label, small = true)
        when (field) {
          is OpenUiNode.Input -> Box(
            Modifier
              .fillMaxWidth()
              .clip(RoundedCornerShape(6.dp))
              .border(BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant), RoundedCornerShape(6.dp))
              .padding(horizontal = 10.dp, vertical = 7.dp),
          ) {
            MutedText(field.placeholder ?: " ")
          }
          is OpenUiNode.Select -> MutedText(field.options.joinToString(" · "))
        }
      }
    }
    SubmitLabel(node.submit)
  }
}

@Composable
private fun SubmitLabel(submit: String) {
  val labels = LocalOpenUiLabels.current
  Box(Modifier.semantics { contentDescription = "${submit}. ${labels.actionUnsupported}" }) {
    InertBox {
      Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
        Text(
          OpenUiText.withoutUuid(submit),
          style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Medium),
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        MutedText(labels.actionUnsupported, small = true)
      }
    }
  }
}
