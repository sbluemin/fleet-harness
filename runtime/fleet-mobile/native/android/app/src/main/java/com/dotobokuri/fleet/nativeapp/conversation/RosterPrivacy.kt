package com.dotobokuri.fleet.nativeapp.conversation

import com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewTreeObserver
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.app.OnUserLeaveHintProvider
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.dotobokuri.fleet.nativeapp.attachments.LocalSystemPickerTrip
import com.dotobokuri.fleet.nativeapp.attachments.SystemPickerTrip
import com.dotobokuri.fleet.nativeapp.attachments.SystemPickerTripRelay
import com.dotobokuri.fleet.nativeapp.connections.ConnectionsStrings
import com.dotobokuri.fleet.nativeapp.connections.findHostActivity
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
import com.dotobokuri.fleet.nativeapp.ui.FleetUiState
import com.dotobokuri.fleet.nativeapp.ui.FleetViewModel
import com.dotobokuri.fleet.nativeapp.ui.RosterValidationPhase
import com.dotobokuri.fleet.nativeapp.ui.RosterValidationPhase.FAILED
import com.dotobokuri.fleet.nativeapp.ui.RosterValidationPhase.GAP
import com.dotobokuri.fleet.nativeapp.ui.RosterValidationPhase.VERIFIED

/** One root per window. A paused window must hide even if another window keeps the socket open. */
@Composable
internal fun RosterPrivacy(
  state: FleetUiState.Connected,
  vm: FleetViewModel,
  /** Lends this window's picker trip to UI outside the boundary (the console manager's QR photo). */
  tripRelay: SystemPickerTripRelay? = null,
  content: @Composable () -> Unit,
) {
  if (state.isReadOnly) {
    content()
    return
  }
  val session = state.session
  val view = LocalView.current
  val lifecycle = LocalLifecycleOwner.current.lifecycle
  val window = remember(view, lifecycle, vm, session, state.sessionId) {
    RosterWindow(
      session = session,
      sessionId = state.sessionId,
      current = { vm.uiState.value },
      acquire = { session.conversationEvents?.acquireForegroundLease() },
    )
  }
  // The photo picker this window opens is a trip, not leaving: see RosterWindow.
  val pickerTrip = remember(window) {
    object : SystemPickerTrip {
      override fun begin() = window.beginTrip()
      override fun end() = window.endTrip()
    }
  }
  DisposableEffect(tripRelay, pickerTrip) {
    tripRelay?.target = pickerTrip
    onDispose { if (tripRelay?.target === pickerTrip) tripRelay.target = null }
  }
  val background = MaterialTheme.colorScheme.background
  val cover = remember(window) { InactiveCover(view, background.toArgb()) }
  // The theme can change while this window lives.
  SideEffect { cover.color = background.toArgb() }
  val activity = view.context.findHostActivity()
  // Only the Recents thumbnail, not the live surface or normal screenshots.
  // The single activity root owns this setting; leave the QR window flags alone.
  DisposableEffect(activity) {
    if (Build.VERSION.SDK_INT >= 33) activity?.setRecentsScreenshotEnabled(false)
    onDispose {
      if (Build.VERSION.SDK_INT >= 33 && activity != null && !activity.isDestroyed &&
        !activity.isFinishing && !activity.isChangingConfigurations) activity.setRecentsScreenshotEnabled(true)
    }
  }
  DisposableEffect(window) {
    var disposed = false
    fun hide() {
      if (disposed) return
      // Do not wait for a StateFlow emission or a resumed composition to paint over the old frame.
      cover.show()
      window.focusChanged(false)
    }
    fun pause() {
      hide()
      window.pause()
    }
    val main = Handler(Looper.getMainLooper())
    val expire = Runnable { if (!disposed) window.expireTrip() }
    fun lifecyclePause(stopped: Boolean) {
      hide()
      main.removeCallbacks(expire)
      window.pauseForLifecycle(stopped)?.let { grace -> main.postDelayed(expire, grace) }
    }
    val leaving = activity as? OnUserLeaveHintProvider
    val hint = Runnable { hide() }
    val focusListener = ViewTreeObserver.OnWindowFocusChangeListener { focused ->
      if (focused) window.focusChanged(true) else hide()
    }
    val observer = LifecycleEventObserver { _, event ->
      when (event) {
        Lifecycle.Event.ON_RESUME -> {
          main.removeCallbacks(expire)
          window.resume(view.hasWindowFocus())
        }
        Lifecycle.Event.ON_PAUSE -> lifecyclePause(stopped = false)
        Lifecycle.Event.ON_STOP -> lifecyclePause(stopped = true)
        else -> Unit
      }
    }
    hide()
    view.viewTreeObserver.addOnWindowFocusChangeListener(focusListener)
    leaving?.addOnUserLeaveHintListener(hint)
    lifecycle.addObserver(observer)
    val detach = session.onInvalidate {
      if (Looper.myLooper() == Looper.getMainLooper()) pause() else view.post { pause() }
    }
    onDispose {
      disposed = true
      main.removeCallbacks(expire)
      detach()
      lifecycle.removeObserver(observer)
      view.viewTreeObserver.removeOnWindowFocusChangeListener(focusListener)
      leaving?.removeOnUserLeaveHintListener(hint)
      window.pause()
      cover.remove()
    }
  }

  val turn = window.foreground
  val phase = window.phase(turn, state)
  val verified = phase == VERIFIED
  var prepared by remember(turn, phase) { mutableStateOf(false) }
  val visible = verified && prepared
  LaunchedEffect(window, verified) { if (verified) window.recovered() }
  val focus = LocalFocusManager.current
  LaunchedEffect(visible) { if (!visible) focus.clearFocus(force = true) }
  val hidden = Modifier.clearAndSetSemantics { hideFromAccessibility() }
    .focusProperties { canFocus = false }.onPreviewKeyEvent { true }
  Box(Modifier.fillMaxSize().background(background).drawWithContent {
    drawContent()
    // A draw of either the opaque recovery UI or the verified list under it must
    // precede dropping the native overlay. Never uncover a retained render node.
    if (!prepared && phase != null) {
      window.afterDraw(turn, state, phase, { view.postOnAnimation(it) }) {
        if (lifecycle.currentState == Lifecycle.State.RESUMED) {
          cover.remove()
          prepared = true
        }
      }
    }
  }) {
    // Keep navigation, scroll, drafts and any in-flight send mounted. Never draw
    // stale rows even when the lifecycle-aware collector is behind the live VM.
    Box((if (visible) Modifier else hidden).drawWithContent {
      if (window.phase(turn, state) == VERIFIED) drawContent() else drawRect(background)
    }) { CompositionLocalProvider(LocalSystemPickerTrip provides pickerTrip, content = content) }
    if (!visible) {
      Box(Modifier.fillMaxSize().background(background).pointerInput(Unit) {
        awaitPointerEventScope { while (true) awaitPointerEvent().changes.forEach { it.consume() } }
      }, contentAlignment = Alignment.Center) {
        if (phase != null && !verified) {
          RosterRecovery(phase, session.conversationEvents, vm, quiet = window.quietRecovery) { window.phase(turn, state) == phase }
        }
      }
    }
  }
}

