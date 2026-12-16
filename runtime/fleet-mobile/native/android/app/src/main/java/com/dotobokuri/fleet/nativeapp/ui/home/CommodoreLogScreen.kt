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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreStreamEvent
import com.dotobokuri.fleet.nativeapp.conversation.HubSignal
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreOpenUiNavigator
import com.dotobokuri.fleet.nativeapp.conversation.transcript
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.openui.MarkdownBody
import com.dotobokuri.fleet.nativeapp.openui.MarkdownImageLoader
import com.dotobokuri.fleet.nativeapp.openui.MarkdownLightboxHost
import com.dotobokuri.fleet.nativeapp.openui.OpenUiMessageBody
import com.dotobokuri.fleet.nativeapp.openui.OpenUiPorts
import com.dotobokuri.fleet.nativeapp.profile.ProfileJsonParser
import com.dotobokuri.fleet.nativeapp.profile.ProfileRunStatus
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/*
 * The commodore detail's "Log" section (6272638ac `CommodoreMobileLog`): the commodore's own turn
 * ledger from the transcript route — wakes and their reasons, what it said and did on the board,
 * results, failures and retries, session changes, questions and the person's messages — oldest at the
 * top and newest at the bottom, with older pages on demand. Codes read as the web's words
 * ([CommodoreLogWords]). The conversation keeps the composer; objective references and questions close
 * the detail and continue there.
 */

/** 24-hour local clock, as `clockTime` in 6272638ac. */
internal fun commodoreClock(at: Long): String = SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(at))

/**
 * The log row value of 6272638ac `CommodoreMobileProfile`: a running turn, then an error, then a
 * scheduled retry with its time, then the handled-action count. Null shows only the chevron.
 */
internal fun commodoreLogValue(run: ProfileRunStatus?, korean: Boolean): String? = commodoreLogValue(run, korean, ::commodoreClock)

internal fun commodoreLogValue(run: ProfileRunStatus?, korean: Boolean, clock: (Long) -> String): String? {
  if (run == null) return null
  val retryAt = run.nextWakeAt
  return when {
    run.phase == "turn" -> if (korean) "판단 중" else "working"
    run.phase == "error" -> if (korean) "오류" else "error"
    run.phase == "retrying" && retryAt != null -> if (korean) "${clock(retryAt)} 재시도" else "retry ${clock(retryAt)}"
    run.actions > 0 -> if (korean) "처리 ${run.actions}" else "handled ${run.actions}"
    else -> null
  }
}

internal data class CommodoreLogRef(val objectiveId: String, val title: String)

/** One ledger line. Only kinds the person can read are kept; the rest still count for paging and boundaries. */
internal sealed interface CommodoreLogLine {
  val seq: Long
  val at: Long

  data class Wake(override val seq: Long, override val at: Long, val reasons: List<String>) : CommodoreLogLine
  data class Human(override val seq: Long, override val at: Long, val text: String, val objective: CommodoreLogRef?) : CommodoreLogLine
  data class Said(override val seq: Long, override val at: Long, val text: String) : CommodoreLogLine
  data class Tool(
    override val seq: Long,
    override val at: Long,
    val name: String,
    val action: String?,
    val summary: String?,
    val title: String?,
    val archived: List<String>,
    val ok: Boolean?,
    val error: String?,
    val objective: CommodoreLogRef?,
  ) : CommodoreLogLine
  data class Result(override val seq: Long, override val at: Long, val outcome: String, val costUsd: Double?, val error: String?, val detail: String?) : CommodoreLogLine
  data class Failure(override val seq: Long, override val at: Long, val code: String, val retryAt: Long?, val detail: String?) : CommodoreLogLine
  data class Session(override val seq: Long, override val at: Long, val event: String, val model: String?) : CommodoreLogLine
  data class Compacted(override val seq: Long, override val at: Long, val preTokens: Long, val postTokens: Long?) : CommodoreLogLine
  data class Skipped(override val seq: Long, override val at: Long, val code: String, val detail: String?) : CommodoreLogLine
  data class Ask(override val seq: Long, override val at: Long, val reason: String, val questions: List<String>, val objective: CommodoreLogRef?) : CommodoreLogLine
  data class Answer(override val seq: Long, override val at: Long, val lines: List<String>) : CommodoreLogLine
  data class Peer(override val seq: Long, override val at: Long, val outgoing: Boolean, val alias: String, val text: String, val failed: Boolean) : CommodoreLogLine
}

