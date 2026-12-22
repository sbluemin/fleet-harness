package com.dotobokuri.fleet.nativeapp.admiral

import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.core.updateTransition
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.conversation.conversationAccent
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject
import kotlinx.coroutines.CancellationException

/** Same timing as the Console `.admiral-pane` fade; reduced motion swaps the pages at once. */
private val paneEasing = CubicBezierEasing(.42f, 0f, .58f, 1f)

private fun paneFade(reduced: Boolean) = ContentTransform(
  targetContentEnter = fadeIn(if (reduced) snap() else tween(310, delayMillis = 90, easing = paneEasing)),
  initialContentExit = fadeOut(if (reduced) snap() else tween(230, easing = paneEasing)),
  sizeTransform = null,
)

/** A page that is fading out must not take the tap meant for the page replacing it. */
private fun Modifier.ignoreTouches(leaving: Boolean) = if (!leaving) this else pointerInput(Unit) {
  awaitPointerEventScope {
    while (true) awaitPointerEvent(PointerEventPass.Initial).changes.forEach { it.consume() }
  }
}

@Composable
internal fun AdmiralSheet(title: String, store: AdmiralStore, close: () -> Unit, content: LazyListScope.() -> Unit) {
  AdmiralSheetFrame(store, close, header = { SheetTitle(title, Modifier.weight(1f)) }) {
    SheetList(rememberLazyListState(), Modifier.fillMaxWidth().weight(1f, fill = false), content)
  }
}

@Composable
private fun SheetTitle(title: String, modifier: Modifier) {
  Text(title, modifier, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold,
    maxLines = 1, overflow = TextOverflow.Ellipsis)
}

