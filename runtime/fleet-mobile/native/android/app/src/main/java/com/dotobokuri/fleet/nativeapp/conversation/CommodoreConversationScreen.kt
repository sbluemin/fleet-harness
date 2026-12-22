package com.dotobokuri.fleet.nativeapp.conversation

import android.content.Context
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.AlternateEmail
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.FormatQuote
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.Videocam
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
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
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.PopupProperties
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentComposerState
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentDraftStrip
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentLimits
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentMessageStrip
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentPickerButton
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentPreviewTarget
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentStrings
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentTransport
import com.dotobokuri.fleet.nativeapp.attachments.LocalSystemPickerTrip
import com.dotobokuri.fleet.nativeapp.attention.AttentionQuestionCard
import com.dotobokuri.fleet.nativeapp.attention.LocalAttentionUiBridge
import com.dotobokuri.fleet.nativeapp.chatfile.LocalChatFileLinks
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem
import com.dotobokuri.fleet.nativeapp.openui.CommodoreLinkPreview
import com.dotobokuri.fleet.nativeapp.openui.MarkdownBody
import com.dotobokuri.fleet.nativeapp.openui.ObjectiveLinkPreview
import com.dotobokuri.fleet.nativeapp.openui.OpenUiMessageBody
import com.dotobokuri.fleet.nativeapp.openui.OpenUiPorts
import com.dotobokuri.fleet.nativeapp.openui.OpenUiSegment
import com.dotobokuri.fleet.nativeapp.openui.splitOpenUiSegments
import com.dotobokuri.fleet.nativeapp.profile.ProfileApi
import com.dotobokuri.fleet.nativeapp.profile.ProfileCommodoreView
import com.dotobokuri.fleet.nativeapp.profile.ProfileModelGroup
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme
import com.dotobokuri.fleet.nativeapp.ui.home.ChatChromeGeometry
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectiveItem
import com.dotobokuri.fleet.nativeapp.ui.home.LocalChatChromeTop
import com.dotobokuri.fleet.nativeapp.ui.home.OwnerConversationRequest
import com.dotobokuri.fleet.nativeapp.ui.home.chatDockFade
import com.dotobokuri.fleet.nativeapp.ui.home.chatPageColor
import java.text.SimpleDateFormat
import java.util.Date
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import java.util.Locale
import kotlin.math.exp
import kotlin.math.roundToInt

// Precomputed sRGB matching Console `--identity-bubble-*` (dark & light) + `--text-on-identity` (#F8F8F8).
internal data class ConversationAccent(
  val bubble: Color,
  val button: Color,
  val ink: Color = Color(0xFFF8F8F8),
  val icon: Color = Color(0xFFF8F8F8),
)

internal fun conversationAccent(tone: String?, dark: Boolean): ConversationAccent = when (tone) {
  "crimson" -> if (dark) {
    ConversationAccent(Color(0xFFA57878), Color(0xFFE9A29C), Color(0xFFF8F8F8), Color(0xFF0B0B0B))
  } else {
    ConversationAccent(Color(0xFF975753), Color(0xFF975753), Color(0xFFF8F8F8), Color(0xFFF8F8F8))
  }
  "amber" -> if (dark) {
    ConversationAccent(Color(0xFFA78D71), Color(0xFFEDC291), Color(0xFFF8F8F8), Color(0xFF0B0B0B))
  } else {
    ConversationAccent(Color(0xFF896335), Color(0xFF896335), Color(0xFFF8F8F8), Color(0xFFF8F8F8))
  }
  "moss" -> if (dark) {
    ConversationAccent(Color(0xFF7B977C), Color(0xFFABD1A3), Color(0xFFF8F8F8), Color(0xFF0B0B0B))
  } else {
    ConversationAccent(Color(0xFF54774D), Color(0xFF54774D), Color(0xFFF8F8F8), Color(0xFFF8F8F8))
  }
  "teal" -> if (dark) {
    ConversationAccent(Color(0xFF689898), Color(0xFF8ED3CE), Color(0xFFF8F8F8), Color(0xFF0B0B0B))
  } else {
    ConversationAccent(Color(0xFF337975), Color(0xFF337975), Color(0xFFF8F8F8), Color(0xFFF8F8F8))
  }
  "cerulean" -> if (dark) {
    ConversationAccent(Color(0xFF688FA9), Color(0xFF8EC6E7), Color(0xFFF8F8F8), Color(0xFF0B0B0B))
  } else {
    ConversationAccent(Color(0xFF3C7391), Color(0xFF3C7391), Color(0xFFF8F8F8), Color(0xFFF8F8F8))
  }
  "indigo" -> if (dark) {
    ConversationAccent(Color(0xFF7C83A9), Color(0xFFACB3E8), Color(0xFFF8F8F8), Color(0xFF0B0B0B))
  } else {
    ConversationAccent(Color(0xFF616797), Color(0xFF616797), Color(0xFFF8F8F8), Color(0xFFF8F8F8))
  }
  "plum" -> if (dark) {
    ConversationAccent(Color(0xFF9680A2), Color(0xFFD2AFDD), Color(0xFFF8F8F8), Color(0xFF0B0B0B))
  } else {
    ConversationAccent(Color(0xFF7E5E88), Color(0xFF7E5E88), Color(0xFFF8F8F8), Color(0xFFF8F8F8))
  }
  "rose" -> if (dark) {
    ConversationAccent(Color(0xFFA47F94), Color(0xFFE7AEC8), Color(0xFFF8F8F8), Color(0xFF0B0B0B))
  } else {
    ConversationAccent(Color(0xFF8D5972), Color(0xFF8D5972), Color(0xFFF8F8F8), Color(0xFFF8F8F8))
  }
  else -> {
    val tokens = com.dotobokuri.fleet.nativeapp.ui.fleetTokens(dark)
    ConversationAccent(tokens.brass, tokens.brass, tokens.onBrass, tokens.onBrass)
  }
}

private const val SENT_BUBBLE_MS = 470
private const val REDUCED_FADE_MS = 60
internal val ChatBubbleShape = RoundedCornerShape(22.dp)
internal fun chatBubbleShape(dark: Boolean) = RoundedCornerShape(if (dark) 22.dp else 18.dp)
private val BOTTOM_PIN_DP = 32.dp
internal val CHAT_MAX_BUBBLE_DP = 680.dp

internal fun chatAgentBubbleColors(dark: Boolean): Pair<Color, Color> {
  val tokens = com.dotobokuri.fleet.nativeapp.ui.fleetTokens(dark)
  return if (dark) {
    tokens.surfacePanel to tokens.textPrimary
  } else {
    Color(0xFFF2F2F2) to tokens.textPrimary
  }
}

private val SentBubbleEasing = Easing { t ->
  val u = 9.0 * t.coerceIn(0f, 1f).toDouble()
  ((1.0 - (1.0 + u) * exp(-u)) / (1.0 - 10.0 * exp(-9.0))).toFloat()
}

internal fun dispatchOpenObjectiveIfAllowed(
  objectiveId: String?,
  isStreaming: Boolean,
  isActive: Boolean,
  resumed: Boolean,
  historyVerified: Boolean,
  historyEpochMatches: Boolean,
  sessionValid: Boolean,
  isFullAccess: Boolean,
  ownerMatches: Boolean,
  onOpenObjective: ((objectiveId: String) -> Unit)?,
): Boolean {
  if (onOpenObjective == null) return false
  if (isStreaming || !isActive || !resumed || !historyVerified || !historyEpochMatches) return false
  if (!sessionValid || !isFullAccess || !ownerMatches) return false
  if (!isValidObjectiveId(objectiveId)) return false
  onOpenObjective(objectiveId!!)
  return true
}

@Composable
fun CommodoreConversationScreen(
  consoleId: String,
  commodoreId: String,
  session: ConsoleSessionHandle,
  modifier: Modifier = Modifier,
  commodoreName: String = "",
  isActive: Boolean = true,
  tone: String? = null,
  onOpenObjective: ((objectiveId: String) -> Unit)? = null,
  ownerRequest: MutableState<OwnerConversationRequest?>? = null,
  /** OpenUI `objective:<id>` opens only an objective this commodore owns (checked at render and click). */
  canOpenObjective: (objectiveId: String) -> Boolean = { false },
  /** Resolves objective metadata in memory for destination preview cards (zero network). */
  resolveObjective: (objectiveId: String) -> ObjectiveLinkPreview? = { null },
  /** OpenUI `commodore:<id>` opens only a commodore in the current roster. */
  canOpenCommodore: (commodoreId: String) -> Boolean = { false },
  onOpenCommodore: ((commodoreId: String) -> Unit)? = null,
  commodores: List<CommodoreItem> = emptyList(),
  activeObjectives: List<HomeActiveObjectiveItem> = emptyList(),
  avatarLooks: Map<String, AvatarLook> = emptyMap(),
  onOpenPeerObjective: ((commodoreId: String, objectiveId: String) -> Unit)? = null,
  consultations: List<ConversationConsultation> = emptyList(),
  objectivesById: Map<String, ObjectiveItem> = emptyMap(),
  isBoardMutating: Boolean = false,
  onApproveCriterionProposal: (suspend (objectiveId: String, proposalId: String) -> Unit)? = null,
  onApproveAllCriterionProposals: (suspend (objectiveId: String) -> Unit)? = null,
  onRejectCriterionProposal: (suspend (objectiveId: String, proposalId: String) -> Unit)? = null,
  onCompleteObjective: (suspend (objectiveId: String) -> Unit)? = null,
) {
  if (!session.isValid || consoleId != session.activeConsoleId) return
  val scope = ConversationScopeKey(consoleId, session.accountKey, commodoreId)
  // Recreate the network jobs on login rotation, not the account's draft or anchor.
  key(scope, session.sessionKey) {
    CommodoreConversationBody(
      scope, session, modifier, commodoreName, isActive, tone, onOpenObjective, ownerRequest,
      canOpenObjective, resolveObjective, canOpenCommodore, onOpenCommodore,
      commodores, activeObjectives, avatarLooks, onOpenPeerObjective, consultations,
      objectivesById, isBoardMutating,
      onApproveCriterionProposal, onApproveAllCriterionProposals, onRejectCriterionProposal,
      onCompleteObjective,
    )
  }
}

