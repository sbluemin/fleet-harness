package com.dotobokuri.fleet.nativeapp.ui.home

import android.os.Build
import android.view.ViewGroup
import android.view.WindowManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsBottomHeight
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.DeleteSweep
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material.icons.outlined.Hub
import androidx.compose.material.icons.outlined.TrackChanges
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.TextButton
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalContext
import androidx.compose.runtime.MutableState
import com.dotobokuri.fleet.nativeapp.connections.HomeRosterEvent
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreStreamEvent
import com.dotobokuri.fleet.nativeapp.conversation.HubSignal
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.mongle.MongleSharedRenderer
import androidx.compose.material.icons.automirrored.outlined.LibraryBooks
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import com.dotobokuri.fleet.nativeapp.openui.MarkdownLightboxHost
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.memory.MemoryStrings
import com.dotobokuri.fleet.nativeapp.memory.CommodoreMemoryScreen
import com.dotobokuri.fleet.nativeapp.memory.MemoryJsonParser
import com.dotobokuri.fleet.nativeapp.profile.CommodoreProfileScreen
import com.dotobokuri.fleet.nativeapp.profile.ProfileApi
import com.dotobokuri.fleet.nativeapp.profile.ProfileCommodoreView
import com.dotobokuri.fleet.nativeapp.profile.ProfileConstants
import com.dotobokuri.fleet.nativeapp.profile.ProfileContextUsage
import com.dotobokuri.fleet.nativeapp.profile.ProfileJsonParser
import com.dotobokuri.fleet.nativeapp.profile.ProfileModelGroup
import com.dotobokuri.fleet.nativeapp.profile.ProfileModelPickerDialog
import com.dotobokuri.fleet.nativeapp.profile.ProfileRoutingPoolSummary
import com.dotobokuri.fleet.nativeapp.profile.ProfileStrings
import com.dotobokuri.fleet.nativeapp.profile.commanderModelSummary
import com.dotobokuri.fleet.nativeapp.profile.commodoreModelSummary
import com.dotobokuri.fleet.nativeapp.routines.CommodoreRoutinesScreen
import com.dotobokuri.fleet.nativeapp.routines.RoutinesWire
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

data class OwnerConversationRequest(val draft: String? = null, val objectiveId: String? = null)

/**
 * The rows of the commodore detail screen, in the order of 6272638ac `CommodoreMobileProfile`: the first
 * card holds network (map), commander sessions, theaters and tasks; the second holds info and
 * settings. Keys stay stable for UI test tags and saved navigation.
 */
internal enum class CommodoreDetailSection(val key: String) {
  MAP("map"),
  SESSIONS("sessions"),
  THEATERS("theaters"),
  ROUTINES("routines"),
  INFO("info"),
  SETTINGS("settings");

  /** Each row opens its own destination so Theaters keeps its title and scrolls directly to Theaters. */
  val destination: CommodoreDetailSection get() = this

  companion object {
    val firstCard = listOf(MAP, SESSIONS, THEATERS, ROUTINES)
    val secondCard = listOf(INFO, SETTINGS)

    fun fromKey(key: String?): CommodoreDetailSection? = entries.firstOrNull { it.key == key }
  }
}

internal enum class CommodoreDetailTone { NONE, AWAITING, DANGER }

/** One grey value line beside a detail row. Null leaves only the chevron, as on the web. */
internal data class CommodoreDetailValue(val text: String, val tone: CommodoreDetailTone = CommodoreDetailTone.NONE)

/** The words of 6272638ac's commodore i18n (`commodore.tabs.*`, `commodore.mobile.*`, `commodore.edge.network`). */
internal class CommodoreDetailLabels(val korean: Boolean) {
  val paneTitle: String get() = if (korean) "사령관 세부" else "Commodore details"
  val sections: String get() = if (korean) "사령관 구역" else "Commodore sections"
  val openDetail: String get() = if (korean) "사령관 세부 열기" else "Open commodore details"
  val backToConversation: String get() = if (korean) "대화로 돌아가기" else "Back to conversation"
  val backToDetail: String get() = if (korean) "사령관 세부로 돌아가기" else "Back to commodore details"
  val open: String get() = if (korean) "열기" else "Open"
  val edit: String get() = if (korean) "편집" else "Edit"
  fun editDescription(name: String): String =
    if (korean) "${name}의 이름·모양 바꾸기" else "Change $name's name and look"

  fun title(section: CommodoreDetailSection): String = when (section) {
    CommodoreDetailSection.MAP -> if (korean) "신경망" else "Network"
    CommodoreDetailSection.SESSIONS -> if (korean) "지휘관 세션" else "Commander sessions"
    CommodoreDetailSection.THEATERS -> if (korean) "작전 구역" else "Theaters"
    CommodoreDetailSection.ROUTINES -> if (korean) "루틴" else "Routines"
    CommodoreDetailSection.INFO -> if (korean) "정보" else "Info"
    CommodoreDetailSection.SETTINGS -> if (korean) "설정" else "Settings"
  }

  val contextUsageTitle: String get() = if (korean) "컨텍스트 사용량" else "Context usage"
  val contextNoUsage: String get() = if (korean) "아직 컨텍스트 사용 기록이 없어요." else "No context usage recorded yet."
  fun contextCompactNote(percent: Int): String =
    if (korean) "대화가 창의 ${percent}%에 닿으면 같은 세션에서 요약을 요청해요." else "Compacts in the same session at $percent% of the window."
  val quickModelTitle: String get() = if (korean) "모델 · 강도" else "Model & effort"
  val clearConversation: String get() = if (korean) "대화 기록 지우기" else "Clear conversation"
  val clearConfirmTitle: String get() = if (korean) "대화 기록을 지울까요?" else "Clear conversation?"
  val clearConfirmBody: String get() =
    if (korean) "세션과 대화 기록을 비워요. 사령관 설명, 설정, 루틴은 그대로 남아요."
    else "Clears the session and deletes its log. Description, settings, and routines stay."
  val clearAction: String get() = if (korean) "지우기" else "Clear"
  val clearDone: String get() = if (korean) "대화 기록을 지웠어요." else "Conversation cleared."
  val clearFailed: String get() = if (korean) "대화 기록을 지우지 못했어요." else "Couldn't clear the conversation."

