package com.dotobokuri.fleet.nativeapp.remote

import android.os.SystemClock
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PageSize
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Computer
import androidx.compose.material.icons.rounded.Fullscreen
import androidx.compose.material.icons.rounded.Language
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableLongStateOf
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.dotobokuri.fleet.nativeapp.attention.formatAttentionRemaining
import com.dotobokuri.fleet.nativeapp.chatfile.ZoomableImage
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.openui.LocalMarkdownLightboxHost
import com.dotobokuri.fleet.nativeapp.openui.MarkdownLightboxPortal
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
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
internal fun ComputerStopButton(
  operatorId: String,
  targetName: String?,
  actions: RemoteActionsController,
  ko: Boolean,
  modifier: Modifier = Modifier,
) {
  val stopStates by actions.stopStates.collectAsState()
  val stopping = stopStates[operatorId] == ComputerStopStatus.STOPPING
  val label = stopButtonLabel(ko)
  val a11y = stopButtonContentDescription(targetName, ko)
  OutlinedButton(
    onClick = { actions.stopOperator(operatorId) },
    enabled = !stopping,
    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
    colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error),
    modifier = modifier
      .defaultMinSize(minWidth = 48.dp, minHeight = 32.dp)
      .semantics { contentDescription = a11y },
  ) {
    if (stopping) {
      CircularProgressIndicator(modifier = Modifier.size(12.dp), strokeWidth = 1.8.dp)
      Spacer(Modifier.width(4.dp))
    }
    Text(
      text = label,
      style = MaterialTheme.typography.labelMedium,
      fontWeight = FontWeight.SemiBold,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )
  }
}

@Composable
internal fun ComputerStatus(
  users: List<ComputerUser> = LocalComputerUsers.current,
  actions: @Composable (ComputerUser) -> Unit = {},
) {
  if (users.isEmpty()) return
  val ko = isAppKorean()
  val remoteActions = LocalRemoteActions.current
  val stopStates = remoteActions?.stopStates?.collectAsState()?.value.orEmpty()
  Column(
    Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
    verticalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    users.forEach { user ->
      val stopFailed = remoteActions != null && user.operatorId != null &&
        stopStates[user.operatorId] == ComputerStopStatus.FAILED
      Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          Icon(Icons.Rounded.Computer, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(18.dp))
          val isSwarm = user.objectiveTitle != null && com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
            objectiveId = user.objectiveId,
            explicitMode = user.executionMode,
          )
          com.dotobokuri.fleet.nativeapp.objectives.SwarmInlineSegmentText(
            fullText = using(user.name, ko),
            needle = user.objectiveTitle,
            isSwarm = isSwarm,
            modifier = Modifier.weight(1f),
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            korean = ko,
          )
          if (remoteActions != null && user.operatorId != null) {
            ComputerStopButton(
              operatorId = user.operatorId,
              targetName = user.name,
              actions = remoteActions,
              ko = ko,
            )
          }
          actions(user)
        }
        if (stopFailed) {
          Text(
            text = computerStopFailureMessage(ko),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.error,
            modifier = Modifier.padding(start = 26.dp),
          )
        }
      }
    }
  }
}

private sealed interface ConversationPreviewItem {
  val stableKey: String

  data class Computer(
    val target: PreviewTarget,
    val user: ComputerUser,
    val operator: ComputerOperator?,
  ) : ConversationPreviewItem {
    override val stableKey: String = "computer:${target.id}"
  }

  data class Browser(
    val preview: BrowserPreview,
    val actorName: String?,
  ) : ConversationPreviewItem {
    override val stableKey: String = "browser:${preview.spaceId}:${preview.participantId}:${preview.tabId}"
  }

  data class ComputerIndicator(
    val user: ComputerUser,
  ) : ConversationPreviewItem {
    override val stableKey: String = "use:${user.operatorId ?: user.name.orEmpty()}"
  }
}

