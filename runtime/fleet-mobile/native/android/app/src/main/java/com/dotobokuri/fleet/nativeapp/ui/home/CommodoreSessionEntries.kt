package com.dotobokuri.fleet.nativeapp.ui.home

import androidx.compose.runtime.compositionLocalOf
import com.dotobokuri.fleet.nativeapp.attention.AttentionRow
import com.dotobokuri.fleet.nativeapp.openui.ObjectiveLinkPreview

/**
 * Window-level destinations the commodore detail's sessions section opens outside the detail (6272638ac
 * `MobileCommodoreSessions`: commander rows, the attention band, the flow link and the archived-completed
 * entry). Provided by the connected home, which runs each through its own guards once the detail window
 * has closed; each returns whether the request was taken. Null when the window cannot open them, such as
 * a read-only login.
 */
internal class CommodoreSessionEntries(
  val ownsObjective: (commodoreId: String, objectiveId: String) -> Boolean,
  val openBoard: (commodoreId: String) -> Boolean,
  val openArchive: (commodoreId: String) -> Boolean,
  val openAttention: (row: AttentionRow) -> Boolean,
  /** A commander session opens its objective's details. */
  val openSession: (commodoreId: String, objectiveId: String) -> Boolean,
  /** Resolves objective title/subtitle/badge in memory for link destination previews (zero network). */
  val resolveObjective: (commodoreId: String, objectiveId: String) -> ObjectiveLinkPreview? = { _, _ -> null },
)

internal val LocalCommodoreSessionEntries = compositionLocalOf<CommodoreSessionEntries?> { null }
