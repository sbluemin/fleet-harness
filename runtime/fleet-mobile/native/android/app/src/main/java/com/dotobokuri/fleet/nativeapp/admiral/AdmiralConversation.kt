package com.dotobokuri.fleet.nativeapp.admiral

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
import kotlinx.coroutines.delay
import org.json.JSONObject
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.ui.platform.LocalFocusManager
import kotlinx.coroutines.launch
import com.dotobokuri.fleet.nativeapp.attachments.*
import com.dotobokuri.fleet.nativeapp.conversation.*
import com.dotobokuri.fleet.nativeapp.openui.MarkdownBody
import com.dotobokuri.fleet.nativeapp.openui.OpenUiPorts
import com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme
import com.dotobokuri.fleet.nativeapp.ui.home.chatPageColor

private enum class Panel { ACTIVITY, TOOLS, LOOK }

@Composable
internal fun AdmiralConversation(nav: AdmiralNavigation, reduced: Boolean, back: () -> Unit, drawer: () -> Unit) {
  // The chat canvas is a background, so it does not supply a Material foreground like Surface does.
  CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onSurface) {
    AdmiralConversationContent(nav, reduced, back, drawer)
  }
}

@Composable
private fun AdmiralConversationContent(nav: AdmiralNavigation, reduced: Boolean, back: () -> Unit, drawer: () -> Unit) {
  val store = nav.store
  val state = store.state
  val ko = isAppKorean()
  val dark = LocalFleetDarkTheme.current
  val accent = conversationAccent(state.tone, dark)
  val focus = LocalFocusManager.current
  var clear by remember { mutableStateOf(false) }
  var panel by remember { mutableStateOf<Panel?>(null) }
  var decision by remember { mutableStateOf<AskKey?>(null) }
  val openDecision: (AskKey) -> Unit = {
    focus.clearFocus()
    panel = null
    decision = it
  }
  val close: () -> Unit = { panel = null; decision = null }
  val strings = ConversationStrings(rememberAppLocale())
  val imageStrings = AttachmentStrings(rememberAppLocale())

  LaunchedEffect(store, state.status, state.unread, state.lastAcknowledgedAt) {
    if (state.status == "complete" && !state.unread) {
      delay(6500)
      if (!store.state.unread && store.state.status == "complete") store.change(ConsoleRoute.ADMIRAL_ACKNOWLEDGE)
    }
  }

  BoxWithConstraints(Modifier.fillMaxSize().background(chatPageColor(dark))
    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Top))
    .imePadding(), contentAlignment = Alignment.TopCenter) {
    val compact = maxHeight < 320.dp
    val showHeader = maxHeight >= 180.dp
    val foreground = MaterialTheme.colorScheme.onSurface
    // Reserve an editable line even with the IME open on a short landscape display.
    val reservedHeight = when {
      !showHeader -> 64.dp
      compact -> 116.dp
      else -> 156.dp
    }
    val extrasHeight = (maxHeight - reservedHeight).coerceIn(0.dp, 296.dp)
    Column(Modifier.widthIn(max = 760.dp).fillMaxSize().padding(horizontal = 12.dp)) {
      if (showHeader) Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = back) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, ko.word("뒤로", "Back"), tint = foreground) }
        val lookLabel = ko.word("제독 외형 꾸미기", "Customize Admiral look")
        Box(
          modifier = Modifier
            .clip(CircleShape)
            .clickable(role = Role.Button) { focus.clearFocus(); panel = Panel.LOOK }
            .semantics { contentDescription = lookLabel }
            .padding(2.dp),
          contentAlignment = Alignment.Center,
        ) {
          AdmiralAvatarView(
            style = state.style,
            state = state.status,
            activity = state.activityStep,
            attentionTone = state.attentionTone,
            sizeDp = 38.dp,
            reducedMotion = reduced,
          )
        }
        Column(Modifier.weight(1f).clickable(onClick = drawer).padding(horizontal = 6.dp)) {
          Text(ko.word("제독", "Admiral"), color = foreground, fontWeight = FontWeight.Bold, maxLines = 1)
          Text(state.subtitle(ko), color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.labelSmall, maxLines = 1)
        }
        IconButton(onClick = { focus.clearFocus(); panel = Panel.ACTIVITY }) {
          BadgedBox(badge = { if (state.status != "idle") StatusDot(state) }) {
            Icon(Icons.Rounded.Timeline, ko.word("활동", "Activity"), tint = foreground)
          }
        }
        IconButton(onClick = { focus.clearFocus(); panel = Panel.TOOLS }) {
          Icon(Icons.Rounded.Tune, ko.word("제독 도구", "Admiral tools"), tint = foreground)
        }
      }

      val feed = store.feed
      val content = Modifier.weight(1f).fillMaxWidth()
      when {
        !feed.loaded && feed.entries.isEmpty() -> Box(content, contentAlignment = Alignment.Center) {
          if (store.loading) CircularProgressIndicator()
        }
        feed.entries.isEmpty() && feed.live == AdmiralLive() && state.phase != "turn" ->
          AdmiralWelcome(store, reduced, content) { focus.clearFocus(); panel = Panel.LOOK }
        else -> Transcript(nav, content, openDecision)
      }
      Column(Modifier.heightIn(max = extrasHeight).verticalScroll(rememberScrollState())) {
        if (state.phase == "turn") Row(verticalAlignment = Alignment.CenterVertically) {
          Text(ko.word("제독이 처리 중이에요", "Admiral is working"), Modifier.weight(1f), color = foreground, style = MaterialTheme.typography.labelMedium)
          TextButton(enabled = store.pending == null, onClick = { store.change(ConsoleRoute.ADMIRAL_STOP) }) {
            Icon(Icons.Rounded.Stop, null)
            Text(ko.word("중지", "Stop"))
          }
        }
        if (panel == null && decision == null) ErrorNotice(store)
        DecisionDock(store, compact, openDecision)
        AttachmentDraftStrip(store.attachments, imageStrings)
      }
      Box(Modifier.padding(vertical = 6.dp)) {
        ComposerCapsule(
          accent = accent, value = store.draft, onValueChange = { if (it.text.length <= 16000) store.draft = it },
          enabled = store.pending != ConsoleRoute.ADMIRAL_MESSAGE, isSending = store.pending == ConsoleRoute.ADMIRAL_MESSAGE,
          canSend = store.pending == null && store.draft.text.isNotBlank() && store.draft.text.length <= 16000,
          placeholder = ko.word("제독에게 요청하기", "Ask your Admiral"),
          composerAria = ko.word("제독에게 보낼 메시지", "Message to Admiral"),
          sendAria = strings.sendAria, sendingAria = strings.sendingAria,
          attachmentState = store.attachments, attachmentStrings = imageStrings,
          maxLines = if (compact) 1 else 4,
          onSend = { store.send() },
        )
      }
    }
  }

  if (clear) AlertDialog(
    onDismissRequest = { clear = false },
    title = { Text(ko.word("대화 기록을 지울까요?", "Clear conversation?")) },
    text = { Text(ko.word("제독의 현재 응답을 멈추고 대화와 컨텍스트를 지워요. 되돌릴 수 없어요.",
      "This stops the current response and clears conversation history and context. This cannot be undone.")) },
    confirmButton = {
      TextButton(enabled = store.pending == null, onClick = {
        clear = false
        store.change(ConsoleRoute.ADMIRAL_CLEAR)
      }) { Text(ko.word("지우기", "Clear"), color = MaterialTheme.colorScheme.error) }
    },
    dismissButton = { TextButton(onClick = { clear = false }) { Text(ko.word("취소", "Cancel")) } },
  )
  decision?.let { DecisionSheet(nav, it, openDecision, close) }
  when (panel) {
    Panel.ACTIVITY -> ActivitySheet(nav, openDecision, close)
    Panel.TOOLS -> ToolsSheet(
      store = store,
      close = close,
      openLook = { panel = Panel.LOOK },
      clear = { close(); clear = true },
    )
    Panel.LOOK -> AdmiralLookSheet(store, close)
    null -> Unit
  }
}

