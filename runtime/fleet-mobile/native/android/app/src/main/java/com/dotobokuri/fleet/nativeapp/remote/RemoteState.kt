package com.dotobokuri.fleet.nativeapp.remote

import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectiveItem
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import org.json.JSONObject

internal enum class RemoteFeed(val path: String, val event: String) {
  BROWSER("/api/v1/browser/objectives/global/state", "browser:state"),
  USE("/api/v1/objective-use", "objective-use:state"),
  PREVIEW("/api/v1/computer-preview/state", "computer-preview:state");

  fun allowed(grade: String) = grade == ConsoleEntry.ACCESS_FULL ||
    (grade == ConsoleEntry.ACCESS_MONITORING && this != PREVIEW)
}

internal data class BrowserHandoff(
  val spaceId: String,
  val spaceLabel: String?,
  val reason: String,
  val expiresAt: Long?,
  val requestedAt: Long?,
  val tabId: String?,
  val tabTitle: String?,
  val actor: String?,
  val kind: String?,
) {
  val commodoreId = spaceId.takeIf { it.startsWith("commodore:") }
    ?.removePrefix("commodore:")?.takeIf { it.isNotBlank() }
}

internal data class PreviewTarget(
  val id: String,
  val commodoreId: String,
  val objectiveId: String?,
  val actor: String?,
  val minimized: Boolean,
  val sending: Boolean,
)

internal data class ComputerUse(
  val objectives: List<String>,
  val commodores: List<String>,
  val actor: String?,
)

internal data class ComputerUser(val name: String?, val commodoreId: String?)

// Computer actors are participant IDs. Only labels obtained from the verified roster/board may be shown.
internal class ComputerDirectory(
  private val roster: List<CommodoreItem>,
  private val boards: List<HomeActiveObjectiveItem>,
) {
  private fun String?.label(id: String?) = this?.trim()?.takeIf {
    it.isNotEmpty() && it != id && !uuid.matches(it)
  }

  fun user(actor: String?, objective: String?, owner: String?): ComputerUser {
    val actorBoard = actor?.let { id ->
      boards.find {
        (owner == null || it.commodoreId == owner) && (objective == null || it.id == objective) &&
          (it.id == id || id in it.memberRoles)
      }
    }
    val board = actorBoard ?: boards.find { it.id == objective && (owner == null || it.commodoreId == owner) }
    val actorOwner = roster.find { it.id == actor && (owner == null || it.id == owner) }
    val id = owner ?: actorBoard?.commodoreId ?: actorOwner?.id ?: board?.commodoreId
    val role = actorBoard?.memberRoles?.get(actor).label(actor)
    val resolvedBoard = actorBoard ?: board
    val title = resolvedBoard?.title.label(resolvedBoard?.id)
    val roleWithTitle = when {
      role != null && title != null -> "$role · $title"
      role != null -> role
      else -> null
    }
    val name = roleWithTitle
      ?: title
      ?: actorOwner?.name.label(actor)
      ?: roster.find { it.id == id }?.name.label(id)
      ?: board?.commodoreName.label(id)
    return ComputerUser(name.label(actor), id)
  }

  companion object {
    private val uuid = Regex("(?i)[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}")
  }
}

internal data class RemoteState(
  val handoffs: List<BrowserHandoff> = emptyList(),
  val use: ComputerUse? = null,
  val targets: List<PreviewTarget> = emptyList(),
) {
  fun users(directory: ComputerDirectory): List<ComputerUser> {
    val current = use ?: return emptyList()
    val users = current.commodores.map { directory.user(current.actor, null, it) } +
      current.objectives.map { objective ->
        val target = targets.find { it.objectiveId == objective }
        directory.user(current.actor ?: target?.actor, objective, target?.commodoreId)
      }
    return users.distinct().ifEmpty { listOfNotNull(current.actor?.let { directory.user(it, null, null) }) }
  }
}

private fun JSONObject.text(key: String) = (opt(key) as? String)?.trim()?.takeIf { it.isNotEmpty() }
private fun JSONObject.millis(key: String) = (opt(key) as? Number)?.toLong()?.coerceAtLeast(0)
private fun JSONObject.objects(key: String): List<JSONObject> {
  val list = optJSONArray(key) ?: return emptyList()
  return (0 until list.length()).mapNotNull { list.optJSONObject(it) }
}
private fun JSONObject.ids(key: String): List<String> {
  val list = optJSONArray(key) ?: return emptyList()
  return (0 until list.length()).mapNotNull { (list.opt(it) as? String)?.takeIf(String::isNotBlank) }
}

