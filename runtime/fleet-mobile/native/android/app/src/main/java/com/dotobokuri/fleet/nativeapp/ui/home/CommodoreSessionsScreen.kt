package com.dotobokuri.fleet.nativeapp.ui.home

import com.dotobokuri.fleet.nativeapp.ui.FleetDropdownMenu
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.FilterList
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.attention.AttentionRow
import com.dotobokuri.fleet.nativeapp.attention.LocalAttentionUiBridge
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.conversation.HubSignal
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem
import com.dotobokuri.fleet.nativeapp.objectives.ObjectivesResponseParser
import com.dotobokuri.fleet.nativeapp.profile.ProfileModelGroup
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

internal class CommodoreSessionsLabels(val korean: Boolean) {
  val attention: String get() = if (korean) "확인 필요" else "Needs you"
  val search get() = if (korean) "목표 검색" else "Search objectives"
  val filter get() = if (korean) "목표 필터" else "Filter objectives"
  val clearSearch get() = if (korean) "검색 지우기" else "Clear search"
  val clearFilter get() = if (korean) "필터 해제" else "Clear filter"
  val unread get() = if (korean) "새 소식" else "New update"
  val completed get() = if (korean) "완료 됨" else "Completed"
  val manage get() = if (korean) "작전 구역 관리" else "Manage theaters"
  val noMatch get() = if (korean) "조건에 맞는 목표가 없어요." else "No objectives match."
  val ended get() = if (korean) "연결이 끝나 지휘관 세션을 볼 수 없어요. 다시 연결해 주세요." else "The connection ended. Reconnect to view commander sessions."
  fun option(filter: SessionFilter) = when (filter) {
    SessionFilter.ALL -> if (korean) "전체" else "All"
    SessionFilter.ACTIVE -> state(CommodoreSessionState.RUNNING)
    SessionFilter.WAITING -> if (korean) "확인 대기" else "Waiting"
  }
  val done: String get() = if (korean) "완료" else "Completed"
  val loading: String get() = if (korean) "지휘관 세션을 불러오는 중…" else "Loading commander sessions…"
  val empty: String get() = if (korean) "등록된 목표가 없어요." else "No objectives yet."
  val failed: String get() = if (korean) "지휘관 세션을 불러오지 못했어요." else "Couldn't load commander sessions."
  val unavailable: String get() = if (korean) "이 연결 권한으로는 지휘관 세션을 볼 수 없어요." else "This connection can't view commander sessions."
  val retry: String get() = if (korean) "다시 시도" else "Try again"
  val open: String get() = if (korean) "세션 열기" else "Open session"
  val theaters: String get() = if (korean) "작전 구역" else "Theaters"
  val theatersEmpty: String get() = if (korean) "추가한 작전 구역이 없어요. 목표는 사령관 폴더 안에서만 작업해요." else "No Theaters added. Objectives work only inside the commodore folder."
  val theaterMissing: String get() = if (korean) "찾을 수 없음" else "Not found"
  fun board(name: String) = if (korean) "플로우에서 ${name} 목표 보기" else "View $name's objectives in Flow"
  val archive: String get() = if (korean) "보관한 완료 목표" else "Archived completed objectives"

  fun state(state: CommodoreSessionState): String = when (state) {
    CommodoreSessionState.REVIEW -> if (korean) "검토 대기" else "Awaiting review"
    CommodoreSessionState.REPLY -> if (korean) "응답 대기" else "Awaiting reply"
    CommodoreSessionState.RUNNING -> if (korean) "진행 중" else "In progress"
    CommodoreSessionState.IDLE -> if (korean) "대기" else "Idle"
    CommodoreSessionState.FRESH -> if (korean) "시작 전" else "Not started"
    CommodoreSessionState.DONE -> done
  }
}

