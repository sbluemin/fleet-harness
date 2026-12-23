package com.dotobokuri.fleet.nativeapp.archivesearch

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

internal data class PaletteHit(
  val owner: String,
  val id: String,
  val title: String,
  val done: Boolean,
  val archived: Boolean,
  val executionMode: String? = null,
)

/** Do not replace, reorder or delay local rows, even if an owner returns stale metadata. */
internal fun additionalHits(
  remote: List<PaletteHit>,
  input: ArchiveSearchInput,
  filter: UnifiedSearchFilter,
): List<PaletteHit> {
  if (remote.isEmpty() || filter == UnifiedSearchFilter.COMMODORE) return emptyList()
  val known = input.commodores.mapTo(hashSetOf()) { it.commodoreId }
  val seen = input.activeObjectives.mapTo(hashSetOf()) { it.commodoreId to it.objectiveId }
  input.freshClusters.filter { it.isEligibleForSearch }.mapTo(seen) { it.commodoreId to it.objectiveId }
  (input.archiveState as? ArchiveSnapshotState.Ready)?.entries?.mapTo(seen) { it.commodoreId to it.rootObjectiveId }
  return remote.filter {
    it.owner in known && (filter == UnifiedSearchFilter.ALL || it.archived == (filter == UnifiedSearchFilter.ARCHIVED)) &&
      seen.add(it.owner to it.id)
  }
}

@Composable
internal fun rememberAdditionalHits(
  api: ArchiveRecordsApi,
  input: ArchiveSearchInput,
  query: String,
  language: String,
  filter: UnifiedSearchFilter,
  allowed: Boolean,
): List<PaletteHit> {
  val owners = remember(input.commodores) { input.commodores.map { it.commodoreId }.distinct() }
  val needle = query.trim().takeIf {
    allowed && it.length in 1..200 && !it.startsWith('>') && filter != UnifiedSearchFilter.COMMODORE
  }
  var hits by remember(api, owners, needle, language) { mutableStateOf(emptyList<PaletteHit>()) }
  LaunchedEffect(api, owners, needle, language) {
    if (needle == null) return@LaunchedEffect
    delay(150)
    val requests = Semaphore(4)
    owners.forEach { owner ->
      launch {
        try {
          val rows = requests.withPermit { api.paletteSearch(owner, language, needle) }
          hits = hits + rows
        } catch (e: CancellationException) {
          throw e
        } catch (_: Exception) {
          // A failed supplemental search affects only this owner. Keep all other results usable.
        }
      }
    }
  }
  return remember(hits, input, filter) { additionalHits(hits, input, filter) }
}