  fun count(n: Int): String = if (korean) "${n}개" else "$n"
  fun enabledCount(n: Int): String = if (korean) "${n}개 켜짐" else "$n enabled"

  /** `commodore.mobile.attention` — the sessions value that takes the awaiting tone. */
  fun isAttention(value: String): Boolean = value.startsWith(if (korean) "확인 필요 " else "Needs you ")

  /** The foot line: usage · sessions · total cost. */
  fun usageLine(sessions: Int, costUsd: Double): String {
    val cost = String.format(java.util.Locale.US, "%.2f", costUsd)
    return if (korean) "사용 · 세션 $sessions · 누적 \$$cost" else "Usage · session $sessions · total \$$cost"
  }
}

/** What the detail screen reads beyond the home roster. Every field stays null until its own request answers. */
internal data class CommodoreDetailSummary(
  val view: ProfileCommodoreView? = null,
  val routinesEnabled: Int? = null,
  val memoryCount: Int? = null,
  val agentRoster: List<ProfileModelGroup> = emptyList(),
  val launchRoster: List<ProfileModelGroup> = emptyList(),
  val routingPoolSummary: ProfileRoutingPoolSummary? = null,
)

/**
 * The value line of each row, from data the app actually holds — nothing is guessed. Mirrors the web:
 * network has none; sessions come from the sessions owner (needs you → in progress → objectives);
 * theaters show the one label or a count;
 * tasks show the enabled count; info shows the memory count only when there is memory; settings show
 * the commodore model.
 */
internal fun commodoreDetailValue(
  section: CommodoreDetailSection,
  commodore: CommodoreItem,
  summary: CommodoreDetailSummary,
  labels: CommodoreDetailLabels,
  sessionsValue: String?,
): CommodoreDetailValue? = when (section) {
  CommodoreDetailSection.MAP -> null
  CommodoreDetailSection.SESSIONS -> sessionsValue?.takeIf { it.isNotBlank() }?.let {
    CommodoreDetailValue(it, if (labels.isAttention(it)) CommodoreDetailTone.AWAITING else CommodoreDetailTone.NONE)
  }
  CommodoreDetailSection.THEATERS -> {
    val theaters = commodore.theaters
    val count = if (theaters.isNotEmpty()) theaters.size else commodore.theaterCount ?: 0
    when {
      theaters.size == 1 && theaters[0].label.isNotBlank() -> CommodoreDetailValue(theaters[0].label)
      count > 0 -> CommodoreDetailValue(labels.count(count))
      else -> null
    }
  }
  CommodoreDetailSection.ROUTINES -> summary.routinesEnabled?.let { CommodoreDetailValue(labels.enabledCount(it)) }
  CommodoreDetailSection.INFO -> summary.memoryCount?.takeIf { it > 0 }?.let { CommodoreDetailValue(labels.count(it)) }
  CommodoreDetailSection.SETTINGS -> summary.view?.let { view ->
    val raw = view.state.model?.takeIf { it.isNotBlank() } ?: view.defaults.model
    val pretty = ProfileConstants.resolveModelDisplayName(raw, summary.agentRoster)
    pretty.takeIf { it.isNotBlank() }?.let(::CommodoreDetailValue)
  }
}

internal fun commodoreDetailStatus(view: ProfileCommodoreView, strings: ProfileStrings): String {
  if (!view.boardReady) return strings.boardUnavailable
  val mode = if (view.active) strings.statusAutonomous else strings.statusInactive
  return when (view.run.phase) {
    "turn" -> "$mode · ${strings.statusTurn}"
    "retrying" -> "$mode · ${strings.statusRetrying}"
    "error" -> "$mode · ${strings.statusError}"
    else -> mode
  }
}

/**
 * Tapping the commodore's avatar or name opens the commodore detail screen of 6272638ac
 * (`CommodoreMobileProfile`): large avatar, name and status, then grouped rows with their current
 * value, and 「Edit」 for the name and look. A row opens its section one level deeper. System back
 * and the back button go section → detail → conversation. The conversation stays composed underneath,
 * so its draft and scroll position survive; a section's objective, session or review request closes
 * the detail and hands the request to the conversation. [avatarLooks] is the roster's avatar book,
 * the stored look the edit sheet starts from.
 */
@OptIn(ExperimentalComposeUiApi::class)
@Composable
internal fun CommodoreToolsMenu(
  session: ConsoleSessionHandle?,
  commodore: CommodoreItem,
  korean: Boolean,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  avatarLooks: Map<String, AvatarLook>,
  onRequest: (OwnerConversationRequest) -> Unit,
  label: @Composable () -> Unit,
) {
  if (session == null) {
    label()
    return
  }
  val labels = remember(korean) { CommodoreDetailLabels(korean) }
  key(session.sessionKey, commodore.id) {
    var open by rememberSaveable { mutableStateOf(false) }
    val description = rememberSaveable(saver = DescriptionEditor.Saver) { DescriptionEditor() }
    var sectionKey by rememberSaveable { mutableStateOf<String?>(null) }
    // Theaters opened from the sessions section return there, as on the web, instead of to the detail.
    var returnSectionKey by rememberSaveable { mutableStateOf<String?>(null) }
    val showSection: (CommodoreDetailSection?) -> Unit = { next ->
      description.editing = false
      val from = sectionKey
      when {
        next == CommodoreDetailSection.THEATERS && from == CommodoreDetailSection.SESSIONS.key -> {
          returnSectionKey = from
          sectionKey = next.key
        }
        next == null && returnSectionKey != null -> {
          sectionKey = returnSectionKey
          returnSectionKey = null
        }
        else -> {
          returnSectionKey = null
          sectionKey = next?.key
        }
      }
    }
    var editing by rememberSaveable { mutableStateOf(false) }
    val close = {
      description.editing = false
      editing = false
      sectionKey = null
      returnSectionKey = null
      open = false
    }
    Box(
      Modifier
        .semantics { testTagsAsResourceId = true }
        .testTag("commodore-detail-open")
        .clickable(onClickLabel = labels.openDetail, role = Role.Button) {
          if (session.isValid) open = true
        },
    ) {
      label()
    }
    if (open) {
      DisposableEffect(session) {
        val detach = session.onInvalidate { close() }
        onDispose { detach() }
      }
      Dialog(
        // System back: section → detail → conversation. Memory's own back handler (an open entry) runs first.
        onDismissRequest = { if (sectionKey != null) showSection(null) else close() },
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
      ) {
        CommodoreDetailHost(
          description = description,
          session = session,
          commodore = commodore,
          labels = labels,
          section = CommodoreDetailSection.fromKey(sectionKey),
          returnsToSessions = returnSectionKey == CommodoreDetailSection.SESSIONS.key,
          commodoreAvatar = commodoreAvatar,
          avatarLooks = avatarLooks,
          editing = editing,
          onEditing = { editing = it },
          onSection = showSection,
          onClose = close,
          onRequest = { request ->
            close()
            onRequest(request)
          },
        )
      }
    }
  }
}

