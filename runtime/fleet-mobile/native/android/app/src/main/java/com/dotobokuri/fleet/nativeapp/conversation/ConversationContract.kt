package com.dotobokuri.fleet.nativeapp.conversation

import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import kotlinx.coroutines.flow.Flow
import java.util.Locale

typealias ConversationTranscriptFetcher = suspend (before: Long?, limit: Int) -> String
typealias ConversationMessageSender = suspend (text: String, clientSendId: String) -> String
typealias ConversationRichMessageSender = suspend (text: String, attachmentIds: List<String>, clientSendId: String) -> String
typealias ConversationReferencedMessageSender = suspend (
  text: String,
  attachmentIds: List<String>,
  references: List<CommodoreOutgoingReference>,
  clientSendId: String,
) -> String
typealias ConversationTurnAction = suspend () -> String

sealed interface ConversationEvent {
  data object Opened : ConversationEvent
  data class Data(val json: String) : ConversationEvent
  data class AgentChanged(val sessionId: String) : ConversationEvent
  data class Objective(
    val commodoreId: String,
    val objectiveId: String,
    val hidden: Boolean,
    val executionMode: String? = null,
  ) : ConversationEvent
  data class ApprovalState(val json: String) : ConversationEvent
  data class ObjectiveUseState(val json: String) : ConversationEvent
  data class ApprovalNotice(val json: String) : ConversationEvent
  data class PresenceDevicesFrame(val rawJson: String) : ConversationEvent
}

typealias ConversationEventsProvider = () -> Flow<ConversationEvent>

data class ConversationScopeKey(
  val consoleId: String,
  val accountKey: String,
  val commodoreId: String,
)

internal class ConversationStrings(locale: Locale?) {
  val isKo: Boolean = locale?.language?.lowercase(Locale.ROOT) == "ko"