@Composable
private fun CommodoreConversationBody(
  scopeKey: ConversationScopeKey,
  session: ConsoleSessionHandle,
  modifier: Modifier,
  commodoreName: String,
  isActive: Boolean,
  tone: String?,
  onOpenObjective: ((objectiveId: String) -> Unit)?,
  ownerRequest: MutableState<OwnerConversationRequest?>?,
  canOpenObjective: (objectiveId: String) -> Boolean,
  resolveObjective: (objectiveId: String) -> ObjectiveLinkPreview?,
  canOpenCommodore: (commodoreId: String) -> Boolean,
  onOpenCommodore: ((commodoreId: String) -> Unit)?,
  commodores: List<CommodoreItem>,
  activeObjectives: List<HomeActiveObjectiveItem>,
  avatarLooks: Map<String, AvatarLook>,
  onOpenPeerObjective: ((commodoreId: String, objectiveId: String) -> Unit)?,
  consultations: List<ConversationConsultation>,
  objectivesById: Map<String, ObjectiveItem>,
  isBoardMutating: Boolean,
  onApproveCriterionProposal: (suspend (objectiveId: String, proposalId: String) -> Unit)?,
  onApproveAllCriterionProposals: (suspend (objectiveId: String) -> Unit)?,
  onRejectCriterionProposal: (suspend (objectiveId: String, proposalId: String) -> Unit)?,
  onCompleteObjective: (suspend (objectiveId: String) -> Unit)?,
) {
  val readOnly = session.accessGrade != "full"
  val chatFileLinks = LocalChatFileLinks.current
  val context = LocalContext.current
  val configuration = LocalConfiguration.current
  val density = LocalDensity.current
  val isDarkTheme = LocalFleetDarkTheme.current
  val accent = remember(tone, isDarkTheme) { conversationAccent(tone, isDarkTheme) }
  val reducedMotion = remember(context) { isReducedMotionEnabled(context) }

  val locale = com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale()
  val strings = remember(locale) { ConversationStrings(locale) }
  val attachmentStrings = remember(locale) { AttachmentStrings(locale) }
  val memoryStore = ConversationMemoryStore.shared
  val coroutineScope = rememberCoroutineScope()

  val attachmentState = remember(scopeKey, session.sessionKey, attachmentStrings) {
    memoryStore.attachmentState(
      scope = scopeKey,
      sessionKey = session.sessionKey,
      transport = session,
      strings = attachmentStrings,
    )
  }
  val attachmentItems by attachmentState.items.collectAsState()
  val hasFailedAttachments = attachmentItems.any { it.state.failure != null }
  val clipboard = LocalClipboardManager.current
  val pickerTrip = LocalSystemPickerTrip.current
  val multiImagePicker = rememberLauncherForActivityResult(
    contract = ActivityResultContracts.PickMultipleVisualMedia(maxItems = maxOf(2, attachmentState.limits.maxCount)),
  ) { uris ->
    pickerTrip?.end()
    if (uris.isNotEmpty()) attachmentState.addContentUris(context, uris)
  }
  val singleImagePicker = rememberLauncherForActivityResult(
    contract = ActivityResultContracts.PickVisualMedia(),
  ) { uri ->
    pickerTrip?.end()
    if (uri != null) attachmentState.addContentUris(context, listOf(uri))
  }
  val launchImagePicker: () -> Unit = {
    val slots = attachmentState.remainingSlots
    if (slots > 0 && attachmentState.remainingBytes > 0) {
      val request = PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
      pickerTrip?.begin()
      try {
        if (slots == 1) singleImagePicker.launch(request) else multiImagePicker.launch(request)
      } catch (e: RuntimeException) {
        pickerTrip?.end()
        attachmentState.reportError(attachmentStrings.pickerUnavailableMessage)
      }
    }
  }

  val attention = LocalAttentionUiBridge.current
  val hasOwnerDecisions = remember(attention?.rows, scopeKey.commodoreId) {
    attention?.rows?.any { it.ownerId == scopeKey.commodoreId } == true
  }

  val controller = remember {
    ConversationController(
      coroutineScope = coroutineScope,
      memoryStore = memoryStore,
      scope = scopeKey,
      sessionKey = session.sessionKey,
      initialCommodoreName = commodoreName,
      initialReadOnly = readOnly,
      strings = strings,
      transcriptFetcher = { before, limit -> session.transcript(scopeKey.commodoreId, before, limit) },
      messageSender = { text, id -> session.sendMessage(scopeKey.commodoreId, text, id) },
      eventHub = session.conversationEvents,
      access = ConversationAccess(
        valid = { session.isValid && session.accessGrade == "full" },
        observeInvalidation = session::onInvalidate,
      ),
      richMessageSender = { text, attachmentIds, id ->
        session.sendMessage(scopeKey.commodoreId, text, id, attachmentIds)
      },
      referencedMessageSender = { text, attachmentIds, references, id ->
        session.sendMessage(scopeKey.commodoreId, text, id, attachmentIds, references)
      },
      prepareAttachments = { attachmentState.prepareAttachmentIdsForSend() },
      onAttachmentsSent = { attachmentState.clearAfterSend() },
      onAttachmentsDiscarded = { attachmentState.discardAll() },
      stopTurnAction = { session.stopCommodoreTurn(scopeKey.commodoreId) },
      retryTurnAction = { session.retryCommodore(scopeKey.commodoreId) },
      retryNewSessionAction = { session.retryCommodoreNewSession(scopeKey.commodoreId) },
      skipFailedAction = { session.skipCommodoreFailed(scopeKey.commodoreId) },
      clearHistoryAction = { session.clearCommodoreTranscript(scopeKey.commodoreId) },
    )
  }

  LaunchedEffect(commodoreName, readOnly, strings) {
    controller.updatePresentation(commodoreName, readOnly, strings)
  }

  val lifecycleOwner = LocalLifecycleOwner.current
  var resumed by remember(lifecycleOwner) {
    mutableStateOf(lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED))
  }
  DisposableEffect(controller, lifecycleOwner, isActive) {
    val observer = LifecycleEventObserver { _, _ ->
      resumed = lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
      controller.setActive(isActive && resumed)
    }
    lifecycleOwner.lifecycle.addObserver(observer)
    controller.setActive(isActive && resumed)
    onDispose {
      lifecycleOwner.lifecycle.removeObserver(observer)
      controller.setActive(false)
    }
  }
  DisposableEffect(controller) { onDispose { controller.dispose() } }

  // Do not replay the lifecycle collector's last frame when resuming.
  val uiState by controller.uiState.collectAsState()
  val showHistory = isActive && resumed && session.isValid && uiState.historyVerified &&
    uiState.historyEpoch == controller.uiState.value.historyEpoch
  val baseTimeline = remember(showHistory, uiState.entries, strings, locale, consultations, uiState.hasMore) {
    if (showHistory) {
      ConversationTimelineProjector.project(
        entries = uiState.entries,
        strings = strings,
        locale = locale,
        consultations = consultations,
        hasMore = uiState.hasMore,
      )
    } else emptyList()
  }
  val liveBlocks = remember(showHistory, uiState.liveReplies) {
    if (showHistory) uiState.liveReplies.filter { it.text.isNotBlank() } else emptyList()
  }
  val totalTimelineItems = baseTimeline.size + liveBlocks.size
  val lastListIndex = (totalTimelineItems - 1 + if (uiState.hasMore) 1 else 0).coerceAtLeast(0)

  val initialAnchor = remember { memoryStore.loadReadingAnchor(scopeKey) }
  val listState = rememberLazyListState()
  var anchorRestored by remember(uiState.historyEpoch) { mutableStateOf(false) }
  var anchorFetchAttempts by remember(uiState.historyEpoch) { mutableIntStateOf(0) }
  var isNearBottom by remember { mutableStateOf(initialAnchor.pinnedToBottom) }
  var unreadCount by remember { mutableIntStateOf(0) }
  var lastSeenMaxSeq by remember { mutableStateOf(-1L) }
  var pendingPrependAnchor by remember { mutableStateOf<Pair<String, Int>?>(null) }

  // Restore saved ReadingAnchor only once non-empty timeline items are loaded without error;
  // on empty or failed load, keep the previously saved anchor intact.
  LaunchedEffect(uiState.historyEpoch, totalTimelineItems, uiState.isInitialLoading, uiState.isLoadingOlder, uiState.hasMore, uiState.loadError, density.density) {
    if (anchorRestored || uiState.isInitialLoading || uiState.loadError != null || totalTimelineItems == 0) return@LaunchedEffect
    val anchor = memoryStore.loadReadingAnchor(scopeKey)
    val headerOffset = if (uiState.hasMore) 1 else 0
    if (anchor.pinnedToBottom || anchor.anchorKey == null) {
      scrollToTrueBottom(listState, lastListIndex)
      isNearBottom = true
      lastSeenMaxSeq = uiState.entries.lastOrNull()?.seq ?: -1L
      anchorRestored = true
    } else {
      val idx = baseTimeline.indexOfFirst { it.anchorKey == anchor.anchorKey }
      if (idx >= 0) {
        listState.scrollToItem(idx + headerOffset, (anchor.offsetDp * density.density).roundToInt().coerceAtLeast(0))
        isNearBottom = false
        lastSeenMaxSeq = uiState.entries.lastOrNull()?.seq ?: -1L
        anchorRestored = true
      } else if (uiState.hasMore && !uiState.isLoadingOlder && anchorFetchAttempts < 5) {
        anchorFetchAttempts += 1
        controller.loadOlder()
      } else if (!uiState.isLoadingOlder) {
        scrollToTrueBottom(listState, lastListIndex)
        isNearBottom = true
        lastSeenMaxSeq = uiState.entries.lastOrNull()?.seq ?: -1L
        anchorRestored = true
      }
    }
  }

  LaunchedEffect(baseTimeline) {
    val (anchorKey, offsetPx) = pendingPrependAnchor ?: return@LaunchedEffect
    val idx = baseTimeline.indexOfFirst { it.anchorKey == anchorKey }
    if (idx >= 0) listState.scrollToItem(idx + if (uiState.hasMore) 1 else 0, offsetPx)
    pendingPrependAnchor = null
  }

  // Re-pin to true bottom when the area clear of the header and dock resizes
  // (keyboard open/close, fold resize, a taller dock) while pinned.
  val latestTotalItems by rememberUpdatedState(totalTimelineItems)
  val latestLastIndex by rememberUpdatedState(lastListIndex)
  var lastViewportHeight by remember { mutableIntStateOf(0) }
  LaunchedEffect(listState, uiState.historyEpoch) {
    snapshotFlow {
      val layout = listState.layoutInfo
      ChatChromeGeometry.clearViewportPx(layout.viewportSize.height, layout.beforeContentPadding, layout.afterContentPadding)
    }
      .distinctUntilChanged()
      .collect { height ->
        if (height > 0 && lastViewportHeight > 0 && height != lastViewportHeight && anchorRestored && isNearBottom && latestTotalItems > 0) {
          scrollToTrueBottom(listState, latestLastIndex)
        }
        if (height > 0) lastViewportHeight = height
      }
  }

  val bottomThresholdPx = with(density) { BOTTOM_PIN_DP.toPx() }
  LaunchedEffect(listState, density.density, bottomThresholdPx, uiState.historyEpoch) {
    snapshotFlow {
      val layout = listState.layoutInfo
      val visible = layout.visibleItemsInfo
      // Observe readiness here: the coroutine usually starts before history arrives.
      if (!anchorRestored || uiState.loadError != null || layout.totalItemsCount == 0 || visible.isEmpty()) {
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
        val first = visible.firstOrNull { (it.key as? String)?.startsWith("__") != true }
        val offsetDp = first?.let { (-it.offset).coerceAtLeast(0) / density.density } ?: 0f
        Triple(nearBottom, first?.key as? String, offsetDp)
      }
    }.distinctUntilChanged().collect { snapshot ->
      if (snapshot == null) return@collect
      val (nearBottom, firstKey, offsetDp) = snapshot
      // A smaller viewport or a new reply can push the last row off screen
      // before the follow-up scroll runs. Only a scroll should unpin the reader.
      if (isNearBottom && !nearBottom && !listState.isScrollInProgress) return@collect
      isNearBottom = nearBottom
      if (nearBottom) unreadCount = 0
      val next = if (nearBottom) ReadingAnchor.Bottom else ReadingAnchor(firstKey, offsetDp, false)
      memoryStore.saveReadingAnchor(scopeKey, next)
    }
  }

  // A confirmed row can replace a live one without changing the visible count or
  // text length. Observe the rendered tail, not its size. Only a fresh send may
  // override a reader who has since scrolled up to an earlier message.
  var handledSendNonce by remember { mutableStateOf(0L) }
  val tail = baseTimeline.lastOrNull()
  val sendNonce = uiState.recentSentNonce
  val restoredBeforeUpdate = anchorRestored
  LaunchedEffect(tail, uiState.liveText, sendNonce) {
    if (!restoredBeforeUpdate || totalTimelineItems == 0) return@LaunchedEffect
    val maxSeq = uiState.entries.lastOrNull()?.seq ?: -1L
    val hasNewEntries = maxSeq > lastSeenMaxSeq
    val sentJustArrived = sendNonce != handledSendNonce &&
      uiState.recentSentAnchorKey != null && tail?.anchorKey == uiState.recentSentAnchorKey
    handledSendNonce = sendNonce
    if (isNearBottom || sentJustArrived) {
      scrollToTrueBottom(listState, lastListIndex)
      unreadCount = 0
    } else if (hasNewEntries && lastSeenMaxSeq >= 0L) {
      unreadCount += uiState.entries.count { it.seq > lastSeenMaxSeq && (it is TranscriptEntry.HumanMessage || it is TranscriptEntry.CommodoreText) }
    }
    if (hasNewEntries) lastSeenMaxSeq = maxSeq
  }

  LaunchedEffect(ownerRequest?.value) {
    val request = ownerRequest?.value ?: return@LaunchedEffect
    val incoming = request.draft?.trim().orEmpty()
    if (incoming.isNotEmpty() && uiState.canCompose) {
      controller.applyOwnerDraft(incoming, preserveExisting = true)
    }
    val targetObjectiveId = request.objectiveId
    if (!targetObjectiveId.isNullOrBlank() &&
      isValidObjectiveId(targetObjectiveId) &&
      session.isValid &&
      session.accessGrade == ConsoleEntry.ACCESS_FULL &&
      session.activeConsoleId == scopeKey.consoleId
    ) {
      onOpenObjective?.invoke(targetObjectiveId)
    }
    ownerRequest.value = null
  }

  // Composer @ / / deck data (lazily loaded only when a deck opens).
  var deckVisible by remember { mutableStateOf(false) }
  var decisionExpanded by remember { mutableStateOf(false) }
  var deckMode by remember { mutableStateOf<String?>(null) }
  var triggerAtNonce by remember { mutableStateOf(0L) }
  var moreMenuOpen by remember { mutableStateOf(false) }
  var installedPlugins by remember(scopeKey.consoleId, session.sessionKey) { mutableStateOf<List<String>>(emptyList()) }
  var pluginsLoaded by remember(scopeKey.consoleId, session.sessionKey) { mutableStateOf(false) }
  var slashCommodoreView by remember(scopeKey, session.sessionKey) { mutableStateOf<ProfileCommodoreView?>(null) }
  var slashModelRoster by remember(scopeKey.consoleId, session.sessionKey) { mutableStateOf<List<ProfileModelGroup>>(emptyList()) }
  var isLoadingSlashModels by remember(scopeKey, session.sessionKey) { mutableStateOf(false) }
  var slashActionNotice by remember(scopeKey, session.sessionKey) { mutableStateOf<String?>(null) }
  val profileApi = remember(session) { ProfileApi(session) }
  val languageCode = if (strings.isKo) "ko" else "en"

  LaunchedEffect(deckMode, scopeKey, session.sessionKey) {
    if (deckMode == "at" && !pluginsLoaded && !readOnly && session.isValid) {
      pluginsLoaded = true
      installedPlugins = session.listGlobalInstalledPlugins()
    }
    if (deckMode == "slash" && !readOnly && session.isValid) {
      if (slashCommodoreView == null || slashModelRoster.isEmpty()) {
        isLoadingSlashModels = true
        try {
          if (slashCommodoreView == null) {
            slashCommodoreView = runCatching { profileApi.loadState(scopeKey.commodoreId, languageCode) }.getOrNull()
          }
          if (slashModelRoster.isEmpty()) {
            slashModelRoster = runCatching { profileApi.loadModelRoster("agent") }.getOrDefault(emptyList())
          }
        } finally {
          isLoadingSlashModels = false
        }
      }
    }
  }

  val commodoresById = remember(commodores) { commodores.associateBy { it.id } }
  val resolveCommodorePreview: (String) -> CommodoreLinkPreview? = remember(commodoresById) {
    { id ->
      commodoresById[id]?.let { item ->
        val subtitle = item.theaters.mapNotNull { it.label.takeIf(String::isNotBlank) }.joinToString(" · ")
          .takeIf(String::isNotBlank)
        CommodoreLinkPreview(id = item.id, title = item.name, subtitle = subtitle)
      }
    }
  }
  val openUiCommodoreAvatar: @Composable (String, String, Dp) -> Unit = remember(avatarLooks, commodoresById) {
    { id, fallback, size ->
      val item = commodoresById[id]
      MongleAvatarView(
        commodoreId = id,
        avatarLooks = avatarLooks,
        runPhase = item?.runPhase,
        runStep = item?.runStep,
        fallbackInitial = fallback,
        size = size,
      )
    }
  }
  val referenceCandidates = remember(scopeKey.commodoreId, commodores, activeObjectives, installedPlugins) {
    buildCommodoreReferenceCandidates(
      currentCommodoreId = scopeKey.commodoreId,
      commodores = commodores,
      activeObjectives = activeObjectives,
      installedPlugins = installedPlugins,
    )
  }

  // Home reserves tabs on phones; on split screens the pane reaches the bottom edge.
  // Only the part of the keyboard or navigation bar overlapping this pane is ours.
  val root = LocalView.current.rootView
  var belowPanePx by remember { mutableIntStateOf(0) }
  val bottomOverlapPx = ChatChromeGeometry.bottomOverlapPx(
    imeBottomPx = WindowInsets.ime.getBottom(density),
    navigationBottomPx = WindowInsets.navigationBars.getBottom(density),
    belowPanePx = belowPanePx,
  )
  // The header and dock float over the transcript (6272638ac). The list fills the pane
  // and pads its first and last rows clear of them, so the body runs behind both edges.
  val pageColor = chatPageColor(isDarkTheme)
  val chromeTop = LocalChatChromeTop.current
  var paneHeightPx by remember { mutableIntStateOf(0) }
  var dockHeightPx by remember { mutableIntStateOf(0) }
  val dockHeight = with(density) { dockHeightPx.toDp() }
  val maxDecisionCardHeight = remember(paneHeightPx, bottomOverlapPx, chromeTop, density) {
    if (paneHeightPx <= 0) {
      480.dp
    } else {
      val availableDp = with(density) { (paneHeightPx - bottomOverlapPx).coerceAtLeast(0).toDp() }
      // Reserve header (`chromeTop`), collapsed decision bar (~48dp), composer (~64dp), and gaps (~28dp).
      (availableDp - chromeTop - 140.dp).coerceAtLeast(180.dp)
    }
  }
  Box(
    modifier = modifier.fillMaxSize().background(pageColor)
      .windowInsetsPadding(WindowInsets.navigationBars.only(WindowInsetsSides.Horizontal))
      .onGloballyPositioned { pane ->
        paneHeightPx = pane.size.height
        belowPanePx = (root.height - pane.positionInWindow().y.roundToInt() - pane.size.height).coerceAtLeast(0)
      }
      .padding(bottom = with(density) { bottomOverlapPx.toDp() }),
  ) {
    val baseBodyStyle = MaterialTheme.typography.bodyMedium
    val bubbleBodyStyle = remember(baseBodyStyle) { baseBodyStyle.copy(fontSize = 16.sp, lineHeight = 24.sp) }
    BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
      val available = maxWidth - 32.dp
      val humanWidth = minOf(CHAT_MAX_BUBBLE_DP, available * 0.82f, available - 48.dp).coerceAtLeast(0.dp)
      val agentWidth = minOf(CHAT_MAX_BUBBLE_DP, available - 36.dp).coerceAtLeast(0.dp)
      when {
        uiState.isInitialLoading && totalTimelineItems == 0 -> {
          Box(Modifier.fillMaxSize().padding(top = chromeTop, bottom = dockHeight), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
              CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onSurfaceVariant)
              Spacer(Modifier.height(10.dp))
              Text(strings.loading, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
          }
        }
        totalTimelineItems == 0 && !hasOwnerDecisions -> {
          Box(
            Modifier.fillMaxSize().padding(top = chromeTop, bottom = dockHeight).padding(horizontal = 24.dp),
            contentAlignment = Alignment.Center,
          ) {
            if (uiState.loadError != null) {
              InlineNoticeBanner(uiState.loadError!!, true, strings.retry, controller::retryLoad, null, null)
            } else {
              Text(strings.empty, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
            }
          }
        }
        else -> {
          LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = chromeTop + 12.dp, bottom = dockHeight + 8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            if (uiState.hasMore) {
              item(key = "__load_older__", contentType = "load_older") {
                Box(Modifier.fillMaxWidth().padding(vertical = 4.dp), contentAlignment = Alignment.Center) {
                  OutlinedButton(
                    onClick = {
                      val first = listState.layoutInfo.visibleItemsInfo.firstOrNull { (it.key as? String)?.startsWith("__") != true }
                      (first?.key as? String)?.let { pendingPrependAnchor = it to (-first.offset).coerceAtLeast(0) }
                      controller.loadOlder()
                    },
                    enabled = !uiState.isLoadingOlder,
                    shape = RoundedCornerShape(999.dp),
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                  ) {
                    if (uiState.isLoadingOlder) {
                      CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp)
                      Spacer(Modifier.width(8.dp))
                      Text(strings.loadingOlder, style = MaterialTheme.typography.labelMedium)
                    } else {
                      Text(strings.loadOlder, style = MaterialTheme.typography.labelMedium)
                    }
                  }
                }
              }
            }
            if (uiState.loadError != null) {
              item(key = "__load_error__", contentType = "load_error") {
                InlineNoticeBanner(uiState.loadError!!, true, strings.retry, controller::retryLoad, null, null)
              }
            }
            items(
              items = baseTimeline,
              key = { it.anchorKey },
              contentType = { item ->
                when (item) {
                  is ConversationTimelineItem.TimeDivider -> "time"
                  is ConversationTimelineItem.SystemNote -> "note"
                  is ConversationTimelineItem.PeerRelayCard -> "relay"
                  is ConversationTimelineItem.ConsultationCard -> "consult"
                  is ConversationTimelineItem.AskRecordCard -> "ask_record"
                  is ConversationTimelineItem.AskAnswerCard -> "ask_answer"
                  is ConversationTimelineItem.MessageBubble -> if (item.isHuman) "human" else "agent"
                }
              },
            ) { item ->
              when (item) {
                is ConversationTimelineItem.TimeDivider -> Box(
                  Modifier.fillMaxWidth().padding(top = 6.dp, bottom = 2.dp).semantics { heading() },
                  contentAlignment = Alignment.Center,
                ) {
                  Text(item.label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                is ConversationTimelineItem.SystemNote -> Box(
                  Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 2.dp),
                  contentAlignment = Alignment.Center,
                ) {
                  Text(
                    item.text,
                    style = MaterialTheme.typography.labelSmall,
                    color = if (item.isWarning) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                  )
                }
                is ConversationTimelineItem.PeerRelayCard -> {
                  val peerItem = commodoresById[item.peerId]
                  val peerName = peerItem?.name?.takeIf(String::isNotBlank) ?: item.peerAlias
                  val openPeer = onOpenCommodore?.takeIf {
                    !readOnly && session.isValid && canOpenCommodore(item.peerId)
                  }
                  PeerRelayRow(
                    item = item,
                    peerName = peerName,
                    avatarLooks = avatarLooks,
                    peerItem = peerItem,
                    strings = strings,
                    onOpenPeer = openPeer?.let { opener -> { opener(item.peerId) } },
                  )
                }
                is ConversationTimelineItem.ConsultationCard -> {
                  val openGoal = onOpenObjective?.takeIf {
                    !readOnly && session.isValid && canOpenObjective(item.objectiveId)
                  }
                  ConsultationRow(
                    item = item,
                    strings = strings,
                    onOpenObjective = openGoal?.let { opener -> { opener(item.objectiveId) } },
                  )
                }
                is ConversationTimelineItem.AskRecordCard -> {
                  val goalId = item.objective?.openableObjectiveId?.takeIf {
                    !readOnly && session.isValid && canOpenObjective(it)
                  }
                  AskRecordRow(
                    item = item,
                    strings = strings,
                    onOpenObjective = if (goalId != null && onOpenObjective != null) ({ onOpenObjective(goalId) }) else null,
                  )
                }
                is ConversationTimelineItem.AskAnswerCard -> {
                  AskAnswerRow(item = item, strings = strings)
                }
                is ConversationTimelineItem.MessageBubble -> {
                  val animateSent = item.isHuman && item.anchorKey == uiState.recentSentAnchorKey && uiState.recentSentNonce > 0L
                  val openObjective: ((String) -> Unit)? = if (
                    onOpenObjective != null &&
                    !item.isStreaming &&
                    showHistory &&
                    !uiState.isRemoved &&
                    session.isValid &&
                    session.accessGrade == ConsoleEntry.ACCESS_FULL &&
                    session.activeConsoleId == scopeKey.consoleId &&
                    session.accountKey == scopeKey.accountKey &&
                    uiState.scope == scopeKey &&
                    uiState.sessionKey == session.sessionKey
                  ) {
                    { objectiveId ->
                      val latest = controller.uiState.value
                      dispatchOpenObjectiveIfAllowed(
                        objectiveId = objectiveId,
                        isStreaming = item.isStreaming,
                        isActive = isActive,
                        resumed = resumed,
                        historyVerified = latest.historyVerified && !latest.isRemoved,
                        historyEpochMatches = uiState.historyEpoch == latest.historyEpoch,
                        sessionValid = session.isValid,
                        isFullAccess = session.accessGrade == ConsoleEntry.ACCESS_FULL,
                        ownerMatches = session.activeConsoleId == scopeKey.consoleId &&
                          session.accountKey == scopeKey.accountKey &&
                          latest.scope == scopeKey &&
                          latest.sessionKey == session.sessionKey,
                        onOpenObjective = onOpenObjective,
                      )
                    }
                  } else null
                  val sessionWritable = session.isValid &&
                    session.accessGrade == ConsoleEntry.ACCESS_FULL &&
                    session.activeConsoleId == scopeKey.consoleId &&
                    session.accountKey == scopeKey.accountKey &&
                    uiState.sessionKey == session.sessionKey
                  // Web: send/draft only on writable records; open checks ownership again at click time.
                  val openUiLive = commodoreOpenUiActionsEnabled(
                    state = uiState,
                    isHuman = item.isHuman,
                    isStreaming = item.isStreaming,
                    sessionWritable = sessionWritable,
                    visible = showHistory && isActive && resumed && !uiState.isRemoved,
                  )
                  val openUiNavigator = CommodoreOpenUiNavigator(
                    ownsObjective = canOpenObjective,
                    listsCommodore = canOpenCommodore,
                    openObjective = openObjective,
                    openCommodore = onOpenCommodore?.takeIf { sessionWritable && !item.isStreaming },
                  )
                  MessageBubbleRow(
                    item = item,
                    openUiPorts = OpenUiPorts(
                      send = if (openUiLive) controller::sendOpenUiReply else null,
                      draft = if (openUiLive) ({ controller.fillDraftFromOpenUi(it) }) else null,
                      canOpen = openUiNavigator::canOpen,
                      open = openUiNavigator::open,
                      resolveObjective = resolveObjective,
                      resolveCommodore = resolveCommodorePreview,
                      commodoreAvatar = openUiCommodoreAvatar,
                      imageLoader = session,
                      // Desktop commodore-chat-pane: only this commodore's own finished replies on a full-access login.
                      openFile = if (!readOnly && sessionWritable && !item.isHuman && !item.isStreaming) {
                        chatFileLinks?.openerFor(scopeKey.commodoreId)
                      } else null,
                    ),
                    commodoreId = scopeKey.commodoreId,
                    commodoreName = uiState.commodoreDisplayName,
                    strings = strings,
                    attachmentTransport = session,
                    attachmentStrings = attachmentStrings,
                    isDarkTheme = isDarkTheme,
                    maxBubbleWidth = if (item.isHuman) humanWidth else agentWidth,
                    bubbleBodyStyle = bubbleBodyStyle,
                    accent = accent,
                    onOpenObjective = openObjective,
                    onOpenCommodore = onOpenCommodore?.takeIf { sessionWritable && !item.isStreaming },
                    onOpenPeerObjective = onOpenPeerObjective?.takeIf { sessionWritable && !item.isStreaming },
                    onQuote = if (uiState.canCompose && !item.isStreaming) controller::addQuote else null,
                    modifier = if (animateSent) sentBubbleMotion(item.anchorKey, uiState.recentSentNonce, reducedMotion) else Modifier,
                  )
                }
              }
            }
            if (liveBlocks.isNotEmpty()) {
              items(
                items = liveBlocks.withIndex().toList(),
                key = { (idx, block) -> "live:${block.reportBlockId ?: block.streamKey}:$idx" },
                contentType = { "agent" },
              ) { (idx, block) ->
                val continued = if (idx > 0) true else (baseTimeline.lastOrNull() as? ConversationTimelineItem.MessageBubble)?.isHuman == false
                val anchorKey = "live:${block.reportBlockId ?: idx}:$idx"
                MessageBubbleRow(
                  item = ConversationTimelineItem.MessageBubble(
                    anchorKey = anchorKey,
                    seq = Long.MAX_VALUE - (liveBlocks.size - idx),
                    at = 0L,
                    isHuman = false,
                    text = block.text,
                    reportObjectives = block.reportObjectives,
                    isContinuedFromSameSpeaker = continued,
                    isStreaming = true,
                  ),
                  openUiPorts = OpenUiPorts(
                    resolveObjective = resolveObjective,
                    resolveCommodore = resolveCommodorePreview,
                    commodoreAvatar = openUiCommodoreAvatar,
                    imageLoader = session,
                  ),
                  commodoreId = scopeKey.commodoreId,
                  commodoreName = uiState.commodoreDisplayName,
                  strings = strings,
                  attachmentTransport = session,
                  attachmentStrings = attachmentStrings,
                  isDarkTheme = isDarkTheme,
                  maxBubbleWidth = agentWidth,
                  bubbleBodyStyle = bubbleBodyStyle,
                  accent = accent,
                )
              }
            }
          }
        }
      }

      androidx.compose.animation.AnimatedVisibility(
        visible = !deckVisible && !decisionExpanded && !isNearBottom && totalTimelineItems > 0,
        enter = fadeIn(tween(if (reducedMotion) REDUCED_FADE_MS else 160)),
        exit = fadeOut(tween(if (reducedMotion) REDUCED_FADE_MS else 140)),
        modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = dockHeight + 10.dp),
      ) {
        Surface(
          onClick = {
            unreadCount = 0
            coroutineScope.launch {
              scrollToTrueBottom(listState, lastListIndex)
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
            Text(strings.unreadJump(unreadCount), style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium), color = MaterialTheme.colorScheme.onSurface)
          }
        }
      }
    }

    val failedOriginal = uiState.failedOriginal
    val canShowFailedOriginal = showHistory && !uiState.isRemoved &&
      session.isValid && session.accessGrade == ConsoleEntry.ACCESS_FULL &&
      !failedOriginal.isNullOrEmpty()
    // Transient UI-only disclosure state (never rememberSaveable): resets closed on re-entry/gap/invalidation.
    var failedOriginalOpen by remember(uiState.historyEpoch, uiState.failedOriginalId) { mutableStateOf(false) }
    var confirmingDiscardOriginal by remember(uiState.historyEpoch, uiState.failedOriginalId) { mutableStateOf(false) }
    LaunchedEffect(canShowFailedOriginal) {
      if (!canShowFailedOriginal) {
        failedOriginalOpen = false
        confirmingDiscardOriginal = false
      }
    }

    val canSkipFailed = uiState.runHasFailedMessage || baseTimeline.any {
      it is ConversationTimelineItem.MessageBubble && it.isHuman && it.deliveryState == MessageDeliveryState.UNDELIVERED
    }

    Column(
      modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth()
        .onSizeChanged { dockHeightPx = it.height }
        .background(pageColor)
        .chatDockFade(pageColor)
        .padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = if (bottomOverlapPx > 0) 8.dp else 6.dp),
      verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      if (showHistory) {
        slashActionNotice?.let { notice ->
          InlineNoticeBanner(notice, false, null, null, strings.dismissAria) { slashActionNotice = null }
        }
        uiState.turnActionError?.let { actionError ->
          InlineNoticeBanner(actionError, true, null, null, strings.dismissAria, controller::dismissTurnActionError)
        }
      }
      if (showHistory) {
        uiState.cliFailureCause?.let { cause ->
          CommodoreCliFailureCard(
            cause = cause,
            isBusy = uiState.isRetryingTurn,
            strings = strings,
            onResend = controller::retryTurnNow,
          )
        }
      }
      if (showHistory && uiState.showRetryBand) {
        ConversationRetryBand(
          phase = uiState.runPhase,
          reason = uiState.runReason,
          nextWakeAt = uiState.runNextWakeAt,
          canSkipFailed = canSkipFailed,
          isBusy = uiState.isRetryingTurn,
          locale = locale,
          strings = strings,
          onRetryNow = controller::retryTurnNow,
          onRetryNewSession = controller::retryTurnNewSession,
          onSkipFailed = controller::skipFailedMessage,
        )
      }
      if (showHistory && uiState.isWorking) {
        uiState.midTurnFollowup?.let { followup ->
          MidTurnFollowupBanner(
            text = if (followup.steered) {
              strings.midTurnFollowupSteered(followup.preview)
            } else {
              strings.midTurnFollowupQueued(followup.preview)
            },
            accent = accent,
          )
        }
        WorkingIndicatorRow(
          label = strings.working(uiState.commodoreDisplayName, uiState.runStep),
          reducedMotion = reducedMotion,
          canStop = false,
          isStopping = uiState.isStoppingTurn,
          strings = strings,
          onStop = controller::stopTurn,
          modifier = Modifier.fillMaxWidth(),
        )
      }
      if (uiState.isRemoved) InlineNoticeBanner(strings.removedBanner, false, null, null, null, null)
      else if (uiState.readOnly) InlineNoticeBanner(strings.readOnlyBanner, false, null, null, null, null)

      val retry = uiState.retryPrompt
      if (showHistory && retry != null) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 8.dp)) {
          Text(strings.retryQuestion, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onBackground)
          Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TextButton(onClick = { controller.cancelRetry(retry) }) { Text(strings.cancelRetry) }
            TextButton(onClick = {
              if (isActive && lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) &&
                session.isValid && session.accessGrade == ConsoleEntry.ACCESS_FULL &&
                session.activeConsoleId == scopeKey.consoleId && session.accountKey == scopeKey.accountKey &&
                controller.scope == scopeKey && controller.sessionKey == session.sessionKey &&
                uiState.draftDocument.value.composition == null) {
                controller.confirmRetry(retry)
              } else {
                controller.cancelRetry(retry)
              }
            }) { Text(strings.sendAgain) }
          }
        }
      } else if (showHistory && !canShowFailedOriginal) {
        uiState.sendError?.let { InlineNoticeBanner(it, true, null, null, strings.dismissAria, controller::dismissSendError) }
      } else if (canShowFailedOriginal) {
        val viewOriginalLabel = if (strings.isKo) "원문 보기" else "View original"
        InlineNoticeBanner(
          text = strings.unconfirmedSend,
          isError = true,
          actionLabel = if (failedOriginalOpen) null else viewOriginalLabel,
          onAction = if (failedOriginalOpen) null else ({
            failedOriginalOpen = true
            confirmingDiscardOriginal = false
          }),
          dismissLabel = null,
          onDismiss = null,
        )
        if (uiState.hasSendableInput && !uiState.isSending && !hasFailedAttachments) {
          Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            TextButton(onClick = {
              failedOriginalOpen = false
              confirmingDiscardOriginal = false
              controller.discardFailedOriginalAndSend(uiState.failedOriginalId)
            }) {
              Text(
                text = strings.discardAndSendCurrent,
                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                color = MaterialTheme.colorScheme.primary,
              )
            }
          }
        }
        if (failedOriginalOpen) {
          FailedOriginalInlinePanel(
            originalText = failedOriginal!!,
            isKo = strings.isKo,
            confirmingDiscard = confirmingDiscardOriginal,
            canSendCurrent = uiState.hasSendableInput && !uiState.isSending && !hasFailedAttachments,
            sendCurrentLabel = strings.discardAndSendCurrent,
            onClose = {
              failedOriginalOpen = false
              confirmingDiscardOriginal = false
            },
            onRequestDiscard = { confirmingDiscardOriginal = true },
            onCancelDiscard = { confirmingDiscardOriginal = false },
            onConfirmDiscard = {
              failedOriginalOpen = false
              confirmingDiscardOriginal = false
              controller.discardFailedOriginal(uiState.failedOriginalId)
            },
            onDiscardAndSendCurrent = {
              failedOriginalOpen = false
              confirmingDiscardOriginal = false
              controller.discardFailedOriginalAndSend(uiState.failedOriginalId)
            },
          )
        }
      }

      if (showHistory && !uiState.isRemoved && session.isValid && attention != null) {
        CommodoreDecisionDock(
          scopeKey = scopeKey,
          attention = attention,
          objectivesById = objectivesById,
          avatarLooks = avatarLooks,
          isBoardMutating = isBoardMutating,
          isKorean = strings.isKo,
          maxExpandedHeight = maxDecisionCardHeight,
          onOpenObjective = onOpenObjective?.takeIf { session.isValid },
          onApproveCriterionProposal = onApproveCriterionProposal?.takeIf { !readOnly && session.isValid },
          onApproveAllCriterionProposals = onApproveAllCriterionProposals?.takeIf { !readOnly && session.isValid },
          onRejectCriterionProposal = onRejectCriterionProposal?.takeIf { !readOnly && session.isValid },
          onCompleteObjective = onCompleteObjective?.takeIf { !readOnly && session.isValid },
          onExpandedChanged = { decisionExpanded = it },
        )
      }

      if (showHistory && uiState.canCompose && uiState.quotes.isNotEmpty()) {
        ConversationQuoteTray(
          quotes = uiState.quotes,
          accent = accent,
          strings = strings,
          onRemove = controller::removeQuote,
        )
      }

      if (uiState.canCompose) {
        AttachmentDraftStrip(
          state = attachmentState,
          strings = attachmentStrings,
        )
      }

      val canSendEffective = uiState.canSendNow && !hasFailedAttachments
      val canAttachMore = uiState.canCompose && !uiState.isSending && attachmentState.canAddMore
      val pasteClipboardQuote: () -> Unit = {
        val clip = clipboard.getText()?.text?.trim().orEmpty()
        if (clip.isNotEmpty()) {
          controller.addQuote(
            ConversationQuote(
              excerpt = clip,
              sourceLabel = strings.clipboardQuoteSource,
            ),
          )
        }
      }
      val atTotalFull = uiState.draftDocument.chips.size >= MAX_COMMODORE_REFERENCES ||
        uiState.draftDocument.entityCount >= MAX_COMMODORE_ENTITY_REFERENCES
      ReferenceComposer(
        document = uiState.draftDocument,
        candidates = referenceCandidates,
        onEdit = controller::onDraftDocumentChanged,
        accent = accent,
        placeholder = when {
          uiState.readOnly -> strings.readOnlyPlaceholder
          uiState.quotes.isNotEmpty() -> strings.quotePlaceholder
          else -> strings.placeholder
        },
        composerLabel = strings.composerAria,
        pickLabel = strings.mentionAria,
        canSend = canSendEffective,
        onSend = controller::sendDraft,
        onPickerVisibility = { deckVisible = it },
        enabled = uiState.canCompose,
        showAtButton = false,
        focusNonce = uiState.composerFocusNonce,
        triggerAtNonce = triggerAtNonce,
        referenceLimits = COMMODORE_REFERENCE_LIMITS,
        onDeckModeChanged = { deckMode = it },
        atDeckNote = if (atTotalFull) {
          strings.referenceLimitNote(MAX_COMMODORE_REFERENCES, MAX_COMMODORE_ENTITY_REFERENCES)
        } else null,
        atSectionsProvider = { query ->
          val hasClip = clipboard.getText()?.text?.isNotBlank() == true
          buildCommodoreAtDeckSections(
            query = query,
            document = uiState.draftDocument,
            currentCommodoreId = scopeKey.commodoreId,
            currentCommodoreName = uiState.commodoreDisplayName,
            commodores = commodores,
            activeObjectives = activeObjectives,
            installedPlugins = installedPlugins,
            avatarLooks = avatarLooks,
            strings = strings,
            canAttachImage = canAttachMore,
            onAttachImage = {
              controller.onDraftDocumentChanged(uiState.draftDocument.clearToken())
              launchImagePicker()
            },
            canPasteQuote = hasClip,
            onPasteQuote = {
              controller.onDraftDocumentChanged(uiState.draftDocument.clearToken())
              pasteClipboardQuote()
            },
            onPickCandidate = { candidate ->
              controller.onDraftDocumentChanged(
                uiState.draftDocument.select(candidate, COMMODORE_REFERENCE_LIMITS),
              )
            },
          )
        },
        slashSectionsProvider = { _ ->
          buildCommodoreSlashDeckSections(
            strings = strings,
            commodoreView = slashCommodoreView,
            agentRoster = slashModelRoster,
            isLoadingModels = isLoadingSlashModels,
            canClear = uiState.canCompose,
            onClear = {
              controller.onDraftDocumentChanged(uiState.draftDocument.clearToken())
              controller.requestClearHistory()
            },
            onSelectModel = { modelId, defaultEffort ->
              controller.onDraftDocumentChanged(uiState.draftDocument.clearToken())
              val currentEffort = slashCommodoreView?.let {
                it.state.effort?.takeIf(String::isNotBlank) ?: it.defaults.effort
              } ?: defaultEffort ?: "high"
              val nextEffort = defaultEffort ?: currentEffort
              coroutineScope.launch {
                runCatching {
                  profileApi.updateCoordinates(
                    commodoreId = scopeKey.commodoreId,
                    model = modelId,
                    effort = nextEffort,
                    speed = slashCommodoreView?.state?.speed,
                    language = languageCode,
                  )
                }.onSuccess { updated ->
                  slashCommodoreView = updated
                  slashActionNotice = null
                }.onFailure { err ->
                  slashActionNotice = strings.loadErrorMessage(err)
                }
              }
            },
            onSelectEffort = { effort ->
              controller.onDraftDocumentChanged(uiState.draftDocument.clearToken())
              val currentModel = slashCommodoreView?.let {
                it.state.model?.takeIf(String::isNotBlank) ?: it.defaults.model
              } ?: return@buildCommodoreSlashDeckSections
              coroutineScope.launch {
                runCatching {
                  profileApi.updateCoordinates(
                    commodoreId = scopeKey.commodoreId,
                    model = currentModel,
                    effort = effort,
                    speed = slashCommodoreView?.state?.speed,
                    language = languageCode,
                  )
                }.onSuccess { updated ->
                  slashCommodoreView = updated
                  slashActionNotice = null
                }.onFailure { err ->
                  slashActionNotice = strings.loadErrorMessage(err)
                }
              }
            },
          )
        },
        avatar = { candidate, size ->
          ReferenceCandidateAvatar(candidate, avatarLooks, commodoresById, size)
        },
        tray = {},
        leading = {
          if (uiState.canCompose) {
            Box {
              IconButton(
                onClick = { moreMenuOpen = true },
                enabled = !uiState.isSending,
                modifier = Modifier.size(40.dp),
              ) {
                Icon(Icons.Outlined.Add, strings.composerMoreAria, Modifier.size(22.dp))
              }
              DropdownMenu(
                expanded = moreMenuOpen,
                onDismissRequest = { moreMenuOpen = false },
                properties = PopupProperties(focusable = false),
              ) {
                DropdownMenuItem(
                  text = { Text(strings.menuAttachImage) },
                  leadingIcon = { Icon(Icons.Outlined.Image, null, Modifier.size(18.dp)) },
                  enabled = canAttachMore,
                  onClick = {
                    moreMenuOpen = false
                    launchImagePicker()
                  },
                )
                DropdownMenuItem(
                  text = { Text(strings.menuInsertMention) },
                  leadingIcon = { Icon(Icons.Outlined.AlternateEmail, null, Modifier.size(18.dp)) },
                  onClick = {
                    moreMenuOpen = false
                    triggerAtNonce += 1L
                  },
                )
                if (clipboard.getText()?.text?.isNotBlank() == true) {
                  DropdownMenuItem(
                    text = { Text(strings.menuPasteQuote) },
                    leadingIcon = { Icon(Icons.Outlined.FormatQuote, null, Modifier.size(18.dp)) },
                    onClick = {
                      moreMenuOpen = false
                      pasteClipboardQuote()
                    },
                  )
                }
                DropdownMenuItem(
                  text = { Text(strings.menuClearHistory, color = MaterialTheme.colorScheme.error) },
                  leadingIcon = { Icon(Icons.Outlined.DeleteOutline, null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.error) },
                  onClick = {
                    moreMenuOpen = false
                    controller.requestClearHistory()
                  },
                )
              }
            }
          }
        },
        trailing = {
          Spacer(Modifier.width(4.dp))
          val showStopInComposer = uiState.isWorking && !uiState.hasSendableInput && !uiState.isSending && uiState.canCompose
          if (showStopInComposer) {
            IconButton(
              onClick = controller::stopTurn,
              enabled = !uiState.isStoppingTurn,
              modifier = Modifier.size(44.dp).semantics {
                contentDescription = if (uiState.isStoppingTurn) strings.stoppingTurn else strings.stopTurn
              },
            ) {
              Box(
                modifier = Modifier
                  .size(34.dp)
                  .clip(CircleShape)
                  .background(MaterialTheme.colorScheme.errorContainer),
                contentAlignment = Alignment.Center,
              ) {
                if (uiState.isStoppingTurn) {
                  CircularProgressIndicator(
                    Modifier.size(16.dp),
                    strokeWidth = 2.dp,
                    color = MaterialTheme.colorScheme.onErrorContainer,
                  )
                } else {
                  Icon(
                    Icons.Rounded.Stop,
                    null,
                    Modifier.size(18.dp),
                    tint = MaterialTheme.colorScheme.onErrorContainer,
                  )
                }
              }
            }
          } else {
            IconButton(
              onClick = { if (canSendEffective) controller.sendDraft() },
              enabled = canSendEffective,
              modifier = Modifier.size(44.dp).semantics {
                contentDescription = if (uiState.isSending) strings.sendingAria else strings.sendAria
              },
            ) {
              Box(
                modifier = Modifier
                  .size(34.dp)
                  .clip(CircleShape)
                  .background(accent.button.copy(alpha = if (canSendEffective || uiState.isSending) 1f else 0.5f)),
                contentAlignment = Alignment.Center,
              ) {
                if (uiState.isSending) {
                  CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = accent.icon)
                } else {
                  Icon(
                    Icons.Rounded.ArrowUpward,
                    null,
                    Modifier.size(18.dp),
                    tint = accent.icon.copy(alpha = if (canSendEffective) 1f else 0.5f),
                  )
                }
              }
            }
          }
        },
      )
    }

    if (uiState.isConfirmingClearHistory) {
      AlertDialog(
        onDismissRequest = controller::cancelClearHistory,
        title = { Text(strings.clearHistoryConfirmTitle) },
        text = { Text(strings.clearHistoryConfirmMessage) },
        confirmButton = {
          TextButton(onClick = controller::confirmClearHistory) {
            Text(
              text = strings.clearHistoryConfirmAction,
              color = MaterialTheme.colorScheme.error,
              fontWeight = FontWeight.SemiBold,
            )
          }
        },
        dismissButton = {
          TextButton(onClick = controller::cancelClearHistory) {
            Text(strings.cancelRetry)
          }
        },
      )
    }
  }
}

