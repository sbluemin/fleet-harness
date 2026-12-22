package com.dotobokuri.fleet.nativeapp.ui.home

import androidx.compose.foundation.BorderStroke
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ChevronRight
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.dotobokuri.fleet.nativeapp.attention.AttentionCardEntry
import com.dotobokuri.fleet.nativeapp.attention.AttentionDestination
import com.dotobokuri.fleet.nativeapp.attention.AttentionRow
import com.dotobokuri.fleet.nativeapp.attention.LocalAttentionUiBridge
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.conversation.HubSignal
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.objectives.CommanderChatScreen
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveLaunch
import com.dotobokuri.fleet.nativeapp.objectives.ObjectivesResponseParser
import com.dotobokuri.fleet.nativeapp.objectives.description
import com.dotobokuri.fleet.nativeapp.profile.ProfileJsonParser
import com.dotobokuri.fleet.nativeapp.profile.ProfileModelGroup
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

/*
 * The commodore detail's "Commander sessions" section (6272638ac `MobileCommodoreSessions`): the
 * commodore's own attention rows (its questions, approvals and waiting sessions), then its commander
 * sessions in one fixed order. Rows enter the real objective session through the conversation's
 * owner request, the same path memory uses. Attention rows go through the shared attention bridge,
 * so nothing here answers or mutates a request.
 */

/** How one commander session reads on the list. Order is the list order. */
internal enum class CommodoreSessionState { REVIEW, RUNNING, IDLE, FRESH, DONE }

internal data class CommodoreSessionRow(
  val objectiveId: String,
  val title: String,
  val state: CommodoreSessionState,
  val progress: String?,
  val waiting: Boolean,
  val activityAt: Long,
  val modelLabel: String? = null,
)

/** 6272638ac `isRunningObjective`: started, not finished, not waiting for the person's review or handoff. */
internal fun ObjectiveItem.isRunningSession(): Boolean =
  !isDone && commanderStarted && !awaitingReview && !awaitingHandoff

internal fun ObjectiveItem.sessionState(): CommodoreSessionState = when {
  isDone -> CommodoreSessionState.DONE
  awaitingReview || hasLivePersonHold -> CommodoreSessionState.REVIEW
  isRunningSession() -> CommodoreSessionState.RUNNING
  !isStarted -> CommodoreSessionState.FRESH
  else -> CommodoreSessionState.IDLE
}

internal fun normalizeSessionModelLabel(
  objective: ObjectiveItem,
  launchRoster: List<ProfileModelGroup>,
  korean: Boolean,
): String? {
  val rawModel = objective.commanderModel?.trim()?.takeIf(String::isNotEmpty) ?: return null
  return ObjectiveLaunch(rawModel, objective.commanderEffort).description(korean, launchRoster)
}

internal fun commodoreSessionRows(
  objectives: List<ObjectiveItem>,
  waitingObjectiveIds: Set<String>,
  launchRoster: List<ProfileModelGroup> = emptyList(),
  korean: Boolean = true,
): List<CommodoreSessionRow> =
  objectives.map {
    CommodoreSessionRow(
      objectiveId = it.id,
      title = it.title,
      state = it.sessionState(),
      progress = it.progressLabel,
      waiting = it.id in waitingObjectiveIds,
      activityAt = it.lastActivityAt,
      modelLabel = normalizeSessionModelLabel(it, launchRoster, korean),
    )
  }.sortedWith(compareBy<CommodoreSessionRow> { it.state.ordinal }.thenByDescending { it.activityAt }.thenBy { it.objectiveId })

/**
 * The console-wide attention rows that belong to one commodore. Approval rows carry no owner on their
 * destination, so they are matched through the pending request they were built from.
 */
