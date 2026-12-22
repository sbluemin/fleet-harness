package com.dotobokuri.fleet.nativeapp.archivesearch

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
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
  val ko = strings.isKorean
  val retention = when {
    policy == null -> if (ko) "자동 정리 설정을 확인할 수 없어요" else "Cleanup settings unavailable"
    policy.days == null -> if (ko) "자동 정리 꺼짐" else "Automatic cleanup off"
    ko -> "보관 후 ${policy.days}일 뒤 자동 정리"
    else -> "Automatic cleanup ${policy.days} days after archiving"
  }
  Column(Modifier.padding(horizontal = 16.dp)) {
    Text(retention + if (ko) " · 데스크톱에서 변경" else " · Change on desktop",
      color = palette.mutedText, fontSize = 13.sp, lineHeight = 18.sp)
    if (owners.isNotEmpty()) {
      Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        FilterChip(selected = owner == null, onClick = { onOwner(null) },
          label = { Text(if (ko) "모든 사령관" else "All commodores") })
        owners.forEach { (id, name) ->
          FilterChip(selected = owner == id, onClick = { onOwner(id) }, label = { Text(name) })
        }
      }
      Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        ArchiveAge.entries.forEach { option ->
          if (option == ArchiveAge.EXPIRING && policy?.days == null) return@forEach
          val label = when (option) {
            ArchiveAge.ALL -> strings.kindAll
            ArchiveAge.OLD -> if (ko) "30일 이상" else "30+ days"
            ArchiveAge.EXPIRING -> if (ko) "곧 만료" else "Expiring soon"
          }
          FilterChip(selected = option == age, onClick = { onAge(option) }, label = { Text(label) })
        }
      }
    }
  }
}
