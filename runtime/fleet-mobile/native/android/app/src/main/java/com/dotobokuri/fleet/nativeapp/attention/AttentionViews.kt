package com.dotobokuri.fleet.nativeapp.attention

import androidx.activity.compose.BackHandler
import androidx.compose.runtime.collectAsState
import com.dotobokuri.fleet.nativeapp.remote.BrowserExtendStatus
import com.dotobokuri.fleet.nativeapp.remote.ComputerStatus
import com.dotobokuri.fleet.nativeapp.remote.LocalRemoteActions
import com.dotobokuri.fleet.nativeapp.remote.browserExtendButtonLabel
import com.dotobokuri.fleet.nativeapp.remote.browserExtendFailureMessage
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.imePadding
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.automirrored.outlined.HelpOutline
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Menu
import androidx.compose.material.icons.rounded.CheckBox
import androidx.compose.material.icons.rounded.CheckBoxOutlineBlank
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.RadioButtonChecked
import androidx.compose.material.icons.rounded.RadioButtonUnchecked
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView

internal const val PHONE_SUMMARY_SECONDARY_LIMIT = 3
internal const val PHONE_SUMMARY_SEE_ALL_THRESHOLD = 5
internal const val SPLIT_SUMMARY_LIMIT = 5
private const val MAX_QUESTION_OPTIONS = 4
private const val MAX_QUESTION_TEXT_LENGTH = 150

internal enum class AttentionCardStatus {
  IDLE,
  SUBMITTING,
  READ_ONLY,
  LOCKED,
  EXPIRED,
  ENDED,
}

@Immutable
internal data class AttentionCardEntry(
  val selection: AttentionSelection,
  val status: AttentionCardStatus = AttentionCardStatus.IDLE,
  val targetLabel: String? = null,
  val proposerLabel: String? = null,
  val objectiveTitle: String? = null,
  val objectiveExecutionMode: String? = null,
  val requestedByLabels: Map<String, String> = emptyMap(),
  val errorMessage: String? = null,
  val transitionGuardActive: Boolean = false,
)

private val RAW_UUID_REGEX = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
private val RAW_KEY_PREFIXES = listOf("acct:", "account:", "session:", "console:", "usr:", "key:")

/**
 * Display-only guard: never render raw UUIDs or account/session keys to users,
 * and never alter routing or [AttentionSelection] using display labels.
 */
private fun sanitizeDisplayLabel(raw: String?): String? {
  val trimmed = raw?.trim().orEmpty()
  if (trimmed.isEmpty()) return null
  if (RAW_UUID_REGEX.matches(trimmed)) return null
  val lower = trimmed.lowercase()
  if (RAW_KEY_PREFIXES.any { lower.startsWith(it) }) return null
  return trimmed
}

@Immutable
internal data class AttentionBannerUiModel(
  val id: String,
  val title: String,
  val expiresAt: Long,
  val executionMode: String? = null,
  val objectiveId: String? = null,
)

@Immutable
internal data class AttentionPanelUiState(
  val isOpen: Boolean,
  val entries: List<AttentionCardEntry>,
  val readOnly: Boolean = false,
  val statusNotice: String? = null,
  val fromList: Boolean = false,
  val covered: Boolean = false,
  val browserRows: List<AttentionRow> = emptyList(),
)

// --- 1. Phone Home Summary (compact single entry card to avoid duplicating review objectives on Home) ---

@Composable
internal fun AttentionPhoneSummarySection(
  rows: List<AttentionRow>,
  counts: AttentionCountsSnapshot,
  onOpenRow: (AttentionRow) -> Unit,
  onSeeAll: () -> Unit,
  modifier: Modifier = Modifier,
  clock: () -> Long = { System.currentTimeMillis() },
  strings: AttentionStrings = rememberAttentionStrings(),
  palette: AttentionPalette = rememberAttentionPalette(),
) {
  if (rows.isEmpty()) return
  val hasTimed = counts.hasUrgent
  val now = rememberAttentionClockMillis(active = hasTimed, clock = clock)
  val topRow = rows.first()
  val isUrgent = topRow.expiresAt != null && attentionSecondsLeft(topRow.expiresAt, now) <= AttentionMotionSpecs.LOW_SECONDS
  val summary = if (topRow.detail.isBlank()) topRow.title else "${topRow.title} · ${topRow.detail}"
  val timeText = topRow.expiresAt?.let { formatRowTime(it, now, strings) }
  val badgeFg = when {
    isUrgent -> palette.urgentFg
    topRow.isReview -> palette.reviewFg
    else -> palette.awaitingFg
  }
  val badgeBg = when {
    isUrgent -> palette.urgentBg
    topRow.isReview -> palette.reviewBg
    else -> palette.awaitingBg
  }
  val avatarLooks = LocalAttentionUiBridge.current?.avatarLooks.orEmpty()
  val openTarget = if (counts.total == 1) ({ onOpenRow(topRow) }) else onSeeAll
  val actionAria = if (counts.total == 1) destinationActionAria(topRow.destination, strings) else strings.seeAll

  Surface(
    shape = RoundedCornerShape(16.dp),
    color = palette.cardSurface,
    border = BorderStroke(1.dp, if (isUrgent) palette.urgentFg.copy(alpha = 0.45f) else palette.hairline),
    modifier = modifier
      .fillMaxWidth()
      .clip(RoundedCornerShape(16.dp))
      .clickable(role = Role.Button, onClick = openTarget)
      .semantics(mergeDescendants = true) {
        contentDescription = "${strings.sectionTitle} ${counts.total}. $summary. ${timeText?.let { "$it. " }.orEmpty()}$actionAria"
      },
  ) {
    BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
      val badgeLabel = topRow.badgeLabel?.takeIf { it.isNotBlank() }
      val showInlineBadge = badgeLabel != null && maxWidth >= 420.dp && timeText == null
      val displaySummary = if (badgeLabel != null && !showInlineBadge) "$badgeLabel · $summary" else summary
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .heightIn(min = 64.dp)
          .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        val ownerId = topRow.ownerId
        if (!ownerId.isNullOrBlank()) {
          MongleAvatarView(
            commodoreId = ownerId,
            avatarLooks = avatarLooks,
            runPhase = null,
            runStep = null,
            fallbackInitial = topRow.ownerName?.firstOrNull()?.uppercaseChar()?.toString() ?: "F",
            size = 34.dp,
          )
        } else {
          Box(
            modifier = Modifier
              .size(34.dp)
              .clip(CircleShape)
              .background(badgeBg),
            contentAlignment = Alignment.Center,
          ) {
            Icon(
              imageVector = destinationIcon(topRow.destination),
              contentDescription = null,
              tint = badgeFg,
              modifier = Modifier.size(18.dp),
            )
          }
        }

        Column(
          modifier = Modifier.weight(1f),
          verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
          Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            Text(
              text = strings.sectionTitle,
              color = palette.primaryText,
              fontSize = 14.sp,
              fontWeight = FontWeight.SemiBold,
              maxLines = 1,
            )
            AttentionCountBadge(
              count = counts.total,
              urgent = hasTimed,
              strings = strings,
              palette = palette,
            )
            if (showInlineBadge) {
              Surface(
                shape = RoundedCornerShape(6.dp),
                color = badgeBg,
              ) {
                Text(
                  text = badgeLabel,
                  color = badgeFg,
                  fontSize = 11.sp,
                  fontWeight = FontWeight.SemiBold,
                  maxLines = 1,
                  softWrap = false,
                  modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                )
              }
            }
          }
          val topObjectiveSwarm = if (topRow.objectiveId != null || topRow.executionMode != null) {
            com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
              objectiveId = topRow.objectiveId,
              explicitMode = topRow.executionMode,
            )
          } else false
          com.dotobokuri.fleet.nativeapp.objectives.SwarmInlineSegmentText(
            fullText = displaySummary,
            needle = topRow.objectiveTitle ?: topRow.title,
            isSwarm = topObjectiveSwarm,
            color = palette.secondaryText,
            style = androidx.compose.ui.text.TextStyle(fontSize = 13.sp),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            korean = strings.isKorean,
          )
        }

        if (timeText != null) {
          Text(
            text = timeText,
            color = if (isUrgent) palette.urgentFg else palette.awaitingFg,
            fontSize = 12.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            softWrap = false,
          )
        }
        Icon(
          imageVector = Icons.Rounded.ChevronRight,
          contentDescription = null,
          tint = palette.mutedText,
          modifier = Modifier.size(18.dp),
        )
      }
    }
  }
}

