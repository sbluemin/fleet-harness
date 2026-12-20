package com.dotobokuri.fleet.nativeapp.admiral

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
import kotlinx.coroutines.delay
import org.json.JSONObject
import kotlinx.coroutines.CancellationException

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AdmiralSheet(
  title: String,
  store: AdmiralStore,
  close: () -> Unit,
  content: LazyListScope.() -> Unit,
) {
  val ko = isAppKorean()
  ModalBottomSheet(
    onDismissRequest = close,
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    sheetMaxWidth = 720.dp,
    contentColor = MaterialTheme.colorScheme.onSurface,
    dragHandle = null,
  ) {
    Column(
      Modifier.fillMaxWidth()
        .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
        .imePadding()
        .navigationBarsPadding()
        .padding(horizontal = 16.dp),
    ) {
      Row(Modifier.fillMaxWidth().padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
        IconButton(onClick = close) { Icon(Icons.Rounded.Close, ko.word("닫기", "Close")) }
      }
      if (store.pending != null) LinearProgressIndicator(Modifier.fillMaxWidth())
      ErrorNotice(store)
      LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false),
        contentPadding = PaddingValues(top = 8.dp, bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp), content = content)
    }
  }
}

internal fun delegationStatusLabel(status: String, ko: Boolean): String? = when (status) {
  "queued" -> ko.word("대기", "Queued")
  "working" -> ko.word("진행 중", "In progress")
  "waiting_input" -> ko.word("확인 대기", "Needs input")
  "completed" -> ko.word("완료", "Completed")
  "failed" -> ko.word("실패", "Failed")
  "cancelled" -> ko.word("취소됨", "Cancelled")
  "excluded" -> ko.word("범위 제외", "Excluded")
  else -> null
}

private fun activityTitle(event: JSONObject, ko: Boolean): String {
  val title = event.str("title")
  val alias = event.str("commodoreAlias")
  // Each update records its own status. Looking up the current delegation would rewrite history.
  val suffix = title.substringAfterLast(" · ")
  val status = event.str("status").ifBlank { suffix }
  val label = delegationStatusLabel(status, ko)
  if (label != null && suffix == status) {
    val name = title.substringBeforeLast(" · ", alias)
    return if (name.isBlank()) label else "$name · $label"
  }
  return when (event.str("kind")) {
    "turn_started" -> ko.word("제독이 처리를 시작했어요", "Admiral started processing")
    "turn_completed" -> ko.word("제독의 응답이 도착했어요", "Admiral response ready")
    "turn_error" -> ko.word("제독이 응답하지 못했어요", "Admiral response failed")
    "delegation_created" -> if (alias.isBlank()) title else ko.word("$alias · 위임 시작", "Delegated to $alias")
    "delegation_updated", "delegation_completed", "delegation_attention", "commodore_ask" ->
      if (alias.isNotBlank() && label != null) "$alias · $label" else title
    else -> title
  }
}

private enum class Section(val ko: String, val en: String) {
  ATTENTION("확인 필요", "Needs attention"),
  ACTIVE("진행 중", "In progress"),
  RECENT("최근 완료", "Recently finished"),
}

private data class TaskRow(val task: JSONObject, val links: List<JSONObject>) {
  val id = task.str("id")
  val section = when {
    task.str("status") == "attention" || links.any {
      !it.has("excludedAt") && !it.has("recoveredBy") && (it.optBoolean("needsAttention") ||
        it.str("status") in listOf("waiting_input", "failed") || it.rows("openAsks").isNotEmpty())
    } -> Section.ATTENTION
    task.str("status") == "active" -> Section.ACTIVE
    else -> Section.RECENT
  }

  fun matches(text: String): Boolean {
    fun JSONObject.containsText(vararg fields: String) = fields.any { str(it).contains(text, ignoreCase = true) }
    return text.isBlank() || task.containsText("title", "description", "emoji") || links.any { row ->
      row.containsText("commodoreAlias", "taskforceName", "request", "summary", "latestReply", "objectiveTitle") ||
        row.rows("objectives").any { it.containsText("title") }
    }
  }
}

private fun tasks(rows: List<JSONObject>, links: Map<String, JSONObject>) = rows.distinctBy { it.str("id") }.map {
  TaskRow(it, it.ids("delegationIds").distinct().mapNotNull(links::get))
}

