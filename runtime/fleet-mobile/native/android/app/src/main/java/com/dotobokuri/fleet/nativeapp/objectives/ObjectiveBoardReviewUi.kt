package com.dotobokuri.fleet.nativeapp.objectives

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ChevronLeft
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import kotlinx.coroutines.delay

internal val ReviewCursorSaver = listSaver<ReviewCursor?, String>(
  save = { if (it == null) emptyList() else listOf(it.index.toString()) + it.keys },
  restore = { if (it.isEmpty()) null else ReviewCursor(it.drop(1), it.first().toInt()) },
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ReviewInbox(
  reviews: List<BoardReview>,
  search: String,
  today: String,
  names: Map<String, String>,
  strings: ObjectivesStrings,
  state: LazyListState,
  loaded: Boolean,
  refreshing: Boolean,
  refresh: () -> Unit,
  select: (Int) -> Unit,
  failed: Int,
  error: Throwable?,
) {
  val ko = strings.isKorean
  PullToRefreshBox(isRefreshing = refreshing, onRefresh = refresh, modifier = Modifier.fillMaxSize()) {
    LazyColumn(state = state, modifier = Modifier.fillMaxSize()) {
      if (failed > 0 || error != null) item {
        InlineErrorBanner(
          if (failed > 0) strings.partialFailureBanner(failed) else strings.describeError(error), strings.retry, refresh,
        )
      }
      if (!loaded || reviews.isEmpty()) item {
        Text(
          if (!loaded) strings.loading else if (ko) "검토할 항목이 없습니다." else "Nothing to review.",
          Modifier.padding(24.dp), color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
      itemsIndexed(reviews, key = { _, entry -> entry.key }) { index, entry ->
        val owner = names[entry.owner].orEmpty()
        val label = when (entry) {
          is BoardReview.Question -> if (ko) "질문" else "Question"
          is BoardReview.Objective -> with(entry.item) {
            val kind = livePersonHoldTargets.joinToString(" · ") { strings.personHoldTargetLabel(it) }
            val date = dueDate?.takeUnless { isDone }?.let {
              if (overdue(today)) (if (ko) "기한 지남 " else "Overdue ") + it else it
            }
            listOfNotNull(kind.ifEmpty { strings.columnLabel(boardColumn) }, date).joinToString(" · ")
          }
        }
        val title = when (entry) {
          is BoardReview.Question -> entry.ask.summary
          is BoardReview.Objective -> entry.item.title
        }
        val context = when (entry) {
          is BoardReview.Question -> entry.ask.objectiveTitle
          is BoardReview.Objective -> entry.item.primaryReviewReason
        }
        val titleIsSwarm = entry is BoardReview.Objective && entry.item.isSwarm
        val contextIsSwarm = if (entry is BoardReview.Question) {
          rememberObjectiveIsSwarm(entry.ask.objectiveId, explicitMode = entry.ask.executionMode)
        } else {
          false
        }
        Row(
          Modifier.fillMaxWidth().clickable(enabled = loaded) { select(index) }.padding(horizontal = 20.dp, vertical = 14.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
            Text(highlightBoardText("$label · $owner", search), style = MaterialTheme.typography.labelMedium,
              color = MaterialTheme.colorScheme.primary)
            SwarmTitleText(
              title = highlightBoardText(title, search),
              isSwarm = titleIsSwarm,
              style = MaterialTheme.typography.titleMedium,
              maxLines = if (entry is BoardReview.Question) 1 else 2,
              overflow = TextOverflow.Ellipsis,
              korean = ko,
            )
            if (!context.isNullOrBlank()) SwarmTitleText(
              title = highlightBoardText(context, search),
              isSwarm = contextIsSwarm,
              maxLines = 2,
              overflow = TextOverflow.Ellipsis,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              korean = ko,
            )
          }
          Icon(Icons.Outlined.ChevronRight, contentDescription = null)
        }
        HorizontalDivider(Modifier.padding(horizontal = 20.dp))
      }
    }
  }
}

internal enum class ReviewSubmission { IDLE, SENDING, FAILED, GONE }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BoardReviewScreen(
  cursor: ReviewCursor,
  reviews: List<BoardReview>,
  ready: Boolean,
  failedOwners: Set<String>,
  names: Map<String, String>,
  theaterNames: Map<String, String>,
  strings: ObjectivesStrings,
  session: ConsoleSessionHandle,
  controller: ObjectivesBoardController,
  reducedMotion: Boolean,
  isMutating: Boolean,
  activity: Map<String, AgentSessionSnapshot>,
  refresh: () -> Unit,
  onSelect: (ReviewCursor?) -> Unit,
  onTalk: ((String) -> Unit)?,
  modifier: Modifier,
) {
  val keys = remember(reviews) { reviews.map { it.key } }
  val live = reviews.firstOrNull { it.key == cursor.key }
  var previous by remember(cursor.key) { mutableStateOf(live) }
  var submission by remember(cursor.key) { mutableStateOf(ReviewSubmission.IDLE) }
  val pinned = submission == ReviewSubmission.SENDING || submission == ReviewSubmission.FAILED
  val current = if (pinned) previous ?: live else live
  fun select(key: String?) {
    val index = keys.indexOf(key)
    onSelect(if (index < 0) null else ReviewCursor(keys, index))
  }
  LaunchedEffect(cursor, reviews, ready, submission, failedOwners) {
    if (!ready || pinned) return@LaunchedEffect
    val old = previous
    val cleared = old is BoardReview.Objective && live is BoardReview.Objective && old.item.reviewClearedBy(live.item)
    if (live == null || cleared || submission == ReviewSubmission.GONE) {
      if (live == null && submission != ReviewSubmission.GONE && failedOwners.isNotEmpty() &&
        (old == null || old.owner in failedOwners)) return@LaunchedEffect
      select(cursor.resume(keys.toSet(), skipCurrent = true) ?: keys.firstOrNull { it != cursor.key })
    } else {
      previous = live
    }
  }
  val ko = strings.isKorean
  val index = keys.indexOf(cursor.key)
  val header: @Composable () -> Unit = {
    TopAppBar(
      navigationIcon = { TextButton(onClick = { onSelect(null) }) { Text(strings.toList) } },
      title = {
        Text(
          if (index >= 0) "${index + 1} / ${keys.size}" else strings.inboxTitle,
          style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis,
        )
      },
      actions = {
        val enabled = keys.size > 1 && ready && !pinned && index >= 0
        IconButton(enabled = enabled, onClick = { select(keys[(index + keys.size - 1) % keys.size]) }) {
          Icon(Icons.Outlined.ChevronLeft, if (ko) "이전" else "Previous")
        }
        IconButton(enabled = enabled, onClick = { select(keys[(index + 1) % keys.size]) }) {
          Icon(Icons.Outlined.ChevronRight, if (ko) "다음" else "Next")
        }
      },
    )
  }
  key(cursor.key) {
    if (current is BoardReview.Objective) {
      var guarded by remember { mutableStateOf(true) }
      LaunchedEffect(Unit) {
        withFrameNanos { }
        delay(500)
        guarded = false
      }
      Column(modifier.fillMaxSize()) {
        ObjectiveDetailScreen(
          resolution = ObjectiveDetailResolution.Found(current.item),
          sessionKey = session.sessionKey,
          commodoreName = names[current.owner].orEmpty(),
          theaterNames = theaterNames,
          strings = strings,
          reducedMotion = reducedMotion,
          listState = rememberLazyListState(),
          isRefreshing = false,
          onBack = { onSelect(null) },
          onRefresh = refresh,
          onRetry = refresh,
          session = session,
          boardController = controller,
          isMutating = guarded || isMutating || submission == ReviewSubmission.SENDING || submission == ReviewSubmission.GONE,
          activity = activity,
          onTalkToCommodore = onTalk?.let { { it(current.owner) } },
          reviewHeader = header,
          onSubmission = { submission = it },
        )
      }
    } else {
      Scaffold(modifier = modifier.fillMaxSize(), topBar = header) { padding ->
        Column(
          Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(20.dp),
          verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
          if (current is BoardReview.Question) {
            val ask = current.ask
            val askObjectiveSwarm = rememberObjectiveIsSwarm(ask.objectiveId, explicitMode = ask.executionMode)
            Text(names[current.owner].orEmpty(), color = MaterialTheme.colorScheme.primary)
            Text(ask.summary, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
            ask.objectiveTitle?.let {
              SwarmTitleText(
                title = it,
                isSwarm = askObjectiveSwarm,
                style = MaterialTheme.typography.titleSmall,
                korean = ko,
              )
            }
            if (ask.reason.isNotBlank() && ask.reason != ask.summary) Text(ask.reason)
            if (onTalk != null) Button(onClick = { onTalk(current.owner) }) { Text(strings.talkToOwner) }
          } else if (failedOwners.isNotEmpty()) {
            InlineErrorBanner(strings.partialFailureBanner(failedOwners.size), strings.retry, refresh)
          } else {
            Text(strings.loading)
          }
        }
      }
    }
  }
}