@OptIn(ExperimentalComposeUiApi::class)
@Composable
private fun CommodoreDetailHost(
  description: DescriptionEditor,
  session: ConsoleSessionHandle,
  commodore: CommodoreItem,
  labels: CommodoreDetailLabels,
  section: CommodoreDetailSection?,
  returnsToSessions: Boolean,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  avatarLooks: Map<String, AvatarLook>,
  editing: Boolean,
  onEditing: (Boolean) -> Unit,
  onSection: (CommodoreDetailSection?) -> Unit,
  onClose: () -> Unit,
  onRequest: (OwnerConversationRequest) -> Unit,
) {
  val palette = rememberHomePalette()
  val reducedMotion = rememberReducedMotionEnabled()
  val scope = rememberCoroutineScope()
  DetailSystemBarAppearance(palette.isDark)
  // Coming back from a section re-reads the values it may have changed (name, model, tasks, memory).
  var refresh by remember { mutableIntStateOf(0) }
  var shownSection by remember { mutableStateOf(section) }
  LaunchedEffect(section) {
    if (section == null && shownSection != null) refresh += 1
    shownSection = section
  }
  val summaryState = rememberCommodoreDetailSummary(session, commodore.id, labels.korean, refresh)
  val summary = summaryState.value
  val (sessionsLoad, retrySessions) = rememberCommodoreObjectives(session, commodore.id, labels.korean, refresh)
  val sessionsValue = sessionSummaryValue(sessionsLoad, commodore, labels.korean)
  val sessionState = rememberSaveableStateHolder()
  val backDispatcher = LocalOnBackPressedDispatcherOwner.current?.onBackPressedDispatcher
  // A saved alias shows at once; the roster's next read (the alias write reports a change) takes over.
  var savedName by remember { mutableStateOf<String?>(null) }
  LaunchedEffect(commodore.name) { savedName = null }
  val shownName = savedName ?: commodore.name
  val canEdit = session.isValid && session.accessGrade == ConsoleEntry.ACCESS_FULL
  val descriptionState = summary.view?.state
  LaunchedEffect(descriptionState?.descriptionText, descriptionState?.descriptionRev) {
    if (descriptionState != null) description.receive(descriptionState.descriptionText, descriptionState.descriptionRev)
  }
  val saveDescription: () -> Unit = {
    scope.launch {
      description.save(session, commodore.id, if (labels.korean) "ko" else "en") { updated ->
        if (updated.state.descriptionRev >= (summaryState.value.view?.state?.descriptionRev ?: 0)) {
          summaryState.value = summaryState.value.copy(view = updated)
        }
      }
    }
  }
  BackHandler(enabled = section == CommodoreDetailSection.INFO && description.editing) { description.editing = false }
  val lookLabels = remember(labels.korean) { CommodoreLookLabels(labels.korean) }
  val profileStrings = remember(labels.korean) { ProfileStrings(if (labels.korean) "ko" else "en") }

  // C-P01: 8-second Undo banner after applying a look change
  var undoPreviousLook by remember(commodore.id) { mutableStateOf<AvatarLook?>(null) }
  var undoBusy by remember(commodore.id) { mutableStateOf(false) }
  var quickBannerMessage by remember(commodore.id) { mutableStateOf<String?>(null) }
  LaunchedEffect(undoPreviousLook) {
    val target = undoPreviousLook ?: return@LaunchedEffect
    delay(8_000L)
    if (undoPreviousLook == target && !undoBusy) {
      undoPreviousLook = null
    }
  }
  LaunchedEffect(quickBannerMessage) {
    val currentMsg = quickBannerMessage ?: return@LaunchedEffect
    delay(3_500L)
    if (quickBannerMessage == currentMsg) quickBannerMessage = null
  }

  // A8: Direct quick-pickers for Commodore model, Commander model, and Clear Conversation confirmation
  var showQuickCommodoreModel by remember(commodore.id) { mutableStateOf(false) }
  var showQuickCommanderModel by remember(commodore.id) { mutableStateOf(false) }
  var showClearConfirm by remember(commodore.id) { mutableStateOf(false) }
  var quickBusy by remember(commodore.id) { mutableStateOf(false) }

  Box(
    Modifier
      .fillMaxSize()
      .background(palette.canvas)
      .semantics {
        testTagsAsResourceId = true
        paneTitle = labels.paneTitle
      }
      .testTag("commodore-detail"),
  ) {
    MarkdownLightboxHost {
      Column(Modifier.fillMaxSize()) {
      Box(
        Modifier
          .fillMaxWidth()
          .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
          .padding(horizontal = 16.dp, vertical = 10.dp)
          .heightIn(min = 44.dp),
      ) {
        HomeFloatingBackButton(
          onClick = {
            when {
              section == null -> onClose()
              (section == CommodoreDetailSection.MAP || section == CommodoreDetailSection.INFO) && backDispatcher != null ->
                backDispatcher.onBackPressed()
              else -> onSection(null)
            }
          },
          contentDescriptionText = when {
            returnsToSessions -> if (labels.korean) "지휘관 세션으로 돌아가기" else "Back to commander sessions"
            section != null -> labels.backToDetail
            else -> labels.backToConversation
          },
          modifier = Modifier.align(Alignment.CenterStart).testTag("commodore-detail-back"),
        )
        if (section != null) {
          Text(
            text = labels.title(section),
            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
            color = palette.primaryText,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center,
            modifier = Modifier
              .align(Alignment.Center)
              .padding(horizontal = 56.dp)
              .semantics { heading() }
              .testTag("commodore-detail-title"),
          )
        }
      }
      AnimatedContent(
        targetState = section,
        modifier = Modifier.weight(1f).fillMaxWidth(),
        transitionSpec = {
          val returning = initialState == CommodoreDetailSection.THEATERS && targetState == CommodoreDetailSection.SESSIONS
          detailTransition(forward = targetState != null && !returning, reducedMotion = reducedMotion)
        },
        label = "commodoreDetailSection",
      ) { current ->
        if (current == null) {
          CommodoreDetailOverview(
            commodore = commodore,
            name = shownName,
            labels = labels,
            summary = summary,
            sessionsValue = sessionsValue,
            commodoreAvatar = commodoreAvatar,
            canEdit = canEdit,
            // The alias is known once the state is read, so Save never clears an alias it has not seen.
            onEdit = if (canEdit && summary.view != null) ({ if (session.isValid) onEditing(true) }) else null,
            onQuickCommodoreModel = if (canEdit && summary.view != null) ({ showQuickCommodoreModel = true }) else null,
            onQuickCommanderModel = if (canEdit && summary.view != null) ({ showQuickCommanderModel = true }) else null,
            onRequestClearConversation = if (canEdit) ({ showClearConfirm = true }) else null,
            onOpen = { if (session.isValid) onSection(it.destination) },
          )
        } else {
          Box(
            Modifier
              .fillMaxSize()
              .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal))
              .testTag("commodore-detail-section-${current.key}"),
          ) {
            when (current) {
              CommodoreDetailSection.MAP -> {
                val context = LocalContext.current
                val spec = remember(context) { MongleSharedRenderer.getInstance(context).spec }
                val look = spec.resolveCommodoreLook(commodore.id, avatarLooks)
                CommodoreMapScreen(
                  session, commodore, summary.view, labels.korean, onRequest,
                  editor = description, onSave = saveDescription,
                  coreTone = look.tone ?: spec.preset(look.base).tone,
                  avatar = { commodoreAvatar(commodore) },
                )
              }
              CommodoreDetailSection.SESSIONS -> sessionState.SaveableStateProvider(commodore.id) {
                val entries = LocalCommodoreSessionEntries.current
                CommodoreSessionsScreen(
                  session, commodore, labels.korean, sessionsLoad, summary.launchRoster, retrySessions, onRequest,
                  onTheaters = { if (session.isValid) onSection(CommodoreDetailSection.THEATERS) },
                  onBoard = { if (entries?.openBoard?.invoke(commodore.id) == true) onRequest(OwnerConversationRequest()) },
                  avatarLooks = avatarLooks,
                )
              }
              // Theaters scrolls straight to Theaters and keeps the "작전 구역" header; Settings shows full settings.
              CommodoreDetailSection.THEATERS ->
                CommodoreProfileScreen(
                  session = session,
                  commodoreId = commodore.id,
                  avatarLooks = avatarLooks,
                  showsDescription = false,
                  focusTheaters = true,
                  onDeleted = onClose,
                )
              CommodoreDetailSection.SETTINGS ->
                CommodoreProfileScreen(
                  session = session,
                  commodoreId = commodore.id,
                  avatarLooks = avatarLooks,
                  showsDescription = false,
                  focusTheaters = false,
                  onDeleted = onClose,
                )
              CommodoreDetailSection.ROUTINES -> CommodoreRoutinesScreen(session, commodore.id)
              // Info: the description, then memory in one scroll (6272638ac). Memory's objective and
              // review actions close the detail and hand the request to the conversation.
              CommodoreDetailSection.INFO -> CommodoreMemoryScreen(
                session,
                commodore.id,
                onOpenObjective = { id -> onRequest(OwnerConversationRequest(objectiveId = id)) },
                onRequestReview = { draft -> onRequest(OwnerConversationRequest(draft = draft)) },
                strings = remember(labels.korean) { MemoryStrings(labels.korean) },
                header = if (summary.view != null || !canEdit) ({
                  CommodoreDetailDescription(description, descriptionState?.descriptionUpdatedAt, labels.korean, canEdit, saveDescription)
                }) else null,
              )
            }
          }
        }
      }
    }
    }
    val view = summary.view
    if (editing && view != null && canEdit) {
      val context = LocalContext.current
      val spec = remember(context) { MongleSharedRenderer.getInstance(context).spec }
      // Only the preview before the sheet's own fresh read of the book; never the look Save compares with.
      val shownLook = spec.resolveCommodoreLook(commodore.id, avatarLooks)
      CommodoreLookSheet(
        session = session,
        commodoreId = commodore.id,
        name = shownName,
        storedAlias = view.state.alias,
        shownLook = shownLook,
        labels = lookLabels,
        onSaved = { alias ->
          savedName = alias
          refresh += 1
        },
        onLookApplied = { previousLook, _ ->
          undoPreviousLook = previousLook
          refresh += 1
        },
        onClose = { onEditing(false) },
      )
    }

    // A8: Direct model pickers from detail overview
    if (showQuickCommodoreModel && view != null && canEdit) {
      val defaultName = ProfileConstants.resolveModelDisplayName(view.defaults.model, summary.agentRoster)
      val defaultEffort = ProfileConstants.effortWord(view.defaults.effort)
      ProfileModelPickerDialog(
        title = profileStrings.commodoreModelLabel,
        groups = summary.agentRoster,
        currentModel = view.state.model,
        currentEffort = view.state.effort,
        currentSpeed = view.state.speed,
        fallbackLabel = "$defaultName · $defaultEffort",
        resetTitle = profileStrings.useDefaultModel,
        strings = profileStrings,
        isSaving = quickBusy,
        roleThreshold = summary.routingPoolSummary?.thresholds?.overseer,
        onDismiss = { if (!quickBusy) showQuickCommodoreModel = false },
        onApply = { model, effort, speed ->
          quickBusy = true
          scope.launch {
            try {
              val updated = ProfileApi(session).updateCoordinates(
                commodoreId = commodore.id,
                model = model,
                effort = effort,
                speed = speed,
                language = profileStrings.languageParam,
              )
              summaryState.value = summaryState.value.copy(view = updated)
              showQuickCommodoreModel = false
            } catch (e: CancellationException) {
              throw e
            } catch (e: Throwable) {
              quickBannerMessage = profileStrings.errorMessage(e)
            } finally {
              quickBusy = false
            }
          }
        },
      )
    }

    if (showQuickCommanderModel && view != null && canEdit) {
      ProfileModelPickerDialog(
        title = profileStrings.commanderModelLabel,
        groups = summary.launchRoster,
        currentModel = view.state.commanderModel,
        currentEffort = view.state.commanderEffort,
        currentSpeed = view.state.commanderSpeed,
        fallbackLabel = profileStrings.routingHint,
        resetTitle = profileStrings.useAutoRouting,
        strings = profileStrings,
        isSaving = quickBusy,
        roleThreshold = summary.routingPoolSummary?.thresholds?.lead,
        routingPoolSummary = summary.routingPoolSummary,
        onDismiss = { if (!quickBusy) showQuickCommanderModel = false },
        onApply = { model, effort, speed ->
          quickBusy = true
          scope.launch {
            try {
              val updated = ProfileApi(session).updateCommander(
                commodoreId = commodore.id,
                model = model,
                effort = effort,
                speed = speed,
                language = profileStrings.languageParam,
              )
              summaryState.value = summaryState.value.copy(view = updated)
              showQuickCommanderModel = false
            } catch (e: CancellationException) {
              throw e
            } catch (e: Throwable) {
              quickBannerMessage = profileStrings.errorMessage(e)
            } finally {
              quickBusy = false
            }
          }
        },
      )
    }

    if (showClearConfirm && canEdit) {
      AlertDialog(
        onDismissRequest = { if (!quickBusy) showClearConfirm = false },
        title = { Text(labels.clearConfirmTitle) },
        text = { Text(labels.clearConfirmBody) },
        confirmButton = {
          TextButton(
            enabled = !quickBusy,
            colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
            onClick = {
              quickBusy = true
              scope.launch {
                try {
                  val payload = JSONObject().put("commodoreId", commodore.id).toString().toByteArray(Charsets.UTF_8)
                  val res = session.post(ConsoleRoute.COMMODORE_CLEAR, payload)
                  if (res.status in 200..299) {
                    session.reportRosterEvent(HomeRosterEvent.CLEARED, commodore.id)
                    showClearConfirm = false
                    quickBannerMessage = labels.clearDone
                    refresh += 1
                  } else {
                    quickBannerMessage = labels.clearFailed
                  }
                } catch (e: CancellationException) {
                  throw e
                } catch (_: Throwable) {
                  quickBannerMessage = labels.clearFailed
                } finally {
                  quickBusy = false
                }
              }
            },
          ) { Text(labels.clearAction) }
        },
        dismissButton = {
          TextButton(enabled = !quickBusy, onClick = { showClearConfirm = false }) {
            Text(profileStrings.cancel)
          }
        },
      )
    }

    // C-P01: 8-second Undo banner for look changes, or quick-action notice
    val undoTarget = undoPreviousLook
    if (undoTarget != null || quickBannerMessage != null) {
      Surface(
        shape = RoundedCornerShape(14.dp),
        color = palette.floatingSurface,
        border = BorderStroke(1.dp, palette.hairlineStrong),
        shadowElevation = 4.dp,
        modifier = Modifier
          .align(Alignment.BottomCenter)
          .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal))
          .padding(horizontal = 16.dp, vertical = 14.dp)
          .fillMaxWidth()
          .testTag("commodore-detail-undo-banner"),
      ) {
        Row(
          modifier = Modifier.padding(start = 14.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Text(
            text = if (undoTarget != null) lookLabels.lookApplied else quickBannerMessage.orEmpty(),
            style = MaterialTheme.typography.bodyMedium,
            color = palette.primaryText,
            modifier = Modifier.weight(1f),
          )
          if (undoTarget != null) {
            TextButton(
              enabled = !undoBusy,
              onClick = {
                undoBusy = true
                scope.launch {
                  try {
                    session.setCommodoreLook(commodore.id, undoTarget.base, undoTarget.tone)
                    undoPreviousLook = null
                    refresh += 1
                  } catch (e: CancellationException) {
                    throw e
                  } catch (_: Throwable) {
                    undoPreviousLook = null
                    quickBannerMessage = lookLabels.undoFailed
                  } finally {
                    undoBusy = false
                  }
                }
              },
            ) {
              Text(lookLabels.undo, fontWeight = FontWeight.SemiBold)
            }
          }
        }
      }
    }
  }
}

