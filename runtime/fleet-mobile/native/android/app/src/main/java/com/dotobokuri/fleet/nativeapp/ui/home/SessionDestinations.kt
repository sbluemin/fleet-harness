package com.dotobokuri.fleet.nativeapp.ui.home

import com.dotobokuri.fleet.nativeapp.ui.FleetDialog
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchivedFinishedReadOnlyDetailScreen
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchivedFinishedState
import com.dotobokuri.fleet.nativeapp.archivesearch.CommodoreArchivedFinishedSectionHost
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.objectives.CommanderChatScreen
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveDetailResolution
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveDetailScreen
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem
import com.dotobokuri.fleet.nativeapp.objectives.ObjectivesStrings
import java.util.Locale

private val sessionWindow = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)

/** Keep the list and any open commander chat mounted under their child destinations. */
@Composable
internal fun SessionDestinations(
  session: ConsoleSessionHandle,
  commodore: CommodoreItem,
  labels: CommodoreSessionsLabels,
  avatarLooks: Map<String, AvatarLook>,
  chat: ObjectiveItem?,
  detail: ObjectiveItem?,
  archive: Boolean,
  listedIds: Set<String>,
  closeChat: () -> Unit,
  openDetail: (String) -> Unit,
  closeDetail: () -> Unit,
  closeArchive: () -> Unit,
  refresh: () -> Unit,
) {
  if (chat == null && detail == null && !archive) return
  val entries = LocalCommodoreSessionEntries.current
  val reduced = rememberReducedMotionEnabled()
  val korean = labels.korean
  val strings = remember(korean) { ObjectivesStrings.forLocale(if (korean) Locale.KOREAN else Locale.ENGLISH) }
  val theaters = commodore.theaters.associate { it.id to it.label }
  if (chat != null) FleetDialog(onDismissRequest = closeChat, properties = sessionWindow) {
    Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).statusBarsPadding()) {
      TextButton(onClick = { openDetail(chat.id) }, modifier = Modifier.align(Alignment.End)) {
        Text(if (korean) "목표 열기" else "Open objective")
      }
      CommanderChatScreen(session, chat, commodore.name, commodore, avatarLooks, korean, reduced, onBack = closeChat)
    }
  }
  if (detail != null) FleetDialog(onDismissRequest = closeDetail, properties = sessionWindow) {
    BackHandler(onBack = closeDetail)
    ObjectiveDetailScreen(
      resolution = ObjectiveDetailResolution.Found(detail), sessionKey = session.sessionKey,
      commodoreName = commodore.name, theaterNames = theaters, strings = strings, reducedMotion = reduced,
      listState = rememberLazyListState(), isRefreshing = false, onBack = closeDetail,
      onRefresh = refresh, onRetry = refresh, session = session, boardController = entries?.board,
      isMutating = entries?.board?.isMutating?.collectAsState()?.value == true,
      avatarLooks = avatarLooks, commodores = listOf(commodore),
    )
  }
  if (archive) FleetDialog(onDismissRequest = closeArchive, properties = sessionWindow) {
    val palette = rememberHomePalette()
    val assembly = entries?.archive
    Column(Modifier.fillMaxSize().background(palette.canvas).safeDrawingPadding()) {
      Row(Modifier.fillMaxWidth().padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
        HomeFloatingBackButton(closeArchive, strings.backAria)
        Text(labels.archive, Modifier.padding(start = 12.dp), color = palette.primaryText, style = MaterialTheme.typography.titleMedium)
      }
      if (assembly == null) {
        SessionsCenter(labels.unavailable, palette.secondaryText, "sessions-archive-unavailable")
        return@Column
      }
      val controller = assembly.controller
      var shared by remember(controller) { mutableStateOf(controller.state) }
      DisposableEffect(controller) {
        val stop = controller.addListener { shared = it }
        onDispose { stop() }
      }
      var selected by rememberSaveable { mutableStateOf<String?>(null) }
      Column(Modifier.verticalScroll(rememberScrollState())) {
        CommodoreArchivedFinishedSectionHost(
          session, commodore.id, listedIds, shared, controller, assembly.api,
          onOpenReadOnly = { owner, id, generation ->
            val allowed = owner == commodore.id && controller.isGenerationCurrent(generation)
            if (allowed) selected = id
            allowed
          },
        )
        val state = shared.archivedFinishedByCommodore[commodore.id]
        val message = when (state) {
          is ArchivedFinishedState.Ready -> if (state.items.isEmpty()) labels.empty else null
          is ArchivedFinishedState.Error -> if (korean) "보관한 목표를 불러오지 못했어요." else "Couldn't load archived objectives."
          is ArchivedFinishedState.Blocked -> labels.unavailable
          else -> if (korean) "불러오는 중…" else "Loading…"
        }
        if (message != null) Text(message, Modifier.padding(16.dp), color = palette.secondaryText)
      }
      selected?.let { id ->
        FleetDialog(onDismissRequest = { selected = null }, properties = sessionWindow) {
          ArchivedFinishedReadOnlyDetailScreen(
            session, commodore.id, id, commodore.name, theaters, shared, controller, assembly.api, strings, reduced,
            onBack = { selected = null },
          )
        }
      }
    }
  }
}