/**
 * Scrolls to the actual bottom edge of [targetIndex], even when the last reply is taller than the viewport.
 */
private suspend fun scrollToTrueBottom(listState: LazyListState, targetIndex: Int) {
  listState.scrollToItem(targetIndex, Int.MAX_VALUE / 2)
  val layout = listState.layoutInfo
  val last = layout.visibleItemsInfo.lastOrNull() ?: return
  if (last.index == targetIndex) {
    val overflow = ChatChromeGeometry.lastRowOverflowPx(last.offset + last.size, layout.viewportEndOffset, layout.afterContentPadding)
    if (overflow > 0) listState.scrollBy(overflow.toFloat())
  }
}

@Composable
private fun sentBubbleMotion(
  anchorKey: String,
  sentNonce: Long,
  reducedMotion: Boolean,
): Modifier {
  val density = LocalDensity.current
  val progress = remember(anchorKey, sentNonce) { Animatable(0f) }
  LaunchedEffect(anchorKey, sentNonce, reducedMotion) {
    progress.snapTo(0f)
    progress.animateTo(
      1f,
      if (reducedMotion) tween(REDUCED_FADE_MS) else tween(SENT_BUBBLE_MS, easing = SentBubbleEasing),
    )
  }
  val travelPx = with(density) { 52.dp.toPx() }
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

@OptIn(ExperimentalLayoutApi::class, ExperimentalFoundationApi::class)
@Composable
internal fun MessageBubbleRow(
  item: ConversationTimelineItem.MessageBubble,
  commodoreId: String,
  commodoreName: String,
  strings: ConversationStrings,
  attachmentTransport: AttachmentTransport?,
  attachmentStrings: AttachmentStrings,
  isDarkTheme: Boolean,
  maxBubbleWidth: Dp,
  bubbleBodyStyle: TextStyle,
  accent: ConversationAccent,
  onOpenObjective: ((String) -> Unit)? = null,
  onOpenCommodore: ((String) -> Unit)? = null,
  onOpenPeerObjective: ((String, String) -> Unit)? = null,
  onQuote: ((ConversationQuote) -> Unit)? = null,
  openUiPorts: OpenUiPorts = OpenUiPorts(),
  modifier: Modifier = Modifier,
  admiralSessionKey: String? = null,
) {
  val clipboard = LocalClipboardManager.current
  var menuExpanded by remember { mutableStateOf(false) }
  val pending = item.deliveryState == MessageDeliveryState.PENDING
  val (agentFill, agentInk) = chatAgentBubbleColors(isDarkTheme)
  val speaker = if (item.isHuman) strings.humanLabel else commodoreName
  val openable = onOpenObjective != null && !item.isStreaming
  val hasInteractiveRefs = (openable || onOpenCommodore != null || onOpenPeerObjective != null) && !item.isStreaming && (
    (openable && item.leadingObjective?.openableObjectiveId != null) ||
      item.segments.any { seg ->
        seg is ConversationMessageSegment.Reference && (
          (openable && seg.kind == ConversationReferenceKind.OBJECTIVE && seg.openableObjectiveId != null) ||
            (onOpenPeerObjective != null && seg.kind == ConversationReferenceKind.PEER_OBJECTIVE && seg.openableObjectiveId != null && seg.commodoreId != null) ||
            (onOpenCommodore != null && seg.kind == ConversationReferenceKind.COMMODORE && !seg.id.isNullOrBlank())
          )
      } ||
      (openable && item.reportObjectives.any { it.openableObjectiveId != null })
    )
  val hasOpenUi = !item.isHuman && remember(item.text) {
    splitOpenUiSegments(item.text).any { it is OpenUiSegment.Block }
  }
  val a11y = remember(speaker, item.text, item.reportObjectives, item.deliveryNote, item.isStreaming, strings) {
    buildString {
      append(speaker).append(": ")
      item.reportObjectives.forEachIndexed { index, goal ->
        if (index > 0) append(", ")
        append(strings.reportObjectiveText(goal))
      }
      if (item.reportObjectives.isNotEmpty() && item.text.isNotEmpty()) append(", ")
      append(item.text)
      item.deliveryNote?.let { append(", ").append(it) }
      if (item.isStreaming) append(", ").append(strings.streaming)
    }
  }

  Column(
    modifier = modifier
      .fillMaxWidth()
      .padding(top = if (item.isContinuedFromSameSpeaker && !item.isHuman) 0.dp else 6.dp),
    horizontalAlignment = if (item.isHuman) Alignment.End else Alignment.Start,
  ) {
    val previewTargets = remember(item.messageId, item.attachments, commodoreId, admiralSessionKey) {
      val msgId = item.messageId
      if (!msgId.isNullOrBlank() && item.attachments.isNotEmpty()) {
        item.attachments.map {
          if (admiralSessionKey != null) AttachmentPreviewTarget.Admiral(msgId, it.id, admiralSessionKey)
          else AttachmentPreviewTarget.Commodore(commodoreId, msgId, it.id)
        }
      } else emptyList()
    }
    val hasBubbleActions = item.text.isNotBlank() && (!item.isStreaming)
    val surfaceModifier = Modifier
      .widthIn(max = maxBubbleWidth)
      .let {
        if (hasBubbleActions) {
          it.combinedClickable(
            onClick = {},
            onLongClick = { menuExpanded = true },
          )
        } else it
      }
      // An OpenUI reply keeps its buttons and fields as separate nodes and never reads the fence source aloud.
      .let { if (hasInteractiveRefs || hasOpenUi) it else it.semantics(mergeDescendants = true) { contentDescription = a11y } }
    val inkColor = if (item.isHuman) accent.ink else agentInk
    Box {
      Surface(
        color = if (item.isHuman) accent.bubble else agentFill,
        shape = chatBubbleShape(isDarkTheme),
        modifier = surfaceModifier,
      ) {
        Column(
          modifier = Modifier.padding(horizontal = 16.dp, vertical = if (item.isHuman) 11.dp else 12.dp),
          verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          if (item.isHuman && previewTargets.isNotEmpty()) {
            AttachmentMessageStrip(
              targets = previewTargets,
              transport = attachmentTransport,
              strings = attachmentStrings,
            )
          } else if (item.isHuman && item.attachments.isNotEmpty()) {
            Text(
              text = strings.attachmentsCount(item.attachments.size),
              style = MaterialTheme.typography.labelMedium,
              color = inkColor.copy(alpha = 0.85f),
            )
          }

          if (item.isHuman && item.quotes.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
              for (quote in item.quotes) {
                Surface(
                  color = inkColor.copy(alpha = 0.08f),
                  shape = RoundedCornerShape(10.dp),
                ) {
                  Row(
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                  ) {
                    Box(
                      Modifier
                        .width(2.5.dp)
                        .height(30.dp)
                        .clip(RoundedCornerShape(2.dp))
                        .background(inkColor.copy(alpha = 0.45f)),
                    )
                    Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
                      Text(
                        text = quote.sourceLabel,
                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = inkColor.copy(alpha = 0.75f),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                      )
                      Text(
                        text = quote.excerpt,
                        style = MaterialTheme.typography.bodySmall,
                        color = inkColor.copy(alpha = 0.9f),
                        maxLines = 3,
                        overflow = TextOverflow.Ellipsis,
                      )
                      if (!quote.note.isNullOrBlank()) {
                        Text(
                          text = quote.note,
                          style = MaterialTheme.typography.labelSmall,
                          color = inkColor.copy(alpha = 0.75f),
                        )
                      }
                    }
                  }
                }
              }
            }
          }
        if (!item.isHuman && item.reportObjectives.isNotEmpty()) {
          FlowRow(
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
          ) {
            for (goal in item.reportObjectives) {
              val goalId = if (openable) goal.openableObjectiveId else null
              val line = remember(goal, goalId, strings, isDarkTheme) {
                buildAnnotatedString {
                  append(strings.reportObjectiveText(goal))
                  if (goalId != null) {
                    addStyle(SpanStyle(textDecoration = TextDecoration.Underline), 0, goal.title.length)
                  }
                  if (length > goal.title.length) {
                    val color = when (goal.state) {
                      "planning", "started", "steer", "extend", "followup_retry" ->
                        if (isDarkTheme) Color(0xFF85D1FF) else Color(0xFF00528C)
                      else -> if (isDarkTheme) Color(0xFFC7C7C7) else Color(0xFF575757)
                    }
                    addStyle(SpanStyle(color = color, fontWeight = FontWeight.Medium), goal.title.length, length)
                  }
                }
              }
              val goalModifier = if (goalId != null) {
                Modifier.clickable(role = Role.Button) { onOpenObjective?.invoke(goalId) }
              } else {
                Modifier
              }
              Text(
                text = line,
                style = MaterialTheme.typography.labelMedium,
                color = inkColor,
                modifier = goalModifier,
              )
            }
          }
        }

        if (item.isHuman && openable && item.leadingObjective != null) {
          val leadingId = item.leadingObjective.openableObjectiveId
          val leadingStyle = bubbleBodyStyle.copy(
            fontWeight = FontWeight.Medium,
            textDecoration = if (leadingId != null) TextDecoration.Underline else TextDecoration.None,
          )
          val leadingModifier = if (leadingId != null) {
            Modifier.clickable(role = Role.Button) { onOpenObjective?.invoke(leadingId) }
          } else {
            Modifier
          }
          Text(
            text = "[${item.leadingObjective.title}]",
            style = leadingStyle,
            color = inkColor,
            modifier = leadingModifier,
          )
        }

        if (item.isHuman && item.segments.any { it is ConversationMessageSegment.Reference }) {
          val linkStyles = TextLinkStyles(
            style = SpanStyle(textDecoration = TextDecoration.Underline, fontWeight = FontWeight.SemiBold),
          )
          val chipStyle = SpanStyle(
            fontWeight = FontWeight.SemiBold,
            background = inkColor.copy(alpha = 0.16f),
          )
          val annotated = remember(item.segments, onOpenObjective, onOpenCommodore, onOpenPeerObjective, openable, linkStyles, chipStyle) {
            buildAnnotatedString {
              for (seg in item.segments) {
                when (seg) {
                  is ConversationMessageSegment.Text -> append(seg.text)
                  is ConversationMessageSegment.Reference -> {
                    val refId = seg.openableObjectiveId
                    val peerOwner = seg.commodoreId
                    val refCommodoreId = seg.id
                    when {
                      openable && seg.kind == ConversationReferenceKind.OBJECTIVE && refId != null -> {
                        withLink(LinkAnnotation.Clickable(tag = "objective:$refId", styles = linkStyles) {
                          onOpenObjective?.invoke(refId)
                        }) {
                          pushStyle(chipStyle)
                          append(" @${seg.title} ")
                          pop()
                        }
                      }
                      !item.isStreaming && onOpenPeerObjective != null && seg.kind == ConversationReferenceKind.PEER_OBJECTIVE && refId != null && peerOwner != null -> {
                        withLink(LinkAnnotation.Clickable(tag = "peerObjective:$peerOwner:$refId", styles = linkStyles) {
                          onOpenPeerObjective.invoke(peerOwner, refId)
                        }) {
                          pushStyle(chipStyle)
                          append(" @${seg.title} ")
                          pop()
                        }
                      }
                      !item.isStreaming && onOpenCommodore != null && seg.kind == ConversationReferenceKind.COMMODORE && !refCommodoreId.isNullOrBlank() -> {
                        withLink(LinkAnnotation.Clickable(tag = "commodore:$refCommodoreId", styles = linkStyles) {
                          onOpenCommodore.invoke(refCommodoreId)
                        }) {
                          pushStyle(chipStyle)
                          append(" @${seg.title} ")
                          pop()
                        }
                      }
                      else -> {
                        pushStyle(chipStyle)
                        append(" @${seg.title} ")
                        pop()
                      }
                    }
                  }
                }
              }
            }
          }
          Text(
            text = annotated,
            style = bubbleBodyStyle,
            color = inkColor,
          )
        } else if (item.isHuman && openable && item.leadingObjective != null) {
          val inlinePlain = remember(item.segments) {
            buildString {
              for (seg in item.segments) {
                when (seg) {
                  is ConversationMessageSegment.Text -> append(seg.text)
                  is ConversationMessageSegment.Reference -> append('@').append(seg.title)
                }
              }
            }
          }
          if (inlinePlain.isNotEmpty()) {
            Text(
              text = inlinePlain,
              style = bubbleBodyStyle,
              color = inkColor,
            )
          }
        } else if (item.text.isNotEmpty()) {
          if (item.isHuman) {
            Text(
              text = item.text,
              style = bubbleBodyStyle,
              color = inkColor,
            )
          } else {
            OpenUiMessageBody(raw = item.text, streaming = item.isStreaming, ports = openUiPorts) { segment ->
              MarkdownBody(text = segment, style = bubbleBodyStyle, color = inkColor)
            }
          }
        }
        if (!item.isHuman && item.readMedia.isNotEmpty()) {
          FlowRow(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
          ) {
            for (media in item.readMedia) {
              Surface(
                shape = RoundedCornerShape(999.dp),
                color = inkColor.copy(alpha = 0.08f),
                border = BorderStroke(1.dp, inkColor.copy(alpha = 0.16f)),
              ) {
                Row(
                  modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                  Icon(
                    imageVector = if (media.recording) Icons.Outlined.Videocam else Icons.Outlined.Image,
                    contentDescription = null,
                    modifier = Modifier.size(14.dp),
                    tint = inkColor.copy(alpha = 0.78f),
                  )
                  Text(
                    text = if (media.recording) strings.readMediaRecording else strings.readMediaImage,
                    style = MaterialTheme.typography.labelSmall,
                    color = inkColor.copy(alpha = 0.85f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                  )
                }
              }
            }
          }
        }
      }
      }
      if (hasBubbleActions) {
        DropdownMenu(
          expanded = menuExpanded,
          onDismissRequest = { menuExpanded = false },
          properties = PopupProperties(focusable = false),
        ) {
          if (onQuote != null) {
            DropdownMenuItem(
              text = { Text(strings.quoteAction) },
              leadingIcon = { Icon(Icons.Outlined.FormatQuote, null, Modifier.size(18.dp)) },
              onClick = {
                menuExpanded = false
                onQuote(
                  ConversationQuote(
                    excerpt = item.text,
                    sourceLabel = if (item.isHuman) strings.humanLabel else commodoreName,
                  ),
                )
              },
            )
          }
          DropdownMenuItem(
            text = { Text(strings.copyAction) },
            leadingIcon = { Icon(Icons.Outlined.ContentCopy, null, Modifier.size(18.dp)) },
            onClick = {
              menuExpanded = false
              clipboard.setText(AnnotatedString(item.text))
            },
          )
        }
      }
    }
    if (item.isHuman && item.deliveryNote != null) {
      Spacer(Modifier.height(3.dp))
      Text(
        text = item.deliveryNote,
        style = MaterialTheme.typography.labelSmall,
        color = if (pending) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.error,
        modifier = Modifier.padding(end = 6.dp),
      )
    }
  }
}

