package com.dotobokuri.fleet.nativeapp.admiral

import com.dotobokuri.fleet.nativeapp.ui.FleetMark
import com.dotobokuri.fleet.nativeapp.ui.FleetMenuButton
import com.dotobokuri.fleet.nativeapp.ui.FleetMenuItem
import com.dotobokuri.fleet.nativeapp.ui.FleetRow
import com.dotobokuri.fleet.nativeapp.ui.FleetRowMark
import com.dotobokuri.fleet.nativeapp.ui.FleetSpace
import com.dotobokuri.fleet.nativeapp.ui.WorkingLine
import com.dotobokuri.fleet.nativeapp.ui.label
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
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
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import kotlinx.coroutines.launch
import com.dotobokuri.fleet.nativeapp.attachments.*
import com.dotobokuri.fleet.nativeapp.conversation.*
import com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme
import com.dotobokuri.fleet.nativeapp.ui.home.chatEdgeFade
import com.dotobokuri.fleet.nativeapp.ui.home.chatPageColor

private enum class Panel { ACTIVITY, TOOLS, LOOK }

@Composable
internal fun AdmiralConversation(nav: AdmiralNavigation, reduced: Boolean, back: () -> Unit, drawer: () -> Unit) {
  // The chat canvas is a background, so it does not supply a Material foreground like Surface does.
  CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onSurface) {
    val dark = LocalFleetDarkTheme.current
    val accent = conversationAccent(dark)
    val inPlanning = nav.store.activePlan != null
    if (reduced) {
      val plan = nav.store.activePlan
      if (plan != null) {
        AdmiralPlanScreen(nav, plan, accent, reduced = true)
      } else {
        AdmiralConversationContent(nav, reduced = true, back = back, drawer = drawer)
      }
    } else {
      AnimatedContent(
        targetState = inPlanning,
        transitionSpec = { fadeIn(tween(180)) togetherWith fadeOut(tween(140)) },
        label = "admiral-plan-surface",
      ) { planning ->
        if (planning) {
          val plan = nav.store.activePlan
          if (plan != null) {
            AdmiralPlanScreen(nav, plan, accent, reduced = false)
          } else {
            Box(Modifier.fillMaxSize().background(chatPageColor(dark)))
          }
        } else {
          AdmiralConversationContent(nav, reduced = false, back = back, drawer = drawer)
        }
      }
    }
  }
}

