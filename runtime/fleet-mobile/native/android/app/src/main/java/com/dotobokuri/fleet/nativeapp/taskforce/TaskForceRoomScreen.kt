package com.dotobokuri.fleet.nativeapp.taskforce

import com.dotobokuri.fleet.nativeapp.conversation.ComposerEditors
import com.dotobokuri.fleet.nativeapp.conversation.ConversationQuote
import com.dotobokuri.fleet.nativeapp.conversation.ConversationQuoteCodec
import com.dotobokuri.fleet.nativeapp.conversation.SentQuotes
import com.dotobokuri.fleet.nativeapp.attachments.ImageSource
import android.content.Context
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.withFrameNanos
import kotlinx.coroutines.delay
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.PopupProperties
import com.dotobokuri.fleet.nativeapp.admiral.AdmiralAvatarView
import com.dotobokuri.fleet.nativeapp.admiral.AdmiralState
import com.dotobokuri.fleet.nativeapp.admiral.AdmiralStyle
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView
import com.dotobokuri.fleet.nativeapp.conversation.CHAT_MAX_BUBBLE_DP
import com.dotobokuri.fleet.nativeapp.conversation.chatBubbleShape
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreOpenUiNavigator
import com.dotobokuri.fleet.nativeapp.conversation.ReferenceCandidate
import com.dotobokuri.fleet.nativeapp.conversation.ConversationAccent
import com.dotobokuri.fleet.nativeapp.conversation.chatAgentBubbleColors
import com.dotobokuri.fleet.nativeapp.conversation.conversationAccent
import com.dotobokuri.fleet.nativeapp.openui.MarkdownBody
import com.dotobokuri.fleet.nativeapp.openui.MarkdownImageLoader
import com.dotobokuri.fleet.nativeapp.openui.ObjectiveLinkPreview
import com.dotobokuri.fleet.nativeapp.openui.OpenUiMessageBody
import com.dotobokuri.fleet.nativeapp.openui.OpenUiPorts
import com.dotobokuri.fleet.nativeapp.chatfile.LocalChatFileLinks
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme
import com.dotobokuri.fleet.nativeapp.ui.home.ChatChromeGeometry
import com.dotobokuri.fleet.nativeapp.ui.home.HomeCircularIconButton
import com.dotobokuri.fleet.nativeapp.ui.home.HomeFloatingBackButton
import com.dotobokuri.fleet.nativeapp.ui.home.HomeFloatingMenuButton
import com.dotobokuri.fleet.nativeapp.ui.home.LocalCommodoreSessionEntries
import com.dotobokuri.fleet.nativeapp.ui.home.KeepLastRowClearOnResize
import com.dotobokuri.fleet.nativeapp.ui.home.chatDockFade
import com.dotobokuri.fleet.nativeapp.ui.home.chatPageColor
import com.dotobokuri.fleet.nativeapp.ui.home.chatTopFade
import com.dotobokuri.fleet.nativeapp.ui.home.rememberHomePalette
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch

internal object TaskForceMotionSpecs {
  const val NARROW_ENTER_MS = 260
  const val NARROW_EXIT_MS = 230
  const val SPLIT_ENTER_MS = 210
  const val REDUCED_FADE_MS = 60
  const val SPLIT_ENTER_OFFSET_DP = 14f
  const val SPLIT_ENTER_START_ALPHA = 0.72f
  val EnterEasing = CubicBezierEasing(0.22f, 1f, 0.36f, 1f)
  val ExitEasing = CubicBezierEasing(0.4f, 0f, 1f, 1f)
}

internal fun isSystemReducedMotion(context: Context): Boolean = runCatching {
  Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
}.getOrDefault(false)

private val DefaultTimeFormatter: (Long) -> String = { epochMs ->
  if (epochMs <= 0L) "" else DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(epochMs))
}