/** One transcript page. Sequence bounds count every entry, shown or not, so pages can be stitched exactly. */
internal data class CommodoreLogPage(
  val lines: List<CommodoreLogLine>,
  val hasMore: Boolean,
  val oldestSeq: Long?,
  val newestSeq: Long?,
  val clearedThrough: Long,
)

internal object CommodoreLogCodec {
  private val REPORT_MARKER = Regex("""\[\[fleet:report:[^\]]*\]\]""")

  /** Strict like the conversation parser: another owner's page or a malformed body is rejected whole. */
  fun decode(raw: String, commodoreId: String): CommodoreLogPage {
    val root = try {
      JSONObject(raw)
    } catch (e: Exception) {
      throw FleetException(FleetErrorCode.INVALID_RESPONSE, cause = e)
    }
    if (root.optString("commodoreId") != commodoreId) throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    val array = root.optJSONArray("entries") ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    var oldest: Long? = null
    var newest: Long? = null
    val lines = ArrayList<CommodoreLogLine>(array.length())
    for (i in 0 until array.length()) {
      val obj = array.optJSONObject(i) ?: continue
      val seq = obj.optLong("seq", -1L)
      val at = obj.optLong("at", -1L)
      if (seq < 0L || at < 0L) continue
      oldest = minOf(oldest ?: seq, seq)
      newest = maxOf(newest ?: seq, seq)
      line(obj, seq, at)?.let(lines::add)
    }
    return CommodoreLogPage(lines, root.optBoolean("hasMore", false), oldest, newest, root.optLong("clearedThrough", 0L).coerceAtLeast(0L))
  }

  private fun line(obj: JSONObject, seq: Long, at: Long): CommodoreLogLine? = when (obj.optString("kind")) {
    "wake" -> CommodoreLogLine.Wake(seq, at, strings(obj.optJSONArray("reasons")))
    "message" -> text(obj, "text")?.let { CommodoreLogLine.Human(seq, at, it, ref(obj.optJSONObject("objective"))) }
    "text" -> REPORT_MARKER.replace(obj.optString("text"), "").trim().takeIf(String::isNotEmpty)?.let { CommodoreLogLine.Said(seq, at, it) }
    "tool" -> text(obj, "name")?.let { name ->
      // Messages to other Commodores already appear as their `sent` line (web `commodoreChatEntries`).
      if (CommodoreLogWords.isCommodoresTool(name) && text(obj, "summary") == "message") return@let null
      val objectiveId = text(obj, "objectiveId")
      CommodoreLogLine.Tool(
        seq, at, name,
        action = text(obj, "action"),
        summary = text(obj, "summary"),
        title = text(obj, "title"),
        archived = objects(obj.optJSONArray("archived")).mapNotNull { text(it, "title") },
        ok = obj.opt("ok") as? Boolean,
        error = text(obj, "error"),
        objective = objectiveId?.let { CommodoreLogRef(it, text(obj, "title") ?: it) },
      )
    }
    "result" -> CommodoreLogLine.Result(
      seq, at,
      outcome = text(obj, "outcome") ?: "ok",
      costUsd = if (obj.has("costUsd") && !obj.isNull("costUsd")) obj.optDouble("costUsd") else null,
      error = text(obj, "error"),
      detail = text(obj, "detail"),
    )
    "error" -> CommodoreLogLine.Failure(
      seq, at,
      code = text(obj, "code") ?: "error",
      retryAt = if (obj.has("retryAt") && !obj.isNull("retryAt")) obj.optLong("retryAt") else null,
      detail = text(obj, "detail"),
    )
    "session" -> text(obj, "event")?.let { CommodoreLogLine.Session(seq, at, it, text(obj, "model")) }
    "compacted" -> CommodoreLogLine.Compacted(seq, at, obj.optLong("preTokens", 0L), if (obj.has("postTokens") && !obj.isNull("postTokens")) obj.optLong("postTokens") else null)
    "skipped" -> CommodoreLogLine.Skipped(seq, at, text(obj, "code") ?: "failed", text(obj, "detail"))
    "ask" -> CommodoreLogLine.Ask(
      seq, at,
      reason = text(obj, "reason").orEmpty(),
      questions = objects(obj.optJSONArray("questions")).mapNotNull { question ->
        val options = strings(question.optJSONArray("options")).joinToString(" / ")
        text(question, "text")?.let { if (options.isEmpty()) it else "$it — $options" }
      },
      objective = ref(obj.optJSONObject("objective")),
    )
    "ask-answered" -> objects(obj.optJSONArray("answers")).mapNotNull { answer ->
      (strings(answer.optJSONArray("selected")) + listOfNotNull(text(answer, "text"))).joinToString(", ").takeIf(String::isNotEmpty)
    }.takeIf { it.isNotEmpty() }?.let { CommodoreLogLine.Answer(seq, at, it) }
    "sent", "received" -> {
      val outgoing = obj.optString("kind") == "sent"
      val peer = obj.optJSONObject(if (outgoing) "to" else "from")
      text(obj, "text")?.let {
        CommodoreLogLine.Peer(seq, at, outgoing, peer?.let { p -> text(p, "alias") } ?: "", it, outgoing && obj.opt("ok") == false)
      }
    }
    else -> null
  }

