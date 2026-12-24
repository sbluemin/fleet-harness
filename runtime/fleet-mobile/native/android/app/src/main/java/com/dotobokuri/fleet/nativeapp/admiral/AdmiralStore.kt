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
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreOutgoingReference
import com.dotobokuri.fleet.nativeapp.conversation.REFERENCE_MARK
import com.dotobokuri.fleet.nativeapp.conversation.ReferenceDocument
import com.dotobokuri.fleet.nativeapp.conversation.putCommodoreReferences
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

internal class AdmiralFailure(val code: String, val rev: Int? = null) : Exception()

/** A refusal can carry the delegation that already replaced this one; keep it next to the code. */
internal fun refusalCode(body: JSONObject): String {
  val next = body.str("retriedBy")
  return body.str("error").let { if (it == ALREADY_RETRIED && next.isNotEmpty()) "$it:$next" else it }
}

internal suspend fun ConsoleJSONResponse.json(): JSONObject = withContext(Dispatchers.Default) {
  if (status !in 200..299) {
    val failure = runCatching {
      val bodyJson = JSONObject(body.decodeToString())
      val rev = if (bodyJson.has("rev") && !bodyJson.isNull("rev")) bodyJson.optInt("rev") else null
      AdmiralFailure(refusalCode(bodyJson), rev)
    }.getOrElse { AdmiralFailure("") }
    throw failure
  }
  JSONObject(body.decodeToString())
}

internal const val MAX_MESSAGE = 16_000

/** The composer carries a TaskForce as a crew chip; only the wire needs its own kind. */
internal fun admiralReferences(references: List<CommodoreOutgoingReference>): JSONArray {
  val rows = JSONObject().putCommodoreReferences(references).getJSONArray("references")
  for (index in 0 until rows.length()) {
    val row = rows.optJSONObject(index) ?: continue
    val id = row.str("id")
    if (row.str("kind") == "commodore" && id.startsWith(TASKFORCE)) {
      row.put("kind", "taskforce").put("id", id.removePrefix(TASKFORCE))
    }
  }
  return rows
}

