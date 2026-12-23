package com.dotobokuri.fleet.nativeapp.objectives

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.AlternateEmail
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.PopupProperties
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentComposerState
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentDraftStrip
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentLimits
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentStrings
import com.dotobokuri.fleet.nativeapp.attachments.ImageMenuItems
import com.dotobokuri.fleet.nativeapp.attachments.ImageSource
import com.dotobokuri.fleet.nativeapp.attachments.rememberComposerPicker
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.conversation.COMMODORE_REFERENCE_LIMITS
import com.dotobokuri.fleet.nativeapp.conversation.ComposerEditors
import com.dotobokuri.fleet.nativeapp.conversation.ConversationQuote
import com.dotobokuri.fleet.nativeapp.conversation.ConversationQuoteCodec
import com.dotobokuri.fleet.nativeapp.conversation.ConversationQuoteTray
import com.dotobokuri.fleet.nativeapp.conversation.PasteQuoteItem
import com.dotobokuri.fleet.nativeapp.conversation.SentQuotes
import com.dotobokuri.fleet.nativeapp.conversation.ConversationJsonParser
import com.dotobokuri.fleet.nativeapp.conversation.ConversationStrings
import com.dotobokuri.fleet.nativeapp.conversation.HubSignal
import com.dotobokuri.fleet.nativeapp.conversation.ReferenceCandidateAvatar
import com.dotobokuri.fleet.nativeapp.conversation.ReferenceComposer
import com.dotobokuri.fleet.nativeapp.conversation.ReferenceDocument
import com.dotobokuri.fleet.nativeapp.conversation.TranscriptEntry
import com.dotobokuri.fleet.nativeapp.conversation.buildCommodoreAtDeckSections
import com.dotobokuri.fleet.nativeapp.conversation.buildCommodoreReferenceCandidates
import com.dotobokuri.fleet.nativeapp.conversation.chatAgentBubbleColors
import com.dotobokuri.fleet.nativeapp.conversation.chatBubbleShape
import com.dotobokuri.fleet.nativeapp.conversation.conversationAccent
import com.dotobokuri.fleet.nativeapp.conversation.sendMessage
import com.dotobokuri.fleet.nativeapp.conversation.transcript
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView
import com.dotobokuri.fleet.nativeapp.mongle.MongleObjectiveAvatarView
import com.dotobokuri.fleet.nativeapp.mongle.MongleSpec
import com.dotobokuri.fleet.nativeapp.openui.MarkdownBody
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectiveItem
import com.dotobokuri.fleet.nativeapp.ui.home.rememberHomePalette
import java.text.DateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * B-16 Objective Detail bottom-anchored follow-up composer & collapsible Goal Chat drawer.
 *
 * Parity rules:
 * - NEVER auto-opens on screen entry (`drawerOpen` starts false; opens only on explicit user
 *   tap or upon sending a message).
 * - Projects owning Commodore transcript (`threadObjectiveId` / `objective` / `references`) +
 *   `consultations` + `decisions` + related `asks` via [ObjectiveConversationProjector].
 * - Reuses #3736 `ReferenceComposer` + `buildCommodoreAtDeckSections` (`ReferenceCandidateAvatar`).
 * - Sends to `POST /api/v1/commodore/message` with `threadObjectiveId = objective.id`.
 */
internal class ObjectiveDrawerOverlayHost {
  var active by mutableStateOf<(@Composable () -> Unit)?>(null)
}

