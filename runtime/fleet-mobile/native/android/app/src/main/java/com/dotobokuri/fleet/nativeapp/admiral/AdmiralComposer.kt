package com.dotobokuri.fleet.nativeapp.admiral

import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.AlternateEmail
import androidx.compose.material.icons.rounded.Bolt
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Map
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ChatBubbleOutline
import com.dotobokuri.fleet.nativeapp.attachments.ImageMenuItems
import com.dotobokuri.fleet.nativeapp.attachments.rememberComposerPicker
import com.dotobokuri.fleet.nativeapp.ui.FleetMenuItem
import com.dotobokuri.fleet.nativeapp.ui.FleetPopover
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens
import androidx.compose.foundation.clickable
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material.icons.rounded.Timeline
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentPickerButton
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentStrings
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.conversation.*
import com.dotobokuri.fleet.nativeapp.profile.*
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
import com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import org.json.JSONObject

private fun Operation.candidate() =
  ReferenceCandidate(id, task.str("title"), kind = ReferenceCandidateKind.OPERATION, emoji = task.str("emoji"))

private fun Operation.mentionStatus(ko: Boolean) = when {
  task.has("archivedAt") || task.str("status") == "closed" -> ko.word("정리됨", "Archived")
  section == Section.ATTENTION -> ko.word("확인 대기", "Needs input")
  section == Section.ACTIVE -> ko.word("진행 중", "In progress")
  task.str("status") == "cancelled" -> ko.word("취소됨", "Cancelled")
  else -> ko.word("완료", "Completed")
}

