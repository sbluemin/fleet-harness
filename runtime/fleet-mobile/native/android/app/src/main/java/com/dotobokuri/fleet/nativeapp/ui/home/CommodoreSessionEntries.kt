package com.dotobokuri.fleet.nativeapp.ui.home

import androidx.compose.runtime.compositionLocalOf
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveSearchHomeAssembly
import com.dotobokuri.fleet.nativeapp.attention.AttentionRow
import com.dotobokuri.fleet.nativeapp.objectives.ObjectivesBoardController
import com.dotobokuri.fleet.nativeapp.openui.ObjectiveLinkPreview

/** The current login's board and archive stay in the detail stack. Only Flow and attention leave it. */
internal class CommodoreSessionEntries(
  val ownsObjective: (commodoreId: String, objectiveId: String) -> Boolean,
  val openBoard: (commodoreId: String) -> Boolean,
  val archive: ArchiveSearchHomeAssembly?,
  val board: ObjectivesBoardController?,
  val openAttention: (row: AttentionRow) -> Boolean,
  /** Resolves objective title/subtitle/badge in memory for link destination previews (zero network). */
  val resolveObjective: (commodoreId: String, objectiveId: String) -> ObjectiveLinkPreview? = { _, _ -> null },
)

internal val LocalCommodoreSessionEntries = compositionLocalOf<CommodoreSessionEntries?> { null }