// --- 2. Split Home Summary (up to 5 rows) ---

@Composable
internal fun AttentionSplitSummarySection(
  rows: List<AttentionRow>,
  counts: AttentionCountsSnapshot,
  onOpenRow: (AttentionRow) -> Unit,
  onSeeAll: () -> Unit,
  modifier: Modifier = Modifier,
  clock: () -> Long = { System.currentTimeMillis() },
  strings: AttentionStrings = rememberAttentionStrings(),
  palette: AttentionPalette = rememberAttentionPalette(),
) {
  val hasTimed = counts.hasUrgent
  val now = rememberAttentionClockMillis(active = hasTimed, clock = clock)
  val visibleRows = remember(rows) { rows.take(SPLIT_SUMMARY_LIMIT) }

  Column(
    modifier = modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 4.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.SpaceBetween,
    ) {
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Text(
          text = strings.sectionTitle,
          color = palette.primaryText,
          fontSize = 15.sp,
          fontWeight = FontWeight.SemiBold,
          modifier = Modifier.semantics { heading() },
        )
        AttentionCountBadge(
          count = counts.total,
          urgent = hasTimed,
          strings = strings,
          palette = palette,
        )
      }

      if (counts.total > SPLIT_SUMMARY_LIMIT) {
        TextButton(
          onClick = onSeeAll,
          contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
          modifier = Modifier.heightIn(min = 48.dp),
        ) {
          Text(
            text = strings.seeAll,
            color = palette.primaryText,
            fontSize = 13.sp,
            fontWeight = FontWeight.Medium,
          )
          Icon(
            imageVector = Icons.Rounded.ChevronRight,
            contentDescription = null,
            tint = palette.mutedText,
            modifier = Modifier.size(16.dp),
          )
        }
      }
    }

    if (visibleRows.isEmpty()) {
      Text(
        text = strings.emptyList,
        color = palette.mutedText,
        fontSize = 14.sp,
        modifier = Modifier.padding(horizontal = 4.dp, vertical = 8.dp),
      )
    } else {
      Surface(
        shape = RoundedCornerShape(16.dp),
        color = palette.cardSurface,
        border = BorderStroke(1.dp, palette.hairline),
        modifier = Modifier.fillMaxWidth(),
      ) {
        Column(modifier = Modifier.fillMaxWidth()) {
          visibleRows.forEachIndexed { index, row ->
            AttentionListRowItem(
              row = row,
              nowMillis = now,
              onClick = { onOpenRow(row) },
              strings = strings,
              palette = palette,
            )
            if (index < visibleRows.lastIndex) {
              HorizontalDivider(color = palette.hairline, thickness = 1.dp)
            }
          }
        }
      }
    }
  }
}

// --- 3. Full Attention List Screen (Phone pushed or Split embedded right pane) ---

@Composable
internal fun AttentionFullScreen(
  rows: List<AttentionRow>,
  counts: AttentionCountsSnapshot,
  onOpenRow: (AttentionRow) -> Unit,
  onBack: () -> Unit,
  modifier: Modifier = Modifier,
  embedded: Boolean = false,
  onOpenMenu: (() -> Unit)? = null,
  clock: () -> Long = { System.currentTimeMillis() },
  strings: AttentionStrings = rememberAttentionStrings(),
  palette: AttentionPalette = rememberAttentionPalette(),
) {
  BackHandler(enabled = !embedded) { onBack() }

  val hasTimed = counts.hasUrgent
  val now = rememberAttentionClockMillis(active = hasTimed, clock = clock)

  Column(
    modifier = modifier
      .fillMaxSize()
      .background(palette.canvas)
      .statusBarsPadding()
      .navigationBarsPadding(),
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .heightIn(min = 56.dp)
        .padding(horizontal = 8.dp, vertical = 6.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      if (!embedded) {
        IconButton(onClick = onBack, modifier = Modifier.size(48.dp)) {
          Icon(
            imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
            contentDescription = strings.backContentDescription,
            tint = palette.primaryText,
          )
        }
      } else if (onOpenMenu != null) {
        IconButton(onClick = onOpenMenu, modifier = Modifier.size(48.dp)) {
          Icon(
            imageVector = Icons.Outlined.Menu,
            contentDescription = strings.menuContentDescription,
            tint = palette.primaryText,
          )
        }
      } else {
        Spacer(modifier = Modifier.width(12.dp))
      }

      Row(
        modifier = Modifier
          .weight(1f)
          .padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Text(
          text = strings.sectionTitle,
          color = palette.primaryText,
          fontSize = 18.sp,
          fontWeight = FontWeight.SemiBold,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.semantics { heading() },
        )
        AttentionCountBadge(
          count = counts.total,
          urgent = hasTimed,
          strings = strings,
          palette = palette,
        )
      }
    }

    ComputerStatus()
    HorizontalDivider(color = palette.hairline, thickness = 1.dp)

    if (rows.isEmpty()) {
      Box(
        modifier = Modifier
          .fillMaxSize()
          .padding(24.dp),
        contentAlignment = Alignment.Center,
      ) {
        Text(
          text = strings.emptyList,
          color = palette.mutedText,
          fontSize = 15.sp,
        )
      }
    } else {
      LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        item(key = "attention-group") {
          Surface(
            shape = RoundedCornerShape(16.dp),
            color = palette.cardSurface,
            border = BorderStroke(1.dp, palette.hairline),
            modifier = Modifier.fillMaxWidth(),
          ) {
            Column(modifier = Modifier.fillMaxWidth()) {
              rows.forEachIndexed { index, row ->
                AttentionListRowItem(
                  row = row,
                  nowMillis = now,
                  onClick = { onOpenRow(row) },
                  strings = strings,
                  palette = palette,
                )
                if (index < rows.lastIndex) {
                  HorizontalDivider(color = palette.hairline, thickness = 1.dp)
                }
              }
            }
          }
        }
        val showApprovalOrderNote = rows.any { it.destination == AttentionDestination.Approvals && !it.browserHandoff }
        if (showApprovalOrderNote) {
          item(key = "attention-note") {
            Text(
              text = strings.listNote,
              color = palette.mutedText,
              fontSize = 13.sp,
              lineHeight = 18.sp,
              modifier = Modifier.padding(horizontal = 4.dp),
            )
          }
        }
      }
    }
  }
}