internal fun commodoreAttentionRows(rows: List<AttentionRow>, panelEntries: List<AttentionCardEntry>, commodoreId: String): List<AttentionRow> {
  val approvals = panelEntries.map { it.selection.request }.filter { it.ownerId == commodoreId }.mapTo(HashSet()) { "approval:${it.id}" }
  return rows.filter { row ->
    when (val destination = row.destination) {
      is AttentionDestination.Commander -> destination.ownerId == commodoreId
      is AttentionDestination.Information -> destination.ownerId == commodoreId
      is AttentionDestination.Question -> destination.ownerId == commodoreId
      is AttentionDestination.Entry -> destination.ownerId == commodoreId
      AttentionDestination.Approvals -> row.id in approvals
    }
  }
}

private fun AttentionRow.objectiveId(): String? = when (val destination = destination) {
  is AttentionDestination.Commander -> destination.objectiveId
  is AttentionDestination.Information -> destination.objectiveId
  else -> null
}

/**
 * The sessions row value of 6272638ac `CommodoreMobileProfile`: needs-you count first, then running
 * sessions, then the number of live objectives. Done objectives are not live. Null shows only the chevron.
 */
internal fun commodoreSessionsValue(attention: Int, objectives: List<ObjectiveItem>, korean: Boolean): String? {
  val live = objectives.filter { !it.isDone }
  val running = live.count { it.isRunningSession() }
  return when {
    attention > 0 -> if (korean) "확인 필요 $attention" else "Needs you $attention"
    running > 0 -> if (korean) "진행 중 $running" else "In progress $running"
    live.isNotEmpty() -> if (korean) "${live.size}개" else "${live.size}"
    else -> null
  }
}

internal class CommodoreSessionsLabels(val korean: Boolean) {
  val attention: String get() = if (korean) "확인 필요" else "Needs you"
  val sessions: String get() = if (korean) "지휘관 세션" else "Commander sessions"
  val done: String get() = if (korean) "완료" else "Done"
  val loading: String get() = if (korean) "지휘관 세션을 불러오는 중…" else "Loading commander sessions…"
  val empty: String get() = if (korean) "아직 지휘관 세션이 없어요. 사령관에게 목표를 맡기면 여기에 나타나요." else "No commander sessions yet. Objectives the commodore takes on appear here."
  val failed: String get() = if (korean) "지휘관 세션을 불러오지 못했어요." else "Couldn't load commander sessions."
  val unavailable: String get() = if (korean) "이 연결 권한으로는 지휘관 세션을 볼 수 없어요." else "This connection can't view commander sessions."
  val retry: String get() = if (korean) "다시 시도" else "Retry"
  val open: String get() = if (korean) "세션 열기" else "Open session"
  val waiting: String get() = if (korean) "입력 대기" else "Waiting for input"
  // 6272638ac `theaterInbox.theaters.*`, `commandBoard.mobileOpenBoard`, `commanderTab.settled*`, `mobile.list.archivedFinished`.
  val theaters: String get() = if (korean) "작전 구역" else "Theater"
  val theatersEmpty: String get() = if (korean) "추가한 작전 구역이 없어요. 목표는 사령관 폴더 안에서만 작업해요." else "No Theaters added. Objectives work only inside the commodore folder."
  val theaterMissing: String get() = if (korean) "찾을 수 없음" else "Not found"
  val board: String get() = if (korean) "플로우에서 보기" else "View in Flow"
  val archive: String get() = if (korean) "보관한 완료" else "Archived completed"

  fun state(state: CommodoreSessionState): String = when (state) {
    CommodoreSessionState.REVIEW -> attention
    CommodoreSessionState.RUNNING -> if (korean) "진행 중" else "In progress"
    CommodoreSessionState.IDLE -> if (korean) "대기" else "Idle"
    CommodoreSessionState.FRESH -> if (korean) "시작 전" else "Not started"
    CommodoreSessionState.DONE -> done
  }

  /** The flow link's meta: "N not started · N finished", as on the web's board link. */
  fun settled(fresh: Int, done: Int): String? = listOfNotNull(
    fresh.takeIf { it > 0 }?.let { if (korean) "시작 전 $it" else "$it not-started" },
    done.takeIf { it > 0 }?.let { if (korean) "완료 $it" else "$it finished" },
  ).joinToString(" · ").takeIf(String::isNotEmpty)
}

