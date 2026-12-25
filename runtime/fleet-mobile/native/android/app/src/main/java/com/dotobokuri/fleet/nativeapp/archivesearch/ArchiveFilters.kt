package com.dotobokuri.fleet.nativeapp.archivesearch

import com.dotobokuri.fleet.nativeapp.ui.FleetFilterChip
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

private const val DAY_MS = 86_400_000L

internal enum class ArchiveAge {
  ALL, OLD, EXPIRING;

  fun matches(archivedAt: Long, now: Long, days: Int?): Boolean {
    if (this == ALL) return true
    if (archivedAt <= 0 || archivedAt > now) return false
    return when (this) {
      OLD -> now - archivedAt >= 30 * DAY_MS
      EXPIRING -> days != null && now - archivedAt >= (days - 1) * DAY_MS
      ALL -> true
    }
  }
}

/** A null policy is unknown. Only an explicit JSON null means automatic cleanup is off. */
internal data class ArchiveRetention(val days: Int?) {
  companion object {
    fun decode(body: ByteArray): ArchiveRetention {
      val raw = JSONObject(body.decodeToString(throwOnInvalidSequence = true)).get("archiveRetentionDays")
      if (raw === JSONObject.NULL) return ArchiveRetention(null)
      require(raw is Number && raw.toDouble() == raw.toInt().toDouble() && raw.toInt() in 1..365)
      return ArchiveRetention(raw.toInt())
    }
  }
}

@Composable
internal fun rememberArchiveRetention(session: ConsoleSessionHandle, visit: ArchiveSearchVisitToken): ArchiveRetention? {
  var policy by remember(session, visit) { mutableStateOf<ArchiveRetention?>(null) }
  LaunchedEffect(session, visit) {
    try {
      val response = session.readDisplaySettings()
      if (response.status == 200) policy = withContext(Dispatchers.Default) { ArchiveRetention.decode(response.body) }
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      // Keep Archive usable when the optional global settings request fails.
    }
  }
  return policy
}

/** One row of filters. Nothing chosen means everything; tapping the chosen one again clears it. */
@Composable
internal fun ArchiveFilters(
  owners: Map<String, String>,
  owner: String?,
  age: ArchiveAge,
  policy: ArchiveRetention?,
  strings: ArchiveSearchStrings,
  palette: ArchiveSearchPalette,
  onOwner: (String?) -> Unit,
  onAge: (ArchiveAge) -> Unit,
) {
  if (owners.isEmpty()) return
  val ko = strings.isKorean
  Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 8.dp)) {
    FleetFilterChip(strings.kindAll, owner == null && age == ArchiveAge.ALL) {
      onOwner(null)
      onAge(ArchiveAge.ALL)
    }
    ArchiveAge.entries.forEach { option ->
      val label = when (option) {
        ArchiveAge.ALL -> return@forEach
        ArchiveAge.OLD -> if (ko) "30일 이상" else "30+ days"
        ArchiveAge.EXPIRING -> if (policy?.days == null) return@forEach else if (ko) "곧 만료" else "Expiring soon"
      }
      FleetFilterChip(label, option == age) { onAge(if (option == age) ArchiveAge.ALL else option) }
    }
    if (owners.size > 1) {
      owners.forEach { (id, name) ->
        FleetFilterChip(name, owner == id) { onOwner(if (owner == id) null else id) }
      }
    }
  }
}

/** The one note of the archive: when things go away, and where deletion lives. */
internal fun archiveNote(policy: ArchiveRetention?, strings: ArchiveSearchStrings): String {
  val ko = strings.isKorean
  val retention = when {
    policy == null -> null
    policy.days == null -> if (ko) "자동 정리는 꺼져 있어요." else "Automatic cleanup is off."
    ko -> "보관하고 ${policy.days}일이 지나면 자동으로 정리돼요."
    else -> "Cleaned up automatically ${policy.days} days after archiving."
  }
  return listOfNotNull(retention, strings.archiveNote).joinToString(" ")
}