  private fun text(obj: JSONObject, key: String): String? = (obj.opt(key) as? String)?.trim()?.takeIf(String::isNotEmpty)
  private fun ref(obj: JSONObject?): CommodoreLogRef? = obj?.let { o -> text(o, "id")?.let { CommodoreLogRef(it, text(o, "title") ?: it) } }
  private fun objects(array: JSONArray?): List<JSONObject> = if (array == null) emptyList() else (0 until array.length()).mapNotNull(array::optJSONObject)
  private fun strings(array: JSONArray?): List<String> =
    if (array == null) emptyList() else (0 until array.length()).mapNotNull { (array.opt(it) as? String)?.trim()?.takeIf(String::isNotEmpty) }
}

/**
 * What the log shows: a contiguous window of the transcript, newest page plus older pages read on
 * demand. Pure so its boundaries can be tested. [epoch] changes whenever the window is replaced, so an
 * older-page answer requested for a previous window is dropped instead of being stitched in.
 */
internal data class CommodoreLogWindow(
  val lines: List<CommodoreLogLine>,
  val hasMore: Boolean,
  val oldestSeq: Long?,
  val newestSeq: Long?,
  val clearedThrough: Long,
  val epoch: Int,
) {
  companion object {
    fun of(page: CommodoreLogPage, epoch: Int = 0): CommodoreLogWindow = CommodoreLogWindow(
      lines = page.lines.filter { it.seq > page.clearedThrough }.distinctBy { it.seq }.sortedBy { it.seq },
      hasMore = page.hasMore && (page.oldestSeq ?: Long.MAX_VALUE) > page.clearedThrough + 1,
      oldestSeq = page.oldestSeq,
      newestSeq = page.newestSeq,
      clearedThrough = page.clearedThrough,
      epoch = epoch,
    )
  }

  /** A clear on any device hides everything through its boundary, and nothing older can be read again. */
  fun cleared(boundary: Long): CommodoreLogWindow {
    if (boundary <= clearedThrough) return this
    return copy(
      lines = lines.filter { it.seq > boundary },
      hasMore = hasMore && (oldestSeq ?: Long.MAX_VALUE) > boundary + 1,
      clearedThrough = boundary,
    )
  }

  /**
   * A refreshed newest page. When it reaches back to what is shown, it is stitched on; when lines were
   * missed in between (a reconnect after more than a page), the window restarts from that page.
   */
  fun latest(page: CommodoreLogPage): CommodoreLogWindow {
    val base = cleared(page.clearedThrough)
    val shownNewest = base.newestSeq
    val pageOldest = page.oldestSeq
    val gap = shownNewest != null && pageOldest != null && page.hasMore && pageOldest > shownNewest + 1
    if (gap) return of(page, epoch + 1)
    return base.copy(
      lines = merge(base.lines, page.lines.filter { it.seq > base.clearedThrough }),
      newestSeq = listOfNotNull(base.newestSeq, page.newestSeq).maxOrNull(),
      oldestSeq = base.oldestSeq ?: page.oldestSeq,
      hasMore = if (base.oldestSeq == null) page.hasMore && (page.oldestSeq ?: Long.MAX_VALUE) > base.clearedThrough + 1 else base.hasMore,
    )
  }

  /** An older page, only for the window it was requested from and only below what is shown. */
  fun older(page: CommodoreLogPage, requestedEpoch: Int): CommodoreLogWindow {
    if (requestedEpoch != epoch) return this
    val base = cleared(page.clearedThrough)
    val floor = base.oldestSeq ?: return base
    val oldest = listOfNotNull(floor, page.oldestSeq).minOrNull()
    return base.copy(
      lines = merge(base.lines, page.lines.filter { it.seq < floor && it.seq > base.clearedThrough }),
      oldestSeq = oldest,
      hasMore = page.hasMore && (oldest ?: Long.MAX_VALUE) > base.clearedThrough + 1,
    )
  }

  private fun merge(current: List<CommodoreLogLine>, incoming: List<CommodoreLogLine>): List<CommodoreLogLine> =
    (current + incoming).associateBy { it.seq }.values.sortedBy { it.seq }
}

