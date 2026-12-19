package com.dotobokuri.fleet.nativeapp.attention

/** Only a verified session wait belongs here. Board decisions and asks are distinct entries. */
internal data class AttentionObjective(val id: String, val ownerId: String, val title: String, val wait: Wait?) {
  sealed interface Wait {
    data object Commander : Wait
    data class Participant(val id: String) : Wait
  }
  val destination get() = AttentionDestination.Commander(ownerId, id)
}

internal data class AttentionFeedEntry(
  val entryId: String,
  val itemId: String,
  val title: String,
  val detail: String,
  val destination: AttentionDestination,
  val ownerName: String? = null,
  val badgeLabel: String? = null,
  val isReview: Boolean = false,
) {
  val ownerId get() = when (destination) {
    is AttentionDestination.Commander -> destination.ownerId
    is AttentionDestination.Information -> destination.ownerId
    is AttentionDestination.Question -> destination.ownerId
    is AttentionDestination.Entry -> destination.ownerId
    AttentionDestination.Approvals -> null
  }
}

internal class AttentionFeed(
  val objectives: List<AttentionObjective>,
  val uses: List<AttentionRequest>,
  val approvals: List<AttentionRequest>,
  val entries: List<AttentionFeedEntry>,
) {
  /** Pass an owner only on the sessions screen. Home and More share the entire result. */
  fun rows(ownerId: String? = null, now: Long, english: Boolean): List<AttentionRow> {
    val deadlines = mutableMapOf<Pair<String, String>, Long>()
    for (request in uses) {
      val use = request.payload as? AttentionRequest.Payload.Computer ?: continue
      if (use.expiresAt <= now) continue
      val key = request.ownerId to use.objectiveId
      deadlines[key] = minOf(deadlines[key] ?: Long.MAX_VALUE, use.expiresAt)
    }
    val seen = mutableSetOf<String>()
    val urgent = mutableListOf<AttentionRow>()
    val waiting = mutableListOf<AttentionRow>()
    val computer = if (english) "Computer use" else "컴퓨터 사용 요청"
    for (item in objectives) {
      if (ownerId != null && item.ownerId != ownerId) continue
      val key = "op:${item.id}"
      if (!seen.add(key)) continue
      val deadline = deadlines[item.ownerId to item.id]
      if (deadline != null) {
        urgent += AttentionRow(key, item.title, computer, deadline, item.destination)
      } else if (item.wait != null) {
        waiting += AttentionRow(key, item.title, if (english) "Waiting for input" else "입력 대기", null, item.destination)
      }
    }
    urgent.sortBy { it.expiresAt }
    val rows = urgent.apply { addAll(waiting) }
    // The same request can open its objective and the global panel. These are not duplicate routes.
    for (request in approvals) {
      if (ownerId != null && request.ownerId != ownerId) continue
      val key = "approval:${request.id}"
      val (title, expiresAt) = when (val payload = request.payload) {
        is AttentionRequest.Payload.Computer -> if (payload.expiresAt > now) computer to payload.expiresAt else continue
        is AttentionRequest.Payload.Description -> (if (english) "Commodore description change" else "사령관 설명 변경") to null
        is AttentionRequest.Payload.Ask -> continue
      }
      if (!seen.add(key)) continue
      rows += AttentionRow(key, title, if (english) "Review approvals" else "승인 목록 보기", expiresAt, AttentionDestination.Approvals)
    }
    for (entry in entries) {
      if (ownerId != null && entry.ownerId != ownerId) continue
      val key = "plugin:${entry.entryId}:${entry.itemId}"
      if (seen.add(key)) {
        rows += AttentionRow(
          id = key,
          title = entry.title,
          detail = entry.detail,
          expiresAt = null,
          destination = entry.destination,
          ownerId = entry.ownerId,
          ownerName = entry.ownerName,
          badgeLabel = entry.badgeLabel,
          isReview = entry.isReview,
        )
      }
    }
    return rows
  }
}

/** Per-window presentation only. Dismissal and timeout never mutate the shared pending set. */
internal class AttentionBannerState {
  private var previous: Set<String>? = null
  var request: AttentionRequest? = null
    private set
  var hideAt = 0L
    private set

  fun update(uses: List<AttentionRequest>, viewing: String?, now: Long) {
    val old = previous
    previous = uses.mapTo(mutableSetOf()) { it.id }
    if (old == null) return
    val eligible = uses.filter {
      val use = it.payload as? AttentionRequest.Payload.Computer
      use != null && use.objectiveId != viewing && use.expiresAt > now
    }
    val latest = eligible.lastOrNull { it.id !in old }
    if (latest != null) {
      request = latest
      hideAt = now + 6_000
    } else {
      request = if (now < hideAt) eligible.firstOrNull { it.id == request?.id } else null
    }
  }

  fun dismiss(id: String) {
    if (request?.id == id) request = null
  }
}
