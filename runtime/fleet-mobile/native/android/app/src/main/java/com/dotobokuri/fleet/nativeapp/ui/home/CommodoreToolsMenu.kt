package com.dotobokuri.fleet.nativeapp.ui.home

import android.os.Build
import android.view.ViewGroup
import android.view.WindowManager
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
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material.icons.outlined.Hub
import androidx.compose.material.icons.outlined.TrackChanges
import androidx.compose.material.icons.automirrored.outlined.ReceiptLong
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalContext
import androidx.compose.runtime.MutableState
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
import com.dotobokuri.fleet.nativeapp.memory.CommodoreMemoryScreen
import com.dotobokuri.fleet.nativeapp.memory.MemoryJsonParser
import com.dotobokuri.fleet.nativeapp.profile.CommodoreProfileScreen
import com.dotobokuri.fleet.nativeapp.profile.ProfileCommodoreView
import com.dotobokuri.fleet.nativeapp.profile.ProfileJsonParser
import com.dotobokuri.fleet.nativeapp.profile.ProfileStrings
import com.dotobokuri.fleet.nativeapp.routines.CommodoreRoutinesScreen
import com.dotobokuri.fleet.nativeapp.routines.RoutinesWire
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import org.json.JSONObject

data class OwnerConversationRequest(val draft: String? = null, val objectiveId: String? = null)

/**
 * The rows of the commodore detail screen, in the order of 6272638ac `CommodoreMobileProfile`: the first
 * card holds network (map), commander sessions, theaters, log and tasks; the second holds info and
 * settings. Keys stay stable for UI test tags and saved navigation.
 */
internal enum class CommodoreDetailSection(val key: String) {
  MAP("map"),
  SESSIONS("sessions"),
  THEATERS("theaters"),
  LOG("log"),
  ROUTINES("routines"),
  INFO("info"),
  SETTINGS("settings");

  /** The screen a row opens. Theaters live at the top of settings, as on the web. */
  val destination: CommodoreDetailSection get() = if (this == THEATERS) SETTINGS else this

  companion object {
    val firstCard = listOf(MAP, SESSIONS, THEATERS, LOG, ROUTINES)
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
    CommodoreDetailSection.LOG -> if (korean) "기록" else "Log"
    CommodoreDetailSection.ROUTINES -> if (korean) "활동" else "Tasks"
    CommodoreDetailSection.INFO -> if (korean) "정보" else "Info"
    CommodoreDetailSection.SETTINGS -> if (korean) "설정" else "Settings"
  }

  fun count(n: Int): String = if (korean) "${n}개" else "$n"
  fun enabledCount(n: Int): String = if (korean) "${n}개 켜짐" else "$n enabled"

  /** `commodore.mobile.attention` — the sessions value that takes the awaiting tone. */
  fun isAttention(value: String): Boolean = value.startsWith(if (korean) "확인 필요 " else "Needs you ")

  /** The foot line: usage · sessions · total cost (handled actions moved to the log row). */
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
)