internal class AdmiralStore(
  val session: ConsoleSessionHandle,
  private val scope: CoroutineScope,
  strings: AttachmentStrings,
) {
  var ko = false
  val attachments = AttachmentComposerState(scope, transport = session, strings = strings)
  var draft by mutableStateOf(ReferenceDocument())
  /** Bumps on every send so the transcript returns to the newest row even when scrolled up. */
  var sends by mutableIntStateOf(0)
    private set
  /** Bumps when Activity points at the approval card. */
  var approvalFocus by mutableIntStateOf(0)
    private set
  var approvalErrors by mutableStateOf(emptyMap<String, String>())
    private set
  var advanceErrors by mutableStateOf(emptyMap<String, String>())
    private set
  var recalled by mutableStateOf<JSONObject?>(null)
  var enabled by mutableStateOf<Boolean?>(null)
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
  var composingPlan by mutableStateOf(false)
    private set
  /** Set only by this screen: resuming a plan or sending its first message. A plan started elsewhere never sets it. */
  private var planStageRequested by mutableStateOf(false)
  var planWaitingSince by mutableStateOf<Long?>(null)
    private set
  var planError by mutableStateOf<String?>(null)
  var composerFocusNonce by mutableLongStateOf(0L)
    private set
  val activePlan: AdmiralPlan?
    get() = state.plan?.takeIf { planStageRequested }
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
    draft = ReferenceDocument.fromPlainText(text.replace(REFERENCE_MARK.toString(), ""))
  }

  /** An OpenUI draft joins what the person already wrote. Chips keep their offsets because text only grows. */
  fun appendDraft(text: String) {
    val clean = text.replace(REFERENCE_MARK.toString(), "")
    val current = draft.value.text
    if (current.isBlank()) return fill(clean)
    val next = "$current\n$clean"
    if (next.length <= MAX_MESSAGE) draft = draft.copy(value = TextFieldValue(next, TextRange(next.length)))
  }

  fun focusApproval() {
    approvalFocus++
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
        // Keep the last known Admiral state until the next settings refresh or socket reconnect.
      }
    }
  }

  fun experiment(value: Boolean, reconnect: Boolean = false) {
    settingsRevision++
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
      draft = ReferenceDocument()
      approvalErrors = emptyMap()
      advanceErrors = emptyMap()
      recalled = null
      state = AdmiralState()
      feed = AdmiralFeed()
      pending = null
      settled = emptySet()
      error = null
      composingPlan = false
      planStageRequested = false
      planWaitingSince = null
      planError = null
    }
  }

  /** Returns to chat without closing the plan, which the server keeps. */
  fun leavePlanStage() {
    if (!planStageRequested) return
    planStageRequested = false
    composingPlan = false
  }

  /**
   * Picks planning, reopening the stage when a plan already exists. Full command turns off here and never comes back
   * on by itself; if it cannot be turned off, the screen stays on full command.
   */
  fun enterPlanning() {
    if (!state.fullCommand) return openPlanning()
    if (!requireFullAccess(onPlan = false)) return
    execute(ConsoleRoute.ADMIRAL_COMMAND) {
      val version = revision
      settle(post(ConsoleRoute.ADMIRAL_COMMAND, JSONObject().put("mode", "ask")), version)
      openPlanning()
    }
  }

  private fun openPlanning() {
    planStageRequested = state.plan != null
    planError = null
    composingPlan = state.plan == null
    if (composingPlan) composerFocusNonce++
  }

  fun exitPlanCompose() {
    composingPlan = false
  }

  private fun requireFullAccess(onPlan: Boolean): Boolean {
    val denied = checkPlanWriteAccess(session.accessGrade) ?: return true
    failPlan(denied, onPlan)
    return false
  }

  /** An open plan shows its own errors. Without one there is no planning screen, so the chat shows them. */
  private fun failPlan(code: String, onPlan: Boolean) {
    if (onPlan && state.plan != null) planError = code else error = code
  }

  suspend fun post(route: ConsoleRoute, body: JSONObject = JSONObject()): JSONObject {
    if (enabled != true || !session.isValid) throw CancellationException()
    return session.post(route, body.toString().encodeToByteArray()).json()
  }

  private fun accept(snapshot: JSONObject) {
    val cut = snapshot.optLong("clearedThrough")
    if (cut < feed.boundary) return
    val prevPlanId = state.plan?.id
    state = state.snapshot(snapshot)
    feed = feed.clearThrough(cut)
    if (state.phase != "turn") {
      feed = feed.copy(live = AdmiralLive())
      planWaitingSince = null
    }
    syncPlanLifecycle(prevPlanId, state.plan?.id)
  }

  /**
   * Returns to chat when the plan on screen ends or gives way to another. A plan that was not there before
   * closes nothing: it may be the one just requested here.
   */
  private fun syncPlanLifecycle(prevPlanId: String?, nextPlanId: String?) {
    if (state.fullCommand) composingPlan = false
    if (nextPlanId == null) {
      planError = null
      planWaitingSince = null
    }
    if (prevPlanId != null && nextPlanId != prevPlanId) {
      planStageRequested = false
      planError = null
      composingPlan = false
    }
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
    val prevPlanId = state.plan?.id
    state = state.apply(event)
    when (event.str("op")) {
      "transcript" -> event.optJSONObject("entry")?.let { feed = feed.append(it) }
      "state" -> {
        feed = feed.clearThrough(state.details.optLong("clearedThrough"))
        if (state.phase != "turn") {
          feed = feed.copy(live = AdmiralLive())
          planWaitingSince = null
        }
        syncPlanLifecycle(prevPlanId, state.plan?.id)
      }
      "run" -> if (state.phase != "turn") {
        feed = feed.copy(live = AdmiralLive())
        planWaitingSince = null
      }
      "plan" -> syncPlanLifecycle(prevPlanId, state.plan?.id)
      "cleared" -> feed = feed.clearThrough(event.optLong("clearedThrough"))
    }
  }

  private fun fail(e: Exception) {
    val code = (e as? AdmiralFailure)?.code
    if (code == "admiral_disabled") experiment(false) else error = code ?: "request_failed"
  }

  fun send(plan: Boolean = false) = send(draft.serializeCommodoreMessage(), fromComposer = true, plan = plan,
    withoutOperations = draft.serializeCommodoreMessage(operationsAsText = true))

  fun send(text: String, plan: Boolean = false) =
    send(text.replace(REFERENCE_MARK.toString(), "").trim() to emptyList(), fromComposer = false, plan = plan)

  private fun send(
    outgoing: Pair<String, List<CommodoreOutgoingReference>>,
    fromComposer: Boolean,
    plan: Boolean,
    withoutOperations: Pair<String, List<CommodoreOutgoingReference>>? = null,
  ) {
    val (message, references) = outgoing
    if (message.isEmpty() || message.length > MAX_MESSAGE || pending != null || enabled != true || !session.isValid) return
    if (!requireFullAccess(onPlan = plan)) return
    val original = draft
    sends++
    if (plan) {
      planStageRequested = true
      planError = null
      planWaitingSince = System.currentTimeMillis()
    }
    execute(ConsoleRoute.ADMIRAL_MESSAGE) {
      try {
        val ids = if (fromComposer) attachments.prepareAttachmentIdsForSend() else emptyList()
        val body = JSONObject().put("text", message).put("language", language)
        if (plan) body.put("plan", true)
        if (ids.isNotEmpty()) body.put("attachmentIds", JSONArray(ids))
        if (references.isNotEmpty()) body.put("references", admiralReferences(references))
        if (fromComposer && attachments.items.value.map { it.uploadedId } != ids) throw AdmiralFailure("attachment_changed")
        val version = revision
        val receipt = try {
          post(ConsoleRoute.ADMIRAL_MESSAGE, body)
        } catch (e: AdmiralFailure) {
          // A Console without operation references refuses the whole message before storing it. Send it once more with their titles.
          if (withoutOperations == null || e.code != "invalid_request" || references.none { it is CommodoreOutgoingReference.Operation }) throw e
          val (plainText, plainReferences) = withoutOperations
          body.put("text", plainText).remove("references")
          if (plainReferences.isNotEmpty()) body.put("references", admiralReferences(plainReferences))
          post(ConsoleRoute.ADMIRAL_MESSAGE, body)
        }
        if (version == revision) state = state.copy(
          run = receipt.optJSONObject("run") ?: state.run,
          star = receipt.optJSONObject("star") ?: state.star,
        )
        receipt.optJSONObject("entry")?.let { feed = feed.append(it) }
        if (fromComposer) {
          if (draft.value.text == original.value.text && draft.keys == original.keys) draft = ReferenceDocument()
          attachments.clearSentAttachments(ids)
        }
        if (plan) {
          composingPlan = false
          // If SSE op:"plan" has not arrived before the HTTP receipt, pull the snapshot so the planning screen opens at once.
          if (state.plan == null) reload()
        }
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        if (plan) {
          planWaitingSince = null
          val code = (e as? AdmiralFailure)?.code
          if (code == "admiral_disabled") {
            experiment(false)
          } else {
            // Stop waiting for a plan that never opened, or one started elsewhere would cover the chat.
            if (state.plan == null) planStageRequested = false
            failPlan(code?.ifEmpty { null } ?: "request_failed", onPlan = true)
          }
        } else {
          throw e
        }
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
      settle(result.optJSONObject("state") ?: result, version)
    }
  }

  /** Events that arrived during the request are newer than its snapshot; re-read instead of going back. */
  private fun settle(snapshot: JSONObject, version: Long) {
    if (revision == version) accept(snapshot)
    else if (snapshot.optLong("updatedAt") > state.details.optLong("updatedAt")) reload()
  }

  fun command(mode: String) {
    if (!requireFullAccess(onPlan = false)) return
    composingPlan = false
    change(ConsoleRoute.ADMIRAL_COMMAND, JSONObject().put("mode", mode))
  }

  fun editPlan(
    planId: String,
    rev: Int,
    edit: AdmiralPlanEdit,
    onResult: ((String?) -> Unit)? = null,
  ) {
    if (!requireFullAccess(onPlan = true)) {
      onResult?.invoke("monitoring_read_only")
      return
    }
    val isOption = edit is AdmiralPlanEdit.Option
    execute(ConsoleRoute.ADMIRAL_PLAN_EDIT) {
      planError = null
      if (isOption) planWaitingSince = System.currentTimeMillis()
      val version = revision
      try {
        val body = JSONObject()
          .put("planId", planId)
          .put("rev", rev)
          .put("edit", edit.toJson())
        settle(post(ConsoleRoute.ADMIRAL_PLAN_EDIT, body), version)
        planError = null
        onResult?.invoke(null)
      } catch (e: CancellationException) {
        throw e
      } catch (e: AdmiralFailure) {
        if (isOption) planWaitingSince = null
        if (e.code == "admiral_disabled") {
          experiment(false)
          return@execute
        }
        val code = e.code.ifEmpty { "request_failed" }
        if (code in listOf("proposal_expired", "plan_changed", "unknown_plan", "unknown_ship", "ship_set_aside")) {
          reload()
        }
        planError = code
        onResult?.invoke(code)
      } catch (_: Exception) {
        if (isOption) planWaitingSince = null
        planError = "request_failed"
        onResult?.invoke("request_failed")
      }
    }
  }

  fun undoPlan(
    planId: String,
    moveId: String? = null,
    onResult: ((String?) -> Unit)? = null,
  ) {
    if (!requireFullAccess(onPlan = true)) {
      onResult?.invoke("monitoring_read_only")
      return
    }
    execute(ConsoleRoute.ADMIRAL_PLAN_UNDO) {
      planError = null
      val version = revision
      try {
        val body = JSONObject().put("planId", planId).apply {
          if (!moveId.isNullOrEmpty()) put("moveId", moveId)
        }
        settle(post(ConsoleRoute.ADMIRAL_PLAN_UNDO, body), version)
        planError = null
        onResult?.invoke(null)
      } catch (e: CancellationException) {
        throw e
      } catch (e: AdmiralFailure) {
        if (e.code == "admiral_disabled") {
          experiment(false)
          return@execute
        }
        val code = e.code.ifEmpty { "request_failed" }
        if (code in listOf("unknown_plan", "unknown_move")) reload()
        planError = code
        onResult?.invoke(code)
      } catch (_: Exception) {
        planError = "request_failed"
        onResult?.invoke("request_failed")
      }
    }
  }

  /**
   * Launches the planned operation using the exact [rev] reviewed by the person.
   * Never auto-retries on `409 plan_changed`; refreshes state and returns [PlanLaunchResult.Conflict].
   */
  fun launchPlan(
    planId: String,
    rev: Int,
    onResult: (PlanLaunchResult) -> Unit,
  ) {
    if (!requireFullAccess(onPlan = true)) {
      onResult(PlanLaunchResult.Failed("monitoring_read_only"))
      return
    }
    execute(ConsoleRoute.ADMIRAL_PLAN_LAUNCH) {
      planError = null
      val version = revision
      try {
        val body = JSONObject().put("planId", planId).put("rev", rev)
        val result = post(ConsoleRoute.ADMIRAL_PLAN_LAUNCH, body)
        settle(result.optJSONObject("state") ?: result, version)
        planStageRequested = false
        planError = null
        planWaitingSince = null
        composingPlan = false
        onResult(PlanLaunchResult.Launched(result.str("taskId")))
      } catch (e: CancellationException) {
        throw e
      } catch (e: AdmiralFailure) {
        if (e.code == "admiral_disabled") {
          experiment(false)
          return@execute
        }
        val code = e.code.ifEmpty { "request_failed" }
        if (code == "plan_changed") {
          reload()
          planError = code
          onResult(PlanLaunchResult.Conflict(e.rev))
        } else {
          if (code in listOf("plan_empty", "unknown_plan")) reload()
          planError = code
          onResult(PlanLaunchResult.Failed(code))
        }
      } catch (_: Exception) {
        planError = "request_failed"
        onResult(PlanLaunchResult.Failed("request_failed"))
      }
    }
  }

  fun closePlan(
    planId: String,
    onResult: ((String?) -> Unit)? = null,
  ) {
    if (!requireFullAccess(onPlan = true)) {
      onResult?.invoke("monitoring_read_only")
      return
    }
    execute(ConsoleRoute.ADMIRAL_PLAN_CLOSE) {
      planError = null
      val version = revision
      try {
        val result = post(ConsoleRoute.ADMIRAL_PLAN_CLOSE, JSONObject().put("planId", planId))
        settle(result, version)
        planStageRequested = false
        planError = null
        planWaitingSince = null
        composingPlan = false
        onResult?.invoke(null)
      } catch (e: CancellationException) {
        throw e
      } catch (e: AdmiralFailure) {
        if (e.code == "admiral_disabled") {
          experiment(false)
          return@execute
        }
        if (e.code == "unknown_plan") {
          reload()
          planStageRequested = false
          planError = null
          planWaitingSince = null
          composingPlan = false
          onResult?.invoke(null)
        } else {
          val code = e.code.ifEmpty { "request_failed" }
          planError = code
          onResult?.invoke(code)
        }
      } catch (_: Exception) {
        planError = "request_failed"
        onResult?.invoke("request_failed")
      }
    }
  }

  /** A refused approval stays on screen with its reason, exactly like the card the server keeps. */
  fun decide(approvalId: String, approve: Boolean) {
    if (state.approvals.none { it.str("id") == approvalId }) return
    execute(ConsoleRoute.ADMIRAL_APPROVAL) {
      approvalErrors = approvalErrors - approvalId
      val version = revision
      try {
        settle(post(ConsoleRoute.ADMIRAL_APPROVAL, JSONObject().put("id", approvalId).put("approve", approve)), version)
      } catch (e: AdmiralFailure) {
        if (e.code == "admiral_disabled") throw e
        val code = operationErrorCode(e.code, "approval_failed")
        if (code == "unknown_approval") {
          reload()
          error = code
        } else approvalErrors = approvalErrors + (approvalId to code)
      } catch (e: CancellationException) {
        throw e
      } catch (_: Exception) {
        approvalErrors = approvalErrors + (approvalId to "approval_failed")
      }
    }
  }

  fun advance(operationId: String) = execute(ConsoleRoute.ADMIRAL_ADVANCE) {
    advanceErrors = advanceErrors - operationId
    val version = revision
    try {
      settle(post(ConsoleRoute.ADMIRAL_ADVANCE, JSONObject().put("taskId", operationId)), version)
    } catch (e: AdmiralFailure) {
      if (e.code == "admiral_disabled") throw e
      if (e.code in listOf("operation_not_held", "unknown_task")) reload()
      advanceErrors = advanceErrors + (operationId to operationErrorCode(e.code, "advance_failed"))
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      advanceErrors = advanceErrors + (operationId to "advance_failed")
    }
  }

  fun recall(operationId: String) = execute(ConsoleRoute.ADMIRAL_RECALL) {
    try {
      recalled = post(ConsoleRoute.ADMIRAL_RECALL, JSONObject().put("taskId", operationId))
      reload()
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      val code = (e as? AdmiralFailure)?.code.orEmpty()
      throw AdmiralFailure(if (code == "admiral_disabled") code else operationErrorCode(code, "recall_failed"))
    }
  }

  /** Reports for one operation, older than [before] when paging. */
  suspend fun reports(operationId: String, before: Long?): JSONObject = post(ConsoleRoute.ADMIRAL_TRANSCRIPT,
    JSONObject().put("reportsOnly", true).put("taskId", operationId).put("limit", 30).apply { before?.let { put("before", it) } })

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