private class InactiveCover(private val view: View, color: Int) {
  private val drawable = ColorDrawable(color)
  var color by drawable::color
  private var previousAccessibility: Int? = null
  private val resize = View.OnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> fit() }
  private fun fit() = drawable.setBounds(0, 0, view.width, view.height)

  fun show() {
    if (previousAccessibility != null) return
    previousAccessibility = view.importantForAccessibility
    view.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    view.addOnLayoutChangeListener(resize)
    fit()
    view.overlay.add(drawable)
  }

  fun remove() {
    val previous = previousAccessibility ?: return
    view.overlay.remove(drawable)
    view.removeOnLayoutChangeListener(resize)
    view.importantForAccessibility = previous
    previousAccessibility = null
  }
}

@Composable
private fun RosterRecovery(
  phase: RosterValidationPhase,
  hub: CommodoreEventHub?,
  vm: FleetViewModel,
  quiet: Boolean,
  current: () -> Boolean,
) {
  val locale = rememberAppLocale()
  val strings = ConnectionsStrings.forLocale(locale)
  val updating = vm.settingsCoordinator.extrasController?.state?.collectAsState()?.value?.updateProgress?.busy == true
  val offline = phase == GAP && hub?.canRetryConnection?.collectAsState()?.value == true
  // Back from a photo picker that stopped the app: re-verify behind the same blank cover as the
  // conversation. A failure or an offline socket still says so and offers its retry.
  if (!updating && quiet && phase != FAILED && !offline) return
  val message = when {
    updating -> if (isAppKorean()) "이 Console에 다시 연결하고 있어요." else "Waiting for this Console to reconnect."
    offline -> if (strings.isKorean) "콘솔에 다시 연결하는 중이에요." else "Reconnecting to the console…"
    phase == FAILED -> if (strings.isKorean) "사령관 목록을 불러오지 못했어요." else "Couldn't load the Commodore list."
    else -> if (strings.isKorean) "사령관 목록을 확인하는 중…" else "Checking the Commodore list…"
  }
  Column(
    Modifier.safeDrawingPadding().verticalScroll(rememberScrollState()).padding(24.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Text(message, color = MaterialTheme.colorScheme.onBackground, textAlign = TextAlign.Center)
    if (phase == FAILED || offline) {
      Button(onClick = {
        if (current()) {
          if (phase == FAILED) vm.refresh() else hub?.retryConnection()
        }
      }) { Text(ConversationStrings(locale).retry) }
    }
    TextButton(onClick = { if (current()) vm.openConsoleManager() }) { Text(strings.consolesTitle) }
  }
}