@Composable
private fun CommodoreCliFailureCard(
  cause: CommodoreCliFailureCause,
  isBusy: Boolean,
  strings: ConversationStrings,
  onResend: () -> Unit,
) {
  val title = if (cause == CommodoreCliFailureCause.MISSING) strings.cliMissingTitle else strings.cliSignedOutTitle
  val body = if (cause == CommodoreCliFailureCause.MISSING) strings.cliMissingBody else strings.cliSignedOutBody
  Surface(
    modifier = Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite },
    shape = RoundedCornerShape(14.dp),
    color = MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.55f),
    border = BorderStroke(1.dp, MaterialTheme.colorScheme.error.copy(alpha = 0.45f)),
  ) {
    Column(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
      verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        Icon(
          Icons.Outlined.ErrorOutline,
          contentDescription = null,
          modifier = Modifier.size(17.dp),
          tint = MaterialTheme.colorScheme.error,
        )
        Text(
          text = title,
          style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.onSurface,
        )
      }
      Text(
        text = body,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
        OutlinedButton(
          onClick = onResend,
          enabled = !isBusy,
          contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
        ) {
          Text(strings.cliResendAction, style = MaterialTheme.typography.labelMedium)
        }
      }
    }
  }
}

@Composable
private fun PeerRelayRow(
  item: ConversationTimelineItem.PeerRelayCard,
  peerName: String,
  avatarLooks: Map<String, AvatarLook>,
  peerItem: CommodoreItem?,
  strings: ConversationStrings,
  onOpenPeer: (() -> Unit)?,
) {
  Surface(
    modifier = Modifier
      .fillMaxWidth()
      .padding(vertical = 2.dp)
      .let { if (onOpenPeer != null) it.clickable(role = Role.Button, onClick = onOpenPeer) else it },
    shape = RoundedCornerShape(14.dp),
    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f),
    border = BorderStroke(
      1.dp,
      if (item.ok) MaterialTheme.colorScheme.outlineVariant else MaterialTheme.colorScheme.error.copy(alpha = 0.45f),
    ),
  ) {
    Column(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 9.dp),
      verticalArrangement = Arrangement.spacedBy(5.dp),
    ) {
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        MongleAvatarView(
          commodoreId = item.peerId,
          avatarLooks = avatarLooks,
          runPhase = peerItem?.runPhase,
          runStep = peerItem?.runStep,
          fallbackInitial = peerName.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "C",
          size = 22.dp,
        )
        Text(
          text = if (item.isReceived) strings.peerReceivedPrefix else strings.peerSentPrefix,
          style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.primary,
          maxLines = 1,
        )
        Text(
          text = peerName,
          style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
      }
      if (item.text.isNotBlank()) {
        Text(
          text = item.text,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurface,
          maxLines = 4,
          overflow = TextOverflow.Ellipsis,
        )
      }
      if (!item.ok && !item.errorNote.isNullOrBlank()) {
        Text(
          text = item.errorNote,
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.error,
        )
      }
    }
  }
}