internal class CommodoreLogLabels(val korean: Boolean) {
  val loading: String get() = if (korean) "기록을 불러오는 중…" else "Loading the log…"
  val empty: String get() = if (korean) "아직 기록이 없어요. 메시지를 보내면 사령관의 판단과 행동이 여기에 쌓여요." else "Nothing yet. Send a message to see the Commodore’s turns here."
  val older: String get() = if (korean) "이전 기록 더 보기" else "Show older log"
  val olderFailed: String get() = if (korean) "이전 기록을 불러오지 못했어요." else "Couldn't load older log."
  val failed: String get() = if (korean) "기록을 불러오지 못했어요." else "Couldn't load the log."
  val unavailable: String get() = if (korean) "이 연결 권한으로는 기록을 볼 수 없어요." else "This connection can't view the log."
  val retry: String get() = if (korean) "다시 시도" else "Retry"
  val you: String get() = if (korean) "사람" else "You"
  val woke: String get() = if (korean) "깨어남" else "Woke"
  val working: String get() = if (korean) "판단 중…" else "Working…"
  val question: String get() = if (korean) "질문" else "Question"
  val answered: String get() = if (korean) "답함" else "Answered"
  val openObjective: String get() = if (korean) "목표 열기" else "Open objective"
  val openQuestion: String get() = if (korean) "대화에서 답하기" else "Answer in conversation"

  fun wake(reasons: List<String>): String =
    (listOf(woke) + reasons.map { CommodoreLogWords.reason(it, korean) }.filter(String::isNotBlank)).joinToString(" · ")

  /** `toolDetail`: a board write reads "action · target"; a read reads its read-action word; others their summary. */
  fun toolDetail(line: CommodoreLogLine.Tool): String? {
    val detail = if (line.action == null) {
      CommodoreLogWords.readAction(line.name, line.summary, korean)
    } else {
      val target = if (line.archived.isNotEmpty()) line.archived.joinToString(", ") else line.title
      listOfNotNull(CommodoreLogWords.action(line.action, korean), target).joinToString(" · ")
    }
    val failure = if (line.ok == false || line.error != null) line.error?.let { CommodoreLogWords.error(it, korean) } ?: CommodoreLogWords.failure(null, null, korean) else null
    return listOfNotNull(detail?.takeIf(String::isNotBlank), failure).joinToString(" · ").takeIf(String::isNotEmpty)
  }

