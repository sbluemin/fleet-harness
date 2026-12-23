package com.dotobokuri.fleet.nativeapp.attention

/** Only a verified session wait belongs here. Board decisions and asks are distinct entries. */
internal data class AttentionObjective(
  val id: String,
  val ownerId: String,
  val title: String,
  val wait: Wait?,
  val executionMode: String? = null,
) {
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
  val objectiveId: String? = null,
  val objectiveTitle: String? = null,
  val executionMode: String? = null,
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
    val seen = mutableSetOf<String>()
    val rows = mutableListOf<AttentionRow>()
    val computer = if (english) "Computer use request" else "컴퓨터 사용 요청"
    val review = if (english) "Review approvals" else "승인 목록 보기"
    val objectivesByKey = objectives.associateBy { it.ownerId to it.id }
    val activeObjectives = mutableSetOf<Pair<String, String>>()
    // Either snapshot can arrive first. Deduplicate requests, but suppress waits by objective.
    for (request in approvals + uses) {
      if (ownerId != null && request.ownerId != ownerId) continue
      val use = request.payload as? AttentionRequest.Payload.Computer ?: continue
      val key = "approval:${request.id}"
      if (use.expiresAt <= now || !seen.add(key)) continue
      val objective = request.ownerId to use.objectiveId
      activeObjectives.add(objective)
      val matchedObj = objectivesByKey[objective]
      val title = matchedObj?.title?.takeIf { it.isNotBlank() }
      rows += AttentionRow(
        id = key,
        title = title ?: computer,
        detail = if (title != null) computer else review,
        expiresAt = use.expiresAt,
        destination = AttentionDestination.Approvals,
        ownerId = request.ownerId,
        objectiveId = use.objectiveId,
        objectiveTitle = title,
        executionMode = matchedObj?.executionMode,
      )
    }
    rows.sortBy { it.expiresAt }
    for (request in approvals) {
      if (ownerId != null && request.ownerId != ownerId) continue
      if (request.payload !is AttentionRequest.Payload.Description) continue
      val key = "approval:${request.id}"
      if (!seen.add(key)) continue
      val title = if (english) "Commodore description change" else "사령관 설명 변경"
      rows += AttentionRow(key, title, review, null, AttentionDestination.Approvals, ownerId = request.ownerId)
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
          objectiveId = entry.objectiveId,
          objectiveTitle = entry.objectiveTitle,
          executionMode = entry.executionMode,
        )
      }
    }
    for (item in objectives) {
      if (ownerId != null && item.ownerId != ownerId) continue
      if (item.wait == null || (item.ownerId to item.id) in activeObjectives) continue
      val key = "op:${item.id}"
      if (!seen.add(key)) continue
      rows += AttentionRow(
        id = key,
        title = item.title,
        detail = if (english) "Waiting for input" else "입력 대기",
        expiresAt = null,
        destination = item.destination,
        ownerId = item.ownerId,
        objectiveId = item.id,
        objectiveTitle = item.title,
        executionMode = item.executionMode,
      )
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