@Composable
internal fun ActivitySheet(nav: AdmiralNavigation, decide: (AskKey) -> Unit, close: () -> Unit) {
  val store = nav.store
  val state = store.state
  val ko = isAppKorean()
  var query by remember { mutableStateOf("") }
  val text = query.trim()
  var filter by remember { mutableStateOf<Section?>(null) }
  val expanded = remember { mutableStateMapOf<String, Boolean>() }
  val boundary = store.feed.boundary
  var history by remember(text, boundary) { mutableStateOf(emptyList<TaskRow>()) }
  var offset by remember(text, boundary) { mutableIntStateOf(0) }
  var next by remember(text, boundary) { mutableStateOf<Int?>(null) }
  var retry by remember { mutableIntStateOf(0) }
  var failed by remember(text, boundary) { mutableStateOf(false) }
  var loading by remember(text, boundary) { mutableStateOf(false) }

  LaunchedEffect(text, boundary, offset, retry) {
    if (text.isEmpty()) return@LaunchedEffect
    loading = true
    failed = false
    if (offset == 0) delay(300)
    try {
      val page = store.post(ConsoleRoute.ADMIRAL_TASK_HISTORY, JSONObject().put("query", text).put("offset", offset))
      val rows = tasks(page.rows("tasks"), page.rows("delegations").associateBy { it.str("id") })
      history = (history + rows).distinctBy { it.id }
      next = page.optInt("nextOffset", -1).takeIf { it > offset }
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      failed = true
    } finally {
      loading = false
    }
  }
  var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
  val rows = remember(state.tasks, state.delegations, now) {
    tasks(state.tasks, state.delegations).filter { row ->
      !row.task.has("archivedAt") && (row.section != Section.RECENT ||
        !row.task.has("completedAt") || row.task.optLong("completedAt") + 86_400_000L > now)
    }.sortedByDescending { it.task.optLong("updatedAt") }
  }
  LaunchedEffect(rows) {
    val expiry = rows.filter { it.section == Section.RECENT && it.task.has("completedAt") }
      .minOfOrNull { it.task.optLong("completedAt") + 86_400_000L } ?: return@LaunchedEffect
    delay((expiry - System.currentTimeMillis()).coerceAtLeast(1L))
    now = System.currentTimeMillis()
  }

  val groups = rows.filter { it.matches(text) }.groupBy { it.section }
  val past = history.filter { old -> rows.none { it.id == old.id } && (filter == null || old.section == filter) }
  val drill = AdmiralNavigation(store, nav.open,
    { close(); nav.commodore(it) }, { close(); nav.taskforce(it) }, { cid, oid -> close(); nav.objective(cid, oid) })

  AdmiralSheet(ko.word("제독 활동", "Activity"), store, close) {
    item {
      Column {
        Row(verticalAlignment = Alignment.CenterVertically) {
          Text(state.subtitle(ko), Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
          TextButton(onClick = { store.change(ConsoleRoute.ADMIRAL_ACKNOWLEDGE) },
            enabled = store.pending == null && (state.status == "complete" || state.unread)) {
            Text(ko.word("모두 확인", "Mark all read"))
          }
        }
        OutlinedTextField(query, { if (it.length <= 200) query = it }, Modifier.fillMaxWidth(),
          placeholder = { Text(ko.word("과거·정리한 태스크까지 검색", "Search current and past tasks"), maxLines = 1) },
          singleLine = true, leadingIcon = { Icon(Icons.Rounded.Search, null) },
          trailingIcon = { if (query.isNotEmpty()) IconButton(onClick = { query = "" }) {
            Icon(Icons.Rounded.Close, ko.word("검색어 지우기", "Clear search"))
          } }, shape = RoundedCornerShape(18.dp))
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
          FilterChip(filter == null, { filter = null }, { Text(ko.word("전체", "All")) })
          Section.entries.forEach { section ->
            FilterChip(filter == section, { filter = section }, { Text(ko.word(section.ko, section.en)) })
          }
        }
      }
    }
    for (section in Section.entries) {
      if (filter != null && filter != section) continue
      val group = groups[section].orEmpty()
      item {
        SectionTitle(ko.word(section.ko, section.en) + " · " + group.size)
      }
      if (section == Section.ATTENTION && state.phase == "error") item {
        Text(state.run.str("detail").ifBlank { state.run.str("error").ifBlank { ko.word("제독 응답 실패", "Admiral response failed") } },
          color = MaterialTheme.colorScheme.error)
      }
      items(group, key = { it.id }) { row ->
        TaskCard(row, drill, expanded[row.id] ?: (section == Section.ATTENTION), { expanded[row.id] = it }, decide)
      }
    }
    if (text.isNotEmpty()) {
      item { SectionTitle(ko.word("과거·정리한 태스크", "Past and archived tasks")) }
      items(past, key = { "past-" + it.id }) { row ->
        TaskCard(row, drill, expanded[row.id] == true, { expanded[row.id] = it }, decide)
      }
      item {
        when {
          loading -> LinearProgressIndicator(Modifier.fillMaxWidth())
          failed -> TextButton(onClick = { retry++ }) { Text(ko.word("검색 다시 시도", "Retry search")) }
          next != null -> TextButton(onClick = { offset = next ?: offset }) { Text(ko.word("더 보기", "Show more")) }
          past.isEmpty() -> Text(ko.word("일치하는 과거 태스크가 없어요.", "No matching past tasks."))
        }
      }
    } else if (filter == null) {
      if (state.historyCount > 0) item {
        Text(ko.word("검색하면 지난 태스크 ${state.historyCount}건도 찾을 수 있어요.",
          "Search also covers ${state.historyCount} past tasks."), style = MaterialTheme.typography.bodySmall)
      }
      if (state.activity.isNotEmpty()) item { SectionTitle(ko.word("최근 소식", "Recent updates")) }
      items(state.activity.take(8)) { event ->
        val link = state.delegations[event.str("delegationId")]
        val room = event.str("taskforceId").ifBlank { link?.str("taskforceId").orEmpty() }
        val owner = event.str("commodoreId").ifBlank { link?.str("commodoreId").orEmpty() }
        val goal = event.str("objectiveId")
        val ask = store.asks.firstOrNull { it.key.delegationId == event.str("delegationId") }
        Text(activityTitle(event, ko), Modifier.fillMaxWidth().clickable(
          enabled = ask != null || room.isNotEmpty() || owner.isNotEmpty(),
        ) {
          when {
            ask != null -> decide(ask.key)
            goal.isNotEmpty() && owner.isNotEmpty() && !owner.startsWith("taskforce:") -> drill.objective(owner, goal)
            room.isNotEmpty() -> drill.taskforce(room)
            else -> drill.commodore(owner)
          }
        }.padding(vertical = 6.dp), style = MaterialTheme.typography.bodyMedium)
      }
    }
  }
}