  /** Results: only a failed or cancelled turn is a line of its own, as on the web. */
  fun result(line: CommodoreLogLine.Result): String? = when (line.outcome) {
    "ok" -> null
    "cancelled" -> if (korean) "턴 취소됨" else "Turn cancelled"
    else -> (if (korean) "턴 실패: " else "Turn failed: ") + CommodoreLogWords.failure(line.error, line.detail, korean)
  }

  fun failure(line: CommodoreLogLine.Failure): String {
    val code = CommodoreLogWords.failure(line.code, line.detail, korean)
    val retryAt = line.retryAt ?: return if (korean) "오류 · $code" else "Error · $code"
    val time = commodoreClock(retryAt)
    return if (korean) "오류 · $code · ${time}에 다시 시도" else "Error · $code · retrying at $time"
  }

  fun session(line: CommodoreLogLine.Session): String =
    listOfNotNull(CommodoreLogWords.session(line.event, korean), line.model).joinToString(" · ")

  fun compacted(line: CommodoreLogLine.Compacted): String {
    val tokens = line.postTokens?.let { "${tokens(line.preTokens)} → ${tokens(it)}" } ?: tokens(line.preTokens)
    return if (korean) "문맥 압축 · $tokens 토큰" else "Context compacted · $tokens tokens"
  }

  fun skipped(line: CommodoreLogLine.Skipped): String {
    val reason = CommodoreLogWords.failure(line.code, line.detail, korean)
    return if (korean) "이 메시지를 처리하지 못해 건너뛰었어요: $reason." else "Skipped a message that couldn't be processed: $reason."
  }

  fun peer(outgoing: Boolean, alias: String): String =
    if (outgoing) (if (korean) "→ $alias 에게" else "→ to $alias") else (if (korean) "← $alias 에게서" else "← from $alias")

  private fun tokens(n: Long): String = if (n >= 1000) String.format(Locale.US, "%.1fk", n / 1000.0) else "$n"
}

private sealed interface LogLoad {
  data object Loading : LogLoad
  data object Unavailable : LogLoad
  data object Failed : LogLoad
  data class Ready(val window: CommodoreLogWindow) : LogLoad
}

private const val LOG_PAGE = 50

private fun ConsoleSessionHandle.canReadLog(): Boolean = isValid && accessGrade == ConsoleEntry.ACCESS_FULL

private suspend fun fetchLog(session: ConsoleSessionHandle, commodoreId: String, before: Long?): CommodoreLogPage {
  if (!session.canReadLog()) throw FleetException(FleetErrorCode.ACCESS_DENIED)
  val raw = session.transcript(commodoreId, before, LOG_PAGE)
  return withContext(Dispatchers.Default) { CommodoreLogCodec.decode(raw, commodoreId) }
}

private suspend fun fetchRun(session: ConsoleSessionHandle, commodoreId: String, korean: Boolean): ProfileRunStatus? {
  if (!session.canReadLog()) return null
  return try {
    val payload = JSONObject().put("commodoreId", commodoreId).put("language", if (korean) "ko" else "en")
    val response = session.post(ConsoleRoute.COMMODORE_STATE, payload.toString().toByteArray(Charsets.UTF_8))
    if (response.status in 200..299) ProfileJsonParser.parseCommodoreView(response.body).run else null
  } catch (e: CancellationException) {
    throw e
  } catch (_: Throwable) {
    null
  }
}

private fun Throwable.deniesAccess(): Boolean = this is FleetException && (code == FleetErrorCode.ACCESS_DENIED || code == FleetErrorCode.UNAUTHORIZED)

