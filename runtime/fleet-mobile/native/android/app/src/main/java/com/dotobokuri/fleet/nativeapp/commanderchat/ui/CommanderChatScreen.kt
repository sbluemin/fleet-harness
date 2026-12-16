package com.dotobokuri.fleet.nativeapp.commanderchat.ui

import android.content.Context
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Easing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Group
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.Menu
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderChatController
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderOpenUiNavigator
import com.dotobokuri.fleet.nativeapp.commanderchat.commanderOpenUiActionsEnabled
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderChatUiState
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderParticipantActivity
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderParticipantLifecycle
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderParticipantState
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderReadingAnchor
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderSpeaker
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderSpeakerKind
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderTimelineEntry
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderTimelineFilter
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem
import com.dotobokuri.fleet.nativeapp.openui.MarkdownBody
import com.dotobokuri.fleet.nativeapp.openui.OpenUiMessageBody
import com.dotobokuri.fleet.nativeapp.openui.OpenUiPorts
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme
import com.dotobokuri.fleet.nativeapp.ui.home.ChatChromeGeometry
import com.dotobokuri.fleet.nativeapp.ui.home.chatDockFade
import com.dotobokuri.fleet.nativeapp.ui.home.chatPageColor
import com.dotobokuri.fleet.nativeapp.ui.home.chatTopFade
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.exp
import kotlin.math.roundToInt

private const val SENT_BUBBLE_MS = 470
private const val REDUCED_FADE_MS = 60
private const val TRUNCATED_HEADER_KEY = "__commander_truncated__"
private val BubbleShape = RoundedCornerShape(22.dp)
private val BOTTOM_PIN_DP = 32.dp
private val MAX_BUBBLE_DP = 680.dp

private val SentBubbleEasing = Easing { t ->
  val u = 9.0 * t.coerceIn(0f, 1f).toDouble()
  ((1.0 - (1.0 + u) * exp(-u)) / (1.0 - 10.0 * exp(-9.0))).toFloat()
}

private data class CommanderAccent(
  val bubble: Color,
  val button: Color,
  val ink: Color = Color(0xFF10141B),
  val icon: Color = Color(0xFF1A2029),
)

private fun commanderAccent(tone: String?, dark: Boolean): CommanderAccent = when (tone) {
  "crimson" -> CommanderAccent(Color(0xFFA57878), Color(0xFFE9A29C))
  "amber" -> CommanderAccent(Color(0xFFA78D71), Color(0xFFEDC291))
  "moss" -> CommanderAccent(Color(0xFF7B977C), Color(0xFFABD1A3))
  "teal" -> CommanderAccent(Color(0xFF689898), Color(0xFF8ED3CE))
  "cerulean" -> CommanderAccent(Color(0xFF688FA9), Color(0xFF8EC6E7))
  "indigo" -> CommanderAccent(Color(0xFF7C83A9), Color(0xFFACB3E8))
  "plum" -> CommanderAccent(Color(0xFF9680A2), Color(0xFFD2AFDD))
  "rose" -> CommanderAccent(Color(0xFFA47F94), Color(0xFFE7AEC8))
  else -> {
    val fill = if (dark) Color(0xFFF5F5F5) else Color(0xFF1C1C1C)
    val ink = if (dark) Color(0xFF282828) else Color.White
    CommanderAccent(fill, fill, ink, ink)
  }
}

private val SpeakerMarkColors = listOf(
  Color(0xFF6B5CE7),
  Color(0xFF2B8A92),
  Color(0xFFC27834),
  Color(0xFF4F8A5B),
  Color(0xFFA95A7A),
  Color(0xFF4C72B0),
)

private fun speakerMarkColor(toneIndex: Int?): Color {
  val idx = ((toneIndex ?: 0) % SpeakerMarkColors.size + SpeakerMarkColors.size) % SpeakerMarkColors.size
  return SpeakerMarkColors[idx]
}

/**
 * Root Compose screen for an Objective's Commander conversation, collapsible mission graph dock,
 * and recipient-aware group composer. Separate from the read-only objective info panel (`onDetail(null)`).
 *
 * All sensitive body/draft state lives strictly in process memory (`CommanderChatMemoryStore` / plain `remember`)
 * and is never written to `rememberSaveable` or `Bundle`.
 */
@Composable
fun CommanderChatScreen(
  controller: CommanderChatController,
  objective: ObjectiveItem,
  onBack: () -> Unit,
  onDetail: (String?) -> Unit,
  modifier: Modifier = Modifier,
  avatarLooks: Map<String, AvatarLook> = emptyMap(),
  tone: String? = null,
  onOpenCommanders: (() -> Unit)? = null,
  onBoardAction: ((CommanderBoardActionKind) -> Unit)? = null,
  returnedMissionId: String? = null,
  onConsumedReturnedMission: (() -> Unit)? = null,
  onArchiveRecord: (() -> Unit)? = null,
  attachmentTransport: com.dotobokuri.fleet.nativeapp.attachments.AttachmentTransport? = null,
) {
  val uiState by controller.uiState.collectAsState()

  // Key the entire body by (rootScope, sessionKey) so account/console/objective/login switches
  // immediately discard all local UI state and never leak previous content.
  key(uiState.rootScope, uiState.sessionKey) {
    CommanderChatBody(
      controller = controller,
      uiState = uiState,
      objective = objective,
      onBack = onBack,
      onDetail = onDetail,
      avatarLooks = avatarLooks,
      tone = tone,
      onOpenCommanders = onOpenCommanders,
      onBoardAction = onBoardAction,
      returnedMissionId = returnedMissionId,
      onConsumedReturnedMission = onConsumedReturnedMission,
      onArchiveRecord = onArchiveRecord,
      attachmentTransport = attachmentTransport,
      modifier = modifier,
    )
  }
}