internal sealed interface SessionsLoad {
  data object Loading : SessionsLoad
  data object Unavailable : SessionsLoad
  data object Failed : SessionsLoad
  data object Ended : SessionsLoad
  data class Ready(val objectives: List<ObjectiveItem>) : SessionsLoad
}

private class SessionsUnavailable(val ended: Boolean = false) : Exception()

/** One owner-scoped `objectives/state` read. The parser drops other owners, removed and archived rows. */
private suspend fun fetchCommodoreObjectives(session: ConsoleSessionHandle, commodoreId: String, korean: Boolean): List<ObjectiveItem> {
  if (!session.isValid) throw SessionsUnavailable(ended = true)
  if (session.accessGrade != ConsoleEntry.ACCESS_FULL) throw SessionsUnavailable()
  val body = ObjectivesResponseParser.buildStateRequestBody(commodoreId, if (korean) "ko" else "en")
  val response = session.post(ConsoleRoute.OBJECTIVES_STATE, body)
  if (response.status == 401 || !session.isValid) throw SessionsUnavailable(ended = true)
  if (response.status == 403) throw SessionsUnavailable()
  if (response.status !in 200..299) throw IllegalStateException("objectives/state ${response.status}")
  return withContext(Dispatchers.Default) { ObjectivesResponseParser.parseStateResponse(response.body, commodoreId).objectives }
}

private suspend fun loadSessions(session: ConsoleSessionHandle, commodoreId: String, korean: Boolean): SessionsLoad = try {
  SessionsLoad.Ready(fetchCommodoreObjectives(session, commodoreId, korean))
} catch (e: CancellationException) {
  throw e
} catch (e: SessionsUnavailable) {
  if (e.ended) SessionsLoad.Ended else SessionsLoad.Unavailable
} catch (e: FleetException) {
  when {
    e.httpStatus == 401 || e.code == FleetErrorCode.SESSION_ENDED || e.code == FleetErrorCode.UNAUTHORIZED -> SessionsLoad.Ended
    e.httpStatus == 403 || e.code == FleetErrorCode.ACCESS_DENIED -> SessionsLoad.Unavailable
    else -> SessionsLoad.Failed
  }
} catch (_: Throwable) {
  SessionsLoad.Failed
}

/**
 * The commodore's board, re-read on this owner's objective events and on a reconnect (no timer). A
 * failed background refresh keeps the rows already shown; losing the login clears them.
 */
@Composable
internal fun rememberCommodoreObjectives(session: ConsoleSessionHandle, commodoreId: String, korean: Boolean, refresh: Int): Pair<SessionsLoad, () -> Unit> {
  var load by remember(session.sessionKey, commodoreId) { mutableStateOf<SessionsLoad>(SessionsLoad.Loading) }
  var revision by remember(session.sessionKey, commodoreId) { mutableIntStateOf(0) }
  DisposableEffect(session.sessionKey, commodoreId) {
    val stop = session.conversationEvents?.subscribe(commodoreId) { signal ->
      when (signal) {
        is HubSignal.Objective, HubSignal.Ready, HubSignal.Gap -> revision++
        else -> Unit
      }
    }
    val detach = session.onInvalidate { revision++ }
    onDispose {
      stop?.invoke()
      detach()
    }
  }
  LaunchedEffect(session.sessionKey, commodoreId, korean, refresh, revision) {
    if (revision > 0) delay(150) // Coalesce a burst of board events into one read.
    val next = loadSessions(session, commodoreId, korean)
    if (next !is SessionsLoad.Failed || load !is SessionsLoad.Ready) load = next
  }
  val retry: () -> Unit = {
    if (load !is SessionsLoad.Ready) load = SessionsLoad.Loading
    revision++
  }
  return load to retry
}

@Composable
internal fun sessionSummaryValue(load: SessionsLoad, commodore: CommodoreItem, korean: Boolean): String? {
  val bridge = LocalAttentionUiBridge.current?.takeUnless { it.readOnly }
  if (load !is SessionsLoad.Ready) return null
  val attention = bridge?.let { commodoreAttentionRows(it.rows, it.panelEntries, commodore.id).size } ?: 0
  return commodoreSessionsValue(attention, load.objectives, korean)
}