@Composable
internal fun TaskForceRoomScreen(
  store: TaskForceRoomStore,
  admiralState: AdmiralState?,
  membersById: Map<String, TaskForceMemberInfo>,
  avatarLooks: Map<String, AvatarLook>,
  isSplitLayout: Boolean,
  onCloseToHome: () -> Unit,
  onOpenMenu: () -> Unit = {},
  onOpenCommodore: (String) -> Unit = {},
  onOpenObjectiveDetail: (commodoreId: String, objectiveId: String) -> Unit = { _, _ -> },
  formatTime: (Long) -> String = DefaultTimeFormatter,
  strings: TaskForceStrings = TaskForceStrings.forLocale(com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale()),
  reducedMotionOverride: Boolean? = null,
  enableTransition: Boolean = true,
  modifier: Modifier = Modifier,
  handlesBack: Boolean = true,
  attachmentTransport: com.dotobokuri.fleet.nativeapp.attachments.AttachmentTransport? = null,
  previewSessionKey: String = "",
  sessionConsoleId: String = "",
  sessionAccountKey: String = "",
  pickCoordinator: TaskForceAttachmentPickCoordinator? = null,
  onLaunchHoistedPicker: ((roomId: String, remainingSlots: Int, source: ImageSource) -> Boolean)? = null,
) {
  val state by store.state.collectAsState()
  val scope = rememberCoroutineScope()
  val appLocale = com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale()
  val attachmentStrings = remember(appLocale) { com.dotobokuri.fleet.nativeapp.attachments.AttachmentStrings(appLocale) }
  val attachmentComposer = remember(store) { store.attachments(scope, attachmentStrings) }
  val draftAttachmentItems by attachmentComposer.items.collectAsState()
  LaunchedEffect(draftAttachmentItems, store, state.roomId, state.hidden, state.unavailable) {
    if (store.roomId != state.roomId || state.hidden || state.unavailable) return@LaunchedEffect
    val encoded = draftAttachmentItems.map { item ->
      TaskForcePostImage(
        name = item.fileName?.takeIf { it.isNotBlank() } ?: "image.${item.format.extension}",
        mime = item.format.mimeType,
        dataBase64 = android.util.Base64.encodeToString(item.bytes, android.util.Base64.NO_WRAP),
        localId = item.id,
      )
    }
    store.setDraftImages(encoded)
  }
  val context = LocalContext.current
  val pendingPick by (pickCoordinator?.pending?.collectAsState() ?: remember { mutableStateOf<TaskForcePickSnapshot?>(null) })
  LaunchedEffect(pendingPick, store, previewSessionKey, sessionConsoleId, sessionAccountKey, state.roomId, state.hidden, state.unavailable) {
    if (pickCoordinator == null || state.hidden || state.unavailable || store.roomId != state.roomId) return@LaunchedEffect
    if (!store.enforceCurrent()) return@LaunchedEffect
    val matched = pickCoordinator.consumeIfMatching(
      sessionKey = previewSessionKey,
      consoleId = sessionConsoleId,
      accountKey = sessionAccountKey,
      roomId = state.roomId,
    ) ?: return@LaunchedEffect
    matched.result?.deliver(context, attachmentComposer)
  }
  val editors = remember(store) { ComposerEditors() }
  val density = LocalDensity.current
  val reducedMotion = reducedMotionOverride ?: remember(context) { isSystemReducedMotion(context) }

  var containerWidthPx by remember { mutableStateOf(0f) }
  var isLeaving by remember(store.roomId) { mutableStateOf(false) }
  var activeCopyMenuSeq by remember(store.roomId) { mutableStateOf<Long?>(null) }
  val transition = remember(store.roomId, enableTransition) { Animatable(if (enableTransition) 0f else 1f) }

  LaunchedEffect(store.roomId, enableTransition, isSplitLayout, reducedMotion) {
    if (!enableTransition) {
      transition.snapTo(1f)
      return@LaunchedEffect
    }
    transition.snapTo(0f)
    val duration = when {
      reducedMotion -> TaskForceMotionSpecs.REDUCED_FADE_MS
      isSplitLayout -> TaskForceMotionSpecs.SPLIT_ENTER_MS
      else -> TaskForceMotionSpecs.NARROW_ENTER_MS
    }
    val easing = if (reducedMotion) LinearEasing else TaskForceMotionSpecs.EnterEasing
    transition.animateTo(1f, tween(duration, easing = easing))
  }

  var initialReadReady by remember(store) { mutableStateOf(false) }
  LaunchedEffect(store) {
    store.loadInitial()
    if (store.state.value.unread > 0) store.loadFirstUnread()
    initialReadReady = true
  }

  val requestCloseRoom: () -> Unit = {
    if (!isLeaving) {
      if (!enableTransition || isSplitLayout) {
        onCloseToHome()
      } else {
        isLeaving = true
        scope.launch {
          val duration = if (reducedMotion) TaskForceMotionSpecs.REDUCED_FADE_MS else TaskForceMotionSpecs.NARROW_EXIT_MS
          val easing = if (reducedMotion) LinearEasing else TaskForceMotionSpecs.ExitEasing
          transition.animateTo(0f, tween(duration, easing = easing))
          onCloseToHome()
        }
      }
    }
  }

  val handleBack: () -> Unit = {
    if (activeCopyMenuSeq != null) {
      activeCopyMenuSeq = null
    } else if (!store.handleBack()) {
      requestCloseRoom()
    }
  }
  BackHandler(enabled = handlesBack, onBack = handleBack)

  val knownIds = remember(state.members, state.selectedRecipientIds, state.entries) {
    buildList {
      addAll(state.members)
      addAll(state.selectedRecipientIds)
      state.entries.forEach { e -> e.commodoreId?.let(::add); addAll(e.mentions) }
    }.distinct()
  }
  val labels = remember(knownIds, membersById, strings.commodoreFallback) {
    disambiguateMemberLabels(knownIds) { id ->
      membersById[id]?.name?.takeIf { it.isNotBlank() } ?: strings.commodoreFallback
    }
  }
  val memberLabel: (String) -> String = { id ->
    labels[id] ?: membersById[id]?.name?.takeIf { it.isNotBlank() } ?: strings.commodoreFallback
  }

  val splitOffsetPx = with(density) { TaskForceMotionSpecs.SPLIT_ENTER_OFFSET_DP.dp.toPx() }
  val motionModifier = Modifier
    .onSizeChanged { containerWidthPx = it.width.toFloat() }
    .graphicsLayer {
      val p = transition.value
      when {
        !enableTransition -> { alpha = 1f; translationX = 0f }
        reducedMotion -> { alpha = p; translationX = 0f }
        isSplitLayout -> {
          alpha = TaskForceMotionSpecs.SPLIT_ENTER_START_ALPHA +
            (1f - TaskForceMotionSpecs.SPLIT_ENTER_START_ALPHA) * p
          translationX = splitOffsetPx * (1f - p)
        }
        else -> {
          alpha = 1f
          translationX = if (containerWidthPx > 0f) containerWidthPx * (1f - p) else 0f
        }
      }
    }

  val isDarkTheme = LocalFleetDarkTheme.current
  val pageColor = chatPageColor(isDarkTheme)
  val accent = remember(isDarkTheme) { conversationAccent(null, isDarkTheme) }
  val (agentFill, agentInk) = remember(isDarkTheme) { chatAgentBubbleColors(isDarkTheme) }

  Surface(
    modifier = modifier.fillMaxSize().then(motionModifier),
    color = pageColor,
  ) {
    if (state.hidden || state.unavailable) {
      UnavailableRoomView(strings, isSplitLayout, requestCloseRoom, onOpenMenu)
      return@Surface
    }

    val room = state.room
    val roomName = room?.name?.takeIf { it.isNotBlank() } ?: strings.title
    val listState = rememberLazyListState()
    var prevFirstSeq by remember(store.roomId) { mutableStateOf<Long?>(null) }
    var prevLastSeq by remember(store.roomId) { mutableStateOf<Long?>(null) }
    var expanded by remember(store) { mutableStateOf(emptySet<Long>()) }
    var boundaryAfter by remember(store) { mutableStateOf<Long?>(null) }
    var anchored by remember(store) { mutableStateOf(false) }
    var target by remember(store) { mutableStateOf<Long?>(null) }
    var highlighted by remember(store) { mutableStateOf<Long?>(null) }
    val bySeq = remember(state.entries) { state.entries.associateBy { it.seq } }
    val folds = remember(state.entries) { analyzeTaskforceSupersedes(state.entries) }
    val firstUnread = remember(state.cursor, state.entries) {
      state.cursor?.let { cursor -> state.entries.firstOrNull { it.seq > cursor.seq && isCountableTaskforceReply(it) } }
    }
    var pickerVisible by remember(store) { mutableStateOf(false) }
    var isNearBottom by remember(store.roomId) { mutableStateOf(true) }

    val bottomThresholdPx = with(density) { 32.dp.toPx() }
    LaunchedEffect(listState, bottomThresholdPx) {
      snapshotFlow {
        val info = listState.layoutInfo
        val last = info.visibleItemsInfo.lastOrNull()
        if (info.totalItemsCount == 0 || last == null) {
          true
        } else {
          ChatChromeGeometry.isLastRowClear(
            lastIndex = last.index,
            totalItems = info.totalItemsCount,
            lastRowEndPx = last.offset + last.size,
            viewportEndOffsetPx = info.viewportEndOffset,
            afterPaddingPx = info.afterContentPadding,
            thresholdPx = bottomThresholdPx,
          )
        }
      }.distinctUntilChanged().collect { near ->
        isNearBottom = near
      }
    }

    val boundary = boundaryAfter ?: state.cursor?.seq?.takeIf {
      state.loaded && firstUnread != null && (!anchored || (!isNearBottom && state.unread > 0))
    }
    val rows = remember(state.entries, expanded, boundary) {
      val first = boundary?.let { seq -> state.entries.firstOrNull { it.seq > seq && isCountableTaskforceReply(it) } }
      folds.rows(state.entries, expanded, first?.seq)
    }
    val header = if (state.hasMore) 1 else 0
    fun reveal(seq: Long) {
      scope.launch {
        if (store.loadThrough(seq)) target = seq
      }
    }
    LaunchedEffect(target, rows) {
      val seq = target ?: return@LaunchedEffect
      val group = folds.foldedEntryToTarget[seq]
      if (group != null && group !in expanded) {
        expanded = expanded + group
        return@LaunchedEffect
      }
      val index = rows.indexOfFirst { it.key == seq }
      if (index >= 0) {
        listState.scrollToItem(index + header)
        highlighted = seq
      }
      target = null
    }
    LaunchedEffect(highlighted) {
      if (highlighted != null) {
        delay(1200)
        highlighted = null
      }
    }
    LaunchedEffect(store, initialReadReady, state.loaded, state.entries, boundary) {
      if (!initialReadReady || !state.loaded) return@LaunchedEffect
      if (boundary != null) boundaryAfter = boundary
      val first = state.entries.firstOrNull()?.seq
      val last = state.entries.lastOrNull()?.seq
      val oldFirst = prevFirstSeq
      val oldLast = prevLastSeq
      val bottom = rows.lastIndex + header
      if (rows.isNotEmpty() && target == null) {
        when {
          !anchored -> {
            val index = rows.indexOf(TaskForceRow.Boundary)
            if (index >= 0) listState.scrollToItem(index + header)
            else listState.scrollToItem(bottom, Int.MAX_VALUE / 2)
          }
          oldFirst != null && first != null && first < oldFirst && listState.firstVisibleItemIndex == 0 -> {
            val anchor = rows.indexOfFirst { it.key == oldFirst }
            if (anchor > 0) listState.scrollToItem(anchor + header)
          }
          last != null && (oldLast == null || last > oldLast) && isNearBottom -> {
            if (reducedMotion) listState.scrollToItem(bottom, Int.MAX_VALUE / 2)
            else listState.animateScrollToItem(bottom)
          }
        }
      }
      prevFirstSeq = first
      prevLastSeq = last
      anchored = true
    }

    val activeTab = state.activeSheetTab
    val focus = LocalFocusManager.current
    LaunchedEffect(activeTab != null) {
      if (activeTab != null) {
        focus.clearFocus(force = true)
        activeCopyMenuSeq = null
      }
    }
    val underSheet = if (activeTab != null) Modifier.clearAndSetSemantics { hideFromAccessibility() }
      .focusProperties { canFocus = false } else Modifier
    // The top bar floats over the ledger and up through the status bar; the composer
    // and tray float over its lower edge (6272638ac). The ledger pads its rows clear of both.
    var topChromePx by remember { mutableIntStateOf(0) }
    var bottomChromePx by remember { mutableIntStateOf(0) }
    val topChrome = with(density) { topChromePx.toDp() }
    val bottomChrome = with(density) { bottomChromePx.toDp() }
    val readThreshold = with(density) { 24.dp.roundToPx() }
    LaunchedEffect(store, bySeq, anchored, activeTab, topChromePx, bottomChromePx, isLeaving, handlesBack) {
      if (!handlesBack || !anchored || activeTab != null || isLeaving || topChromePx == 0 || bottomChromePx == 0) return@LaunchedEffect
      withFrameNanos { }
      snapshotFlow {
        val info = listState.layoutInfo
        val top = info.viewportStartOffset + info.beforeContentPadding
        val bottom = info.viewportEndOffset - info.afterContentPadding
        info.visibleItemsInfo.mapNotNull { item ->
          val seq = item.key as? Long ?: return@mapNotNull null
          val overlap = minOf(item.offset + item.size, bottom) - maxOf(item.offset, top)
          seq.takeIf { overlap > 0 && overlap >= minOf(readThreshold, item.size / 2) &&
            bySeq[seq]?.let(::isCountableTaskforceReply) == true }
        }.maxOrNull()
      }.collect { seq -> if (seq != null) store.markVisible(seq) }
    }
    KeepLastRowClearOnResize(
      listState = listState,
      enabled = state.entries.isNotEmpty(),
      thresholdPx = with(density) { 24.dp.toPx() },
    ) {
      val lastIndex = listState.layoutInfo.totalItemsCount - 1
      if (lastIndex >= 0) listState.scrollToItem(lastIndex, Int.MAX_VALUE / 2)
    }
    val baseBodyStyle = MaterialTheme.typography.bodyMedium
    val bubbleBodyStyle = remember(baseBodyStyle) { baseBodyStyle.copy(fontSize = 16.sp, lineHeight = 24.sp) }
    Box(modifier = Modifier.fillMaxSize().then(underSheet).imePadding()) {
      BoxWithConstraints(Modifier.fillMaxSize().semantics { contentDescription = strings.logAria }) {
        val available = maxWidth - 32.dp
        val humanWidth = minOf(CHAT_MAX_BUBBLE_DP, available * 0.82f, available - 48.dp).coerceAtLeast(0.dp)
        val agentWidth = minOf(CHAT_MAX_BUBBLE_DP, available - 36.dp).coerceAtLeast(0.dp)
        when {
          state.isLoadingInitial && state.entries.isEmpty() -> {
            Box(Modifier.fillMaxSize().padding(top = topChrome, bottom = bottomChrome), contentAlignment = Alignment.Center) {
              Column(horizontalAlignment = Alignment.CenterHorizontally) {
                CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Spacer(Modifier.height(10.dp))
                Text(strings.loading, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
              }
            }
          }
          state.entries.isEmpty() -> {
            Box(
              Modifier.fillMaxSize().padding(top = topChrome, bottom = bottomChrome).padding(horizontal = 24.dp),
              contentAlignment = Alignment.Center,
            ) {
              Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(
                  text = if (state.loadError != null) strings.loadFailed else strings.empty,
                  style = MaterialTheme.typography.bodyMedium,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  textAlign = TextAlign.Center,
                )
                if (state.loadError != null) {
                  Spacer(Modifier.height(10.dp))
                  OutlinedButton(onClick = { scope.launch { store.loadInitial() } }) { Text(strings.retry) }
                }
              }
            }
          }
          else -> {
            LazyColumn(
              state = listState,
              modifier = Modifier.fillMaxSize(),
              contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = topChrome + 12.dp, bottom = bottomChrome + 8.dp),
              verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              if (state.hasMore) {
                item(key = "__load_earlier__") {
                  Box(Modifier.fillMaxWidth().padding(vertical = 4.dp), contentAlignment = Alignment.Center) {
                    OutlinedButton(
                      enabled = !state.isLoadingEarlier,
                      onClick = { scope.launch { store.loadEarlier() } },
                      shape = RoundedCornerShape(999.dp),
                      modifier = Modifier.defaultMinSize(minHeight = 44.dp),
                    ) {
                      if (state.isLoadingEarlier) {
                        CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp)
                        Spacer(Modifier.width(8.dp))
                        Text(strings.loadingEarlier, style = MaterialTheme.typography.labelMedium)
                      } else {
                        Text(strings.earlierUtterances, style = MaterialTheme.typography.labelMedium)
                      }
                    }
                  }
                }
              }
              val activePreviewTransport = attachmentTransport?.takeIf {
                !state.hidden && !state.unavailable && store.roomId == state.roomId
              }
              items(rows, key = { it.key }) { row ->
                when (row) {
                  TaskForceRow.Boundary -> NewReplyBoundary(strings.newReplies)
                  is TaskForceRow.Toggle -> {
                    val group = row.group
                    val open = group.target in expanded
                    val names = group.replies.mapNotNull { it.commodoreId }.distinct().joinToString(", ", transform = memberLabel)
                    LedgerDisclosure(strings.fold(group.replies.size, names, open), open) {
                      expanded = if (open) expanded - group.target else expanded + group.target
                    }
                  }
                  is TaskForceRow.Entry -> {
                    val entry = row.item
                    val tint = if (highlighted == entry.seq) MaterialTheme.colorScheme.primary.copy(alpha = 0.15f) else Color.Transparent
                    Box(Modifier.fillMaxWidth().background(tint, RoundedCornerShape(16.dp))) {
                      TaskForceLedgerItem(
                        entry = entry,
                        admiralState = admiralState, reducedMotion = reducedMotion,
                        bySeq = bySeq, onReveal = ::reveal,
                        memberName = { id -> membersById[id]?.name ?: memberLabel(id) },
                        roomId = state.roomId,
                        previewSessionKey = previewSessionKey,
                        attachmentTransport = activePreviewTransport,
                        attachmentStrings = attachmentStrings,
                        roomMembers = state.members,
                        avatarLooks = avatarLooks,
                        memberLabel = memberLabel,
                        formatTime = formatTime,
                        strings = strings,
                        accent = accent,
                        agentFill = agentFill,
                        agentInk = agentInk,
                        humanMaxWidth = humanWidth,
                        agentMaxWidth = agentWidth,
                        bubbleBodyStyle = bubbleBodyStyle,
                        menuExpanded = activeCopyMenuSeq == entry.seq,
                        onQuote = store::addQuote,
                        onOpenMenu = { activeCopyMenuSeq = entry.seq },
                        onDismissMenu = { if (activeCopyMenuSeq == entry.seq) activeCopyMenuSeq = null },
                        onOpenObjectiveDetail = onOpenObjectiveDetail,
                      )
                    }
                  }
                }
              }
            }
          }
        }
      }

      AnimatedVisibility(
        visible = !pickerVisible && !isNearBottom && state.entries.isNotEmpty(),
        enter = fadeIn(tween(if (reducedMotion) TaskForceMotionSpecs.REDUCED_FADE_MS else 160)),
        exit = fadeOut(tween(if (reducedMotion) TaskForceMotionSpecs.REDUCED_FADE_MS else 140)),
        modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = bottomChrome + 10.dp),
      ) {
        Surface(
          onClick = {
            val lastIdx = listState.layoutInfo.totalItemsCount - 1
            if (lastIdx >= 0) {
              scope.launch { listState.scrollToItem(lastIdx, Int.MAX_VALUE / 2) }
            }
          },
          shape = RoundedCornerShape(999.dp),
          color = MaterialTheme.colorScheme.surface,
          border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
          shadowElevation = 3.dp,
          modifier = Modifier.defaultMinSize(minHeight = 40.dp).semantics { contentDescription = strings.jumpLatestAria },
        ) {
          Row(Modifier.padding(horizontal = 14.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.KeyboardArrowDown, null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.onSurface)
            Spacer(Modifier.width(4.dp))
            Text(strings.jumpLatest, style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium), color = MaterialTheme.colorScheme.onSurface)
          }
        }
      }

      Column(
        modifier = Modifier
          .align(Alignment.TopCenter)
          .fillMaxWidth()
          .onSizeChanged { topChromePx = it.height }
          .chatTopFade(pageColor)
          .statusBarsPadding(),
      ) {
        TaskForceTopBar(
          roomName = roomName,
          memberIds = state.members,
          judgingIds = if (room?.chainPaused == true) emptySet() else state.judging.toSet(),
          avatarLooks = avatarLooks,
          memberLabel = memberLabel,
          isSplitLayout = isSplitLayout,
          strings = strings,
          onBack = handleBack,
          onOpenMenu = onOpenMenu,
          onOpenMembers = { store.openSheet(TaskForceSheetTab.MEMBERS) },
          onOpenOverview = { store.openSheet(TaskForceSheetTab.OVERVIEW) },
        )
      }

      Column(
        modifier = Modifier
          .align(Alignment.BottomCenter)
          .fillMaxWidth()
          .onSizeChanged { bottomChromePx = it.height }
          .chatDockFade(pageColor)
          .navigationBarsPadding(),
      ) {
        val candidates = state.members.map { id ->
          ReferenceCandidate(id, membersById[id]?.name?.takeIf(String::isNotBlank) ?: memberLabel(id), memberLabel(id))
        }
        TaskForceComposer(
          state = state, store = store, accent = accent, avatarLooks = avatarLooks,
          onPickerVisibility = { pickerVisible = it },
          candidates = candidates, memberLabel = memberLabel, strings = strings,
          onJumpUnread = { scope.launch { store.loadFirstUnread()?.let { target = it } } },
          onRetryLoad = { scope.launch { store.loadInitial() } },
          onSend = { scope.launch { store.send(candidates.associate { it.id to it.name }) } },
          editors = editors,
          attachmentComposer = attachmentComposer,
          attachmentStrings = attachmentStrings,
          onLaunchPicker = onLaunchHoistedPicker?.let { launcher ->
            { source ->
              val launched = launcher(state.roomId, attachmentComposer.remainingSlots, source)
              if (!launched) {
                attachmentComposer.reportError(attachmentStrings.pickerUnavailableMessage)
              }
            }
          },
        )
      }

      if (activeCopyMenuSeq != null) {
        Box(
          modifier = Modifier
            .fillMaxSize()
            .clickable(
              interactionSource = remember { MutableInteractionSource() },
              indication = null,
              onClick = { activeCopyMenuSeq = null },
            ),
        )
      }
    }

    // Stay inside the roster's protected window. A dialog steals focus and revokes the lease.
    if (room != null) {
      val fade = if (reducedMotion) TaskForceMotionSpecs.REDUCED_FADE_MS else 160
      AnimatedVisibility(visible = activeTab != null, enter = fadeIn(tween(fade)), exit = fadeOut(tween(fade))) {
        var lastTab by remember { mutableStateOf(activeTab ?: TaskForceSheetTab.OVERVIEW) }
        if (activeTab != null) SideEffect { lastTab = activeTab }
        val slide = if (reducedMotion) Modifier else Modifier.animateEnterExit(
          enter = slideInVertically(tween(210, easing = TaskForceMotionSpecs.EnterEasing)) { it },
          exit = slideOutVertically(tween(160, easing = TaskForceMotionSpecs.ExitEasing)) { it },
        )
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
          Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.scrim.copy(alpha = 0.36f))
            .clickable(onClickLabel = strings.dismiss, onClick = store::closeSheet))
          Surface(
            modifier = Modifier.statusBarsPadding().widthIn(max = 640.dp).fillMaxWidth().then(slide),
            shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
          ) {
            TaskForceDetailsSheetContent(
              room = room,
              judgingIds = if (room?.chainPaused == true) emptySet() else state.judging.toSet(),
              hasMore = state.hasMore,
              isLoadingEarlier = state.isLoadingEarlier,
              activeTab = activeTab ?: lastTab,
              avatarLooks = avatarLooks,
              memberLabel = memberLabel,
              strings = strings,
              onSelectTab = store::openSheet,
              onClose = store::closeSheet,
              onLoadEarlier = { store.closeSheet(); scope.launch { store.loadEarlier() } },
              onOpenCommodore = { id -> store.closeSheet(); onOpenCommodore(id) },
            )
          }
        }
      }
    }
    editors.Overlay(attachmentComposer, attachmentStrings, state.quotes, store::setQuotes)
  }
}