@Composable
internal fun CommodoreLogScreen(
  session: ConsoleSessionHandle,
  commodore: CommodoreItem,
  korean: Boolean,
  onRequest: (OwnerConversationRequest) -> Unit,
) {
  val palette = rememberHomePalette()
  val labels = remember(korean) { CommodoreLogLabels(korean) }
  val scope = rememberCoroutineScope()
  val commodoreId = commodore.id
  var load by remember(session.sessionKey, commodoreId) { mutableStateOf<LogLoad>(LogLoad.Loading) }
  var run by remember(session.sessionKey, commodoreId) { mutableStateOf<ProfileRunStatus?>(null) }
  // Bumped by live events: re-read the newest page and the run state.
  var latest by remember(session.sessionKey, commodoreId) { mutableIntStateOf(0) }
  var runRevision by remember(session.sessionKey, commodoreId) { mutableIntStateOf(0) }
  var loadingOlder by remember(session.sessionKey, commodoreId) { mutableStateOf(false) }
  var olderFailed by remember(session.sessionKey, commodoreId) { mutableStateOf(false) }

  DisposableEffect(session.sessionKey, commodoreId) {
    // Losing the login or its access drops what was read under it.
    val detach = session.onInvalidate {
      scope.launch {
        load = LogLoad.Unavailable
        run = null
      }
    }
    val stop = session.conversationEvents?.subscribe(commodoreId) { signal ->
      when (signal) {
        HubSignal.Ready, HubSignal.Gap -> { latest++; runRevision++ }
        is HubSignal.Event -> when (val event = signal.event) {
          is CommodoreStreamEvent.Cleared -> {
            (load as? LogLoad.Ready)?.let { load = LogLoad.Ready(it.window.cleared(event.clearedThrough)) }
            latest++
          }
          is CommodoreStreamEvent.TranscriptAppended -> latest++
          is CommodoreStreamEvent.RunChanged -> { runRevision++; latest++ }
          else -> Unit
        }
        else -> Unit
      }
    }
    onDispose {
      stop?.invoke()
      detach()
    }
  }

  LaunchedEffect(session.sessionKey, commodoreId, korean, runRevision) {
    if (runRevision > 0) delay(150)
    run = fetchRun(session, commodoreId, korean)
  }

  LaunchedEffect(session.sessionKey, commodoreId, latest) {
    if (!session.canReadLog()) {
      load = LogLoad.Unavailable
      return@LaunchedEffect
    }
    if (latest > 0) delay(150) // Coalesce a turn's burst of appended lines.
    load = try {
      val page = fetchLog(session, commodoreId, before = null)
      when (val current = load) {
        is LogLoad.Ready -> LogLoad.Ready(current.window.latest(page))
        else -> LogLoad.Ready(CommodoreLogWindow.of(page))
      }
    } catch (e: CancellationException) {
      throw e
    } catch (e: Throwable) {
      when {
        e.deniesAccess() || !session.canReadLog() -> LogLoad.Unavailable
        load is LogLoad.Ready -> load // A failed background refresh keeps what is shown.
        else -> LogLoad.Failed
      }
    }
  }

  val readOlder: () -> Unit = readOlder@{
    val current = (load as? LogLoad.Ready)?.window ?: return@readOlder
    val before = current.oldestSeq ?: return@readOlder
    if (loadingOlder || !current.hasMore) return@readOlder
    olderFailed = false
    loadingOlder = true
    scope.launch {
      try {
        val page = fetchLog(session, commodoreId, before = before)
        val now = load as? LogLoad.Ready ?: return@launch
        load = LogLoad.Ready(now.window.older(page, current.epoch))
      } catch (e: CancellationException) {
        throw e
      } catch (e: Throwable) {
        if (e.deniesAccess() || !session.canReadLog()) load = LogLoad.Unavailable else olderFailed = true
      } finally {
        loadingOlder = false
      }
    }
  }

  MarkdownLightboxHost {
    when (val state = load) {
      LogLoad.Loading -> SessionsCenter(labels.loading, palette.secondaryText, "commodore-log-loading")
      LogLoad.Unavailable -> SessionsCenter(labels.unavailable, palette.secondaryText, "commodore-log-unavailable")
      LogLoad.Failed -> SessionsCenter(labels.failed, palette.statusError, "commodore-log-error") {
        TextButton(onClick = { load = LogLoad.Loading; latest++ }, modifier = Modifier.testTag("commodore-log-retry")) { Text(labels.retry) }
      }
      is LogLoad.Ready -> {
        val window = state.window
        val turning = run?.phase == "turn"
        if (window.lines.isEmpty() && !turning && !window.hasMore) {
          SessionsCenter(labels.empty, palette.secondaryText, "commodore-log-empty")
        } else {
          LogList(
            palette = palette,
            labels = labels,
            commodoreName = commodore.name,
            lines = window.lines,
            hasMore = window.hasMore,
            loadingOlder = loadingOlder,
            olderFailed = olderFailed,
            status = commodoreLogValue(run, korean),
            statusIsError = run?.phase == "error",
            turning = turning,
            onOlder = readOlder,
            ownerId = commodoreId,
            imageLoader = session,
            onObjective = { id -> onRequest(OwnerConversationRequest(objectiveId = id)) },
            onConversation = { onRequest(OwnerConversationRequest()) },
          )
        }
      }
    }
  }
}