private fun detailTransition(forward: Boolean, reducedMotion: Boolean): ContentTransform {
  if (reducedMotion) return EnterTransition.None togetherWith ExitTransition.None
  val duration = 220
  return if (forward) {
    (slideInHorizontally(tween(duration)) { it / 4 } + fadeIn(tween(duration))) togetherWith
      (slideOutHorizontally(tween(duration)) { -it / 8 } + fadeOut(tween(duration / 2)))
  } else {
    (slideInHorizontally(tween(duration)) { -it / 8 } + fadeIn(tween(duration))) togetherWith
      (slideOutHorizontally(tween(duration)) { it / 4 } + fadeOut(tween(duration / 2)))
  }
}

/**
 * The detail dialog is a full-screen page, edge to edge like the conversation under it (MainActivity's
 * `enableEdgeToEdge`): the window covers the whole display including the cutout, with no dim and transparent
 * bars, so the dialog theme's grey status-bar colour no longer shows as a band. Content keeps its own
 * `safeDrawing` padding. Bar icons follow the app appearance; the navigation bar keeps the activity's
 * contrast (system scrim on API 29+, the same light/dark scrims below it).
 */
@Composable
private fun DetailSystemBarAppearance(dark: Boolean) {
  val view = LocalView.current
  DisposableEffect(view, dark) {
    val window = (view.parent as? DialogWindowProvider)?.window
    if (window != null) {
      window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
      window.setDimAmount(0f)
      WindowCompat.setDecorFitsSystemWindows(window, false)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        window.attributes = window.attributes.apply {
          layoutInDisplayCutoutMode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
          } else {
            WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
          }
        }
      }
      @Suppress("DEPRECATION")
      window.statusBarColor = android.graphics.Color.TRANSPARENT
      @Suppress("DEPRECATION")
      window.navigationBarColor = when {
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q -> android.graphics.Color.TRANSPARENT
        dark -> DETAIL_NAV_DARK_SCRIM
        else -> DETAIL_NAV_LIGHT_SCRIM
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        window.isStatusBarContrastEnforced = false
        window.isNavigationBarContrastEnforced = true
      }
      WindowCompat.getInsetsController(window, view).apply {
        isAppearanceLightStatusBars = !dark
        isAppearanceLightNavigationBars = !dark
      }
    }
    onDispose { }
  }
}