/** Adapts the shared reference composer: operations and rooms behind `@`, Admiral's own commands behind `/`. */
@Composable
internal fun AdmiralComposer(
  nav: AdmiralNavigation,
  accent: ConversationAccent,
  compact: Boolean,
  onDeck: (Boolean) -> Unit,
  openActivity: () -> Unit,
  clear: () -> Unit,
  inPlanStage: Boolean = false,
) {
  val store = nav.store
  val state = store.state
  val ko = isAppKorean()
  val locale = rememberAppLocale()
  val strings = remember(locale) { ConversationStrings(locale) }
  val images by store.attachments.items.collectAsState()
  val document = store.draft
  var deck by remember { mutableStateOf<String?>(null) }
  var plugins by remember(store) { mutableStateOf<List<String>?>(null) }
  var roster by remember(store) { mutableStateOf<List<ProfileModelGroup>?>(null) }
  var confirmFull by remember { mutableStateOf(false) }
  LaunchedEffect(deck) {
    try {
      if (deck == "at" && plugins == null) plugins = store.session.listGlobalInstalledPlugins()
      if (deck == "slash" && roster.isNullOrEmpty()) roster = ProfileApi(store.session).loadModelRoster("agent")
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      if (deck == "slash") roster = emptyList()
    }
  }
  val operations = remember(state.tasks, state.delegations) { operations(state.tasks, state.delegations) }
  val query = document.token()?.query.orEmpty()
  var found by remember(store, store.feed.boundary) { mutableStateOf(emptyList<Operation>()) }
  LaunchedEffect(store, store.feed.boundary, query, deck == "slash") {
    if (query.isEmpty() || deck == "slash") {
      found = emptyList()
      return@LaunchedEffect
    }
    delay(200)
    found = try {
      val page = store.post(ConsoleRoute.ADMIRAL_TASK_HISTORY, JSONObject().put("query", query))
      operations(page.rows("tasks"), page.rows("delegations").associateBy { it.str("id") })
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      emptyList()
    }
  }
  val rooms = remember(state.details) {
    state.details.rows("taskforces").map { room ->
      ReferenceCandidate(TASKFORCE + room.str("taskforceId"), room.str("name"),
        subtitle = room.rows("members").map { it.str("label") }.filter(String::isNotBlank).joinToString(" · ").ifEmpty { null })
    }
  }
  // A picked operation vouches for itself: a past one is in no live list.
  val candidates = remember(document.chips, rooms, plugins) {
    document.chips.values.filter { it.kind == ReferenceCandidateKind.OPERATION } +
      buildCommodoreReferenceCandidates("", emptyList(), emptyList(), plugins.orEmpty()) + rooms
  }
  fun pick(candidate: ReferenceCandidate) {
    store.draft = store.draft.select(candidate, COMMODORE_REFERENCE_LIMITS)
  }

  val uiMode = when {
    inPlanStage -> "plan"
    state.fullCommand -> "full"
    store.composingPlan -> "plan"
    else -> "ask"
  }
  val sendAsPlan = inPlanStage || store.composingPlan
  val sending = store.pending == ConsoleRoute.ADMIRAL_MESSAGE
  val text = document.value.text
  val canSend = store.pending == null && text.isNotBlank() && text.length <= MAX_MESSAGE
  val stop = state.phase == "turn" && text.isBlank() && images.isEmpty() && !sending
  val full = document.chips.size >= MAX_COMMODORE_REFERENCES || document.entityCount >= MAX_COMMODORE_ENTITY_REFERENCES
  // Read delegated states into local immutable values so ReferenceComposer's deck lambdas recompose on load.
  val loadedPlugins = plugins.orEmpty()
  val loadedRoster = roster
  val foundOperations = found

  val placeholderText = when {
    inPlanStage -> ko.word("하고 싶은 말을 그대로 적으세요…", "Write what you want to change or ask…")
    uiMode == "plan" -> ko.word("이루고 싶은 것 한 줄이면 돼요…", "One line on what you want to achieve is enough…")
    uiMode == "full" -> ko.word("맡길 일을 적으면 바로 움직여요…", "Describe what to delegate — Admiral will act right away…")
    else -> ko.word("제독에게 요청을 입력하세요…", "Ask Admiral anything…")
  }

  var menu by remember { mutableStateOf(false) }
  var mentionNonce by remember { mutableLongStateOf(0L) }
  val imageStrings = remember(locale) { AttachmentStrings(locale) }
  val launchImages = rememberComposerPicker(store.attachments, imageStrings)
  val choose: (String) -> Unit = { nextMode ->
    when (nextMode) {
      "plan" -> store.enterPlanning()
      "full" -> confirmFull = true
      else -> {
        store.exitPlanCompose()
        if (state.fullCommand) store.command("ask")
      }
    }
  }

  ReferenceComposer(
    showAtButton = false, triggerAtNonce = mentionNonce,
    document = document, candidates = candidates, canSend = canSend, enabled = !sending,
    onEdit = {
      if (it.value.text.length <= MAX_MESSAGE) {
        store.draft = it
        if (inPlanStage && store.planError != null) store.planError = null
      }
    },
    placeholder = placeholderText,
    composerLabel = ko.word("제독에게 보낼 메시지", "Message to Admiral"),
    pickLabel = ko.word("작전·태스크포스 멘션", "Mention an operation or TaskForce"),
    onSend = { store.send(plan = sendAsPlan) }, onPickerVisibility = onDeck, onDeckModeChanged = { deck = it },
    focusNonce = if (inPlanStage) 0L else store.composerFocusNonce,
    referenceLimits = COMMODORE_REFERENCE_LIMITS,
    atDeckNote = if (full) strings.referenceLimitNote(MAX_COMMODORE_REFERENCES, MAX_COMMODORE_ENTITY_REFERENCES) else null,
    avatar = { candidate, size ->
      if (candidate.id.startsWith(TASKFORCE)) CrewAvatar(nav, candidate.id, candidate.label, size)
      else ReferenceCandidateAvatar(candidate, nav.looks, emptyMap(), size)
    },
    atSectionsProvider = { typed ->
      val recent = mentionableOperations(operations, System.currentTimeMillis())
      val known = recent.mapTo(HashSet()) { it.id }
      fun section(id: String, title: String, rows: List<Operation>) = ComposerDeckSection(id, title, rows.map { row ->
        val candidate = row.candidate()
        val taken = candidate.key in document.keys
        ComposerDeckAction(candidate.key, candidate.label, row.task.str("description").ifBlank { null },
          value = if (taken) strings.deckTaken else row.mentionStatus(ko), disabled = taken || full, checked = taken,
          icon = { OperationEmoji(row.task.str("emoji"), 24.dp) }, onSelect = { pick(candidate) })
      }, prefiltered = true)
      buildList {
        add(section("operations", ko.word("작전", "Operations"),
          if (typed.isEmpty()) recent.take(MAX_RECENT_MENTIONS) else recent.mentionMatches(typed)))
        addAll(buildCommodoreAtDeckSections(
          query = typed, document = document, currentCommodoreId = "", currentCommodoreName = "",
          commodores = emptyList(), activeObjectives = emptyList(), installedPlugins = loadedPlugins, avatarLooks = nav.looks,
          strings = strings, canAttachImage = false, onAttachImage = {}, canPasteQuote = false, onPasteQuote = {}, onPickCandidate = ::pick,
        ))
        add(ComposerDeckSection("taskforces", ko.word("태스크포스", "TaskForces"), rooms.map { room ->
          val taken = room.key in document.keys
          ComposerDeckAction(room.key, room.label, room.subtitle, value = if (taken) strings.deckTaken else null,
            disabled = taken || full, checked = taken, icon = { CrewAvatar(nav, room.id, room.label, 24.dp) }, onSelect = { pick(room) })
        }))
        // Past operations arrive late, so they go last and never push a row away from the finger.
        if (typed.isNotEmpty()) add(section("pastOperations", ko.word("지난 작전", "Past operations"),
          foundOperations.filter { it.id !in known }.mentionMatches(typed)))
      }
    },
    slashSectionsProvider = {
      admiralCommands(store, ko, strings, loadedRoster, includeChatCommands = !inPlanStage,
        openActivity = { store.draft = store.draft.clearToken(); openActivity() },
        clear = { store.draft = store.draft.clearToken(); clear() })
    },
    tray = {
      // Full command acts without asking, so any mode but the default stays named here.
      if (!inPlanStage && uiMode != "ask") ActiveMode(uiMode, enabled = store.pending == null) { choose("ask") }
    },
    leading = {
      Box {
        IconButton(onClick = { menu = true }, enabled = !sending, modifier = Modifier.size(48.dp)) {
          Icon(Icons.Outlined.Add, strings.composerMoreAria, Modifier.size(24.dp))
        }
        FleetPopover(menu, { menu = false }) {
          if (!inPlanStage) {
            for ((key, label) in commandModes(ko)) {
              FleetMenuItem(modeIcon(key, uiMode == key), label, enabled = store.pending == null && (uiMode != key || key == "plan")) {
                menu = false
                choose(key)
              }
            }
          }
          FleetMenuItem(Icons.Outlined.AlternateEmail, ko.word("작전·태스크포스 멘션", "Mention an operation or TaskForce")) {
            menu = false
            mentionNonce += 1L
          }
          ImageMenuItems(store.attachments, imageStrings, launchImages) { menu = false }
        }
      }
    },
    trailing = {
      com.dotobokuri.fleet.nativeapp.ui.ComposerAction(
        canSend = canSend,
        isSending = sending,
        sendLabel = strings.sendAria,
        sendingLabel = strings.sendingAria,
        onSend = { store.send(plan = sendAsPlan) },
        stopLabel = strings.stopTurn,
        isStopping = store.pending != null,
        onStop = if (stop) ({ store.change(ConsoleRoute.ADMIRAL_STOP) }) else null,
      )
    },
  )
  if (confirmFull) ConfirmFullCommand(store) { confirmFull = false }
}

