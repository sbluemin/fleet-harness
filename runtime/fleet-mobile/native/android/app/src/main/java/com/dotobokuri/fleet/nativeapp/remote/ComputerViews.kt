package com.dotobokuri.fleet.nativeapp.remote

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Computer
import androidx.compose.material.icons.rounded.Fullscreen
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.dotobokuri.fleet.nativeapp.chatfile.ZoomableImage
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.openui.LocalMarkdownLightboxHost
import com.dotobokuri.fleet.nativeapp.openui.MarkdownLightboxPortal
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
import android.os.SystemClock
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

internal val LocalComputerUsers = compositionLocalOf { emptyList<ComputerUser>() }
internal val LocalPreviewVisible = compositionLocalOf { false }
internal val LocalComputerDirectory = compositionLocalOf { ComputerDirectory(emptyList(), emptyList()) }

private fun using(name: String?, ko: Boolean) =
  listOfNotNull(name, if (ko) "컴퓨터 사용 중" else "Using computer").joinToString(" · ")

@Composable
internal fun ComputerStatus(
  users: List<ComputerUser> = LocalComputerUsers.current,
  actions: @Composable (ComputerUser) -> Unit = {},
) {
  if (users.isEmpty()) return
  val ko = isAppKorean()
  Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)) {
    users.forEach { user ->
      Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(Icons.Rounded.Computer, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(18.dp))
        Text(using(user.name, ko), Modifier.weight(1f), style = MaterialTheme.typography.labelLarge,
          color = MaterialTheme.colorScheme.onSurface)
        actions(user)
      }
    }
  }
}

@Composable
internal fun ConversationComputer(session: ConsoleSessionHandle?, owner: String) {
  val users = LocalComputerUsers.current.filter { it.commodoreId == owner }
  if (session == null || !session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL ||
    !LocalPreviewVisible.current || !LocalWindowInfo.current.isWindowFocused) {
    ComputerStatus(users)
    return
  }
  val state = key(session) { session.remoteState.state.collectAsState().value }
  val targets = state.targets.filter { it.commodoreId == owner }
  if (targets.isEmpty()) {
    ComputerStatus(users)
    return
  }
  var selected by remember(session, owner) { mutableStateOf<String?>(null) }
  val index = targets.indexOfFirst { it.id == selected }.coerceAtLeast(0)
  val target = targets[index]
  val actor = state.use?.takeIf { target.objectiveId in it.objectives }?.actor ?: target.actor
  val name = LocalComputerDirectory.current.user(actor, target.objectiveId, owner).name
  key(session, target) {
    PreviewCard(session, target, name, index, targets.size) {
      selected = targets[(index + 1) % targets.size].id
    }
  }
}