@Composable
internal fun CommodoreSessionsScreen(
  session: ConsoleSessionHandle,
  commodore: CommodoreItem,
  korean: Boolean,
  load: SessionsLoad,
  launchRoster: List<ProfileModelGroup>,
  retry: () -> Unit,
  onRequest: (OwnerConversationRequest) -> Unit,
  onTheaters: () -> Unit,
  onBoard: () -> Unit,
  avatarLooks: Map<String, AvatarLook>,
) {
  val palette = rememberHomePalette()
  val labels = remember(korean) { CommodoreSessionsLabels(korean) }
  val bridge = LocalAttentionUiBridge.current?.takeUnless { it.readOnly }
  val entries = LocalCommodoreSessionEntries.current
  if (load !is SessionsLoad.Ready) {
    val message = when (load) {
      SessionsLoad.Loading -> labels.loading
      SessionsLoad.Ended -> labels.ended
      SessionsLoad.Unavailable -> labels.unavailable
      else -> labels.failed
    }
    SessionsCenter(message, palette.secondaryText, "commodore-sessions-status") {
      if (load is SessionsLoad.Failed) {
        TextButton(onClick = retry, modifier = Modifier.testTag("commodore-sessions-retry")) { Text(labels.retry) }
      }
    }
    return
  }
  var query by rememberSaveable { mutableStateOf("") }
  var filter by rememberSaveable { mutableStateOf(SessionFilter.ALL) }
  var chatId by rememberSaveable { mutableStateOf<String?>(null) }
  var detailId by rememberSaveable { mutableStateOf<String?>(null) }
  var archive by rememberSaveable { mutableStateOf(false) }
  val byId = remember(load) { load.objectives.associateBy { it.id } }
  val chat = byId[chatId]
  val detail = byId[detailId]
  val viewing = detail?.id ?: chat?.id
  val context = LocalContext.current
  val reads = remember(session.activeConsoleId) { SessionReadStore.forConsole(context, session.activeConsoleId) }
  var unreadIds by remember { mutableStateOf(emptySet<String>()) }
  LaunchedEffect(load, viewing) {
    if (chat == null) chatId = null
    if (detail == null) detailId = null
    unreadIds = reads.unreadIds(load.objectives, viewing)
  }
  SessionDestinations(
    session, commodore, labels, avatarLooks, chat, detail, archive, byId.keys,
    closeChat = { chatId = null }, openDetail = { detailId = it }, closeDetail = { detailId = null },
    closeArchive = { archive = false }, refresh = retry,
  )
  val sections = remember(load, bridge, query, filter, unreadIds, launchRoster, korean) {
    val attention = bridge?.let { commodoreAttentionRows(it.rows, it.panelEntries, commodore.id) }.orEmpty()
    val requests = bridge?.let { it.panelEntries + it.questions }.orEmpty()
      .map { it.selection.request }.filter { it.ownerId == commodore.id }
    sessionSections(load.objectives, attention, requests, query, filter, unreadIds, launchRoster, korean)
  }
  val listState = rememberLazyListState()
  val searching = query.isNotBlank()
  val browsing = !searching && filter == SessionFilter.ALL
  var freshOpen by rememberSaveable { mutableStateOf(true) }
  var doneOpen by rememberSaveable { mutableStateOf(false) }
  var searchFresh by rememberSaveable(searching) { mutableStateOf(true) }
  var searchDone by rememberSaveable(searching) { mutableStateOf(true) }
  val showFresh = if (searching) searchFresh else freshOpen
  val showDone = if (searching) searchDone else doneOpen
  val onOpenSession: (CommodoreSessionRow) -> Unit = { row ->
    byId[row.objectiveId]?.let { if (it.hasSession) chatId = it.id else detailId = it.id }
  }
  val onOpenAttention: (AttentionRow) -> Unit = { row ->
    if (entries?.openAttention?.invoke(row) == true) onRequest(OwnerConversationRequest())
  }
  val (band, live, fresh, done) = sections
  Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
    SessionSearch(labels, palette, query, { query = it }, filter, { filter = it })
    LazyColumn(
      state = listState,
      modifier = Modifier.widthIn(max = 560.dp).fillMaxSize().testTag("commodore-sessions"),
      contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      if (browsing) item("flow") {
        val title = labels.board(commodore.name)
        SessionsCard(palette) {
          SessionLine(palette, title, null, palette.mutedText, null, title, "commodore-sessions-board", onBoard)
        }
      }
      if (band.isNotEmpty()) {
        item("attention-head") { SectionHead("${labels.attention} · ${band.size}", palette.statusWaiting) }
        item("attention") {
          SessionsCard(palette) {
            band.forEachIndexed { index, row ->
              if (index > 0) CardDivider(palette)
              SessionLine(
                palette = palette,
                title = row.title,
                detail = row.detail,
                detailColor = palette.statusWaiting,
                trailing = null,
                openLabel = labels.open,
                tag = "commodore-sessions-attention-${row.id}",
                onClick = { onOpenAttention(row) },
                glyph = if (row.objectiveId != null || row.executionMode != null) {
                  com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveGlyph(
                    objectiveId = row.objectiveId,
                    explicitMode = row.executionMode,
                  )
                } else null,
              )
            }
          }
        }
      }
      if (live.isNotEmpty()) item("live") { SessionRowsCard(palette, labels, live, onOpenSession) }
      if (fresh.isNotEmpty()) {
        item("fresh-head") {
          SectionToggle("${labels.state(CommodoreSessionState.FRESH)} · ${fresh.size}", palette, showFresh) {
            if (searching) searchFresh = !searchFresh else freshOpen = !freshOpen
          }
        }
        if (showFresh) item("fresh") { SessionRowsCard(palette, labels, fresh, onOpenSession) }
      }
      if (done.isNotEmpty()) {
        item("done-head") {
          SectionToggle("${labels.completed} · ${done.size}", palette, showDone) {
            if (searching) searchDone = !searchDone else doneOpen = !doneOpen
          }
        }
        if (showDone) item("done") { SessionRowsCard(palette, labels, done, onOpenSession) }
      }
      if (sections.empty) item("status") {
        Column(Modifier.fillMaxWidth().padding(12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
          Text(if (browsing) labels.empty else labels.noMatch, color = palette.secondaryText)
          if (filter != SessionFilter.ALL) TextButton(onClick = { filter = SessionFilter.ALL }) { Text(labels.clearFilter) }
        }
      }
      if (browsing) {
        item("theaters-head") {
          val count = commodore.theaters.size
          SectionHead(if (count == 0) labels.theaters else "${labels.theaters} · $count", palette.secondaryText)
        }
        item("theaters") {
          SessionsCard(palette) {
            commodore.theaters.forEach { theater ->
              SessionLine(palette, theater.label, if (theater.available) null else labels.theaterMissing,
                palette.statusError, null, labels.manage, "commodore-sessions-theater-${theater.id}", onTheaters)
              CardDivider(palette)
            }
            SessionLine(palette, labels.manage, labels.theatersEmpty.takeIf { commodore.theaters.isEmpty() },
              palette.mutedText, null, labels.manage, "commodore-sessions-theaters", onTheaters)
          }
        }
        item("archive") {
          SessionsCard(palette) {
            SessionLine(palette, labels.archive, null, palette.mutedText, null, labels.archive, "commodore-sessions-archive", { archive = true })
          }
        }
      }
      item("bottom") { Spacer(Modifier.height(16.dp)) }
    }
  }
}