@Composable
internal fun ConversationComputer(session: ConsoleSessionHandle?, owner: String) {
  val users = LocalComputerUsers.current.filter { it.commodoreId == owner }
  val remoteActions = LocalRemoteActions.current
  if (session == null || !session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL ||
    !LocalPreviewVisible.current || !LocalWindowInfo.current.isWindowFocused) {
    ComputerStatus(users)
    return
  }
  val state = key(session) { session.remoteState.state.collectAsState().value }
  val directory = LocalComputerDirectory.current
  val ownerUsers = state.users(directory).filter { it.commodoreId == owner }
  val targets = state.targets.filter { it.commodoreId == owner }
  val browserPreviews = state.activeBrowserPreviewsFor(owner)

  if (targets.isEmpty() && browserPreviews.isEmpty()) {
    ComputerStatus(ownerUsers)
    return
  }

  val computerItems = targets.map { target ->
    // Prefer target.actor directly to avoid scalar cross-attribution when multiple operators share an objective.
    val actor = target.actor ?: state.use?.takeIf { it.operators == null && target.objectiveId in it.objectives }?.actor
    val user = directory.user(actor, target.objectiveId, owner)
    val operator = state.operatorForTarget(target, directory)
    ConversationPreviewItem.Computer(
      target = target,
      user = user,
      operator = operator,
    )
  }
  val browserItems = browserPreviews.map { preview ->
    ConversationPreviewItem.Browser(
      preview = preview,
      actorName = directory.browserActor(preview.actorLabel, preview.ownerId, preview.participantId, owner),
    )
  }
  // Show every unmatched operator separately with its own name and Stop button inside the same compact floating row.
  val unmatchedUseItems = state.unmatchedOperatorsFor(owner, targets, directory)
    .map { user -> ConversationPreviewItem.ComputerIndicator(user) }

  val items: List<ConversationPreviewItem> = computerItems + browserItems + unmatchedUseItems
  if (items.isEmpty()) {
    ComputerStatus(ownerUsers)
    return
  }

  if (items.size == 1) {
    val item = items.first()
    Box(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp)) {
      key(session, item.stableKey) {
        ConversationPreviewCardSlot(
          session = session,
          item = item,
          isActivePage = true,
          indexBadge = null,
          remoteActions = remoteActions,
        )
      }
    }
    return
  }

  // Unified horizontal swipe carousel matching iOS (~86% card width peeking the next card + 1/N index).
  val pagerState = rememberPagerState(pageCount = { items.size })
  BoxWithConstraints(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
    val cardWidth = (maxWidth * 0.86f).coerceAtLeast(220.dp)
    HorizontalPager(
      state = pagerState,
      pageSize = PageSize.Fixed(cardWidth),
      contentPadding = PaddingValues(horizontal = 12.dp),
      pageSpacing = 8.dp,
      beyondViewportPageCount = 0,
      key = { page -> items[page].stableKey },
    ) { page ->
      val item = items[page]
      ConversationPreviewCardSlot(
        session = session,
        item = item,
        isActivePage = pagerState.currentPage == page,
        indexBadge = "${page + 1}/${items.size}",
        remoteActions = remoteActions,
      )
    }
  }
}

@Composable
private fun ConversationPreviewCardSlot(
  session: ConsoleSessionHandle,
  item: ConversationPreviewItem,
  isActivePage: Boolean,
  indexBadge: String?,
  remoteActions: RemoteActionsController?,
) {
  when (item) {
    is ConversationPreviewItem.Computer -> ComputerPreviewCard(
      session = session,
      target = item.target,
      user = item.user,
      operator = item.operator,
      isActivePage = isActivePage,
      indexBadge = indexBadge,
      remoteActions = remoteActions,
    )
    is ConversationPreviewItem.Browser -> BrowserPreviewCard(
      session = session,
      preview = item.preview,
      actorName = item.actorName,
      isActivePage = isActivePage,
      indexBadge = indexBadge,
    )
    is ConversationPreviewItem.ComputerIndicator -> ComputerIndicatorCard(
      user = item.user,
      indexBadge = indexBadge,
      remoteActions = remoteActions,
    )
  }
}

@Composable
private fun CarouselIndexPill(text: String) {
  Surface(
    shape = RoundedCornerShape(999.dp),
    color = MaterialTheme.colorScheme.surfaceContainerHighest,
  ) {
    Text(
      text = text,
      style = MaterialTheme.typography.labelSmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      fontWeight = FontWeight.Medium,
      modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
    )
  }
}

