package com.dotobokuri.fleet.nativeapp.connections

import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.CommodoreListResult
import com.dotobokuri.fleet.nativeapp.data.CommodoreSidebarLayout
import com.dotobokuri.fleet.nativeapp.data.CommodoreSidebarSection
import com.dotobokuri.fleet.nativeapp.data.CommodoreStatus
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.data.JoinResult
import com.dotobokuri.fleet.nativeapp.data.SavedConsole
import java.util.UUID
import org.json.JSONObject

internal data class ConsoleRosterSnapshot(
  val commodores: List<CommodoreItem>,
  val sidebarLayout: CommodoreSidebarLayout = CommodoreSidebarLayout.EMPTY,
)

/** Monitoring reads the minimized GET roster, never the POST-only full list. */
internal object ConsoleRoster {
  fun decode(body: String?): List<CommodoreItem> = decodeSnapshot(body).commodores

  fun decodeSnapshot(body: String?): ConsoleRosterSnapshot = try {
    val root = JSONObject(body.orEmpty())
    val rows = root.getJSONArray("commodores")
    require(root.getInt("v") == 1 && rows.length() <= 40)
    val sections = mutableListOf<CommodoreSidebarSection>()
    val sectionIds = mutableSetOf<String>()
    val sectionsArr = root.optJSONArray("sections")
    if (sectionsArr != null) {
      for (i in 0 until sectionsArr.length()) {
        val sec = sectionsArr.optJSONObject(i) ?: continue
        val secId = sec.optString("id").trim()
        val secName = sec.optString("name").trim()
        if (secId.isNotEmpty() && secName.isNotEmpty() && sectionIds.add(secId)) {
          sections.add(
            CommodoreSidebarSection(
              id = secId,
              name = secName,
              collapsed = sec.optBoolean("collapsed", false),
            ),
          )
        }
      }
    }
    val membership = LinkedHashMap<String, String>()
    val ids = mutableSetOf<String>()
    val commodores = List(rows.length()) { index ->
      val row = rows.getJSONObject(index)
      val id = row.getString("id")
      val name = row.getString("name")
      require(id.isNotEmpty() && ids.add(id) && name.isNotEmpty())
      val status = when (row.getString("run")) {
        "working" -> CommodoreStatus.WORKING
        "waiting" -> CommodoreStatus.WAITING
        "quiet" -> CommodoreStatus.IDLE
        else -> throw FleetException(FleetErrorCode.INVALID_RESPONSE)
      }
      val sectionId = if (!row.isNull("section")) row.optString("section").trim() else ""
      if (sectionId.isNotEmpty() && sectionId in sectionIds) {
        membership[id] = sectionId
      }
      CommodoreItem(id, name, status, active = status != CommodoreStatus.IDLE,
        runPhase = if (status == CommodoreStatus.WORKING) "turn" else "idle")
    }
    val layout = if (sections.isEmpty()) {
      CommodoreSidebarLayout.EMPTY
    } else {
      CommodoreSidebarLayout(
        sections = sections,
        membership = membership,
        unsectionedCollapsed = root.optBoolean("unsectionedCollapsed", false),
      )
    }
    ConsoleRosterSnapshot(commodores = commodores, sidebarLayout = layout)
  } catch (_: Exception) {
    throw FleetException(FleetErrorCode.INVALID_RESPONSE)
  }
}

enum class ConsoleState {
  READY,
  CLOSED,
  UNPAIRED,
}

/**
 * UI-safe console summary. Never carries remote origin, host, port, certificate pin,
 * pairing cookie, session cookie, or one-time token.
 */
data class ConsoleEntry(
  val id: String,
  val label: String,
  val state: ConsoleState,
  val accessGrade: String? = null,
  val monogram: String = ConsoleIdentity.monogram(label),
  val toneIndex: Int = 0,
) {
  val isReadOnly: Boolean get() = accessGrade == ACCESS_MONITORING

  companion object {
    const val ACCESS_FULL = "full"
    const val ACCESS_MONITORING = "monitoring"
  }
}

