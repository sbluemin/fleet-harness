package com.dotobokuri.fleet.nativeapp.objectives

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

internal sealed interface RetroSource {
  data object Loading : RetroSource
  data object Missing : RetroSource
  data object Failed : RetroSource
  data class Found(
    val title: String,
    val archived: Boolean,
    val pairs: List<ObjectiveRetroPair>,
    val missing: Int,
    val executionMode: String? = null,
  ) : RetroSource
}

/** Refs index the original array, including any gaps. A later handoff must not silently replace the cited one. */
internal fun resolveRetroSource(
  target: ObjectiveSelectionKey,
  refs: List<RetrospectiveRef>,
  source: JSONObject,
): RetroSource {
  val id = source.opt("id") as? String ?: return RetroSource.Missing
  if (id == target.objectiveId || source.opt("commodoreId") != target.commodoreId ||
    !source.isNull("removed") || source.opt("recorded") == false || refs.any { it.sourceObjectiveId != id }
  ) return RetroSource.Missing
  val handoffs = buildList {
    source.optJSONObject("handoff")?.let { add(it) }
    source.optJSONArray("extensions")?.let { items ->
      for (i in items.length() - 1 downTo 0) items.optJSONObject(i)?.optJSONObject("previousHandoff")?.let { add(it) }
    }
    source.optJSONArray("actions")?.let { items ->
      for (i in items.length() - 1 downTo 0) {
        val action = items.optJSONObject(i) ?: continue
        if (action.opt("kind") == "hand-off") action.optJSONObject("handoff")?.let { add(it) }
      }
    }
  }
  val pairs = refs.mapNotNull { ref ->
    val handoff = handoffs.firstOrNull {
      it.opt("by") == "commander" && it.optLong("at", -1) == ref.handoffAt && it.optJSONObject("retrospective") != null
    }
    val entry = handoff?.optJSONObject("retrospective")?.optJSONArray("fellShort")?.optJSONObject(ref.index)
      ?: return@mapNotNull null
    val point = (entry.opt("point") as? String)?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
    ObjectiveRetroPair(point, (entry.opt("ifOnly") as? String).orEmpty())
  }
  val executionMode = (source.opt("executionMode") as? String)?.trim()?.takeIf { it.isNotEmpty() }
  return RetroSource.Found(
    title = source.optString("title", id),
    archived = source.optBoolean("archived"),
    pairs = pairs,
    missing = refs.size - pairs.size,
    executionMode = executionMode,
  )
}

@Composable
internal fun AppliedRetroSource(
  target: ObjectiveSelectionKey,
  refs: List<RetrospectiveRef>,
  session: ConsoleSessionHandle?,
  strings: ObjectivesStrings,
  refresh: Int,
  onOpen: (String) -> Unit,
) {
  val sourceId = refs.first().sourceObjectiveId
  val ko = strings.isKorean
  var retry by remember { mutableIntStateOf(0) }
  var state by remember(session, target, refs) { mutableStateOf<RetroSource>(RetroSource.Loading) }
  LaunchedEffect(session, target, refs, retry, refresh) {
    if (session == null || !session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL ||
      sourceId == target.objectiveId || !ObjectiveFilesContract.isValidIdentifier(sourceId)) {
      state = RetroSource.Missing
      return@LaunchedEffect
    }
    state = RetroSource.Loading
    state = try {
      val body = ObjectivesResponseParser.buildRefBody(sourceId, strings.languageCode)
      val response = session.post(ConsoleRoute.OBJECTIVE_GET, body)
      when {
        !session.isValid -> RetroSource.Missing
        response.status == 200 -> withContext(Dispatchers.Default) {
          resolveRetroSource(target, refs, JSONObject(response.body.decodeToString()).getJSONObject("objective"))
        }.also { resolved ->
          if (resolved is RetroSource.Found) {
            session.objectiveReferenceModes.update(sourceId, resolved.executionMode)
          }
        }
        response.status in 400..499 && response.status !in setOf(401, 408, 429) -> RetroSource.Missing
        else -> RetroSource.Failed
      }
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      RetroSource.Failed
    }
  }
  val missing = if (ko) "원본 회고를 찾을 수 없습니다." else "The original retrospective is unavailable."
  when (val result = state) {
    RetroSource.Loading -> Text(strings.loading)
    RetroSource.Missing -> Text(missing, color = MaterialTheme.colorScheme.onSurfaceVariant)
    RetroSource.Failed -> InlineErrorBanner(
      if (ko) "지난 회고를 불러오지 못했습니다." else "Couldn’t load the retrospective.", strings.retry,
    ) { retry++ }
    is RetroSource.Found -> Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
      SwarmTitleText(
        title = result.title,
        isSwarm = isSwarmExecutionMode(result.executionMode),
        modifier = Modifier.fillMaxWidth().clickable { onOpen(sourceId) }.padding(vertical = 8.dp),
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.primary,
        korean = ko,
      )
      if (result.archived) Surface(shape = MaterialTheme.shapes.small, color = MaterialTheme.colorScheme.surfaceVariant) {
        Text(if (ko) "보관됨" else "Archived", Modifier.padding(6.dp), style = MaterialTheme.typography.labelSmall)
      }
      result.pairs.forEach { pair ->
        Text(objectiveLinks(pair.point), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
        if (pair.aside.isNotBlank()) Text(objectiveLinks(pair.aside), style = MaterialTheme.typography.bodySmall)
      }
      if (result.missing > 0) Text(
        if (result.pairs.isEmpty()) missing else if (ko) "원본 항목 ${result.missing}개를 찾을 수 없습니다."
        else "${result.missing} original entries are unavailable.",
        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
  }
}
