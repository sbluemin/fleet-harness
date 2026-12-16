package com.dotobokuri.fleet.nativeapp.ui.home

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
 * The sections of the commodore detail screen that have a native destination, in the order of
 * 6272638ac `CommodoreMobileProfile`, titled like iOS (theaters · routines · memory · profile). Network
 * (map), commander sessions and the log have no native screen yet and are left out rather than shown
 * as rows that go nowhere. Keys stay stable for UI test tags.
 */
internal enum class CommodoreDetailSection(val key: String) {
  THEATERS("theaters"),
  ROUTINES("routines"),
  INFO("info"),
  SETTINGS("settings");

  companion object {
    fun fromKey(key: String?): CommodoreDetailSection? = entries.firstOrNull { it.key == key }
  }
}

/** One grey value line beside a detail row. Null leaves only the chevron, as on the web. */
internal data class CommodoreDetailValue(val text: String)

internal class CommodoreDetailLabels(val korean: Boolean) {
  val paneTitle: String get() = if (korean) "사령관 세부" else "Commodore details"
  val openDetail: String get() = if (korean) "사령관 세부 열기" else "Open commodore details"
  val backToConversation: String get() = if (korean) "대화로 돌아가기" else "Back to conversation"
  val backToDetail: String get() = if (korean) "사령관 세부로 돌아가기" else "Back to commodore details"
  val open: String get() = if (korean) "열기" else "Open"
  val edit: String get() = if (korean) "편집" else "Edit"
  val usage: String get() = if (korean) "사용" else "Usage"
  fun editDescription(name: String): String =
    if (korean) "$name 이름·설명 편집" else "Edit $name's name and description"

  fun title(section: CommodoreDetailSection): String = when (section) {
    CommodoreDetailSection.THEATERS -> if (korean) "작전 구역" else "Theaters"
    CommodoreDetailSection.ROUTINES -> if (korean) "루틴" else "Routines"
    CommodoreDetailSection.INFO -> if (korean) "기억" else "Memory"
    CommodoreDetailSection.SETTINGS -> if (korean) "프로필" else "Profile"
  }

  fun count(n: Int): String = if (korean) "${n}개" else "$n"
  fun enabledCount(n: Int): String = if (korean) "${n}개 켜짐" else "$n enabled"
}

/** What the detail screen reads beyond the home roster. Every field stays null until its own request answers. */
internal data class CommodoreDetailSummary(
  val view: ProfileCommodoreView? = null,
  val routinesEnabled: Int? = null,
  val memoryCount: Int? = null,
)

/**
 * The value line of each row, from data the app actually holds — nothing is guessed. Mirrors the web:
 * theaters show the one label or a count, tasks show the enabled count once the state is read,
 * info shows the memory count only when there is memory, settings show the commodore model.
 */