@Composable
internal fun SectionTitle(label: String) {
  Text(label, Modifier.padding(top = 12.dp), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
}

@Composable
private fun TaskCard(row: TaskRow, nav: AdmiralNavigation, expanded: Boolean, toggle: (Boolean) -> Unit, decide: (AskKey) -> Unit) {
  val task = row.task
  val ko = isAppKorean()
  Surface(shape = RoundedCornerShape(18.dp), color = MaterialTheme.colorScheme.surface,
    contentColor = MaterialTheme.colorScheme.onSurface) {
    Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
      Row(Modifier.fillMaxWidth().clickable { toggle(!expanded) }.heightIn(min = 44.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(task.str("emoji"))
        Text(task.str("title"), Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
        if (task.str("status") == "completed" && task.optLong("completedAt", task.optLong("updatedAt")) > nav.store.state.lastAcknowledgedAt) {
          Badge()
        }
        Icon(if (expanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
          ko.word("상세 보기", "Details"), tint = MaterialTheme.colorScheme.onSurfaceVariant)
      }
      if (expanded) {
        Text(task.str("description"), style = MaterialTheme.typography.bodyMedium)
        for (link in row.links) DelegationStrip(nav, link.str("id"), link, decide)
      } else {
        Text(row.links.map { it.str("taskforceName").ifBlank { it.str("commodoreAlias") } }.distinct().joinToString(" · "),
          style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
      }
    }
  }
}