@Composable
private fun ConsultationRow(
  item: ConversationTimelineItem.ConsultationCard,
  strings: ConversationStrings,
  onOpenObjective: (() -> Unit)?,
) {
  Surface(
    modifier = Modifier
      .fillMaxWidth()
      .padding(vertical = 2.dp)
      .let { if (onOpenObjective != null) it.clickable(role = Role.Button, onClick = onOpenObjective) else it },
    shape = RoundedCornerShape(14.dp),
    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.38f),
    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
  ) {
    Column(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 9.dp),
      verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        Text(
          text = if (item.isReply) strings.consultReplyLabel else strings.consultAskLabel,
          style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.primary,
          maxLines = 1,
        )
        Text(
          text = item.objectiveTitle,
          style = MaterialTheme.typography.labelMedium.copy(
            fontWeight = FontWeight.Medium,
            textDecoration = if (onOpenObjective != null) TextDecoration.Underline else TextDecoration.None,
          ),
          color = MaterialTheme.colorScheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
      }
      Text(
        text = if (item.noAdvice) strings.consultNoAdvice else item.text,
        style = MaterialTheme.typography.bodySmall,
        color = if (item.noAdvice) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
        maxLines = 4,
        overflow = TextOverflow.Ellipsis,
      )
    }
  }
}