@Composable
private fun CommanderChatBody(
  controller: CommanderChatController,
  uiState: CommanderChatUiState,
  objective: ObjectiveItem,
  onBack: () -> Unit,
  onDetail: (String?) -> Unit,
  avatarLooks: Map<String, AvatarLook>,
  tone: String?,
  onOpenCommanders: (() -> Unit)?,
  onBoardAction: ((CommanderBoardActionKind) -> Unit)?,
  returnedMissionId: String?,
  onConsumedReturnedMission: (() -> Unit)?,
  onArchiveRecord: (() -> Unit)? = null,
  attachmentTransport: com.dotobokuri.fleet.nativeapp.attachments.AttachmentTransport? = null,
  modifier: Modifier,
) {
  val context = LocalContext.current
  val configuration = LocalConfiguration.current
  val density = LocalDensity.current
  val isDark = LocalFleetDarkTheme.current
  val accent = remember(tone, isDark) { commanderAccent(tone, isDark) }
  val reducedMotion = remember(context) { isReducedMotionEnabled(context) }
  val locale = com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale()
  val strings = remember(locale) { CommanderChatStrings.forLocale(locale) }
  val timeFormat = remember(locale) { SimpleDateFormat("HH:mm", locale) }
  val coroutineScope = rememberCoroutineScope()
  val attachmentStrings = remember(locale) { com.dotobokuri.fleet.nativeapp.attachments.AttachmentStrings(locale) }
  val attachmentComposer = remember(uiState.rootScope, uiState.sessionKey, attachmentTransport, locale) {
    attachmentTransport?.let { transport ->
      com.dotobokuri.fleet.nativeapp.attachments.AttachmentComposerState(
        scope = coroutineScope,
        transport = transport,
        strings = attachmentStrings,
      )
    }
  }
  var isPreparingAttachments by remember(uiState.rootScope, uiState.sessionKey) { mutableStateOf(false) }
  androidx.compose.runtime.DisposableEffect(uiState.rootScope, uiState.sessionKey, attachmentComposer) {
    onDispose {
      isPreparingAttachments = false
      attachmentComposer?.discardAll()
    }
  }

  // Local overlay state (plain remember only; never rememberSaveable).
  var recipientPickerOpen by remember(uiState.activeScope) { mutableStateOf(false) }
  var selectedDelegation by remember(uiState.activeScope) {
    mutableStateOf<CommanderTimelineEntry.Delegation?>(null)
  }

  val inMemberLedger = uiState.filter is CommanderTimelineFilter.Participant

  val handleBack: () -> Unit = {
    when (
      resolveCommanderBackAction(
        hasTopOverlay = selectedDelegation != null || recipientPickerOpen,
        inMemberLedger = inMemberLedger,
      )
    ) {
      CommanderBackAction.CLOSE_TOP_OVERLAY -> {
        if (selectedDelegation != null) selectedDelegation = null
        else recipientPickerOpen = false
      }
      CommanderBackAction.RETURN_TO_GROUP_ROOT -> {
        controller.selectFilter(CommanderTimelineFilter.All)
      }
      CommanderBackAction.EXIT_SCREEN -> {
        onBack()
      }
    }
  }

  BackHandler(enabled = true, onBack = handleBack)

  // Draft TextFieldValue kept strictly in Compose memory (never Bundle / rememberSaveable).
  // Preserves active Korean 2-beolsik IME composition while syncing scope switches and post-send clears,
  // and guards against stale recomposition frames reverting newer keystrokes.
  var textFieldValue by remember(uiState.activeScope) {
    val live = controller.uiState.value
    val initial = if (live.activeScope == uiState.activeScope) live.draftText else uiState.draftText
    mutableStateOf(TextFieldValue(initial, TextRange(initial.length)))
  }
  var localDraftGen by remember(uiState.activeScope) {
    val live = controller.uiState.value
    val initialGen = if (live.activeScope == uiState.activeScope) live.draftEditGeneration else uiState.draftEditGeneration
    mutableStateOf(initialGen)
  }
  LaunchedEffect(uiState.activeScope, uiState.draftEditGeneration, uiState.draftText) {
    val live = controller.uiState.value
    if (live.activeScope != uiState.activeScope) return@LaunchedEffect
    if (live.draftEditGeneration != uiState.draftEditGeneration || live.draftText != uiState.draftText) {
      return@LaunchedEffect
    }
    if (live.draftEditGeneration <= localDraftGen) return@LaunchedEffect
    if (textFieldValue.composition != null) return@LaunchedEffect
    localDraftGen = live.draftEditGeneration
    if (textFieldValue.text != live.draftText) {
      textFieldValue = TextFieldValue(live.draftText, TextRange(live.draftText.length))
    }
  }

  // Per-scope reading anchor & LazyListState (plain remember, never Bundle/rememberSaveable,
  // so objective/account switches never inherit stale saved scroll state).
  val listState = remember(uiState.activeScope) { LazyListState() }
  val initialAnchor = remember(uiState.activeScope) { controller.loadReadingAnchor(uiState.activeScope) }
  var anchorRestored by remember(uiState.activeScope) { mutableStateOf(false) }
  var isNearBottom by remember(uiState.activeScope) { mutableStateOf(initialAnchor.pinnedToBottom) }
  var unreadCount by remember(uiState.activeScope) { mutableIntStateOf(0) }
  var lastEntryCount by remember(uiState.activeScope) { mutableIntStateOf(0) }

  val objectiveMatches = objective.id == uiState.rootObjectiveId
  val entries = if (uiState.isRevoked || !objectiveMatches) emptyList() else uiState.visibleEntries
  val headerOffset = if (uiState.truncated && entries.isNotEmpty()) 1 else 0
  val lastListIndex = (entries.size - 1 + headerOffset).coerceAtLeast(0)

  // Restore saved signed reading anchor once entries load for the matching objective.
  LaunchedEffect(
    uiState.activeScope,
    objectiveMatches,
    entries.size,
    uiState.truncated,
    uiState.isLoading,
    uiState.loadError,
    density.density,
  ) {
    if (anchorRestored || !objectiveMatches || uiState.isLoading || uiState.loadError != null || entries.isEmpty()) {
      return@LaunchedEffect
    }
    val anchor = controller.loadReadingAnchor(uiState.activeScope)
    if (anchor.pinnedToBottom || anchor.anchorKey == null) {
      scrollToTrueBottom(listState, lastListIndex)
      isNearBottom = true
    } else {
      val idx = entries.indexOfFirst { it.id == anchor.anchorKey }
      if (idx >= 0) {
        val signedOffsetPx = (anchor.offsetDp * density.density).roundToInt()
        listState.scrollToItem(idx + headerOffset, signedOffsetPx)
        isNearBottom = false
      } else {
        scrollToTrueBottom(listState, lastListIndex)
        isNearBottom = true
      }
    }
    lastEntryCount = entries.size
    anchorRestored = true
  }

  // Re-pin to true bottom when the area clear of header and dock resizes (IME, fold, rotation, dock growth) while pinned.
  val latestEntryCount by rememberUpdatedState(entries.size)
  val latestLastIndex by rememberUpdatedState(lastListIndex)
  val latestEntries by rememberUpdatedState(entries)
  var lastViewportHeight by remember(uiState.activeScope) { mutableIntStateOf(0) }
  LaunchedEffect(listState, uiState.activeScope) {
    snapshotFlow {
      val layout = listState.layoutInfo
      ChatChromeGeometry.clearViewportPx(layout.viewportSize.height, layout.beforeContentPadding, layout.afterContentPadding)
    }
      .distinctUntilChanged()
      .collect { height ->
        if (height > 0 && lastViewportHeight > 0 && height != lastViewportHeight && anchorRestored && isNearBottom && latestEntryCount > 0) {
          scrollToTrueBottom(listState, latestLastIndex)
        }
        if (height > 0) lastViewportHeight = height
      }
  }

  // Persist signed reading anchor as the user scrolls (skipping header rows and stale frames).
  val bottomThresholdPx = with(density) { BOTTOM_PIN_DP.toPx() }
  LaunchedEffect(listState, uiState.activeScope, objectiveMatches, density.density, bottomThresholdPx) {
    snapshotFlow {
      val layout = listState.layoutInfo
      val visible = layout.visibleItemsInfo
      if (!anchorRestored || !objectiveMatches || uiState.isLoading || uiState.isRevoked || uiState.loadError != null || layout.totalItemsCount == 0 || visible.isEmpty()) {
        null
      } else {
        val last = visible.last()
        val nearBottom = ChatChromeGeometry.isLastRowClear(
          lastIndex = last.index,
          totalItems = layout.totalItemsCount,
          lastRowEndPx = last.offset + last.size,
          viewportEndOffsetPx = layout.viewportEndOffset,
          afterPaddingPx = layout.afterContentPadding,
          thresholdPx = bottomThresholdPx,
        )
        val first = visible.firstOrNull { it.contentType != "truncated" && it.key != TRUNCATED_HEADER_KEY }
        val firstKey = first?.key as? String
        val offsetDp = first?.let { -it.offset / density.density } ?: 0f
        Triple(nearBottom, firstKey, offsetDp)
      }
    }.distinctUntilChanged().collect { snap ->
      if (snap == null) return@collect
      val (nearBottom, firstKey, offsetDp) = snap
      if (isNearBottom && !nearBottom && !listState.isScrollInProgress) return@collect
      if (!nearBottom && (firstKey == null || latestEntries.none { it.id == firstKey })) return@collect
      isNearBottom = nearBottom
      if (nearBottom) unreadCount = 0
      val next = if (nearBottom) CommanderReadingAnchor.Bottom else CommanderReadingAnchor(firstKey, offsetDp, false)
      controller.saveReadingAnchor(next, uiState.activeScope)
    }
  }

  // Follow new messages when pinned; otherwise increment unread badge.
  LaunchedEffect(entries.lastOrNull()?.id, entries.size) {
    if (!anchorRestored || entries.isEmpty()) return@LaunchedEffect
    val delta = (entries.size - lastEntryCount).coerceAtLeast(0)
    lastEntryCount = entries.size
    if (isNearBottom) {
      scrollToTrueBottom(listState, lastListIndex)
      unreadCount = 0
    } else if (delta > 0) {
      unreadCount += delta
    }
  }

  // The header floats over the timeline and up through the status bar; the working line,
  // mission dock and composer float over its lower edge (6272638ac). The timeline fills the
  // pane and pads its first and last rows clear of both, so the body runs behind each edge.
  val rootView = LocalView.current.rootView
  var belowPanePx by remember { mutableIntStateOf(0) }
  val bottomOverlapPx = ChatChromeGeometry.bottomOverlapPx(
    imeBottomPx = WindowInsets.ime.getBottom(density),
    navigationBottomPx = WindowInsets.navigationBars.getBottom(density),
    belowPanePx = belowPanePx,
  )
  val bgColor = chatPageColor(isDark)
  // OpenUI opens this objective's missions and its info only; Android has no route from here to another objective.
  val latestObjective by rememberUpdatedState(objective)
  val latestOnDetail by rememberUpdatedState(onDetail)
  val openUiNavigator = remember {
    CommanderOpenUiNavigator(
      objective = { latestObjective },
      openMission = { missionId -> latestOnDetail(missionId) },
      openObjectiveInfo = { latestOnDetail(null) },
    )
  }
  var topChromePx by remember { mutableIntStateOf(0) }
  var bottomChromePx by remember { mutableIntStateOf(0) }
  var composerPx by remember { mutableIntStateOf(0) }
  val topChrome = with(density) { topChromePx.toDp() }
  val bottomChrome = with(density) { bottomChromePx.toDp() }

  BoxWithConstraints(
    modifier = modifier
      .fillMaxSize()
      .background(bgColor)
      .windowInsetsPadding(
        WindowInsets.navigationBars.union(WindowInsets.displayCutout).only(WindowInsetsSides.Horizontal),
      )
      .onGloballyPositioned { pane ->
        belowPanePx = (rootView.height - pane.positionInWindow().y.roundToInt() - pane.size.height)
          .coerceAtLeast(0)
      }
      .padding(bottom = with(density) { bottomOverlapPx.toDp() }),
  ) {
    // Body + Mission Dock share the room between header and composer; the dock clamps so the timeline retains >= 140dp.
    val availableBodyAndDockDp = (maxHeight - topChrome - with(density) { composerPx.toDp() }).value.coerceAtLeast(0f)
    if (uiState.isRevoked) {
      // Immediate cover on revoked/invalidated session: hide timeline, dock, and draft.
      Box(
        modifier = Modifier
          .fillMaxSize()
          .padding(top = topChrome, bottom = bottomChrome)
          .padding(24.dp),
        contentAlignment = Alignment.Center,
      ) {
        CommanderNoticeBanner(
          text = strings.revokedBanner,
          isError = true,
          dismissAria = null,
          onDismiss = null,
        )
      }
    } else {
      BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
        val availableW = maxWidth - 32.dp
        val humanWidth = minOf(MAX_BUBBLE_DP, availableW * 0.82f, availableW - 48.dp).coerceAtLeast(0.dp)
        val agentWidth = minOf(MAX_BUBBLE_DP, availableW - 24.dp).coerceAtLeast(0.dp)

        when {
          uiState.isLoading && entries.isEmpty() -> {
            Box(Modifier.fillMaxSize().padding(top = topChrome, bottom = bottomChrome), contentAlignment = Alignment.Center) {
              Column(horizontalAlignment = Alignment.CenterHorizontally) {
                CircularProgressIndicator(
                  modifier = Modifier.size(24.dp),
                  strokeWidth = 2.dp,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(10.dp))
                Text(
                  text = strings.loadingTimeline,
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
              }
            }
          }
          entries.isEmpty() -> {
            Box(
              Modifier.fillMaxSize().padding(top = topChrome, bottom = bottomChrome).padding(horizontal = 24.dp),
              contentAlignment = Alignment.Center,
            ) {
              if (uiState.loadError != null) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                  CommanderNoticeBanner(
                    text = strings.sessionsLoadError,
                    isError = true,
                    dismissAria = null,
                    onDismiss = null,
                  )
                  OutlinedButton(onClick = controller::refresh) {
                    Text(strings.retry)
                  }
                }
              } else {
                Text(
                  text = strings.emptyTimeline,
                  style = MaterialTheme.typography.bodyMedium,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  textAlign = TextAlign.Center,
                )
              }
            }
          }
          else -> {
            LazyColumn(
              state = listState,
              modifier = Modifier.fillMaxSize(),
              contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = topChrome + 10.dp, bottom = bottomChrome + 10.dp),
              verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              if (uiState.truncated) {
                item(key = TRUNCATED_HEADER_KEY, contentType = "truncated") {
                  Box(
                    modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                    contentAlignment = Alignment.Center,
                  ) {
                    Text(
                      text = strings.truncatedNotice,
                      style = MaterialTheme.typography.labelSmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                  }
                }
              }

              items(
                items = entries,
                key = { it.id },
                contentType = { entry ->
                  when (entry) {
                    is CommanderTimelineEntry.Message ->
                      if (entry.speaker.kind == CommanderSpeakerKind.HUMAN) "human" else "agent"
                    is CommanderTimelineEntry.Delegation -> "delegation"
                    is CommanderTimelineEntry.BoardAction -> "board_action"
                    is CommanderTimelineEntry.DecisionAnswer -> "decision"
                    is CommanderTimelineEntry.MembershipChange -> "membership"
                    is CommanderTimelineEntry.PluginNotice -> "plugin_notice"
                    is CommanderTimelineEntry.SessionError -> "session_error"
                  }
                },
              ) { entry ->
                val message = entry as? CommanderTimelineEntry.Message
                val openUiPorts = if (message == null) OpenUiPorts() else {
                  // Web world-bridge: send/draft only on the root conversation, and a reply goes back to its speaker.
                  val live = commanderOpenUiActionsEnabled(uiState, message.speaker.kind, message.isStreaming)
                  val toCommodore = message.speaker.kind == CommanderSpeakerKind.COMMODORE
                  OpenUiPorts(
                    send = if (live) ({ text -> controller.sendOpenUiReply(text, toCommodore) }) else null,
                    draft = if (live) controller::fillDraftFromOpenUi else null,
                    canOpen = openUiNavigator::canOpen,
                    open = openUiNavigator::open,
                  )
                }
                CommanderTimelineRow(
                  entry = entry,
                  openUiPorts = openUiPorts,
                  accent = accent,
                  isDark = isDark,
                  humanMaxWidth = humanWidth,
                  agentMaxWidth = agentWidth,
                  timeFormat = timeFormat,
                  strings = strings,
                  reducedMotion = reducedMotion,
                  onOpenDelegation = { selectedDelegation = it },
                )
              }
            }
          }
        }

        // Jump-to-latest pill when scrolled up.
        androidx.compose.animation.AnimatedVisibility(
          visible = !isNearBottom && entries.isNotEmpty(),
          enter = fadeIn(tween(if (reducedMotion) REDUCED_FADE_MS else 160)),
          exit = fadeOut(tween(if (reducedMotion) REDUCED_FADE_MS else 140)),
          modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = bottomChrome + 10.dp),
        ) {
          Surface(
            onClick = {
              unreadCount = 0
              coroutineScope.launch { scrollToTrueBottom(listState, lastListIndex) }
            },
            shape = RoundedCornerShape(999.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            shadowElevation = 3.dp,
            modifier = Modifier
              .defaultMinSize(minHeight = 40.dp)
              .semantics { contentDescription = strings.jumpLatestAria },
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Icon(Icons.Outlined.KeyboardArrowDown, null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.onSurface)
              Spacer(Modifier.width(4.dp))
              Text(
                text = strings.unreadJump(unreadCount),
                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
                color = MaterialTheme.colorScheme.onSurface,
              )
            }
          }
        }
      }
    }

    Column(
      modifier = Modifier
        .align(Alignment.TopCenter)
        .fillMaxWidth()
        .onSizeChanged { topChromePx = it.height }
        .chatTopFade(bgColor)
        .statusBarsPadding(),
    ) {
      // Top header matching original.png center & iphone-baseline-detail.png.
      CommanderChatHeader(
        objective = objective,
        uiState = uiState,
        inMemberLedger = inMemberLedger,
        avatarLooks = avatarLooks,
        strings = strings,
        onLeadingClick = handleBack,
        onTitlePillClick = { onDetail(null) },
        onOpenCommanders = onOpenCommanders,
        onArchiveRecord = onArchiveRecord,
      )

      // Participant filter strip (All integrated timeline vs individual participant ledger).
      if (!uiState.isRevoked && uiState.participants.isNotEmpty()) {
        ParticipantFilterStrip(
          participants = uiState.participants,
          activeFilter = uiState.filter,
          strings = strings,
          onSelectFilter = { filter ->
            selectedDelegation = null
            recipientPickerOpen = false
            controller.selectFilter(filter)
          },
        )
      }
    }

    Column(
      modifier = Modifier
        .align(Alignment.BottomCenter)
        .fillMaxWidth()
        .onSizeChanged { bottomChromePx = it.height }
        .chatDockFade(bgColor),
    ) {
      if (!uiState.isRevoked) {
        // Working / awaiting status line directly above mission dock.
        if (uiState.workingSpeakers.isNotEmpty()) {
          val names = uiState.workingSpeakers.joinToString(", ") { it.name }
          CommanderWorkingRow(strings.workingLabel(names), reducedMotion)
        } else if (uiState.awaitingSpeakers.isNotEmpty()) {
          val names = uiState.awaitingSpeakers.joinToString(", ") { it.name }
          CommanderWorkingRow(strings.awaitingLabel(names), reducedMotion)
        }

        // Collapsible bottom mission graph dock (shown even before session if missions exist).
        if (objective.missions.isNotEmpty()) {
          MissionDockView(
            scopeKey = uiState.rootScope,
            objective = objective,
            missionStates = uiState.missionStates,
            availableBodyAndDockDp = availableBodyAndDockDp,
            strings = strings,
            reducedMotion = reducedMotion,
            onMissionClick = { missionId -> onDetail(missionId) },
            returnedMissionId = returnedMissionId,
            onConsumedReturnedMission = onConsumedReturnedMission,
          )
        }

        Box(Modifier.onSizeChanged { composerPx = it.height }) {
          // Group composer area below the mission dock.
          CommanderChatComposerArea(
            objective = objective,
            uiState = uiState,
            textFieldValue = textFieldValue,
            onTextFieldChange = edit@{ next ->
              // Ignore late IME edits from a ledger that has just left the screen.
              if (controller.uiState.value.activeScope != uiState.activeScope) return@edit
              val textChanged = next.text != textFieldValue.text
              textFieldValue = next
              if (textChanged) {
                controller.updateDraft(next.text)
                localDraftGen = controller.uiState.value.draftEditGeneration
              }
            },
            onSelectRecipient = controller::selectRecipient,
            onSend = {
              if (isPreparingAttachments) return@CommanderChatComposerArea
              val current = controller.uiState.value
              val hasAttachments = attachmentComposer != null && !attachmentComposer.isEmpty
              if (current.activeScope == uiState.activeScope && current.selectedRecipient == uiState.selectedRecipient &&
                current.draftText == textFieldValue.text && (current.canSendNow || hasAttachments)) {
                if (!hasAttachments) {
                  controller.send()
                } else if (current.selectedRecipient is com.dotobokuri.fleet.nativeapp.commanderchat.CommanderSendTarget.All) {
                  controller.rejectBroadcastAttachments()
                } else {
                  val expectedScope = current.activeScope
                  val expectedRecipient = current.selectedRecipient
                  val expectedSessionKey = current.sessionKey
                  val expectedDraftGen = current.draftEditGeneration
                  val expectedComposer = attachmentComposer!!
                  isPreparingAttachments = true
                  coroutineScope.launch {
                    try {
                      val ids = expectedComposer.prepareAttachmentIdsForSend()
                      val latest = controller.uiState.value
                      if (
                        latest.activeScope != expectedScope ||
                        latest.selectedRecipient != expectedRecipient ||
                        latest.sessionKey != expectedSessionKey ||
                        latest.draftEditGeneration != expectedDraftGen ||
                        latest.isRevoked ||
                        latest.isSending ||
                        latest.selectedRecipient is com.dotobokuri.fleet.nativeapp.commanderchat.CommanderSendTarget.All
                      ) {
                        return@launch
                      }
                      controller.send(
                        attachmentIds = ids,
                        onAccepted = {
                          val acceptedState = controller.uiState.value
                          // The composer belongs to the root conversation, not its current timeline filter.
                          if (
                            acceptedState.rootScope == current.rootScope &&
                            acceptedState.sessionKey == expectedSessionKey && !acceptedState.isRevoked
                          ) {
                            expectedComposer.clearSentAttachments(ids)
                          }
                        },
                      )
                    } catch (e: kotlinx.coroutines.CancellationException) {
                      throw e
                    } catch (_: Throwable) {
                      // AttachmentComposerState records upload failure for user retry.
                    } finally {
                      isPreparingAttachments = false
                    }
                  }
                }
              }
            },
            onStopAll = controller::stopAll,
            onDismissResult = controller::clearLastSendResult,
            onBoardAction = onBoardAction,
            recipientPickerOpen = recipientPickerOpen,
            onRecipientPickerOpenChange = { recipientPickerOpen = it },
            accentBubble = accent.bubble,
            accentButton = accent.button,
            accentIcon = accent.icon,
            strings = strings,
            attachmentComposer = attachmentComposer,
            attachmentStrings = attachmentStrings,
          )
        }
      }
    }

    // Topmost relay / consultation detail overlay (closes first on Back).
    val delegation = selectedDelegation
    if (delegation != null && !uiState.isRevoked) {
      DelegationDetailOverlay(
        delegation = delegation,
        strings = strings,
        onDismiss = { selectedDelegation = null },
      )
    }
  }
}