private fun commandModes(ko: Boolean) = listOf(
  "ask" to ko.word("대화", "Chat"),
  "full" to ko.word("전권 위임", "Full command"),
  "plan" to ko.word("작전 입안", "Plan operation"),
)

private fun modeIcon(key: String, selected: Boolean) = when {
  selected -> Icons.Rounded.Check
  key == "full" -> Icons.Rounded.Bolt
  key == "plan" -> Icons.Rounded.Map
  else -> Icons.Rounded.ChatBubbleOutline
}

@Composable
private fun ActiveMode(mode: String, enabled: Boolean, onLeave: () -> Unit) {
  val ko = isAppKorean()
  val tokens = LocalFleetTokens.current
  val label = commandModes(ko).first { it.first == mode }.second
  Row(
    Modifier.padding(start = 16.dp, top = 8.dp).clip(CircleShape).background(tokens.surfaceRaised)
      .clickable(enabled = enabled, onClickLabel = ko.word("대화로 돌아가기", "Back to chat"), role = Role.Button, onClick = onLeave)
      .heightIn(min = 36.dp).padding(horizontal = 12.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    Text(label, style = MaterialTheme.typography.bodySmall, color = if (mode == "full") tokens.warnInk else tokens.textPrimary, maxLines = 1)
    Icon(Icons.Rounded.Close, null, Modifier.size(16.dp), tint = tokens.textSecondary)
  }
}

private fun admiralCommands(
  store: AdmiralStore,
  ko: Boolean,
  strings: ConversationStrings,
  roster: List<ProfileModelGroup>?,
  includeChatCommands: Boolean,
  openActivity: () -> Unit,
  clear: () -> Unit,
): List<ComposerDeckSection> {
  val settings = store.state.details
  val now = settings.optJSONObject("coordinates") ?: settings.optJSONObject("defaults")
  val model = now?.str("model").orEmpty()
  val effort = now?.str("effort").orEmpty()
  val rows = roster.orEmpty().flatMap { group -> group.rows.map { group.label to it } }
  val row = rows.firstOrNull { it.second.modelId == model || it.second.id == model }?.second
  fun set(nextModel: String, nextEffort: String) {
    store.draft = store.draft.clearToken()
    store.change(ConsoleRoute.ADMIRAL_COORDINATES, coordinatePatch(nextModel, nextEffort, now?.str("speed")?.ifEmpty { null }))
  }
  val tune: @Composable () -> Unit = { DeckIconBadge(Icons.Outlined.Tune, 24.dp, MaterialTheme.colorScheme.primary) }
  val models = rows.map { (group, item) ->
    ComposerDeckAction("model:${item.modelId}", item.label, group, checked = item === row, searchText = item.modelId, icon = tune) {
      set(item.modelId, effort.takeIf { it in item.effortLadder } ?: item.defaultEffort ?: item.effortLadder.firstOrNull() ?: effort)
    }
  }
  val efforts = (row?.effortLadder?.distinct()?.ifEmpty { null } ?: ProfileConstants.DEFAULT_EFFORTS).map { level ->
    ComposerDeckAction("effort:$level", strings.effortLabel(level), strings.effortDesc(level).ifBlank { null }, checked = level == effort, icon = tune) {
      set(model, level)
    }
  }
  return buildList {
    if (includeChatCommands) {
      add(
        ComposerDeckSection("commands", strings.deckSectionCommands, listOf(
          ComposerDeckAction("cmd:clear", "/clear", ko.word("제독 대화 기록 지우기", "Clear Admiral conversation"), searchText = "clear 지우기 비우기",
            disabled = store.feed.entries.isEmpty(), icon = { DeckIconBadge(Icons.Outlined.DeleteOutline, 24.dp, MaterialTheme.colorScheme.error) },
            onSelect = clear),
          ComposerDeckAction("cmd:panel", "/panel", ko.word("작전 패널 열기", "Open operations panel"), searchText = "activity operations panel 활동 작전",
            icon = { DeckIconBadge(Icons.Rounded.Timeline, 24.dp, MaterialTheme.colorScheme.primary) }, onSelect = openActivity),
        )),
      )
    }
    add(
      ComposerDeckSection("settings", strings.deckSectionSettings, listOf(
        ComposerDeckAction("set:model", "/model",
          if (roster == null) strings.slashLoadingModels else ko.word("제독 모델 바꾸기", "Change Admiral model"),
          value = row?.label ?: model, searchText = "model 모델", disabled = models.isEmpty(), icon = tune, children = models),
        ComposerDeckAction("set:effort", "/effort", strings.slashEffortDesc, value = effort.takeIf(String::isNotEmpty)?.let(strings::effortLabel),
          searchText = "effort 강도 추론", disabled = model.isEmpty(), icon = tune, children = efforts),
      )),
    )
  }
}
