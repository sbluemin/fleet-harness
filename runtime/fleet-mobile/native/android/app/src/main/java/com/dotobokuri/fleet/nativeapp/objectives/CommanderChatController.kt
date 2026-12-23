package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.data.ConsoleEventFrame
import com.dotobokuri.fleet.nativeapp.data.PinnedAgentChatSocket
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Pure avatar-state resolvers matching iOS `ObjectiveModels.swift` (`avatarStateName`) and
 * `ObjectiveAvatarResolver.memberInput` so Android roster, chat timeline, and `@` deck match 1:1.
 */
internal fun ObjectiveItem.commanderAvatarState(): String = when (boardColumn) {
  ObjectiveBoardColumn.DONE -> "done"
  ObjectiveBoardColumn.REVIEW -> "awaiting"
  ObjectiveBoardColumn.FRESH -> "fresh"
  ObjectiveBoardColumn.ACTIVE -> if (awaitingHandoff) "awaiting" else "idle"
}

internal fun ObjectiveMemberItem.memberAvatarState(objectiveDone: Boolean): String = when {
  objectiveDone -> "done"
  failed -> "error"
  sessionName != null -> "idle"
  else -> "fresh"
}

internal fun ObjectiveItem.compactableSessionCount(): Int {
  if (isDone) return 0
  val commanderCount = if (commanderStarted || hasSession) 1 else 0
  val memberCount = members.count { it.sessionName != null }
  return commanderCount + memberCount
}

internal sealed interface CommanderChatTarget {
  data object Commander : CommanderChatTarget
  data class Member(val memberId: String, val role: String) : CommanderChatTarget
  data object Everyone : CommanderChatTarget
  data class Commodore(val commodoreId: String, val name: String) : CommanderChatTarget
}

internal sealed interface CommanderChatTimelineItem {
  val id: String
  val at: Long
  val sessionId: String
  val speakerName: String
  val isCommander: Boolean

  data class HumanBubble(
    override val id: String,
    override val at: Long,
    override val sessionId: String,
    override val speakerName: String,
    override val isCommander: Boolean,
    val text: String,
    val targetLabel: String,
    val byLabel: String? = null,
    val originObjectiveId: String? = null,
    val attachmentCount: Int = 0,
  ) : CommanderChatTimelineItem

  data class AgentBubble(
    override val id: String,
    override val at: Long,
    override val sessionId: String,
    override val speakerName: String,
    override val isCommander: Boolean,
    val text: String,
    val isStreaming: Boolean = false,
  ) : CommanderChatTimelineItem

  data class ToolActivity(
    override val id: String,
    override val at: Long,
    override val sessionId: String,
    override val speakerName: String,
    override val isCommander: Boolean,
    val name: String,
    val detail: String,
    val ok: Boolean? = null,
    val summary: String? = null,
  ) : CommanderChatTimelineItem

  data class PeerMessage(
    override val id: String,
    override val at: Long,
    override val sessionId: String,
    override val speakerName: String,
    override val isCommander: Boolean,
    val from: String,
    val text: String,
  ) : CommanderChatTimelineItem

  data class StatusNote(
    override val id: String,
    override val at: Long,
    override val sessionId: String,
    override val speakerName: String,
    override val isCommander: Boolean,
    val text: String,
    val isError: Boolean = false,
  ) : CommanderChatTimelineItem

  data class SettledAskRow(
    override val id: String,
    override val at: Long,
    override val sessionId: String,
    override val speakerName: String,
    override val isCommander: Boolean,
    val ask: AgentChatAsk,
  ) : CommanderChatTimelineItem
}

internal data class CommanderChatProjection(
  val timeline: List<CommanderChatTimelineItem>,
  val openAsks: List<AgentChatAsk>,
  val liveWorkingSessionIds: Set<String>,
)

/**
 * Pure chronological projector for multi-participant commander + member chat journals.
 * Merges history + realtime socket events, coalesces live `text-delta`, tracks open/settled
 * `AgentChatAsk` cards, and resets per-session history on `cleared`.
 */