/**
 * The value line of each row, from data the app actually holds — nothing is guessed. Mirrors the web:
 * network has none; sessions come from the sessions owner (needs you → in progress → objectives);
 * theaters show the one label or a count; the log follows the run (turn, error, retry time, handled);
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
  CommodoreDetailSection.LOG -> summary.view?.run?.let { run ->
    commodoreLogValue(run, labels.korean)?.takeIf { it.isNotBlank() }?.let {
      CommodoreDetailValue(it, if (run.phase == "error") CommodoreDetailTone.DANGER else CommodoreDetailTone.NONE)
    }
  }
  CommodoreDetailSection.ROUTINES -> summary.routinesEnabled?.let { CommodoreDetailValue(labels.enabledCount(it)) }
  CommodoreDetailSection.INFO -> summary.memoryCount?.takeIf { it > 0 }?.let { CommodoreDetailValue(labels.count(it)) }
  CommodoreDetailSection.SETTINGS -> summary.view?.let { view ->
    (view.state.model?.takeIf { it.isNotBlank() } ?: view.defaults.model).takeIf { it.isNotBlank() }?.let(::CommodoreDetailValue)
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
    var sectionKey by rememberSaveable { mutableStateOf<String?>(null) }
    // Theaters opened from the sessions section return there, as on the web, instead of to the detail.
    var returnSectionKey by rememberSaveable { mutableStateOf<String?>(null) }
    val showSection: (CommodoreDetailSection?) -> Unit = { next ->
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
  val sessionsValue = rememberCommodoreSessionsValue(session, commodore, labels.korean, refresh)
  // A saved alias shows at once; the roster's next read (the alias write reports a change) takes over.
  var savedName by remember { mutableStateOf<String?>(null) }
  LaunchedEffect(commodore.name) { savedName = null }
  val shownName = savedName ?: commodore.name
  val canEdit = session.accessGrade == ConsoleEntry.ACCESS_FULL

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
          onClick = { if (section != null) onSection(null) else onClose() },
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
            // The alias is known once the state is read, so Save never clears an alias it has not seen.
            onEdit = if (canEdit && summary.view != null) ({ if (session.isValid) onEditing(true) }) else null,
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
                  coreTone = look.tone ?: spec.preset(look.base).tone,
                  avatar = { commodoreAvatar(commodore) },
                )
              }
              CommodoreDetailSection.SESSIONS -> {
                val entries = LocalCommodoreSessionEntries.current
                CommodoreSessionsScreen(
                  session, commodore, labels.korean, onRequest,
                  onTheaters = { if (session.isValid) onSection(CommodoreDetailSection.THEATERS) },
                  // The home opens these once the detail has closed; nothing opens beneath the detail.
                  onBoard = { if (entries?.openBoard?.invoke(commodore.id) == true) onRequest(OwnerConversationRequest()) },
                  onArchive = { if (entries?.openArchive?.invoke(commodore.id) == true) onRequest(OwnerConversationRequest()) },
                )
              }
              // The log, with the conversation's composer docked under it (sends land in the same transcript).
              CommodoreDetailSection.LOG -> CommodoreLogDestination(session, commodore, labels.korean, onRequest)
              // Settings is the native profile: theaters, models, name, description and deletion. The
              // theaters row opens it too, as the web's did.
              CommodoreDetailSection.THEATERS, CommodoreDetailSection.SETTINGS ->
                CommodoreProfileScreen(session, commodore.id)
              CommodoreDetailSection.ROUTINES -> CommodoreRoutinesScreen(session, commodore.id)
              // Info: the description, then memory in one scroll (6272638ac). Memory's objective and
              // review actions close the detail and hand the request to the conversation.
              CommodoreDetailSection.INFO -> CommodoreMemoryScreen(
                session,
                commodore.id,
                onOpenObjective = { id -> onRequest(OwnerConversationRequest(objectiveId = id)) },
                onRequestReview = { draft -> onRequest(OwnerConversationRequest(draft = draft)) },
                header = summary.view?.let { view ->
                  {
                    CommodoreDetailDescription(
                      session = session,
                      commodoreId = commodore.id,
                      view = view,
                      korean = labels.korean,
                      canEdit = canEdit,
                      onSaved = { updated -> summaryState.value = summaryState.value.copy(view = updated) },
                    )
                  }
                },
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
        labels = remember(labels.korean) { CommodoreLookLabels(labels.korean) },
        onSaved = { alias ->
          savedName = alias
          refresh += 1
        },
        onClose = { onEditing(false) },
      )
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
  LaunchedEffect(session.sessionKey, commodoreId, refresh) {
    if (!session.isValid) return@LaunchedEffect
    coroutineScope {
      launch {
        // One state read feeds the status line, the model and the enabled task count.
        val body = attempt {
          val payload = JSONObject().put("commodoreId", commodoreId).put("language", if (korean) "ko" else "en")
          session.post(ConsoleRoute.COMMODORE_STATE, payload.toString().toByteArray(Charsets.UTF_8))
            .takeIf { it.status in 200..299 }?.body
        } ?: return@launch
        val view = attempt { ProfileJsonParser.parseCommodoreView(body) }
        val routines = attempt { RoutinesWire.decodeSnapshot(body, commodoreId).enabledCount }
        summary = summary.copy(view = view ?: summary.view, routinesEnabled = routines ?: summary.routinesEnabled)
      }
      if (session.accessGrade == ConsoleEntry.ACCESS_FULL) {
        launch {
          val count = attempt {
            val response = session.post(ConsoleRoute.COMMODORE_MEMORY, MemoryJsonParser.encodeRequest(commodoreId))
            if (response.status in 200..299) MemoryJsonParser.parseResponse(response.body).entries.size else null
          }
          if (count != null) summary = summary.copy(memoryCount = count)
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
  onEdit: (() -> Unit)?,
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
      Spacer(Modifier.height(24.dp))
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
  CommodoreDetailSection.LOG -> Icons.AutoMirrored.Outlined.ReceiptLong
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
