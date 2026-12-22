package com.dotobokuri.fleet.nativeapp.attention

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import java.util.Locale

/**
 * Bilingual (Korean / English) copy for native attention & approval screens,
 * aligned with `6272638ac` (`pages.ts` & `chrome.ts`).
 */
@Immutable
internal data class AttentionStrings(
  val isKorean: Boolean,
  val sectionTitle: String,
  val seeAll: String,
  val emptyList: String,
  val listNote: String,
  val backContentDescription: String,
  val menuContentDescription: String,
  val badgeAria: (Int) -> String,
  val bannerTitle: (String) -> String,
  val bannerComputer: (String) -> String,
  val bannerOpen: String,
  val bannerDismissAria: String,
  val panelTitle: String,
  val panelHeadCount: (Int) -> String,
  val panelCloseAria: String,
  val panelEmptyTitle: String,
  val panelEmptyBody: String,
  val groupNow: String,
  val groupNowNote: String,
  val groupWaiting: String,
  val groupWaitingNote: String,
  val computerTitle: String,
  val computerFrom: (String) -> String,
  val computerLead: String,
  val computerEffect: String,
  val computerToolsLabel: String,
  val computerRequestedByLabel: String,
  val targetUnresolvedLabel: String,
  val requesterUnresolvedLabel: String,
  val descriptionTargetUnresolvedLabel: String,
  val targetUnresolvedNotice: String,
  val remainingTime: (String) -> String,
  val expiredLabel: String,
  val decline: String,
  val keepAllowing: String,
  val descTitle: String,
  val proposerTo: (String, String) -> String,
  val targetCommodore: (String) -> String,
  val nowLabel: String,
  val afterLabel: String,
  val noneLabel: String,
  val descriptionLoading: String,
  val replacedNotice: String,
  val reject: String,
  val approve: String,
  val askTitle: String,
  val askReasonLabel: String,
  val askMultiSelectHint: String,
  val askSingleSelectHint: String,
  val askCustomInputLabel: String,
  val askCustomInputPlaceholder: String,
  val askSubmit: String,
  val askSubmitting: String,
  val askAnswerAllHint: String,
  val readOnlyNotice: String,
  val lockedNotice: String,
  val endedNotice: String,
  val submittingLabel: String,
  val destinationCommanderAria: String,
  val destinationInformationAria: String,
  val destinationQuestionAria: String,
  val destinationApprovalsAria: String,
  val destinationEntryAria: String,
) {
  val backToList get() = if (isKorean) "목록으로" else "Back to list"
  val openObjective get() = if (isKorean) "목표 열기" else "Open objective"
  val fillPrevious get() = if (isKorean) "이전 답 채우기" else "Fill previous answers"
  val submitError get() = if (isKorean) "전송을 확인하지 못했습니다. 다시 시도해 주세요." else "Couldn’t confirm delivery. Please try again."
  fun progress(done: Int, total: Int) = if (isKorean) "$done/$total 문항 작성됨" else "$done/$total answered"
  fun evidence(labels: String, reason: String): String {
    val answer = if (isKorean) "이전 답 · $labels" else "Previous answer · $labels"
    return if (reason.isBlank()) answer else "$answer · $reason"
  }

  companion object {
    fun forLocale(locale: Locale = Locale.getDefault()): AttentionStrings {
      val ko = locale.language.equals("ko", ignoreCase = true)
      return if (ko) korean() else english()
    }

    fun korean(): AttentionStrings = AttentionStrings(
      isKorean = true,
      sectionTitle = "확인 필요",
      seeAll = "모두 보기",
      emptyList = "지금 확인할 것이 없어요.",
      listNote = "허용 요청은 남은 시간이 짧은 순으로 보여요. 답하면 이 목록에서 빠져요.",
      backContentDescription = "뒤로 가기",
      menuContentDescription = "메뉴 열기",
      badgeAria = { count -> "확인 필요 ${count}건" },
      bannerTitle = { title -> if (title.isBlank()) "허용 요청" else "「${title}」 허용 요청" },
      bannerComputer = { time -> "컴퓨터 사용 · ${time} 남음" },
      bannerOpen = "열기",
      bannerDismissAria = "알림 닫기",
      panelTitle = "승인",
      panelHeadCount = { count -> "답할 요청 ${count}건" },
      panelCloseAria = "승인 닫기",
      panelEmptyTitle = "지금 답할 요청이 없어요",
      panelEmptyBody = "컴퓨터 사용 요청이나 사령관 설명 제안이 오면 여기에 모여요.",
      groupNow = "지금 답해 주세요",
      groupNowNote = "시간이 지나면 저절로 거절돼요",
      groupWaiting = "답을 기다려요",
      groupWaitingNote = "답할 때까지 남아요",
      computerTitle = "컴퓨터 사용 요청",
      computerFrom = { title -> "지휘관 · $title" },
      computerLead = "이 컴퓨터의 앱을 조작하려 해요.",
      computerEffect = "계속 허용은 이 목표의 스위치를 켜고, 끌 때까지 유지돼요.",
      computerToolsLabel = "요청 도구",
      computerRequestedByLabel = "요청자",
      targetUnresolvedLabel = "대상 목표 확인 중…",
      requesterUnresolvedLabel = "요청자 확인 중…",
      descriptionTargetUnresolvedLabel = "제안자·대상 사령관 확인 중…",
      targetUnresolvedNotice = "대상이나 요청자를 확인할 수 없어 응답이 비활성화됐어요.",
      remainingTime = { time -> "$time 남음" },
      expiredLabel = "시간 만료",
      decline = "거절",
      keepAllowing = "계속 허용",
      descTitle = "사령관 설명 변경 제안",
      proposerTo = { from, to -> "$from → $to" },
      targetCommodore = { name -> "사령관 $name" },
      nowLabel = "지금",
      afterLabel = "바뀐 뒤",
      noneLabel = "없음",
      descriptionLoading = "기존 설명을 불러오는 중이에요…",
      replacedNotice = "이전 제안을 대신했어요",
      reject = "거절",
      approve = "승인",
      askTitle = "사령관 질문",
      askReasonLabel = "질문 사유",
      askMultiSelectHint = "여러 항목을 고를 수 있어요 (최대 4개)",
      askSingleSelectHint = "하나를 고르거나 직접 입력해 주세요",
      askCustomInputLabel = "직접 입력",
      askCustomInputPlaceholder = "답변을 직접 입력하세요 (최대 150자)",
      askSubmit = "답변 보내기",
      askSubmitting = "보내는 중…",
      askAnswerAllHint = "모든 문항에 선택하거나 직접 입력해야 보낼 수 있어요.",
      readOnlyNotice = "읽기 전용 세션에서는 요청에 응답할 수 없어요.",
      lockedNotice = "이미 처리 중이거나 잠긴 요청이에요.",
      endedNotice = "이미 종료된 요청이에요.",
      submittingLabel = "처리 중…",
      destinationCommanderAria = "목표 상세 열기",
      destinationInformationAria = "목표 정보 열기",
      destinationQuestionAria = "사령관 질문 열기",
      destinationApprovalsAria = "승인 목록 열기",
      destinationEntryAria = "항목 열기",
    )

    fun english(): AttentionStrings = AttentionStrings(
      isKorean = false,
      sectionTitle = "Needs attention",
      seeAll = "See all",
      emptyList = "Nothing needs your attention.",
      listNote = "Permission requests with the least time left come first. Answering removes them from this list.",
      backContentDescription = "Back",
      menuContentDescription = "Open menu",
      badgeAria = { count -> "$count items need attention" },
      bannerTitle = { title -> if (title.isBlank()) "Permission request" else "“$title” permission request" },
      bannerComputer = { time -> "Computer use · $time left" },
      bannerOpen = "Open",
      bannerDismissAria = "Dismiss notice",
      panelTitle = "Approvals",
      panelHeadCount = { count -> "$count to answer" },
      panelCloseAria = "Close approvals",
      panelEmptyTitle = "Nothing to answer right now",
      panelEmptyBody = "Computer use requests and commodore description proposals show up here.",
      groupNow = "Answer now",
      groupNowNote = "Declined on its own when time runs out",
      groupWaiting = "Waiting for an answer",
      groupWaitingNote = "Stays until you answer",
      computerTitle = "Computer use request",
      computerFrom = { title -> "Commander · $title" },
      computerLead = "It wants to operate apps on this computer.",
      computerEffect = "Keep allowing turns this objective's switch on until you turn it off.",
      computerToolsLabel = "Requested tools",
      computerRequestedByLabel = "Requested by",
      targetUnresolvedLabel = "Verifying target objective…",
      requesterUnresolvedLabel = "Verifying requester…",
      descriptionTargetUnresolvedLabel = "Verifying proposer and target commodore…",
      targetUnresolvedNotice = "Target or requester cannot be verified yet, so actions are disabled.",
      remainingTime = { time -> "$time left" },
      expiredLabel = "Expired",
      decline = "Decline",
      keepAllowing = "Keep allowing",
      descTitle = "Commodore description change",
      proposerTo = { from, to -> "$from → $to" },
      targetCommodore = { name -> "Commodore $name" },
      nowLabel = "Now",
      afterLabel = "After",
      noneLabel = "None",
      descriptionLoading = "Loading current description…",
      replacedNotice = "This replaces the previous proposal.",
      reject = "Decline",
      approve = "Approve",
      askTitle = "Commodore question",
      askReasonLabel = "Reason",
      askMultiSelectHint = "Select up to 4 options",
      askSingleSelectHint = "Select one option or type an answer",
      askCustomInputLabel = "Custom answer",
      askCustomInputPlaceholder = "Type your answer (max 150 chars)",
      askSubmit = "Send answers",
      askSubmitting = "Sending…",
      askAnswerAllHint = "Answer every question before sending.",
      readOnlyNotice = "This session is read-only and cannot answer requests.",
      lockedNotice = "This request is currently locked or in progress.",
      endedNotice = "This request has already ended.",
      submittingLabel = "Sending…",
      destinationCommanderAria = "Open objective details",
      destinationInformationAria = "Open objective information",
      destinationQuestionAria = "Open commodore question",
      destinationApprovalsAria = "Open approvals",
      destinationEntryAria = "Open item",
    )
  }
}

@Composable
internal fun rememberAttentionStrings(
  locale: Locale = com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale(),
): AttentionStrings =
  remember(locale.language) { AttentionStrings.forLocale(locale) }

internal fun formatAttentionRemaining(remainingMillis: Long): String {
  val totalSeconds = ((remainingMillis + 999L) / 1000L).coerceAtLeast(0L)
  val minutes = totalSeconds / 60L
  val seconds = totalSeconds % 60L
  return String.format(Locale.US, "%d:%02d", minutes, seconds)
}

internal fun attentionSecondsLeft(expiresAt: Long, nowMillis: Long): Int =
  (((expiresAt - nowMillis) + 999L) / 1000L).coerceAtLeast(0L).toInt()