@Composable
internal fun ErrorNotice(store: AdmiralStore) {
  val ko = isAppKorean()
  val code = store.error ?: return
  val message = localizeAdmiralError(code, ko)
  Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
    Text(message, Modifier.weight(1f), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
    TextButton(onClick = store::reload) { Text(ko.word("새로고침", "Refresh")) }
    IconButton(onClick = { store.error = null }) {
      Icon(Icons.Rounded.Close, ko.word("닫기", "Close"), tint = MaterialTheme.colorScheme.onSurface)
    }
  }
}

@Composable
private fun Transcript(nav: AdmiralNavigation, modifier: Modifier, decision: (AskKey) -> Unit) {
  val store = nav.store
  val feed = store.feed
  val live = feed.live
  val ko = isAppKorean()
  val strings = ConversationStrings(rememberAppLocale())
  val list = rememberLazyListState()
  val follow by remember { derivedStateOf { list.firstVisibleItemIndex == 0 && list.firstVisibleItemScrollOffset == 0 } }
  LaunchedEffect(feed.entries.lastOrNull()?.optLong("seq"), live, store.draft.text.isEmpty()) {
    if (follow) list.scrollToItem(0)
  }
  LazyColumn(modifier, state = list, reverseLayout = true, contentPadding = PaddingValues(vertical = 10.dp),
    verticalArrangement = Arrangement.spacedBy(6.dp, Alignment.Bottom)) {
    if (live != AdmiralLive()) item(key = "live") {
      Column {
        if (live.thinking.isNotEmpty()) Trace(ko.word("생각 중", "Thinking"), live.thinking)
        live.tools.values.forEach { Trace(it.str("name"), localizeAdmiralText(it.str("detail"), ko)) }
        if (live.text.isNotEmpty()) {
          ReportLinks(nav, live.reports, decision)
          AdmiralBubble(nav, live.text, null)
        }
      }
    }
    items(feed.entries.asReversed(), key = { it.optLong("seq") }) { entry ->
      when (entry.str("kind")) {
        "message", "text" -> Column {
          ReportLinks(nav, entry.ids("reportDelegationIds"), decision)
          AdmiralBubble(nav, entry.str("text"), entry)
        }
        "delegation" -> DelegationStrip(nav, entry.str("delegationId"), entry, decision)
        "thinking" -> Trace(ko.word("생각 과정", "Thinking"), entry.str("text"))
        "tool" -> {
          val detail = entry.str("detail").takeIf { it.isNotBlank() }?.let { localizeAdmiralText(it, ko) }
          val err = entry.str("error").takeIf { it.isNotBlank() }?.let { localizeAdmiralError(it, ko) }
          Trace(entry.str("name") + when (entry.opt("ok")) {
            true -> " ✓"
            false -> ko.word(" · 실패", " · Failed")
            else -> ""
          }, listOfNotNull(detail, err).joinToString("\n"))
        }
        "result" -> if (entry.str("outcome") != "ok") {
          val rawError = entry.str("detail").ifEmpty { entry.str("error") }
          Trace(
            if (entry.str("outcome") == "cancelled") ko.word("중지됨", "Stopped") else ko.word("오류", "Error"),
            if (rawError.isBlank()) "" else localizeAdmiralError(rawError, ko),
          )
        }
      }
    }
    if (feed.hasMore) item(key = "older") {
      TextButton(onClick = { store.loadPage() }, enabled = !store.loading, modifier = Modifier.fillMaxWidth()) {
        Text(if (store.loading) strings.loading else strings.loadOlder)
      }
    }
  }
}