@Composable
private fun AskRecordRow(
  item: ConversationTimelineItem.AskRecordCard,
  strings: ConversationStrings,
  onOpenObjective: (() -> Unit)?,
) {
  Surface(
    modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
    shape = RoundedCornerShape(14.dp),
    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.42f),
    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
  ) {
    Column(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 9.dp),
      verticalArrangement = Arrangement.spacedBy(5.dp),
    ) {
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        Text(
          text = strings.askLoggedLabel,
          style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.primary,
        )
        item.objective?.let { goal ->
          Text(
            text = goal.title,
            style = MaterialTheme.typography.labelMedium.copy(
              textDecoration = if (onOpenObjective != null) TextDecoration.Underline else TextDecoration.None,
            ),
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
              .weight(1f)
              .let { if (onOpenObjective != null) it.clickable(role = Role.Button, onClick = onOpenObjective) else it },
          )
        }
      }
      if (item.reason.isNotBlank()) {
        Text(
          text = item.reason,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
      item.questions.forEachIndexed { idx, q ->
        val prefix = if (item.questions.size > 1) "${idx + 1}. " else ""
        val opts = q.options.takeIf { it.isNotEmpty() }?.joinToString(" / ")?.let { list ->
          if (q.multiSelect) "$list (${strings.askMultiHint})" else list
        }
        Text(
          text = if (opts != null) "$prefix${q.text} — $opts" else "$prefix${q.text}",
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurface,
        )
      }
    }
  }
}

