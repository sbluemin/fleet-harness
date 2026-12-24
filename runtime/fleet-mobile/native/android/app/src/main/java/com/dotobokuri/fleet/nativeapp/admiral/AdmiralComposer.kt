package com.dotobokuri.fleet.nativeapp.admiral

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

  ReferenceComposer(
    document = document, candidates = candidates, accent = accent, canSend = canSend, enabled = !sending,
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
      if (!inPlanStage && !compact) {
        CommandModes(
          selectedMode = uiMode,
          accent = accent,
          enabled = store.pending == null,
          choose = { nextMode ->
            when (nextMode) {
              "plan" -> store.enterPlanning()
              "full" -> confirmFull = true
              else -> {
                store.exitPlanCompose()
                if (state.fullCommand) store.command("ask")
              }
            }
          },
        )
      }
    },
    leading = { AttachmentPickerButton(store.attachments, enabled = !sending, strings = remember(locale) { AttachmentStrings(locale) }) },
    trailing = {
      val label = when {
        stop -> strings.stopTurn
        sending -> strings.sendingAria
        else -> strings.sendAria
      }
      IconButton(onClick = { if (stop) store.change(ConsoleRoute.ADMIRAL_STOP) else store.send(plan = sendAsPlan) },
        enabled = if (stop) store.pending == null else canSend,
        modifier = Modifier.size(48.dp).semantics { contentDescription = label }) {
        Box(Modifier.size(34.dp).clip(CircleShape)
          .background(if (stop) MaterialTheme.colorScheme.errorContainer else accent.button.copy(alpha = if (canSend || sending) 1f else .5f)),
          contentAlignment = Alignment.Center) {
          when {
            sending || store.pending == ConsoleRoute.ADMIRAL_STOP ->
              CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = if (stop) MaterialTheme.colorScheme.onErrorContainer else accent.icon)
            stop -> Icon(Icons.Rounded.Stop, null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.onErrorContainer)
            else -> Icon(Icons.Rounded.ArrowUpward, null, Modifier.size(18.dp), tint = accent.icon.copy(alpha = if (canSend) 1f else .5f))
          }
        }
      }
    },
  )
  if (confirmFull) ConfirmFullCommand(store) { confirmFull = false }
}

/** Chat, full command, or operation planning. Choosing full command always opens its confirmation first. */
@Composable
private fun CommandModes(
  selectedMode: String,
  accent: ConversationAccent,
  enabled: Boolean,
  choose: (String) -> Unit,
) {
  val ko = isAppKorean()
  val modes = remember(ko) {
    listOf(
      "ask" to ko.word("대화", "Chat"),
      "full" to ko.word("전권 위임", "Full command"),
      "plan" to ko.word("작전 입안", "Plan operation"),
    )
  }
  val note = when (selectedMode) {
    "full" -> ko.word("작전을 세우고 맡기는 일을 묻지 않고 처리해요", "Plans and delegates without asking first")
    "plan" -> ko.word("한 줄만 적으면 제독이 첫 계획을 그려 와요", "One line and Admiral drafts the fleet first")
    else -> ko.word("맡기기 전에는 늘 허락을 구해요", "Always asks before delegating")
  }
  Column(Modifier.fillMaxWidth().padding(start = 8.dp, end = 10.dp, top = 4.dp)) {
    Row(
      Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).selectableGroup(),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
      for ((modeKey, label) in modes) {
        val selected = selectedMode == modeKey
        Box(
          Modifier
            .heightIn(min = 38.dp)
            .selectable(
              selected = selected,
              enabled = enabled && (!selected || modeKey == "plan"),
              role = Role.RadioButton,
            ) { choose(modeKey) }
            .padding(horizontal = 2.dp),
          contentAlignment = Alignment.Center,
        ) {
          Text(
            text = label,
            modifier = Modifier
              .background(
                if (selected) accent.button.copy(alpha = .22f) else MaterialTheme.colorScheme.surface.copy(alpha = 0f),
                RoundedCornerShape(50),
              )
              .padding(horizontal = 10.dp, vertical = 5.dp),
            style = MaterialTheme.typography.labelMedium,
            maxLines = 1,
            color = if (selected) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }
    }
    Text(
      text = note,
      modifier = Modifier.padding(start = 8.dp, bottom = 2.dp),
      style = MaterialTheme.typography.labelSmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )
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