/**
 * Persisted console record stored encrypted in noBackupFilesDir.
 * Stores only origin, pin, and pairing secret — never one-time tokens or session cookies.
 */
data class PersistedConsoleRecord(
  val id: String,
  val accountKey: String,
  val origin: String,
  val hostname: String,
  val port: Int,
  val label: String,
  val fingerprint: String,
  val pairingCookie: String?,
  val state: ConsoleState,
  val lastAccessGrade: String? = null,
) {
  fun toSavedConsole(): SavedConsole = SavedConsole(
    origin = origin,
    hostname = hostname,
    port = port,
    label = label,
    fingerprint = fingerprint,
  )

  fun toEntry(): ConsoleEntry = ConsoleEntry(
    id = id,
    label = label,
    state = state,
    accessGrade = lastAccessGrade,
    monogram = ConsoleIdentity.monogram(label),
    toneIndex = ConsoleIdentity.toneIndex(origin),
  )

  fun matchesOriginPortPin(other: SavedConsole): Boolean =
    origin == other.origin && port == other.port && fingerprint == other.fingerprint
}

data class PersistedConsoleSnapshot(
  val consoles: List<PersistedConsoleRecord> = emptyList(),
  val lastActiveConsoleId: String? = null,
)

object ConsoleIdentity {
  private const val TONE_COUNT = 8
  private const val FNV1A_OFFSET_BASIS = 0x811c9dc5u
  private const val FNV1A_PRIME = 0x01000193u

  fun monogram(label: String): String {
    val trimmed = label.trim()
    if (trimmed.isEmpty()) return "F"
    val first = trimmed.first()
    return first.uppercaseChar().toString()
  }

  /**
   * Derives a deterministic 0..7 palette tone index from an FNV-1a 32-bit hash of the
   * remote origin so the origin itself never leaves the storage/connection layer.
   */
  fun toneIndex(origin: String): Int {
    var hash = FNV1A_OFFSET_BASIS
    for (byte in origin.toByteArray(Charsets.UTF_8)) {
      hash = hash xor (byte.toUInt() and 0xFFu)
      hash *= FNV1A_PRIME
    }
    return (hash % TONE_COUNT.toUInt()).toInt()
  }
}

/** Fixed route on the current login. A null patch is a read, never a default write. */
internal interface ConsoleDisplayTransport {
  fun displaySettings(target: SavedConsole, cookies: Map<String, String>, patch: String?,
                      request: RequestLifetime): ConsoleJSONResponse
}

/** Fixed `/api/v1/avatars` on the current login: a read, or a `PUT` whose body the session handle builds and checks. */
internal interface ConsoleAvatarTransport {
  fun readAvatars(target: SavedConsole, cookies: Map<String, String>, request: RequestLifetime): ConsoleJSONResponse

  fun writeAvatars(target: SavedConsole, cookies: Map<String, String>, body: String,
                   request: RequestLifetime): ConsoleJSONResponse
}

/**
 * Transport boundary for remote console authentication and commodore listing.
 */
internal interface ConsoleTransport {
  fun post(target: SavedConsole, cookies: Map<String, String>, route: ConsoleRoute, body: ByteArray,
           clientSendId: UUID?, request: RequestLifetime): ConsoleJSONResponse

  fun join(
    target: SavedConsole,
    token: String?,
    deviceName: String,
    existingCookies: Map<String, String> = emptyMap(),
  ): JoinResult

  fun fetchCommodores(
    target: SavedConsole,
    cookies: Map<String, String>,
  ): CommodoreListResult

  fun fetchRoster(
    target: SavedConsole,
    cookies: Map<String, String>,
  ): CommodoreListResult

  fun fetchAvatars(
    target: SavedConsole,
    cookies: Map<String, String>,
  ): Map<String, AvatarLook>
}