// MainActivity's navigation scrims (androidx.activity's defaults), for API 26–28 where there is no system scrim.
private val DETAIL_NAV_LIGHT_SCRIM = android.graphics.Color.argb(0xe6, 0xFF, 0xFF, 0xFF)
private val DETAIL_NAV_DARK_SCRIM = android.graphics.Color.argb(0x80, 0x1b, 0x1b, 0x1b)

@Composable
private fun rememberCommodoreDetailSummary(
  session: ConsoleSessionHandle,
  commodoreId: String,
  korean: Boolean,
  refresh: Int,
): MutableState<CommodoreDetailSummary> {
  val state = remember(session.sessionKey, commodoreId) { mutableStateOf(CommodoreDetailSummary()) }
  var summary by state
  var descriptionRevision by remember(session.sessionKey, commodoreId) { mutableIntStateOf(0) }
  DisposableEffect(session.sessionKey, commodoreId) {
    val stop = session.conversationEvents?.subscribe(commodoreId) { signal ->
      if (signal == HubSignal.Ready ||
        (signal is HubSignal.Event && (signal.event as? CommodoreStreamEvent.StateUpdated)?.change == "description")
      ) descriptionRevision++
    }
    onDispose { stop?.invoke() }
  }
  LaunchedEffect(session.sessionKey, commodoreId, refresh, descriptionRevision) {
    if (!session.isValid) return@LaunchedEffect
    val body = attempt {
      val payload = JSONObject().put("commodoreId", commodoreId).put("language", if (korean) "ko" else "en")
      session.post(ConsoleRoute.COMMODORE_STATE, payload.toString().toByteArray(Charsets.UTF_8))
        .takeIf { it.status in 200..299 }?.body
    } ?: return@LaunchedEffect
    val view = attempt { ProfileJsonParser.parseCommodoreView(body) }?.takeIf {
      it.commodoreId == commodoreId && it.state.descriptionRev >= (summary.view?.state?.descriptionRev ?: 0)
    }
    val routines = attempt { RoutinesWire.decodeSnapshot(body, commodoreId).enabledCount }
    summary = summary.copy(view = view ?: summary.view, routinesEnabled = routines ?: summary.routinesEnabled)
  }
  LaunchedEffect(session.sessionKey, commodoreId, refresh) {
    if (!session.isValid) return@LaunchedEffect
    coroutineScope {
      if (session.accessGrade == ConsoleEntry.ACCESS_FULL) {
        launch {
          val count = attempt {
            val response = session.post(ConsoleRoute.COMMODORE_MEMORY, MemoryJsonParser.encodeRequest(commodoreId))
            if (response.status in 200..299) MemoryJsonParser.parseResponse(response.body).entries.size else null
          }
          if (count != null) summary = summary.copy(memoryCount = count)
        }
        launch {
          val api = ProfileApi(session)
          val agentRoster = attempt { api.loadModelRoster("agent") }
          val launchRoster = attempt { api.loadModelRoster("launch") }
          val poolSummary = attempt { api.loadRoutingPoolSummary(launchRoster.orEmpty()) }
          summary = summary.copy(
            agentRoster = agentRoster ?: summary.agentRoster,
            launchRoster = launchRoster ?: summary.launchRoster,
            routingPoolSummary = poolSummary ?: summary.routingPoolSummary,
          )
        }
      }
    }
  }
  return state
}