// Keep only presentation fields. Never retain browser URLs, raw tab records or frame data here.
internal fun RemoteFeed.decode(data: JSONObject, streamed: Boolean): RemoteState? = when (this) {
  RemoteFeed.BROWSER -> if (streamed && data.text("browserId") != "global") null else {
    val tabs = data.objects("tabs")
    RemoteState(handoffs = data.objects("spaces").mapNotNull { space ->
      if (space.text("control") != "user") return@mapNotNull null
      val id = space.text("id") ?: return@mapNotNull null
      val attention = space.optJSONObject("attention") ?: return@mapNotNull null
      val reason = attention.text("reason") ?: return@mapNotNull null
      val tab = attention.text("tabId")
      BrowserHandoff(
        id, space.text("label"), reason, attention.millis("expiresAt"), attention.millis("requestedAt"),
        tab, attention.text("tabTitle") ?: tab?.let { tabs.find { t -> t.text("id") == tab }?.text("title") },
        attention.text("actor"), attention.text("kind")?.takeIf { it == "general" || it == "login" },
      )
    }.distinctBy { it.spaceId })
  }
  RemoteFeed.USE -> RemoteState(use = ComputerUse(
    data.ids("computer"), data.ids("computerCommodores"), data.text("computerActor"),
  ))
  RemoteFeed.PREVIEW -> {
    val sending = data.opt("sending") == true
    val targets = if (data.has("targets")) data.objects("targets") else listOfNotNull(data.optJSONObject("target"))
    RemoteState(targets = targets.mapNotNull { target ->
      val id = target.text("id") ?: return@mapNotNull null
      val owner = target.text("commodoreId") ?: return@mapNotNull null
      PreviewTarget(id, owner, target.text("objectiveId"), target.text("actor"), target.opt("minimized") == true, sending)
    }.distinctBy { it.id })
  }
}

/** One generation per event socket. A streamed snapshot supersedes only its own GET. */
internal class RemoteStateStore(
  private val grade: String,
  private val read: suspend (RemoteFeed) -> ConsoleJSONResponse,
) {
  private val mutable = MutableStateFlow(RemoteState())
  val state = mutable.asStateFlow()
  private val initial = mutableMapOf<RemoteFeed, Job>()
  private var generation = 0L
  private var connected = false

  @Synchronized fun open(scope: CoroutineScope) {
    reset()
    connected = true
    val token = generation
    for (feed in RemoteFeed.entries.filter { it.allowed(grade) }) {
      initial[feed] = scope.launch(Dispatchers.Default) {
        try {
          val result = read(feed)
          if (result.status != 200) return@launch
          val value = feed.decode(JSONObject(result.body.decodeToString()), streamed = false) ?: return@launch
          synchronized(this@RemoteStateStore) {
            if (generation == token && initial.remove(feed) != null) apply(feed, value)
          }
        } catch (cancel: CancellationException) {
          throw cancel
        } catch (_: Exception) {
          // Wait for the next state event or reconnect. Never retry denied snapshots.
        }
      }
    }
  }

  @Synchronized fun stream(feed: RemoteFeed, value: RemoteState) {
    if (!connected || !feed.allowed(grade)) return
    initial.remove(feed)?.cancel()
    apply(feed, value)
  }

  private fun apply(feed: RemoteFeed, value: RemoteState) {
    val old = mutable.value
    mutable.value = when (feed) {
      RemoteFeed.BROWSER -> old.copy(handoffs = value.handoffs)
      RemoteFeed.USE -> old.copy(use = value.use)
      RemoteFeed.PREVIEW -> old.copy(targets = value.targets)
    }
  }

  @Synchronized fun expireHandoffs(now: Long) {
    val old = mutable.value
    mutable.value = old.copy(handoffs = old.handoffs.filter { it.expiresAt == null || it.expiresAt > now })
  }

  @Synchronized fun unavailable(target: PreviewTarget) {
    val old = mutable.value
    mutable.value = old.copy(targets = old.targets - target)
  }

  @Synchronized fun reset() {
    generation++
    connected = false
    mutable.value = RemoteState()
    initial.values.forEach { it.cancel() }
    initial.clear()
  }
}
