package com.dotobokuri.fleet.nativeapp.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import com.dotobokuri.fleet.nativeapp.connections.ConnectionsStrings
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreConversationScreen
import com.dotobokuri.fleet.nativeapp.conversation.RosterPrivacy
import com.dotobokuri.fleet.nativeapp.mongle.BindMongleRendererLifecycle
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView
import com.dotobokuri.fleet.nativeapp.mongle.MongleSharedRenderer
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveSelectionKey
import com.dotobokuri.fleet.nativeapp.objectives.ObjectivesBrowserScreen
import com.dotobokuri.fleet.nativeapp.ui.home.FleetHomeScreen
import com.dotobokuri.fleet.nativeapp.ui.home.HomeConnectionStatus
import com.dotobokuri.fleet.nativeapp.ui.home.HomeMotionSpecs
import com.dotobokuri.fleet.nativeapp.ui.home.HomeUiModel
import com.dotobokuri.fleet.nativeapp.ui.home.rememberReducedMotionEnabled

// Save only the destination, never a board, login handle or message. Restoration must
// be synchronous so the first frame after a fold has the right target and opacity.
private data class ObjectivesRoute(val target: ObjectiveSelectionKey? = null) {
  companion object {
    val Saver = listSaver<ObjectivesRoute?, String>(
      save = { route ->
        when {
          route == null -> emptyList()
          route.target == null -> listOf("all")
          else -> listOf(route.target.commodoreId, route.target.objectiveId)
        }
      },
      restore = { ids ->
        when {
          ids == listOf("all") -> ObjectivesRoute()
          ids.size == 2 && ids.none { it.isBlank() } -> ObjectivesRoute(ObjectiveSelectionKey(ids[0], ids[1]))
          else -> null
        }
      },
    )
  }
}

@Composable
fun CommodoresScreen(state: FleetUiState.Connected, vm: FleetViewModel) {
  BindMongleRendererLifecycle()
  ConsoleManagerSheet(state, vm)
  if (!state.session.isValid) return
  RosterPrivacy(state, vm) { ConnectedHome(state, vm) }
}