@Composable
private fun LogList(
  palette: HomePalette,
  labels: CommodoreLogLabels,
  commodoreName: String,
  lines: List<CommodoreLogLine>,
  hasMore: Boolean,
  loadingOlder: Boolean,
  olderFailed: Boolean,
  status: String?,
  statusIsError: Boolean,
  turning: Boolean,
  onOlder: () -> Unit,
  ownerId: String,
  imageLoader: MarkdownImageLoader?,
  onObjective: (String) -> Unit,
  onConversation: () -> Unit,
) {
  // Reverse layout: opens at the newest line, follows new lines while at the bottom, and keeps
  // the reading position when older lines are prepended. Keys are transcript seqs, unique per window.
  val listState = rememberLazyListState()
  val newestFirst = remember(lines) { lines.asReversed() }
  Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
    LazyColumn(
      state = listState,
      reverseLayout = true,
      modifier = Modifier.widthIn(max = 560.dp).fillMaxSize().testTag("commodore-log"),
      contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.Bottom),
    ) {
      if (turning) {
        item("working") { LogNote(labels.working, palette.statusLive) }
      } else if (status != null) {
        item("status") { LogNote(status, if (statusIsError) palette.statusError else palette.mutedText) }
      }
      items(newestFirst, key = { it.seq }) { line ->
        LogLineView(palette, labels, commodoreName, line, ownerId, imageLoader, onObjective, onConversation)
      }
      if (hasMore) {
        item("older") {
          Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            TextButton(onClick = onOlder, enabled = !loadingOlder, modifier = Modifier.testTag("commodore-log-older")) { Text(labels.older) }
            if (olderFailed) Text(labels.olderFailed, style = MaterialTheme.typography.bodySmall, color = palette.statusError)
          }
        }
      }
    }
  }
}

@Composable
private fun LogNote(text: String, color: Color) {
  Text(
    text = text,
    style = MaterialTheme.typography.labelMedium,
    color = color,
    textAlign = TextAlign.Center,
    modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
  )
}