@Composable
private fun AttentionListRowItem(
  row: AttentionRow,
  nowMillis: Long,
  onClick: () -> Unit,
  strings: AttentionStrings,
  palette: AttentionPalette,
) {
  if (row.browserHandoff) {
    BrowserHandoffCard(row, nowMillis, strings, palette)
    return
  }
  val detailText = formatRowDetail(row, nowMillis, strings)
  val isUrgent = row.expiresAt != null && attentionSecondsLeft(row.expiresAt, nowMillis) <= AttentionMotionSpecs.LOW_SECONDS
  val accentBg = when {
    isUrgent -> palette.urgentBg
    row.isReview -> palette.reviewBg
    else -> palette.awaitingBg
  }
  val accentFg = when {
    isUrgent -> palette.urgentFg
    row.isReview -> palette.reviewFg
    else -> palette.awaitingFg
  }
  val actionAria = destinationActionAria(row.destination, strings)
  val avatarLooks = LocalAttentionUiBridge.current?.avatarLooks.orEmpty()

  Row(
    modifier = Modifier
      .fillMaxWidth()
      .heightIn(min = 64.dp)
      .clickable(role = Role.Button, onClick = onClick)
      .padding(horizontal = 14.dp, vertical = 12.dp)
      .semantics(mergeDescendants = true) {
        val kindPart = row.badgeLabel?.takeIf { it.isNotBlank() }?.let { "$it. " }.orEmpty()
        contentDescription = "$kindPart${row.title}. $detailText. $actionAria"
      },
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    val ownerId = row.ownerId
    if (!ownerId.isNullOrBlank()) {
      MongleAvatarView(
        commodoreId = ownerId,
        avatarLooks = avatarLooks,
        runPhase = null,
        runStep = null,
        fallbackInitial = row.ownerName?.firstOrNull()?.uppercaseChar()?.toString() ?: "F",
        size = 34.dp,
      )
    } else {
      Box(
        modifier = Modifier
          .size(34.dp)
          .clip(CircleShape)
          .background(accentBg),
        contentAlignment = Alignment.Center,
      ) {
        Icon(
          imageVector = destinationIcon(row.destination),
          contentDescription = null,
          tint = accentFg,
          modifier = Modifier.size(18.dp),
        )
      }
    }

    Column(
      modifier = Modifier.weight(1f),
      verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        row.badgeLabel?.takeIf { it.isNotBlank() }?.let { label ->
          Surface(
            shape = RoundedCornerShape(6.dp),
            color = accentBg,
          ) {
            Text(
              text = label,
              color = accentFg,
              fontSize = 11.sp,
              fontWeight = FontWeight.SemiBold,
              maxLines = 1,
              modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
            )
          }
        }
        row.ownerName?.takeIf { it.isNotBlank() && !row.title.startsWith(it) }?.let { owner ->
          Text(
            text = owner,
            color = palette.mutedText,
            fontSize = 12.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
      val rowObjectiveSwarm = if (row.objectiveId != null || row.executionMode != null) {
        com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
          objectiveId = row.objectiveId,
          explicitMode = row.executionMode,
        )
      } else false
      com.dotobokuri.fleet.nativeapp.objectives.SwarmInlineSegmentText(
        fullText = row.title,
        needle = row.objectiveTitle ?: row.title,
        isSwarm = rowObjectiveSwarm,
        color = palette.primaryText,
        style = androidx.compose.ui.text.TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
        korean = strings.isKorean,
      )
      Text(
        text = detailText,
        color = if (isUrgent) accentFg else palette.secondaryText,
        fontSize = 13.sp,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
      )
    }

    Icon(
      imageVector = Icons.Rounded.ChevronRight,
      contentDescription = null,
      tint = palette.mutedText,
      modifier = Modifier.size(18.dp),
    )
  }
}

@Composable
internal fun BrowserHandoffCard(
  row: AttentionRow,
  now: Long,
  strings: AttentionStrings,
  palette: AttentionPalette,
  actions: @Composable () -> Unit = {},
) {
  val low = row.expiresAt?.let { attentionSecondsLeft(it, now) <= AttentionMotionSpecs.LOW_SECONDS } == true
  val remoteActions = LocalRemoteActions.current
  val spaceId = row.browserSpaceId
  val expiresAt = row.expiresAt
  val extendStates = remoteActions?.extendStates?.collectAsState()?.value.orEmpty()
  val extendStatus = spaceId?.let { extendStates[it] }
  val isExtending = extendStatus == BrowserExtendStatus.EXTENDING
  val extendFailed = extendStatus == BrowserExtendStatus.FAILED

  Surface(shape = RoundedCornerShape(16.dp), color = palette.cardSurface) {
    Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(row.badgeLabel.orEmpty(), Modifier.weight(1f), color = palette.awaitingFg,
          fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        row.expiresAt?.let {
          Text(formatRowTime(it, now, strings), color = if (low) palette.urgentFg else palette.primaryText,
            fontSize = 14.sp, fontWeight = FontWeight.Bold)
        }
      }
      row.ownerName?.let { Text(it, color = palette.primaryText, fontWeight = FontWeight.SemiBold) }
      Text(row.title, color = palette.primaryText, fontSize = 15.sp)
      if (row.detail.isNotBlank()) {
        Text((if (strings.isKorean) "탭 · " else "Tab · ") + row.detail, color = palette.secondaryText,
          fontSize = 13.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
      }
      Text(if (strings.isKorean) "컴퓨터에서 처리해 주세요" else "Handle on your computer",
        color = palette.mutedText, fontSize = 13.sp)
      if (remoteActions != null && spaceId != null && expiresAt != null) {
        Row(
          modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          OutlinedButton(
            onClick = { remoteActions.extendBrowserHandoff(spaceId, expiresAt) },
            enabled = !isExtending,
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
            modifier = Modifier.defaultMinSize(minHeight = 36.dp),
          ) {
            if (isExtending) {
              CircularProgressIndicator(
                modifier = Modifier.size(14.dp),
                strokeWidth = 2.dp,
              )
              Spacer(Modifier.width(6.dp))
            }
            Text(
              text = browserExtendButtonLabel(strings.isKorean),
              fontSize = 13.sp,
              fontWeight = FontWeight.SemiBold,
            )
          }
          if (extendFailed) {
            Text(
              text = browserExtendFailureMessage(strings.isKorean),
              color = palette.urgentFg,
              fontSize = 12.sp,
              fontWeight = FontWeight.Medium,
            )
          }
        }
      }
      actions()
    }
  }
}

private fun formatRowDetail(
  row: AttentionRow,
  nowMillis: Long,
  strings: AttentionStrings,
): String {
  val expiresAt = row.expiresAt ?: return row.detail
  val timeText = formatRowTime(expiresAt, nowMillis, strings)
  return if (row.detail.isBlank()) timeText else "${row.detail} · $timeText"
}

private fun formatRowTime(expiresAt: Long, nowMillis: Long, strings: AttentionStrings): String {
  val remaining = expiresAt - nowMillis
  return if (remaining <= 0L) {
    strings.expiredLabel
  } else {
    strings.remainingTime(formatAttentionRemaining(remaining))
  }
}

// --- 4. 6-Second Request Banner (visibility/6s decision owned by Feed; view owns tick, animation, open, dismiss) ---

@Composable
internal fun AttentionRequestBanner(
  banner: AttentionBannerUiModel?,
  onOpen: () -> Unit,
  onDismiss: () -> Unit,
  modifier: Modifier = Modifier,
  clock: () -> Long = { System.currentTimeMillis() },
  reducedMotion: Boolean = rememberAttentionReducedMotion(),
  strings: AttentionStrings = rememberAttentionStrings(),
  palette: AttentionPalette = rememberAttentionPalette(),
) {
  var lastBanner by remember { mutableStateOf(banner) }
  if (banner != null) lastBanner = banner

  val visible = banner != null
  val now = rememberAttentionClockMillis(active = visible, clock = clock)

  val enter = if (reducedMotion) {
    fadeIn(animationSpec = tween(AttentionMotionSpecs.REDUCED_FADE_MS))
  } else {
    slideInVertically(
      animationSpec = tween(AttentionMotionSpecs.BANNER_ENTER_MS, easing = AttentionMotionSpecs.EaseOut),
      initialOffsetY = { -it },
    ) + fadeIn(animationSpec = tween(AttentionMotionSpecs.BANNER_ENTER_MS, easing = AttentionMotionSpecs.EaseOut))
  }
  val exit = if (reducedMotion) {
    fadeOut(animationSpec = tween(AttentionMotionSpecs.REDUCED_FADE_MS))
  } else {
    slideOutVertically(
      animationSpec = tween(AttentionMotionSpecs.BANNER_EXIT_MS, easing = AttentionMotionSpecs.EaseOut),
      targetOffsetY = { -it },
    ) + fadeOut(animationSpec = tween(AttentionMotionSpecs.BANNER_EXIT_MS, easing = AttentionMotionSpecs.EaseOut))
  }

  AnimatedVisibility(
    visible = visible,
    enter = enter,
    exit = exit,
    modifier = modifier
      .fillMaxWidth()
      .statusBarsPadding()
      .padding(horizontal = 12.dp, vertical = 8.dp),
  ) {
    val active = banner ?: lastBanner ?: return@AnimatedVisibility
    val secondsLeft = attentionSecondsLeft(active.expiresAt, now)
    val low = secondsLeft <= AttentionMotionSpecs.LOW_SECONDS
    val timeCopy = if (secondsLeft <= 0) {
      strings.expiredLabel
    } else {
      strings.bannerComputer(formatAttentionRemaining(active.expiresAt - now))
    }

    Surface(
      shape = RoundedCornerShape(18.dp),
      color = palette.elevatedSurface,
      border = BorderStroke(1.dp, if (low) palette.urgentFg.copy(alpha = 0.6f) else palette.hairlineStrong),
      shadowElevation = 8.dp,
      modifier = Modifier
        .fillMaxWidth()
        .widthIn(max = 520.dp)
        .semantics { liveRegion = LiveRegionMode.Polite },
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(start = 12.dp, top = 10.dp, bottom = 10.dp, end = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        Box(
          modifier = Modifier
            .size(34.dp)
            .clip(CircleShape)
            .background(if (low) palette.urgentBg else palette.awaitingBg),
          contentAlignment = Alignment.Center,
        ) {
          Icon(
            imageVector = Icons.Outlined.Computer,
            contentDescription = null,
            tint = if (low) palette.urgentFg else palette.awaitingFg,
            modifier = Modifier.size(18.dp),
          )
        }

        Column(
          modifier = Modifier.weight(1f),
          verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
          val bannerIsSwarm = com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
            objectiveId = active.objectiveId,
            explicitMode = active.executionMode,
          )
          com.dotobokuri.fleet.nativeapp.objectives.SwarmInlineSegmentText(
            fullText = strings.bannerTitle(active.title),
            needle = active.title,
            isSwarm = bannerIsSwarm && active.title.isNotBlank(),
            color = palette.primaryText,
            style = androidx.compose.ui.text.TextStyle(fontSize = 14.sp, fontWeight = FontWeight.SemiBold),
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            korean = strings.isKorean,
          )
          Text(
            text = timeCopy,
            color = if (low) palette.urgentFg else palette.awaitingFg,
            fontSize = 12.sp,
            fontWeight = FontWeight.Medium,
          )
        }

        Button(
          onClick = onOpen,
          colors = ButtonDefaults.buttonColors(
            containerColor = palette.primaryActionBg,
            contentColor = palette.primaryActionFg,
          ),
          contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
          modifier = Modifier.heightIn(min = 40.dp),
        ) {
          Text(
            text = strings.bannerOpen,
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold,
          )
        }

        IconButton(
          onClick = onDismiss,
          modifier = Modifier.size(40.dp),
        ) {
          Icon(
            imageVector = Icons.Outlined.Close,
            contentDescription = strings.bannerDismissAria,
            tint = palette.mutedText,
            modifier = Modifier.size(18.dp),
          )
        }
      }
    }
  }
}

