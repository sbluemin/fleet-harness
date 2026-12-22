package com.dotobokuri.fleet.nativeapp.objectives

import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle

/** Related objectives share their parent's owner. A direct fetch can show an archived record, never grant writes. */
@Composable
internal fun RelatedObjectiveDialog(
  target: ObjectiveSelectionKey,
  transport: ConsoleSessionHandle,
  controller: ObjectivesBoardController?,
  commodoreName: String,
  theaterNames: Map<String, String>,
  strings: ObjectivesStrings,
  reducedMotion: Boolean,
  onTalk: (() -> Unit)?,
  onOpen: (String) -> Unit,
  onBack: () -> Unit,
) {
  Dialog(onDismissRequest = onBack, properties = DialogProperties(usePlatformDefaultWidth = false)) {
    key(transport.sessionKey, target) {
      val state = controller?.state?.collectAsState()?.value
      val resolution = when {
        !transport.isValid -> ObjectiveDetailResolution.Blocked(ObjectivesBlockReason.SESSION_INVALIDATED)
        state == null -> ObjectiveDetailResolution.Missing
        state.sessionKey != transport.sessionKey -> ObjectiveDetailResolution.Blocked(ObjectivesBlockReason.SESSION_INVALIDATED)
        else -> ObjectivesBoardController.resolveDetailFromState(state, target)
      }
      var tick by remember { mutableIntStateOf(0) }
      var fallback by remember(resolution) { mutableStateOf<ObjectiveDetailResolution>(ObjectiveDetailResolution.Loading) }
      LaunchedEffect(resolution, tick) {
        if (resolution != ObjectiveDetailResolution.Missing) return@LaunchedEffect
        fallback = ObjectiveDetailResolution.Loading
        fallback = when (val result = fetchDirectObjectiveFallback(transport, target)) {
          is DirectObjectiveFallbackResult.Archived -> ObjectiveDetailResolution.Found(result.objective)
          is DirectObjectiveFallbackResult.Unarchived -> {
            controller?.refresh()
            ObjectiveDetailResolution.Found(result.objective)
          }
          is DirectObjectiveFallbackResult.Blocked -> ObjectiveDetailResolution.Blocked(result.reason)
          is DirectObjectiveFallbackResult.Error -> ObjectiveDetailResolution.Error(result.cause)
          DirectObjectiveFallbackResult.Missing -> ObjectiveDetailResolution.Missing
          DirectObjectiveFallbackResult.Loading -> ObjectiveDetailResolution.Loading
        }
      }
      val live = (resolution as? ObjectiveDetailResolution.Found)?.objective
      val activity = rememberBoardActivity(transport, listOfNotNull(live), tick)
      val refresh: () -> Unit = {
        tick++
        controller?.refresh()
      }
      ObjectiveDetailScreen(
        resolution = if (resolution == ObjectiveDetailResolution.Missing) fallback else resolution,
        sessionKey = transport.sessionKey,
        commodoreName = commodoreName,
        theaterNames = theaterNames,
        strings = strings,
        reducedMotion = reducedMotion,
        listState = rememberLazyListState(),
        isRefreshing = (state as? ObjectivesBoardUiState.Content)?.isRefreshing == true,
        onBack = onBack,
        onRefresh = refresh,
        onRetry = refresh,
        session = if (live != null) transport else null,
        readSession = transport,
        boardController = controller,
        isMutating = controller?.isMutating?.collectAsState()?.value == true,
        busy = activity.any { it.sessionId == target.objectiveId && it.busy },
        onTalkToCommodore = onTalk,
        onOpenRelated = onOpen,
      )
    }
  }
}