@Composable
private fun UnavailableRoomView(
  strings: TaskForceStrings,
  isSplitLayout: Boolean,
  onBack: () -> Unit,
  onOpenMenu: () -> Unit,
) {
  Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
      if (isSplitLayout) {
        HomeFloatingMenuButton(onClick = onOpenMenu, contentDescriptionText = strings.menuAria)
      } else {
        HomeFloatingBackButton(onClick = onBack, contentDescriptionText = strings.backAria)
      }
    }
    Box(Modifier.weight(1f).fillMaxWidth().padding(horizontal = 24.dp), contentAlignment = Alignment.Center) {
      Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(strings.roomUnavailableTitle, style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold), textAlign = TextAlign.Center)
        Text(strings.roomUnavailableBody, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
        if (!isSplitLayout) {
          Spacer(Modifier.height(8.dp))
          OutlinedButton(onClick = onBack) { Text(strings.backAria) }
        }
      }
    }
  }
}

@Composable
private fun TaskForceTopBar(
  roomName: String,
  memberIds: List<String>,
  judgingIds: Set<String>,
  avatarLooks: Map<String, AvatarLook>,
  memberLabel: (String) -> String,
  isSplitLayout: Boolean,
  strings: TaskForceStrings,
  onBack: () -> Unit,
  onOpenMenu: () -> Unit,
  onOpenMembers: () -> Unit,
  onOpenOverview: () -> Unit,
) {
  val palette = rememberHomePalette()
  val countText = memberIds.takeIf { it.isNotEmpty() }?.let { strings.memberCount(it.size) }
  val portraitAria = listOfNotNull(roomName, countText, strings.members).joinToString(", ")

  Box(
    modifier = Modifier
      .fillMaxWidth()
      .windowInsetsPadding(
        WindowInsets.navigationBars
          .union(WindowInsets.displayCutout)
          .only(WindowInsetsSides.Horizontal),
      )
      .padding(horizontal = 16.dp, vertical = 10.dp),
    contentAlignment = Alignment.TopCenter,
  ) {
    if (isSplitLayout) {
      HomeFloatingMenuButton(
        onClick = onOpenMenu,
        contentDescriptionText = strings.menuAria,
        modifier = Modifier.align(Alignment.TopStart),
      )
    } else {
      HomeFloatingBackButton(
        onClick = onBack,
        contentDescriptionText = strings.backAria,
        modifier = Modifier.align(Alignment.TopStart),
      )
    }

    HomeCircularIconButton(
      onClick = onOpenOverview,
      contentDescriptionText = strings.detailsAria,
      modifier = Modifier.align(Alignment.TopEnd),
    ) {
      Icon(
        imageVector = Icons.Outlined.Info,
        contentDescription = null,
        tint = palette.primaryText,
        modifier = Modifier.size(20.dp),
      )
    }

    Column(
      modifier = Modifier
        .padding(horizontal = 54.dp)
        .clip(RoundedCornerShape(16.dp))
        .semantics { contentDescription = portraitAria }
        .clickable(role = Role.Button, onClick = onOpenMembers),
      horizontalAlignment = Alignment.CenterHorizontally,
    ) {
      TaskForceAvatarCluster(memberIds, avatarLooks, memberLabel, judgingIds, size = 44.dp)
      Spacer(Modifier.height(4.dp))
      Surface(
        shape = CircleShape,
        color = palette.floatingSurface,
        border = BorderStroke(1.dp, palette.hairline),
        shadowElevation = if (palette.isDark) 0.dp else 1.dp,
      ) {
        Row(
          modifier = Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
          Text(
            text = roomName,
            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
            color = palette.primaryText,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
          )
          if (countText != null) {
            Text(
              text = "· $countText",
              style = MaterialTheme.typography.labelMedium,
              color = palette.mutedText,
              maxLines = 1,
            )
          }
          Icon(
            imageVector = Icons.Rounded.ChevronRight,
            contentDescription = null,
            tint = palette.mutedText,
            modifier = Modifier.size(16.dp),
          )
        }
      }
    }
  }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun TaskForceLedgerItem(
  entry: TaskForceEntry,
  admiralState: AdmiralState?,
  reducedMotion: Boolean,
  bySeq: Map<Long, TaskForceEntry>,
  onReveal: (Long) -> Unit,
  memberName: (String) -> String,
  roomId: String,
  previewSessionKey: String,
  attachmentTransport: com.dotobokuri.fleet.nativeapp.attachments.AttachmentTransport?,
  attachmentStrings: com.dotobokuri.fleet.nativeapp.attachments.AttachmentStrings,
  roomMembers: List<String>,
  avatarLooks: Map<String, AvatarLook>,
  memberLabel: (String) -> String,
  formatTime: (Long) -> String,
  strings: TaskForceStrings,
  accent: ConversationAccent,
  agentFill: Color,
  agentInk: Color,
  humanMaxWidth: Dp,
  agentMaxWidth: Dp,
  bubbleBodyStyle: TextStyle,
  menuExpanded: Boolean,
  onOpenMenu: () -> Unit,
  onQuote: (ConversationQuote) -> Unit,
  onDismissMenu: () -> Unit,
  onOpenObjectiveDetail: (String, String) -> Unit,
) {
  val palette = rememberHomePalette()
  val clipboard = LocalClipboardManager.current
  val previewTargets = remember(roomId, previewSessionKey, entry.seq, entry.images) {
    entry.images.map { img ->
      com.dotobokuri.fleet.nativeapp.attachments.AttachmentPreviewTarget.TaskForce(
        taskforceId = roomId,
        seq = entry.seq,
        attachmentId = img.id,
        sessionKey = previewSessionKey,
      )
    }
  }
  when (entry.kind) {
    "system" -> {
      if (entry.code == "topic-changed") {
        TopicChange(entry, strings)
        return
      }
      val isWarn = entry.code == "chain-paused"
      Box(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp), contentAlignment = Alignment.Center) {
        Text(
          text = formatSystemEntryText(entry, memberLabel, strings),
          style = MaterialTheme.typography.labelSmall,
          color = if (isWarn) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
          textAlign = TextAlign.Center,
        )
      }
    }
    "person" -> {
      val (body, quotes) = remember(entry.text) { ConversationQuoteCodec.split(entry.text) }
      val hasCopy = body.isNotBlank()
      Column(Modifier.fillMaxWidth().padding(top = 4.dp), horizontalAlignment = Alignment.End) {
        Box {
          Surface(
            shape = chatBubbleShape(LocalFleetDarkTheme.current),
            color = accent.bubble,
            modifier = Modifier
              .widthIn(max = humanMaxWidth)
              .let {
                if (hasCopy) it.combinedClickable(onClick = {}, onLongClick = onOpenMenu) else it
              },
          ) {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 11.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
              entry.supersedes?.let { LedgerReference(it, bySeq, true, strings, accent.ink, onReveal) }
              if (body.isNotBlank()) PersonMessage(entry.copy(text = body), memberName, avatarLooks, bubbleBodyStyle, accent.ink)
              SentQuotes(quotes, strings.isKorean)
              if (previewTargets.isNotEmpty()) {
                com.dotobokuri.fleet.nativeapp.attachments.AttachmentMessageStrip(
                  targets = previewTargets,
                  transport = attachmentTransport,
                  strings = attachmentStrings,
                )
              }
            }
          }
          if (hasCopy) {
            // Keep focus on the protected roster window so opening the menu never revokes the room lease.
            DropdownMenu(
              expanded = menuExpanded,
              onDismissRequest = onDismissMenu,
              properties = PopupProperties(focusable = false),
            ) {
              DropdownMenuItem(
                text = { Text(if (strings.isKorean) "인용하기" else "Quote") },
                onClick = {
                  onDismissMenu()
                  onQuote(ConversationQuote(excerpt = body, sourceLabel = if (strings.isKorean) "나" else "You"))
                },
              )
              DropdownMenuItem(
                text = { Text(strings.copyAction) },
                leadingIcon = { Icon(Icons.Outlined.ContentCopy, null, Modifier.size(18.dp)) },
                onClick = {
                  onDismissMenu()
                  clipboard.setText(AnnotatedString(body))
                },
              )
            }
          }
        }
        formatTime(entry.at).takeIf { it.isNotBlank() }?.let { ts ->
          Spacer(Modifier.height(3.dp))
          Text(ts, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(end = 6.dp))
        }
      }
    }
    else -> {
      val speakerId = entry.commodoreId
      val admiral = entry.kind == "admiral"
      val amber = if (LocalFleetDarkTheme.current) Color(0xFFFFCD72) else Color(0xFF925500)
      val speakerName = if (admiral) strings.admiral else speakerId?.let(memberLabel) ?: strings.commodoreFallback
      val initial = speakerName.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "C"
      val showRecipients = if (admiral) entry.mentions.isNotEmpty() &&
        (roomMembers.isEmpty() || entry.mentions.size < roomMembers.size)
      else speakerId != null && shouldShowCommodoreRecipients(speakerId, entry.mentions, roomMembers)
      val maxCommodoreBubbleWidth = if (speakerId != null) (agentMaxWidth - 36.dp).coerceAtLeast(160.dp) else agentMaxWidth

      Row(Modifier.fillMaxWidth().padding(top = 4.dp), verticalAlignment = Alignment.Top) {
        if (admiral) {
          AdmiralAvatarView(
            style = admiralState?.style ?: AdmiralStyle.DEFAULT,
            state = admiralState?.status ?: "idle",
            activity = admiralState?.activityStep,
            attentionTone = admiralState?.attentionTone ?: "warn",
            sizeDp = 28.dp, reducedMotion = reducedMotion,
          )
          Spacer(Modifier.width(8.dp))
        } else if (speakerId != null) {
          MongleAvatarView(speakerId, avatarLooks, null, null, initial, size = 28.dp)
          Spacer(Modifier.width(8.dp))
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
          Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
              speakerName,
              style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
              color = if (admiral) amber else palette.primaryText,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
            formatTime(entry.at).takeIf { it.isNotBlank() }?.let { ts ->
              Text(ts, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
          }
          val sessionEntries = LocalCommodoreSessionEntries.current
          if (entry.text.isNotBlank() || showRecipients || replySourceSeq(entry) != null) {
            val imageLoader = attachmentTransport as? MarkdownImageLoader
            // Desktop taskforce: only a speaker who is a member of this room, resolved against that speaker's own
            // live Theaters — never another participant's or a first Theater.
            val chatFileLinks = LocalChatFileLinks.current
            val openFile = if (speakerId != null && speakerId in roomMembers && attachmentTransport != null) {
              chatFileLinks?.openerFor(speakerId)
            } else null
            val openUiPorts = remember(speakerId, sessionEntries, entry.actions, onOpenObjectiveDetail, imageLoader, openFile != null, chatFileLinks) {
              if (speakerId == null) {
                OpenUiPorts(imageLoader = imageLoader)
              } else {
                val nav = CommodoreOpenUiNavigator(
                  ownsObjective = { objectiveId ->
                    sessionEntries?.ownsObjective?.invoke(speakerId, objectiveId) == true ||
                      entry.actions.any { it.objectiveId.equals(objectiveId, ignoreCase = true) }
                  },
                  listsCommodore = { false },
                  openObjective = { objectiveId -> onOpenObjectiveDetail(speakerId, objectiveId) },
                  openCommodore = null,
                )
                OpenUiPorts(
                  canOpen = nav::canOpen,
                  open = nav::open,
                  resolveObjective = { objectiveId ->
                    sessionEntries?.resolveObjective?.invoke(speakerId, objectiveId)
                      ?: entry.actions.firstOrNull { it.objectiveId.equals(objectiveId, ignoreCase = true) }
                        ?.title?.takeIf { it.isNotBlank() }?.let { ObjectiveLinkPreview(title = it) }
                  },
                  imageLoader = imageLoader,
                  openFile = openFile,
                )
              }
            }
            Box {
              Surface(
                shape = chatBubbleShape(LocalFleetDarkTheme.current),
                color = agentFill,
                modifier = Modifier
                  .widthIn(max = maxCommodoreBubbleWidth)
                  .combinedClickable(onClick = {}, onLongClick = onOpenMenu),
              ) {
                CompositionLocalProvider(LocalContentColor provides agentInk) {
                  Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
                    replySourceSeq(entry)?.let { LedgerReference(it, bySeq, false, strings, agentInk, onReveal) }
                    if (entry.text.isNotBlank()) OpenUiMessageBody(
                      raw = entry.text,
                      streaming = false,
                      ports = openUiPorts,
                    ) { segment ->
                      MarkdownBody(
                        text = segment,
                        style = bubbleBodyStyle,
                        color = agentInk,
                      )
                    }
                    if (showRecipients) RecipientFooter(entry.mentions, memberLabel, avatarLooks, agentInk)
                  }
                }
              }
              DropdownMenu(
                expanded = menuExpanded,
                onDismissRequest = onDismissMenu,
                properties = PopupProperties(focusable = false),
              ) {
                if (entry.text.isNotBlank()) DropdownMenuItem(
                  text = { Text(if (strings.isKorean) "인용하기" else "Quote") },
                  onClick = {
                    onDismissMenu()
                    onQuote(ConversationQuote(excerpt = entry.text, sourceLabel = speakerName))
                  },
                )
                DropdownMenuItem(
                  text = { Text(strings.copyAction) },
                  leadingIcon = { Icon(Icons.Outlined.ContentCopy, null, Modifier.size(18.dp)) },
                  onClick = {
                    onDismissMenu()
                    clipboard.setText(AnnotatedString(entry.text))
                  },
                )
              }
            }
          }
          if (previewTargets.isNotEmpty()) {
            com.dotobokuri.fleet.nativeapp.attachments.AttachmentMessageStrip(
              targets = previewTargets,
              transport = attachmentTransport,
              strings = attachmentStrings,
            )
          }
          if (entry.actions.isNotEmpty() && speakerId != null) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
              entry.actions.forEach { action ->
                val resolvedMode = sessionEntries?.resolveObjective?.invoke(speakerId, action.objectiveId)?.executionMode
                val isSwarm = com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
                  objectiveId = action.objectiveId,
                  knownMode = resolvedMode,
                )
                Surface(
                  shape = RoundedCornerShape(12.dp),
                  color = palette.floatingSurface,
                  border = BorderStroke(1.dp, palette.hairline),
                  modifier = Modifier.clickable(role = Role.Button) { onOpenObjectiveDetail(speakerId, action.objectiveId) },
                ) {
                  Row(Modifier.padding(horizontal = 12.dp, vertical = 7.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    com.dotobokuri.fleet.nativeapp.objectives.SwarmTitleText(
                      title = action.title.ifBlank { action.objectiveId },
                      isSwarm = isSwarm,
                      style = MaterialTheme.typography.labelMedium,
                      color = palette.primaryText,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                      modifier = Modifier.weight(1f, fill = false),
                    )
                    Text(strings.openObjective, style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold), color = MaterialTheme.colorScheme.primary)
                  }
                }
              }
            }
          }

        }
      }
    }
  }
}