internal object CommanderChatProjector {
  fun project(
    objective: ObjectiveItem,
    journalsBySession: Map<String, List<AgentChatJournalEntry>>,
    korean: Boolean,
  ): CommanderChatProjection {
    val commanderLabel = if (korean) "지휘관" else "Commander"
    val memberRoles = objective.members.associate { it.id to it.role }

    val items = ArrayList<CommanderChatTimelineItem>()
    val openAsks = ArrayList<AgentChatAsk>()
    val liveWorking = LinkedHashSet<String>()

    for ((sessionId, rawEntries) in journalsBySession) {
      val isCommander = sessionId == objective.id
      val speakerName = if (isCommander) commanderLabel else memberRoles[sessionId] ?: (if (korean) "구성원" else "Member")

      // Find latest `cleared` boundary for this session.
      val clearedIdx = rawEntries.indexOfLast { it.event is AgentChatEvent.Cleared }
      val entries = if (clearedIdx >= 0) rawEntries.subList(clearedIdx + 1, rawEntries.size) else rawEntries

      val deltaBuf = StringBuilder()
      var deltaAt = 0L
      var deltaSeq = 0L
      val toolItemsById = HashMap<String, Int>()
      val asksById = LinkedHashMap<String, Pair<AgentChatAsk, Long>>()
      var sessionWorking = false

      fun flushDelta(streaming: Boolean) {
        val text = deltaBuf.toString()
        if (text.isNotBlank()) {
          items.add(
            CommanderChatTimelineItem.AgentBubble(
              id = "delta:$sessionId:$deltaSeq",
              at = deltaAt,
              sessionId = sessionId,
              speakerName = speakerName,
              isCommander = isCommander,
              text = text,
              isStreaming = streaming,
            ),
          )
        }
        deltaBuf.setLength(0)
      }

      for ((idx, entry) in entries.withIndex()) {
        val ev = entry.event
        when (ev) {
          is AgentChatEvent.TextDelta -> {
            if (deltaBuf.isEmpty()) {
              deltaAt = entry.at
              deltaSeq = if (entry.seq > 0L) entry.seq else idx.toLong()
            }
            deltaBuf.append(ev.text)
            sessionWorking = true
          }
          is AgentChatEvent.Text -> {
            deltaBuf.setLength(0)
            if (ev.text.isNotBlank()) {
              items.add(
                CommanderChatTimelineItem.AgentBubble(
                  id = "text:$sessionId:${entry.seq}:$idx",
                  at = entry.at,
                  sessionId = sessionId,
                  speakerName = speakerName,
                  isCommander = isCommander,
                  text = ev.text,
                  isStreaming = false,
                ),
              )
            }
          }
          is AgentChatEvent.Dispatch -> {
            flushDelta(streaming = false)
            if (ev.text.isNotBlank() || ev.attachmentCount > 0) {
              buildDispatchBubble(
                id = "dispatch:$sessionId:${entry.seq}:$idx",
                at = ev.at ?: entry.at,
                sessionId = sessionId,
                speakerName = speakerName,
                isCommander = isCommander,
                text = ev.text,
                origin = ev.origin,
                attachmentCount = ev.attachmentCount,
                objective = objective,
                commanderLabel = commanderLabel,
                memberRoles = memberRoles,
                journalsBySession = journalsBySession,
                korean = korean,
              )?.let(items::add)
            }
          }
          is AgentChatEvent.TurnInject -> {
            flushDelta(streaming = false)
            if (ev.text.isNotBlank() || ev.attachmentCount > 0) {
              buildDispatchBubble(
                id = "inject:$sessionId:${entry.seq}:$idx",
                at = ev.at ?: entry.at,
                sessionId = sessionId,
                speakerName = speakerName,
                isCommander = isCommander,
                text = ev.text,
                origin = ev.origin,
                attachmentCount = ev.attachmentCount,
                objective = objective,
                commanderLabel = commanderLabel,
                memberRoles = memberRoles,
                journalsBySession = journalsBySession,
                korean = korean,
              )?.let(items::add)
            }
          }
          is AgentChatEvent.Tool -> {
            flushDelta(streaming = false)
            val row = CommanderChatTimelineItem.ToolActivity(
              id = "tool:$sessionId:${ev.id ?: "${entry.seq}:$idx"}",
              at = entry.at,
              sessionId = sessionId,
              speakerName = speakerName,
              isCommander = isCommander,
              name = ev.name,
              detail = ev.detail,
            )
            items.add(row)
            if (!ev.id.isNullOrBlank()) toolItemsById[ev.id] = items.lastIndex
          }
          is AgentChatEvent.ToolResult -> {
            val pos = toolItemsById[ev.id]
            if (pos != null && pos in items.indices) {
              val prev = items[pos] as? CommanderChatTimelineItem.ToolActivity
              if (prev != null) {
                items[pos] = prev.copy(ok = ev.ok, summary = ev.summary.takeIf(String::isNotBlank))
              }
            }
          }
          is AgentChatEvent.ReadMedia -> {
            val label = if (ev.recording) {
              if (korean) "녹화를 확인했어요" else "Viewed recording"
            } else {
              if (korean) "미디어를 확인했어요" else "Viewed media"
            }
            items.add(
              CommanderChatTimelineItem.StatusNote(
                id = "media:$sessionId:${ev.id}:$idx",
                at = entry.at,
                sessionId = sessionId,
                speakerName = speakerName,
                isCommander = isCommander,
                text = "$speakerName · $label",
              ),
            )
          }
          is AgentChatEvent.Received -> {
            flushDelta(streaming = false)
            if (ev.text.isNotBlank()) {
              items.add(
                CommanderChatTimelineItem.PeerMessage(
                  id = "recv:$sessionId:${ev.id.ifBlank { "${entry.seq}:$idx" }}",
                  at = ev.at ?: entry.at,
                  sessionId = sessionId,
                  speakerName = speakerName,
                  isCommander = isCommander,
                  from = ev.from.ifBlank { speakerName },
                  text = ev.text,
                ),
              )
            }
          }
          is AgentChatEvent.Ask -> {
            flushDelta(streaming = false)
            sessionWorking = false
            val ask = AgentChatAsk(
              id = ev.id,
              form = ev.form,
              questions = ev.questions,
              plan = ev.plan,
              truncated = ev.truncated,
              sessionId = sessionId,
              speakerName = speakerName,
              isCommander = isCommander,
            )
            asksById[ev.id] = ask to entry.at
          }
          is AgentChatEvent.AskSettled -> {
            val existing = asksById.remove(ev.id)
            if (existing != null) {
              val settled = existing.first.copy(outcome = ev.outcome, answers = ev.answers)
              items.add(
                CommanderChatTimelineItem.SettledAskRow(
                  id = "ask-settled:$sessionId:${ev.id}",
                  at = entry.at,
                  sessionId = sessionId,
                  speakerName = speakerName,
                  isCommander = isCommander,
                  ask = settled,
                ),
              )
            }
          }
          is AgentChatEvent.TurnStart -> {
            sessionWorking = true
          }
          is AgentChatEvent.TurnEnd -> {
            val hadDelta = deltaBuf.isNotBlank()
            flushDelta(streaming = false)
            sessionWorking = false
            if (!hadDelta && !ev.answer.isNullOrBlank()) {
              val lastAgent = items.lastOrNull { it.sessionId == sessionId } as? CommanderChatTimelineItem.AgentBubble
              if (lastAgent == null || lastAgent.text.trim() != ev.answer.trim()) {
                items.add(
                  CommanderChatTimelineItem.AgentBubble(
                    id = "turn-answer:$sessionId:${entry.seq}:$idx",
                    at = entry.at,
                    sessionId = sessionId,
                    speakerName = speakerName,
                    isCommander = isCommander,
                    text = ev.answer,
                    isStreaming = false,
                  ),
                )
              }
            }
            if (ev.stopped) {
              items.add(
                CommanderChatTimelineItem.StatusNote(
                  id = "stopped:$sessionId:${entry.seq}:$idx",
                  at = entry.at,
                  sessionId = sessionId,
                  speakerName = speakerName,
                  isCommander = isCommander,
                  text = if (korean) "$speakerName · 턴을 멈췄어요" else "$speakerName · Turn stopped",
                ),
              )
            }
          }
          is AgentChatEvent.Command -> {
            items.add(
              CommanderChatTimelineItem.StatusNote(
                id = "cmd:$sessionId:${entry.seq}:$idx",
                at = ev.at ?: entry.at,
                sessionId = sessionId,
                speakerName = speakerName,
                isCommander = isCommander,
                text = "$speakerName · /${ev.name.removePrefix("/")}",
              ),
            )
          }
          is AgentChatEvent.CommandProgress -> {
            val phaseLabel = if (ev.phase == "compacting") {
              if (korean) "컨텍스트를 압축하는 중…" else "Compacting context…"
            } else ev.phase
            items.add(
              CommanderChatTimelineItem.StatusNote(
                id = "cmd-prog:$sessionId:${entry.seq}:$idx",
                at = entry.at,
                sessionId = sessionId,
                speakerName = speakerName,
                isCommander = isCommander,
                text = "$speakerName · $phaseLabel",
              ),
            )
          }
          is AgentChatEvent.CommandEnd -> {
            val summary = ev.summary?.takeIf(String::isNotBlank)
              ?: if (ev.ok) {
                if (korean) "명령 완료" else "Command finished"
              } else {
                if (korean) "명령 실패" else "Command failed"
              }
            items.add(
              CommanderChatTimelineItem.StatusNote(
                id = "cmd-end:$sessionId:${entry.seq}:$idx",
                at = entry.at,
                sessionId = sessionId,
                speakerName = speakerName,
                isCommander = isCommander,
                text = "$speakerName · $summary",
                isError = !ev.ok,
              ),
            )
          }
          is AgentChatEvent.Error -> {
            sessionWorking = false
            items.add(
              CommanderChatTimelineItem.StatusNote(
                id = "err:$sessionId:${entry.seq}:$idx",
                at = entry.at,
                sessionId = sessionId,
                speakerName = speakerName,
                isCommander = isCommander,
                text = "$speakerName · ${CommanderChatProtocol.describeError(ev.code, null, korean, CommanderChatFallbackError.LOAD)}",
                isError = true,
              ),
            )
          }
          AgentChatEvent.Cleared,
          AgentChatEvent.SnapshotEnd,
          AgentChatEvent.Ignored,
          -> Unit
        }
      }

      if (deltaBuf.isNotBlank()) {
        flushDelta(streaming = true)
      }
      if (sessionWorking) {
        liveWorking.add(sessionId)
      }
      for ((ask, _) in asksById.values) {
        openAsks.add(ask)
      }
    }

    items.sortWith(compareBy<CommanderChatTimelineItem> { it.at }.thenBy { it.id })
    return CommanderChatProjection(
      timeline = items,
      openAsks = openAsks,
      liveWorkingSessionIds = liveWorking,
    )
  }

