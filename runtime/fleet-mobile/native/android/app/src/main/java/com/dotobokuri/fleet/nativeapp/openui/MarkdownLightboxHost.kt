package com.dotobokuri.fleet.nativeapp.openui

import com.dotobokuri.fleet.nativeapp.ui.FleetDialog
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.zIndex

/**
 * 같은 Activity Window 안에서 마크다운 이미지·Mermaid 전체 화면 라이트박스를 띄우는 호스트 상태.
 * 별도 Android `Dialog` Window를 열지 않으므로 `windowInfo.isWindowFocused`가 `true`로 유지되어
 * 태스크포스(`TaskForceRoomScreen`) 등 포커스 감시 화면이 언마운트·재마운트되지 않는다.
 */
class MarkdownLightboxHostState {
  private class Entry(
    val token: Any,
    val onDismiss: () -> Unit,
    val content: @Composable (onDismiss: () -> Unit) -> Unit,
  )

  private var activeEntry by mutableStateOf<Entry?>(null)

  internal val currentContent: (@Composable (onDismiss: () -> Unit) -> Unit)?
    get() = activeEntry?.content

  internal val isActive: Boolean
    get() = activeEntry != null

  fun show(
    token: Any,
    onDismiss: () -> Unit,
    content: @Composable (onDismiss: () -> Unit) -> Unit,
  ) {
    val previous = activeEntry
    if (previous != null && previous.token !== token) {
      previous.onDismiss()
    }
    activeEntry = Entry(token, onDismiss, content)
  }

  /** 시스템 Back 또는 닫기 요청으로 현재 오버레이를 닫고 호출자의 표시 상태도 동기화한다. */
  fun dismissFromHost() {
    val entry = activeEntry ?: return
    activeEntry = null
    entry.onDismiss()
  }

  /** 호출자가 직접 닫거나 컴포지션을 떠날 때 자신이 등록한 오버레이만 정리한다. */
  fun clear(token: Any) {
    if (activeEntry?.token === token) {
      activeEntry = null
    }
  }
}

val LocalMarkdownLightboxHost = compositionLocalOf<MarkdownLightboxHostState?> { null }

@Composable
fun MarkdownLightboxHost(
  modifier: Modifier = Modifier,
  content: @Composable () -> Unit,
) {
  val hostState = remember { MarkdownLightboxHostState() }
  CompositionLocalProvider(LocalMarkdownLightboxHost provides hostState) {
    Box(modifier = modifier.fillMaxSize()) {
      content()
      val active = hostState.currentContent
      if (active != null) {
        // 열릴 때 동적으로 등록해 아래 대화·TF 화면의 BackHandler보다 항상 우선 실행되게 한다.
        BackHandler {
          hostState.dismissFromHost()
        }
        Box(
          modifier = Modifier
            .fillMaxSize()
            .zIndex(100f)
            // 이벤트를 소비하지 않고 히트 테스트만 가로채 아래 형제 터치 관통을 막되 자식 핀치·패닝은 살린다.
            .pointerInput(Unit) {
              awaitPointerEventScope {
                while (true) awaitPointerEvent()
              }
            },
        ) {
          active { hostState.dismissFromHost() }
        }
      }
    }
  }
}

/**
 * [LocalMarkdownLightboxHost]가 있으면 동일 Window 내 오버레이로, 없으면 `Dialog` 폴백으로 라이트박스를 띄운다.
 */
@Composable
internal fun MarkdownLightboxPortal(
  visible: Boolean,
  onDismiss: () -> Unit,
  content: @Composable (onDismiss: () -> Unit) -> Unit,
) {
  val host = LocalMarkdownLightboxHost.current
  if (host != null) {
    val token = remember { Any() }
    val latestOnDismiss by rememberUpdatedState(onDismiss)
    val latestContent by rememberUpdatedState(content)
    DisposableEffect(visible, host) {
      if (visible) {
        host.show(
          token = token,
          onDismiss = { latestOnDismiss() },
          content = { dismiss -> latestContent(dismiss) },
        )
      } else {
        host.clear(token)
      }
      onDispose {
        host.clear(token)
      }
    }
  } else if (visible) {
    FleetDialog(
      onDismissRequest = onDismiss,
      properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
      content(onDismiss)
    }
  }
}