// --- 5. Approval Panel (preserves underlying screen, keeps empty state, restores focus on close) ---

@Composable
internal fun AttentionApprovalPanel(
  state: AttentionPanelUiState,
  onClose: () -> Unit,
  onDecide: (AttentionSelection, AttentionDecision) -> Unit,
  modifier: Modifier = Modifier,
  clock: () -> Long = { System.currentTimeMillis() },
  reducedMotion: Boolean = rememberAttentionReducedMotion(),
  strings: AttentionStrings = rememberAttentionStrings(),
  palette: AttentionPalette = rememberAttentionPalette(),
) {
  BackHandler(enabled = state.isOpen && !state.covered) { onClose() }

  val hasTimed = remember(state.entries, state.browserRows) {
    state.browserRows.any { it.expiresAt != null } || state.entries.any { it.selection.request.payload is AttentionRequest.Payload.Computer }
  }
  val now = rememberAttentionClockMillis(active = state.isOpen && hasTimed, clock = clock)

  val enter = if (reducedMotion) {
    fadeIn(animationSpec = tween(AttentionMotionSpecs.REDUCED_FADE_MS))
  } else {
    fadeIn(animationSpec = tween(AttentionMotionSpecs.PANEL_ENTER_MS, easing = AttentionMotionSpecs.EaseOut)) +
      slideInVertically(
        animationSpec = tween(AttentionMotionSpecs.PANEL_ENTER_MS, easing = AttentionMotionSpecs.EaseOut),
        initialOffsetY = { it / 8 },
      )
  }
  val exit = if (reducedMotion) {
    fadeOut(animationSpec = tween(AttentionMotionSpecs.REDUCED_FADE_MS))
  } else {
    fadeOut(animationSpec = tween(AttentionMotionSpecs.PANEL_EXIT_MS, easing = AttentionMotionSpecs.EaseOut)) +
      slideOutVertically(
        animationSpec = tween(AttentionMotionSpecs.PANEL_EXIT_MS, easing = AttentionMotionSpecs.EaseOut),
        targetOffsetY = { it / 10 },
      )
  }

  AnimatedVisibility(
    visible = state.isOpen,
    enter = enter,
    exit = exit,
    modifier = modifier.fillMaxSize(),
  ) {
    val focus = remember { FocusRequester() }
    LaunchedEffect(state.isOpen, state.covered) { if (state.isOpen && !state.covered) focus.requestFocus() }
    val question = state.entries.singleOrNull()?.takeIf { it.selection.request.kind == AttentionRequest.Kind.ASK }
    val selections = remember(state.entries) { state.entries.map { it.selection } }
    val locked = rememberTransitionGuard(Triple(selections, state.covered, state.browserRows)) || !state.isOpen || state.covered
    val computerById = state.entries.filter { it.selection.request.payload is AttentionRequest.Payload.Computer }
      .associateBy { it.selection.request.rowId }
    val browserById = state.browserRows.associateBy { it.id }
    val orderedIds = (computerById.keys + browserById.keys).sortedBy { id ->
      (computerById[id]?.selection?.request?.payload as? AttentionRequest.Payload.Computer)?.expiresAt
        ?: browserById[id]?.expiresAt ?: Long.MAX_VALUE
    }
    val descriptionEntries = remember(state.entries) {
      state.entries.filter { it.selection.request.payload is AttentionRequest.Payload.Description }
    }

    Box(
      modifier = Modifier
        .fillMaxSize()
        .background(palette.scrim)
        .onPreviewKeyEvent {
          if (!state.covered && it.key == Key.Escape && it.type == KeyEventType.KeyDown) {
            onClose()
            true
          } else false
        }
        .focusRequester(focus)
        .focusable()
        .clickable(
          interactionSource = remember { MutableInteractionSource() },
          indication = null,
          onClick = {},
        )
        .statusBarsPadding()
        .navigationBarsPadding()
        .imePadding()
        .padding(horizontal = 12.dp, vertical = 16.dp),
      contentAlignment = Alignment.BottomCenter,
    ) {
      Surface(
        shape = RoundedCornerShape(22.dp),
        color = palette.canvas,
        border = BorderStroke(1.dp, palette.hairlineStrong),
        shadowElevation = 12.dp,
        modifier = Modifier
          .fillMaxWidth()
          .widthIn(max = 520.dp)
          .heightIn(max = 680.dp),
      ) {
        Column(modifier = Modifier.fillMaxWidth()) {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .padding(start = 18.dp, top = 12.dp, bottom = 10.dp, end = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Column(modifier = Modifier.weight(1f)) {
              Text(
                text = if (question != null) question.targetLabel ?: strings.askTitle else strings.panelTitle,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                color = palette.primaryText,
                fontSize = 18.sp,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.semantics { heading() },
              )
              if (!state.fromList && (state.entries.isNotEmpty() || state.browserRows.isNotEmpty())) {
                Text(
                  text = strings.panelHeadCount(state.entries.size + state.browserRows.size),
                  color = palette.mutedText,
                  fontSize = 13.sp,
                )
              }
            }
            if (state.fromList) {
              TextButton(onClick = onClose) { Text(strings.backToList) }
            }
            IconButton(
              onClick = onClose,
              modifier = Modifier.size(48.dp),
            ) {
              Icon(
                imageVector = Icons.Outlined.Close,
                contentDescription = strings.panelCloseAria,
                tint = palette.primaryText,
              )
            }
          }

          HorizontalDivider(color = palette.hairline, thickness = 1.dp)

          if (state.readOnly) {
            AttentionNoticeStrip(
              text = strings.readOnlyNotice,
              urgent = false,
              palette = palette,
              modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
            )
          }

          if (!state.statusNotice.isNullOrBlank()) {
            AttentionNoticeStrip(
              text = state.statusNotice,
              urgent = false,
              palette = palette,
              modifier = Modifier
                .padding(horizontal = 16.dp, vertical = 6.dp)
                .semantics { liveRegion = LiveRegionMode.Polite },
            )
          }

          if (question != null) {
            LazyColumn(modifier = Modifier.fillMaxWidth(), contentPadding = PaddingValues(12.dp)) {
              item(key = question.selection.request.id) {
                AttentionQuestionCard(
                  selection = question.selection,
                  onDecide = onDecide,
                  status = question.status,
                  errorMessage = question.errorMessage,
                  readOnly = state.readOnly,
                  objectiveTitle = question.objectiveTitle,
                  objectiveExecutionMode = question.objectiveExecutionMode,
                  transitionGuardActive = locked,
                )
              }
            }
          } else if (orderedIds.isEmpty() && descriptionEntries.isEmpty()) {
            Column(
              modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 24.dp, vertical = 40.dp),
              horizontalAlignment = Alignment.CenterHorizontally,
              verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
              Text(
                text = strings.panelEmptyTitle,
                color = palette.primaryText,
                fontSize = 16.sp,
                fontWeight = FontWeight.SemiBold,
              )
              Text(
                text = strings.panelEmptyBody,
                color = palette.mutedText,
                fontSize = 14.sp,
              )
            }
          } else {
            LazyColumn(
              modifier = Modifier.fillMaxWidth(),
              contentPadding = PaddingValues(16.dp),
              verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
              if (orderedIds.isNotEmpty()) {
                if (state.browserRows.isEmpty()) item(key = "group-now-header") {
                  AttentionGroupHeader(
                    title = strings.groupNow,
                    note = strings.groupNowNote,
                    palette = palette,
                  )
                }
                items(
                  items = orderedIds,
                  key = { id -> computerById[id]?.let { "${id}:${it.selection.scope.sessionKey}:${it.selection.revision}" } ?: id },
                ) { id ->
                  val entry = computerById[id]
                  if (entry == null) {
                    BrowserHandoffCard(browserById.getValue(id), now, strings, palette)
                  } else AttentionComputerCard(
                    entry = entry.copy(transitionGuardActive = locked),
                    panelReadOnly = state.readOnly,
                    nowMillis = now,
                    onDecide = onDecide,
                    strings = strings,
                    palette = palette,
                  )
                }
              }

              if (descriptionEntries.isNotEmpty()) {
                item(key = "group-waiting-header") {
                  AttentionGroupHeader(
                    title = strings.groupWaiting,
                    note = strings.groupWaitingNote,
                    palette = palette,
                  )
                }
                items(
                  items = descriptionEntries,
                  key = { entry ->
                    "desc:${entry.selection.scope.consoleId}:${entry.selection.scope.sessionKey}:${entry.selection.request.id}:${entry.selection.revision}"
                  },
                ) { entry ->
                  AttentionDescriptionCard(
                    entry = entry.copy(transitionGuardActive = locked),
                    panelReadOnly = state.readOnly,
                    nowMillis = now,
                    onDecide = onDecide,
                    strings = strings,
                    palette = palette,
                  )
                }
              }
            }
          }
        }
      }
    }
  }
}