  private fun buildDispatchBubble(
    id: String,
    at: Long,
    sessionId: String,
    speakerName: String,
    isCommander: Boolean,
    text: String,
    origin: AgentChatOrigin,
    attachmentCount: Int,
    objective: ObjectiveItem,
    commanderLabel: String,
    memberRoles: Map<String, String>,
    journalsBySession: Map<String, List<AgentChatJournalEntry>>,
    korean: Boolean,
  ): CommanderChatTimelineItem.HumanBubble? {
    when (origin) {
      is AgentChatOrigin.ObjectiveRecord -> {
        if (origin.roster && origin.objectiveId != sessionId) return null
      }
      is AgentChatOrigin.Human -> {
        val targetId = origin.targetObjectiveId
        if (origin.isCopy && targetId != null && targetId != sessionId && journalsBySession[targetId]?.isNotEmpty() == true) {
          return null
        }
      }
      else -> Unit
    }
    val explicitTargetId = when (origin) {
      is AgentChatOrigin.Human -> origin.targetObjectiveId
      is AgentChatOrigin.Commodore -> origin.targetObjectiveId
      else -> null
    }
    val resolvedIsCommander = if (explicitTargetId != null) explicitTargetId == objective.id else isCommander
    val resolvedTargetLabel = when {
      explicitTargetId == null -> speakerName
      explicitTargetId == objective.id -> commanderLabel
      else -> memberRoles[explicitTargetId] ?: speakerName
    }
    val byLabel = when (origin) {
      is AgentChatOrigin.Human -> null
      is AgentChatOrigin.Commodore -> if (korean) "사령관" else "Commodore"
      is AgentChatOrigin.ObjectiveRecord -> origin.title ?: if (korean) "목표" else "Objective"
      is AgentChatOrigin.Plugin -> when {
        !origin.label.isNullOrBlank() -> origin.label
        origin.pluginId == "objectives" -> if (korean) "목표" else "Objectives"
        else -> if (korean) "플러그인" else "Plugin"
      }
    }
    val originObjectiveId = (origin as? AgentChatOrigin.ObjectiveRecord)?.objectiveId?.takeIf(String::isNotBlank)
    return CommanderChatTimelineItem.HumanBubble(
      id = id,
      at = at,
      sessionId = sessionId,
      speakerName = speakerName,
      isCommander = resolvedIsCommander,
      text = text,
      targetLabel = resolvedTargetLabel,
      byLabel = byLabel,
      originObjectiveId = originObjectiveId,
      attachmentCount = attachmentCount,
    )
  }
}

