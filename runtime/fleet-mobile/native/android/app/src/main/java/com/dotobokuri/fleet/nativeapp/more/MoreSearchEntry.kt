package com.dotobokuri.fleet.nativeapp.more

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveSearchHomeEntry
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveSearchStateController
import com.dotobokuri.fleet.nativeapp.archivesearch.SearchReturnTarget

/** A login-scoped binding, not a router. Even a retained card cannot use an old or replacement entry. */
internal class MoreSearchEntry(
  private val controller: ArchiveSearchStateController,
  private val canOpen: () -> Boolean,
  private val hasRoute: () -> Boolean,
) {
  private var current: ArchiveSearchHomeEntry? = null
  private var generation = 0L
  var port by mutableStateOf<MoreArchiveSearchPort?>(null)
    private set
  var embedded by mutableStateOf(false)
    private set

  fun onBindEntry(next: ArchiveSearchHomeEntry?) {
    if (current === next) return
    current = next
    generation++
    embedded = false
    port = if (next == null) null else makePort(generation)
  }

  private fun makePort(stamp: Long): MoreArchiveSearchPort {
    val authority = controller.captureGeneration()
    fun open(key: String, target: SearchReturnTarget) {
      val entry = current ?: return
      if (stamp != generation || !controller.isGenerationCurrent(authority) || !canOpen()) return
      when (key) {
        MoreKeys.CORE_SEARCH -> entry.openUnifiedSearch(target)
        MoreKeys.CORE_ARCHIVE -> entry.openArchive(target)
        MoreKeys.CORE_SEARCH_ARCHIVE -> entry.openArchiveSearch(target)
      }
    }
    return MoreArchiveSearchPort(
      hasVisit = { stamp == generation && current != null && hasRoute() },
      openUnifiedSearch = { open(MoreKeys.CORE_SEARCH, it) },
      openArchive = { open(MoreKeys.CORE_ARCHIVE, it) },
      openArchiveSearch = { open(MoreKeys.CORE_SEARCH_ARCHIVE, it) },
      splitGlobalSearchContent = { SplitSlot(stamp) { open(MoreKeys.CORE_SEARCH, SearchReturnTarget.MORE) } },
      splitArchiveContent = { SplitSlot(stamp) { open(MoreKeys.CORE_ARCHIVE, SearchReturnTarget.MORE) } },
      splitArchiveSearchContent = { SplitSlot(stamp) { open(MoreKeys.CORE_SEARCH_ARCHIVE, SearchReturnTarget.MORE) } },
    )
  }

  // The detail pane is keyed by rail selection. Back belongs to the rendered visit in Home.
  @Composable private fun SplitSlot(stamp: Long, open: () -> Unit) {
    DisposableEffect(this, stamp) {
      if (stamp == generation && current != null) {
        embedded = true
        if (!hasRoute()) open()
      }
      onDispose { if (stamp == generation) embedded = false }
    }
  }
}