@Composable
private fun LogLineView(
  palette: HomePalette,
  labels: CommodoreLogLabels,
  commodoreName: String,
  line: CommodoreLogLine,
  ownerId: String,
  imageLoader: MarkdownImageLoader?,
  onObjective: (String) -> Unit,
  onConversation: () -> Unit,
) {
  val time = commodoreClock(line.at)
  when (line) {
    is CommodoreLogLine.Wake -> LogNote("${labels.wake(line.reasons)} · $time", palette.mutedText)
    is CommodoreLogLine.Session -> LogNote("${labels.session(line)} · $time", palette.mutedText)
    is CommodoreLogLine.Compacted -> LogNote("${labels.compacted(line)} · $time", palette.mutedText)
    is CommodoreLogLine.Result -> labels.result(line)?.let { LogNote("$it · $time", if (line.outcome == "error") palette.statusError else palette.mutedText) }
    is CommodoreLogLine.Failure -> LogNote("${labels.failure(line)} · $time", palette.statusError)
    is CommodoreLogLine.Skipped -> LogNote("${labels.skipped(line)} · $time", palette.statusError)
    is CommodoreLogLine.Human -> LogEntry(
      palette, labels.you, time, line.text, palette.secondaryText,
      action = line.objective?.let { ref -> labels.openObjective to { onObjective(ref.objectiveId) } },
    )
    is CommodoreLogLine.Said -> LogEntry(palette, commodoreName, time, null, palette.primaryText) {
      val entries = LocalCommodoreSessionEntries.current
      val ports = remember(entries, ownerId, onObjective, imageLoader) {
        val nav = CommodoreOpenUiNavigator(
          ownsObjective = { entries?.ownsObjective?.invoke(ownerId, it) == true },
          listsCommodore = { false }, openObjective = onObjective, openCommodore = null,
        )
        // The log can navigate, but only its shared composer can send or edit the draft.
        OpenUiPorts(
          canOpen = nav::canOpen,
          open = nav::open,
          resolveObjective = { id -> entries?.resolveObjective?.invoke(ownerId, id) },
          imageLoader = imageLoader,
        )
      }
      OpenUiMessageBody(raw = line.text, streaming = false, ports = ports) { segment ->
        MarkdownBody(text = segment, style = MaterialTheme.typography.bodyMedium, color = palette.primaryText)
      }
    }
    is CommodoreLogLine.Tool -> LogEntry(
      palette, CommodoreLogWords.toolLabel(line.name, labels.korean), time, labels.toolDetail(line),
      if (line.ok == false || line.error != null) palette.statusError else palette.secondaryText,
      action = line.objective?.let { ref -> labels.openObjective to { onObjective(ref.objectiveId) } },
    )
    is CommodoreLogLine.Ask -> LogEntry(
      palette, listOfNotNull(labels.question, line.objective?.title).joinToString(" · "), time,
      body = (listOf(line.reason) + line.questions).filter(String::isNotBlank).joinToString("\n").takeIf(String::isNotEmpty),
      headColor = palette.statusWaiting,
      action = labels.openQuestion to onConversation,
    )
    is CommodoreLogLine.Answer -> LogEntry(palette, labels.answered, time, line.lines.joinToString("\n"), palette.secondaryText)
    is CommodoreLogLine.Peer -> LogEntry(
      palette, labels.peer(line.outgoing, line.alias), time, line.text,
      if (line.failed) palette.statusError else palette.secondaryText,
    )
  }
}

@Composable
private fun LogEntry(
  palette: HomePalette,
  head: String,
  time: String,
  body: String?,
  headColor: Color,
  action: Pair<String, () -> Unit>? = null,
  content: (@Composable () -> Unit)? = null,
) {
  Surface(
    shape = RoundedCornerShape(14.dp),
    color = if (palette.isDark) palette.floatingSurface else palette.subtleSurface,
    border = BorderStroke(1.dp, palette.hairline),
    modifier = Modifier
      .fillMaxWidth()
      .then(if (action != null) Modifier.clickable(onClickLabel = action.first, role = Role.Button, onClick = action.second) else Modifier),
  ) {
    Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
          head,
          style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
          color = headColor,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f, fill = false),
        )
        Text(time, style = MaterialTheme.typography.labelSmall, color = palette.mutedText)
      }
      if (content != null) {
        Spacer(Modifier.height(4.dp))
        content()
      } else if (body != null) {
        Spacer(Modifier.height(4.dp))
        Text(body, style = MaterialTheme.typography.bodyMedium, color = palette.primaryText)
      }
      if (action != null) {
        Spacer(Modifier.height(4.dp))
        Text(action.first, style = MaterialTheme.typography.labelMedium, color = palette.statusLive)
      }
    }
  }
}