@Composable
internal fun ObjectiveDetailBottomConversationDock(
  session: ConsoleSessionHandle,
  objective: ObjectiveItem,
  commodoreName: String,
  commodores: List<CommodoreItem>,
  activeObjectives: List<HomeActiveObjectiveItem>,
  avatarLooks: Map<String, AvatarLook>,
  korean: Boolean,
  modifier: Modifier = Modifier,
  overlayHost: ObjectiveDrawerOverlayHost? = null,
) {
  val palette = rememberHomePalette()
  val isDark = LocalFleetDarkTheme.current
  val accent = remember(isDark) { conversationAccent(null, isDark) }
  val scope = rememberCoroutineScope()
  val clipboard = LocalClipboardManager.current
  val locale = remember(korean) { if (korean) Locale.KOREAN else Locale.ENGLISH }
  val convStrings = remember(locale) { ConversationStrings(locale) }
  val attachmentStrings = remember(locale) { AttachmentStrings(locale) }
  val readOnly = !session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL || objective.archived

  // Strictly NEVER auto-open on entry.
  var drawerOpen by remember(session.sessionKey, objective.id) { mutableStateOf(false) }
  var decisionsOnly by remember(session.sessionKey, objective.id) { mutableStateOf(false) }
  var document by remember(session.sessionKey, objective.id) { mutableStateOf(ReferenceDocument()) }
  var quotes by remember(session.sessionKey, objective.id) { mutableStateOf<List<ConversationQuote>>(emptyList()) }
  var entries by remember(session.sessionKey, objective.id) { mutableStateOf<List<TranscriptEntry>>(emptyList()) }
  var isLoading by remember(session.sessionKey, objective.id) { mutableStateOf(false) }
  var isSending by remember(session.sessionKey, objective.id) { mutableStateOf(false) }
  var sendError by remember(session.sessionKey, objective.id) { mutableStateOf<String?>(null) }
  var reloadTick by remember(session.sessionKey, objective.id) { mutableIntStateOf(0) }
  var triggerAtNonce by remember { mutableLongStateOf(0L) }
  var moreMenuOpen by remember { mutableStateOf(false) }
  val editors = remember(session.sessionKey, objective.id) { ComposerEditors() }

  val attachmentState = remember(session.sessionKey, objective.id, attachmentStrings) {
    AttachmentComposerState(
      scope = scope,
      transport = session,
      limits = AttachmentLimits(maxCount = AttachmentLimits.MAX_COMMODORE_IMAGES),
      strings = attachmentStrings,
      uploadOnAdd = false,
    )
  }
  val attachmentItems by attachmentState.items.collectAsState()
  val hasFailedAttachments = attachmentItems.any { it.state.failure != null }
  val launchImagePicker = rememberComposerPicker(attachmentState, attachmentStrings)

  DisposableEffect(overlayHost, editors.imageId, editors.quoteId, readOnly) {
    if (overlayHost != null && !readOnly && (editors.imageId != null || editors.quoteId != null)) {
      overlayHost.active = {
        editors.Overlay(attachmentState, attachmentStrings, quotes) { quotes = it }
      }
    } else {
      overlayHost?.active = null
    }
    onDispose { overlayHost?.active = null }
  }

  // Refresh owning commodore transcript when drawer opens or new events arrive.
  DisposableEffect(session.sessionKey, objective.commodoreId, drawerOpen) {
    val detach = if (drawerOpen && session.isValid) {
      session.conversationEvents?.subscribe(objective.commodoreId) { signal ->
        when (signal) {
          is HubSignal.Event, HubSignal.Ready -> reloadTick += 1
          else -> Unit
        }
      }
    } else null
    onDispose { detach?.invoke() }
  }

  LaunchedEffect(session.sessionKey, objective.commodoreId, drawerOpen, reloadTick) {
    if (!session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL) return@LaunchedEffect
    if (!drawerOpen && entries.isNotEmpty()) return@LaunchedEffect
    if (entries.isEmpty()) isLoading = true
    try {
      val raw = session.transcript(objective.commodoreId, before = null, limit = 120)
      val page = withContext(Dispatchers.Default) {
        ConversationJsonParser.parseTranscriptPage(raw, objective.commodoreId)
      }
      if (session.isValid) entries = page.entries
    } catch (e: CancellationException) {
      throw e
    } catch (_: Throwable) {
      // Keep existing entries if refresh fails transiently.
    } finally {
      isLoading = false
    }
  }

  val projection = remember(objective, entries, commodoreName, korean) {
    ObjectiveConversationProjector.project(
      objective = objective,
      entries = entries,
      commodoreName = commodoreName,
      korean = korean,
    )
  }

  val displayedItems = remember(projection, decisionsOnly) {
    if (decisionsOnly) projection.decisions else projection.items
  }

  val listState = rememberLazyListState()
  LaunchedEffect(drawerOpen, displayedItems.size) {
    if (drawerOpen && displayedItems.isNotEmpty()) {
      listState.animateScrollToItem(displayedItems.lastIndex)
    }
  }

  val commodoresById = remember(commodores) { commodores.associateBy { it.id } }
  val referenceCandidates = remember(objective.commodoreId, commodores, activeObjectives) {
    buildCommodoreReferenceCandidates(
      currentCommodoreId = objective.commodoreId,
      commodores = commodores,
      activeObjectives = activeObjectives,
      installedPlugins = emptyList(),
    )
  }

  val hasSendable = document.value.text.trim().isNotEmpty() || document.chips.isNotEmpty() || quotes.isNotEmpty() || attachmentItems.isNotEmpty()
  val canSend = !readOnly && !isSending && hasSendable && !hasFailedAttachments

  val doSend: () -> Unit = {
    if (canSend) {
      val submittedDocument = document
      val submittedQuotes = quotes
      val (rawText, refs) = submittedDocument.serializeCommodoreMessage()
      val text = ConversationQuoteCodec.compose(rawText, submittedQuotes)
      val hasImages = attachmentItems.isNotEmpty()
      if (text.isNotEmpty() || refs.isNotEmpty() || hasImages) {
        isSending = true
        sendError = null
        scope.launch {
          try {
            val attachmentIds = if (hasImages) {
              attachmentState.prepareAttachmentIdsForSend()
            } else emptyList()
            session.sendMessage(
              commodoreId = objective.commodoreId,
              text = text,
              clientSendId = UUID.randomUUID().toString(),
              attachmentIds = attachmentIds,
              references = refs,
              threadObjectiveId = objective.id,
              language = if (korean) "ko" else "en",
            )
            if (document.value.text == submittedDocument.value.text && document.chips == submittedDocument.chips) {
              document = ReferenceDocument()
            }
            if (submittedQuotes.isNotEmpty()) {
              quotes = quotes - submittedQuotes.toSet()
            }
            if (attachmentIds.isNotEmpty()) {
              attachmentState.clearSentAttachments(attachmentIds)
            }
            drawerOpen = true
            reloadTick += 1
          } catch (e: CancellationException) {
            throw e
          } catch (e: Throwable) {
            sendError = e.toCommanderChatError(korean, CommanderChatFallbackError.SEND)
          } finally {
            isSending = false
          }
        }
      }
    }
  }

  Surface(
    modifier = modifier
      .fillMaxWidth()
      .imePadding(),
    color = palette.canvas,
    shadowElevation = 6.dp,
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .navigationBarsPadding(),
    ) {
      HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)

      // Expandable Goal Chat Drawer (explicit user toggle or post-send only)
      AnimatedVisibility(
        visible = drawerOpen,
        enter = expandVertically(expandFrom = Alignment.Bottom) + fadeIn(),
        exit = shrinkVertically(shrinkTowards = Alignment.Bottom) + fadeOut(),
      ) {
        Column(
          modifier = Modifier
            .fillMaxWidth()
            .background(palette.canvas),
        ) {
          // Drawer Header: `목표 대화`, participant names, `결정만` switch, collapse button
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .padding(start = 14.dp, end = 6.dp, top = 8.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
              SwarmTitleText(
                title = if (korean) "목표 대화" else "Goal chat",
                isSwarm = objective.isSwarm,
                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                color = palette.primaryText,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                korean = korean,
              )
              val participantNames = projection.participants.map { it.name }.distinct().joinToString(" · ")
              val metaText = if (decisionsOnly) {
                if (korean) "결정 ${projection.decisions.size}개 · 시간순" else "Decisions: ${projection.decisions.size} · Oldest first"
              } else {
                participantNames.ifBlank { commodoreName }
              }
              Text(
                text = metaText,
                style = MaterialTheme.typography.labelSmall,
                color = palette.mutedText,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }
            Row(
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
              Text(
                text = if (korean) "결정만" else "Decisions only",
                style = MaterialTheme.typography.labelSmall,
                color = palette.secondaryText,
                maxLines = 1,
              )
              Switch(
                checked = decisionsOnly,
                onCheckedChange = { decisionsOnly = it },
              )
            }
            IconButton(
              onClick = { drawerOpen = false },
              modifier = Modifier.size(36.dp),
            ) {
              Icon(
                imageVector = Icons.Outlined.ExpandMore,
                contentDescription = if (korean) "접기" else "Collapse",
                tint = palette.secondaryText,
              )
            }
          }

          HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)

          // Drawer Timeline
          Box(
            modifier = Modifier
              .fillMaxWidth()
              .heightIn(min = 120.dp, max = 300.dp),
          ) {
            when {
              isLoading && displayedItems.isEmpty() -> {
                Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
                  CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                }
              }
              displayedItems.isEmpty() -> {
                Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
                  Text(
                    text = if (decisionsOnly) {
                      if (korean) "기록된 결정이 아직 없어요." else "No decisions recorded yet."
                    } else {
                      if (korean) "이 목표에 이어진 대화가 아직 없어요." else "No conversation on this objective yet."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = palette.mutedText,
                    textAlign = TextAlign.Center,
                  )
                }
              }
              else -> {
                LazyColumn(
                  state = listState,
                  contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp),
                  verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                  items(displayedItems, key = { it.id }) { item ->
                    ObjectiveChatRow(
                      item = item,
                      commodoresById = commodoresById,
                      avatarLooks = avatarLooks,
                      accentBubble = accent.bubble,
                      accentInk = accent.ink,
                      isDark = isDark,
                      korean = korean,
                    )
                  }
                }
              }
            }
          }
          HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)
        }
      }

      // Collapsed handle bar (to explicitly open/close Goal Chat drawer)
      if (!drawerOpen) {
        val count = projection.items.count { it !is ObjectiveChatItem.DateDivider }
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button) { drawerOpen = true }
            .padding(horizontal = 14.dp, vertical = 7.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Icon(
            imageVector = Icons.Outlined.ChatBubbleOutline,
            contentDescription = null,
            modifier = Modifier.size(16.dp),
            tint = palette.secondaryText,
          )
          SwarmTitleText(
            title = if (korean) "목표 대화" else "Goal chat",
            isSwarm = objective.isSwarm,
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
            color = palette.primaryText,
            maxLines = 1,
            korean = korean,
          )
          if (count > 0) {
            Text(
              text = count.toString(),
              style = MaterialTheme.typography.labelSmall,
              color = palette.mutedText,
            )
          }
          if (projection.decisions.isNotEmpty()) {
            Text(
              text = if (korean) "· 결정 ${projection.decisions.size}개" else "· ${projection.decisions.size} decisions",
              style = MaterialTheme.typography.labelSmall,
              color = palette.mutedText,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.weight(1f),
            )
          } else {
            Spacer(Modifier.weight(1f))
          }
          Icon(
            imageVector = Icons.Outlined.ExpandLess,
            contentDescription = if (korean) "목표 대화 열기" else "Open goal chat",
            modifier = Modifier.size(18.dp),
            tint = palette.mutedText,
          )
        }
      }

      if (!sendError.isNullOrBlank()) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 2.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Text(
            text = sendError!!,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.error,
            modifier = Modifier.weight(1f),
          )
          IconButton(onClick = { sendError = null }, modifier = Modifier.size(24.dp)) {
            Icon(Icons.Outlined.Close, null, Modifier.size(14.dp))
          }
        }
      }

      // Bottom-anchored 1:1 shared `@` composer (sends with `threadObjectiveId = objective.id`)
      Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp)) {
        if (!readOnly) {
          ConversationQuoteTray(quotes, korean, editors) { quotes = it }
        }
        if (!readOnly && attachmentItems.isNotEmpty()) {
          AttachmentDraftStrip(
            state = attachmentState,
            strings = attachmentStrings,
            enabled = !isSending,
            onEdit = { editors.imageId = it },
          )
        }
        ReferenceComposer(
          imageInput = attachmentState.takeIf { !readOnly && !isSending },
          document = document,
          candidates = referenceCandidates,
          onEdit = { document = it },
          accent = accent,
          placeholder = if (readOnly) {
            if (korean) "보기 전용 연결에서는 보낼 수 없어요." else "Read-only connections cannot send messages."
          } else {
            if (korean) "이 목표로 대화하기…" else "Message about this goal…"
          },
          composerLabel = if (korean) "목표 이어 말하기 입력창" else "Goal follow-up composer",
          pickLabel = if (korean) "참조 추가" else "Add reference",
          canSend = canSend,
          onSend = doSend,
          onPickerVisibility = {},
          enabled = !readOnly,
          showAtButton = false,
          triggerAtNonce = triggerAtNonce,
          referenceLimits = COMMODORE_REFERENCE_LIMITS,
          atSectionsProvider = { query ->
            buildCommodoreAtDeckSections(
              query = query,
              document = document,
              currentCommodoreId = objective.commodoreId,
              currentCommodoreName = commodoreName,
              commodores = commodores,
              activeObjectives = activeObjectives,
              installedPlugins = emptyList(),
              avatarLooks = avatarLooks,
              strings = convStrings,
              canAttachImage = !readOnly && attachmentState.canAddMore && !isSending,
              onAttachImage = {
                document = document.clearToken()
                launchImagePicker(ImageSource.Photos)
              },
              canPasteQuote = !readOnly && !isSending,
              onPasteQuote = {
                document = document.clearToken()
                val text = clipboard.getText()?.text.orEmpty()
                if (text.isNotBlank()) {
                  quotes = ConversationQuoteCodec.add(
                    quotes,
                    ConversationQuote(excerpt = text, sourceLabel = if (korean) "클립보드" else "Clipboard"),
                  )
                }
              },
              onPickCandidate = { candidate ->
                document = document.select(candidate, COMMODORE_REFERENCE_LIMITS)
              },
            )
          },
          avatar = { candidate, size ->
            ReferenceCandidateAvatar(candidate, avatarLooks, commodoresById, size)
          },
          tray = {},
          leading = {
            if (!readOnly) {
              Box {
                IconButton(
                  onClick = { moreMenuOpen = true },
                  enabled = !isSending,
                  modifier = Modifier.size(40.dp),
                ) {
                  Icon(
                    imageVector = Icons.Outlined.Add,
                    contentDescription = convStrings.composerMoreAria,
                    modifier = Modifier.size(22.dp),
                  )
                }
                DropdownMenu(
                  expanded = moreMenuOpen,
                  onDismissRequest = { moreMenuOpen = false },
                  properties = PopupProperties(focusable = false),
                ) {
                  ImageMenuItems(attachmentState, attachmentStrings, launchImagePicker) { moreMenuOpen = false }
                  PasteQuoteItem(
                    korean = korean,
                    onQuote = { quotes = ConversationQuoteCodec.add(quotes, it) },
                    dismiss = { moreMenuOpen = false },
                  )
                  DropdownMenuItem(
                    text = { Text(convStrings.menuInsertMention) },
                    leadingIcon = { Icon(Icons.Outlined.AlternateEmail, null, Modifier.size(18.dp)) },
                    onClick = {
                      moreMenuOpen = false
                      triggerAtNonce += 1L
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
              modifier = Modifier.size(40.dp).semantics {
                contentDescription = if (korean) "보내기" else "Send"
              },
            ) {
              Box(
                modifier = Modifier
                  .size(32.dp)
                  .clip(CircleShape)
                  .background(accent.button.copy(alpha = if (canSend || isSending) 1f else 0.5f)),
                contentAlignment = Alignment.Center,
              ) {
                if (isSending) {
                  CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp, color = accent.icon)
                } else {
                  Icon(
                    Icons.Rounded.ArrowUpward,
                    null,
                    Modifier.size(17.dp),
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
private fun ObjectiveChatRow(
  item: ObjectiveChatItem,
  commodoresById: Map<String, CommodoreItem>,
  avatarLooks: Map<String, AvatarLook>,
  accentBubble: androidx.compose.ui.graphics.Color,
  accentInk: androidx.compose.ui.graphics.Color,
  isDark: Boolean,
  korean: Boolean,
) {
  val palette = rememberHomePalette()
  val (agentBg, agentFg) = remember(isDark) { chatAgentBubbleColors(isDark) }
  val shape = remember(isDark) { chatBubbleShape(isDark) }

  when (item) {
    is ObjectiveChatItem.DateDivider -> {
      Box(Modifier.fillMaxWidth().padding(vertical = 2.dp), contentAlignment = Alignment.Center) {
        Text(item.label, style = MaterialTheme.typography.labelSmall, color = palette.mutedText)
      }
    }
    is ObjectiveChatItem.Decision -> {
      Surface(
        shape = RoundedCornerShape(12.dp),
        color = palette.floatingSurface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.35f)),
        modifier = Modifier.fillMaxWidth(),
      ) {
        Row(
          modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp),
          horizontalArrangement = Arrangement.spacedBy(8.dp),
          verticalAlignment = Alignment.Top,
        ) {
          ObjectiveSpeakerAvatar(item.speaker, commodoresById, avatarLooks)
          Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(
              modifier = Modifier.fillMaxWidth(),
              horizontalArrangement = Arrangement.spacedBy(6.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Surface(shape = RoundedCornerShape(999.dp), color = palette.statusPositiveBg) {
                Text(
                  text = if (korean) "결정" else "Decision",
                  color = palette.statusPositive,
                  fontSize = 10.sp,
                  fontWeight = FontWeight.SemiBold,
                  modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp),
                )
              }
              Text(
                text = item.title,
                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                color = palette.primaryText,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
              )
              if (item.at > 0L) {
                Text(
                  text = formatDrawerClockTime(item.at, korean),
                  style = MaterialTheme.typography.labelSmall,
                  color = palette.mutedText,
                  maxLines = 1,
                )
              }
            }
            if (item.answer.isNotBlank()) {
              Text(
                text = "→ ${item.answer}",
                style = MaterialTheme.typography.bodySmall,
                color = palette.secondaryText,
              )
            }
          }
        }
      }
    }
    is ObjectiveChatItem.Line -> {
      val isHuman = item.speaker.kind == ObjectiveChatSpeakerKind.HUMAN
      val clockText = remember(item.at, korean) { if (item.at > 0L) formatDrawerClockTime(item.at, korean) else "" }
      if (isHuman) {
        Column(
          modifier = Modifier.fillMaxWidth().padding(start = 48.dp),
          horizontalAlignment = Alignment.End,
          verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
          if (clockText.isNotEmpty()) {
            Text(
              text = clockText,
              style = MaterialTheme.typography.labelSmall,
              color = palette.mutedText,
              maxLines = 1,
            )
          }
          Surface(color = accentBubble, shape = shape) {
            Column(
              modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
              verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
              if (item.quotes.isNotEmpty()) {
                SentQuotes(item.quotes, korean)
              }
              if (item.text.isNotEmpty()) {
                Text(
                  text = item.text,
                  style = MaterialTheme.typography.bodySmall,
                  color = accentInk,
                )
              }
            }
          }
        }
      } else {
        Row(
          modifier = Modifier.fillMaxWidth().padding(end = 12.dp),
          horizontalArrangement = Arrangement.spacedBy(8.dp),
          verticalAlignment = Alignment.Top,
        ) {
          ObjectiveSpeakerAvatar(item.speaker, commodoresById, avatarLooks)
          Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            val tag = when (item.kind) {
              "consult" -> if (korean) "${item.speaker.name} · 자문" else "${item.speaker.name} · Consultation"
              "reply" -> if (korean) "${item.speaker.name} · 답변" else "${item.speaker.name} · Reply"
              "ask" -> if (korean) "${item.speaker.name} · 질문" else "${item.speaker.name} · Question"
              else -> item.speaker.name
            }
            Row(
              horizontalArrangement = Arrangement.spacedBy(6.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Text(
                text = tag,
                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                color = palette.primaryText,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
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
            Surface(color = agentBg, shape = shape) {
              Box(Modifier.padding(horizontal = 12.dp, vertical = 9.dp)) {
                MarkdownBody(
                  text = item.text,
                  style = MaterialTheme.typography.bodySmall,
                  color = agentFg,
                )
              }
            }
          }
        }
      }
    }
  }
}

@Composable
private fun ObjectiveSpeakerAvatar(
  speaker: ObjectiveChatSpeaker,
  commodoresById: Map<String, CommodoreItem>,
  avatarLooks: Map<String, AvatarLook>,
) {
  when (speaker.kind) {
    ObjectiveChatSpeakerKind.COMMODORE -> {
      val cid = speaker.commodoreId ?: return
      val item = commodoresById[cid]
      MongleAvatarView(
        commodoreId = cid,
        avatarLooks = avatarLooks,
        runPhase = item?.runPhase,
        runStep = item?.runStep,
        fallbackInitial = speaker.name.firstOrNull()?.uppercaseChar()?.toString() ?: "C",
        size = 24.dp,
      )
    }
    ObjectiveChatSpeakerKind.COMMANDER -> {
      val oid = speaker.objectiveId ?: return
      MongleObjectiveAvatarView(
        objectiveId = oid,
        avatarLooks = avatarLooks,
        fallbackInitial = "C",
        size = 24.dp,
        role = MongleSpec.ROLE_COMMANDER,
      )
    }
    ObjectiveChatSpeakerKind.HUMAN -> Unit
  }
}

private fun formatDrawerClockTime(atMs: Long, korean: Boolean): String {
  val locale = if (korean) Locale.KOREAN else Locale.ENGLISH
  return DateFormat.getTimeInstance(DateFormat.SHORT, locale).format(Date(atMs))
}