@Composable
private fun AttentionGroupHeader(
  title: String,
  note: String,
  palette: AttentionPalette,
) {
  Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
    Text(
      text = title,
      color = palette.primaryText,
      fontSize = 14.sp,
      fontWeight = FontWeight.SemiBold,
      modifier = Modifier.semantics { heading() },
    )
    Text(
      text = note,
      color = palette.mutedText,
      fontSize = 12.sp,
    )
  }
}

// --- 5a. Computer Use Request Card ---

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun AttentionComputerCard(
  entry: AttentionCardEntry,
  panelReadOnly: Boolean,
  nowMillis: Long,
  onDecide: (AttentionSelection, AttentionDecision) -> Unit,
  modifier: Modifier = Modifier,
  strings: AttentionStrings = rememberAttentionStrings(),
  palette: AttentionPalette = rememberAttentionPalette(),
) {
  // Capture the exact rendered selection; never rebind by request ID on click.
  // key(renderedSelection) cancels any in-flight pointer gesture if selection/content/revision changes mid-press.
  val renderedSelection = entry.selection
  val payload = renderedSelection.request.payload as? AttentionRequest.Payload.Computer ?: return

  key(renderedSelection) {
    val secondsLeft = attentionSecondsLeft(payload.expiresAt, nowMillis)
    val isExpired = payload.expiresAt <= nowMillis || entry.status == AttentionCardStatus.EXPIRED
    val isLow = secondsLeft <= AttentionMotionSpecs.LOW_SECONDS
    val effectiveReadOnly = panelReadOnly || entry.status == AttentionCardStatus.READ_ONLY
    val isLockedOrBusy = entry.transitionGuardActive || entry.status == AttentionCardStatus.LOCKED ||
      entry.status == AttentionCardStatus.SUBMITTING ||
      entry.status == AttentionCardStatus.ENDED

    val objectiveLabel = sanitizeDisplayLabel(entry.objectiveTitle)
    val resolvedRequesters = payload.requestedBy.mapNotNull { id ->
      sanitizeDisplayLabel(entry.requestedByLabels[id])
    }
    val allRequestersResolved = payload.requestedBy.isNotEmpty() &&
      resolvedRequesters.size == payload.requestedBy.size
    val isTargetUnresolved = objectiveLabel == null || !allRequestersResolved

    val canAlways = !effectiveReadOnly && !isLockedOrBusy && !isExpired && !isTargetUnresolved &&
      renderedSelection.request.accepts(AttentionDecision.Always, nowMillis)
    val canDecline = !effectiveReadOnly && !isLockedOrBusy && !isExpired && !isTargetUnresolved &&
      renderedSelection.request.accepts(AttentionDecision.Declined, nowMillis)

    Surface(
    shape = RoundedCornerShape(16.dp),
    color = palette.cardSurface,
    border = BorderStroke(1.dp, if (isLow || isExpired) palette.urgentFg.copy(alpha = 0.45f) else palette.hairline),
    modifier = modifier.fillMaxWidth(),
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .padding(14.dp),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        Box(
          modifier = Modifier
            .size(34.dp)
            .clip(CircleShape)
            .background(if (isLow || isExpired) palette.urgentBg else palette.awaitingBg),
          contentAlignment = Alignment.Center,
        ) {
          Icon(
            imageVector = Icons.Outlined.Computer,
            contentDescription = null,
            tint = if (isLow || isExpired) palette.urgentFg else palette.awaitingFg,
            modifier = Modifier.size(18.dp),
          )
        }

        Column(
          modifier = Modifier.weight(1f),
          verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
          Text(
            text = strings.computerTitle,
            color = palette.primaryText,
            fontSize = 15.sp,
            fontWeight = FontWeight.SemiBold,
          )
          val computerObjectiveSwarm = com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
            objectiveId = payload.objectiveId,
            explicitMode = entry.objectiveExecutionMode,
          )
          com.dotobokuri.fleet.nativeapp.objectives.SwarmInlineSegmentText(
            fullText = if (objectiveLabel != null) {
              strings.computerFrom(objectiveLabel)
            } else {
              strings.targetUnresolvedLabel
            },
            needle = objectiveLabel,
            isSwarm = objectiveLabel != null && computerObjectiveSwarm,
            color = if (objectiveLabel != null) palette.secondaryText else palette.mutedText,
            style = androidx.compose.ui.text.TextStyle(fontSize = 13.sp),
            softWrap = true,
            korean = strings.isKorean,
          )
        }

        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          AttentionLifeRing(secondsLeft = secondsLeft, palette = palette)
          Text(
            text = if (isExpired) {
              strings.expiredLabel
            } else {
              strings.remainingTime(formatAttentionRemaining(payload.expiresAt - nowMillis))
            },
            color = if (isLow || isExpired) palette.urgentFg else palette.awaitingFg,
            fontSize = 12.sp,
            fontWeight = FontWeight.SemiBold,
          )
        }
      }

      Text(
        text = strings.computerLead,
        color = palette.secondaryText,
        fontSize = 14.sp,
      )

      if (payload.tools.isNotEmpty()) {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
          Text(
            text = strings.computerToolsLabel,
            color = palette.mutedText,
            fontSize = 12.sp,
            fontWeight = FontWeight.Medium,
          )
          FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            payload.tools.forEach { tool ->
              Surface(
                shape = RoundedCornerShape(8.dp),
                color = palette.subtleSurface,
                border = BorderStroke(1.dp, palette.hairline),
              ) {
                Text(
                  text = tool,
                  color = palette.primaryText,
                  fontSize = 12.sp,
                  fontWeight = FontWeight.Medium,
                  softWrap = true,
                  modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                )
              }
            }
          }
        }
      }

      if (payload.requestedBy.isNotEmpty()) {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
          Text(
            text = strings.computerRequestedByLabel,
            color = palette.mutedText,
            fontSize = 12.sp,
            fontWeight = FontWeight.Medium,
          )
          if (resolvedRequesters.isNotEmpty()) {
            FlowRow(
              modifier = Modifier.fillMaxWidth(),
              horizontalArrangement = Arrangement.spacedBy(6.dp),
              verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
              resolvedRequesters.forEach { requesterName ->
                Surface(
                  shape = RoundedCornerShape(8.dp),
                  color = palette.subtleSurface,
                  border = BorderStroke(1.dp, palette.hairline),
                ) {
                  Text(
                    text = requesterName,
                    color = palette.primaryText,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                    softWrap = true,
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                  )
                }
              }
            }
          }
          if (!allRequestersResolved) {
            Text(
              text = strings.requesterUnresolvedLabel,
              color = palette.mutedText,
              fontSize = 13.sp,
              softWrap = true,
            )
          }
        }
      }

      Text(
        text = strings.computerEffect,
        color = palette.mutedText,
        fontSize = 12.sp,
        lineHeight = 17.sp,
      )

      AttentionCardProtectionNotice(
        status = if (isExpired) AttentionCardStatus.EXPIRED else entry.status,
        readOnly = effectiveReadOnly,
        unresolvedTarget = isTargetUnresolved,
        errorMessage = entry.errorMessage,
        strings = strings,
        palette = palette,
      )

      FlowRow(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        OutlinedButton(
          onClick = { onDecide(renderedSelection, AttentionDecision.Declined) },
          enabled = canDecline,
          modifier = Modifier.heightIn(min = 48.dp),
        ) {
          Text(text = strings.decline, fontSize = 14.sp, fontWeight = FontWeight.Medium)
        }
        Button(
          onClick = { onDecide(renderedSelection, AttentionDecision.Always) },
          enabled = canAlways,
          colors = ButtonDefaults.buttonColors(
            containerColor = palette.primaryActionBg,
            contentColor = palette.primaryActionFg,
          ),
          modifier = Modifier.heightIn(min = 48.dp),
        ) {
          Text(
            text = if (entry.status == AttentionCardStatus.SUBMITTING) strings.submittingLabel else strings.keepAllowing,
            fontSize = 14.sp,
            fontWeight = FontWeight.SemiBold,
          )
        }
      }
    }
  }
  }
}

