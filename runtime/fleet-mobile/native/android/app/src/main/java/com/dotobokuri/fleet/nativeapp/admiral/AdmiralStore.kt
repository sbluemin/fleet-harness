package com.dotobokuri.fleet.nativeapp.admiral

import androidx.compose.runtime.*
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import com.dotobokuri.fleet.nativeapp.attention.AttentionDecision
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentComposerState
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentStrings
import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject

internal val LocalAdmiral = staticCompositionLocalOf<AdmiralStore?> { null }

@Composable
internal fun rememberAdmiral(
  session: ConsoleSessionHandle,
  bind: (ConsoleSessionHandle, AttachmentStrings) -> AdmiralStore,
): AdmiralStore? {
  val hub = session.conversationEvents ?: return null
  return key(session) {
    val locale = rememberAppLocale()
    val store = remember(session) { bind(session, AttachmentStrings(locale)) }
    SideEffect { store.ko = locale.language == "ko" }
    DisposableEffect(store) {
      val detach = hub.watchAdmiral { frame ->
        when {
          frame == null -> store.refresh()
          frame.enabled != null -> store.experiment(frame.enabled)
          frame.data != null -> store.receive(frame.data)
        }
      }
      store.refresh()
      onDispose { detach() }
    }
    store
  }
}

internal class AdmiralFailure(val code: String) : Exception()

internal suspend fun ConsoleJSONResponse.json(): JSONObject = withContext(Dispatchers.Default) {
  if (status !in 200..299) {
    throw AdmiralFailure(runCatching { JSONObject(body.decodeToString()).str("error") }.getOrDefault(""))
  }
  JSONObject(body.decodeToString())
}

