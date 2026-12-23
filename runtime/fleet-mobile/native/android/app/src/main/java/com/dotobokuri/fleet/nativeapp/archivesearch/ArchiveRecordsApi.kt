package com.dotobokuri.fleet.nativeapp.archivesearch

import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveSelectionKey
import com.dotobokuri.fleet.nativeapp.objectives.ObjectivesResponseParser
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/** A closed set of requests relative to the pinned session. There is no generic path or intent input. */
internal class ArchiveRecordsRequest private constructor(suffix: String, payload: JSONObject? = null) {
  val path = "/api/v1/objectives/$suffix"
  val body = payload?.toString()
  val method = if (body == null) "GET" else "POST"

  companion object {
    fun active() = ArchiveRecordsRequest("records")
    fun palette(owner: String, language: String, query: String) = ArchiveRecordsRequest("palette-search",
      JSONObject().put("commodoreId", owner).put("language", language).put("query", query).put("limit", 20))
    fun restoreBatch(ids: List<String>, revision: Long) = ArchiveRecordsRequest("records/archive/restore",
      JSONObject().put("targetId", checkedId(ids.first())).put("objectiveIds", JSONArray(ids.map(::checkedId)))
        .put("revision", revision))
    fun snapshot() = ArchiveRecordsRequest("records/archive")
    fun finished(owner: String) = ArchiveRecordsRequest("finished", JSONObject().put("commodoreId", owner))
    fun detail(id: String) = ArchiveRecordsRequest("objective/get", JSONObject().put("objectiveId", checkedId(id)))
    fun standalone(id: String) = ArchiveRecordsRequest("objective/archive",
      JSONObject().put("objectiveId", checkedId(id)).put("restorable", true))
    fun describe(id: String) = ArchiveRecordsRequest("records/${checkedId(id)}/describe")
    fun archive(id: String) = ArchiveRecordsRequest("records/${checkedId(id)}/archive", JSONObject())
    fun restore(target: String) = ArchiveRecordsRequest("records/${checkedId(target)}/access",
      JSONObject().put("intent", "ensure-active"))
    fun undo(target: String, archiveId: String) = ArchiveRecordsRequest("records/archive/undo",
      JSONObject().put("targetId", checkedId(target)).put("archiveId", checkedId(archiveId)))
  }
}

private val idPattern = Regex("[A-Za-z0-9._:-]{1,128}")
private fun checkedId(id: String): String {
  require(id != "." && id != ".." && idPattern.matches(id))
  return id
}

internal class ArchiveHttpFailure(val status: Int) : Exception("Archive HTTP $status")