@Composable
private fun PreviewCard(
  session: ConsoleSessionHandle,
  target: PreviewTarget,
  name: String?,
  index: Int,
  count: Int,
  next: () -> Unit,
) {
  val ko = isAppKorean()
  var expanded by remember { mutableStateOf(false) }
  var placed by remember { mutableStateOf(false) }
  val visible = expanded || (placed && LocalMarkdownLightboxHost.current?.isActive != true)
  val enabled = target.sending && !target.minimized && visible
  val scope = rememberCoroutineScope()
  val lifecycle = LocalLifecycleOwner.current.lifecycle
  var frame by remember { mutableStateOf<ImageBitmap?>(null) }
  var staleSeconds by remember { mutableStateOf<Int?>(null) }
  // A paused composition may not recompose until resume. Cancel the pinned HTTP request at ON_PAUSE.
  DisposableEffect(lifecycle, enabled) {
    val store = session.remoteState
    var job: Job? = null
    var timer: Job? = null
    fun markAge(ageMs: Long) {
      timer?.cancel()
      val clampedAge = ageMs.coerceAtLeast(0L)
      val frameAt = SystemClock.elapsedRealtime() - clampedAge
      staleSeconds = if (clampedAge >= STALE_MS) (clampedAge / 1_000L).toInt().coerceAtLeast(5) else null
      timer = scope.launch {
        if (clampedAge < STALE_MS) delay(STALE_MS - clampedAge)
        while (true) {
          staleSeconds = ((SystemClock.elapsedRealtime() - frameAt) / 1_000L).toInt().coerceAtLeast(5)
          delay(1_000L)
        }
      }
    }
    fun stop() {
      job?.cancel()
      job = null
      timer?.cancel()
      timer = null
      frame = null
      staleSeconds = null
    }
    fun sync() {
      if (!enabled || lifecycle.currentState != Lifecycle.State.RESUMED || !session.isValid) {
        stop()
      } else if (job == null && target in store.state.value.targets) {
        markAge(0)
        job = scope.launch {
          pollPreview(
            read = { after -> session.previewFrame(target.id, after) },
            display = { bytes, age ->
              val image = decodeFrame(bytes)
              if (image != null && target in store.state.value.targets) {
                frame = image
                markAge(age)
              }
              image != null
            },
          )
          frame = null
          store.unavailable(target)
        }
      }
    }
    val observer = LifecycleEventObserver { _, _ -> sync() }
    lifecycle.addObserver(observer)
    val watch = scope.launch {
      store.state.first { target !in it.targets }
      stop()
    }
    val detach = session.onInvalidate { stop() }
    sync()
    onDispose {
      lifecycle.removeObserver(observer)
      detach()
      watch.cancel()
      stop()
    }
  }

  val title = using(name, ko)
  val stale = staleSeconds != null
  val previewLabel = if (ko) "호스트에서 고른 창 미리보기" else "Preview of the selected window on the host"
  val status = when {
    !target.sending -> if (ko) "호스트 설정에서 원격 미리보기가 꺼져 있어요." else "Remote preview is off in the host settings."
    target.minimized -> if (ko) "창이 최소화되어 있어요. 창을 복원하면 미리보기가 다시 보여요." else "The window is minimized. Restore it to resume the preview."
    staleSeconds != null -> if (ko) "${staleSeconds}초 동안 새 미리보기를 받지 못했어요." else "No new preview in the last ${staleSeconds} seconds."
    frame == null -> if (ko) "화면을 기다리는 중이에요." else "Waiting for the screen."
    else -> if (ko) "실시간 화면" else "Live screen"
  }
  val shape = RoundedCornerShape(14.dp)
  Row(
    Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp)
      .onGloballyPositioned { placed = !it.boundsInWindow().isEmpty }
      .clip(shape).background(MaterialTheme.colorScheme.surfaceContainerHigh)
      .padding(end = 4.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Row(
      Modifier.weight(1f).heightIn(min = 76.dp).clickable { expanded = true }.padding(8.dp),
      verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Box(Modifier.size(84.dp, 58.dp).clip(RoundedCornerShape(8.dp)).background(Color.Black),
        contentAlignment = Alignment.Center) {
        val image = frame
        if (image != null) Image(image, previewLabel, Modifier.fillMaxSize())
        else Icon(Icons.Rounded.Computer, null, tint = Color.White)
      }
      Column(Modifier.weight(1f)) {
        Text(title, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.labelLarge,
          color = MaterialTheme.colorScheme.onSurface,
          maxLines = 2, overflow = TextOverflow.Ellipsis)
        Text(status, style = MaterialTheme.typography.bodySmall,
          color = if (stale && enabled) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 2, overflow = TextOverflow.Ellipsis)
      }
      Icon(Icons.Rounded.Fullscreen, if (ko) "크게 보기" else "Enlarge", tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    if (count > 1) TextButton(onClick = next) { Text("${index + 1}/$count") }
  }

  // Same activity window and same bitmap. Opening the viewer never starts another poll.
  MarkdownLightboxPortal(expanded, { expanded = false }) { dismiss ->
    Column(Modifier.fillMaxSize().background(Color.Black).safeDrawingPadding()) {
      Row(Modifier.fillMaxWidth().padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f), color = Color.White, maxLines = 2, overflow = TextOverflow.Ellipsis)
        IconButton(onClick = dismiss) { Icon(Icons.Rounded.Close, if (ko) "닫기" else "Close", tint = Color.White) }
      }
      Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
        val image = frame
        if (image != null) ZoomableImage(image, previewLabel, resetKey = target.id)
        else Icon(Icons.Rounded.Computer, null, Modifier.size(48.dp), tint = Color.White)
      }
      Text(status, Modifier.align(Alignment.CenterHorizontally).padding(16.dp), color = Color.White)
    }
  }
}