@Composable
private fun ComputerIndicatorCard(
  user: ComputerUser,
  indexBadge: String?,
  remoteActions: RemoteActionsController?,
) {
  val ko = isAppKorean()
  val stopStates = remoteActions?.stopStates?.collectAsState()?.value.orEmpty()
  val stopFailed = remoteActions != null && user.operatorId != null &&
    stopStates[user.operatorId] == ComputerStopStatus.FAILED
  val shape = RoundedCornerShape(14.dp)
  Row(
    Modifier
      .fillMaxWidth()
      .heightIn(min = 76.dp)
      .clip(shape)
      .background(MaterialTheme.colorScheme.surfaceContainerHigh)
      .padding(horizontal = 12.dp, vertical = 8.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(10.dp),
  ) {
    Icon(Icons.Rounded.Computer, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(22.dp))
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        val isSwarm = user.objectiveTitle != null && com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
          objectiveId = user.objectiveId,
          explicitMode = user.executionMode,
        )
        com.dotobokuri.fleet.nativeapp.objectives.SwarmInlineSegmentText(
          fullText = using(user.name, ko),
          needle = user.objectiveTitle,
          isSwarm = isSwarm,
          modifier = Modifier.weight(1f, fill = false),
          fontWeight = FontWeight.SemiBold,
          style = MaterialTheme.typography.labelLarge,
          color = MaterialTheme.colorScheme.onSurface,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
          korean = ko,
        )
        if (indexBadge != null) CarouselIndexPill(indexBadge)
      }
      if (stopFailed) {
        Text(
          text = computerStopFailureMessage(ko),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.error,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
    if (remoteActions != null && user.operatorId != null) {
      ComputerStopButton(
        operatorId = user.operatorId,
        targetName = user.name,
        actions = remoteActions,
        ko = ko,
      )
    }
  }
}

@Composable
private fun ComputerPreviewCard(
  session: ConsoleSessionHandle,
  target: PreviewTarget,
  user: ComputerUser,
  operator: ComputerOperator?,
  isActivePage: Boolean,
  indexBadge: String?,
  remoteActions: RemoteActionsController?,
) {
  val name = user.name
  val ko = isAppKorean()
  var expanded by remember { mutableStateOf(false) }
  var placed by remember { mutableStateOf(false) }
  val visible = expanded || (isActivePage && placed && LocalMarkdownLightboxHost.current?.isActive != true)
  val enabled = target.sending && !target.minimized && visible
  val scope = rememberCoroutineScope()
  val lifecycle = LocalLifecycleOwner.current.lifecycle
  var frame by remember { mutableStateOf<ImageBitmap?>(null) }
  var staleSeconds by remember { mutableStateOf<Int?>(null) }
  // A paused composition may not recompose until resume. Cancel the pinned HTTP request at ON_PAUSE.
  DisposableEffect(lifecycle, enabled, target.id) {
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

  val stopStates = remoteActions?.stopStates?.collectAsState()?.value.orEmpty()
  val stopFailed = remoteActions != null && operator != null &&
    stopStates[operator.id] == ComputerStopStatus.FAILED
  val title = using(name, ko)
  val stale = staleSeconds != null
  val previewLabel = if (ko) "호스트에서 고른 창 미리보기" else "Preview of the selected window on the host"
  val status = when {
    stopFailed -> computerStopFailureMessage(ko)
    !target.sending -> if (ko) "호스트 설정에서 원격 미리보기가 꺼져 있어요." else "Remote preview is off in the host settings."
    target.minimized -> if (ko) "창이 최소화되어 있어요. 창을 복원하면 미리보기가 다시 보여요." else "The window is minimized. Restore it to resume the preview."
    staleSeconds != null -> if (ko) "${staleSeconds}초 동안 새 미리보기를 받지 못했어요." else "No new preview in the last ${staleSeconds} seconds."
    frame == null -> if (ko) "화면을 기다리는 중이에요." else "Waiting for the screen."
    else -> if (ko) "실시간 화면" else "Live screen"
  }
  val shape = RoundedCornerShape(14.dp)
  Row(
    Modifier
      .fillMaxWidth()
      .onGloballyPositioned { placed = !it.boundsInWindow().isEmpty }
      .clip(shape)
      .background(MaterialTheme.colorScheme.surfaceContainerHigh)
      .padding(end = 6.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Row(
      Modifier.weight(1f).heightIn(min = 76.dp).clickable { expanded = true }.padding(8.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Box(
        Modifier.size(84.dp, 58.dp).clip(RoundedCornerShape(8.dp)).background(Color.Black),
        contentAlignment = Alignment.Center,
      ) {
        val image = frame
        if (image != null) Image(image, previewLabel, Modifier.fillMaxSize())
        else Icon(Icons.Rounded.Computer, null, tint = Color.White)
      }
      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        val isSwarm = user.objectiveTitle != null && com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
          objectiveId = user.objectiveId,
          explicitMode = user.executionMode,
        )
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
          com.dotobokuri.fleet.nativeapp.objectives.SwarmInlineSegmentText(
            fullText = title,
            needle = user.objectiveTitle,
            isSwarm = isSwarm,
            modifier = Modifier.weight(1f, fill = false),
            fontWeight = FontWeight.SemiBold,
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            korean = ko,
          )
          if (indexBadge != null) CarouselIndexPill(indexBadge)
        }
        Text(
          status,
          style = MaterialTheme.typography.bodySmall,
          color = if (stopFailed || (stale && enabled)) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
      }
      if (remoteActions == null || operator == null) {
        Icon(Icons.Rounded.Fullscreen, if (ko) "크게 보기" else "Enlarge", tint = MaterialTheme.colorScheme.onSurfaceVariant)
      }
    }
    if (remoteActions != null && operator != null) {
      ComputerStopButton(
        operatorId = operator.id,
        targetName = name,
        actions = remoteActions,
        ko = ko,
      )
    }
  }

  // Same activity window and same bitmap. Opening the viewer never starts another poll.
  MarkdownLightboxPortal(expanded, { expanded = false }) { dismiss ->
    Column(Modifier.fillMaxSize().background(Color.Black).safeDrawingPadding()) {
      Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        val lightboxSwarm = user.objectiveTitle != null && com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
          objectiveId = user.objectiveId,
          explicitMode = user.executionMode,
        )
        com.dotobokuri.fleet.nativeapp.objectives.SwarmInlineSegmentText(
          fullText = title,
          needle = user.objectiveTitle,
          isSwarm = lightboxSwarm,
          modifier = Modifier.weight(1f),
          color = Color.White,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
          korean = ko,
        )
        if (remoteActions != null && operator != null) {
          ComputerStopButton(
            operatorId = operator.id,
            targetName = name,
            actions = remoteActions,
            ko = ko,
          )
        }
        IconButton(onClick = dismiss) { Icon(Icons.Rounded.Close, if (ko) "닫기" else "Close", tint = Color.White) }
      }
      Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
        val image = frame
        if (image != null) ZoomableImage(image, previewLabel, resetKey = target.id)
        else Icon(Icons.Rounded.Computer, null, Modifier.size(48.dp), tint = Color.White)
      }
      Text(
        text = status,
        modifier = Modifier.align(Alignment.CenterHorizontally).padding(16.dp),
        color = if (stopFailed) Color(0xFFFF8A80) else Color.White,
      )
    }
  }
}