  val defaultCommodoreName get() = if (isKo) "사령관" else "Commodore"
  val humanLabel get() = if (isKo) "나" else "You"
  val loading get() = if (isKo) "대화를 불러오는 중…" else "Loading the conversation…"
  val empty get() = if (isKo) "아직 기록이 없어요. 메시지를 보내면 사령관의 판단과 행동이 여기에 쌓여요."
    else "Nothing yet. Send a message to see the Commodore’s turns here."
  val loadOlder get() = if (isKo) "이전 기록 더 보기" else "Load earlier messages"
  val loadingOlder get() = if (isKo) "이전 기록을 불러오는 중…" else "Loading earlier messages…"
  val placeholder get() = if (isKo) "사령관에게 말하기" else "Say something to the Commodore"
  val readOnlyPlaceholder get() = if (isKo) "이 세션에서는 메시지를 보낼 수 없습니다." else "This session can't send messages."
  val composerAria get() = if (isKo) "사령관에게 보낼 메시지" else "Message to Commodore"
  val sendAria get() = if (isKo) "메시지 보내기" else "Send message"
  val sendingAria get() = if (isKo) "보내는 중" else "Sending"
  val dismissAria get() = if (isKo) "알림 닫기" else "Dismiss notice"
  val retry get() = if (isKo) "다시 시도" else "Try again"
  val jumpLatest get() = if (isKo) "최신 대화로" else "Latest"
  val jumpLatestAria get() = if (isKo) "최신 메시지로 이동" else "Jump to latest messages"
  val pending get() = if (isKo) "대기 중" else "Waiting"
  val undelivered get() = if (isKo) "전달되지 않음" else "Not delivered"
  val cliNotSent get() = if (isKo) "보내지 못함" else "Not sent"
  val skipped get() = if (isKo) "건너뜀" else "Skipped"
  val peerSentPrefix get() = if (isKo) "동료에게 보냄" else "Sent to peer"
  val peerReceivedPrefix get() = if (isKo) "동료에게서 받음" else "Received from peer"
  val consultAskLabel get() = if (isKo) "지휘관 자문 요청" else "Commander consultation"
  val consultReplyLabel get() = if (isKo) "자문 답변" else "Consultation reply"
  val consultNoAdvice get() = if (isKo) "별도 조언 없이 넘김" else "No additional advice"
  val readMediaImage get() = if (isKo) "이미지 확인함" else "Viewed image"
  val readMediaRecording get() = if (isKo) "화면 녹화 확인함" else "Viewed recording"
  val askLoggedLabel get() = if (isKo) "사령관 질문" else "Commodore question"
  val askAnsweredLabel get() = if (isKo) "답변 완료" else "Answered"
  val askMultiHint get() = if (isKo) "복수 선택" else "Multiple choice"
  val cliMissingTitle get() = if (isKo) "호스트에 AI CLI가 설치되어 있지 않아요" else "AI CLI is not installed on the host"
  val cliMissingBody get() = if (isKo) "콘솔이 실행 중인 컴퓨터에서 선택한 모델의 CLI를 설치한 뒤 다시 보내기를 눌러 주세요." else "Install the selected model's CLI on the host computer, then tap Resend."
  val cliSignedOutTitle get() = if (isKo) "호스트 CLI 로그인이 필요해요" else "Host CLI sign-in required"
  val cliSignedOutBody get() = if (isKo) "콘솔이 실행 중인 컴퓨터의 모델 설정에서 로그인한 뒤 다시 보내기를 눌러 주세요." else "Sign in from Model settings on the host Console, then tap Resend."
  val cliResendAction get() = if (isKo) "다시 보내기" else "Resend"
  fun fallbackModelOff(model: String) =
    if (isKo) "선택한 모델이 꺼져 있어 $model 모델로 대신 실행했어요." else "Selected model is off; running with $model instead."
  fun fallbackRosterEmpty(model: String) =
    if (isKo) "사용 가능한 모델 목록이 비어 있어 $model 모델로 대신 실행했어요." else "No roster models available; running with $model instead."
  val streaming get() = if (isKo) "작성 중…" else "Writing…"
  val turnStopped get() = if (isKo) "응답이 중지되었습니다." else "Turn stopped."
  val stopTurn get() = if (isKo) "중지" else "Stop"
  val stoppingTurn get() = if (isKo) "중지 중…" else "Stopping…"
  val retryNow get() = if (isKo) "지금 재시도" else "Retry now"
  val retryNewSession get() = if (isKo) "새 세션으로 재시도" else "Retry in new session"
  val skipFailed get() = if (isKo) "실패 메시지 건너뛰기" else "Skip failed"
  val errorLabel get() = if (isKo) "오류" else "Error"
  val clearHistoryConfirmTitle get() = if (isKo) "대화 기록을 지울까요?" else "Clear conversation history?"
  val clearHistoryConfirmMessage get() = if (isKo) {
    "현재 턴을 중단하고 세션 문맥과 대화 기록을 삭제해요. 사령관 설정과 보드, 루틴은 그대로 유지돼요."
  } else {
    "This stops the current turn and deletes the session context and transcript. Commodore settings, board, and routines are kept."
  }
  val clearHistoryConfirmAction get() = if (isKo) "기록 지우기" else "Clear"
  val quoteAction get() = if (isKo) "인용하기" else "Quote"
  val copyAction get() = if (isKo) "복사" else "Copy"
  val copyCode get() = if (isKo) "코드 복사" else "Copy code"
  val copiedCode get() = if (isKo) "복사됨" else "Copied"
  val removeQuote get() = if (isKo) "인용 제거" else "Remove quote"
  val quotePlaceholder get() = if (isKo) "인용에 덧붙일 말을 입력하세요" else "Add a note about the quote"
  val actionFailed get() = if (isKo) "요청을 처리하지 못했습니다." else "Couldn't complete the request."
  val readOnlyBanner get() = if (isKo) "읽기 전용 세션이라 메시지를 보낼 수 없어요." else "Read-only session. Messages cannot be sent."
  val readOnlyEmpty get() = if (isKo) "읽기 전용 연결에서는 대화를 볼 수 없어요." else "Conversations aren't available on a read-only connection."
  val removedBanner get() = if (isKo) "이 사령관은 삭제되었습니다." else "This Commodore was removed."
  val composerMoreAria get() = if (isKo) "추가 동작" else "More actions"
  val mentionAria get() = if (isKo) "사령관·목표·플러그인 참조 넣기" else "Insert reference"
  val menuAttachImage get() = if (isKo) "이미지 첨부" else "Attach image"
  val menuAttachImageDesc get() = if (isKo) "사진 보관함에서 이미지 선택" else "Choose an image from library"
  val menuInsertMention get() = if (isKo) "사령관·목표 멘션" else "Mention Commodore or objective"
  val menuPasteQuote get() = if (isKo) "인용 붙이기" else "Paste quote"
  val menuPasteQuoteDesc get() = if (isKo) "클립보드 내용을 인용으로 추가" else "Add clipboard text as a quote"
  val menuClearHistory get() = if (isKo) "대화 기록 지우기" else "Clear conversation history"
  val clipboardQuoteSource get() = if (isKo) "클립보드" else "Clipboard"
  val deckSectionAdd get() = if (isKo) "추가" else "Add"
  val deckSectionPlugins get() = if (isKo) "플러그인" else "Plugins"
  val deckSectionCommodores get() = if (isKo) "사령관과 소속 지휘관" else "Commodores & objectives"
  val deckSectionCommands get() = if (isKo) "명령" else "Commands"
  val deckSectionSettings get() = if (isKo) "설정" else "Settings"
  val deckCurrentCommodore get() = if (isKo) "현재" else "Current"
  val deckTaken get() = if (isKo) "선택됨" else "Added"
  val slashClearDesc get() = if (isKo) "현재 턴 중단 후 대화 기록 지우기" else "Stop turn and clear conversation history"
  val slashModelDesc get() = if (isKo) "사령관 모델 바꾸기" else "Change Commodore model"
  val slashEffortDesc get() = if (isKo) "추론 강도 바꾸기" else "Change reasoning effort"
  val slashLoadingModels get() = if (isKo) "모델 목록 불러오는 중…" else "Loading models…"
  val discardAndSendCurrent get() = if (isKo) "원문 버리고 지금 글 보내기" else "Discard original & send current"
  fun referenceLimitNote(maxTotal: Int, maxEntities: Int) =
    if (isKo) "참조는 최대 ${maxTotal}개(사령관·목표 ${maxEntities}개)까지 넣을 수 있어요."
    else "Up to $maxTotal references ($maxEntities Commodores/objectives)."
  fun effortLabel(effort: String): String = when (effort) {
    "low" -> "Low"
    "medium" -> "Medium"
    "high" -> "High"
    "xhigh" -> "XHigh"
    "persistent" -> "Persistent"
    "max" -> "Max"
    else -> effort
  }
  fun effortDesc(effort: String): String = when (effort) {
    "low" -> if (isKo) "빠르고 가벼운 판단" else "Fast and light reasoning"
    "medium" -> if (isKo) "균형 잡힌 추론" else "Balanced reasoning"
    "high" -> if (isKo) "깊고 꼼꼼한 추론" else "Deep, thorough reasoning"
    "xhigh" -> if (isKo) "최고 수준의 정밀 추론" else "Extra-high precision reasoning"
    "max" -> if (isKo) "최대 추론 예산" else "Maximum reasoning budget"
    else -> ""
  }