// --- 5b. Description Change Proposal Card ---

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun AttentionDescriptionCard(
  entry: AttentionCardEntry,
  panelReadOnly: Boolean,
  nowMillis: Long,
  onDecide: (AttentionSelection, AttentionDecision) -> Unit,
  modifier: Modifier = Modifier,
  strings: AttentionStrings = rememberAttentionStrings(),
  palette: AttentionPalette = rememberAttentionPalette(),
) {
  // Capture the exact rendered selection; never rebind by request ID on click.
  // key(renderedSelection) cancels any in-flight pointer gesture if selection/content/revision changes mid-press.
  val renderedSelection = entry.selection
  val payload = renderedSelection.request.payload as? AttentionRequest.Payload.Description ?: return

  key(renderedSelection) {
    val isLoadingBefore = payload.before == null
    val effectiveReadOnly = panelReadOnly || entry.status == AttentionCardStatus.READ_ONLY
    val isLockedOrBusy = entry.transitionGuardActive || entry.status == AttentionCardStatus.LOCKED ||
      entry.status == AttentionCardStatus.SUBMITTING ||
      entry.status == AttentionCardStatus.ENDED

    val proposer = sanitizeDisplayLabel(entry.proposerLabel)
    val target = sanitizeDisplayLabel(entry.targetLabel)
    val isTargetUnresolved = proposer == null || target == null

    val canApprove = !effectiveReadOnly && !isLockedOrBusy && !isLoadingBefore && !isTargetUnresolved &&
      renderedSelection.request.accepts(AttentionDecision.Approve, nowMillis)
    val canReject = !effectiveReadOnly && !isLockedOrBusy && !isLoadingBefore && !isTargetUnresolved &&
      renderedSelection.request.accepts(AttentionDecision.Reject, nowMillis)

    val diff = remember(payload.before, payload.after) {
      val before = payload.before
      if (before != null) computeAttentionWordDiff(before, payload.after) else null
    }

    Surface(
    shape = RoundedCornerShape(16.dp),
    color = palette.cardSurface,
    border = BorderStroke(1.dp, palette.hairline),
    modifier = modifier.fillMaxWidth(),
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .padding(14.dp),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        Box(
          modifier = Modifier
            .size(34.dp)
            .clip(CircleShape)
            .background(palette.awaitingBg),
          contentAlignment = Alignment.Center,
        ) {
          Icon(
            imageVector = Icons.Outlined.Description,
            contentDescription = null,
            tint = palette.awaitingFg,
            modifier = Modifier.size(18.dp),
          )
        }

        Column(
          modifier = Modifier.weight(1f),
          verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
          Text(
            text = strings.descTitle,
            color = palette.primaryText,
            fontSize = 15.sp,
            fontWeight = FontWeight.SemiBold,
          )
          Text(
            text = if (proposer != null && target != null) {
              strings.proposerTo(proposer, strings.targetCommodore(target))
            } else {
              strings.descriptionTargetUnresolvedLabel
            },
            color = if (proposer != null && target != null) palette.secondaryText else palette.mutedText,
            fontSize = 13.sp,
            softWrap = true,
          )
        }

        AttentionLifeRing(secondsLeft = null, palette = palette)
      }

      Surface(
        shape = RoundedCornerShape(12.dp),
        color = palette.subtleSurface,
        border = BorderStroke(1.dp, palette.hairline),
        modifier = Modifier.fillMaxWidth(),
      ) {
        Column(
          modifier = Modifier
            .fillMaxWidth()
            .padding(12.dp),
          verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
              text = strings.nowLabel,
              color = palette.mutedText,
              fontSize = 12.sp,
              fontWeight = FontWeight.SemiBold,
            )
            if (isLoadingBefore) {
              Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                CircularProgressIndicator(
                  modifier = Modifier.size(14.dp),
                  strokeWidth = 2.dp,
                  color = palette.awaitingFg,
                )
                Text(
                  text = strings.descriptionLoading,
                  color = palette.mutedText,
                  fontSize = 13.sp,
                )
              }
            } else if (payload.before.isEmpty()) {
              Text(
                text = strings.noneLabel,
                color = palette.mutedText,
                fontSize = 13.sp,
              )
            } else if (diff != null) {
              Text(
                text = buildDiffAnnotatedString(diff.before, palette),
                color = palette.primaryText,
                fontSize = 14.sp,
                lineHeight = 20.sp,
              )
            }
          }

          HorizontalDivider(color = palette.hairline, thickness = 1.dp)

          Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
              text = strings.afterLabel,
              color = palette.mutedText,
              fontSize = 12.sp,
              fontWeight = FontWeight.SemiBold,
            )
            if (payload.after.isEmpty()) {
              Text(
                text = strings.noneLabel,
                color = palette.mutedText,
                fontSize = 13.sp,
              )
            } else if (diff != null) {
              Text(
                text = buildDiffAnnotatedString(diff.after, palette),
                color = palette.primaryText,
                fontSize = 14.sp,
                lineHeight = 20.sp,
              )
            } else {
              Text(
                text = payload.after,
                color = palette.primaryText,
                fontSize = 14.sp,
                lineHeight = 20.sp,
              )
            }
          }
        }
      }

      if (payload.replaced) {
        Text(
          text = strings.replacedNotice,
          color = palette.awaitingFg,
          fontSize = 12.sp,
          fontWeight = FontWeight.Medium,
        )
      }

      AttentionCardProtectionNotice(
        status = entry.status,
        readOnly = effectiveReadOnly,
        unresolvedTarget = isTargetUnresolved,
        errorMessage = entry.errorMessage,
        strings = strings,
        palette = palette,
      )

      FlowRow(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        OutlinedButton(
          onClick = { onDecide(renderedSelection, AttentionDecision.Reject) },
          enabled = canReject,
          modifier = Modifier.heightIn(min = 48.dp),
        ) {
          Text(text = strings.reject, fontSize = 14.sp, fontWeight = FontWeight.Medium)
        }
        Button(
          onClick = { onDecide(renderedSelection, AttentionDecision.Approve) },
          enabled = canApprove,
          colors = ButtonDefaults.buttonColors(
            containerColor = palette.primaryActionBg,
            contentColor = palette.primaryActionFg,
          ),
          modifier = Modifier.heightIn(min = 48.dp),
        ) {
          Text(
            text = if (entry.status == AttentionCardStatus.SUBMITTING) strings.submittingLabel else strings.approve,
            fontSize = 14.sp,
            fontWeight = FontWeight.SemiBold,
          )
        }
      }
    }
  }
  }
}