@Composable
private fun BrowserPreviewCard(
  session: ConsoleSessionHandle,
  preview: BrowserPreview,
  actorName: String?,
  isActivePage: Boolean,
  indexBadge: String?,
) {
  val ko = isAppKorean()
  var expanded by remember { mutableStateOf(false) }
  var placed by remember { mutableStateOf(false) }
  val visible = expanded || (isActivePage && placed && LocalMarkdownLightboxHost.current?.isActive != true)
  val enabled = visible && session.isValid && session.accessGrade == ConsoleEntry.ACCESS_FULL
  val scope = rememberCoroutineScope()
  val lifecycle = LocalLifecycleOwner.current.lifecycle
  var frame by remember { mutableStateOf<ImageBitmap?>(null) }
  var unavailable by remember { mutableStateOf(false) }

  var nowMs by remember { mutableLongStateOf(System.currentTimeMillis()) }
  LaunchedEffect(preview.action, preview.handoffExpiresAt) {
    if (preview.action != "handoff" || preview.handoffExpiresAt == null) return@LaunchedEffect
    while (true) {
      nowMs = System.currentTimeMillis()
      if (nowMs >= preview.handoffExpiresAt) break
      delay(1_000L)
    }
  }

  // Single poller shared by the compact card and expanded lightbox viewer.
  // Cancels in-flight preview-frame requests and clears memory bitmap immediately on pause/background/unmount.
  DisposableEffect(lifecycle, enabled, preview.key) {
    val store = session.remoteState
    var job: Job? = null
    fun stop() {
      job?.cancel()
      job = null
      frame = null
      unavailable = false
    }
    fun isCurrent(): Boolean = store.state.value.browserPreviews.any { it.key == preview.key } &&
      store.state.value.dismissedBrowserPreviews[preview.key] == null
    fun sync() {
      if (!enabled || lifecycle.currentState != Lifecycle.State.RESUMED || !session.isValid) {
        stop()
      } else if (job == null && isCurrent()) {
        job = scope.launch {
          val end = pollBrowserPreview(
            read = { session.browserPreviewFrame(preview.spaceId, preview.participantId, preview.tabId) },
            display = { bytes ->
              val image = decodeFrame(bytes)
              if (image != null && isCurrent()) {
                frame = image
                unavailable = false
              }
              image != null
            },
            onUnavailable = {
              if (frame == null) unavailable = true
            },
          )
          frame = null
          if (end == BrowserPreviewPollEnd.NOT_CURRENT) {
            store.dismissBrowserPreview(preview.key)
          }
        }
      }
    }
    val observer = LifecycleEventObserver { _, _ -> sync() }
    lifecycle.addObserver(observer)
    val watch = scope.launch {
      store.state.first { state ->
        state.browserPreviews.none { it.key == preview.key } || state.dismissedBrowserPreviews[preview.key] != null
      }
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

  // Never show or fall back to browser URLs.
  val tabTitle = preview.title?.trim()?.takeIf { it.isNotEmpty() } ?: browserUntitledTab(ko)
  val headerTitle = listOfNotNull(actorName, tabTitle).joinToString(" · ")
  val actionText = browserActionLabel(preview.action, ko)
  val handoffSummary = if (preview.action == "handoff") {
    val countdown = preview.handoffExpiresAt?.let { expiresAt ->
      val remaining = expiresAt - nowMs
      if (remaining <= 0L) {
        if (ko) "시간 만료" else "Expired"
      } else {
        formatAttentionRemaining(remaining)
      }
    }
    listOfNotNull(actionText, countdown, preview.handoffReason).joinToString(" · ")
  } else {
    actionText
  }
  val subtitle = when {
    preview.action == "handoff" && frame == null && unavailable ->
      "$handoffSummary · ${browserPreviewUnavailableLabel(ko)}"
    preview.action == "handoff" -> handoffSummary
    frame == null && unavailable -> browserPreviewUnavailableLabel(ko)
    frame == null -> browserLoadingPreviewLabel(ko)
    else -> actionText
  }
  val previewLabel = if (ko) "에이전트 브라우저 탭 미리보기" else "Preview of the agent browser tab"
  val shape = RoundedCornerShape(14.dp)

  Row(
    Modifier
      .fillMaxWidth()
      .onGloballyPositioned { placed = !it.boundsInWindow().isEmpty }
      .clip(shape)
      .background(MaterialTheme.colorScheme.surfaceContainerHigh)
      .clickable { expanded = true }
      .heightIn(min = 76.dp)
      .padding(8.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(10.dp),
  ) {
    Box(
      Modifier.size(84.dp, 58.dp).clip(RoundedCornerShape(8.dp)).background(Color.Black),
      contentAlignment = Alignment.Center,
    ) {
      val image = frame
      if (image != null) Image(image, previewLabel, Modifier.fillMaxSize())
      else Icon(Icons.Rounded.Language, null, tint = Color.White)
    }
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
          text = headerTitle,
          modifier = Modifier.weight(1f, fill = false),
          fontWeight = FontWeight.SemiBold,
          style = MaterialTheme.typography.labelLarge,
          color = MaterialTheme.colorScheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        if (indexBadge != null) CarouselIndexPill(indexBadge)
      }
      Text(
        text = subtitle,
        style = MaterialTheme.typography.bodySmall,
        color = if (preview.action == "handoff" || (frame == null && unavailable)) {
          MaterialTheme.colorScheme.error
        } else {
          MaterialTheme.colorScheme.onSurfaceVariant
        },
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
      )
    }
    Icon(
      Icons.Rounded.Fullscreen,
      if (ko) "크게 보기" else "Enlarge",
      tint = MaterialTheme.colorScheme.onSurfaceVariant,
    )
  }

  // Same activity window and same bitmap. Opening the viewer never starts another poll.
  MarkdownLightboxPortal(expanded, { expanded = false }) { dismiss ->
    Column(Modifier.fillMaxSize().background(Color.Black).safeDrawingPadding()) {
      Row(Modifier.fillMaxWidth().padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(headerTitle, Modifier.weight(1f), color = Color.White, maxLines = 2, overflow = TextOverflow.Ellipsis)
        IconButton(onClick = dismiss) { Icon(Icons.Rounded.Close, if (ko) "닫기" else "Close", tint = Color.White) }
      }
      Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
        val image = frame
        if (image != null) ZoomableImage(image, previewLabel, resetKey = "${preview.spaceId}:${preview.participantId}:${preview.tabId}")
        else Icon(Icons.Rounded.Language, null, Modifier.size(48.dp), tint = Color.White)
      }
      Text(
        text = if (frame != null) handoffSummary else subtitle,
        modifier = Modifier.align(Alignment.CenterHorizontally).padding(16.dp),
        color = Color.White,
      )
    }
  }
}