  fun retryingAt(clock: String) = if (isKo) "${clock}에 재시도" else "Retrying at $clock"
  fun attachmentsCount(count: Int) = if (isKo) "첨부 이미지 ${count}개" else "$count attached image${if (count == 1) "" else "s"}"

  fun reportObjectiveStateLabel(state: String?): String? = when (state) {
    "added" -> if (isKo) "추가됨" else "Added"
    "planning" -> if (isKo) "구상 시작" else "Plan started"
    "started" -> if (isKo) "시작됨" else "Started"
    "steer" -> if (isKo) "스티어링" else "Steered"
    "stop" -> if (isKo) "중단" else "Stopped"
    "compact" -> if (isKo) "문맥 정리" else "Compacted"
    "extend" -> if (isKo) "확장" else "Extended"
    "hand_off" -> if (isKo) "검토로 인계" else "Handed to review"
    "criteria_approve" -> if (isKo) "기준 승인" else "Criteria approved"
    "criteria_reject" -> if (isKo) "기준 거절" else "Criteria rejected"
    "complete" -> if (isKo) "완료" else "Completed"
    "reopen" -> if (isKo) "완료 되돌림" else "Reopened"
    "hand_to_person" -> if (isKo) "사람에게 넘김" else "Handed to you"
    "followup_retry" -> if (isKo) "후속 재시도" else "Follow-up retried"
    "followup_abandon" -> if (isKo) "후속 포기" else "Follow-up abandoned"
    "followup_discard" -> if (isKo) "후속 버림" else "Follow-up discarded"
    "consult_answer" -> if (isKo) "자문 답변" else "Consultation answered"
    "decision_update" -> if (isKo) "결정 기록" else "Decision recorded"
    "edit" -> if (isKo) "보드 편집" else "Edited"
    "archive" -> if (isKo) "보관됨" else "Archived"
    "restore" -> if (isKo) "복원됨" else "Restored"
    "merge" -> if (isKo) "합침" else "Merged"
    else -> null
  }

  fun reportObjectiveText(goal: ConversationObjectiveRef): String =
    reportObjectiveStateLabel(goal.state)?.let { "${goal.title} · $it" } ?: goal.title

