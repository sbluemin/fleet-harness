package com.dotobokuri.fleet.nativeapp.objectives

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView
import com.dotobokuri.fleet.nativeapp.ui.FleetTitle

internal val BoardFilterSaver = listSaver<BoardFilters, String>(
  save = { listOf(it.query, it.onlyAttention.toString(), it.onlyDue.toString(), it.onlyOverdue.toString()) + it.owners },
  restore = { BoardFilters(it[0], it[1].toBoolean(), it[2].toBoolean(), it[3].toBoolean(), it.drop(4).toSet()) },
)

@Composable
internal fun highlightBoardText(text: String, search: String) = buildAnnotatedString {
  append(text)
  if (search.isEmpty()) return@buildAnnotatedString
  val style = SpanStyle(
    background = MaterialTheme.colorScheme.primaryContainer,
    color = MaterialTheme.colorScheme.onPrimaryContainer,
    fontWeight = FontWeight.Bold,
  )
  var start = text.indexOf(search, ignoreCase = true)
  while (start >= 0) {
    addStyle(style, start, start + search.length)
    start = text.indexOf(search, start + search.length, ignoreCase = true)
  }
}

@Composable
private fun SearchField(value: String, hint: String, clear: String, modifier: Modifier, clearable: Boolean = value.isNotEmpty(), onChange: (String) -> Unit) {
  OutlinedTextField(
    value = value,
    onValueChange = onChange,
    singleLine = true,
    placeholder = { Text(hint, maxLines = 1, overflow = TextOverflow.Ellipsis) },
    leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null) },
    trailingIcon = if (!clearable) null else ({
      IconButton(onClick = { onChange("") }) { Icon(Icons.Outlined.Close, contentDescription = clear) }
    }),
    shape = MaterialTheme.shapes.large,
    modifier = modifier,
  )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BoardFilterBar(
  filters: BoardFilters,
  owners: List<CommodoreItem>,
  counts: Map<String, Int>,
  avatarLooks: Map<String, AvatarLook>,
  strings: ObjectivesStrings,
  searchOpen: Boolean,
  onSearchOpen: (Boolean) -> Unit,
  sheetOpen: Boolean,
  onSheetOpen: (Boolean) -> Unit,
  onChange: (BoardFilters) -> Unit,
) {
  val ko = strings.isKorean
  val reset = if (ko) "초기화" else "Reset"
  val filterLabel = if (ko) "거르기" else "Filter"
  val conditions = listOf(
    Triple(if (ko) "확인 필요" else "Needs attention", filters.onlyAttention, filters.copy(onlyAttention = !filters.onlyAttention)),
    Triple(if (ko) "기한 있음" else "Has due date", filters.onlyDue, filters.copy(onlyDue = !filters.onlyDue)),
    Triple(if (ko) "기한 지남" else "Overdue", filters.onlyOverdue, filters.copy(onlyOverdue = !filters.onlyOverdue)),
  )
  val active = conditions.filter { it.second }.map { it.first to it.third } +
    owners.filter { it.id in filters.owners }.map { it.name to filters.toggleOwner(it.id) }
  // Nothing sits above the list until the person searches or filters.
  Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp)) {
    if (searchOpen) {
      SearchField(
        filters.query, if (ko) "목표 · 브리핑 · 사령관 검색" else "Search the board",
        if (ko) "검색 닫기" else "Close search", Modifier.fillMaxWidth(), clearable = true,
      ) {
        onChange(filters.copy(query = it))
        if (it.isEmpty() && filters.query.isEmpty()) onSearchOpen(false)
      }
    }
    if (active.isNotEmpty()) {
      Row(
        modifier = Modifier.horizontalScroll(rememberScrollState()),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        active.forEach { (label, next) ->
          FilterChip(
            selected = true,
            onClick = { onChange(next) },
            label = { Text(label, Modifier.widthIn(max = 160.dp), maxLines = 1, overflow = TextOverflow.Ellipsis) },
            trailingIcon = { Icon(Icons.Outlined.Close, contentDescription = if (ko) "조건 빼기" else "Remove filter", Modifier.size(16.dp)) },
          )
        }
        TextButton(onClick = { onChange(BoardFilters(query = filters.query)) }) { Text(reset) }
      }
    }
  }
  if (sheetOpen) {
    var nameQuery by rememberSaveable { mutableStateOf("") }
    val matches = remember(owners, nameQuery) { owners.filter { it.name.contains(nameQuery.trim(), ignoreCase = true) } }
    ModalBottomSheet(
      onDismissRequest = { onSheetOpen(false) },
      sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    ) {
      Box(Modifier.fillMaxWidth().padding(horizontal = 8.dp), contentAlignment = Alignment.Center) {
        TextButton(onClick = { onChange(BoardFilters()); nameQuery = "" }, Modifier.align(Alignment.CenterStart)) { Text(reset) }
        FleetTitle(filterLabel, Modifier.semantics { heading() })
        TextButton(onClick = { onSheetOpen(false) }, Modifier.align(Alignment.CenterEnd)) { Text(if (ko) "완료" else "Done") }
      }
      LazyColumn(Modifier.fillMaxWidth().padding(horizontal = 20.dp)) {
        conditions.forEach { (label, checked, next) ->
          item { FilterOption(label, checked, ko, { onChange(next) }) }
        }
        item {
          HorizontalDivider(Modifier.padding(vertical = 10.dp))
          SearchField(nameQuery, if (ko) "사령관 이름 검색" else "Search commodores", reset, Modifier.fillMaxWidth()) {
            nameQuery = it
          }
        }
        if (matches.isEmpty()) item {
          Text(if (ko) "일치하는 사령관이 없습니다." else "No matching commodores", Modifier.padding(vertical = 20.dp))
        }
        items(matches, key = { it.id }) { owner ->
          FilterOption(owner.name, owner.id in filters.owners, ko, { onChange(filters.toggleOwner(owner.id)) }, counts[owner.id] ?: 0) {
            MongleAvatarView(
              commodoreId = owner.id, avatarLooks = avatarLooks, runPhase = owner.runPhase,
              runStep = owner.runStep, fallbackInitial = owner.name.take(1), size = 28.dp,
            )
          }
        }
      }
    }
  }
}

@Composable
private fun FilterOption(
  label: String,
  checked: Boolean,
  ko: Boolean,
  onClick: () -> Unit,
  count: Int? = null,
  avatar: (@Composable () -> Unit)? = null,
) {
  Row(
    Modifier.fillMaxWidth().heightIn(min = 50.dp)
      .clickable(role = Role.Checkbox, onClick = onClick)
      .semantics { stateDescription = if (checked) (if (ko) "선택됨" else "Selected") else (if (ko) "선택 안 됨" else "Not selected") },
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    avatar?.invoke()
    Text(label, Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis)
    if (count != null) Text(count.toString(), color = MaterialTheme.colorScheme.onSurfaceVariant)
    Checkbox(checked = checked, onCheckedChange = null)
  }
}