private suspend fun <T> attempt(block: suspend () -> T?): T? = try {
  block()
} catch (e: CancellationException) {
  throw e
} catch (_: Throwable) {
  null
}

@Composable
private fun CommodoreDetailOverview(
  commodore: CommodoreItem,
  name: String,
  labels: CommodoreDetailLabels,
  summary: CommodoreDetailSummary,
  sessionsValue: String?,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
  canEdit: Boolean,
  onEdit: (() -> Unit)?,
  onQuickCommodoreModel: (() -> Unit)?,
  onQuickCommanderModel: (() -> Unit)?,
  onRequestClearConversation: (() -> Unit)?,
  onOpen: (CommodoreDetailSection) -> Unit,
) {
  val palette = rememberHomePalette()
  val profileStrings = remember(labels.korean) { ProfileStrings(if (labels.korean) "ko" else "en") }
  val view = summary.view
  val status = view?.let { commodoreDetailStatus(it, profileStrings) }
    ?: if (labels.korean) commodore.status.labelKo else null
  Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), contentAlignment = Alignment.TopCenter) {
    Column(
      Modifier
        .widthIn(max = 560.dp)
        .fillMaxWidth()
        .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))
        .padding(horizontal = 16.dp),
      horizontalAlignment = Alignment.CenterHorizontally,
    ) {
      Spacer(Modifier.height(8.dp))
      DetailAvatar(commodore, commodoreAvatar)
      Spacer(Modifier.height(12.dp))
      Text(
        text = name,
        style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.SemiBold),
        color = palette.primaryText,
        textAlign = TextAlign.Center,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.semantics { heading() }.testTag("commodore-detail-name"),
      )
      if (!status.isNullOrBlank()) {
        Spacer(Modifier.height(4.dp))
        Text(
          text = status,
          style = MaterialTheme.typography.bodyMedium,
          color = if (view?.run?.phase == "error") palette.statusError else palette.secondaryText,
          textAlign = TextAlign.Center,
          modifier = Modifier.testTag("commodore-detail-status"),
        )
      }
      if (canEdit) {
        Spacer(Modifier.height(12.dp))
        // 「Edit」 opens the name and look sheet. It waits for the state read (the stored alias) and a full login.
        Surface(
          onClick = { onEdit?.invoke() },
          enabled = onEdit != null,
          shape = CircleShape,
          color = palette.floatingSurface,
          border = BorderStroke(1.dp, palette.hairline),
          modifier = Modifier
            .heightIn(min = 36.dp)
            .alpha(if (onEdit != null) 1f else 0.5f)
            .semantics {
              contentDescription = labels.editDescription(name)
              role = Role.Button
            }
            .testTag("commodore-detail-edit"),
        ) {
          Box(Modifier.padding(horizontal = 18.dp, vertical = 8.dp), contentAlignment = Alignment.Center) {
            Text(labels.edit, style = MaterialTheme.typography.labelLarge, color = palette.primaryText)
          }
        }
      }
      // A7: Current session context usage card (window, inputTokens, compactAt, detail)
      if (view != null) {
        Spacer(Modifier.height(16.dp))
        DetailContextUsageCard(
          context = view.run.context,
          labels = labels,
          palette = palette,
        )
      }
      // A8: High-frequency model & effort quick access card
      if (view != null && canEdit && onQuickCommodoreModel != null && onQuickCommanderModel != null) {
        Spacer(Modifier.height(12.dp))
        DetailQuickModelCard(
          view = view,
          agentRoster = summary.agentRoster,
          launchRoster = summary.launchRoster,
          profileStrings = profileStrings,
          palette = palette,
          onPickCommodoreModel = onQuickCommodoreModel,
          onPickCommanderModel = onQuickCommanderModel,
        )
      }
      Spacer(Modifier.height(16.dp))
      Column(Modifier.semantics { contentDescription = labels.sections }) {
        DetailCard(
          palette = palette,
          rows = CommodoreDetailSection.firstCard,
          commodore = commodore,
          summary = summary,
          sessionsValue = sessionsValue,
          labels = labels,
          onOpen = onOpen,
        )
        Spacer(Modifier.height(16.dp))
        DetailCard(
          palette = palette,
          rows = CommodoreDetailSection.secondCard,
          commodore = commodore,
          summary = summary,
          sessionsValue = sessionsValue,
          labels = labels,
          onOpen = onOpen,
        )
      }
      // A8: Clear conversation action (writable only)
      if (canEdit && onRequestClearConversation != null) {
        Spacer(Modifier.height(16.dp))
        Surface(
          shape = RoundedCornerShape(16.dp),
          color = if (palette.isDark) palette.floatingSurface else palette.subtleSurface,
          border = BorderStroke(1.dp, palette.hairline),
          modifier = Modifier.fillMaxWidth(),
        ) {
          Row(
            Modifier
              .fillMaxWidth()
              .heightIn(min = 52.dp)
              .clickable(role = Role.Button, onClick = onRequestClearConversation)
              .testTag("commodore-detail-clear-conversation")
              .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
          ) {
            Icon(
              Icons.Outlined.DeleteSweep,
              contentDescription = null,
              tint = palette.statusError,
              modifier = Modifier.size(22.dp),
            )
            Text(
              text = labels.clearConversation,
              style = MaterialTheme.typography.bodyLarge,
              color = palette.statusError,
              modifier = Modifier.weight(1f),
            )
          }
        }
      }
      if (view != null) {
        Spacer(Modifier.height(16.dp))
        Text(
          text = labels.usageLine(view.run.sessionCount, view.run.costUsd),
          style = MaterialTheme.typography.labelSmall,
          color = palette.mutedText,
          textAlign = TextAlign.Center,
          modifier = Modifier.testTag("commodore-detail-usage"),
        )
      }
      Spacer(Modifier.height(24.dp))
      // Full-bleed bottom: the page runs under the navigation bar and only the last row clears it.
      Spacer(Modifier.windowInsetsBottomHeight(WindowInsets.navigationBars))
    }
  }
}

