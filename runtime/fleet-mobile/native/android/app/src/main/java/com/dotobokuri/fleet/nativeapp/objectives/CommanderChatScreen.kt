package com.dotobokuri.fleet.nativeapp.objectives

import android.view.ViewGroup
import android.view.WindowManager
import androidx.activity.compose.BackHandler
import com.dotobokuri.fleet.nativeapp.attachments.ImageSource
import com.dotobokuri.fleet.nativeapp.attachments.ImageMenuItems
import com.dotobokuri.fleet.nativeapp.attachments.rememberComposerPicker
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.AlternateEmail
import androidx.compose.material.icons.outlined.Build
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Compress
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Extension
import androidx.compose.material.icons.outlined.Group
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.foundation.combinedClickable
import com.dotobokuri.fleet.nativeapp.conversation.ComposerEditors
import com.dotobokuri.fleet.nativeapp.conversation.ConversationQuote
import com.dotobokuri.fleet.nativeapp.conversation.ConversationQuoteCodec
import com.dotobokuri.fleet.nativeapp.conversation.ConversationQuoteTray
import com.dotobokuri.fleet.nativeapp.conversation.PasteQuoteItem
import com.dotobokuri.fleet.nativeapp.conversation.SentQuotes
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.PopupProperties
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentComposerState
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentDraftStrip
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentLimits
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentStrings
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.conversation.CHAT_MAX_BUBBLE_DP
import com.dotobokuri.fleet.nativeapp.conversation.ComposerDeckAction
import com.dotobokuri.fleet.nativeapp.conversation.ComposerDeckSection
import com.dotobokuri.fleet.nativeapp.conversation.DeckIconBadge
import com.dotobokuri.fleet.nativeapp.conversation.ReferenceCandidate
import com.dotobokuri.fleet.nativeapp.conversation.ReferenceCandidateKind
import com.dotobokuri.fleet.nativeapp.conversation.ReferenceComposer
import com.dotobokuri.fleet.nativeapp.conversation.ReferenceDocument
import com.dotobokuri.fleet.nativeapp.conversation.chatAgentBubbleColors
import com.dotobokuri.fleet.nativeapp.conversation.chatBubbleShape
import com.dotobokuri.fleet.nativeapp.conversation.conversationAccent
import com.dotobokuri.fleet.nativeapp.conversation.listGlobalInstalledPlugins
import com.dotobokuri.fleet.nativeapp.conversation.pluginDisplayName
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView
import com.dotobokuri.fleet.nativeapp.mongle.MongleObjectiveAvatarView
import com.dotobokuri.fleet.nativeapp.mongle.MongleSpec
import com.dotobokuri.fleet.nativeapp.openui.MarkdownBody
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme
import com.dotobokuri.fleet.nativeapp.ui.home.chatPageColor
import com.dotobokuri.fleet.nativeapp.ui.home.rememberHomePalette
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.launch

/**
 * B-21 Commander & Member Session Chat Screen (dedicated screen for one Objective).
 *
 * Reuses #3736 `ReferenceComposer`, `ReferenceDocument`, `UnifiedComposerDeck`, and 1:1
 * chat bubble styling. Renders Mongle avatars across timeline rows, header, recipient chip,
 * and every `@` deck candidate (Commander, Members, Everyone, Commodore). Excludes desktop-only
 * `tool:computer` and local browser tabs.
 */