@Composable
private fun SessionRowsCard(palette: HomePalette, labels: CommodoreSessionsLabels, rows: List<CommodoreSessionRow>, onOpen: (CommodoreSessionRow) -> Unit) {
  SessionsCard(palette) {
    rows.forEachIndexed { index, row ->
      if (index > 0) CardDivider(palette)
      val waiting = row.waiting && row.state != CommodoreSessionState.DONE
      val stateLabel = labels.state(row.state)
      SessionLine(
        palette = palette,
        title = row.title,
        badge = stateLabel,
        detail = row.modelLabel?.takeIf(String::isNotBlank),
        detailColor = when {
          waiting -> palette.statusWaiting
          row.state == CommodoreSessionState.RUNNING -> palette.statusLive
          else -> palette.mutedText
        },
        trailing = row.progress,
        unreadLabel = labels.unread.takeIf { row.unread },
        openLabel = labels.open,
        tag = "commodore-sessions-row-${row.objectiveId}",
        onClick = { onOpen(row) },
        glyph = com.dotobokuri.fleet.nativeapp.objectives.objectiveGlyph(row.executionMode),
      )
    }
  }
}

@Composable
private fun SectionHead(text: String, color: Color) {
  Text(
    text = text,
    style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
    color = color,
    modifier = Modifier.padding(start = 4.dp, top = 16.dp, bottom = 8.dp).semantics { heading() },
  )
}

