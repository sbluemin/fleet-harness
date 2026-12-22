package com.dotobokuri.fleet.nativeapp.taskforce

import java.util.Locale

internal data class TaskForceStrings(
  val isKorean: Boolean,
  val title: String,
  val members: String,
  val memberCount: (Int) -> String,
  val overview: String,
  val topic: String,
  val noTopic: String,
  val pickRecipientAria: String,
  val staleRecipientBlocked: (String) -> String,
  val removeRecipientAria: (String) -> String,
  val earlierUtterances: String,
  val loadingEarlier: String,
  val loading: String,
  val empty: String,
  val noMessage: String,
  val composerAria: String,
  val logAria: String,
  val sendAria: String,
  val sendingAria: String,
  val copyAction: String,
  val jumpLatest: String,
  val jumpLatestAria: String,
  val backAria: String,
  val menuAria: String,
  val detailsAria: String,
  val retry: String,
  val dismiss: String,
  val sendFailed: String,
  val sendUncertain: String,
  val loadFailed: String,
  val roomUnavailableTitle: String,
  val roomUnavailableBody: String,
  val openObjective: String,
  val commodoreFallback: String,
  val departedMember: String,
  val systemCreated: (String) -> String,
  val systemMemberAdded: (String) -> String,
  val systemMemberRemoved: (String) -> String,
  val systemChainPaused: String,
  val systemChainResumed: String,
  val systemClosed: String,
  val systemReopened: String,
  val systemCloseProposed: (String) -> String,
) {
  val replacePrevious get() = if (isKorean) "앞선 요청 대체" else "Replace previous"
  val cancelReplacement get() = if (isKorean) "대체 취소" else "Cancel replacement"
  val newReplies get() = if (isKorean) "여기부터 새 답변" else "New replies"
  val topicChanged get() = if (isKorean) "주제 변경" else "Topic changed"
  val topicCurrent get() = if (isKorean) "당시 주제" else "Topic at this time"
  val topicPrevious get() = if (isKorean) "이전 주제" else "Previous topic"
  val admiral get() = if (isKorean) "제독" else "Admiral"

  fun unread(count: Long) = if (isKorean) "새 답변 $count" else "$count new"
  fun replacing(excerpt: String) = if (isKorean) "대체 중 · $excerpt" else "Replacing · $excerpt"
  fun reference(seq: Long, excerpt: String?, replaces: Boolean): String {
    val text = excerpt?.takeIf { it.isNotBlank() }
    val source = text ?: "#$seq"
    return when {
      replaces && isKorean -> "앞선 요청 대체 · $source"
      replaces -> if (text == null) "Replaces $source" else "Replaces · $source"
      isKorean -> "${source}에 답함"
      else -> if (text == null) "Replying to $source" else "Replying to · $source"
    }
  }

  fun fold(count: Int, names: String, expanded: Boolean) = when {
    expanded && isKorean -> "이전 요청 답변 ${count}건 접기"
    expanded -> "Hide $count replies to previous request"
    isKorean -> "이전 요청 답변 ${count}건 · $names"
    else -> "$count replies to previous request · $names"
  }

  fun progress(kind: TaskForceProgress) = when (kind) {
    TaskForceProgress.REVIEWING -> if (isKorean) "검토 중" else "Reviewing"
    TaskForceProgress.WAITING -> if (isKorean) "전달 대기" else "Waiting to deliver"
    TaskForceProgress.FAILED -> if (isKorean) "전달 오류" else "Delivery failed"
    TaskForceProgress.SILENT -> if (isKorean) "답변 없이 종료" else "Ended without reply"
  }

  fun systemMessage(code: String?, subject: String): String = when (code) {
    "created" -> systemCreated(subject)
    "member-added" -> systemMemberAdded(subject)
    "member-removed" -> systemMemberRemoved(subject)
    "chain-paused" -> systemChainPaused
    "chain-resumed" -> systemChainResumed
    "closed" -> systemClosed
    "reopened" -> systemReopened
    "close-proposed" -> systemCloseProposed(subject)
    else -> subject.ifBlank { title }
  }

  companion object {
    fun forLocale(locale: Locale = Locale.getDefault()): TaskForceStrings =
      if (locale.language.equals("ko", ignoreCase = true)) korean() else english()

    fun korean() = TaskForceStrings(
      isKorean = true,
      title = "태스크포스",
      members = "멤버",
      memberCount = { "${it}명" },
      overview = "세부 정보",
      topic = "주제",
      noTopic = "등록된 주제가 없어요.",
      pickRecipientAria = "수신자 지정",
      staleRecipientBlocked = { "나간 사령관($it)이 수신자로 지정되어 있어요. 제거하거나 다시 고른 뒤 보내세요." },
      removeRecipientAria = { "$it 수신자 제거" },
      earlierUtterances = "이전 발언",
      loadingEarlier = "이전 발언 불러오는 중…",
      loading = "태스크포스를 읽는 중…",
      empty = "아직 발언이 없어요.",
      noMessage = "아직 대화가 없어요.",
      composerAria = "태스크포스에 보내기",
      logAria = "태스크포스 대화",
      sendAria = "보내기",
      sendingAria = "보내는 중",
      copyAction = "복사",
      jumpLatest = "최신",
      jumpLatestAria = "최신 발언으로 이동",
      backAria = "뒤로",
      menuAria = "메뉴",
      detailsAria = "세부 정보",
      retry = "다시 시도",
      dismiss = "닫기",
      sendFailed = "요청을 마치지 못했어요. 입력은 그대로 두었어요. 다시 시도해 주세요.",
      sendUncertain = "전송 결과를 확인하지 못했어요. 입력은 그대로 두었어요. 방에 반영되었는지 확인한 뒤 다시 보내세요.",
      loadFailed = "태스크포스를 불러오지 못했어요.",
      roomUnavailableTitle = "이 태스크포스를 열 수 없어요",
      roomUnavailableBody = "삭제되었거나 접근 권한이 바뀌었어요.",
      openObjective = "열기",
      commodoreFallback = "사령관",
      departedMember = "나간 사령관",
      systemCreated = { "주제 · $it" },
      systemMemberAdded = { "사령관 참여 · $it" },
      systemMemberRemoved = { "사령관 나감 · $it" },
      systemChainPaused = "토론을 잠시 멈췄어요",
      systemChainResumed = "토론을 이어 가요",
      systemClosed = "주제를 마쳤어요",
      systemReopened = "주제를 다시 열었어요",
      systemCloseProposed = { "주제를 마치자고 제안했어요 · $it" },
    )

    fun english() = TaskForceStrings(
      isKorean = false,
      title = "TaskForce",
      members = "Members",
      memberCount = { if (it == 1) "1 member" else "$it members" },
      overview = "Details",
      topic = "Topic",
      noTopic = "No topic set.",
      pickRecipientAria = "Select recipients",
      staleRecipientBlocked = { "Departed recipient ($it) is still selected. Remove or re-select before sending." },
      removeRecipientAria = { "Remove recipient $it" },
      earlierUtterances = "Earlier utterances",
      loadingEarlier = "Loading earlier utterances…",
      loading = "Loading TaskForce…",
      empty = "No utterances yet.",
      noMessage = "No messages yet.",
      composerAria = "Send to TaskForce",
      logAria = "TaskForce conversation",
      sendAria = "Send",
      sendingAria = "Sending",
      copyAction = "Copy",
      jumpLatest = "Latest",
      jumpLatestAria = "Jump to latest",
      backAria = "Back",
      menuAria = "Menu",
      detailsAria = "Details",
      retry = "Try again",
      dismiss = "Dismiss",
      sendFailed = "Couldn't complete this action. Your input has been kept. Try again.",
      sendUncertain = "Delivery couldn't be confirmed. Your input has been kept. Check the room before resending.",
      loadFailed = "Couldn't load this TaskForce.",
      roomUnavailableTitle = "This TaskForce is unavailable",
      roomUnavailableBody = "It may have been removed or your access changed.",
      openObjective = "Open",
      commodoreFallback = "Commodore",
      departedMember = "Former Commodore",
      systemCreated = { "Topic · $it" },
      systemMemberAdded = { "Commodore joined · $it" },
      systemMemberRemoved = { "Commodore left · $it" },
      systemChainPaused = "Discussion paused",
      systemChainResumed = "Discussion resumed",
      systemClosed = "Topic ended",
      systemReopened = "Topic reopened",
      systemCloseProposed = { "Proposed finishing the topic · $it" },
    )
  }
}