@Composable
internal fun ComposerNoticeBanner(message: String, actionLabel: String, onAction: () -> Unit) {
  Surface(shape = RoundedCornerShape(10.dp), color = MaterialTheme.colorScheme.errorContainer, modifier = Modifier.fillMaxWidth()) {
    Row(Modifier.padding(horizontal = 10.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      Icon(Icons.Outlined.ErrorOutline, contentDescription = null, tint = MaterialTheme.colorScheme.onErrorContainer, modifier = Modifier.size(16.dp))
      Text(message, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onErrorContainer, modifier = Modifier.weight(1f))
      TextButton(onClick = onAction) {
        Text(actionLabel, style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold), color = MaterialTheme.colorScheme.onErrorContainer)
      }
    }
  }
}

@Composable
private fun TaskForceDetailsSheetContent(
  room: TaskForceSummary,
  judgingIds: Set<String>,
  hasMore: Boolean,
  isLoadingEarlier: Boolean,
  activeTab: TaskForceSheetTab,
  avatarLooks: Map<String, AvatarLook>,
  memberLabel: (String) -> String,
  strings: TaskForceStrings,
  onSelectTab: (TaskForceSheetTab) -> Unit,
  onClose: () -> Unit,
  onLoadEarlier: () -> Unit,
  onOpenCommodore: (String) -> Unit,
) {
  Column(Modifier.fillMaxWidth().navigationBarsPadding().verticalScroll(rememberScrollState())
    .padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
    Row(verticalAlignment = Alignment.CenterVertically) {
      Text(room.name, modifier = Modifier.weight(1f), style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold))
      IconButton(onClick = onClose) { Icon(Icons.Outlined.Close, contentDescription = strings.dismiss) }
    }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      SheetTabChip(strings.overview, activeTab == TaskForceSheetTab.OVERVIEW, { onSelectTab(TaskForceSheetTab.OVERVIEW) }, Modifier.weight(1f))
      SheetTabChip("${strings.members} (${room.members.size})", activeTab == TaskForceSheetTab.MEMBERS, { onSelectTab(TaskForceSheetTab.MEMBERS) }, Modifier.weight(1f))
    }
    when (activeTab) {
      TaskForceSheetTab.OVERVIEW -> {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
          Text(strings.topic, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
          Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceVariant, modifier = Modifier.fillMaxWidth()) {
            Text(room.topic.ifBlank { strings.noTopic }, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(12.dp))
          }
          if (hasMore) {
            TextButton(enabled = !isLoadingEarlier, onClick = onLoadEarlier) {
              Text(if (isLoadingEarlier) strings.loadingEarlier else strings.earlierUtterances)
            }
          }
        }
      }
      TaskForceSheetTab.MEMBERS -> {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
          room.members.forEach { memberId ->
            val label = memberLabel(memberId)
            val initial = label.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "C"
            Row(
              modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable(role = Role.Button) { onOpenCommodore(memberId) }.padding(8.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              MongleAvatarView(memberId, avatarLooks, if (memberId in judgingIds) "turn" else null, null, initial, size = 30.dp)
              Spacer(Modifier.width(10.dp))
              Text(label, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium), modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
          }
        }
      }
    }
    Spacer(Modifier.height(12.dp))
  }
}

@Composable
private fun SheetTabChip(label: String, selected: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {
  Surface(
    shape = RoundedCornerShape(10.dp),
    color = if (selected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceVariant,
    modifier = modifier.clickable(role = Role.Tab, onClick = onClick),
  ) {
    Text(
      text = label,
      style = MaterialTheme.typography.labelMedium.copy(fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal),
      color = if (selected) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurfaceVariant,
      textAlign = TextAlign.Center,
      modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
    )
  }
}
