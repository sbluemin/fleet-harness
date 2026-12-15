package com.dotobokuri.fleet.nativeapp.commanderchat.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderChatController
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderTimelineFilter
import com.dotobokuri.fleet.nativeapp.commanderchat.ConsoleCommanderChat
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem

/** Composed only above a resolved detail. Keep the chat mounted while inspecting a mission. */
@Composable
internal fun CommanderChatDestination(
  session: ConsoleSessionHandle,
  objective: ObjectiveItem,
  ownerName: String,
  avatarLooks: Map<String, AvatarLook>,
  language: String,
  onBack: () -> Unit,
  initialFilter: CommanderTimelineFilter? = null,
  onArchiveRecord: ((ObjectiveItem) -> Unit)? = null,
  inspector: @Composable (missionId: String?, close: () -> Unit) -> Unit,
) {
  if (!session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL) return
  val hub = session.conversationEvents ?: return
  key(session.sessionKey, objective.selectionKey) {
    val scope = rememberCoroutineScope()
    val controller = remember(session) {
      CommanderChatController(scope, ConsoleCommanderChat(session), objective, ownerName, language = language)
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val focus = LocalFocusManager.current
    var inspecting by rememberSaveable { mutableStateOf(false) }
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    var returned by remember { mutableStateOf<String?>(null) }
    val close: () -> Unit = {
      returned = selected?.takeIf { id -> objective.missions.any { it.id == id } }
      selected = null
      inspecting = false
    }
    DisposableEffect(controller) { onDispose { controller.dispose() } }
    var appliedEntry by remember(controller) { mutableStateOf(false) }
    DisposableEffect(lifecycle, controller) {
      val observer = LifecycleEventObserver { _, event ->
        when (event) {
          Lifecycle.Event.ON_RESUME -> {
            if (!appliedEntry && initialFilter != null && session.isValid && hub.isReady &&
              session.accessGrade == ConsoleEntry.ACCESS_FULL) {
              appliedEntry = true
              controller.selectFilter(initialFilter)
            }
            controller.setForeground(true)
            controller.start()
          }
          Lifecycle.Event.ON_PAUSE -> controller.setForeground(false)
          else -> Unit
        }
      }
      lifecycle.addObserver(observer)
      onDispose { lifecycle.removeObserver(observer) }
    }
    val participants = remember(objective.id, objective.members) {
      buildSet { add(objective.id); objective.members.forEach { add(it.id) } }
    }
    DisposableEffect(hub, controller, participants) {
      val release = hub.watchAgents(participants) { controller.refresh() }
      onDispose { release() }
    }
    LaunchedEffect(controller, objective) {
      controller.updateObjective(objective)
      if (selected != null && objective.missions.none { it.id == selected }) close()
    }
    Box(Modifier.fillMaxSize()) {
      CommanderChatScreen(
        controller, objective, onBack,
        onDetail = { id ->
          if (session.isValid && hub.isReady && (id == null || objective.missions.any { it.id == id })) {
            focus.clearFocus(force = true)
            selected = id
            inspecting = true
          }
        },
        modifier = if (inspecting) Modifier.clearAndSetSemantics {} else Modifier,
        avatarLooks = avatarLooks,
        returnedMissionId = returned,
        onConsumedReturnedMission = { returned = null },
        onArchiveRecord = onArchiveRecord?.let { archive -> { archive(objective) } },
        attachmentTransport = session,
      )
      if (inspecting) {
        inspector(selected, close)
        BackHandler(onBack = close)
      }
    }
  }
}