internal data class CommanderChatUiState(
  val isInitialLoading: Boolean = true,
  val target: CommanderChatTarget = CommanderChatTarget.Commander,
  val timeline: List<CommanderChatTimelineItem> = emptyList(),
  val openAsks: List<AgentChatAsk> = emptyList(),
  val sessionsById: Map<String, AgentSessionSnapshot> = emptyMap(),
  val activeSocketSessionIds: Set<String> = emptySet(),
  val dormantSessionIds: Set<String> = emptySet(),
  val workingSessionIds: Set<String> = emptySet(),
  val isSending: Boolean = false,
  val isStopping: Boolean = false,
  val isCompacting: Boolean = false,
  val answeringAskId: String? = null,
  val bannerNotice: String? = null,
  val bannerIsError: Boolean = false,
) {
  val activeWorkingCount: Int get() = workingSessionIds.size
  val hasAnyActiveStream: Boolean get() = activeSocketSessionIds.isNotEmpty()
}

/**
 * Coordinates initial `chat-history` fetches, per-session pinned `/api/v1/agent/ws` streams,
 * sending (commander / member / broadcast / commodore), stopping, answering asks, and compaction.
 */
internal class CommanderChatController(
  private val scope: CoroutineScope,
  private val session: ConsoleSessionHandle,
  initialObjective: ObjectiveItem,
  initialTarget: CommanderChatTarget,
  private var korean: Boolean,
) {
  private var objective: ObjectiveItem = initialObjective
  private val journals = LinkedHashMap<String, MutableList<AgentChatJournalEntry>>()
  private val socketJobs = LinkedHashMap<String, Job>()
  private val openSockets = ConcurrentHashMap<String, PinnedAgentChatSocket>()
  private val _state = MutableStateFlow(CommanderChatUiState(target = initialTarget))
  val state: StateFlow<CommanderChatUiState> = _state.asStateFlow()

  private var agentWatchDetach: (() -> Unit)? = null
  private var sessionInvalidDetach: (() -> Unit)? = null
  private var disposed = false

  fun start() {
    if (disposed || !session.isValid) return
    sessionInvalidDetach = session.onInvalidate { dispose() }
    val participantIds = participantSessionIds(objective)
    agentWatchDetach = session.conversationEvents?.watchAgents(participantIds) {
      scope.launch { refreshSessionsAndSockets() }
    }
    scope.launch {
      loadInitialHistoryAndStreams()
    }
  }

  fun updateObjective(next: ObjectiveItem, isKorean: Boolean) {
    val prevIds = participantSessionIds(objective)
    objective = next
    korean = isKorean
    val nextIds = participantSessionIds(next)
    if (next.isDone && (_state.value.target is CommanderChatTarget.Member || _state.value.target is CommanderChatTarget.Everyone)) {
      _state.update { it.copy(target = CommanderChatTarget.Commander) }
    }
    if (prevIds != nextIds) {
      agentWatchDetach?.invoke()
      agentWatchDetach = session.conversationEvents?.watchAgents(nextIds) {
        scope.launch { refreshSessionsAndSockets() }
      }
      scope.launch { refreshSessionsAndSockets() }
    } else {
      reproject()
    }
  }

  fun selectTarget(target: CommanderChatTarget) {
    if (objective.isDone && (target is CommanderChatTarget.Member || target is CommanderChatTarget.Everyone)) {
      _state.update {
        it.copy(
          bannerNotice = CommanderChatProtocol.describeError("objective_done", null, korean, CommanderChatFallbackError.SEND),
          bannerIsError = true,
        )
      }
      return
    }
    _state.update { it.copy(target = target) }
  }

  fun dismissBanner() {
    _state.update { it.copy(bannerNotice = null, bannerIsError = false) }
  }

  fun refresh() {
    scope.launch { loadInitialHistoryAndStreams() }
  }

  private fun participantSessionIds(obj: ObjectiveItem): Set<String> = buildSet {
    add(obj.id)
    for (member in obj.members) {
      if (member.sessionName != null) add(member.id)
    }
  }

  private suspend fun loadInitialHistoryAndStreams() {
    if (disposed || !session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL) {
      _state.update { it.copy(isInitialLoading = false) }
      return
    }
    val ids = participantSessionIds(objective)
    val loadedHistories = coroutineScope {
      ids.map { id ->
        async {
          val entries = runCatching { CommanderChatApi.fetchHistory(session, id) }.getOrDefault(emptyList())
          id to entries
        }
      }.awaitAll()
    }
    if (disposed || !session.isValid) return
    synchronized(journals) {
      for ((id, entries) in loadedHistories) {
        if (entries.isNotEmpty() || id !in journals) {
          journals[id] = entries.toMutableList()
        }
      }
    }
    _state.update { it.copy(isInitialLoading = false) }
    reproject()
    refreshSessionsAndSockets()
  }

  private suspend fun refreshSessionsAndSockets() {
    if (disposed || !session.isValid || session.accessGrade != ConsoleEntry.ACCESS_FULL) return
    val ids = participantSessionIds(objective)
    val allSessions = runCatching { ConsoleAgentSessions(session).getSessions() }.getOrNull()
    if (disposed || !session.isValid) return
    if (allSessions != null) {
      val relevant = allSessions.filter { it.sessionId in ids }.associateBy { it.sessionId }
      _state.update { it.copy(sessionsById = relevant) }
      // Connect sockets for active chat sessions not yet connected.
      for ((id, snap) in relevant) {
        if (snap.chatActive && socketJobs[id]?.isActive != true) {
          connectSessionSocket(id)
        }
      }
      // Disconnect sockets for sessions no longer in this objective.
      val stale = socketJobs.keys.filter { it !in ids }
      for (id in stale) {
        socketJobs.remove(id)?.cancel()
        openSockets.remove(id)?.close()
      }
      reproject()
    }
  }

  private fun connectSessionSocket(sessionId: String) {
    if (disposed || !session.isValid) return
    socketJobs[sessionId]?.cancel()
    socketJobs[sessionId] = scope.launch {
      var backoffMs = 1_200L
      while (isActive && !disposed && session.isValid) {
        val ticketResult = try {
          CommanderChatApi.issueTicket(session, sessionId)
        } catch (e: CancellationException) {
          throw e
        } catch (_: Throwable) {
          AgentChatTicketResult.Failed(null, null)
        }
        when (ticketResult) {
          AgentChatTicketResult.NotActive -> {
            // 409 chat_not_active is dormant/read-only, NOT an error.
            _state.update {
              it.copy(
                activeSocketSessionIds = it.activeSocketSessionIds - sessionId,
                dormantSessionIds = it.dormantSessionIds + sessionId,
              )
            }
            return@launch
          }
          is AgentChatTicketResult.Failed -> {
            delay(backoffMs)
            backoffMs = (backoffMs * 2).coerceAtMost(12_000L)
            continue
          }
          is AgentChatTicketResult.Ready -> {
            backoffMs = 1_200L
            val socket = try {
              session.openAgentChatSocket(ticketResult.ticket)
            } catch (e: CancellationException) {
              throw e
            } catch (_: Throwable) {
              delay(backoffMs)
              continue
            }
            openSockets[sessionId] = socket
            var snapshotBuffer: MutableList<AgentChatJournalEntry>? = ArrayList()
            try {
              socket.frames.collect { frame ->
                when (frame) {
                  ConsoleEventFrame.Opened -> {
                    _state.update {
                      it.copy(
                        activeSocketSessionIds = it.activeSocketSessionIds + sessionId,
                        dormantSessionIds = it.dormantSessionIds - sessionId,
                      )
                    }
                  }
                  is ConsoleEventFrame.Text -> {
                    val parsed = withContext(Dispatchers.Default) {
                      CommanderChatProtocol.parseSocketFrame(frame.value, sessionId)
                    } ?: return@collect
                    if (parsed.event is AgentChatEvent.SnapshotEnd) {
                      val buffered = snapshotBuffer
                      snapshotBuffer = null
                      if (buffered != null && buffered.isNotEmpty()) {
                        synchronized(journals) {
                          journals[sessionId] = buffered
                        }
                        reproject()
                      }
                    } else if (snapshotBuffer != null) {
                      snapshotBuffer!!.add(parsed)
                    } else {
                      synchronized(journals) {
                        val list = journals.getOrPut(sessionId) { ArrayList() }
                        if (parsed.seq > 0L && list.any { it.seq == parsed.seq && it.event == parsed.event }) {
                          // Deduplicate replayed seq.
                        } else {
                          list.add(parsed)
                        }
                      }
                      reproject()
                    }
                  }
                }
              }
            } catch (e: CancellationException) {
              throw e
            } catch (_: Throwable) {
              // Socket closed or dropped; reconnect if still active.
            } finally {
              openSockets.remove(sessionId, socket)
              socket.close()
              _state.update { it.copy(activeSocketSessionIds = it.activeSocketSessionIds - sessionId) }
            }
            delay(backoffMs)
            backoffMs = (backoffMs * 2).coerceAtMost(12_000L)
          }
        }
      }
    }
  }

  private fun reproject() {
    val snapshot = synchronized(journals) {
      journals.mapValues { (_, list) -> list.toList() }
    }
    val projection = CommanderChatProjector.project(objective, snapshot, korean)
    _state.update { current ->
      val busyFromSessions = current.sessionsById.values.filter { it.busy }.mapTo(LinkedHashSet()) { it.sessionId }
      busyFromSessions.addAll(projection.liveWorkingSessionIds)
      current.copy(
        timeline = projection.timeline,
        openAsks = projection.openAsks,
        workingSessionIds = busyFromSessions,
      )
    }
  }

  suspend fun sendMessage(
    text: String,
    attachmentIds: List<String>,
    pluginIds: List<String>,
  ): Boolean {
    if (disposed || !session.isValid || _state.value.isSending) return false
    val trimmed = text.trim()
    if (trimmed.isEmpty() && attachmentIds.isEmpty()) return false
    val target = _state.value.target
    if (objective.isDone && (target is CommanderChatTarget.Member || target is CommanderChatTarget.Everyone)) {
      _state.update {
        it.copy(
          bannerNotice = CommanderChatProtocol.describeError("objective_done", null, korean, CommanderChatFallbackError.SEND),
          bannerIsError = true,
        )
      }
      return false
    }
    val lang = if (korean) "ko" else "en"
    _state.update { it.copy(isSending = true, bannerNotice = null, bannerIsError = false) }
    return try {
      when (target) {
        CommanderChatTarget.Commander -> {
          CommanderChatApi.sendCommanderMessage(
            session = session,
            objectiveId = objective.id,
            memberId = null,
            text = trimmed,
            attachmentIds = attachmentIds,
            pluginIds = pluginIds,
            language = lang,
          )
          // Connect socket right after first send if it was dormant/unstarted.
          if (socketJobs[objective.id]?.isActive != true) {
            connectSessionSocket(objective.id)
          }
        }
        is CommanderChatTarget.Member -> {
          CommanderChatApi.sendCommanderMessage(
            session = session,
            objectiveId = objective.id,
            memberId = target.memberId,
            text = trimmed,
            attachmentIds = attachmentIds,
            pluginIds = pluginIds,
            language = lang,
          )
          if (socketJobs[target.memberId]?.isActive != true) {
            connectSessionSocket(target.memberId)
          }
        }
        CommanderChatTarget.Everyone -> {
          val result = CommanderChatApi.sendBroadcast(
            session = session,
            objectiveId = objective.id,
            text = trimmed,
            pluginIds = pluginIds,
            language = lang,
          )
          if (result.allMissed) {
            val notice = formatBroadcastMissedNotice(result.missed)
              ?: CommanderChatProtocol.describeError(null, null, korean, CommanderChatFallbackError.SEND)
            _state.update { it.copy(bannerNotice = notice, bannerIsError = true) }
            return false
          }
          formatBroadcastMissedNotice(result.missed)?.let { partialNotice ->
            _state.update { it.copy(bannerNotice = partialNotice, bannerIsError = false) }
          }
          refreshSessionsAndSockets()
        }
        is CommanderChatTarget.Commodore -> {
          CommanderChatApi.sendCommodoreTagged(
            session = session,
            commodoreId = target.commodoreId,
            objectiveId = objective.id,
            text = trimmed,
            attachmentIds = attachmentIds,
            pluginIds = pluginIds,
            language = lang,
          )
          _state.update {
            it.copy(
              bannerNotice = if (korean) "${target.name} 기록으로 보냈어요." else "Sent to ${target.name}'s conversation.",
              bannerIsError = false,
            )
          }
        }
      }
      true
    } catch (e: CancellationException) {
      throw e
    } catch (e: Throwable) {
      _state.update {
        it.copy(
          bannerNotice = e.toCommanderChatError(korean, CommanderChatFallbackError.SEND),
          bannerIsError = true,
        )
      }
      false
    } finally {
      _state.update { it.copy(isSending = false) }
    }
  }

  private fun formatBroadcastMissedNotice(missed: List<BroadcastTargetOutcome>): String? {
    if (missed.isEmpty()) return null
    fun nameOf(targetId: String): String = when {
      targetId == objective.id -> if (korean) "지휘관" else "Commander"
      else -> objective.members.firstOrNull { it.id == targetId }?.role
        ?: if (korean) "참여자" else "Participant"
    }
    val skipped = missed.filter { it.outcome == "skipped" }.map { nameOf(it.targetId) }
    val failed = missed.filter { it.outcome != "skipped" }.map { nameOf(it.targetId) }
    val parts = buildList {
      if (skipped.isNotEmpty()) {
        val names = skipped.joinToString(", ")
        add(if (korean) "${names}에게는 보내지 않았어요. 실행 중이 아니에요." else "Not sent to $names — not running.")
      }
      if (failed.isNotEmpty()) {
        val names = failed.joinToString(", ")
        add(if (korean) "${names}에게 보내지 못했어요." else "Couldn't reach $names.")
      }
    }
    return parts.takeIf { it.isNotEmpty() }?.joinToString(" ")
  }

  fun stopActiveTurns(singleSessionId: String? = null) {
    if (disposed || !session.isValid || _state.value.isStopping) return
    val lang = if (korean) "ko" else "en"
    _state.update { it.copy(isStopping = true, bannerNotice = null, bannerIsError = false) }
    scope.launch {
      try {
        if (singleSessionId != null) {
          val sock = openSockets[singleSessionId]
          val sentViaWs = sock?.send(CommanderChatProtocol.buildStopWsCommand(UUID.randomUUID().toString())) == true
          if (!sentViaWs) {
            CommanderChatApi.stopSession(session, singleSessionId)
          }
        } else {
          CommanderChatApi.stopAll(session, objective.id, lang)
        }
        refreshSessionsAndSockets()
      } catch (e: CancellationException) {
        throw e
      } catch (e: Throwable) {
        _state.update {
          it.copy(
            bannerNotice = e.toCommanderChatError(korean, CommanderChatFallbackError.STOP),
            bannerIsError = true,
          )
        }
      } finally {
        _state.update { it.copy(isStopping = false) }
      }
    }
  }

  suspend fun answerAsk(
    ask: AgentChatAsk,
    answers: List<String>? = null,
    approve: Boolean = false,
    message: String? = null,
  ): String? {
    if (disposed || !session.isValid || _state.value.answeringAskId != null) return null
    _state.update { it.copy(answeringAskId = ask.id, bannerNotice = null, bannerIsError = false) }
    return try {
      CommanderChatApi.answerAsk(
        session = session,
        sessionId = ask.sessionId,
        askId = ask.id,
        answers = answers,
        approve = approve,
        message = message,
      )
      // Optimistically settle locally if the socket is not yet connected so UI responds immediately.
      if (ask.sessionId !in _state.value.activeSocketSessionIds) {
        val outcome = when {
          approve -> "approved"
          ask.form == "plan" -> "revised"
          answers == null -> "dismissed"
          else -> "answered"
        }
        val pairs = if (answers != null) {
          ask.questions.mapIndexed { idx, q ->
            AgentChatAskAnswerPair(q.header.ifBlank { q.question }, answers.getOrElse(idx) { "" })
          }
        } else emptyList()
        synchronized(journals) {
          journals.getOrPut(ask.sessionId) { ArrayList() }.add(
            AgentChatJournalEntry(
              seq = System.currentTimeMillis(),
              at = System.currentTimeMillis(),
              sessionId = ask.sessionId,
              event = AgentChatEvent.AskSettled(ask.id, outcome, pairs),
            ),
          )
        }
        reproject()
      }
      null
    } catch (e: CancellationException) {
      throw e
    } catch (e: Throwable) {
      e.toCommanderChatError(korean, CommanderChatFallbackError.ANSWER)
    } finally {
      _state.update { it.copy(answeringAskId = null) }
    }
  }

  fun compactSessions() {
    if (disposed || !session.isValid || _state.value.isCompacting) return
    val lang = if (korean) "ko" else "en"
    _state.update { it.copy(isCompacting = true, bannerNotice = null, bannerIsError = false) }
    scope.launch {
      try {
        val result = CommanderChatApi.compact(session, objective.id, lang)
        _state.update {
          it.copy(
            bannerNotice = CommanderChatProtocol.formatCompactResult(result, korean),
            bannerIsError = result.requested == 0,
          )
        }
      } catch (e: CancellationException) {
        throw e
      } catch (e: Throwable) {
        _state.update {
          it.copy(
            bannerNotice = e.toCommanderChatError(korean, CommanderChatFallbackError.COMPACT),
            bannerIsError = true,
          )
        }
      } finally {
        _state.update { it.copy(isCompacting = false) }
      }
    }
  }

  fun dispose() {
    disposed = true
    agentWatchDetach?.invoke()
    agentWatchDetach = null
    sessionInvalidDetach?.invoke()
    sessionInvalidDetach = null
    for (job in socketJobs.values) job.cancel()
    socketJobs.clear()
    for (sock in openSockets.values) sock.close()
    openSockets.clear()
  }
}