// --- 6. Commodore Question Card (all questions, options + free text <= 150 chars, reset on new revision) ---

internal class QuestionDraft {
  val selected = mutableStateMapOf<String, List<String>>()
  val text = mutableStateMapOf<String, String>()

  fun canFill(question: AttentionQuestion) =
    question.evidence != null && question.id !in selected && question.id !in text

  fun fillPrevious(questions: List<AttentionQuestion>) {
    for (question in questions) {
      if (canFill(question)) selected[question.id] = requireNotNull(question.evidence).selected
    }
  }
}

@Composable
internal fun AttentionQuestionCard(
  selection: AttentionSelection,
  onDecide: (AttentionSelection, AttentionDecision) -> Unit,
  modifier: Modifier = Modifier,
  status: AttentionCardStatus = AttentionCardStatus.IDLE,
  readOnly: Boolean = false,
  errorMessage: String? = null,
  objectiveTitle: String? = null,
  objectiveExecutionMode: String? = null,
  clock: () -> Long = { System.currentTimeMillis() },
  strings: AttentionStrings = rememberAttentionStrings(),
  palette: AttentionPalette = rememberAttentionPalette(),
  draft: QuestionDraft? = null,
  onOpenObjective: (() -> Unit)? = null,
  transitionGuardActive: Boolean = false,
) {
  // Capture the exact rendered selection; never rebind by request ID on submit.
  // Cancel pointer gestures on every revision. A failed send may refresh an unchanged request.
  val renderedSelection = selection
  val payload = renderedSelection.request.payload as? AttentionRequest.Payload.Ask ?: return

  key(renderedSelection) {
    val responses = LocalAttentionUiBridge.current?.responses
    val answers = draft ?: responses?.draftFor(renderedSelection.request) ?: remember(renderedSelection) { QuestionDraft() }
    val selectedOptionIdsByQuestion = answers.selected
    val customTextByQuestion = answers.text

    val effectiveReadOnly = readOnly || status == AttentionCardStatus.READ_ONLY
    val isInteractive = !effectiveReadOnly && status == AttentionCardStatus.IDLE

    val builtAnswers = payload.questions.map { question ->
      AttentionAnswer(
        questionId = question.id,
        selectedOptionIds = selectedOptionIdsByQuestion[question.id].orEmpty(),
        text = customTextByQuestion[question.id].orEmpty(),
      )
    }
    val candidateDecision = AttentionDecision.Answers(builtAnswers)
    val locked = rememberTransitionGuard(renderedSelection) || transitionGuardActive
    val canSubmit = !locked && isInteractive && renderedSelection.request.accepts(candidateDecision, clock())
    val waitingPillLabel = if (strings.isKorean) "답을 기다림" else "Awaiting reply"
    val cleanObjectiveTitle = objectiveTitle?.trim()?.takeIf { it.isNotEmpty() }

    Surface(
      shape = RoundedCornerShape(16.dp),
      color = palette.cardSurface,
      border = BorderStroke(1.dp, palette.hairline),
      modifier = modifier.fillMaxWidth(),
    ) {
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        Row(
          modifier = Modifier.fillMaxWidth(),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Box(
            modifier = Modifier
              .size(24.dp)
              .clip(CircleShape)
              .background(palette.awaitingBg),
            contentAlignment = Alignment.Center,
          ) {
            Icon(
              imageVector = Icons.AutoMirrored.Outlined.HelpOutline,
              contentDescription = null,
              tint = palette.awaitingFg,
              modifier = Modifier.size(14.dp),
            )
          }
          Row(
            modifier = Modifier.weight(1f),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            Text(
              text = strings.askTitle,
              color = palette.primaryText,
              fontSize = 14.sp,
              fontWeight = FontWeight.SemiBold,
              maxLines = 1,
              modifier = Modifier.semantics { heading() },
            )
            if (cleanObjectiveTitle != null) {
              val askObjectiveSwarm = com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
                objectiveId = payload.objectiveId,
                explicitMode = objectiveExecutionMode,
              )
              com.dotobokuri.fleet.nativeapp.objectives.SwarmInlineSegmentText(
                fullText = "· $cleanObjectiveTitle",
                needle = cleanObjectiveTitle,
                isSwarm = askObjectiveSwarm,
                color = palette.mutedText,
                style = androidx.compose.ui.text.TextStyle(fontSize = 13.sp),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                korean = strings.isKorean,
              )
            }
          }
          Surface(
            shape = RoundedCornerShape(999.dp),
            color = palette.awaitingBg,
          ) {
            Text(
              text = waitingPillLabel,
              color = palette.awaitingFg,
              fontSize = 11.sp,
              fontWeight = FontWeight.Medium,
              maxLines = 1,
              modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
            )
          }
        }

        if (payload.reason.isNotBlank()) {
          Text(
            text = payload.reason,
            color = palette.secondaryText,
            fontSize = 13.sp,
            lineHeight = 18.sp,
          )
        }

        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          val done = builtAnswers.count { it.selectedOptionIds.isNotEmpty() || it.text.isNotBlank() }
          Text(strings.progress(done, payload.questions.size), color = palette.mutedText, fontSize = 12.sp,
            modifier = Modifier.weight(1f))
          if (onOpenObjective != null) {
            TextButton(onClick = onOpenObjective) { Text(strings.openObjective) }
          }
        }
        if (payload.questions.any(answers::canFill)) {
          OutlinedButton(onClick = { answers.fillPrevious(payload.questions) }, enabled = isInteractive) {
            Text(strings.fillPrevious)
          }
        }

        payload.questions.forEachIndexed { index, question ->
          if (index > 0) {
            HorizontalDivider(color = palette.hairline, thickness = 1.dp)
          }

          val picked = selectedOptionIdsByQuestion[question.id].orEmpty()
          val customText = customTextByQuestion[question.id].orEmpty()

          Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            val number = if (payload.questions.size > 1) "${index + 1}/${payload.questions.size} · " else ""
            val hint = when {
              question.options.isEmpty() -> strings.askCustomInputLabel
              question.multiSelect -> strings.askMultiSelectHint
              else -> strings.askSingleSelectHint
            }
            Text("$number$hint", color = palette.mutedText, fontSize = 12.sp)
            if (!question.header.isNullOrBlank()) {
              Text(
                text = question.header,
                color = palette.awaitingFg,
                fontSize = 11.sp,
                fontWeight = FontWeight.SemiBold,
              )
            }
            Text(
              text = question.text,
              color = palette.primaryText,
              fontSize = 14.sp,
              fontWeight = FontWeight.Medium,
              lineHeight = 20.sp,
            )

            question.evidence?.let { evidence ->
              val labels = question.options.filter { it.id in evidence.selected }.joinToString { it.label }
              Text(strings.evidence(labels, evidence.reason), color = palette.awaitingFg, fontSize = 12.sp,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
              question.options.forEach { option ->
                val isPicked = option.id in picked
                val role = if (question.multiSelect) Role.Checkbox else Role.RadioButton
                val optionEnabled = isInteractive && (!question.multiSelect || isPicked || picked.size < MAX_QUESTION_OPTIONS)

                Surface(
                  shape = RoundedCornerShape(10.dp),
                  color = if (isPicked) palette.awaitingBg else palette.subtleSurface,
                  border = BorderStroke(
                    width = 1.dp,
                    color = if (isPicked) palette.awaitingFg.copy(alpha = 0.65f) else palette.hairline,
                  ),
                  modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .clickable(
                      enabled = optionEnabled,
                      role = role,
                      onClick = {
                        val next = if (question.multiSelect) {
                          if (isPicked) picked.filterNot { it == option.id }
                          else if (picked.size < MAX_QUESTION_OPTIONS) picked + option.id
                          else picked
                        } else {
                          if (isPicked) emptyList() else listOf(option.id)
                        }
                        selectedOptionIdsByQuestion[question.id] = next
                      },
                    )
                    .semantics(mergeDescendants = true) {
                      selected = isPicked
                    },
                ) {
                  Row(
                    modifier = Modifier
                      .fillMaxWidth()
                      .heightIn(min = 44.dp)
                      .padding(horizontal = 10.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                  ) {
                    Icon(
                      imageVector = when {
                        question.multiSelect && isPicked -> Icons.Rounded.CheckBox
                        question.multiSelect -> Icons.Rounded.CheckBoxOutlineBlank
                        isPicked -> Icons.Rounded.RadioButtonChecked
                        else -> Icons.Rounded.RadioButtonUnchecked
                      },
                      contentDescription = null,
                      tint = if (isPicked) palette.awaitingFg else palette.mutedText,
                      modifier = Modifier.size(18.dp),
                    )
                    Column(
                      modifier = Modifier.weight(1f),
                      verticalArrangement = Arrangement.spacedBy(1.dp),
                    ) {
                      Text(
                        text = option.label,
                        color = palette.primaryText,
                        fontSize = 14.sp,
                        fontWeight = if (isPicked) FontWeight.SemiBold else FontWeight.Normal,
                      )
                      if (!option.description.isNullOrBlank()) {
                        Text(
                          text = option.description,
                          color = palette.mutedText,
                          fontSize = 12.sp,
                          lineHeight = 16.sp,
                        )
                      }
                    }
                  }
                }
              }
            }

            OutlinedTextField(
              value = customText,
              onValueChange = { next ->
                if (isInteractive) {
                  customTextByQuestion[question.id] = next.take(MAX_QUESTION_TEXT_LENGTH)
                }
              },
              enabled = isInteractive,
              placeholder = { Text(strings.askCustomInputLabel, fontSize = 13.sp) },
              supportingText = if (customText.isNotEmpty()) {
                {
                  Text(
                    text = "${customText.length}/$MAX_QUESTION_TEXT_LENGTH",
                    color = palette.mutedText,
                    fontSize = 11.sp,
                  )
                }
              } else null,
              minLines = 1,
              maxLines = 3,
              shape = RoundedCornerShape(10.dp),
              modifier = Modifier.fillMaxWidth(),
            )
          }
        }

        AttentionCardProtectionNotice(
          status = status,
          readOnly = effectiveReadOnly,
          errorMessage = errorMessage,
          strings = strings,
          palette = palette,
        )

        Button(
          onClick = { onDecide(renderedSelection, candidateDecision) },
          enabled = canSubmit,
          shape = RoundedCornerShape(10.dp),
          colors = ButtonDefaults.buttonColors(
            containerColor = palette.primaryActionBg,
            contentColor = palette.primaryActionFg,
          ),
          modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 44.dp),
        ) {
          Text(
            text = if (status == AttentionCardStatus.SUBMITTING) strings.askSubmitting else strings.askSubmit,
            fontSize = 14.sp,
            fontWeight = FontWeight.SemiBold,
          )
        }
      }
    }
  }
}