private sealed interface SessionsLoad {
  data object Loading : SessionsLoad
  data object Unavailable : SessionsLoad
  data object Failed : SessionsLoad
  data class Ready(val objectives: List<ObjectiveItem>) : SessionsLoad
}

private class SessionsUnavailable : Exception()

/** One owner-scoped `objectives/state` read. The parser drops other owners, removed and archived rows. */
private suspend fun fetchCommodoreObjectives(session: ConsoleSessionHandle, commodoreId: String, korean: Boolean): List<ObjectiveItem> {
  if (!session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL) throw SessionsUnavailable()
  val body = ObjectivesResponseParser.buildStateRequestBody(commodoreId, if (korean) "ko" else "en")
  val response = session.post(ConsoleRoute.OBJECTIVES_STATE, body)
  if (response.status == 403) throw SessionsUnavailable()
  if (response.status !in 200..299) throw IllegalStateException("objectives/state ${response.status}")
  return withContext(Dispatchers.Default) { ObjectivesResponseParser.parseStateResponse(response.body, commodoreId).objectives }
}

private suspend fun loadSessions(session: ConsoleSessionHandle, commodoreId: String, korean: Boolean): SessionsLoad = try {
  SessionsLoad.Ready(fetchCommodoreObjectives(session, commodoreId, korean))
} catch (e: CancellationException) {
  throw e
} catch (_: SessionsUnavailable) {
  SessionsLoad.Unavailable
} catch (_: Throwable) {
  SessionsLoad.Failed
}

/**
 * The commodore's board, re-read on this owner's objective events and on a reconnect (no timer). A
 * failed background refresh keeps the rows already shown; losing the login clears them.
 */
@Composable
private fun rememberCommodoreObjectives(session: ConsoleSessionHandle, commodoreId: String, korean: Boolean, refresh: Int): Pair<SessionsLoad, () -> Unit> {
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
    if (next is SessionsLoad.Ready || next is SessionsLoad.Unavailable || load !is SessionsLoad.Ready) load = next
  }
  val retry: () -> Unit = {
    load = SessionsLoad.Loading
    revision++
  }
  return load to retry
}

/**
 * The detail screen's sessions row value, kept current by board events. Needs-you comes from the
 * attention feed, so it shows even while the board is loading or failed; the other values wait for the board.
 */
@Composable
internal fun rememberCommodoreSessionsValue(session: ConsoleSessionHandle, commodore: CommodoreItem, korean: Boolean, refresh: Int): String? {
  val bridge = LocalAttentionUiBridge.current
  val (load, _) = rememberCommodoreObjectives(session, commodore.id, korean, refresh)
  val attention = bridge?.let { commodoreAttentionRows(it.rows, it.panelEntries, commodore.id).size } ?: 0
  val objectives = (load as? SessionsLoad.Ready)?.objectives
  return if (objectives == null) commodoreSessionsValue(attention, emptyList(), korean) else commodoreSessionsValue(attention, objectives, korean)
}

/**
 * The sessions section body. The detail host owns the title and back button. Opening a session or an
 * attention row closes the detail first through [onRequest], then hands over to the conversation or the
 * shared attention route, so nothing opens underneath the detail window. The theaters, flow and archive
 * entries stay available in every state, an empty or failed board included.
 */