internal fun commodoreDetailValue(
  section: CommodoreDetailSection,
  commodore: CommodoreItem,
  summary: CommodoreDetailSummary,
  labels: CommodoreDetailLabels,
): CommodoreDetailValue? = when (section) {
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
 * value. A row opens its section one level deeper. System back and the back button go
 * section → detail → conversation. The conversation stays composed underneath, so its draft and
 * scroll position survive; memory's objective and review actions close the detail and hand the
 * request to the conversation as before.
 */
@OptIn(ExperimentalComposeUiApi::class)
@Composable
internal fun CommodoreToolsMenu(
  session: ConsoleSessionHandle?,
  commodore: CommodoreItem,
  korean: Boolean,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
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
    val close = {
      sectionKey = null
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
        onDismissRequest = { if (sectionKey != null) sectionKey = null else close() },
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
      ) {
        CommodoreDetailHost(
          session = session,
          commodore = commodore,
          labels = labels,
          section = CommodoreDetailSection.fromKey(sectionKey),
          commodoreAvatar = commodoreAvatar,
          onSection = { sectionKey = it?.key },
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
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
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
  val summary = rememberCommodoreDetailSummary(session, commodore.id, labels.korean, refresh)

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
          contentDescriptionText = if (section != null) labels.backToDetail else labels.backToConversation,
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
        transitionSpec = { detailTransition(forward = targetState != null, reducedMotion = reducedMotion) },
        label = "commodoreDetailSection",
      ) { current ->
        if (current == null) {
          CommodoreDetailOverview(
            commodore = commodore,
            labels = labels,
            summary = summary,
            commodoreAvatar = commodoreAvatar,
            onOpen = { if (session.isValid) onSection(it) },
          )
        } else {
          Box(
            Modifier
              .fillMaxSize()
              .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal))
              .testTag("commodore-detail-section-${current.key}"),
          ) {
            when (current) {
              // The native profile holds name, description, theaters, models and deletion — the web
              // reached theaters through its settings screen as well.
              CommodoreDetailSection.THEATERS, CommodoreDetailSection.SETTINGS ->
                CommodoreProfileScreen(session, commodore.id)
              CommodoreDetailSection.ROUTINES -> CommodoreRoutinesScreen(session, commodore.id)
              CommodoreDetailSection.INFO -> CommodoreMemoryScreen(
                session,
                commodore.id,
                onOpenObjective = { id -> onRequest(OwnerConversationRequest(objectiveId = id)) },
                onRequestReview = { draft -> onRequest(OwnerConversationRequest(draft = draft)) },
              )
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

/** The dialog window draws under the system bars; keep their icons readable in light and dark. */
@Composable
private fun DetailSystemBarAppearance(dark: Boolean) {
  val view = LocalView.current
  DisposableEffect(view, dark) {
    val window = (view.parent as? DialogWindowProvider)?.window
    if (window != null) {
      WindowCompat.getInsetsController(window, view).apply {
        isAppearanceLightStatusBars = !dark
        isAppearanceLightNavigationBars = !dark
      }
    }
    onDispose { }
  }
}

@Composable
private fun rememberCommodoreDetailSummary(
  session: ConsoleSessionHandle,
  commodoreId: String,
  korean: Boolean,
  refresh: Int,
): CommodoreDetailSummary {
  var summary by remember(session.sessionKey, commodoreId) { mutableStateOf(CommodoreDetailSummary()) }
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
  return summary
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
  labels: CommodoreDetailLabels,
  summary: CommodoreDetailSummary,
  commodoreAvatar: @Composable (CommodoreItem) -> Unit,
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
        text = commodore.name,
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
      Surface(
        onClick = { onOpen(CommodoreDetailSection.SETTINGS) },
        shape = CircleShape,
        color = palette.floatingSurface,
        border = BorderStroke(1.dp, palette.hairline),
        modifier = Modifier
          .heightIn(min = 36.dp)
          .semantics {
            contentDescription = labels.editDescription(commodore.name)
            role = Role.Button
          }
          .testTag("commodore-detail-edit"),
      ) {
        Box(Modifier.padding(horizontal = 18.dp, vertical = 8.dp), contentAlignment = Alignment.Center) {
          Text(labels.edit, style = MaterialTheme.typography.labelLarge, color = palette.primaryText)
        }
      }
      Spacer(Modifier.height(24.dp))
      DetailCard(
        palette = palette,
        rows = listOf(CommodoreDetailSection.THEATERS, CommodoreDetailSection.ROUTINES),
        commodore = commodore,
        summary = summary,
        labels = labels,
        onOpen = onOpen,
      )
      Spacer(Modifier.height(16.dp))
      DetailCard(
        palette = palette,
        rows = listOf(CommodoreDetailSection.INFO, CommodoreDetailSection.SETTINGS),
        commodore = commodore,
        summary = summary,
        labels = labels,
        onOpen = onOpen,
      )
      if (view != null) {
        Spacer(Modifier.height(16.dp))
        Text(
          text = "${labels.usage} · ${profileStrings.usageLine(view.run.sessionCount, view.run.costUsd, view.run.actions)}",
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
          value = commodoreDetailValue(section, commodore, summary, labels),
          openLabel = labels.open,
          tag = "commodore-detail-row-${section.key}",
          onClick = { onOpen(section) },
        )
      }
    }
  }
}

private fun CommodoreDetailSection.icon(): ImageVector = when (this) {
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
        color = palette.mutedText,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        textAlign = TextAlign.End,
        modifier = Modifier.widthIn(max = 180.dp),
      )
    }
    Icon(Icons.Rounded.ChevronRight, contentDescription = null, tint = palette.mutedText, modifier = Modifier.size(18.dp))
  }
}