@Composable
private fun AttentionCardProtectionNotice(
  status: AttentionCardStatus,
  readOnly: Boolean,
  errorMessage: String?,
  strings: AttentionStrings,
  palette: AttentionPalette,
  unresolvedTarget: Boolean = false,
) {
  val noticeText = when {
    !errorMessage.isNullOrBlank() -> errorMessage
    readOnly -> strings.readOnlyNotice
    status == AttentionCardStatus.EXPIRED -> strings.expiredLabel
    status == AttentionCardStatus.LOCKED -> strings.lockedNotice
    status == AttentionCardStatus.ENDED -> strings.endedNotice
    unresolvedTarget -> strings.targetUnresolvedNotice
    else -> null
  } ?: return

  val urgent = !errorMessage.isNullOrBlank() || status == AttentionCardStatus.EXPIRED
  AttentionNoticeStrip(
    text = noticeText,
    urgent = urgent,
    palette = palette,
    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
  )
}

@Composable
private fun AttentionNoticeStrip(
  text: String,
  urgent: Boolean,
  palette: AttentionPalette,
  modifier: Modifier = Modifier,
) {
  Surface(
    shape = RoundedCornerShape(10.dp),
    color = if (urgent) palette.urgentBg else palette.subtleSurface,
    border = BorderStroke(1.dp, if (urgent) palette.urgentFg.copy(alpha = 0.4f) else palette.hairline),
    modifier = modifier.fillMaxWidth(),
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 10.dp, vertical = 8.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Icon(
        imageVector = Icons.Outlined.Lock,
        contentDescription = null,
        tint = if (urgent) palette.urgentFg else palette.mutedText,
        modifier = Modifier.size(16.dp),
      )
      Text(
        text = text,
        color = if (urgent) palette.urgentFg else palette.secondaryText,
        fontSize = 12.sp,
        lineHeight = 17.sp,
      )
    }
  }
}