internal class AdmiralStore(
  val session: ConsoleSessionHandle,
  private val scope: CoroutineScope,
  strings: AttachmentStrings,
) {
  var ko = false
  val attachments = AttachmentComposerState(scope, transport = session, strings = strings)
  var draft by mutableStateOf(TextFieldValue())
  var enabled by mutableStateOf<Boolean?>(null)
    private set
  var saving by mutableStateOf(false)
    private set
  var settingError by mutableStateOf(false)
    private set
  var state by mutableStateOf(AdmiralState())
    private set
  var feed by mutableStateOf(AdmiralFeed())
    private set
  var loading by mutableStateOf(false)
    private set
  var pending by mutableStateOf<ConsoleRoute?>(null)
    private set
  private var settled by mutableStateOf(emptySet<AskKey>())
  val asks get() = state.asks.filterNot { it.key in settled }
  var error by mutableStateOf<String?>(null)
  private var generation = 0L
  private var settingsRevision = 0L
  private var revision = 0L
  private var mutation: Job? = null
  private var refreshJob: Job? = null
  private var pageJob: Job? = null
  private var settingsJob: Job? = null
  private var replay: MutableList<JSONObject>? = null
  private val language get() = if (ko) "ko" else "en"

  fun fill(text: String) {
    draft = TextFieldValue(text, TextRange(text.length))
  }

  fun refresh() {
    settingsJob?.cancel()
    val start = settingsRevision
    settingsJob = scope.launch {
      try {
        val experiments = session.readDisplaySettings().json().getJSONObject("experiments")
        if (start == settingsRevision) experiment(experiments.optBoolean("admiral"), reconnect = true)
      } catch (e: CancellationException) {
        throw e
      } catch (_: Exception) {
        if (start == settingsRevision) settingError = true
      }
    }
  }

  fun toggle(value: Boolean) {
    if (saving || !session.isValid) return
    saving = true
    settingError = false
    val start = ++settingsRevision
    scope.launch {
      try {
        val result = session.setAdmiralEnabled(value).json().getJSONObject("state").getJSONObject("experiments")
        if (start == settingsRevision) experiment(result.getBoolean("admiral"))
      } catch (e: CancellationException) {
        throw e
      } catch (_: Exception) {
        settingError = true
      } finally {
        saving = false
      }
    }
  }

  fun experiment(value: Boolean, reconnect: Boolean = false) {
    settingsRevision++
    settingError = false
    if (enabled == value && !reconnect) return
    enabled = value
    if (value) {
      if (reconnect) feed = feed.copy(live = AdmiralLive())
      reload()
    } else {
      generation++
      mutation?.cancel()
      refreshJob?.cancel()
      pageJob?.cancel()
      replay = null
      attachments.discardAll()
      draft = TextFieldValue()
      state = AdmiralState()
      feed = AdmiralFeed()
      pending = null
      settled = emptySet()
      error = null
    }
  }

  suspend fun post(route: ConsoleRoute, body: JSONObject = JSONObject()): JSONObject {
    if (enabled != true || !session.isValid) throw CancellationException()
    return session.post(route, body.toString().encodeToByteArray()).json()
  }

  private fun accept(snapshot: JSONObject) {
    val cut = snapshot.optLong("clearedThrough")
    if (cut < feed.boundary) return
    state = state.snapshot(snapshot)
    feed = feed.clearThrough(cut)
    if (state.phase != "turn") feed = feed.copy(live = AdmiralLive())
  }

  fun reload() {
    if (enabled != true) return
    refreshJob?.cancel()
    error = null
    refreshJob = scope.launch {
      val events = mutableListOf<JSONObject>()
      replay = events
      try {
        val snapshot = post(ConsoleRoute.ADMIRAL_STATE, JSONObject().put("language", language))
        // Deltas arriving while the snapshot is in flight take precedence over that snapshot.
        val live = feed.live
        accept(snapshot)
        events.forEach { state = state.apply(it) }
        if (state.phase == "turn") feed = feed.copy(live = live)
        replay = null
        val version = revision
        try {
          val styleJson = session.readAdmiralStyle().json().optJSONObject("style")
          if (version == revision && styleJson != null) {
            state = state.copy(style = AdmiralStyle.parse(styleJson, state.style))
          }
        } catch (e: CancellationException) {
          throw e
        } catch (_: Exception) {
          // Older hosts may only supply the style on state.
        }
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        fail(e)
      } finally {
        if (replay === events) replay = null
      }
    }
    loadPage(older = false)
  }

  fun loadPage(older: Boolean = true) {
    if (older && (loading || !feed.hasMore)) return
    val body = JSONObject().put("limit", 50)
    if (older) body.put("before", feed.entries.firstOrNull()?.optLong("seq") ?: return)
    pageJob?.cancel()
    loading = true
    pageJob = scope.launch {
      try {
        feed = feed.page(post(ConsoleRoute.ADMIRAL_TRANSCRIPT, body), older)
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        fail(e)
      } finally {
        if (isActive) loading = false
      }
    }
  }

  fun receive(event: JSONObject) {
    if (enabled != true || !session.isValid) return
    if (event.str("op") == "live") {
      event.optJSONObject("event")?.let { feed = feed.copy(live = feed.live.delta(it)) }
      return
    }
    revision++
    replay?.add(event)
    state = state.apply(event)
    when (event.str("op")) {
      "transcript" -> event.optJSONObject("entry")?.let { feed = feed.append(it) }
      "state" -> {
        feed = feed.clearThrough(state.details.optLong("clearedThrough"))
        if (state.phase != "turn") feed = feed.copy(live = AdmiralLive())
      }
      "run" -> if (state.phase != "turn") feed = feed.copy(live = AdmiralLive())
      "cleared" -> feed = feed.clearThrough(event.optLong("clearedThrough"))
    }
  }

  private fun fail(e: Exception) {
    val code = (e as? AdmiralFailure)?.code
    if (code == "admiral_disabled") experiment(false) else error = code ?: "request_failed"
  }

  fun send(text: String = draft.text, fromComposer: Boolean = true) {
    val message = text.trim()
    if (message.isEmpty() || message.length > 16000) return
    val original = draft
    execute(ConsoleRoute.ADMIRAL_MESSAGE) {
      val ids = if (fromComposer) attachments.prepareAttachmentIdsForSend() else emptyList()
      val body = JSONObject().put("text", message).put("language", language)
      if (ids.isNotEmpty()) body.put("attachmentIds", JSONArray(ids))
      if (fromComposer && attachments.items.value.map { it.uploadedId } != ids) throw AdmiralFailure("attachment_changed")
      val version = revision
      val receipt = post(ConsoleRoute.ADMIRAL_MESSAGE, body)
      if (version == revision) state = state.copy(
        run = receipt.optJSONObject("run") ?: state.run,
        star = receipt.optJSONObject("star") ?: state.star,
      )
      receipt.optJSONObject("entry")?.let { feed = feed.append(it) }
      if (fromComposer) {
        if (draft.text == original.text) fill("")
        attachments.clearSentAttachments(ids)
      }
    }
  }

  suspend fun readStyle(): AdmiralStyle {
    if (enabled != true || !session.isValid) throw CancellationException()
    val res = session.readAdmiralStyle().json()
    val parsed = AdmiralStyle.parse(res.optJSONObject("style"), state.style)
    state = state.copy(style = parsed)
    return parsed
  }

  suspend fun saveStyle(style: AdmiralStyle): AdmiralStyle {
    if (enabled != true || !session.isValid) throw CancellationException()
    val res = post(ConsoleRoute.ADMIRAL_STYLE, style.toJson())
    val saved = AdmiralStyle.parse(res.optJSONObject("style"), style)
    state = state.copy(style = saved)
    return saved
  }

  fun change(route: ConsoleRoute, body: JSONObject = JSONObject()) {
    execute(route) {
      val version = revision
      val result = post(route, body)
      if (route == ConsoleRoute.ADMIRAL_CLEAR) feed = feed.clearThrough(result.optLong("clearedThrough"))
      val snapshot = result.optJSONObject("state") ?: result
      if (revision == version) accept(snapshot)
      else if (snapshot.optLong("updatedAt") > state.details.optLong("updatedAt")) reload()
    }
  }

  fun answer(ask: AdmiralAsk, decision: AttentionDecision) {
    if (ask !in asks) return
    val body = ask.answerBody(decision) ?: return
    execute(ConsoleRoute.ADMIRAL_ANSWER_ASK) {
      val version = revision
      try {
        val result = post(ConsoleRoute.ADMIRAL_ANSWER_ASK, body)
        if (version == revision) accept(result)
        settled = (settled + ask.key).toList().takeLast(200).toSet()
      } catch (e: AdmiralFailure) {
        if (e.code in staleAsks) {
          settled = (settled + ask.key).toList().takeLast(200).toSet()
          reload()
        }
        throw e
      }
    }
  }

  private fun execute(route: ConsoleRoute, run: suspend () -> Unit) {
    if (pending != null || enabled != true || !session.isValid) return
    pending = route
    error = null
    val epoch = generation
    mutation = scope.launch {
      try {
        run()
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        if (epoch == generation) fail(e)
      } finally {
        if (epoch == generation) pending = null
      }
    }
  }
}