@Composable
private fun AskAnswerRow(
  item: ConversationTimelineItem.AskAnswerCard,
  strings: ConversationStrings,
) {
  Surface(
    modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
    shape = RoundedCornerShape(14.dp),
    color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.28f),
    border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.25f)),
  ) {
    Column(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 9.dp),
      verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
      Text(
        text = strings.askAnsweredLabel,
        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
        color = MaterialTheme.colorScheme.primary,
      )
      item.answers.forEachIndexed { idx, ans ->
        val reply = listOfNotNull(
          ans.selected.takeIf { it.isNotEmpty() }?.joinToString(" · "),
          ans.text.takeIf { it.isNotBlank() },
        ).joinToString(" — ").ifBlank { "—" }
        val prefix = if (item.answers.size > 1) "${idx + 1}. " else ""
        Text(
          text = if (ans.question.isNotBlank()) "$prefix${ans.question} → $reply" else "$prefix$reply",
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurface,
        )
      }
    }
  }
}

@Composable
private fun MidTurnFollowupBanner(
  text: String,
  accent: ConversationAccent,
) {
  Surface(
    modifier = Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite },
    shape = RoundedCornerShape(12.dp),
    color = accent.bubble.copy(alpha = 0.14f),
    border = BorderStroke(1.dp, accent.bubble.copy(alpha = 0.35f)),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 7.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Box(Modifier.size(7.dp).clip(CircleShape).background(accent.button))
      Text(
        text = text,
        style = MaterialTheme.typography.labelMedium,
        color = MaterialTheme.colorScheme.onSurface,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.weight(1f),
      )
    }
  }
}