@Composable
private fun SessionsCard(palette: HomePalette, content: @Composable () -> Unit) {
  Surface(
    shape = RoundedCornerShape(16.dp),
    color = if (palette.isDark) palette.floatingSurface else palette.subtleSurface,
    border = BorderStroke(1.dp, palette.hairline),
    modifier = Modifier.fillMaxWidth(),
  ) {
    Column { content() }
  }
}

@Composable
private fun CardDivider(palette: HomePalette) {
  HorizontalDivider(Modifier.padding(start = 16.dp), thickness = 0.5.dp, color = palette.hairline)
}

@Composable
private fun SessionLine(
  palette: HomePalette,
  title: String,
  detail: String?,
  detailColor: Color,
  trailing: String?,
  openLabel: String,
  tag: String,
  onClick: () -> Unit,
  unreadLabel: String? = null,
  badge: String? = null,
  glyph: com.dotobokuri.fleet.nativeapp.objectives.ObjectiveGlyph? = null,
) {
  Row(
    Modifier
      .fillMaxWidth()
      .heightIn(min = 56.dp)
      .clickable(onClickLabel = openLabel, role = Role.Button, onClick = onClick)
      .testTag(tag)
      .padding(horizontal = 16.dp, vertical = 10.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Column(Modifier.weight(1f)) {
      com.dotobokuri.fleet.nativeapp.objectives.ObjectiveTitleText(
        title = title,
        glyph = glyph,
        fontWeight = if (unreadLabel != null) FontWeight.Bold else null,
        style = MaterialTheme.typography.bodyLarge,
        color = palette.primaryText,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
      )
      if (badge != null) {
        Row(Modifier.padding(top = 3.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
          Text(
            badge, Modifier.background(detailColor.copy(alpha = 0.12f), CircleShape).padding(horizontal = 7.dp, vertical = 2.dp),
            style = MaterialTheme.typography.labelSmall, color = detailColor, maxLines = 1,
          )
          if (detail != null) Text(detail, style = MaterialTheme.typography.bodySmall, color = palette.secondaryText, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
      } else if (detail != null) {
        Text(detail, style = MaterialTheme.typography.bodySmall, color = detailColor, maxLines = 2, overflow = TextOverflow.Ellipsis)
      }
    }
    if (trailing != null) {
      Text(trailing, style = MaterialTheme.typography.bodyMedium, color = palette.mutedText, maxLines = 1)
    }
    if (unreadLabel != null) {
      Box(Modifier.size(8.dp).background(MaterialTheme.colorScheme.primary, CircleShape).semantics { contentDescription = unreadLabel })
    }
    Icon(Icons.Rounded.ChevronRight, contentDescription = null, tint = palette.mutedText, modifier = Modifier.size(18.dp))
  }
}

@Composable
internal fun SessionsCenter(text: String, color: Color, tag: String, action: (@Composable () -> Unit)? = null) {
  Box(Modifier.fillMaxSize().padding(24.dp).testTag(tag), contentAlignment = Alignment.Center) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
      Text(text, style = MaterialTheme.typography.bodyMedium, color = color, textAlign = TextAlign.Center)
      if (action != null) {
        Spacer(Modifier.height(8.dp))
        action()
      }
    }
  }
}

@Composable
private fun SectionToggle(text: String, palette: HomePalette, open: Boolean, toggle: () -> Unit) {
  Row(
    Modifier.fillMaxWidth().heightIn(min = 44.dp).clickable(role = Role.Button, onClick = toggle).padding(horizontal = 4.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Text(text, Modifier.weight(1f).semantics { heading() }, color = palette.secondaryText, style = MaterialTheme.typography.labelLarge)
    Icon(if (open) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore, null, tint = palette.secondaryText)
  }
}

@Composable
private fun SessionSearch(
  labels: CommodoreSessionsLabels,
  palette: HomePalette,
  query: String,
  onQuery: (String) -> Unit,
  filter: SessionFilter,
  onFilter: (SessionFilter) -> Unit,
) {
  var expanded by remember { mutableStateOf(false) }
  val selected = filter != SessionFilter.ALL
  Row(
    Modifier.widthIn(max = 560.dp).fillMaxWidth().padding(horizontal = 16.dp).height(44.dp),
    horizontalArrangement = Arrangement.spacedBy(8.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Row(
      Modifier.weight(1f).height(42.dp).background(palette.subtleSurface, CircleShape).padding(start = 12.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      Icon(Icons.Outlined.Search, null, Modifier.size(18.dp), tint = palette.secondaryText)
      BasicTextField(
        value = query, onValueChange = onQuery, singleLine = true,
        textStyle = MaterialTheme.typography.bodyMedium.copy(color = palette.primaryText),
        modifier = Modifier.weight(1f).semantics { contentDescription = labels.search }.testTag("commodore-sessions-search"),
        decorationBox = { input ->
          Box {
            if (query.isEmpty()) Text(labels.search, style = MaterialTheme.typography.bodyMedium, color = palette.mutedText, maxLines = 1)
            input()
          }
        },
      )
      if (query.isNotEmpty()) Box(Modifier.size(40.dp).clickable(role = Role.Button) { onQuery("") }, contentAlignment = Alignment.Center) {
        Icon(Icons.Outlined.Close, labels.clearSearch, Modifier.size(18.dp), tint = palette.secondaryText)
      }
    }
    Box {
      Surface(
        onClick = { expanded = true },
        modifier = Modifier.height(42.dp).semantics { contentDescription = labels.filter }.testTag("commodore-sessions-filter"),
        shape = CircleShape,
        color = if (selected) MaterialTheme.colorScheme.primaryContainer else palette.subtleSurface,
      ) {
        Row(Modifier.padding(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
          if (selected) {
            Box(Modifier.size(6.dp).background(MaterialTheme.colorScheme.primary, CircleShape))
            Text(labels.option(filter), style = MaterialTheme.typography.labelMedium, maxLines = 1)
          } else Icon(Icons.Rounded.FilterList, null, Modifier.size(20.dp), tint = palette.primaryText)
        }
      }
      FleetDropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
        SessionFilter.entries.forEach { option ->
          DropdownMenuItem(
            text = { Text(labels.option(option), fontWeight = if (option == filter) FontWeight.Bold else null) },
            onClick = { onFilter(option); expanded = false },
          )
        }
      }
    }
  }
}