internal fun formatContextTokens(tokens: Long): String = when {
  tokens >= 1_000_000L -> String.format(java.util.Locale.US, "%.1fM", tokens / 1_000_000.0)
  tokens >= 1_000L -> String.format(java.util.Locale.US, "%.1fK", tokens / 1_000.0)
  else -> tokens.toString()
}

@Composable
private fun DetailContextUsageCard(
  context: ProfileContextUsage?,
  labels: CommodoreDetailLabels,
  palette: HomePalette,
) {
  Surface(
    shape = RoundedCornerShape(16.dp),
    color = if (palette.isDark) palette.floatingSurface else palette.subtleSurface,
    border = BorderStroke(1.dp, palette.hairline),
    modifier = Modifier.fillMaxWidth().testTag("commodore-detail-context"),
  ) {
    Column(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
      verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
      ) {
        Text(
          text = labels.contextUsageTitle,
          style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
          color = palette.secondaryText,
        )
        if (context != null && context.maxTokens > 0L) {
          val tone = when {
            context.compactPercent != null && context.percent >= context.compactPercent!! -> palette.statusError
            context.percent >= 70 -> palette.statusWaiting
            else -> palette.primaryText
          }
          Text(
            text = "${context.percent}% · ${formatContextTokens(context.usedTokens)} / ${formatContextTokens(context.maxTokens)}",
            style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
            color = tone,
          )
        }
      }
      if (context == null || context.maxTokens <= 0L) {
        Text(
          text = labels.contextNoUsage,
          style = MaterialTheme.typography.bodySmall,
          color = palette.mutedText,
        )
      } else {
        LinearProgressIndicator(
          progress = { context.ratio },
          modifier = Modifier.fillMaxWidth().height(6.dp),
        )
        val compactPercent = context.compactPercent
        if (compactPercent != null) {
          Text(
            text = labels.contextCompactNote(compactPercent),
            style = MaterialTheme.typography.labelSmall,
            color = palette.mutedText,
          )
        }
        val slices = context.detail?.slices.orEmpty()
        if (slices.isNotEmpty()) {
          val breakdown = slices.take(3).joinToString(" · ") { "${it.label} ${formatContextTokens(it.tokens)}" }
          Text(
            text = breakdown,
            style = MaterialTheme.typography.labelSmall,
            color = palette.mutedText,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
    }
  }
}

@Composable
private fun DetailQuickModelCard(
  view: ProfileCommodoreView,
  agentRoster: List<ProfileModelGroup>,
  launchRoster: List<ProfileModelGroup>,
  profileStrings: ProfileStrings,
  palette: HomePalette,
  onPickCommodoreModel: () -> Unit,
  onPickCommanderModel: () -> Unit,
) {
  Surface(
    shape = RoundedCornerShape(16.dp),
    color = if (palette.isDark) palette.floatingSurface else palette.subtleSurface,
    border = BorderStroke(1.dp, palette.hairline),
    modifier = Modifier.fillMaxWidth().testTag("commodore-detail-quick-models"),
  ) {
    Column(Modifier.fillMaxWidth()) {
      QuickModelRow(
        label = profileStrings.commodoreModelLabel,
        value = commodoreModelSummary(view, agentRoster, profileStrings),
        palette = palette,
        onClick = onPickCommodoreModel,
      )
      HorizontalDivider(Modifier.padding(start = 16.dp), thickness = 0.5.dp, color = palette.hairline)
      QuickModelRow(
        label = profileStrings.commanderModelLabel,
        value = commanderModelSummary(view, launchRoster, profileStrings),
        palette = palette,
        onClick = onPickCommanderModel,
      )
    }
  }
}

@Composable
private fun QuickModelRow(
  label: String,
  value: String,
  palette: HomePalette,
  onClick: () -> Unit,
) {
  Row(
    Modifier
      .fillMaxWidth()
      .heightIn(min = 48.dp)
      .clickable(role = Role.Button, onClick = onClick)
      .padding(horizontal = 16.dp, vertical = 10.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Text(
      text = label,
      style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
      color = palette.primaryText,
      modifier = Modifier.weight(1f),
    )
    Text(
      text = value,
      style = MaterialTheme.typography.bodySmall,
      color = palette.secondaryText,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )
    Icon(
      Icons.Rounded.ChevronRight,
      contentDescription = null,
      tint = palette.mutedText,
      modifier = Modifier.size(18.dp),
    )
  }
}

/**
 * The home roster's own avatar (the real look and run state), drawn at 104dp. The roster renders it at
 * 44dp, so the density is scaled for this subtree: the avatar surface is allocated at the large size
 * rather than stretched.
 */
@Composable
private fun DetailAvatar(commodore: CommodoreItem, commodoreAvatar: @Composable (CommodoreItem) -> Unit) {
  val density = LocalDensity.current
  val scale = 104f / 44f
  Box(
    Modifier.size(104.dp).clearAndSetSemantics { },
    contentAlignment = Alignment.Center,
  ) {
    CompositionLocalProvider(LocalDensity provides Density(density.density * scale, density.fontScale)) {
      commodoreAvatar(commodore)
    }
  }
}

@Composable
private fun DetailCard(
  palette: HomePalette,
  rows: List<CommodoreDetailSection>,
  commodore: CommodoreItem,
  summary: CommodoreDetailSummary,
  sessionsValue: String?,
  labels: CommodoreDetailLabels,
  onOpen: (CommodoreDetailSection) -> Unit,
) {
  Surface(
    shape = RoundedCornerShape(16.dp),
    color = if (palette.isDark) palette.floatingSurface else palette.subtleSurface,
    border = BorderStroke(1.dp, palette.hairline),
    modifier = Modifier.fillMaxWidth(),
  ) {
    Column {
      rows.forEachIndexed { index, section ->
        if (index > 0) HorizontalDivider(Modifier.padding(start = 52.dp), thickness = 0.5.dp, color = palette.hairline)
        DetailRow(
          palette = palette,
          icon = section.icon(),
          label = labels.title(section),
          value = commodoreDetailValue(section, commodore, summary, labels, sessionsValue),
          openLabel = labels.open,
          tag = "commodore-detail-row-${section.key}",
          onClick = { onOpen(section) },
        )
      }
    }
  }
}

private fun CommodoreDetailSection.icon(): ImageVector = when (this) {
  CommodoreDetailSection.MAP -> Icons.Outlined.Hub
  CommodoreDetailSection.SESSIONS -> Icons.Outlined.TrackChanges
  CommodoreDetailSection.THEATERS -> Icons.Outlined.FolderOpen
  CommodoreDetailSection.ROUTINES -> Icons.Outlined.Schedule
  CommodoreDetailSection.INFO -> Icons.AutoMirrored.Outlined.LibraryBooks
  CommodoreDetailSection.SETTINGS -> Icons.Outlined.Settings
}

@Composable
private fun DetailRow(
  palette: HomePalette,
  icon: ImageVector,
  label: String,
  value: CommodoreDetailValue?,
  openLabel: String,
  tag: String,
  onClick: () -> Unit,
) {
  // clickable merges the label and value texts, so TalkBack reads "Theaters, fleet-harness, button".
  Row(
    Modifier
      .fillMaxWidth()
      .heightIn(min = 52.dp)
      .clickable(onClickLabel = openLabel, role = Role.Button, onClick = onClick)
      .testTag(tag)
      .padding(horizontal = 16.dp, vertical = 12.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Icon(icon, contentDescription = null, tint = palette.secondaryText, modifier = Modifier.size(22.dp))
    Text(
      text = label,
      style = MaterialTheme.typography.bodyLarge,
      color = palette.primaryText,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier.weight(1f),
    )
    if (value != null) {
      Text(
        text = value.text,
        style = MaterialTheme.typography.bodyMedium,
        color = when (value.tone) {
          CommodoreDetailTone.AWAITING -> palette.statusWaiting
          CommodoreDetailTone.DANGER -> palette.statusError
          CommodoreDetailTone.NONE -> palette.mutedText
        },
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        textAlign = TextAlign.End,
        modifier = Modifier.widthIn(max = 180.dp),
      )
    }
    Icon(Icons.Rounded.ChevronRight, contentDescription = null, tint = palette.mutedText, modifier = Modifier.size(18.dp))
  }
}