/** One instance per foreground login. The caller retires the context on a gap or focus loss. */
internal class ArchiveRecordsApi(
  private val identity: ArchiveAuthorityContext.Identity,
  private val context: () -> ArchiveAuthorityContext?,
  private val refreshObjectives: suspend () -> Unit,
  private val refreshSnapshot: suspend () -> Unit,
  private val send: suspend (ArchiveRecordsRequest) -> ConsoleJSONResponse,
) : ArchiveOperationGateway {
  private suspend fun owners(owner: String? = null): Set<String> {
    currentCoroutineContext().ensureActive()
    val current = context()
    if (current == null || !current.canMutate || current.identity != identity) {
      throw CancellationException("Archive scope ended")
    }
    if (owner != null && owner !in current.knownCommodoreIds) throw CancellationException("Owner removed")
    return current.knownCommodoreIds
  }

  override suspend fun refreshGeneralObjectives() {
    owners()
    refreshObjectives()
  }

  override suspend fun refreshArchiveSnapshot() {
    owners()
    refreshSnapshot()
  }

  private suspend fun <T> operation(block: suspend () -> T): Result<T> = try {
    Result.success(block())
  } catch (e: CancellationException) {
    throw e
  } catch (e: Exception) {
    Result.failure(e)
  }

  private suspend fun <T> request(
    call: ArchiveRecordsRequest,
    owner: String? = null,
    decode: (JSONObject, Set<String>) -> T,
  ): T {
    val allowed = owners(owner).toSet()
    try {
      val response = send(call)
      if (response.status != 200) throw ArchiveHttpFailure(response.status)
      return withContext(Dispatchers.Default) {
        decode(JSONObject(response.body.decodeToString(throwOnInvalidSequence = true)), allowed)
      }
    } finally {
      if (owners(owner) != allowed) throw CancellationException("Roster changed")
    }
  }

  suspend fun paletteSearch(owner: String, language: String, query: String): List<PaletteHit> =
    request(ArchiveRecordsRequest.palette(owner, language, query), owner) { body, _ ->
      body.getJSONArray("objectives").objects().map { row ->
        require(row.isNull("commodoreId") || row.text("commodoreId") == owner)
        PaletteHit(
          owner = owner,
          id = checkedId(row.text("id")),
          title = row.text("title"),
          done = row.opt("done") == true,
          archived = row.opt("archived") == true,
          executionMode = row.optExecutionMode(),
        )
      }
    }

  suspend fun activeRecords(): List<SearchableObjectiveConversation> = request(ArchiveRecordsRequest.active()) { body, allowed ->
    body.getJSONArray("objectiveRecords").objects().mapNotNull { record ->
      val owner = record.text("commodoreId")
      if (owner !in allowed || !record.isNull("parentObjectiveId")) return@mapNotNull null
      val id = checkedId(record.text("id"))
      SearchableObjectiveConversation(
        commodoreId = owner,
        objectiveId = id,
        title = record.text("title"),
        updatedAt = record.getJSONObject("ts").getLong("updatedAt"),
        avatarObjectiveId = id,
        executionMode = record.optExecutionMode(),
      )
    }
  }

  suspend fun snapshot(): ArchiveSnapshotState.Ready = request(ArchiveRecordsRequest.snapshot()) { body, allowed ->
    val revision = body.getLong("revision")
    val rows = body.getJSONArray("entries")
    require(revision >= 0 && rows.length() == body.getInt("total"))
    val seen = mutableSetOf<String>()
    val entries = rows.objects().mapNotNull { entry ->
      val record = entry.getJSONObject("objectiveRecord")
      val owner = record.text("commodoreId")
      if (owner !in allowed) return@mapNotNull null
      val root = checkedId(entry.text("rootObjectiveId"))
      require(entry.text("location") == "archived" && record.matches(root, owner) && seen.add(root))
      ArchivedRecordItem(
        targetId = root,
        rootObjectiveId = root,
        commodoreId = owner,
        title = record.text("title"),
        theaterId = record.text("theaterId"),
        archivedAt = entry.getLong("archivedAt"),
        location = "archived",
        avatarObjectiveId = root,
        executionMode = record.optExecutionMode() ?: entry.optExecutionMode(),
      )
    }
    ArchiveSnapshotState.Ready(revision, entries.size, entries)
  }

  suspend fun finished(owner: String, activeIds: Set<String>): List<ArchivedFinishedItem> =
    request(ArchiveRecordsRequest.finished(owner), owner) { body, _ ->
      val seen = activeIds.toMutableSet()
      body.getJSONArray("objectives").objects().mapNotNull { row ->
        row.completion(owner)?.takeIf { seen.add(it.objectiveId) }
      }
    }

  /** Never bind the active board's cached row, or call access, for a read-only completion. */
  suspend fun readFinishedObjective(owner: String, id: String): ObjectiveItem {
    val key = ObjectiveSelectionKey(commodoreId = owner, objectiveId = checkedId(id))
    val item = request(ArchiveRecordsRequest.detail(id), owner) { body, _ ->
      ObjectivesResponseParser.parseArchivedCompletion(body, key)
    }
    // A restore elsewhere can race the content request. Check the root's current location last.
    return request(ArchiveRecordsRequest.describe(id), owner) { location, _ ->
      val record = location.getJSONObject("objectiveRecord")
      require(location.text("location") == "archived" && location.opt("archivedAt") is Number &&
        location.text("rootObjectiveId") == id && record.matches(id, owner) &&
        (item.theaterId.isEmpty() || item.theaterId == record.text("theaterId")))
      item
    }
  }

  override suspend fun archiveStandaloneObjective(commodoreId: String, objectiveId: String) = operation {
    request(ArchiveRecordsRequest.standalone(objectiveId), commodoreId) { body, _ ->
      val row = body.getJSONObject("objective")
      require(body.opt("deleted") == false && row.text("id") == objectiveId && row.isArchivedBy(commodoreId))
      StandaloneArchiveOperationResult(commodoreId, objectiveId)
    }
  }

  override suspend fun archiveRootRecord(commodoreId: String, targetId: String) = operation {
    request(ArchiveRecordsRequest.describe(targetId), commodoreId) { row, _ ->
      require(row.text("location") == "active" && row.text("rootObjectiveId") == targetId &&
        row.getJSONObject("objectiveRecord").matches(targetId, commodoreId))
    }
    request(ArchiveRecordsRequest.archive(targetId), commodoreId) { body, _ ->
      val ids = body.getJSONArray("objectiveIds")
      require(body.text("targetId") == targetId && body.text("rootObjectiveId") == targetId &&
        ids.length() == 1 && ids.get(0) == targetId)
      RootArchiveOperationResult(targetId, checkedId(body.text("archiveId")))
    }
  }

  override suspend fun restoreEnsureActive(commodoreId: String, targetId: String, rootObjectiveId: String) = operation {
    access(ArchiveRecordsRequest.restore(targetId), commodoreId, targetId, checkedId(rootObjectiveId))
  }

  override suspend fun restoreBatch(entries: List<ArchivedRecordItem>, revision: Long) = operation {
    val byId = entries.associateBy { checkedId(it.rootObjectiveId) }
    val allowed = owners()
    require(entries.isNotEmpty() && entries.size == byId.size && revision >= 0 &&
      entries.all { it.commodoreId in allowed && it.rootObjectiveId == it.targetId })
    request(ArchiveRecordsRequest.restoreBatch(byId.keys.sorted(), revision)) { body, _ ->
      val records = body.getJSONArray("objectiveRecords").objects()
      require(body.getLong("revision") > revision && records.size == byId.size &&
        records.map { it.text("id") }.toSet() == byId.keys)
      for (record in records) {
        val entry = byId.getValue(record.text("id"))
        require(record.matches(entry.rootObjectiveId, entry.commodoreId) && record.opt("restoredDormant") == true)
      }
    }
  }

  override suspend fun undoRootArchive(commodoreId: String, targetId: String, archiveId: String) = operation {
    access(ArchiveRecordsRequest.undo(targetId, archiveId), commodoreId, targetId, targetId)
    Unit
  }

  private suspend fun access(call: ArchiveRecordsRequest, owner: String, target: String, root: String) =
    request(call, owner) { body, _ ->
      val returned = body.getJSONArray("objectiveRecords")
      require(body.text("targetId") == target && body.text("rootObjectiveId") == root && returned.length() == 1)
      val record = returned.getJSONObject(0)
      val ids = body.getJSONArray("restoredIds")
      require(record.matches(root, owner) && (ids.length() == 0 ||
        (ids.length() == 1 && ids.get(0) == root)))
      RestoreOperationResult(target, root, if (ids.length() == 0) emptyList() else listOf(root))
    }
}

private fun JSONArray.objects() = List(length()) { getJSONObject(it) }
private fun JSONObject.text(key: String) = get(key) as String
private fun JSONObject.matches(root: String, owner: String) =
  isNull("parentObjectiveId") && text("id") == root && text("commodoreId") == owner

private fun JSONObject.isArchivedBy(owner: String) = text("commodoreId") == owner &&
  opt("archived") == true && isNull("removed") && (isNull("recorded") || opt("recorded") == true)

private fun JSONObject.optExecutionMode(): String? =
  (opt("executionMode") as? String)?.trim()?.takeIf { it.isNotEmpty() }

private fun JSONObject.completion(owner: String): ArchivedFinishedItem? {
  if (!isArchivedBy(owner)) return null
  val done = optJSONObject("done") ?: return null
  val id = checkedId(text("id"))
  return ArchivedFinishedItem(
    commodoreId = owner,
    objectiveId = id,
    title = text("title"),
    detail = opt("brief") as? String,
    completedAt = done.getLong("at"),
    avatarObjectiveId = id,
    hasSession = opt("hasSession") == true,
    executionMode = optExecutionMode(),
  )
}
