package com.dotobokuri.fleet.nativeapp.commanderchat.ui

import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderMissionVisualState
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderPluginNoticeKind
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderTimelineEntry
import java.util.Locale

/**
 * Bilingual (Korean / English) UI copy for the Commander conversation, mission dock,
 * and group composer. Aligned with `6272638ac` objectives & group chat i18n.
 */
data class CommanderChatStrings(
  val isKorean: Boolean,
  val languageCode: String,
  val backAria: String,
  val objectiveInfoAria: (String) -> String,
  val commandersSheetAria: String,
  val filterAll: String,
  val commanderRole: String,
  val commodoreRole: String,
  val allParticipants: String,
  val humanLabel: String,
  val dormantBadge: String,
  val workingLabel: (String) -> String,
  val awaitingLabel: (String) -> String,
  val failedLabel: String,
  val truncatedNotice: String,
  val emptyTimeline: String,
  val loadingTimeline: String,
  val retry: String,
  val jumpLatestAria: String,
  val unreadJump: (Int) -> String,
  val readOnlyBanner: String,
  val revokedBanner: String,
  val archivedBanner: String,
  val sessionlessHint: String,
  val awaitingApprovalBanner: String,
  val dismissAria: String,
  val missionGraphTitle: String,
  val missionProgress: (done: Int, total: Int) -> String,
  val dockRegionAria: String,
  val dockExpandAria: String,
  val dockCollapseAria: String,
  val dockResizeAria: String,
  val missionStateDone: String,
  val missionStateUnplaced: String,
  val missionStateReady: String,
  val missionStateBlocked: String,
  val missionStateRunning: String,
  val missionStateAwaiting: String,
  val missionStateError: String,
  val missionNodeAria: (index: Int, title: String, owner: String, state: String) -> String,
  val recipientPickerTitle: String,
  val recipientPickerAria: String,
  val recipientToPrefix: (String) -> String,
  val recipientCommodoreNote: String,
  val recipientAllNoAttachNote: String,
  val composerPlaceholder: (String) -> String,
  val composerReadOnlyPlaceholder: String,
  val composerSessionlessPlaceholder: String,
  val composerAria: String,
  val sendAria: String,
  val sendingAria: String,
  val stopAllLabel: String,
  val stopAllAria: String,
  val boardStartAction: (Int) -> String,
  val boardPlanAction: String,
  val boardActionHint: String,
  val noticeSendFailed: (String) -> String,
  val noticeSendSkipped: (String) -> String,
  val noticeCommanderNotNotified: (String) -> String,
  val noticeSentToCommodore: String,
  val noticeAttachBlockedForAll: String,
  val noticeStopped: (String) -> String,
  val noticeStopFailed: (String) -> String,
  val noticeStopNone: String,
  val noticeGenericSendError: String,
  val delegationFromTo: (from: String, to: String) -> String,
  val memberJoined: (String) -> String,
  val memberLeft: (String) -> String,
  val decisionDeclined: String,
) {
  fun missionStateLabel(state: CommanderMissionVisualState): String = when (state) {
    CommanderMissionVisualState.DONE -> missionStateDone
    CommanderMissionVisualState.UNPLACED -> missionStateUnplaced
    CommanderMissionVisualState.READY -> missionStateReady
    CommanderMissionVisualState.BLOCKED -> missionStateBlocked
    CommanderMissionVisualState.RUNNING -> missionStateRunning
    CommanderMissionVisualState.AWAITING -> missionStateAwaiting
    CommanderMissionVisualState.ERROR -> missionStateError
  }

  val inactiveBadge get() = if (isKorean) "활성 세션 미확인" else "No active session confirmed"
  val copiedBadge get() = if (isKorean) "사본" else "Copy"
  val sessionError get() = if (isKorean) "세션 오류" else "Session error"
  val unknownRecipient get() = if (isKorean) "수신자" else "Recipient"
  fun noticeDelivered(names: String) = if (isKorean) "전달됨: $names" else "Delivered: $names"

  fun targetReason(reason: String?): String? = when (reason) {
    "unknown_objectiveRecord" -> if (isKorean) "대상 기록을 찾을 수 없음" else "Target record not found"
    "session_not_live" -> if (isKorean) "활성 세션 없음" else "No active session"
    "not_working", "not_in_turn" -> if (isKorean) "중지할 작업 없음" else "No work to stop"
    "dormant" -> dormantBadge
    else -> null
  }

  fun pluginNotice(item: CommanderTimelineEntry.PluginNotice): String {
    val role = item.memberRole ?: if (isKorean) "대원" else "Member"
    return when (item.noticeKind) {
      CommanderPluginNoticeKind.MEMBER_TURN_FAILED -> {
        val label = if (isKorean) "$role 작업이 실패했습니다." else "$role’s last turn failed."
        val count = item.consecutiveFailures ?: 1
        if (count < 2) label else label + if (isKorean) " (연속 ${count}회)" else " ($count in a row)"
      }
      CommanderPluginNoticeKind.MEMBER_TURN_UNREPORTED ->
        if (isKorean) "$role 작업이 보고 없이 끝났습니다." else "$role’s last turn ended without a report."
      CommanderPluginNoticeKind.GENERIC ->
        if (item.pluginId == "objectives") objectiveNoticeLabel(item.text) ?: item.text else item.text
    }
  }

  // Only complete host notices from objectives/shared/consultations.ts, never message bodies.
  private fun objectiveNoticeLabel(text: String): String? {
    if (text == "Read updated decisions in objective_read.") {
      return if (isKorean) "목표의 결정 사항이 변경됐습니다." else "The objective’s decisions have been updated."
    }
    val prefix = consultationPrefix.matchAt(text, 0) ?: return null
    return when (text.substring(prefix.range.last + 1)) {
      "Read the reply, sources, and any updated decisions in objective_read." ->
        if (isKorean) "자문 답변과 출처, 결정 변경 여부를 확인해 주세요." else "Check the consultation reply, its sources, and any decision updates."
      "No additional advice. Read updated decisions in objective_read." ->
        if (isKorean) "추가 의견은 없습니다. 목표의 결정 사항이 변경됐습니다." else "No additional advice. The objective’s decisions have been updated."
      "No additional advice." ->
        if (isKorean) "자문에 대한 추가 의견은 없습니다." else "No additional advice on this consultation."
      else -> null
    }
  }

  val sessionsLoadError get() = if (isKorean) "참여자 상태를 불러오지 못했습니다." else "Could not load participant status."

  fun boardAction(kind: String): String = when (kind) {
    "added" -> if (isKorean) "목표 추가" else "Objective added"
    "edit" -> if (isKorean) "목표 수정" else "Objective edited"
    "criteria-approved" -> if (isKorean) "달성 기준 승인" else "Criteria approved"
    "criteria-rejected" -> if (isKorean) "달성 기준 반려" else "Criteria rejected"
    "hand-off" -> if (isKorean) "검토 요청" else "Review requested"
    "complete" -> if (isKorean) "목표 완료" else "Objective completed"
    "reopen" -> if (isKorean) "목표 다시 열기" else "Objective reopened"
    "followup-selected" -> if (isKorean) "후속 목표 선택" else "Follow-up selected"
    "followup-discarded" -> if (isKorean) "후속 목표 제외" else "Follow-up discarded"
    "extend" -> if (isKorean) "목표 확장" else "Objective extended"
    "steer" -> if (isKorean) "지시" else "Steer"
    "mission-reopened" -> if (isKorean) "임무 다시 열기" else "Mission reopened"
    "plan" -> boardPlanAction
    "commence" -> if (isKorean) "목표 개시" else "Objective started"
    "decision" -> if (isKorean) "결정 기록" else "Decision"
    "answer" -> if (isKorean) "답변" else "Answer"
    "decline" -> decisionDeclined
    else -> if (isKorean) "목표 변경" else "Objective updated"
  }

  companion object {
    private val consultationPrefix = Regex("""Consultation [0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}: """)

    val KO = CommanderChatStrings(
      isKorean = true,
      languageCode = "ko",
      backAria = "뒤로 가기",
      objectiveInfoAria = { title -> "$title 목표 정보 열기" },
      commandersSheetAria = "지휘관 및 구성원 목록",
      filterAll = "전체",
      commanderRole = "지휘관",
      commodoreRole = "사령관",
      allParticipants = "전체",
      humanLabel = "나",
      dormantBadge = "휴면",
      workingLabel = { names -> "$names 진행 중" },
      awaitingLabel = { names -> "$names 응답 대기" },
      failedLabel = "오류",
      truncatedNotice = "앞부분 기록은 생략되었습니다.",
      emptyTimeline = "아직 대화 기록이 없습니다.",
      loadingTimeline = "대화 기록을 불러오는 중…",
      retry = "다시 시도",
      jumpLatestAria = "최신 메시지로 이동",
      unreadJump = { count -> if (count > 0) "새 메시지 ${count}개" else "최신으로" },
      readOnlyBanner = "읽기 전용 세션에서는 메시지를 보낼 수 없습니다.",
      revokedBanner = "세션 권한이 만료되어 대화를 중단했습니다.",
      archivedBanner = "보관된 목표에서는 메시지를 보낼 수 없습니다.",
      sessionlessHint = "세션 시작 전에는 허용된 보드 동작만 사용할 수 있습니다.",
      awaitingApprovalBanner = "승인 대기 중인 대상에는 보낼 수 없습니다.",
      dismissAria = "알림 닫기",
      missionGraphTitle = "임무 그래프",
      missionProgress = { done, total -> "$done/$total 완료" },
      dockRegionAria = "임무 그래프 도크",
      dockExpandAria = "임무 그래프 펼치기",
      dockCollapseAria = "임무 그래프 접기",
      dockResizeAria = "임무 그래프 높이 조절",
      missionStateDone = "완료",
      missionStateUnplaced = "미배치",
      missionStateReady = "준비됨",
      missionStateBlocked = "차단됨",
      missionStateRunning = "실행 중",
      missionStateAwaiting = "응답 대기",
      missionStateError = "오류",
      missionNodeAria = { idx, title, owner, state -> "${idx}번 임무 $title, 담당 $owner, 상태 $state" },
      recipientPickerTitle = "받는 사람 선택",
      recipientPickerAria = "받는 사람 선택",
      recipientToPrefix = { name -> "@$name" },
      recipientCommodoreNote = "이 목표를 소유한 사령관에게 직접 전달",
      recipientAllNoAttachNote = "전체 전송에는 파일을 첨부할 수 없습니다",
      composerPlaceholder = { name -> "${name}에게 보내기 · @" },
      composerReadOnlyPlaceholder = "읽기 전용 세션",
      composerSessionlessPlaceholder = "덧붙일 말은 입력창에 적어 주세요",
      composerAria = "지휘관 대화 메시지 입력",
      sendAria = "보내기",
      sendingAria = "보내는 중",
      stopAllLabel = "중지",
      stopAllAria = "진행 중인 작업 중지",
      boardStartAction = { members -> if (members > 0) "개시 구성원 $members" else "개시" },
      boardPlanAction = "구상",
      boardActionHint = "덧붙일 말은 입력창에 적어 주세요",
      noticeSendFailed = { names -> "전송 실패: $names" },
      noticeSendSkipped = { names -> "건너뜀: $names" },
      noticeCommanderNotNotified = { name -> "${name}에게는 전달됐으나 지휘관 통지에 실패했습니다." },
      noticeSentToCommodore = "소유 사령관에게 전달했습니다.",
      noticeAttachBlockedForAll = "전체 전송에는 첨부 파일을 보낼 수 없습니다.",
      noticeStopped = { names -> "중지됨: $names" },
      noticeStopFailed = { names -> "중지 실패: $names" },
      noticeStopNone = "중지할 진행 중 작업이 없습니다.",
      noticeGenericSendError = "전달 여부를 확인할 수 없습니다. 대화 기록을 확인해 주세요.",
      delegationFromTo = { from, to -> "$from → $to" },
      memberJoined = { name -> "${name} 합류" },
      memberLeft = { name -> "${name} 이탈" },
      decisionDeclined = "결정 안 함",
    )

    val EN = CommanderChatStrings(
      isKorean = false,
      languageCode = "en",
      backAria = "Go back",
      objectiveInfoAria = { title -> "Open objective info for $title" },
      commandersSheetAria = "Commanders and members",
      filterAll = "All",
      commanderRole = "Commander",
      commodoreRole = "Commodore",
      allParticipants = "Everyone",
      humanLabel = "You",
      dormantBadge = "Dormant",
      workingLabel = { names -> "$names working" },
      awaitingLabel = { names -> "$names awaiting reply" },
      failedLabel = "Error",
      truncatedNotice = "Earlier history is omitted.",
      emptyTimeline = "No conversation history yet.",
      loadingTimeline = "Loading conversation…",
      retry = "Retry",
      jumpLatestAria = "Jump to latest message",
      unreadJump = { count -> if (count > 0) "$count new" else "Latest" },
      readOnlyBanner = "This session is read-only.",
      revokedBanner = "Session access ended.",
      archivedBanner = "Archived objectives cannot receive messages.",
      sessionlessHint = "Only allowed board actions are available before the session starts.",
      awaitingApprovalBanner = "Cannot send while awaiting approval.",
      dismissAria = "Dismiss notice",
      missionGraphTitle = "Mission graph",
      missionProgress = { done, total -> "$done/$total done" },
      dockRegionAria = "Mission graph dock",
      dockExpandAria = "Expand mission graph",
      dockCollapseAria = "Collapse mission graph",
      dockResizeAria = "Resize mission graph height",
      missionStateDone = "Done",
      missionStateUnplaced = "Unplaced",
      missionStateReady = "Ready",
      missionStateBlocked = "Blocked",
      missionStateRunning = "Running",
      missionStateAwaiting = "Awaiting",
      missionStateError = "Error",
      missionNodeAria = { idx, title, owner, state -> "Mission $idx $title, owner $owner, status $state" },
      recipientPickerTitle = "Choose recipient",
      recipientPickerAria = "Choose recipient",
      recipientToPrefix = { name -> "@$name" },
      recipientCommodoreNote = "Sends directly to this objective's owning Commodore",
      recipientAllNoAttachNote = "Attachments are not allowed when broadcasting to all",
      composerPlaceholder = { name -> "Message $name · @" },
      composerReadOnlyPlaceholder = "Read-only session",
      composerSessionlessPlaceholder = "Add a note before starting",
      composerAria = "Commander chat message input",
      sendAria = "Send",
      sendingAria = "Sending",
      stopAllLabel = "Stop",
      stopAllAria = "Stop active work",
      boardStartAction = { members -> if (members > 0) "Commence · $members" else "Commence" },
      boardPlanAction = "Plan",
      boardActionHint = "Add context in the input below",
      noticeSendFailed = { names -> "Failed: $names" },
      noticeSendSkipped = { names -> "Skipped: $names" },
      noticeCommanderNotNotified = { name -> "Delivered to $name, but notifying Commander failed." },
      noticeSentToCommodore = "Sent to owning Commodore.",
      noticeAttachBlockedForAll = "Attachments cannot be sent to everyone at once.",
      noticeStopped = { names -> "Stopped: $names" },
      noticeStopFailed = { names -> "Failed to stop: $names" },
      noticeStopNone = "No active work to stop.",
      noticeGenericSendError = "Delivery is unconfirmed. Check the conversation.",
      delegationFromTo = { from, to -> "$from → $to" },
      memberJoined = { name -> "$name joined" },
      memberLeft = { name -> "$name left" },
      decisionDeclined = "Declined",
    )

    fun forLocale(locale: Locale = Locale.getDefault()): CommanderChatStrings =
      if (locale.language.equals("ko", ignoreCase = true)) KO else EN
  }
}