@Composable
private fun Trace(label: String, detail: String) {
  var expanded by remember { mutableStateOf(false) }
  Column(Modifier.fillMaxWidth().clickable(enabled = detail.isNotBlank()) { expanded = !expanded }.padding(10.dp)) {
    Row(verticalAlignment = Alignment.CenterVertically) {
      Text(label, Modifier.weight(1f), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
      if (detail.isNotBlank()) Icon(
        if (expanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
        label, tint = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
    if (expanded) MarkdownBody(detail, MaterialTheme.typography.bodySmall, MaterialTheme.colorScheme.onSurface)
  }
}

@Composable
private fun AdmiralBubble(nav: AdmiralNavigation, text: String, entry: JSONObject?) {
  val store = nav.store
  val locale = rememberAppLocale()
  val human = entry?.str("kind") == "message"
  val images = entry?.optJSONObject("images")
  val dark = LocalFleetDarkTheme.current
  val roster = store.state.details.rows("commodores")
  fun owner(id: String) = roster.firstOrNull { c -> c.rows("objectives").any { it.str("objectiveId") == id } }
  val navigator = CommodoreOpenUiNavigator(
    ownsObjective = { owner(it) != null },
    listsCommodore = { id -> roster.any { it.str("commodoreId") == id } },
    openObjective = { id -> owner(id)?.let { nav.objective(it.str("commodoreId"), id) } },
    openCommodore = nav.commodore,
  )
  val actions = !human && entry != null && store.pending == null
  BoxWithConstraints(Modifier.fillMaxWidth()) {
    MessageBubbleRow(
      item = ConversationTimelineItem.MessageBubble(
        anchorKey = "admiral", seq = entry?.optLong("seq") ?: Long.MAX_VALUE, at = entry?.optLong("at") ?: 0,
        isHuman = human, text = text, isStreaming = entry == null,
        messageId = images?.takeIf { it.optBoolean("preview") }?.str("messageId"),
        attachments = images?.ids("attachmentIds").orEmpty().map { ConversationMessageAttachment(it) },
      ),
      commodoreId = "", commodoreName = isAppKorean().word("제독", "Admiral"),
      strings = ConversationStrings(locale), attachmentTransport = store.session, attachmentStrings = AttachmentStrings(locale),
      isDarkTheme = dark, maxBubbleWidth = if (human) maxWidth * .88f else maxWidth,
      bubbleBodyStyle = MaterialTheme.typography.bodyLarge,
      accent = conversationAccent(store.state.tone, dark), admiralSessionKey = store.session.sessionKey,
      openUiPorts = OpenUiPorts(
        imageLoader = store.session,
        draft = if (actions) store::fill else null,
        send = if (actions) ({ store.send(it, fromComposer = false) }) else null,
        canOpen = { actions && navigator.canOpen(it) }, open = navigator::open,
      ),
    )
  }
}

@Composable
private fun ReportLinks(nav: AdmiralNavigation, ids: List<String>, decision: (AskKey) -> Unit) {
  if (ids.isEmpty()) return
  Text(isAppKorean().word("자동 보고", "Automatic report"), Modifier.padding(8.dp),
    style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
  ids.forEach { DelegationStrip(nav, it, null, decision) }
}

@Composable
internal fun DelegationStrip(
  nav: AdmiralNavigation,
  id: String,
  fallback: JSONObject?,
  decision: (AskKey) -> Unit,
) {
  val store = nav.store
  val ko = isAppKorean()
  var historical by remember(id) { mutableStateOf<JSONObject?>(null) }
  val current = store.state.delegations[id]
  val row = current ?: historical ?: fallback
  var missing by remember(id) { mutableStateOf(false) }
  if (row == null) {
    val scope = rememberCoroutineScope()
    TextButton(onClick = {
      scope.launch {
        historical = runCatching {
          store.post(ConsoleRoute.ADMIRAL_TASK_HISTORY, JSONObject().put("delegationId", id))
            .rows("delegations").find { it.str("id") == id }
        }.getOrNull()
        missing = historical == null
      }
    }) { Text(if (missing) ko.word("위임을 찾지 못했어요", "Delegation unavailable") else ko.word("위임 보기", "View delegation")) }
    return
  }
  val cid = row.str("commodoreId")
  val tf = row.str("taskforceId").ifBlank { cid.removePrefix("taskforce:").takeIf { it != cid }.orEmpty() }
  val roster = store.state.details.rows("commodores")
  fun goalOwner(id: String, explicit: String): String {
    val known = roster.firstOrNull { owner -> owner.rows("objectives").any { it.str("objectiveId") == id } }
    return explicit.ifBlank { known?.str("commodoreId") ?: cid.takeUnless { it.startsWith("taskforce:") }.orEmpty() }
  }
  val name = if (tf.isEmpty()) row.str("commodoreAlias") else row.str("taskforceName").ifEmpty {
    store.state.details.rows("taskforces").firstOrNull { it.str("taskforceId") == tf }?.str("name")
      ?: ko.word("태스크포스", "TaskForce")
  }
  Surface(
    shape = RoundedCornerShape(18.dp),
    color = MaterialTheme.colorScheme.surfaceContainer,
    contentColor = MaterialTheme.colorScheme.onSurface,
    modifier = Modifier.fillMaxWidth().padding(vertical = 3.dp),
  ) {
    Column(Modifier.padding(horizontal = 12.dp, vertical = 5.dp)) {
      Row(Modifier.fillMaxWidth().clickable { if (tf.isNotEmpty()) nav.taskforce(tf) else nav.commodore(cid) }
        .heightIn(min = 44.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(name, Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
        val status = when {
          row.has("excludedAt") -> "excluded"
          row.has("recoveredBy") -> "completed"
          else -> row.str("status")
        }
        delegationStatusLabel(status, ko)?.let { label ->
          Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Icon(Icons.Rounded.ChevronRight, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
      }
      val rawSummary = row.str("summary").ifEmpty { row.str("attentionReason") }.ifEmpty { row.str("latestReply") }.ifEmpty { row.str("request") }
      val summary = localizeAdmiralText(rawSummary, ko)
      if (summary.isNotEmpty()) Text(summary, style = MaterialTheme.typography.bodySmall, maxLines = 3, overflow = TextOverflow.Ellipsis)
      val goals = row.rows("objectives")
      if (tf.isNotEmpty()) {
        val members = row.ids("taskforceMemberIds")
        Row(Modifier.horizontalScroll(rememberScrollState())) {
          roster.filter { it.str("commodoreId") in members }.forEach { member ->
            TextButton(onClick = { nav.commodore(member.str("commodoreId")) }) {
              Text(member.str("label").ifBlank { member.str("alias") })
            }
          }
        }
      }
      goals.forEach { goal ->
        val owner = goalOwner(goal.str("objectiveId"), goal.str("commodoreId"))
        val total = goal.optInt("missionsTotal")
        if (total > 0) LinearProgressIndicator(
          progress = { (goal.optInt("missionsDone").toFloat() / total).coerceIn(0f, 1f) },
          modifier = Modifier.fillMaxWidth().padding(top = 10.dp),
        )
        TextButton(enabled = owner.isNotBlank(), onClick = { nav.objective(owner, goal.str("objectiveId")) }) {
          val goalStatus = when {
            goal.optBoolean("archived") -> objectiveStatusLabel("archived", ko)
            else -> objectiveStatusLabel(goal.str("status"), ko)
          }
          val parts = buildList {
            add(goal.str("title"))
            if (total > 0) add("${goal.optInt("missionsDone")}/$total")
            if (goalStatus != null) add(goalStatus)
          }
          Text(parts.joinToString(" · "))
        }
      }
      if (goals.isEmpty() && row.str("objectiveId").isNotEmpty()) {
        val owner = goalOwner(row.str("objectiveId"), "")
        TextButton(enabled = owner.isNotBlank(), onClick = { nav.objective(owner, row.str("objectiveId")) }) {
          Text(row.str("objectiveTitle").ifEmpty { ko.word("목표 보기", "Open objective") })
        }
      }
      store.asks.filter { it.key.delegationId == id }.forEach { ask ->
        TextButton(onClick = { decision(ask.key) }) {
          Text(ko.word("결정 열기", "Review decision") + " · " + ask.payload.questions.first().text,
            maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
      }
    }
  }
}