@Composable
internal fun CommodoreSessionsScreen(
  session: ConsoleSessionHandle,
  commodore: CommodoreItem,
  korean: Boolean,
  onRequest: (OwnerConversationRequest) -> Unit,
  onTheaters: () -> Unit,
  onBoard: () -> Unit,
  onArchive: () -> Unit,
  avatarLooks: Map<String, AvatarLook> = emptyMap(),
) {
  val palette = rememberHomePalette()
  val labels = remember(korean) { CommodoreSessionsLabels(korean) }
  val bridge = LocalAttentionUiBridge.current
  val entries = LocalCommodoreSessionEntries.current
  val reducedMotion = rememberReducedMotionEnabled()
  val (load, retry) = rememberCommodoreObjectives(session, commodore.id, korean, refresh = 0)
  var launchRoster by remember(session.sessionKey) { mutableStateOf<List<ProfileModelGroup>>(emptyList()) }
  LaunchedEffect(session.sessionKey) {
    if (!session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL) return@LaunchedEffect
    val parsed = runCatching {
      val res = session.readModelRoster("launch")
      if (res.status in 200..299) {
        withContext(Dispatchers.Default) { ProfileJsonParser.parseModelRoster(res.body) }
      } else emptyList()
    }.getOrDefault(emptyList())
    if (session.isValid && parsed.isNotEmpty()) launchRoster = parsed
  }
  val attention = remember(bridge, commodore.id) {
    bridge?.let { commodoreAttentionRows(it.rows, it.panelEntries, commodore.id) }.orEmpty()
  }
  val objectives = (load as? SessionsLoad.Ready)?.objectives
  val objectivesById = remember(objectives) { objectives.orEmpty().associateBy { it.id } }
  var activeChatObjectiveId by remember(session.sessionKey, commodore.id) { mutableStateOf<String?>(null) }
  val activeChatObjective = activeChatObjectiveId?.let { objectivesById[it] }
  if (activeChatObjective != null) {
    Dialog(
      onDismissRequest = { activeChatObjectiveId = null },
      properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
      CommanderChatScreen(
        session = session,
        objective = activeChatObjective,
        commodoreName = commodore.name,
        commodore = commodore,
        avatarLooks = avatarLooks,
        korean = korean,
        reducedMotion = reducedMotion,
        onBack = { activeChatObjectiveId = null },
      )
    }
  }
  val waiting = attention.mapNotNullTo(HashSet()) { row ->
    row.objectiveId().takeIf { row.destination is AttentionDestination.Commander }
  }
  val rows = objectives?.let { commodoreSessionRows(it, waiting, launchRoster, korean) }.orEmpty()
  val listed = rows.mapTo(HashSet()) { it.objectiveId }
  // As on the web, an objective already in the list carries its own mark rather than a second row.
  // Attention never waits for the board: with no rows it is the whole band.
  val band = if (load is SessionsLoad.Unavailable) emptyList() else attention.filter { it.objectiveId()?.let { id -> id in listed } != true }
  val status: Pair<String, Color>? = when (load) {
    SessionsLoad.Loading -> labels.loading to palette.secondaryText
    SessionsLoad.Unavailable -> labels.unavailable to palette.secondaryText
    SessionsLoad.Failed -> labels.failed to palette.statusError
    is SessionsLoad.Ready -> if (rows.isEmpty() && band.isEmpty()) labels.empty to palette.secondaryText else null
  }
  SessionsList(
    palette = palette,
    labels = labels,
    commodore = commodore,
    band = band,
    live = rows.filter { it.state != CommodoreSessionState.DONE },
    done = rows.filter { it.state == CommodoreSessionState.DONE },
    status = status,
    onRetry = retry.takeIf { load is SessionsLoad.Failed },
    settled = objectives?.let { list -> labels.settled(rows.count { it.state == CommodoreSessionState.FRESH }, list.count { it.isDone }) },
    // The home opens these after the detail window closes (it holds focus only then). Without the home's
    // entries, a session still falls back to the conversation's objective request.
    onOpenAttention = { row ->
      if (entries?.openAttention?.invoke(row) == true) onRequest(OwnerConversationRequest())
    },
    onOpenSession = { row ->
      if (row.objectiveId in objectivesById) {
        activeChatObjectiveId = row.objectiveId
      } else if (entries?.openSession?.invoke(commodore.id, row.objectiveId) == true) {
        onRequest(OwnerConversationRequest())
      } else {
        onRequest(OwnerConversationRequest(objectiveId = row.objectiveId))
      }
    },
    onTheaters = onTheaters,
    onBoard = onBoard,
    onArchive = onArchive,
  )
}