  fun working(name: String, step: String? = null): String {
    val detail = runStepLabel(step)
    return if (detail != null) {
      if (isKo) "$name · $detail" else "$name · $detail"
    } else {
      if (isKo) "$name 작업 중" else "$name is working"
    }
  }
  fun runStepLabel(step: String?): String? = when (step) {
    "think" -> if (isKo) "생각하는 중" else "Thinking"
    "read" -> if (isKo) "읽는 중" else "Reading"
    "edit" -> if (isKo) "편집하는 중" else "Editing"
    "run" -> if (isKo) "실행하는 중" else "Running"
    "fetch" -> if (isKo) "불러오는 중" else "Fetching"
    "delegate" -> if (isKo) "위임하는 중" else "Delegating"
    "text" -> if (isKo) "답변 작성 중" else "Writing reply"
    "compact" -> if (isKo) "문맥 정리 중" else "Compacting context"
    else -> null
  }
  fun midTurnFollowupQueued(preview: String) =
    if (isKo) "전송됨 · 반영 대기: $preview" else "Sent · queued for reply: $preview"
  fun midTurnFollowupSteered(preview: String) =
    if (isKo) "후속 지시 반영 중: $preview" else "Follow-up steered into reply: $preview"
  fun unreadJump(count: Int) = if (count <= 0) jumpLatest else if (isKo) "새 메시지 $count" else "$count new"
  fun yesterday(clock: String) = if (isKo) "어제 $clock" else "Yesterday $clock"
  fun turnError(reason: String) = if (isKo) "턴 오류 · $reason" else "Turn error · $reason"
  fun errorNote(reason: String) = if (isKo) "오류 · $reason" else "Error · $reason"
  fun errorRetryNote(reason: String, clock: String) =
    if (isKo) "오류 · $reason ($clock 재시도)" else "Error · $reason (retry at $clock)"
  fun skippedNote(reason: String) = if (isKo) "메시지를 건너뛰었습니다 · $reason" else "Skipped message · $reason"

  fun loadErrorMessage(error: Throwable): String =
    knownErrorReason(error) ?: if (isKo) "대화 내역을 불러오지 못했습니다." else "Couldn't load the conversation."

  val unconfirmedSend get() = if (isKo) "이전 메시지의 전송을 확인하지 못했어요." else "Couldn’t confirm the previous message was sent."

  val retryQuestion get() = if (isKo) "이미 전송됐을 수 있어요. 다시 보낼까요?" else "This message may already have been sent. Send it again?"
  val cancelRetry get() = if (isKo) "취소" else "Cancel"
  val sendAgain get() = if (isKo) "다시 보내기" else "Send again"

  fun sendErrorMessage(error: Throwable): String {
    val reason = knownErrorReason(error)
    return if (reason == null) {
      if (isKo) "전송하지 못했습니다. 작성한 내용은 그대로 남아 있습니다." else "Couldn't send. Your message is still here."
    } else {
      if (isKo) "전송하지 못했습니다 ($reason). 작성한 내용은 그대로 남아 있습니다." else "Couldn't send ($reason). Your message is still here."
    }
  }

  /**
   * Maps only known [FleetException] codes and allowlisted protocol error codes.
   * Arbitrary exception messages or raw server bodies are never surfaced to the UI.
   */
  private fun knownErrorReason(error: Throwable): String? = when (error) {
    is FleetException -> when (error.code) {
      FleetErrorCode.UNAUTHORIZED -> if (isKo) "세션이 만료되었습니다. 다시 연결해 주세요." else "Session expired. Please reconnect."
      FleetErrorCode.ACCESS_DENIED -> if (isKo) "이 세션에는 전송 권한이 없습니다." else "This session does not have permission to send."
      FleetErrorCode.TOO_MANY_ATTEMPTS -> error.retryAfterSeconds?.let {
        if (isKo) "요청이 너무 많습니다. ${it}초 후 다시 시도해 주세요." else "Too many requests. Try again in ${it}s."
      } ?: if (isKo) "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요." else "Too many requests. Try again shortly."
      FleetErrorCode.SERVER_BUSY -> if (isKo) "콘솔 서버가 잠시 바쁩니다." else "Console server is busy."
      FleetErrorCode.UNREACHABLE -> if (isKo) "콘솔에 연결할 수 없습니다." else "Can't reach the console."
      FleetErrorCode.INVALID_RESPONSE -> if (isKo) "콘솔 응답을 해석할 수 없습니다." else "Couldn't read the console response."
      else -> if (isKo) error.userMessageKo() else null
    }
    else -> when (error.message?.trim()) {
      "commodore_disabled" -> if (isKo) "이 콘솔에서 사령관 기능이 꺼져 있습니다." else "Commodore is disabled on this console."
      "commodore_inactive" -> if (isKo) "사령관이 비활성 상태입니다." else "The Commodore is inactive."
      "unknown_commodore" -> if (isKo) "사령관을 찾을 수 없습니다." else "Commodore not found."
      "invalid_request" -> if (isKo) "보낼 수 없는 메시지 형식입니다." else "Invalid message request."
      "unauthorized" -> if (isKo) "세션이 만료되었습니다. 다시 연결해 주세요." else "Session expired. Please reconnect."
      "access_denied" -> if (isKo) "이 세션에는 전송 권한이 없습니다." else "This session does not have permission to send."
      else -> null
    }
  }
}