@Composable
private fun WorkingIndicatorRow(
  label: String,
  reducedMotion: Boolean,
  canStop: Boolean,
  isStopping: Boolean,
  strings: ConversationStrings,
  onStop: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val dotAlpha = if (reducedMotion) 0.75f else {
    rememberInfiniteTransition(label = "working").animateFloat(
      initialValue = 0.35f,
      targetValue = 1f,
      animationSpec = infiniteRepeatable(tween(850), RepeatMode.Reverse),
      label = "dot",
    ).value
  }
  Row(
    modifier = modifier
      .defaultMinSize(minHeight = 32.dp)
      .padding(horizontal = 4.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Row(
      modifier = Modifier
        .weight(1f, fill = false)
        .semantics(mergeDescendants = true) {
          liveRegion = LiveRegionMode.Polite
          contentDescription = label
        },
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Box(Modifier.size(8.dp).clip(CircleShape).alpha(dotAlpha).background(MaterialTheme.colorScheme.primary))
      Spacer(Modifier.width(8.dp))
      Text(
        label,
        style = MaterialTheme.typography.labelMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
    }
    if (canStop) {
      Surface(
        onClick = onStop,
        enabled = !isStopping,
        shape = RoundedCornerShape(999.dp),
        color = MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.85f),
      ) {
        Row(
          modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
          if (isStopping) {
            CircularProgressIndicator(
              Modifier.size(12.dp),
              strokeWidth = 1.8.dp,
              color = MaterialTheme.colorScheme.onErrorContainer,
            )
          } else {
            Icon(
              Icons.Rounded.Stop,
              contentDescription = null,
              modifier = Modifier.size(13.dp),
              tint = MaterialTheme.colorScheme.onErrorContainer,
            )
          }
          Text(
            text = if (isStopping) strings.stoppingTurn else strings.stopTurn,
            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
            color = MaterialTheme.colorScheme.onErrorContainer,
          )
        }
      }
    }
  }
}

@Composable
private fun ConversationRetryBand(
  phase: CommodoreRunPhase,
  reason: String?,
  nextWakeAt: Long?,
  canSkipFailed: Boolean,
  isBusy: Boolean,
  locale: Locale,
  strings: ConversationStrings,
  onRetryNow: () -> Unit,
  onRetryNewSession: () -> Unit,
  onSkipFailed: () -> Unit,
) {
  val isError = phase == CommodoreRunPhase.ERROR
  val statusText = remember(phase, reason, nextWakeAt, locale, strings) {
    val parts = ArrayList<String>(3)
    if (isError) parts.add(strings.errorLabel)
    if (!reason.isNullOrBlank()) parts.add(reason.replace('_', ' '))
    if (phase == CommodoreRunPhase.RETRYING && nextWakeAt != null) {
      val clock = SimpleDateFormat("HH:mm", locale).format(Date(nextWakeAt))
      parts.add(strings.retryingAt(clock))
    }
    if (parts.isEmpty()) strings.errorLabel else parts.joinToString(" · ")
  }
  val borderColor = if (isError) MaterialTheme.colorScheme.error.copy(alpha = 0.4f) else MaterialTheme.colorScheme.outlineVariant
  Surface(
    modifier = Modifier.fillMaxWidth(),
    shape = RoundedCornerShape(14.dp),
    color = if (isError) MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.45f) else MaterialTheme.colorScheme.surfaceVariant,
    border = BorderStroke(1.dp, borderColor),
  ) {
    Column(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        Icon(
          Icons.Outlined.ErrorOutline,
          contentDescription = null,
          modifier = Modifier.size(16.dp),
          tint = if (isError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
        )
        Text(
          text = statusText,
          style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
          color = MaterialTheme.colorScheme.onSurface,
        )
      }
      Row(
        modifier = Modifier.horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        OutlinedButton(
          onClick = onRetryNow,
          enabled = !isBusy,
          contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
        ) {
          Text(strings.retryNow, style = MaterialTheme.typography.labelMedium)
        }
        OutlinedButton(
          onClick = onRetryNewSession,
          enabled = !isBusy,
          contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
        ) {
          Text(strings.retryNewSession, style = MaterialTheme.typography.labelMedium)
        }
        if (canSkipFailed) {
          OutlinedButton(
            onClick = onSkipFailed,
            enabled = !isBusy,
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
          ) {
            Text(strings.skipFailed, style = MaterialTheme.typography.labelMedium)
          }
        }
      }
    }
  }
}

@Composable
private fun ConversationQuoteTray(
  quotes: List<ConversationQuote>,
  accent: ConversationAccent,
  strings: ConversationStrings,
  onRemove: (String) -> Unit,
) {
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .horizontalScroll(rememberScrollState()),
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    for (quote in quotes) {
      Surface(
        shape = RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.surfaceVariant,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
      ) {
        Row(
          modifier = Modifier.padding(start = 8.dp, end = 4.dp, top = 5.dp, bottom = 5.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Box(
            Modifier
              .width(3.dp)
              .height(26.dp)
              .clip(RoundedCornerShape(2.dp))
              .background(accent.button),
          )
          Column(modifier = Modifier.widthIn(max = 200.dp)) {
            Text(
              text = quote.sourceLabel,
              style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
            Text(
              text = quote.excerpt,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurface,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
          IconButton(
            onClick = { onRemove(quote.id) },
            modifier = Modifier.size(28.dp),
          ) {
            Icon(
              Icons.Outlined.Close,
              contentDescription = strings.removeQuote,
              modifier = Modifier.size(16.dp),
              tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        }
      }
    }
  }
}

@Composable
private fun FailedOriginalInlinePanel(
  originalText: String,
  isKo: Boolean,
  confirmingDiscard: Boolean,
  canSendCurrent: Boolean = false,
  sendCurrentLabel: String = "",
  onClose: () -> Unit,
  onRequestDiscard: () -> Unit,
  onCancelDiscard: () -> Unit,
  onConfirmDiscard: () -> Unit,
  onDiscardAndSendCurrent: () -> Unit = {},
) {
  val bg = MaterialTheme.colorScheme.surfaceVariant
  val fg = MaterialTheme.colorScheme.onSurface
  val scrollState = rememberScrollState()
  Surface(
    modifier = Modifier.fillMaxWidth(),
    color = bg,
    shape = RoundedCornerShape(14.dp),
    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
  ) {
    Column(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Box(
        modifier = Modifier
          .fillMaxWidth()
          .heightIn(max = 140.dp)
          .verticalScroll(scrollState),
      ) {
        SelectionContainer {
          Text(
            text = originalText,
            style = MaterialTheme.typography.bodySmall.copy(lineHeight = 20.sp),
            color = fg,
          )
        }
      }
      if (confirmingDiscard) {
        Row(
          modifier = Modifier.fillMaxWidth(),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.End,
        ) {
          Text(
            text = if (isKo) "원문을 버릴까요?" else "Discard original?",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.error,
            modifier = Modifier.weight(1f),
          )
          TextButton(onClick = onCancelDiscard) {
            Text(if (isKo) "취소" else "Cancel")
          }
          TextButton(onClick = onConfirmDiscard) {
            Text(
              text = if (isKo) "원문 버리기" else "Discard original",
              color = MaterialTheme.colorScheme.error,
              fontWeight = FontWeight.SemiBold,
            )
          }
        }
      } else {
        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.End,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          if (canSendCurrent && sendCurrentLabel.isNotBlank()) {
            TextButton(onClick = onDiscardAndSendCurrent) {
              Text(
                text = sendCurrentLabel,
                color = MaterialTheme.colorScheme.primary,
                fontWeight = FontWeight.SemiBold,
              )
            }
          }
          TextButton(onClick = onRequestDiscard) {
            Text(
              text = if (isKo) "원문 버리기" else "Discard original",
              color = MaterialTheme.colorScheme.error,
            )
          }
          TextButton(onClick = onClose) {
            Text(if (isKo) "닫기" else "Close")
          }
        }
      }
    }
  }
}

@Composable
private fun InlineNoticeBanner(
  text: String,
  isError: Boolean,
  actionLabel: String?,
  onAction: (() -> Unit)?,
  dismissLabel: String?,
  onDismiss: (() -> Unit)?,
) {
  val bg = if (isError) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.surfaceVariant
  val fg = if (isError) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onSurfaceVariant
  Surface(
    modifier = Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite },
    color = bg,
    shape = RoundedCornerShape(14.dp),
  ) {
    Row(Modifier.padding(start = 12.dp, top = 8.dp, bottom = 8.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
      Icon(Icons.Outlined.ErrorOutline, null, Modifier.size(18.dp), tint = fg)
      Spacer(Modifier.width(8.dp))
      Text(text, style = MaterialTheme.typography.bodySmall, color = fg, modifier = Modifier.weight(1f))
      if (actionLabel != null && onAction != null) {
        TextButton(onClick = onAction) { Text(actionLabel, color = fg, fontWeight = FontWeight.SemiBold) }
      }
      if (dismissLabel != null && onDismiss != null) {
        IconButton(onClick = onDismiss, modifier = Modifier.defaultMinSize(48.dp, 48.dp)) {
          Icon(Icons.Outlined.Close, dismissLabel, Modifier.size(18.dp), tint = fg)
        }
      }
    }
  }
}

@Composable
internal fun ComposerCapsule(
  accent: ConversationAccent,
  value: TextFieldValue,
  onValueChange: (TextFieldValue) -> Unit,
  enabled: Boolean,
  isSending: Boolean,
  canSend: Boolean,
  placeholder: String,
  composerAria: String,
  sendAria: String,
  sendingAria: String,
  attachmentState: AttachmentComposerState? = null,
  attachmentStrings: AttachmentStrings = AttachmentStrings(),
  onLaunchPicker: ((remainingSlots: Int) -> Unit)? = null,
  maxLines: Int = 6,
  onSend: () -> Unit,
) {
  val dark = LocalFleetDarkTheme.current
  val tokens = com.dotobokuri.fleet.nativeapp.ui.fleetTokens(dark)
  var focused by remember { mutableStateOf(false) }
  Surface(
    modifier = Modifier.fillMaxWidth(),
    color = tokens.surfaceCapsule,
    shape = RoundedCornerShape(25.dp),
    border = BorderStroke(1.dp, if (focused) accent.bubble else tokens.surfaceCapsuleRim),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(start = if (attachmentState != null) 4.dp else 16.dp, end = 1.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      if (attachmentState != null) {
        AttachmentPickerButton(
          state = attachmentState,
          enabled = enabled && !isSending,
          strings = attachmentStrings,
          onLaunchPicker = onLaunchPicker,
        )
      }
      Box(Modifier.weight(1f).padding(vertical = 8.dp), contentAlignment = Alignment.CenterStart) {
        if (value.text.isEmpty()) {
          Text(placeholder, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.72f), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        BasicTextField(
          value = value,
          onValueChange = onValueChange,
          enabled = enabled,
          maxLines = maxLines,
          textStyle = MaterialTheme.typography.bodyMedium.copy(
            color = if (enabled) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
            lineHeight = 22.sp,
          ),
          cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
          keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
          modifier = Modifier
            .fillMaxWidth()
            .onFocusChanged { focused = it.isFocused }
            .onPreviewKeyEvent { ev ->
              if (ev.type == KeyEventType.KeyDown && (ev.key == Key.Enter || ev.key == Key.NumPadEnter) &&
                !ev.isShiftPressed && value.composition == null && canSend
              ) {
                onSend(); true
              } else false
            }
            .semantics { contentDescription = composerAria },
        )
      }
      Spacer(Modifier.width(6.dp))
      IconButton(
        onClick = { if (canSend) onSend() },
        enabled = canSend,
        modifier = Modifier.size(48.dp).semantics { contentDescription = if (isSending) sendingAria else sendAria },
      ) {
        Box(
          modifier = Modifier
            .size(34.dp)
            .clip(CircleShape)
            .background(accent.button.copy(alpha = if (canSend || isSending) 1f else 0.5f)),
          contentAlignment = Alignment.Center,
        ) {
          if (isSending) {
            CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = accent.icon)
          } else {
            Icon(
              Icons.Rounded.ArrowUpward,
              null,
              Modifier.size(18.dp),
              tint = accent.icon.copy(alpha = if (canSend) 1f else 0.5f),
            )
          }
        }
      }
    }
  }
}

private fun isReducedMotionEnabled(context: Context): Boolean = try {
  Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
} catch (_: Exception) {
  false
}