@Composable
private fun SessionsList(
  palette: HomePalette,
  labels: CommodoreSessionsLabels,
  commodore: CommodoreItem,
  band: List<AttentionRow>,
  live: List<CommodoreSessionRow>,
  done: List<CommodoreSessionRow>,
  status: Pair<String, Color>?,
  onRetry: (() -> Unit)?,
  settled: String?,
  onOpenAttention: (AttentionRow) -> Unit,
  onOpenSession: (CommodoreSessionRow) -> Unit,
  onTheaters: () -> Unit,
  onBoard: () -> Unit,
  onArchive: () -> Unit,
) {
  Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
    LazyColumn(
      modifier = Modifier.widthIn(max = 560.dp).fillMaxSize().testTag("commodore-sessions"),
      contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
    ) {
      item("theaters-head") { SectionHead(labels.theaters, palette.secondaryText) }
      item("theaters") {
        SessionsCard(palette) {
          val theaters = commodore.theaters
          if (theaters.isEmpty()) {
            SessionLine(palette, labels.theaters, labels.theatersEmpty, palette.mutedText, null, labels.theaters, "commodore-sessions-theaters", onTheaters)
          } else {
            theaters.forEachIndexed { index, theater ->
              if (index > 0) CardDivider(palette)
              SessionLine(
                palette = palette,
                title = theater.label,
                detail = if (theater.available) null else labels.theaterMissing,
                detailColor = palette.statusError,
                trailing = null,
                openLabel = labels.theaters,
                tag = "commodore-sessions-theater-${theater.id}",
                onClick = onTheaters,
              )
            }
          }
        }
      }
      if (band.isNotEmpty()) {
        item("attention-head") { SectionHead("${labels.attention} ${band.size}", palette.statusWaiting) }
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
              )
            }
          }
        }
      }
      item("live-head") { SectionHead(if (live.isEmpty()) labels.sessions else "${labels.sessions} ${live.size}", palette.secondaryText) }
      if (status != null) {
        item("status") {
          Column(Modifier.fillMaxWidth().padding(vertical = 12.dp).testTag("commodore-sessions-status"), horizontalAlignment = Alignment.CenterHorizontally) {
            Text(status.first, style = MaterialTheme.typography.bodyMedium, color = status.second, textAlign = TextAlign.Center)
            if (onRetry != null) TextButton(onClick = onRetry, modifier = Modifier.testTag("commodore-sessions-retry")) { Text(labels.retry) }
          }
        }
      }
      if (live.isNotEmpty()) item("live") { SessionRowsCard(palette, labels, live, onOpenSession) }
      item("entries") {
        Spacer(Modifier.height(16.dp))
        SessionsCard(palette) {
          SessionLine(palette, labels.board, settled, palette.mutedText, null, labels.board, "commodore-sessions-board", onBoard)
          CardDivider(palette)
          SessionLine(palette, labels.archive, null, palette.mutedText, null, labels.archive, "commodore-sessions-archive", onArchive)
        }
      }
      if (done.isNotEmpty()) {
        item("done-head") { SectionHead("${labels.done} ${done.size}", palette.secondaryText) }
        item("done") { SessionRowsCard(palette, labels, done, onOpenSession) }
      }
      // The detail host already pads the navigation bar.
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
      val stateLabel = if (waiting) labels.waiting else labels.state(row.state)
      val detailText = listOfNotNull(stateLabel, row.modelLabel?.takeIf(String::isNotBlank)).joinToString(" · ")
      SessionLine(
        palette = palette,
        title = row.title,
        detail = detailText,
        detailColor = when {
          waiting || row.state == CommodoreSessionState.REVIEW -> palette.statusWaiting
          row.state == CommodoreSessionState.RUNNING -> palette.statusLive
          else -> palette.mutedText
        },
        trailing = row.progress,
        openLabel = labels.open,
        tag = "commodore-sessions-row-${row.objectiveId}",
        onClick = { onOpen(row) },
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
      Text(title, style = MaterialTheme.typography.bodyLarge, color = palette.primaryText, maxLines = 2, overflow = TextOverflow.Ellipsis)
      if (detail != null) Text(detail, style = MaterialTheme.typography.bodySmall, color = detailColor, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
    if (trailing != null) {
      Text(trailing, style = MaterialTheme.typography.bodyMedium, color = palette.mutedText, maxLines = 1)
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