@Composable
internal fun CommanderChatScreen(
  session: ConsoleSessionHandle,
  objective: ObjectiveItem,
  commodoreName: String,
  commodore: CommodoreItem?,
  avatarLooks: Map<String, AvatarLook>,
  korean: Boolean,
  reducedMotion: Boolean,
  initialTargetMemberId: String? = null,
  onBack: () -> Unit,
  modifier: Modifier = Modifier,
) {
  BackHandler(onBack = onBack)

  val view = LocalView.current
  DisposableEffect(view) {
    val window = (view.parent as? DialogWindowProvider)?.window
    if (window != null) {
      window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
      window.setDimAmount(0f)
      @Suppress("DEPRECATION")
      window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
      WindowCompat.setDecorFitsSystemWindows(window, false)
    }
    onDispose {}
  }

  val palette = rememberHomePalette()
  val isDark = LocalFleetDarkTheme.current
  val pageColor = chatPageColor(isDark)
  val accent = remember(isDark) { conversationAccent(null, isDark) }
  val scope = rememberCoroutineScope()
  val locale = remember(korean) { if (korean) Locale.KOREAN else Locale.ENGLISH }
  val attachmentStrings = remember(locale) { AttachmentStrings(locale) }
  val readOnly = session.accessGrade != ConsoleEntry.ACCESS_FULL || objective.archived

  val initialTarget = remember(objective.id, initialTargetMemberId) {
    val member = initialTargetMemberId?.let { id -> objective.members.firstOrNull { it.id == id } }
    if (member != null && !objective.isDone) CommanderChatTarget.Member(member.id, member.role)
    else CommanderChatTarget.Commander
  }

  val controller = remember(session.sessionKey, objective.id) {
    CommanderChatController(
      scope = scope,
      session = session,
      initialObjective = objective,
      initialTarget = initialTarget,
      korean = korean,
    )
  }

  LaunchedEffect(objective, korean) {
    controller.updateObjective(objective, korean)
  }

  DisposableEffect(controller) {
    controller.start()
    onDispose { controller.dispose() }
  }

  val uiState by controller.state.collectAsState()
  var document by remember(session.sessionKey, objective.id) { mutableStateOf(ReferenceDocument()) }
  var quotes by remember(session, objective.id) { mutableStateOf(session.commanderQuotes[objective.id].orEmpty()) }
  fun setDraftQuotes(next: List<ConversationQuote>) {
    if (!session.isValid) return
    quotes = next
    if (next.isEmpty()) session.commanderQuotes.remove(objective.id) else session.commanderQuotes[objective.id] = next
  }
  fun addQuote(quote: ConversationQuote) = setDraftQuotes(ConversationQuoteCodec.add(quotes, quote))
  var preparing by remember(session, objective.id) { mutableStateOf(false) }
  var selectedPluginIds by remember(session.sessionKey, objective.id) { mutableStateOf<List<String>>(emptyList()) }
  var installedPlugins by remember(session.sessionKey) { mutableStateOf<List<String>>(emptyList()) }
  var pluginsLoaded by remember(session.sessionKey) { mutableStateOf(false) }
  var deckMode by remember { mutableStateOf<String?>(null) }
  var triggerAtNonce by remember { mutableLongStateOf(0L) }
  var moreMenuOpen by remember { mutableStateOf(false) }
  var confirmingCompact by remember { mutableStateOf(false) }
  var confirmingStopAll by remember { mutableStateOf(false) }

  val attachmentState = remember(session.sessionKey, objective.id, attachmentStrings) {
    AttachmentComposerState(
      scope = scope,
      transport = session,
      uploadOnAdd = false,
      limits = AttachmentLimits(maxCount = AttachmentLimits.MAX_COMMODORE_IMAGES),
      strings = attachmentStrings,
    )
  }
  val attachmentItems by attachmentState.items.collectAsState()
  val hasFailedAttachments = attachmentItems.any { it.state.failure != null }
  val editors = remember(attachmentState) { ComposerEditors() }
  val launchImagePicker = rememberComposerPicker(attachmentState, attachmentStrings)

  LaunchedEffect(deckMode, session.sessionKey) {
    if (deckMode == "at" && !pluginsLoaded && !readOnly && session.isValid) {
      pluginsLoaded = true
      installedPlugins = session.listGlobalInstalledPlugins()
        .filterNot { it.startsWith("tool:") || it.startsWith("tab:") }
    }
  }

  val listState = rememberLazyListState()
  LaunchedEffect(uiState.timeline.size) {
    if (uiState.timeline.isNotEmpty()) {
      listState.animateScrollToItem(uiState.timeline.lastIndex)
    }
  }

  val compactCount = objective.compactableSessionCount()
  val canCompact = !readOnly && compactCount > 0 && !uiState.isCompacting

  // Confirmation dialog: B-17 Compact sessions
  if (confirmingCompact) {
    AlertDialog(
      onDismissRequest = { confirmingCompact = false },
      title = {
        Text(if (korean) "컨텍스트를 압축할까요?" else "Compact context?")
      },
      text = {
        Text(
          if (korean) "지휘관과 구성원 세션 ${compactCount}곳에 /compact를 보냅니다. 이전 대화는 요약된 형태로만 이어져요."
          else "Send /compact to $compactCount sessions (commander and members). Earlier messages will continue only in summarized form.",
        )
      },
      dismissButton = {
        TextButton(onClick = { confirmingCompact = false }) {
          Text(if (korean) "취소" else "Cancel")
        }
      },
      confirmButton = {
        TextButton(
          onClick = {
            confirmingCompact = false
            controller.compactSessions()
          },
        ) {
          Text(if (korean) "압축" else "Compact", fontWeight = FontWeight.SemiBold)
        }
      },
    )
  }

  // Confirmation dialog: Stop all when 2+ active turns
  if (confirmingStopAll) {
    val activeCount = uiState.activeWorkingCount
    AlertDialog(
      onDismissRequest = { confirmingStopAll = false },
      title = {
        Text(if (korean) "진행 중인 작업 ${activeCount}건을 모두 멈출까요?" else "Stop all $activeCount active turns?")
      },
      dismissButton = {
        TextButton(onClick = { confirmingStopAll = false }) {
          Text(if (korean) "취소" else "Cancel")
        }
      },
      confirmButton = {
        TextButton(
          onClick = {
            confirmingStopAll = false
            controller.stopActiveTurns(singleSessionId = null)
          },
        ) {
          Text(
            text = if (korean) "모두 정지" else "Stop everyone",
            color = MaterialTheme.colorScheme.error,
            fontWeight = FontWeight.SemiBold,
          )
        }
      },
    )
  }

  val canAttachToTarget = !readOnly && uiState.target !is CommanderChatTarget.Everyone
  val hasSendable = quotes.isNotEmpty() || document.value.text.trim().isNotEmpty() || (canAttachToTarget && attachmentItems.isNotEmpty())
  val canSend = !preparing && !readOnly && !uiState.isSending && hasSendable && !hasFailedAttachments

  val doSend: () -> Unit = {
    if (canSend) {
      val submittedTarget = uiState.target
      val submittedDocument = document
      val submittedQuotes = quotes
      val draftText = ConversationQuoteCodec.compose(submittedDocument.value.text, submittedQuotes)
      val plugins = selectedPluginIds
      scope.launch {
        if (preparing) return@launch
        preparing = true
        val attachmentIds = try {
          if (canAttachToTarget && attachmentItems.isNotEmpty()) {
            runCatching { attachmentState.prepareAttachmentIdsForSend() }.getOrElse { return@launch }
          } else emptyList()
        } finally {
          preparing = false
        }
        if (controller.state.value.target != submittedTarget) return@launch
        val ok = controller.sendMessage(draftText, attachmentIds, plugins)
        if (ok) {
          setDraftQuotes(quotes - submittedQuotes.toSet())
          if (document.value.text == submittedDocument.value.text && document.chips == submittedDocument.chips) {
            document = ReferenceDocument()
          }
          if (selectedPluginIds == plugins) {
            selectedPluginIds = emptyList()
          }
          if (attachmentIds.isNotEmpty()) {
            attachmentState.clearSentAttachments(attachmentIds)
          }
        }
      }
    }
  }

  val commanderRoleLabel = if (korean) "지휘관" else "Commander"
  val memberNames = remember(objective.members) { objective.members.associate { it.id to it.role } }
  val workingLabel = remember(uiState.workingSessionIds, objective.id, memberNames, korean) {
    val firstId = uiState.workingSessionIds.firstOrNull() ?: return@remember null
    val name = if (firstId == objective.id) commanderRoleLabel else memberNames[firstId] ?: commanderRoleLabel
    val extra = (uiState.workingSessionIds.size - 1).coerceAtLeast(0)
    when {
      extra > 0 && korean -> "$name 외 ${extra}명 작업하는 중"
      extra > 0 -> "$name and $extra others working"
      korean -> "$name 작업하는 중"
      else -> "$name is working"
    }
  }

  CommanderChatLayout(
    overlay = { if (!readOnly) editors.Overlay(attachmentState, attachmentStrings, quotes, ::setDraftQuotes) },
    modifier = modifier
      .fillMaxSize()
      .background(pageColor)
      .windowInsetsPadding(WindowInsets.navigationBars.only(WindowInsetsSides.Horizontal))
      .imePadding(),
  ) { viewportHeight ->
    val activeAsk = uiState.openAsks.firstOrNull().takeIf { !readOnly }
    // Compact single-line header (safe on 360~393dp)
    Surface(
      color = pageColor,
      modifier = Modifier.fillMaxWidth().statusBarsPadding(),
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .heightIn(min = 52.dp)
          .padding(horizontal = 8.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        IconButton(onClick = onBack, modifier = Modifier.size(40.dp)) {
          Icon(
            imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
            contentDescription = if (korean) "뒤로" else "Back",
            tint = palette.primaryText,
          )
        }
        MongleObjectiveAvatarView(
          objectiveId = objective.id,
          avatarLooks = avatarLooks,
          fallbackInitial = objective.title.firstOrNull()?.uppercaseChar()?.toString() ?: "O",
          size = 28.dp,
          state = objective.commanderAvatarState(),
          role = MongleSpec.ROLE_COMMANDER,
        )
        SwarmTitleText(
          title = objective.title,
          isSwarm = objective.isSwarm,
          style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
          color = palette.primaryText,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          korean = korean,
          modifier = Modifier.weight(1f),
        )
        if (uiState.activeWorkingCount > 0 && !readOnly) {
          Surface(
            onClick = {
              if (uiState.activeWorkingCount >= 2) confirmingStopAll = true
              else controller.stopActiveTurns(uiState.workingSessionIds.firstOrNull())
            },
            enabled = !uiState.isStopping,
            shape = CircleShape,
            color = MaterialTheme.colorScheme.errorContainer,
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
              Icon(Icons.Rounded.Stop, null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.onErrorContainer)
              Text(
                text = if (uiState.activeWorkingCount >= 2) {
                  if (korean) "모두 정지" else "Stop all"
                } else {
                  if (korean) "정지" else "Stop"
                },
                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                color = MaterialTheme.colorScheme.onErrorContainer,
                maxLines = 1,
              )
            }
          }
        }
        IconButton(onClick = controller::refresh, modifier = Modifier.size(38.dp)) {
          Icon(
            imageVector = Icons.Outlined.Refresh,
            contentDescription = if (korean) "새로고침" else "Refresh",
            tint = palette.secondaryText,
            modifier = Modifier.size(20.dp),
          )
        }
      }
    }
    HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)

    // Scrollable timeline
    BoxWithConstraints(modifier = Modifier.weight(1f).fillMaxWidth()) {
      val available = maxWidth - 32.dp
      val maxBubbleWidth = minOf(CHAT_MAX_BUBBLE_DP, available - 36.dp).coerceAtLeast(120.dp)
      when {
        uiState.isInitialLoading && uiState.timeline.isEmpty() -> {
          Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp, color = palette.secondaryText)
          }
        }
        uiState.timeline.isEmpty() && uiState.openAsks.isEmpty() -> {
          Box(Modifier.fillMaxSize().padding(horizontal = 28.dp), contentAlignment = Alignment.Center) {
            val emptyCopy = if (objective.isDone) {
              if (korean) "완료된 목표의 대화 기록이에요. 지휘관에게 이어 말할 수 있어요." else "Completed objective chat. You can still message the Commander."
            } else {
              if (korean) "세션이 아직 열리지 않았어요. 메시지를 보내면 대화가 시작돼요." else "The session is not active yet. Send a message to start."
            }
            Text(
              text = emptyCopy,
              style = MaterialTheme.typography.bodyMedium,
              color = palette.mutedText,
              textAlign = TextAlign.Center,
            )
          }
        }
        else -> {
          LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            items(uiState.timeline, key = { it.id }) { item ->
              CommanderChatTimelineRow(
                item = item,
                onQuote = if (readOnly) null else ::addQuote,
                avatarLooks = avatarLooks,
                accentBubble = accent.bubble,
                accentInk = accent.ink,
                isDark = isDark,
                maxBubbleWidth = maxBubbleWidth,
                korean = korean,
              )
            }
          }
        }
      }
    }

    // Bottom Dock: Banners + Open Ask Card + Working Indicator + Recipient Chip + Composer
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .background(pageColor)
        .navigationBarsPadding()
        .padding(horizontal = 12.dp, vertical = 8.dp),
      verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      uiState.bannerNotice?.let { notice ->
        Surface(
          shape = RoundedCornerShape(12.dp),
          color = if (uiState.bannerIsError) MaterialTheme.colorScheme.errorContainer else palette.subtleSurface,
          border = BorderStroke(0.5.dp, if (uiState.bannerIsError) MaterialTheme.colorScheme.error.copy(alpha = 0.4f) else palette.hairline),
          modifier = Modifier.fillMaxWidth(),
        ) {
          Row(
            modifier = Modifier.fillMaxWidth().padding(start = 12.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Text(
              text = notice,
              style = MaterialTheme.typography.bodySmall,
              color = if (uiState.bannerIsError) MaterialTheme.colorScheme.onErrorContainer else palette.primaryText,
              modifier = Modifier.weight(1f),
            )
            IconButton(onClick = controller::dismissBanner, modifier = Modifier.size(30.dp)) {
              Icon(Icons.Outlined.Close, null, Modifier.size(16.dp))
            }
          }
        }
      }

      // B-04 Open Ask Card (replaces composer while open like iOS so plan body stays visible above keyboard)
      if (activeAsk != null) {
        val reservedChrome = if (activeAsk.form == "plan") 290.dp else 240.dp
        val askBodyMaxHeight = (viewportHeight - reservedChrome).coerceIn(96.dp, 300.dp)
        CommanderChatAskCard(
          ask = activeAsk,
          avatarLooks = avatarLooks,
          korean = korean,
          isBusy = uiState.answeringAskId == activeAsk.id,
          maxBodyHeight = askBodyMaxHeight,
          onAnswer = { answers, approve, message ->
            controller.answerAsk(activeAsk, answers = answers, approve = approve, message = message)
          },
        )
      } else {
        // Working indicator
        if (workingLabel != null) {
          CommanderWorkingRow(label = workingLabel, reducedMotion = reducedMotion)
        }

        // Active recipient pill + selected plugin chips
        Row(
          modifier = Modifier.fillMaxWidth().padding(horizontal = 2.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          RecipientChip(
            target = uiState.target,
            objective = objective,
            commodore = commodore,
            avatarLooks = avatarLooks,
            korean = korean,
            onClick = { if (!readOnly) triggerAtNonce += 1L },
          )
          if (selectedPluginIds.isNotEmpty()) {
            for (pluginId in selectedPluginIds) {
              Surface(
                shape = RoundedCornerShape(999.dp),
                color = palette.subtleSurface,
                border = BorderStroke(0.5.dp, palette.hairline),
              ) {
                Row(
                  modifier = Modifier
                    .clickable { selectedPluginIds = selectedPluginIds - pluginId }
                    .padding(horizontal = 8.dp, vertical = 3.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                  Text(
                    text = "@${pluginDisplayName(pluginId)}",
                    style = MaterialTheme.typography.labelSmall,
                    color = palette.primaryText,
                    maxLines = 1,
                  )
                  Icon(Icons.Outlined.Close, null, Modifier.size(12.dp), tint = palette.mutedText)
                }
              }
            }
          }
        }

        if (!readOnly) ConversationQuoteTray(quotes, korean, editors, ::setDraftQuotes)
        if (canAttachToTarget) {
          AttachmentDraftStrip(state = attachmentState, strings = attachmentStrings,
            enabled = !preparing && !uiState.isSending, onEdit = { editors.imageId = it })
        }

        val placeholder = when (val t = uiState.target) {
          CommanderChatTarget.Commander -> if (objective.members.isEmpty()) (if (korean) "지휘관에게 보내기" else "Message the commander")
            else if (korean) "지휘관에게 보내기 · @로 구성원 지정" else "Message the commander · @ to pick a member"
          is CommanderChatTarget.Member -> if (korean) "${t.role}에게 보내기" else "Message ${t.role}"
          CommanderChatTarget.Everyone -> if (korean) "모두에게 보내기" else "Message everyone"
          is CommanderChatTarget.Commodore -> if (korean) "${t.name}에게 보내기 (이 목표 꼬리표)" else "Message ${t.name} (tagged with this objective)"
        }

        // Reuse #3736 ReferenceComposer with Mongle avatars in every `@` candidate row!
        ReferenceComposer(
          imageInput = attachmentState.takeIf { canAttachToTarget && !preparing && !uiState.isSending },
          document = document,
          candidates = emptyList(),
          onEdit = { document = it },
          accent = accent,
          placeholder = if (readOnly) {
            if (korean) "보기 전용 연결에서는 보낼 수 없어요." else "Read-only connections cannot send messages."
          } else placeholder,
          composerLabel = if (korean) "지휘관 대화 입력창" else "Commander chat composer",
          pickLabel = if (korean) "수신자 선택" else "Pick recipient",
          canSend = canSend,
          onSend = doSend,
          onPickerVisibility = {},
          enabled = !readOnly,
          showAtButton = false,
          triggerAtNonce = triggerAtNonce,
          onDeckModeChanged = { deckMode = it },
          atSectionsProvider = { _ ->
            buildCommanderAtDeckSections(
              objective = objective,
              commodoreName = commodoreName,
              commodore = commodore,
              sessionsById = uiState.sessionsById,
              avatarLooks = avatarLooks,
              currentTarget = uiState.target,
              installedPlugins = installedPlugins,
              selectedPluginIds = selectedPluginIds,
              canAttachImage = canAttachToTarget && !preparing && !uiState.isSending && attachmentState.canAddMore,
              korean = korean,
              onSelectTarget = { next ->
                document = document.clearToken()
                controller.selectTarget(next)
              },
              onAttachImage = {
                document = document.clearToken()
                launchImagePicker(ImageSource.Photos)
              },
              onTogglePlugin = { pluginId ->
                document = document.clearToken()
                selectedPluginIds = if (pluginId in selectedPluginIds) selectedPluginIds - pluginId else selectedPluginIds + pluginId
              },
            )
          },
          slashSectionsProvider = { _ ->
            listOf(
              ComposerDeckSection(
                id = "commands",
                title = if (korean) "명령" else "Commands",
                items = listOf(
                  ComposerDeckAction(
                    id = "cmd:compact",
                    label = "/compact",
                    subtitle = if (canCompact) {
                      if (korean) "컨텍스트 압축" else "Compact context"
                    } else {
                      if (korean) "압축할 세션이 없어요" else "No sessions to compact"
                    },
                    searchText = "compact 압축 컨텍스트",
                    disabled = !canCompact,
                    icon = { DeckIconBadge(Icons.Outlined.Compress, 24.dp, MaterialTheme.colorScheme.primary) },
                    onSelect = {
                      document = document.clearToken()
                      confirmingCompact = true
                    },
                  ),
                ),
              ),
            )
          },
          avatar = { _, _ -> },
          tray = {},
          leading = {
            if (!readOnly) {
              Box {
                IconButton(
                  onClick = { moreMenuOpen = true },
                  enabled = !uiState.isSending && !preparing,
                  modifier = Modifier.size(40.dp),
                ) {
                  Icon(Icons.Outlined.Add, if (korean) "더보기" else "More", Modifier.size(22.dp))
                }
                DropdownMenu(
                  expanded = moreMenuOpen,
                  onDismissRequest = { moreMenuOpen = false },
                  properties = PopupProperties(focusable = false),
                ) {
                  DropdownMenuItem(
                    text = { Text(if (korean) "수신자 선택 (@)" else "Pick recipient (@)") },
                    leadingIcon = { Icon(Icons.Outlined.AlternateEmail, null, Modifier.size(18.dp)) },
                    onClick = {
                      moreMenuOpen = false
                      triggerAtNonce += 1L
                    },
                  )
                  if (canAttachToTarget) {
                    ImageMenuItems(attachmentState, attachmentStrings, launchImagePicker) { moreMenuOpen = false }
                  }
                  PasteQuoteItem(korean, ::addQuote) { moreMenuOpen = false }
                  DropdownMenuItem(
                    text = {
                      Column {
                        Text(if (korean) "컨텍스트 압축" else "Compact context")
                        if (compactCount == 0) {
                          Text(
                            text = if (korean) "압축할 세션이 없어요" else "No sessions to compact",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                          )
                        }
                      }
                    },
                    leadingIcon = { Icon(Icons.Outlined.Compress, null, Modifier.size(18.dp)) },
                    enabled = canCompact,
                    onClick = {
                      moreMenuOpen = false
                      confirmingCompact = true
                    },
                  )
                }
              }
            }
          },
          trailing = {
            Spacer(Modifier.width(4.dp))
            IconButton(
              onClick = doSend,
              enabled = canSend,
              modifier = Modifier.size(44.dp).semantics {
                contentDescription = if (korean) "보내기" else "Send"
              },
            ) {
              Box(
                modifier = Modifier
                  .size(34.dp)
                  .clip(CircleShape)
                  .background(accent.button.copy(alpha = if (canSend || uiState.isSending) 1f else 0.5f)),
                contentAlignment = Alignment.Center,
              ) {
                if (uiState.isSending || preparing) {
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
          },
        )
      }
    }
  }
}

@Composable
private fun CommanderChatLayout(
  modifier: Modifier,
  overlay: @Composable () -> Unit,
  content: @Composable androidx.compose.foundation.layout.ColumnScope.(Dp) -> Unit,
) {
  BoxWithConstraints(modifier) {
    val viewportHeight = maxHeight
    Column(Modifier.fillMaxSize()) { content(viewportHeight) }
    overlay()
  }
}

private fun buildCommanderAtDeckSections(
  objective: ObjectiveItem,
  commodoreName: String,
  commodore: CommodoreItem?,
  sessionsById: Map<String, AgentSessionSnapshot>,
  avatarLooks: Map<String, AvatarLook>,
  currentTarget: CommanderChatTarget,
  installedPlugins: List<String>,
  selectedPluginIds: List<String>,
  canAttachImage: Boolean,
  korean: Boolean,
  onSelectTarget: (CommanderChatTarget) -> Unit,
  onAttachImage: () -> Unit,
  onTogglePlugin: (String) -> Unit,
): List<ComposerDeckSection> {
  val sections = ArrayList<ComposerDeckSection>(3)
  val recipients = ArrayList<ComposerDeckAction>()

  val commanderLabel = if (korean) "지휘관" else "Commander"
  val commanderState = objective.commanderAvatarState()
  recipients.add(
    ComposerDeckAction(
      id = "target:commander",
      label = commanderLabel,
      subtitle = if (korean) "기본 수신자" else "Default recipient",
      searchText = "commander 지휘관",
      checked = currentTarget is CommanderChatTarget.Commander,
      icon = {
        MongleObjectiveAvatarView(
          objectiveId = objective.id,
          avatarLooks = avatarLooks,
          fallbackInitial = "C",
          size = 24.dp,
          state = commanderState,
          role = MongleSpec.ROLE_COMMANDER,
        )
      },
      onSelect = { onSelectTarget(CommanderChatTarget.Commander) },
    ),
  )

  for (member in objective.members) {
    val snap = sessionsById[member.id]?.takeIf { member.sessionName != null }
    val statusText = when {
      snap?.attentionPending == true -> if (korean) "입력 대기" else "Awaiting input"
      snap?.busy == true -> if (korean) "작업 중" else "Working"
      member.failed -> if (korean) "실패" else "Failed"
      member.sessionName != null -> if (korean) "대기" else "Idle"
      else -> if (korean) "시작 전" else "Not started"
    }
    recipients.add(
      ComposerDeckAction(
        id = "target:member:${member.id}",
        label = member.role,
        subtitle = statusText,
        searchText = "${member.role} ${member.sessionName.orEmpty()}",
        disabled = objective.isDone,
        checked = currentTarget is CommanderChatTarget.Member && currentTarget.memberId == member.id,
        icon = {
          MongleObjectiveAvatarView(
            objectiveId = member.id,
            avatarLooks = avatarLooks,
            fallbackInitial = member.role.firstOrNull()?.uppercaseChar()?.toString() ?: "M",
            size = 24.dp,
            state = member.memberAvatarState(objective.isDone),
            role = MongleSpec.ROLE_MEMBER,
          )
        },
        onSelect = { onSelectTarget(CommanderChatTarget.Member(member.id, member.role)) },
      ),
    )
  }

  recipients.add(
    ComposerDeckAction(
      id = "target:everyone",
      label = if (korean) "모두" else "Everyone",
      subtitle = if (korean) "지휘관과 실행 중인 구성원 전원" else "Commander and all active members",
      searchText = "everyone all 모두 전원",
      disabled = objective.isDone,
      checked = currentTarget is CommanderChatTarget.Everyone,
      icon = {
        Box(contentAlignment = Alignment.Center) {
          MongleObjectiveAvatarView(
            objectiveId = objective.id,
            avatarLooks = avatarLooks,
            fallbackInitial = "A",
            size = 24.dp,
            state = commanderState,
            role = MongleSpec.ROLE_COMMANDER,
          )
        }
      },
      onSelect = { onSelectTarget(CommanderChatTarget.Everyone) },
    ),
  )

  val safeCommodoreName = commodoreName.ifBlank { if (korean) "사령관" else "Commodore" }
  recipients.add(
    ComposerDeckAction(
      id = "target:commodore:${objective.commodoreId}",
      label = if (korean) "사령관 · $safeCommodoreName" else "Commodore · $safeCommodoreName",
      subtitle = if (korean) "사령관 기록으로 갑니다 · 이 목표 꼬리표" else "Goes to Commodore log · tagged with this objective",
      searchText = "commodore 사령관 $safeCommodoreName",
      checked = currentTarget is CommanderChatTarget.Commodore,
      icon = {
        MongleAvatarView(
          commodoreId = objective.commodoreId,
          avatarLooks = avatarLooks,
          runPhase = commodore?.runPhase,
          runStep = commodore?.runStep,
          fallbackInitial = safeCommodoreName.firstOrNull()?.uppercaseChar()?.toString() ?: "C",
          size = 24.dp,
        )
      },
      onSelect = { onSelectTarget(CommanderChatTarget.Commodore(objective.commodoreId, safeCommodoreName)) },
    ),
  )

  sections.add(
    ComposerDeckSection(
      id = "recipients",
      title = if (korean) "대화 상대" else "Recipients",
      items = recipients,
    ),
  )

  if (canAttachImage) {
    sections.add(
      ComposerDeckSection(
        id = "add",
        title = if (korean) "추가" else "Add",
        items = listOf(
          ComposerDeckAction(
            id = "add:image",
            label = if (korean) "이미지 첨부" else "Attach image",
            searchText = "image photo 사진 이미지 첨부",
            icon = { DeckIconBadge(Icons.Outlined.Image, 24.dp, Color(0xFF1E8E4E)) },
            onSelect = onAttachImage,
          ),
        ),
      ),
    )
  }

  val safePlugins = installedPlugins.filterNot { it.startsWith("tool:") || it.startsWith("tab:") }
  if (safePlugins.isNotEmpty()) {
    sections.add(
      ComposerDeckSection(
        id = "plugins",
        title = if (korean) "플러그인" else "Plugins",
        items = safePlugins.map { pluginId ->
          val label = pluginDisplayName(pluginId)
          ComposerDeckAction(
            id = "plugin:$pluginId",
            label = label,
            subtitle = pluginId.substringAfter('@', "").takeIf(String::isNotBlank),
            searchText = pluginId,
            checked = pluginId in selectedPluginIds,
            icon = { DeckIconBadge(Icons.Outlined.Extension, 24.dp, MaterialTheme.colorScheme.primary) },
            onSelect = { onTogglePlugin(pluginId) },
          )
        },
      ),
    )
  }

  return sections
}

@Composable
private fun RecipientChip(
  target: CommanderChatTarget,
  objective: ObjectiveItem,
  commodore: CommodoreItem?,
  avatarLooks: Map<String, AvatarLook>,
  korean: Boolean,
  onClick: () -> Unit,
) {
  val palette = rememberHomePalette()
  Surface(
    onClick = onClick,
    shape = RoundedCornerShape(999.dp),
    color = palette.subtleSurface,
    border = BorderStroke(0.5.dp, palette.hairline),
  ) {
    Row(
      modifier = Modifier.padding(start = 6.dp, end = 10.dp, top = 4.dp, bottom = 4.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      when (target) {
        CommanderChatTarget.Commander -> {
          MongleObjectiveAvatarView(
            objectiveId = objective.id,
            avatarLooks = avatarLooks,
            fallbackInitial = "C",
            size = 20.dp,
            state = objective.commanderAvatarState(),
            role = MongleSpec.ROLE_COMMANDER,
          )
          Text(
            text = if (korean) "@지휘관" else "@Commander",
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
            color = palette.primaryText,
            maxLines = 1,
          )
        }
        is CommanderChatTarget.Member -> {
          val member = objective.members.firstOrNull { it.id == target.memberId }
          MongleObjectiveAvatarView(
            objectiveId = target.memberId,
            avatarLooks = avatarLooks,
            fallbackInitial = target.role.firstOrNull()?.uppercaseChar()?.toString() ?: "M",
            size = 20.dp,
            state = member?.memberAvatarState(objective.isDone) ?: MongleSpec.STATE_IDLE,
            role = MongleSpec.ROLE_MEMBER,
          )
          Text(
            text = "@${target.role}",
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
            color = palette.primaryText,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
        CommanderChatTarget.Everyone -> {
          Icon(Icons.Outlined.Group, null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.primary)
          Text(
            text = if (korean) "@모두" else "@Everyone",
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
            color = palette.primaryText,
            maxLines = 1,
          )
        }
        is CommanderChatTarget.Commodore -> {
          MongleAvatarView(
            commodoreId = target.commodoreId,
            avatarLooks = avatarLooks,
            runPhase = commodore?.runPhase,
            runStep = commodore?.runStep,
            fallbackInitial = target.name.firstOrNull()?.uppercaseChar()?.toString() ?: "C",
            size = 20.dp,
          )
          Text(
            text = "@${target.name}",
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
            color = palette.primaryText,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
    }
  }
}

@Composable
private fun CommanderWorkingRow(
  label: String,
  reducedMotion: Boolean,
) {
  val dotAlpha = if (reducedMotion) 0.75f else {
    rememberInfiniteTransition(label = "cmdWorking").animateFloat(
      initialValue = 0.35f,
      targetValue = 1f,
      animationSpec = infiniteRepeatable(tween(850), RepeatMode.Reverse),
      label = "cmdWorkingDot",
    ).value
  }
  Row(
    modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 2.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Box(Modifier.size(8.dp).clip(CircleShape).alpha(dotAlpha).background(MaterialTheme.colorScheme.primary))
    Text(
      text = label,
      style = MaterialTheme.typography.labelMedium,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )
  }
}

@Composable
private fun CommanderChatTimelineRow(
  onQuote: ((ConversationQuote) -> Unit)?,
  item: CommanderChatTimelineItem,
  avatarLooks: Map<String, AvatarLook>,
  accentBubble: Color,
  accentInk: Color,
  isDark: Boolean,
  maxBubbleWidth: Dp,
  korean: Boolean,
) {
  val palette = rememberHomePalette()
  val (agentBg, agentFg) = remember(isDark) { chatAgentBubbleColors(isDark) }
  val shape = remember(isDark) { chatBubbleShape(isDark) }
  val clockText = remember(item.at) { formatCommanderClock(item.at) }

  when (item) {
    is CommanderChatTimelineItem.HumanBubble -> {
      val (body, quotes) = remember(item.text) { ConversationQuoteCodec.split(item.text) }
      Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
        Column(
          horizontalAlignment = Alignment.End,
          modifier = Modifier.widthIn(max = maxBubbleWidth),
          verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
          val caption = when {
            !item.byLabel.isNullOrBlank() -> "${item.byLabel} → ${item.targetLabel}"
            !item.isCommander -> if (korean) "받는 이 ${item.targetLabel}" else "To ${item.targetLabel}"
            else -> null
          }
          if (caption != null || clockText.isNotEmpty()) {
            Row(
              horizontalArrangement = Arrangement.spacedBy(6.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              if (caption != null) {
                val originIsSwarm = rememberObjectiveIsSwarm(item.originObjectiveId)
                SwarmTitleText(
                  title = caption,
                  isSwarm = originIsSwarm && !item.byLabel.isNullOrBlank(),
                  style = MaterialTheme.typography.labelSmall,
                  color = palette.mutedText,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                  korean = korean,
                  modifier = Modifier.weight(1f, fill = false),
                )
              }
              if (clockText.isNotEmpty()) {
                Text(
                  text = clockText,
                  style = MaterialTheme.typography.labelSmall,
                  color = palette.mutedText,
                  maxLines = 1,
                )
              }
            }
          }
          Surface(color = accentBubble, shape = shape, modifier = Modifier.quoteOnHold(
            body, item.byLabel ?: if (korean) "사람" else "You", onQuote)) {
            Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
              if (body.isNotBlank()) Text(body, style = MaterialTheme.typography.bodyMedium, color = accentInk)
              SentQuotes(quotes, korean)
              if (item.attachmentCount > 0) {
                Text(
                  text = if (korean) "이미지 ${item.attachmentCount}장 첨부" else "${item.attachmentCount} image(s) attached",
                  style = MaterialTheme.typography.labelSmall,
                  color = accentInk.copy(alpha = 0.85f),
                )
              }
            }
          }
        }
      }
    }
    is CommanderChatTimelineItem.AgentBubble -> {
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.Start,
        verticalAlignment = Alignment.Top,
      ) {
        MongleObjectiveAvatarView(
          objectiveId = item.sessionId,
          avatarLooks = avatarLooks,
          fallbackInitial = item.speakerName.firstOrNull()?.uppercaseChar()?.toString() ?: "A",
          size = 26.dp,
          state = if (item.isStreaming) MongleSpec.STATE_RUNNING else MongleSpec.STATE_IDLE,
          role = if (item.isCommander) MongleSpec.ROLE_COMMANDER else MongleSpec.ROLE_MEMBER,
          modifier = Modifier.padding(top = 2.dp),
        )
        Spacer(Modifier.width(8.dp))
        Column(
          modifier = Modifier.widthIn(max = maxBubbleWidth),
          verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
          Row(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(
              text = item.speakerName,
              style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
              color = palette.secondaryText,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.weight(1f, fill = false),
            )
            if (clockText.isNotEmpty()) {
              Text(
                text = clockText,
                style = MaterialTheme.typography.labelSmall,
                color = palette.mutedText,
                maxLines = 1,
              )
            }
          }
          Surface(color = agentBg, shape = shape, modifier = Modifier.quoteOnHold(
            item.text, item.speakerName, onQuote.takeUnless { item.isStreaming })) {
            Box(Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
              MarkdownBody(
                text = item.text,
                style = MaterialTheme.typography.bodyMedium,
                color = agentFg,
              )
            }
          }
        }
      }
    }
    is CommanderChatTimelineItem.ToolActivity -> {
      Row(
        modifier = Modifier.fillMaxWidth().padding(start = 34.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        Icon(
          imageVector = if (item.ok == false) Icons.Outlined.ErrorOutline else Icons.Outlined.Build,
          contentDescription = null,
          modifier = Modifier.size(14.dp),
          tint = if (item.ok == false) palette.statusError else palette.mutedText,
        )
        val line = listOfNotNull(
          item.speakerName,
          item.name.takeIf(String::isNotBlank),
          item.detail.takeIf(String::isNotBlank),
          item.summary?.takeIf(String::isNotBlank),
        ).joinToString(" · ")
        Text(
          text = line,
          style = MaterialTheme.typography.labelSmall,
          color = if (item.ok == false) palette.statusError else palette.mutedText,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
    is CommanderChatTimelineItem.PeerMessage -> {
      Surface(
        shape = RoundedCornerShape(12.dp),
        color = palette.subtleSurface,
        border = BorderStroke(0.5.dp, palette.hairline),
        modifier = Modifier.fillMaxWidth().padding(start = 34.dp),
      ) {
        Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(
              text = "${item.from} → ${item.speakerName}",
              style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
              color = palette.secondaryText,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.weight(1f),
            )
            if (clockText.isNotEmpty()) {
              Text(clockText, style = MaterialTheme.typography.labelSmall, color = palette.mutedText, maxLines = 1)
            }
          }
          Text(
            text = item.text,
            style = MaterialTheme.typography.bodySmall,
            color = palette.primaryText,
          )
        }
      }
    }
    is CommanderChatTimelineItem.StatusNote -> {
      Box(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 2.dp), contentAlignment = Alignment.Center) {
        Text(
          text = item.text,
          style = MaterialTheme.typography.labelSmall,
          color = if (item.isError) palette.statusError else palette.mutedText,
          textAlign = TextAlign.Center,
        )
      }
    }
    is CommanderChatTimelineItem.SettledAskRow -> {
      val outcomeLabel = when (item.ask.outcome) {
        "approved" -> if (korean) "계획 승인됨" else "Plan approved"
        "revised" -> if (korean) "수정 요청함" else "Changes requested"
        "dismissed" -> if (korean) "답하지 않음" else "Skipped"
        else -> if (korean) "답변 완료" else "Answered"
      }
      Surface(
        shape = RoundedCornerShape(12.dp),
        color = palette.subtleSurface,
        border = BorderStroke(0.5.dp, palette.hairline),
        modifier = Modifier.fillMaxWidth().padding(start = 34.dp),
      ) {
        Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(
              text = "${item.speakerName} · $outcomeLabel",
              style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
              color = MaterialTheme.colorScheme.primary,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.weight(1f),
            )
            if (clockText.isNotEmpty()) {
              Text(clockText, style = MaterialTheme.typography.labelSmall, color = palette.mutedText, maxLines = 1)
            }
          }
          for (ans in item.ask.answers) {
            val line = listOf(ans.header, ans.value).filter(String::isNotBlank).joinToString(" → ")
            if (line.isNotBlank()) {
              Text(line, style = MaterialTheme.typography.bodySmall, color = palette.primaryText)
            }
          }
        }
      }
    }
  }
}

private fun formatCommanderClock(atMs: Long): String {
  if (atMs <= 0L) return ""
  return SimpleDateFormat("HH:mm", Locale.US).format(Date(atMs))
}


@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
private fun Modifier.quoteOnHold(text: String, source: String, onQuote: ((ConversationQuote) -> Unit)?): Modifier =
  if (onQuote == null || text.isBlank()) this else combinedClickable(
    onClick = {}, onLongClick = { onQuote(ConversationQuote(excerpt = text, sourceLabel = source)) },
  )