@Composable
private fun CommanderChatHeader(
  objective: ObjectiveItem,
  uiState: CommanderChatUiState,
  inMemberLedger: Boolean,
  avatarLooks: Map<String, AvatarLook>,
  strings: CommanderChatStrings,
  onLeadingClick: () -> Unit,
  onTitlePillClick: () -> Unit,
  onOpenCommanders: (() -> Unit)?,
  onArchiveRecord: (() -> Unit)? = null,
) {
  var archiveMenuOpen by remember(objective.id) { mutableStateOf(false) }
  val activeLedgerParticipant = remember(uiState.filter, uiState.participants) {
    val targetId = (uiState.filter as? CommanderTimelineFilter.Participant)?.objectiveId ?: return@remember null
    uiState.participants.firstOrNull { it.speaker.objectiveId == targetId }
  }
  val pillTitle = activeLedgerParticipant?.speaker?.name ?: objective.title
  val hasWorking = uiState.workingSpeakers.isNotEmpty()
  val statusDotColor = when {
    uiState.failedSpeakers.isNotEmpty() -> MaterialTheme.colorScheme.error
    hasWorking -> Color(0xFF2B8A92)
    uiState.awaitingSpeakers.isNotEmpty() -> Color(0xFFD99B26)
    else -> MaterialTheme.colorScheme.outline
  }

  Row(
    modifier = Modifier
      .fillMaxWidth()
      .padding(horizontal = 10.dp, vertical = 8.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Surface(
      onClick = onLeadingClick,
      shape = CircleShape,
      color = MaterialTheme.colorScheme.surface,
      border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
      modifier = Modifier
        .size(40.dp)
        .semantics { contentDescription = strings.backAria },
    ) {
      Box(contentAlignment = Alignment.Center) {
        Icon(
          imageVector = if (inMemberLedger) Icons.AutoMirrored.Outlined.ArrowBack else Icons.Outlined.Menu,
          contentDescription = null,
          modifier = Modifier.size(20.dp),
          tint = MaterialTheme.colorScheme.onSurface,
        )
      }
    }

    Spacer(Modifier.width(8.dp))

    // Center portrait + title pill -> opens read-only Objective Info panel (onDetail(null)).
    Box(
      modifier = Modifier.weight(1f),
      contentAlignment = Alignment.Center,
    ) {
      Surface(
        onClick = onTitlePillClick,
        shape = RoundedCornerShape(999.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        shadowElevation = 1.dp,
        modifier = Modifier
          .defaultMinSize(minHeight = 40.dp)
          .semantics(mergeDescendants = true) {
            contentDescription = strings.objectiveInfoAria(pillTitle)
          },
      ) {
        Row(
          modifier = Modifier.padding(start = 6.dp, end = 12.dp, top = 4.dp, bottom = 4.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          MongleAvatarView(
            commodoreId = objective.commodoreId,
            avatarLooks = avatarLooks,
            runPhase = if (hasWorking) "working" else "idle",
            runStep = null,
            fallbackInitial = pillTitle.take(1),
            size = 28.dp,
          )
          Text(
            text = pillTitle,
            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.widthIn(max = 180.dp),
          )
          Box(
            modifier = Modifier
              .size(7.dp)
              .clip(CircleShape)
              .background(statusDotColor),
          )
        }
      }
    }

    Spacer(Modifier.width(8.dp))

    if (onOpenCommanders != null) {
      Surface(
        onClick = onOpenCommanders,
        shape = CircleShape,
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier
          .size(40.dp)
          .semantics { contentDescription = strings.commandersSheetAria },
      ) {
        Box(contentAlignment = Alignment.Center) {
          Icon(
            imageVector = Icons.Outlined.Group,
            contentDescription = null,
            modifier = Modifier.size(20.dp),
            tint = MaterialTheme.colorScheme.onSurface,
          )
        }
      }
    }
    if (onArchiveRecord != null) {
      Spacer(Modifier.width(6.dp))
      Box {
        Surface(
          onClick = { archiveMenuOpen = true },
          shape = CircleShape,
          color = MaterialTheme.colorScheme.surface,
          border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
          modifier = Modifier
            .size(40.dp)
            .semantics { contentDescription = if (strings.languageCode == "ko") "작업 메뉴" else "Objective menu" },
        ) {
          Box(contentAlignment = Alignment.Center) {
            Icon(
              imageVector = Icons.Outlined.MoreVert,
              contentDescription = null,
              modifier = Modifier.size(20.dp),
              tint = MaterialTheme.colorScheme.onSurface,
            )
          }
        }
        DropdownMenu(
          expanded = archiveMenuOpen,
          onDismissRequest = { archiveMenuOpen = false },
        ) {
          DropdownMenuItem(
            text = { Text(if (strings.languageCode == "ko") "보관" else "Archive") },
            onClick = {
              archiveMenuOpen = false
              onArchiveRecord()
            },
          )
        }
      }
    } else if (onOpenCommanders == null) {
      Spacer(Modifier.size(40.dp))
    }
  }
}

@Composable
private fun ParticipantFilterStrip(
  participants: List<CommanderParticipantState>,
  activeFilter: CommanderTimelineFilter,
  strings: CommanderChatStrings,
  onSelectFilter: (CommanderTimelineFilter) -> Unit,
) {
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .horizontalScroll(rememberScrollState())
      .padding(horizontal = 12.dp, vertical = 4.dp),
    horizontalArrangement = Arrangement.spacedBy(6.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    val allSelected = activeFilter is CommanderTimelineFilter.All
    FilterPill(
      label = strings.filterAll,
      markNumber = null,
      markColor = null,
      statusDot = null,
      selected = allSelected,
      onClick = { onSelectFilter(CommanderTimelineFilter.All) },
    )

    for (participant in participants) {
      val id = participant.speaker.objectiveId ?: continue
      val selected = activeFilter is CommanderTimelineFilter.Participant && activeFilter.objectiveId == id
      val dotColor = when {
        participant.failed -> MaterialTheme.colorScheme.error
        participant.lifecycle == CommanderParticipantLifecycle.DORMANT -> MaterialTheme.colorScheme.outline
        participant.activity == CommanderParticipantActivity.RUNNING ||
          participant.activity == CommanderParticipantActivity.BACKGROUND -> Color(0xFF6B5CE7)
        participant.activity == CommanderParticipantActivity.AWAITING -> Color(0xFFD99B26)
        else -> null
      }
      val label = when {
        participant.lifecycle == CommanderParticipantLifecycle.DORMANT -> "${participant.speaker.name} · ${strings.dormantBadge}"
        !participant.chatActive -> "${participant.speaker.name} · ${strings.inactiveBadge}"
        else -> participant.speaker.name
      }
      FilterPill(
        label = label,
        markNumber = participant.speaker.mark?.number,
        markColor = participant.speaker.mark?.let { speakerMarkColor(it.toneIndex) },
        statusDot = dotColor,
        selected = selected,
        onClick = { onSelectFilter(CommanderTimelineFilter.Participant(id)) },
      )
    }
  }
}

@Composable
private fun FilterPill(
  label: String,
  markNumber: Int?,
  markColor: Color?,
  statusDot: Color?,
  selected: Boolean,
  onClick: () -> Unit,
) {
  Surface(
    onClick = onClick,
    shape = RoundedCornerShape(999.dp),
    color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surface,
    border = if (selected) null else BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    modifier = Modifier.defaultMinSize(minHeight = 32.dp),
  ) {
    Row(
      modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
      if (markNumber != null && markColor != null) {
        Box(
          modifier = Modifier
            .size(16.dp)
            .clip(CircleShape)
            .background(if (selected) Color.White.copy(alpha = 0.22f) else markColor.copy(alpha = 0.16f)),
          contentAlignment = Alignment.Center,
        ) {
          Text(
            text = markNumber.toString(),
            style = MaterialTheme.typography.labelSmall.copy(fontSize = 10.sp, fontWeight = FontWeight.Bold),
            color = if (selected) MaterialTheme.colorScheme.onPrimary else markColor,
          )
        }
      }
      Text(
        text = label,
        style = MaterialTheme.typography.labelMedium.copy(
          fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
        ),
        color = if (selected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
      if (statusDot != null) {
        Box(
          modifier = Modifier
            .size(6.dp)
            .clip(CircleShape)
            .background(statusDot),
        )
      }
    }
  }
}

@Composable
private fun CommanderTimelineRow(
  entry: CommanderTimelineEntry,
  accent: CommanderAccent,
  isDark: Boolean,
  humanMaxWidth: Dp,
  agentMaxWidth: Dp,
  timeFormat: SimpleDateFormat,
  strings: CommanderChatStrings,
  reducedMotion: Boolean,
  onOpenDelegation: (CommanderTimelineEntry.Delegation) -> Unit,
  openUiPorts: OpenUiPorts = OpenUiPorts(),
) {
  val timeText = entry.at?.takeIf { it > 0L }?.let { timeFormat.format(Date(it)) }

  when (entry) {
    is CommanderTimelineEntry.Message -> {
      val isHuman = entry.speaker.kind == CommanderSpeakerKind.HUMAN
      val agentFill = if (isDark) Color(0xFF252525) else Color(0xFFECECEC)
      val agentInk = if (isDark) Color(0xFFF5F5F5) else Color(0xFF1C1C1C)
      val bubbleModifier = if (isHuman && entry.isPending) {
        sentBubbleMotion(entry.id, reducedMotion)
      } else {
        Modifier
      }

      Column(
        modifier = bubbleModifier.fillMaxWidth(),
        horizontalAlignment = if (isHuman) Alignment.End else Alignment.Start,
      ) {
        if (!isHuman) {
          SpeakerMetaHeader(
            speaker = entry.speaker,
            recipient = entry.recipient,
            timeText = timeText,
            strings = strings,
          )
          Spacer(Modifier.height(3.dp))
        } else if (entry.isCopied || entry.recipient != null || timeText != null) {
          Row(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(end = 6.dp, bottom = 2.dp),
          ) {
            if (entry.isCopied) {
              Text(strings.copiedBadge, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            entry.recipient?.let { rec ->
              Text(
                text = strings.recipientToPrefix(rec.name),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
            if (timeText != null) {
              Text(
                text = timeText,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
          }
        }

        Surface(
          color = if (isHuman) accent.bubble else agentFill,
          shape = BubbleShape,
          modifier = Modifier.widthIn(max = if (isHuman) humanMaxWidth else agentMaxWidth),
        ) {
          val bodyStyle = MaterialTheme.typography.bodyMedium.copy(fontSize = 15.sp, lineHeight = 22.sp)
          val bodyInk = if (isHuman) accent.ink else agentInk
          val bodyModifier = Modifier.padding(horizontal = 15.dp, vertical = 10.dp)
          val rendersOpenUi = entry.speaker.kind == CommanderSpeakerKind.COMMANDER ||
            entry.speaker.kind == CommanderSpeakerKind.COMMODORE
          if (rendersOpenUi) {
            // Selection wraps only the prose, so OpenUI buttons and fields stay separate touch and TalkBack targets.
            OpenUiMessageBody(raw = entry.text, streaming = entry.isStreaming, ports = openUiPorts) { segment ->
              SelectionContainer {
                MarkdownBody(text = segment, style = bodyStyle, color = bodyInk, modifier = bodyModifier)
              }
            }
          } else {
            SelectionContainer {
              Text(text = entry.text, style = bodyStyle, color = bodyInk, modifier = bodyModifier)
            }
          }
        }
      }
    }

    is CommanderTimelineEntry.Delegation -> {
      val toLabel = entry.recipients.joinToString(", ") { it.name }.ifEmpty { strings.commanderRole }
      Surface(
        onClick = { onOpenDelegation(entry) },
        shape = RoundedCornerShape(14.dp),
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.7f),
        border = BorderStroke(
          1.dp,
          if (entry.ok == false) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.outlineVariant,
        ),
        modifier = Modifier.fillMaxWidth(),
      ) {
        Column(
          modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
          verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
          Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            Text(
              text = strings.delegationFromTo(entry.sender.name, toLabel),
              style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
              color = MaterialTheme.colorScheme.onSurface,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.weight(1f),
            )
            if (timeText != null) {
              Text(
                text = timeText,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
          }
          if (entry.text.isNotBlank()) {
            Text(
              text = entry.text,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 2,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }
      }
    }

    is CommanderTimelineEntry.BoardAction -> {
      Box(
        modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
        contentAlignment = Alignment.Center,
      ) {
        Surface(
          shape = RoundedCornerShape(12.dp),
          color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
        ) {
          Column(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
          ) {
            Text(
              text = "${entry.speaker.name} · ${strings.boardAction(entry.actionKind)}${timeText?.let { " · $it" } ?: ""}",
              style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (entry.text.isNotBlank()) {
              Text(
                text = entry.text,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurface,
                textAlign = TextAlign.Center,
              )
            }
          }
        }
      }
    }

    is CommanderTimelineEntry.DecisionAnswer -> {
      Surface(
        shape = RoundedCornerShape(14.dp),
        color = MaterialTheme.colorScheme.secondaryContainer.copy(alpha = 0.55f),
        modifier = Modifier.fillMaxWidth(),
      ) {
        Column(
          modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
          verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
          for (ans in entry.answers) {
            Text(
              text = ans.question,
              style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
              color = MaterialTheme.colorScheme.onSecondaryContainer,
            )
            Text(
              text = if (ans.declined) strings.decisionDeclined else ans.answer,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurface,
            )
          }
        }
      }
    }

    is CommanderTimelineEntry.MembershipChange -> {
      Box(
        modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
        contentAlignment = Alignment.Center,
      ) {
        Text(
          text = if (entry.joined) strings.memberJoined(entry.speaker.name) else strings.memberLeft(entry.speaker.name),
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
    }

    is CommanderTimelineEntry.PluginNotice -> {
      Surface(
        shape = RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
        modifier = Modifier.fillMaxWidth(),
      ) {
        Text(
          text = strings.pluginNotice(entry),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
        )
      }
    }

    is CommanderTimelineEntry.SessionError -> {
      CommanderNoticeBanner(
        text = "${entry.speaker.name}: ${strings.sessionError}",
        isError = true,
        dismissAria = null,
        onDismiss = null,
      )
    }
  }
}

@Composable
private fun SpeakerMetaHeader(
  speaker: CommanderSpeaker,
  recipient: CommanderSpeaker?,
  timeText: String?,
  strings: CommanderChatStrings,
) {
  Row(
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(6.dp),
    modifier = Modifier.padding(start = 4.dp),
  ) {
    speaker.mark?.let { mark ->
      val color = speakerMarkColor(mark.toneIndex)
      Box(
        modifier = Modifier
          .size(16.dp)
          .clip(CircleShape)
          .background(color.copy(alpha = 0.16f)),
        contentAlignment = Alignment.Center,
      ) {
        Text(
          text = mark.number.toString(),
          style = MaterialTheme.typography.labelSmall.copy(fontSize = 10.sp, fontWeight = FontWeight.Bold),
          color = color,
        )
      }
    }
    Text(
      text = speaker.name,
      style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
      color = MaterialTheme.colorScheme.onSurface,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )
    if (recipient != null) {
      Text(
        text = strings.recipientToPrefix(recipient.name),
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
    if (timeText != null) {
      Text(
        text = timeText,
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
  }
}

@Composable
private fun DelegationDetailOverlay(
  delegation: CommanderTimelineEntry.Delegation,
  strings: CommanderChatStrings,
  onDismiss: () -> Unit,
) {
  val toLabel = delegation.recipients.joinToString(", ") { it.name }.ifEmpty { strings.commanderRole }
  Box(
    modifier = Modifier
      .fillMaxSize()
      .background(Color.Black.copy(alpha = 0.42f))
      .clickable(role = Role.Button, onClick = onDismiss),
    contentAlignment = Alignment.BottomCenter,
  ) {
    Surface(
      modifier = Modifier
        .fillMaxWidth()
        .padding(12.dp)
        .clickable(enabled = false) {},
      shape = RoundedCornerShape(20.dp),
      color = MaterialTheme.colorScheme.surface,
      shadowElevation = 6.dp,
    ) {
      Column(
        modifier = Modifier.padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        Row(
          modifier = Modifier.fillMaxWidth(),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Text(
            text = strings.delegationFromTo(delegation.sender.name, toLabel),
            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
            color = MaterialTheme.colorScheme.onSurface,
            modifier = Modifier.weight(1f),
          )
          IconButton(onClick = onDismiss, modifier = Modifier.size(36.dp)) {
            Icon(Icons.Outlined.Close, strings.dismissAria, Modifier.size(18.dp))
          }
        }
        SelectionContainer {
          Text(
            text = delegation.text,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurface,
          )
        }
        if (delegation.result.isNotBlank()) {
          Surface(
            shape = RoundedCornerShape(12.dp),
            color = MaterialTheme.colorScheme.surfaceVariant,
            modifier = Modifier.fillMaxWidth(),
          ) {
            SelectionContainer {
              Text(
                text = delegation.result,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(10.dp),
              )
            }
          }
        }
      }
    }
  }
}

@Composable
private fun CommanderWorkingRow(label: String, reducedMotion: Boolean) {
  val dotAlpha = if (reducedMotion) 0.75f else {
    rememberInfiniteTransition(label = "commander_working").animateFloat(
      initialValue = 0.35f,
      targetValue = 1f,
      animationSpec = infiniteRepeatable(tween(850), RepeatMode.Reverse),
      label = "working_dot",
    ).value
  }
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .defaultMinSize(minHeight = 24.dp)
      .padding(horizontal = 16.dp, vertical = 2.dp)
      .semantics(mergeDescendants = true) {
        liveRegion = LiveRegionMode.Polite
        contentDescription = label
      },
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Box(
      modifier = Modifier
        .size(7.dp)
        .clip(CircleShape)
        .alpha(dotAlpha)
        .background(MaterialTheme.colorScheme.primary),
    )
    Spacer(Modifier.width(8.dp))
    Text(
      text = label,
      style = MaterialTheme.typography.labelSmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )
  }
}

@Composable
private fun sentBubbleMotion(
  entryId: String,
  reducedMotion: Boolean,
): Modifier {
  val density = LocalDensity.current
  val progress = remember(entryId) { Animatable(0f) }
  LaunchedEffect(entryId, reducedMotion) {
    progress.snapTo(0f)
    progress.animateTo(
      1f,
      if (reducedMotion) tween(REDUCED_FADE_MS) else tween(SENT_BUBBLE_MS, easing = SentBubbleEasing),
    )
  }
  val travelPx = with(density) { 44.dp.toPx() }
  return Modifier.graphicsLayer {
    val p = progress.value
    if (reducedMotion) {
      alpha = p
    } else {
      translationY = (1f - p) * travelPx
      scaleX = 0.96f + 0.04f * p
      scaleY = scaleX
      alpha = 0.35f + 0.65f * p
    }
  }
}

private suspend fun scrollToTrueBottom(listState: LazyListState, targetIndex: Int) {
  listState.scrollToItem(targetIndex, Int.MAX_VALUE / 2)
  val layout = listState.layoutInfo
  val last = layout.visibleItemsInfo.lastOrNull() ?: return
  if (last.index == targetIndex) {
    val overflow = ChatChromeGeometry.lastRowOverflowPx(last.offset + last.size, layout.viewportEndOffset, layout.afterContentPadding)
    if (overflow > 0) listState.scrollBy(overflow.toFloat())
  }
}

private fun isReducedMotionEnabled(context: Context): Boolean = try {
  Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
} catch (_: Exception) {
  false
}
