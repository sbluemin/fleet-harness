package com.dotobokuri.fleet.nativeapp.attention

import androidx.compose.runtime.Immutable
import androidx.compose.runtime.compositionLocalOf

import com.dotobokuri.fleet.nativeapp.data.AvatarLook

internal enum class AttentionReturnOrigin {
  HOME,
  MORE,
}

/**
 * Shared internal UI bridge provided by `ConnectedHome` to Home, Conversation, and More surfaces.
 * Avoids exposing internal attention types in public Composable signatures while letting More
 * read the console-wide [rows] and open the full list with [AttentionReturnOrigin.MORE].
 */
@Immutable
internal data class AttentionUiBridge(
  val rows: List<AttentionRow>,
  val counts: AttentionCountsSnapshot,
  val panelEntries: List<AttentionCardEntry>,
  val questions: List<AttentionCardEntry>,
  val readOnly: Boolean,
  val isFullListOpen: Boolean,
  val focusedAskId: String?,
  val clock: () -> Long,
  val openFullList: (AttentionReturnOrigin) -> Unit,
  val closeFullList: () -> AttentionReturnOrigin,
  val openRow: (AttentionRow) -> Unit,
  val openListRow: (AttentionRow) -> Unit,
  val responses: AttentionResponses,
  val openApprovalPanel: () -> Unit,
  val submitDecision: (AttentionSelection, AttentionDecision) -> Unit,
  val clearFocusedAsk: () -> Unit,
  val avatarLooks: Map<String, AvatarLook> = emptyMap(),
)

internal val LocalAttentionUiBridge = compositionLocalOf<AttentionUiBridge?> { null }
internal val LocalAttentionPorts = compositionLocalOf<AttentionPorts?> { null }
