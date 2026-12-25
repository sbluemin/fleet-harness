package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.ui.FleetDropdownMenu
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Forum
import androidx.compose.ui.input.pointer.pointerInput
import com.dotobokuri.fleet.nativeapp.ui.home.chatEdgeFade
import com.dotobokuri.fleet.nativeapp.ui.home.chatPageColor
import com.dotobokuri.fleet.nativeapp.conversation.ChatTopBar
import com.dotobokuri.fleet.nativeapp.conversation.HoldForMessageMenu
import com.dotobokuri.fleet.nativeapp.conversation.PERSON_BUBBLE_FRACTION
import com.dotobokuri.fleet.nativeapp.ui.FleetMenuButton
import com.dotobokuri.fleet.nativeapp.ui.FleetMenuItem
import com.dotobokuri.fleet.nativeapp.ui.FleetSpace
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
import com.dotobokuri.fleet.nativeapp.conversation.ChatBubbleShape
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
 * The objective's own conversation: what the person and the Commodore said about it, the Commander's
 * consultations, and the decisions. Sends to the owning Commodore with this objective attached.
 */
@Composable
internal fun ObjectiveGoalChat(
  session: ConsoleSessionHandle,
  objective: ObjectiveItem,
  commodoreName: String,
  commodores: List<CommodoreItem>,
  activeObjectives: List<HomeActiveObjectiveItem>,
  avatarLooks: Map<String, AvatarLook>,
  korean: Boolean,
  onClose: () -> Unit,
) {
  BackHandler(onBack = onClose)
  val palette = rememberHomePalette()
  val isDark = LocalFleetDarkTheme.current
  val accent = remember(isDark) { conversationAccent(isDark) }
  val scope = rememberCoroutineScope()
  val clipboard = LocalClipboardManager.current
  val locale = remember(korean) { if (korean) Locale.KOREAN else Locale.ENGLISH }
  val convStrings = remember(locale) { ConversationStrings(locale) }
  val attachmentStrings = remember(locale) { AttachmentStrings(locale) }
  val readOnly = !session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL || objective.archived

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

  // Refresh owning commodore transcript when drawer opens or new events arrive.
  DisposableEffect(session.sessionKey, objective.commodoreId) {
    val detach = if (session.isValid) {
      session.conversationEvents?.subscribe(objective.commodoreId) { signal ->
        when (signal) {
          is HubSignal.Event, HubSignal.Ready -> reloadTick += 1
          else -> Unit
        }
      }
    } else null
    onDispose { detach?.invoke() }
  }

  LaunchedEffect(session.sessionKey, objective.commodoreId, reloadTick) {
    if (!session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL) return@LaunchedEffect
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
  LaunchedEffect(displayedItems.size) {
    if (displayedItems.isNotEmpty()) {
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

  Box(Modifier.fillMaxSize().background(chatPageColor(isDark)).pointerInput(Unit) {}) {
    Column(Modifier.fillMaxSize().statusBarsPadding().imePadding().navigationBarsPadding()) {
      ChatTopBar(
        name = if (korean) "목표 대화" else "Goal chat",
        backLabel = if (korean) "뒤로" else "Back",
        onBack = onClose,
        avatar = {
          MongleObjectiveAvatarView(objective.id, avatarLooks, "O", size = 32.dp, state = objective.commanderAvatarState())
        },
      ) {
        FleetMenuButton(if (korean) "대화 메뉴" else "Conversation menu") { dismiss ->
          FleetMenuItem(
            if (decisionsOnly) Icons.Outlined.Forum else Icons.Outlined.Check,
            if (decisionsOnly) (if (korean) "모두 보기" else "Show everything") else if (korean) "결정만 보기" else "Decisions only",
          ) { dismiss(); decisionsOnly = !decisionsOnly }
        }
      }
      Box(Modifier.weight(1f).fillMaxWidth().chatEdgeFade(chatPageColor(isDark))) {
        when {
          isLoading && displayedItems.isEmpty() -> CircularProgressIndicator(Modifier.align(Alignment.Center).size(24.dp), strokeWidth = 2.dp)
          displayedItems.isEmpty() -> Text(
            text = if (decisionsOnly) {
              if (korean) "기록된 결정이 아직 없어요." else "No decisions recorded yet."
            } else {
              if (korean) "이 목표에 이어진 대화가 아직 없어요." else "No conversation on this objective yet."
            },
            modifier = Modifier.align(Alignment.Center).padding(24.dp),
            style = MaterialTheme.typography.bodyLarge,
            color = palette.secondaryText,
            textAlign = TextAlign.Center,
          )
          else -> BoxWithConstraints(Modifier.fillMaxSize()) {
            val personWidth = (maxWidth - 40.dp) * PERSON_BUBBLE_FRACTION
            LazyColumn(Modifier.fillMaxSize(), listState, PaddingValues(start = 20.dp, end = 20.dp, top = 12.dp, bottom = 16.dp)) {
              itemsIndexed(displayedItems, key = { _, item -> item.id }) { index, item ->
                val before = displayedItems.subList(0, index).lastOrNull { it !is ObjectiveChatItem.DateDivider }
                ObjectiveChatRow(
                  item = item,
                  named = item.speakerKey != before?.speakerKey,
                  commodoresById = commodoresById,
                  avatarLooks = avatarLooks,
                  accentBubble = accent.bubble,
                  accentInk = accent.ink,
                  personWidth = personWidth,
                  korean = korean,
                  onQuote = if (readOnly) null else ({ quotes = ConversationQuoteCodec.add(quotes, it) }),
                )
              }
            }
          }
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
                FleetDropdownMenu(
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
            com.dotobokuri.fleet.nativeapp.ui.ComposerAction(
              canSend = canSend,
              isSending = isSending,
              sendLabel = if (korean) "보내기" else "Send",
              sendingLabel = if (korean) "보내는 중" else "Sending",
              onSend = doSend,
            )
          },
        )
      }
    }
    if (!readOnly) editors.Overlay(attachmentState, attachmentStrings, quotes) { quotes = it }
  }
}

private val ObjectiveChatItem.speakerKey: String?
  get() = when (this) {
    is ObjectiveChatItem.Line -> speaker.key
    is ObjectiveChatItem.Decision -> speaker.key
    is ObjectiveChatItem.DateDivider -> null
  }

@Composable
private fun ObjectiveChatRow(
  item: ObjectiveChatItem,
  named: Boolean,
  commodoresById: Map<String, CommodoreItem>,
  avatarLooks: Map<String, AvatarLook>,
  accentBubble: androidx.compose.ui.graphics.Color,
  accentInk: androidx.compose.ui.graphics.Color,
  personWidth: androidx.compose.ui.unit.Dp,
  korean: Boolean,
  onQuote: ((ConversationQuote) -> Unit)?,
) {
  val palette = rememberHomePalette()
  val top = Modifier.padding(top = if (named) FleetSpace.Turn else FleetSpace.Paragraph)
  when (item) {
    is ObjectiveChatItem.DateDivider -> Unit
    is ObjectiveChatItem.Decision -> Column(top.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
      Text(
        "${item.speaker.name} · ${if (korean) "결정" else "Decision"}",
        style = MaterialTheme.typography.bodySmall, color = palette.secondaryText,
      )
      HoldForMessageMenu(item.at, listOf(item.title, item.answer).filter(String::isNotBlank).joinToString("\n"), item.speaker.name, onQuote) {
        Column {
          Text(item.title, style = MaterialTheme.typography.bodyLarge, color = palette.primaryText)
          if (item.answer.isNotBlank()) Text("→ ${item.answer}", style = MaterialTheme.typography.bodyLarge, color = palette.primaryText)
        }
      }
    }
    is ObjectiveChatItem.Line -> if (item.speaker.kind == ObjectiveChatSpeakerKind.HUMAN) {
      Column(top.fillMaxWidth(), horizontalAlignment = Alignment.End) {
        HoldForMessageMenu(item.at, item.text, item.speaker.name, onQuote, Modifier.widthIn(max = personWidth)) {
          Surface(color = accentBubble, shape = ChatBubbleShape) {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
              if (item.quotes.isNotEmpty()) SentQuotes(item.quotes, korean)
              if (item.text.isNotEmpty()) Text(item.text, style = MaterialTheme.typography.bodyLarge, color = accentInk)
            }
          }
        }
      }
    } else Column(top.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
      val tag = when (item.kind) {
        "consult" -> if (korean) "자문" else "Consultation"
        "reply" -> if (korean) "답변" else "Reply"
        "ask" -> if (korean) "질문" else "Question"
        else -> null
      }
      if (named || tag != null) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          ObjectiveSpeakerAvatar(item.speaker, commodoresById, avatarLooks)
          Text(
            listOfNotNull(item.speaker.name, tag).joinToString(" · "),
            style = MaterialTheme.typography.bodySmall, color = palette.secondaryText, maxLines = 1, overflow = TextOverflow.Ellipsis,
          )
        }
      }
      HoldForMessageMenu(item.at, item.text, item.speaker.name, onQuote) {
        MarkdownBody(item.text, MaterialTheme.typography.bodyLarge.copy(lineHeight = 26.sp), palette.primaryText)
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