@Composable
private fun AdmiralConversationContent(nav: AdmiralNavigation, reduced: Boolean, back: () -> Unit, drawer: () -> Unit) {
  val store = nav.store
  val state = store.state
  val ko = isAppKorean()
  val dark = LocalFleetDarkTheme.current
  val accent = conversationAccent(dark)
  val focus = LocalFocusManager.current
  var clear by remember { mutableStateOf(false) }
  var panel by remember { mutableStateOf<Panel?>(null) }
  var decision by remember { mutableStateOf<AskKey?>(null) }
  var operationOf by remember { mutableStateOf<String?>(null) }
  val openDecision: (AskKey) -> Unit = {
    focus.clearFocus()
    panel = null
    decision = it
  }
  val close: () -> Unit = { panel = null; decision = null }
  val imageStrings = AttachmentStrings(rememberAppLocale())

  LaunchedEffect(store, state.status, state.unread, state.lastAcknowledgedAt) {
    if (state.status == "complete" && !state.unread) {
      delay(6500)
      if (!store.state.unread && store.state.status == "complete") store.change(ConsoleRoute.ADMIRAL_ACKNOWLEDGE)
    }
  }

  val visible = remember(store.feed.entries) { chatEntries(store.feed.entries) }
  val feed = store.feed
  val loadingFirst = !feed.loaded && feed.entries.isEmpty()
  val welcome = !loadingFirst && visible.isEmpty() && !feed.hasMore && feed.live.chatText.isEmpty() && state.phase != "turn"
  var deck by remember { mutableStateOf(false) }

  BoxWithConstraints(Modifier.fillMaxSize().background(chatPageColor(dark))
    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Top))
    .imePadding(), contentAlignment = Alignment.TopCenter) {
    val compact = maxHeight < 320.dp
    val showHeader = maxHeight >= 180.dp
    val foreground = MaterialTheme.colorScheme.onSurface
    // Reserve the pinned bars and an editable line even with the IME open on a short landscape display.
    val reservedHeight = when {
      !showHeader -> 64.dp
      compact -> 116.dp
      else -> 200.dp
    } + (if (state.plan != null) 48.dp else 0.dp)
    val extrasHeight = (maxHeight - reservedHeight).coerceIn(0.dp, maxHeight * .6f)
    Column(Modifier.widthIn(max = 760.dp).fillMaxSize().navigationBarsPadding()) {
      if (showHeader) ChatTopBar(
        name = ko.word("제독", "Admiral"),
        backLabel = ko.word("뒤로", "Back"),
        onBack = back,
        openLabel = ko.word("제독 도구", "Admiral tools"),
        onOpen = { focus.clearFocus(); panel = Panel.TOOLS },
        avatar = {
          AdmiralAvatarView(
            style = state.style, state = state.status, activity = state.activityStep,
            attentionTone = state.attentionTone, sizeDp = 32.dp, reducedMotion = reduced,
          )
        },
      ) {
        FleetMenuButton(ko.word("대화 메뉴", "Conversation menu")) { dismiss ->
          FleetMenuItem(Icons.Rounded.Timeline, ko.word("작전", "Operations")) { dismiss(); focus.clearFocus(); operationOf = null; panel = Panel.ACTIVITY }
          FleetMenuItem(Icons.Rounded.Tune, ko.word("제독 도구", "Admiral tools")) { dismiss(); focus.clearFocus(); panel = Panel.TOOLS }
          FleetMenuItem(Icons.Rounded.Forum, ko.word("대화 목록", "All conversations")) { dismiss(); drawer() }
        }
      }
      Column(Modifier.weight(1f).fillMaxWidth().padding(horizontal = 12.dp)) {
        val content = Modifier.weight(1f).fillMaxWidth()
        when {
          loadingFirst -> Box(content, contentAlignment = Alignment.Center) {
            if (store.loading) CircularProgressIndicator()
          }
          welcome -> AdmiralWelcome(store, reduced, content) { focus.clearFocus(); panel = Panel.LOOK }
          else -> Transcript(nav, visible, content.chatEdgeFade(chatPageColor(dark))) { id -> focus.clearFocus(); operationOf = id; panel = Panel.ACTIVITY }
        }
        // The @ and / decks need this room while they are open.
        if (!deck) Column(Modifier.heightIn(max = extrasHeight)) {
          val judging = state.approvals.isNotEmpty() || store.asks.isNotEmpty()
          Column(Modifier.heightIn(max = if (judging) extrasHeight * .4f else extrasHeight).verticalScroll(rememberScrollState())) {
            if (panel == null && decision == null) ErrorNotice(store)
            RecallResult(nav)
          }
          // With the keyboard up and other bars pinned, a whole card would lose its buttons; show one line instead.
          val imeVisible = WindowInsets.ime.getBottom(LocalDensity.current) > 0
          JudgmentDock(nav, accent, compact || extrasHeight < 230.dp, imeVisible, Modifier.weight(1f, fill = false), openDecision) { focus.clearFocus() }
        }
        state.plan?.let { PlanningResumeBanner(nav, it, accent) }
        AttachmentDraftStrip(store.attachments, imageStrings)
        Column(Modifier.padding(vertical = 6.dp)) {
          AdmiralComposer(nav, accent, compact, onDeck = { deck = it },
            openActivity = { focus.clearFocus(); operationOf = null; panel = Panel.ACTIVITY }, clear = { focus.clearFocus(); clear = true })
        }
      }
    }
  }

  if (clear) Confirm(ko.word("대화 기록 지우기", "Clear conversation"),
    ko.word("제독 대화 기록을 지울까요? 되돌릴 수 없어요.", "Clear Admiral conversation history? This cannot be undone."),
    ko.word("지우기", "Clear"), danger = true, dismiss = { clear = false }) { store.change(ConsoleRoute.ADMIRAL_CLEAR) }
  decision?.let { DecisionSheet(nav, it, openDecision, close) }
  when (panel) {
    Panel.ACTIVITY -> ActivitySheet(nav, reduced, openDecision, close, openDelegation = operationOf)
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
private fun Transcript(nav: AdmiralNavigation, entries: List<JSONObject>, modifier: Modifier, openOperation: (String) -> Unit) {
  val store = nav.store
  val feed = store.feed
  val live = feed.live.chatText
  val working = live.isEmpty() && store.state.phase == "turn"
  val ko = isAppKorean()
  val strings = ConversationStrings(rememberAppLocale())
  val list = rememberLazyListState()
  // Follow the newest row unless the person scrolled away; sending always comes back to it.
  // Inserting a row moves the list by itself, so only a finished scroll may change this.
  var pinned by remember(store) { mutableStateOf(true) }
  LaunchedEffect(list) {
    snapshotFlow { list.isScrollInProgress }.collect { moving ->
      if (!moving) pinned = list.firstVisibleItemIndex == 0 && list.firstVisibleItemScrollOffset == 0
    }
  }
  var sends by remember(store) { mutableIntStateOf(store.sends) }
  LaunchedEffect(store.sends, entries.lastOrNull()?.optLong("seq"), live, working) {
    val sent = sends != store.sends
    if (sent) { sends = store.sends; pinned = true }
    if (sent || (pinned && !list.isScrollInProgress)) list.scrollToItem(0)
  }
  LazyColumn(modifier, state = list, reverseLayout = true, contentPadding = PaddingValues(vertical = 10.dp),
    verticalArrangement = Arrangement.Bottom) {
    if (live.isNotEmpty()) item(key = "live") { AdmiralBubble(nav, live, null) }
    if (working) item(key = "working") {
      WorkingLine(ko.word("제독이 처리 중이에요", "Admiral is working"))
    }
    items(entries.asReversed(), key = { it.optLong("seq") }) { entry ->
      when (entry.str("kind")) {
        "delegation" -> DelegationRow(nav, entry, openOperation)
        "tool" -> Note(localizeAdmiralError(entry.str("error"), ko), failed = true)
        "result" -> if (entry.str("outcome") == "cancelled") Note(ko.word("응답을 중지했어요.", "Response stopped."), failed = false)
          else Note(localizeAdmiralError(entry.str("detail").ifEmpty { entry.str("error") }.ifEmpty { "admiral_turn_error" }, ko), failed = true)
        else -> AdmiralBubble(nav, entry.str("text"), entry)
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
private fun Note(text: String, failed: Boolean) {
  Text(text, Modifier.fillMaxWidth().padding(10.dp), style = MaterialTheme.typography.labelMedium,
    color = if (failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
}

/** Splits a sent message at its reference marks. Marks without a matching reference are dropped, as the Console does. */
private fun messageSegments(text: String, references: List<JSONObject>): List<ConversationMessageSegment> {
  val parts = text.split(REFERENCE_MARK)
  return buildList {
    parts.forEachIndexed { index, part ->
      if (part.isNotEmpty()) add(ConversationMessageSegment.Text(part))
      val ref = references.getOrNull(index)?.takeIf { index < parts.lastIndex } ?: return@forEachIndexed
      val peer = ref.str("kind") == "peerObjective"
      add(ConversationMessageSegment.Reference(
        id = ref.str("id"), title = ref.str("title"),
        kind = when (ref.str("kind")) {
          "peerObjective" -> ConversationReferenceKind.PEER_OBJECTIVE
          "commodore" -> ConversationReferenceKind.COMMODORE
          "plugin" -> ConversationReferenceKind.PLUGIN
          else -> ConversationReferenceKind.UNKNOWN
        },
        openableObjectiveId = ref.str("id").takeIf { peer && isValidObjectiveId(it) },
        commodoreId = ref.str("commodoreId").ifEmpty { null },
        executionMode = ref.str("executionMode").ifEmpty { null },
      ))
    }
  }
}

@Composable
internal fun AdmiralBubble(nav: AdmiralNavigation, text: String, entry: JSONObject?, actions: Boolean = true) {
  val store = nav.store
  val locale = rememberAppLocale()
  val ko = isAppKorean()
  val human = entry?.str("kind") == "message"
  val images = entry?.optJSONObject("images")
  val dark = LocalFleetDarkTheme.current
  val segments = remember(entry, text) {
    if (human) messageSegments(text, entry?.rows("references").orEmpty()) else emptyList()
  }
  val plain = if (!human) text else remember(segments) {
    segments.joinToString("") { if (it is ConversationMessageSegment.Reference) "@${it.title}" else (it as ConversationMessageSegment.Text).text }
  }
  BoxWithConstraints(Modifier.fillMaxWidth().padding(horizontal = 8.dp)) {
    MessageBubbleRow(
      item = ConversationTimelineItem.MessageBubble(
        anchorKey = "admiral", seq = entry?.optLong("seq") ?: Long.MAX_VALUE, at = entry?.optLong("at") ?: 0,
        isHuman = human, text = plain, isStreaming = entry == null, segments = segments,
        messageId = images?.takeIf { it.optBoolean("preview") }?.str("messageId"),
        attachments = images?.ids("attachmentIds").orEmpty().map { ConversationMessageAttachment(it) },
      ),
      commodoreId = "", commodoreName = ko.word("제독", "Admiral"),
      strings = ConversationStrings(locale), attachmentTransport = store.session, attachmentStrings = AttachmentStrings(locale),
      isDarkTheme = dark, maxBubbleWidth = if (human) maxWidth * PERSON_BUBBLE_FRACTION else maxWidth,
      bubbleBodyStyle = MaterialTheme.typography.bodyLarge,
      accent = conversationAccent(dark), admiralSessionKey = store.session.sessionKey,
      onOpenCommodore = nav.commodore, onOpenPeerObjective = nav.objective,
      openUiPorts = admiralPorts(nav, ko, actions && !human && entry != null && store.pending == null),
    )
  }
}

/** Where the work went, in one line. Its reports, goals and members are in the operation it opens. */
@Composable
private fun DelegationRow(nav: AdmiralNavigation, entry: JSONObject, open: (String) -> Unit) {
  val ko = isAppKorean()
  val id = entry.str("delegationId")
  val row = nav.store.state.delegations[id] ?: entry
  val cid = row.str("commodoreId")
  val tf = row.str("taskforceId").ifBlank { cid.removePrefix(TASKFORCE).takeIf { it != cid }.orEmpty() }
  val target = if (tf.isEmpty()) cid else TASKFORCE + tf
  val name = nav.crewName(target).ifBlank { if (tf.isEmpty()) row.str("commodoreAlias") else row.str("taskforceName") }
    .ifBlank { if (tf.isEmpty()) ko.word("사령관", "Commodore") else ko.word("태스크포스", "TaskForce") }
  val status = delegationStatus(row) { nav.store.state.delegations[it] }
  val mark = when {
    nav.store.asks.any { it.key.delegationId == id } || status == "waiting_input" -> FleetMark.NEEDS_YOU
    status == "failed" -> FleetMark.FAILED
    else -> null
  }
  FleetRow(
    title = name,
    onClick = { open(id) },
    modifier = Modifier.padding(horizontal = 8.dp).padding(top = FleetSpace.Paragraph),
    inPage = true,
    leading = { CrewAvatar(nav, target, name, 32.dp) },
    trailing = mark?.let { { FleetRowMark(it, it.label(ko)) } },
  )
}

@Composable
internal fun DelegationStrip(
  nav: AdmiralNavigation,
  id: String,
  fallback: JSONObject?,
  /** Other delegations of the same operation, for retries that are no longer in the live ledger. */
  peers: List<JSONObject>,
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
  fun goalOwner(id: String, explicit: String): String = explicit.ifBlank {
    store.state.objective(id)?.owner?.ifEmpty { null } ?: cid.takeUnless { it.startsWith(TASKFORCE) }.orEmpty()
  }
  val status = delegationStatus(row) { id -> store.state.delegations[id] ?: peers.firstOrNull { it.str("id") == id } }
  val target = if (tf.isEmpty()) cid else TASKFORCE + tf
  val name = nav.crewName(target).ifBlank { if (tf.isEmpty()) row.str("commodoreAlias") else row.str("taskforceName") }
    .ifBlank { if (tf.isEmpty()) ko.word("사령관", "Commodore") else ko.word("태스크포스", "TaskForce") }
  Surface(
    shape = RoundedCornerShape(18.dp),
    color = MaterialTheme.colorScheme.surfaceContainer,
    contentColor = MaterialTheme.colorScheme.onSurface,
    modifier = Modifier.fillMaxWidth().padding(vertical = 3.dp),
  ) {
    Column(Modifier.padding(horizontal = 12.dp, vertical = 5.dp)) {
      Row(Modifier.fillMaxWidth().clickable { nav.target(target) }
        .heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        CrewAvatar(nav, target, name, 30.dp)
        Text(name, Modifier.weight(1f), fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
        delegationStatusLabel(status, ko)?.let { label ->
          Text(label, style = MaterialTheme.typography.labelMedium, maxLines = 1,
            color = if (status == "failed") MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Icon(Icons.Rounded.ChevronRight, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
      }
      val rawSummary = row.str("summary")
        .ifBlank { row.str("attentionReason") }
        .ifBlank { row.str("latestReply") }
        .ifBlank { delegationHeadline(row.str("request"), row.optJSONObject("fields")) }
      val summary = localizeAdmiralText(rawSummary, ko)
      // What an excluded or replaced delegation last said no longer describes the work.
      if (summary.isNotEmpty() && status !in listOf("excluded", "recovered", "superseded")) Text(summary, style = MaterialTheme.typography.bodySmall, maxLines = 3, overflow = TextOverflow.Ellipsis)
      val goals = row.rows("objectives")
      if (tf.isNotEmpty()) {
        val members = row.ids("taskforceMemberIds")
        Row(Modifier.horizontalScroll(rememberScrollState())) {
          roster.filter { it.str("commodoreId") in members }.forEach { member ->
            TextButton(onClick = { nav.commodore(member.str("commodoreId")) }) {
              val alias = member.str("alias").ifBlank { member.str("label") }
              CrewAvatar(nav, member.str("commodoreId"), alias, 22.dp)
              Text(alias, Modifier.padding(start = 6.dp), color = MaterialTheme.colorScheme.onSurface, maxLines = 1)
            }
          }
        }
      }
      goals.forEach { goal ->
        val goalId = goal.str("objectiveId")
        val owner = goalOwner(goalId, goal.str("commodoreId"))
        val total = goal.optInt("missionsTotal")
        val goalIsSwarm = com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
          objectiveId = goalId,
          explicitMode = goal.str("executionMode").ifEmpty { null },
          knownMode = store.state.objective(goalId)?.row?.str("executionMode")?.ifEmpty { null },
        )
        if (total > 0) LinearProgressIndicator(
          progress = { (goal.optInt("missionsDone").toFloat() / total).coerceIn(0f, 1f) },
          modifier = Modifier.fillMaxWidth().padding(top = 10.dp),
        )
        TextButton(enabled = owner.isNotBlank(), onClick = { nav.objective(owner, goalId) }) {
          val goalStatus = when {
            goal.optBoolean("archived") -> objectiveStatusLabel("archived", ko)
            else -> objectiveStatusLabel(goal.str("status"), ko)
          }
          val parts = buildList {
            add(goal.str("title"))
            if (total > 0) add("${goal.optInt("missionsDone")}/$total")
            if (goalStatus != null) add(goalStatus)
          }
          com.dotobokuri.fleet.nativeapp.objectives.SwarmTitleText(
            title = parts.joinToString(" · "),
            isSwarm = goalIsSwarm,
            korean = ko,
          )
        }
      }
      if (goals.isEmpty() && row.str("objectiveId").isNotEmpty()) {
        val objId = row.str("objectiveId")
        val owner = goalOwner(objId, "")
        val singleIsSwarm = com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
          objectiveId = objId,
          explicitMode = row.str("objectiveExecutionMode").ifEmpty { null },
          knownMode = store.state.objective(objId)?.row?.str("executionMode")?.ifEmpty { null },
        )
        TextButton(enabled = owner.isNotBlank(), onClick = { nav.objective(owner, objId) }) {
          com.dotobokuri.fleet.nativeapp.objectives.SwarmTitleText(
            title = row.str("objectiveTitle").ifEmpty { ko.word("목표 보기", "Open objective") },
            isSwarm = singleIsSwarm,
            korean = ko,
          )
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