@Composable
private fun SheetList(state: LazyListState, modifier: Modifier, content: LazyListScope.() -> Unit) {
  LazyColumn(modifier, state = state, contentPadding = PaddingValues(top = 8.dp, bottom = 24.dp),
    verticalArrangement = Arrangement.spacedBy(10.dp), content = content)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AdmiralSheetFrame(
  store: AdmiralStore,
  close: () -> Unit,
  /** Set while the sheet shows a page inside itself; the system back gesture then returns instead of closing. */
  back: (() -> Unit)? = null,
  ownsBack: Boolean = false,
  header: @Composable RowScope.() -> Unit,
  body: @Composable ColumnScope.() -> Unit,
) {
  val ko = isAppKorean()
  val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
  val scope = rememberCoroutineScope()
  ModalBottomSheet(
    onDismissRequest = close,
    sheetState = sheet,
    sheetMaxWidth = 720.dp,
    contentColor = MaterialTheme.colorScheme.onSurface,
    dragHandle = null,
    properties = ModalBottomSheetProperties(shouldDismissOnBackPress = !ownsBack),
  ) {
    if (ownsBack) BackHandler {
      if (back != null) back() else scope.launch { sheet.hide() }.invokeOnCompletion { close() }
    }
    Column(
      Modifier.fillMaxWidth()
        .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
        .imePadding()
        .navigationBarsPadding()
        .padding(horizontal = 16.dp),
    ) {
      Row(Modifier.fillMaxWidth().padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        header()
        IconButton(onClick = close) { Icon(Icons.Rounded.Close, ko.word("닫기", "Close")) }
      }
      if (store.pending != null) LinearProgressIndicator(Modifier.fillMaxWidth())
      ErrorNotice(store)
      body()
    }
  }
}

@Composable
internal fun ActivitySheet(nav: AdmiralNavigation, reduced: Boolean, decide: (AskKey) -> Unit, close: () -> Unit) {
  val store = nav.store
  val state = store.state
  val ko = isAppKorean()
  var query by remember { mutableStateOf("") }
  val text = query.trim()
  var filter by remember { mutableStateOf<Section?>(null) }
  var openId by remember { mutableStateOf<String?>(null) }
  val prefs = LocalContext.current.let { context -> remember(context) { context.getSharedPreferences("admiral-activity", Context.MODE_PRIVATE) } }
  val folded = remember(prefs) {
    mutableStateMapOf<Section, Boolean>().apply { Section.entries.forEach { put(it, prefs.getBoolean(it.name, false)) } }
  }
  val boundary = store.feed.boundary
  var history by remember(text, boundary) { mutableStateOf(emptyList<Operation>()) }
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
      val rows = operations(page.rows("tasks"), page.rows("delegations").associateBy { it.str("id") })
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
  val all = remember(state.tasks, state.delegations) {
    // Creation order, so a new report never moves a row; the id settles ties.
    operations(state.tasks, state.delegations)
      .sortedWith(compareByDescending<Operation> { it.task.optLong("createdAt") }.thenBy { it.id })
  }
  val rows = remember(all, now) {
    all.filter { row ->
      !row.task.has("archivedAt") && (row.section != Section.RECENT ||
        !row.task.has("completedAt") || row.task.optLong("completedAt") + 86_400_000L > now)
    }
  }
  LaunchedEffect(rows) {
    val expiry = rows.filter { it.section == Section.RECENT && it.task.has("completedAt") }
      .minOfOrNull { it.task.optLong("completedAt") + 86_400_000L } ?: return@LaunchedEffect
    delay((expiry - System.currentTimeMillis()).coerceAtLeast(1L))
    now = System.currentTimeMillis()
  }

  val listState = rememberLazyListState()
  val drill = nav.leaving(close)
  // Live rows win: a history hit that is still in the ledger keeps updating while it is open.
  val find = { id: String -> all.firstOrNull { it.id == id } ?: history.firstOrNull { it.id == id } }
  val page = updateTransition(openId?.takeIf { find(it) != null }, label = "admiral-activity-page")

  val groups = rows.filter { it.matches(text) }.groupBy { it.section }
  val past = history.filter { old -> rows.none { it.id == old.id } && (filter == null || old.section == filter) }
  val shown = Section.entries.filter { (filter == null || filter == it) && !groups[it].isNullOrEmpty() }

  val activityList: LazyListScope.() -> Unit = {
    // The header badge counts these too, so say where the number comes from.
    if (state.approvals.isNotEmpty()) item(key = "approvals") {
      val accent = conversationAccent(state.tone, LocalFleetDarkTheme.current)
      Row(Modifier.fillMaxWidth().background(accent.button.copy(alpha = .16f), RoundedCornerShape(16.dp))
        .clickable(role = Role.Button) { close(); store.focusApproval() }.heightIn(min = 48.dp).padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Text(ko.word("승인 대기 · ${state.approvals.size}건", "Awaiting approval · ${state.approvals.size}"), Modifier.weight(1f),
          fontWeight = FontWeight.SemiBold, maxLines = 1)
        Icon(Icons.Rounded.ChevronRight, ko.word("승인 카드로 가기", "Go to the approval"))
      }
    }
    item(key = "search") {
      Column {
        OutlinedTextField(query, { if (it.length <= 200) query = it }, Modifier.fillMaxWidth(),
          placeholder = { Text(ko.word("과거·정리한 작전까지 검색", "Search current and past operations"), maxLines = 1, overflow = TextOverflow.Ellipsis) },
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
    if (state.phase == "error" && (filter == null || filter == Section.ATTENTION)) item(key = "turn-error") {
      val rawErr = state.run.str("detail").ifBlank { state.run.str("error") }
      Text(
        if (rawErr.isBlank()) ko.word("제독 응답 실패", "Admiral response failed") else localizeAdmiralError(rawErr, ko),
        color = MaterialTheme.colorScheme.error,
      )
    }
    for (section in shown) {
      val group = groups[section].orEmpty()
      val open = text.isNotEmpty() || folded[section] != true
      item(key = section.name) {
        Row(Modifier.fillMaxWidth().clickable(enabled = text.isEmpty(), role = Role.Button) {
          val value = folded[section] != true
          folded[section] = value
          prefs.edit().putBoolean(section.name, value).apply()
        }.padding(top = 12.dp, bottom = 2.dp), verticalAlignment = Alignment.CenterVertically) {
          Text(ko.word(section.ko, section.en) + " · " + group.size, Modifier.weight(1f),
            style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
          if (text.isEmpty()) Icon(if (open) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
            if (open) ko.word("접기", "Collapse") else ko.word("펼치기", "Expand"), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
      }
      if (open) items(group, key = { it.id }) { row -> OperationRow(row, nav, now) { openId = row.id } }
    }
    if (text.isNotEmpty()) {
      if (past.isNotEmpty()) {
        item(key = "past") { SectionTitle(ko.word("과거·정리한 작전", "Past and archived operations")) }
        items(past, key = { "past-" + it.id }) { row -> OperationRow(row, nav, now) { openId = row.id } }
      }
      item(key = "past-state") {
        when {
          loading -> LinearProgressIndicator(Modifier.fillMaxWidth())
          failed -> TextButton(onClick = { retry++ }) { Text(ko.word("검색 다시 시도", "Retry search")) }
          next != null -> TextButton(onClick = { offset = next ?: offset }) { Text(ko.word("더 보기", "Show more")) }
          past.isEmpty() && shown.isEmpty() ->
            Text(ko.word("검색 또는 필터에 맞는 작전이 없어요.", "No operation matches the current search or filter."))
        }
      }
    } else {
      if (shown.isEmpty()) item(key = "empty") {
        Text(if (filter == null) ko.word("진행 중인 작전이 없어요. 제독에게 일을 맡기면 여기에 모여요.",
          "No active operations. Work you give Admiral gathers here.")
        else ko.word("필터에 맞는 작전이 없어요.", "No operation matches this filter."),
          Modifier.padding(vertical = 16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
      }
      val hidden = state.historyCount + all.size - rows.size
      if (filter == null && hidden > 0) item(key = "older") {
        Text(ko.word("검색하면 지난 작전 ${hidden}건도 찾을 수 있어요.", "Search also covers $hidden past operations."),
          style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
      }
    }
  }

  // Both pages share one sheet, so opening an operation does not slide a new sheet up. The pages fill it:
  // a sheet sized to its content would jump whenever the list and the operation differ in height.
  val back = { openId = null }
  AdmiralSheetFrame(store, close, back = back.takeIf { page.targetState != null }, ownsBack = true, header = {
    page.AnimatedContent(Modifier.weight(1f), transitionSpec = { paneFade(reduced) }) { id ->
      Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).ignoreTouches(id != page.targetState),
        verticalAlignment = Alignment.CenterVertically) {
        if (id == null) {
          SheetTitle(ko.word("제독 작전", "Operations"), Modifier.weight(1f))
          TextButton(onClick = { store.change(ConsoleRoute.ADMIRAL_ACKNOWLEDGE) }, enabled = store.pending == null && state.unread) {
            Text(ko.word("모두 확인", "Mark all read"), maxLines = 1)
          }
        } else Row(Modifier.weight(1f).clickable(role = Role.Button, onClick = back).heightIn(min = 48.dp),
          verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          Icon(Icons.AutoMirrored.Rounded.ArrowBack, null, Modifier.size(20.dp))
          Text(ko.word("전체 작전", "All operations"), style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold, maxLines = 1)
        }
      }
    }
  }) {
    page.AnimatedContent(Modifier.fillMaxWidth().weight(1f), transitionSpec = { paneFade(reduced) }) { id ->
      val fill = Modifier.fillMaxSize().ignoreTouches(id != page.targetState)
      if (id == null) SheetList(listState, fill, activityList)
      else {
        // An operation that leaves the ledger keeps its last row while its page fades out.
        val last = remember { arrayOfNulls<Operation>(1) }
        val row = find(id)?.also { last[0] = it } ?: last[0]
        if (row != null) SheetList(rememberLazyListState(), fill, operationDetail(row, drill, decide))
      }
    }
  }
}

@Composable
internal fun SectionTitle(label: String) {
  Text(label, Modifier.padding(top = 12.dp), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
}

private fun holdText(hold: JSONObject, ko: Boolean) = localizeAdmiralText(hold.str("reason"), ko)

@Composable
private fun OperationRow(row: Operation, nav: AdmiralNavigation, now: Long, open: () -> Unit) {
  val task = row.task
  val ko = isAppKorean()
  Surface(onClick = open, shape = RoundedCornerShape(18.dp), color = MaterialTheme.colorScheme.surface,
    contentColor = MaterialTheme.colorScheme.onSurface) {
    Row(Modifier.fillMaxWidth().padding(12.dp), verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(10.dp)) {
      Text(task.str("emoji"), style = MaterialTheme.typography.titleMedium)
      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
          Text(task.str("title"), Modifier.weight(1f, fill = false), style = MaterialTheme.typography.titleSmall,
            maxLines = 2, overflow = TextOverflow.Ellipsis)
          if (task.str("status") == "completed" && row.at > nav.store.state.lastAcknowledgedAt) Badge()
        }
        val hold = row.hold
        Text(if (hold != null) ko.word("다음 진이 멈춰 있어요", "Next wave paused") + " · " + holdText(hold, ko) else task.str("description"),
          style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis,
          color = if (hold != null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
        val status = when (task.str("status")) {
          "cancelled", "closed" -> admiralStatusLabel(task.str("status"), ko)
          else -> null
        }
        Text(listOfNotNull(
          if (row.upcoming.isNotEmpty()) ko.word("다음 진 ${row.upcoming.size}척", "${row.upcoming.size} upcoming") else null,
          status, if (task.has("archivedAt")) ko.word("정리됨", "Archived") else null, relativeTime(row.at, now, ko).ifEmpty { null },
        ).joinToString(" · "), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
      }
      Icon(Icons.Rounded.ChevronRight, ko.word("작전 상세 보기", "Operation details"), tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
  }
}

/** The page behind `< All operations`: one operation with its crew, next waves and reports. */
@Composable
private fun operationDetail(row: Operation, nav: AdmiralNavigation, decide: (AskKey) -> Unit): LazyListScope.() -> Unit {
  val store = nav.store
  val state = store.state
  val task = row.task
  val ko = isAppKorean()
  val accent = conversationAccent(state.tone, LocalFleetDarkTheme.current)
  val idle = store.pending == null
  var confirmRecall by remember { mutableStateOf(false) }

  // Reports leave the chat, so this is where they are read: stored pages plus whatever just arrived.
  var stored by remember(row.id, store.feed.boundary) { mutableStateOf(emptyList<JSONObject>()) }
  var more by remember(row.id, store.feed.boundary) { mutableStateOf(false) }
  var before by remember(row.id, store.feed.boundary) { mutableStateOf<Long?>(null) }
  var attempt by remember { mutableIntStateOf(0) }
  var loading by remember { mutableStateOf(true) }
  var failed by remember { mutableStateOf(false) }
  LaunchedEffect(row.id, store.feed.boundary, before, attempt) {
    loading = true
    failed = false
    try {
      val page = store.reports(row.id, before)
      stored = (stored + page.rows("entries")).distinctBy { it.optLong("seq") }
      more = page.optBoolean("hasMore")
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      failed = true
    } finally {
      loading = false
    }
  }
  val ids = remember(task) { task.ids("delegationIds").toSet() }
  val reports = remember(stored, store.feed.entries, ids) {
    (stored + store.feed.entries.filter { entry -> entry.str("kind") == "text" && entry.ids("reportDelegationIds").any { it in ids } })
      .filter { it.str("text").isNotBlank() }.distinctBy { it.optLong("seq") }.sortedByDescending { it.optLong("seq") }
  }
  val live = store.feed.live.takeIf { it.text.isNotEmpty() && it.reports.any(ids::contains) }

  if (confirmRecall) ConfirmRecall(store, task) { confirmRecall = false }
  return {
    item(key = "info") {
      Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(listOf(task.str("emoji"), task.str("title")).filter(String::isNotBlank).joinToString(" "),
          style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
        val status = if (row.section == Section.ATTENTION) "attention" else task.str("status").let {
          if (row.upcoming.isNotEmpty() && it == "completed") "active" else it
        }
        Text(listOfNotNull(admiralStatusLabel(status, ko), if (task.has("archivedAt")) ko.word("정리됨", "Archived") else null,
          relativeTime(row.at, System.currentTimeMillis(), ko).ifEmpty { null }).joinToString(" · "),
          style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (task.str("description").isNotBlank()) Text(task.str("description"), style = MaterialTheme.typography.bodyMedium)
      }
    }
    row.hold?.let { hold ->
      item(key = "hold") {
        Surface(shape = RoundedCornerShape(18.dp), color = MaterialTheme.colorScheme.errorContainer,
          contentColor = MaterialTheme.colorScheme.onErrorContainer) {
          Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(ko.word("다음 진이 멈춰 있어요", "Next wave paused"), fontWeight = FontWeight.SemiBold)
            Text(holdText(hold, ko), style = MaterialTheme.typography.bodyMedium)
            Button(enabled = idle, onClick = { store.advance(row.id) }, colors = accent.buttonColors()) {
              Text(ko.word("다음 진 보내기", "Send next wave"), maxLines = 1)
            }
          }
        }
      }
    }
    store.advanceErrors[row.id]?.let { code ->
      item(key = "hold-error") { Text(localizeAdmiralError(code, ko), color = MaterialTheme.colorScheme.error) }
    }
    if (row.links.isNotEmpty()) {
      item(key = "crew-title") { SectionTitle(ko.word("담당 사령관과 목표", "Commodores and objectives")) }
      items(row.links, key = { "link-" + it.str("id") }) { link -> DelegationStrip(nav, link.str("id"), link, row.links, decide) }
    }
    if (row.upcoming.isNotEmpty()) {
      item(key = "waves-title") { SectionTitle(ko.word("다음 진 대기", "Upcoming waves")) }
      row.waves.forEach { (wave, ships) ->
        item(key = "wave-$wave") {
          Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(ko.word("${wave}진", "Wave $wave"), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            ships.forEach { ShipRow(it, nav) }
          }
        }
      }
    }
    if (row.recallable) item(key = "recall") {
      OutlinedButton(enabled = idle, onClick = { confirmRecall = true }, modifier = Modifier.fillMaxWidth(),
        colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error)) {
        Text(ko.word("작전 거둬들이기", "Recall operation"), maxLines = 1)
      }
    }
    if (reports.isNotEmpty() || live != null || failed) item(key = "reports-title") {
      SectionTitle(ko.word("자동 보고", "Automatic reports"))
    }
    if (live != null) item(key = "report-live") {
      Column {
        Text(ko.word("자동 보고 중", "Reporting"), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        AdmiralBubble(nav, live.text, null, actions = false)
      }
    }
    items(reports, key = { "report-" + it.optLong("seq") }) { ReportRow(it, nav) }
    item(key = "reports-state") {
      when {
        loading -> LinearProgressIndicator(Modifier.fillMaxWidth())
        failed -> TextButton(onClick = { attempt++ }) { Text(ko.word("보고 다시 불러오기", "Reload reports")) }
        more -> TextButton(onClick = { before = stored.minOfOrNull { it.optLong("seq") } }) { Text(ko.word("이전 보고 더 보기", "Earlier reports")) }
      }
    }
  }
}

@Composable
private fun ShipRow(ship: JSONObject, nav: AdmiralNavigation) {
  val target = ship.str("commodoreId").ifEmpty { TASKFORCE + ship.str("taskforceId") }
  val ko = isAppKorean()
  val name = nav.crewName(target).ifBlank {
    if (target.startsWith(TASKFORCE)) ko.word("태스크포스", "TaskForce") else ko.word("사령관", "Commodore")
  }
  Surface(shape = RoundedCornerShape(18.dp), color = MaterialTheme.colorScheme.surfaceContainer,
    contentColor = MaterialTheme.colorScheme.onSurface) {
    Row(Modifier.fillMaxWidth().padding(12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
      CrewAvatar(nav, target, name, 32.dp)
      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(name, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
        Text(ship.str("goal"), style = MaterialTheme.typography.bodyMedium)
        ship.ids("items").forEach { Text("· $it", style = MaterialTheme.typography.bodySmall) }
        if (ship.str("why").isNotBlank()) Text(ship.str("why"), style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant)
      }
    }
  }
}

@Composable
private fun ReportRow(entry: JSONObject, nav: AdmiralNavigation) {
  val ko = isAppKorean()
  var open by remember { mutableStateOf(false) }
  val text = entry.str("text")
  Column {
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { open = !open }.heightIn(min = 48.dp),
      verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      Icon(Icons.Rounded.AutoAwesome, null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
      Text(text.substringBefore("```").trim().ifEmpty { ko.word("자동 보고", "Automatic report") }.replace('\n', ' '), Modifier.weight(1f),
        style = MaterialTheme.typography.bodyMedium, maxLines = if (open) 1 else 2, overflow = TextOverflow.Ellipsis)
      Text(relativeTime(entry.optLong("at"), System.currentTimeMillis(), ko), style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
      Icon(if (open) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
        if (open) ko.word("보고 접기", "Collapse report") else ko.word("보고 펼치기", "Expand report"),
        tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    if (open) AdmiralBubble(nav, text, entry, actions = false)
  }
}
