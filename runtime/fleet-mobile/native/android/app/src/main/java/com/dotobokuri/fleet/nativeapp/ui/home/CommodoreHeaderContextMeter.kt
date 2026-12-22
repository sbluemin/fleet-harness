package com.dotobokuri.fleet.nativeapp.ui.home

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreRunPhase
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreStreamEvent
import com.dotobokuri.fleet.nativeapp.conversation.HubSignal
import com.dotobokuri.fleet.nativeapp.profile.ProfileContextTone
import com.dotobokuri.fleet.nativeapp.profile.ProfileContextUsage
import com.dotobokuri.fleet.nativeapp.profile.ProfileJsonParser
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

/**
 * A7·A8 live context usage observer for the 1:1 conversation header.
 *
 * Reuses #3739's [ProfileContextUsage] calculation and tone thresholds without duplicating
 * `CommodoreToolsMenu`'s cards. Loads initial `run.context` from `/api/v1/commodore/state`
 * and updates live from `commodore` `op: "run"` events (and resets on `clear`).
 */
@Composable
internal fun rememberLiveCommodoreContext(
  session: ConsoleSessionHandle?,
  commodoreId: String,
  korean: Boolean,
): ProfileContextUsage? {
  var contextUsage by remember(session?.sessionKey, commodoreId) { mutableStateOf<ProfileContextUsage?>(null) }
  var refreshTick by remember(session?.sessionKey, commodoreId) { mutableIntStateOf(0) }

  DisposableEffect(session?.sessionKey, commodoreId) {
    val activeSession = session?.takeIf { it.isValid && it.accessGrade == ConsoleEntry.ACCESS_FULL }
    val detachHub = activeSession?.conversationEvents?.subscribe(commodoreId) { signal ->
      when (signal) {
        HubSignal.Ready -> refreshTick += 1
        is HubSignal.Event -> when (val ev = signal.event) {
          is CommodoreStreamEvent.RunChanged -> {
            if (ev.context != null) {
              contextUsage = ev.context
            } else if (ev.phase == CommodoreRunPhase.IDLE) {
              refreshTick += 1
            }
          }
          is CommodoreStreamEvent.Cleared -> contextUsage = null
          is CommodoreStreamEvent.StateUpdated -> if (ev.change == "clear") contextUsage = null
          else -> Unit
        }
        else -> Unit
      }
    }
    val detachInvalidate = activeSession?.onInvalidate { contextUsage = null }
    onDispose {
      detachHub?.invoke()
      detachInvalidate?.invoke()
    }
  }

  LaunchedEffect(session?.sessionKey, commodoreId, refreshTick) {
    val activeSession = session?.takeIf { it.isValid && it.accessGrade == ConsoleEntry.ACCESS_FULL } ?: return@LaunchedEffect
    try {
      val payload = JSONObject()
        .put("commodoreId", commodoreId)
        .put("language", if (korean) "ko" else "en")
        .toString()
        .toByteArray(Charsets.UTF_8)
      val res = activeSession.post(ConsoleRoute.COMMODORE_STATE, payload)
      if (res.status in 200..299 && activeSession.isValid) {
        val parsed = withContext(Dispatchers.Default) {
          ProfileJsonParser.parseCommodoreView(res.body).run.context
        }
        if (activeSession.isValid) contextUsage = parsed
      }
    } catch (e: CancellationException) {
      throw e
    } catch (_: Throwable) {
      // Keep last known usage on transient refresh failure.
    }
  }

  return contextUsage
}

/**
 * Compact single-line context `%` meter rendered inside the 1:1 header name capsule.
 * Omitted entirely when unmeasured (`!context.isMeasured`) to preserve horizontal space on 360~393dp screens.
 */
@Composable
internal fun CompactHeaderContextMeter(
  context: ProfileContextUsage?,
  palette: HomePalette,
  korean: Boolean,
  modifier: Modifier = Modifier,
) {
  if (context == null || !context.isMeasured) return
  val toneColor = when (context.tone) {
    ProfileContextTone.CRITICAL -> palette.statusError
    ProfileContextTone.WARNING -> palette.statusWaiting
    ProfileContextTone.NORMAL -> palette.secondaryText
  }
  val a11y = if (korean) "컨텍스트 사용량 ${context.percent}%" else "Context usage ${context.percent}%"
  Row(
    modifier = modifier
      .testTag("commodore-header-context-meter")
      .semantics(mergeDescendants = true) { contentDescription = a11y },
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    Box(
      modifier = Modifier
        .size(6.dp)
        .clip(CircleShape)
        .background(toneColor),
    )
    Text(
      text = "${context.percent}%",
      style = MaterialTheme.typography.labelSmall.copy(
        fontSize = 11.sp,
        fontWeight = FontWeight.SemiBold,
      ),
      color = toneColor,
      maxLines = 1,
      softWrap = false,
    )
  }
}