@Composable
private fun ConnectedHome(state: FleetUiState.Connected, vm: FleetViewModel) {
  val label = state.console.label
  val session = state.session
  val lifecycle = LocalLifecycleOwner.current.lifecycle
  val view = LocalView.current
  val focusManager = LocalFocusManager.current
  val reducedMotion = rememberReducedMotionEnabled()
  var route by key(session.sessionKey) {
    rememberSaveable(stateSaver = ObjectivesRoute.Saver) { mutableStateOf<ObjectivesRoute?>(null) }
  }
  var leaving by remember(session) { mutableStateOf(false) }
  val progress = remember(session) { Animatable(if (route == null) 0f else 1f) }
  val covered by remember(progress) { derivedStateOf { progress.value >= 0.99f } }

  fun verified(owner: String?): Boolean {
    val live = vm.uiState.value as? FleetUiState.Connected ?: return false
    return live.session === session && live.sessionId == state.sessionId &&
      session.isValid && !live.isReadOnly && !live.managerVisible &&
      live.rosterValidation.phase == RosterValidationPhase.VERIFIED &&
      lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) && view.hasWindowFocus() &&
      (owner == null || live.commodores.any { it.id == owner })
  }

  fun open(target: ObjectiveSelectionKey? = null): Boolean {
    if (route != null || !verified(target?.commodoreId)) return false
    if (target != null && (target.commodoreId.isBlank() || target.objectiveId.isBlank())) return false
    focusManager.clearFocus(force = true)
    leaving = false
    route = ObjectivesRoute(target)
    return true
  }

  val destination = route
  val owner = destination?.target?.commodoreId
  val ownerRemoved = owner != null && state.rosterValidation.phase == RosterValidationPhase.VERIFIED &&
    state.commodores.none { it.id == owner }
  val mounted = destination != null && !state.isReadOnly && session.isValid && !ownerRemoved
  DisposableEffect(session) {
    val detach = session.onInvalidate { view.post { route = null } }
    onDispose { detach() }
  }
  LaunchedEffect(session, mounted, leaving, reducedMotion) {
    if (!mounted) {
      route = null
      progress.snapTo(0f)
      return@LaunchedEffect
    }
    val duration = when {
      reducedMotion -> HomeMotionSpecs.REDUCED_FADE_MS
      leaving -> HomeMotionSpecs.POP_MS
      else -> HomeMotionSpecs.PUSH_MS
    }
    progress.animateTo(if (leaving) 0f else 1f, tween(duration, easing = HomeMotionSpecs.EaseOut))
    if (leaving) route = null
  }

  FleetHomeScreen(
    model = HomeUiModel(
      activeConsoleId = state.activeConsoleId,
      accountKey = state.accountKey,
      consoleLabel = if (state.isReadOnly) "$label · ${ConnectionsStrings.forLocale().readOnly}" else label,
      connectionStatus = if (state.errorMessage == null) HomeConnectionStatus.LIVE else HomeConnectionStatus.FAILED,
      commodores = state.commodores,
      isLoading = state.isRefreshing && state.commodores.isEmpty(),
      isRefreshing = state.isRefreshing,
      errorMessage = state.errorMessage,
    ),
    onOpenConsoleManager = vm::openConsoleManager,
    onRefresh = vm::refresh,
    session = session,
    onOpenObjectives = if (state.isReadOnly) null else ({ open() }),
    onOpenObjective = if (state.isReadOnly) null else ({ id, goal -> open(ObjectiveSelectionKey(id, goal)) }),
    isCoveredByOverlay = mounted,
    isOverlaySettled = mounted && covered,
    onDismissOverlay = {
      leaving = false
      route = null
    },
    commodoreAvatar = { commodore ->
      key(state.sessionId, commodore.id) {
        MongleAvatarView(
          commodoreId = commodore.id,
          avatarLooks = state.avatarLooks,
          runPhase = commodore.runPhase,
          runStep = commodore.runStep,
          fallbackInitial = commodore.name.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "F",
          size = 44.dp,
        )
      }
    },
    conversationContent = { consoleId, commodoreId, _ ->
      val selected = state.commodores.firstOrNull { it.id == commodoreId }
      if (consoleId == session.activeConsoleId && selected != null && session.isValid) {
        val spec = MongleSharedRenderer.getInstance(LocalContext.current).spec
        val look = spec.resolveCommodoreLook(commodoreId, state.avatarLooks)
        CommodoreConversationScreen(
          consoleId = consoleId,
          commodoreId = commodoreId,
          session = session,
          commodoreName = selected.name,
          tone = look.tone ?: spec.preset(look.base).tone,
          onOpenObjective = if (state.isReadOnly) null else ({ objectiveId ->
            open(ObjectiveSelectionKey(commodoreId, objectiveId))
          }),
        )
      }
    },
    objectiveOverlay = { pane ->
      if (mounted) key(session.sessionKey) {
        val background = MaterialTheme.colorScheme.background
        val windowInfo = LocalWindowInfo.current
        val lifecycleState = lifecycle.currentStateAsState()
        val validation = rememberUpdatedState(state.rosterValidation)
        // The pane intercepts touches even while the animated content is moving.
        Box(pane.clipToBounds().pointerInput(Unit) {
          awaitPointerEventScope { while (true) awaitPointerEvent().changes.forEach { it.consume() } }
        }) {
          Box(
            Modifier.fillMaxSize()
              .graphicsLayer {
                alpha = progress.value
                translationX = if (reducedMotion) 0f else size.width * (1f - progress.value)
              }
              .background(background)
              .drawWithContent {
                // Observe all three even while covered: focus can return after the last roster draw.
                val focused = windowInfo.isWindowFocused
                val resumed = lifecycleState.value == Lifecycle.State.RESUMED
                val ready = validation.value.phase == RosterValidationPhase.VERIFIED
                if (focused && resumed && ready && verified(owner)) drawContent() else drawRect(background)
              },
          ) {
            ObjectivesBrowserScreen(
              session = session,
              commodores = state.commodores,
              initialSelection = destination?.target,
              avatarLooks = state.avatarLooks,
              reduceMotion = reducedMotion,
              onBack = { if (verified(owner)) leaving = true else route = null },
              onAuthBlocked = { route = null },
            )
          }
        }
      }
    },
  )
}
