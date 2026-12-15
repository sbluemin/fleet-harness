package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import java.util.Locale

/**
 * Bilingual (Korean / English) strings for the read-only native Objectives browser and detail views.
 * Aligned with `runtime/fleet-screen/features/objectives/client/i18n/index.ts`.
 */
data class ObjectivesStrings(
  val isKorean: Boolean,
  val languageCode: String,
  val title: String,
  val flowTitle: String,
  val allObjectivesTitle: String,
  val allObjectivesActionAria: String,
  val allCommodoresFilter: String,
  val commodoreFilterAria: String,
  val statusTabsAria: String,
  val tabFresh: String,
  val tabActive: String,
  val tabReview: String,
  val tabDone: String,
  val partialFailureBanner: (Int) -> String,
  val tabEmpty: (ObjectiveBoardColumn) -> String,
  val backAria: String,
  val refreshAria: String,
  val retry: String,
  val readOnlyBadge: String,
  val loading: String,
  val emptyTitle: String,
  val emptyBody: String,
  val openSection: String,
  val completedSection: (Int) -> String,
  val countHeader: (Int) -> String,
  val missionsProgress: (done: Int, total: Int) -> String,
  val missionsSummary: (done: Int, total: Int) -> String,
  val criteriaProgress: (met: Int, total: Int) -> String,
  val criteriaCountMeta: (met: Int, total: Int) -> String,
  val personTurnBadge: String,
  val sectionOverview: String,
  val sectionCriteria: String,
  val sectionCriteriaProposals: (Int) -> String,
  val sectionMissions: String,
  val sectionDecisions: String,
  val sectionResults: String,
  val sectionRetrospective: String,
  val briefMore: String,
  val briefLess: String,
  val dueDateLabel: (String) -> String,
  val todayBadge: String,
  val commanderRole: String,
  val criterionMetAria: String,
  val criterionUnmetAria: String,
  val criterionEvidence: (String) -> String,
  val missionDoneAria: String,
  val missionOpenAria: String,
  val proposalAdd: String,
  val proposalRevise: String,
  val proposalRetire: String,
  val proposalRecheck: String,
  val decisionDeclined: String,
  val resultUntitledArtifact: String,
  val retroByCommander: String,
  val retroByReviewer: String,
  val retroWentWell: String,
  val retroFellShort: String,
  val retroEmpty: String,
  val detailMissingTitle: String,
  val detailMissingBody: String,
  val blockedSessionTitle: String,
  val blockedSessionBody: String,
  val blockedAccessTitle: String,
  val blockedAccessBody: String,
  val blockedCommodoreDeletedTitle: String,
  val blockedCommodoreDeletedBody: String,
  val genericLoadError: String,
  val affiliationSeparator: String,
  val membersCount: (Int) -> String,
) {
  fun columnLabel(column: ObjectiveBoardColumn): String = when (column) {
    ObjectiveBoardColumn.FRESH -> tabFresh
    ObjectiveBoardColumn.ACTIVE -> tabActive
    ObjectiveBoardColumn.REVIEW -> tabReview
    ObjectiveBoardColumn.DONE -> tabDone
  }

  fun detailPanelStatus(column: ObjectiveBoardColumn): String =
    "$title$affiliationSeparator${columnLabel(column)}"

  fun prStateLabel(state: String): String = when (state) {
    "open" -> if (isKorean) "열림" else "Open"
    "merged" -> if (isKorean) "병합됨" else "Merged"
    "closed" -> if (isKorean) "닫힘" else "Closed"
    "error" -> if (isKorean) "조회 오류" else "Check failed"
    else -> if (isKorean) "미확인" else "Unchecked"
  }

  fun proposalKindLabel(kind: String): String = when (kind) {
    "add" -> proposalAdd
    "revise" -> proposalRevise
    "retire" -> proposalRetire
    "recheck" -> proposalRecheck
    else -> kind
  }

  fun formatRelativeTime(timestampMs: Long, nowMs: Long = System.currentTimeMillis()): String {
    if (timestampMs <= 0L) return ""
    val diffMs = (nowMs - timestampMs).coerceAtLeast(0L)
    val mins = diffMs / 60_000L
    if (mins < 1L) return if (isKorean) "방금" else "Just now"
    if (mins < 60L) return if (isKorean) "${mins}분 전" else "${mins}m ago"
    val hours = mins / 60L
    if (hours < 24L) return if (isKorean) "${hours}시간 전" else "${hours}h ago"
    val days = hours / 24L
    return if (isKorean) "${days}일 전" else "${days}d ago"
  }

  fun formatBytes(bytes: Long): String {
    if (bytes < 1024L) return "$bytes B"
    val kb = bytes / 1024.0
    if (kb < 1024.0) return String.format(Locale.US, "%.1f KB", kb)
    val mb = kb / 1024.0
    return String.format(Locale.US, "%.1f MB", mb)
  }

  fun describeError(error: Throwable?): String {
    val fleet = error as? FleetException ?: return genericLoadError
    return when (fleet.code) {
      FleetErrorCode.UNAUTHORIZED, FleetErrorCode.SESSION_ENDED -> blockedSessionBody
      FleetErrorCode.ACCESS_DENIED -> blockedAccessBody
      FleetErrorCode.TOO_MANY_ATTEMPTS -> {
        val sec = fleet.retryAfterSeconds
        if (isKorean) {
          if (sec != null) "요청이 너무 많아요. ${sec}초 뒤 다시 시도해 주세요."
          else "요청이 너무 많아요. 잠시 뒤 다시 시도해 주세요."
        } else {
          if (sec != null) "Too many requests. Try again in ${sec}s."
          else "Too many requests. Try again shortly."
        }
      }
      FleetErrorCode.SERVER_BUSY ->
        if (isKorean) "콘솔 서버가 잠시 바빠요. 다시 시도해 주세요."
        else "The console server is busy. Please try again."
      FleetErrorCode.UNREACHABLE ->
        if (isKorean) "콘솔에 연결할 수 없어요. 네트워크와 서버 상태를 확인해 주세요."
        else "Could not reach the console. Check the network and server."
      FleetErrorCode.INVALID_RESPONSE ->
        if (isKorean) "목표 응답을 해석하지 못했어요."
        else "Could not read the objectives response."
      else -> genericLoadError
    }
  }

  companion object {
    val KO = ObjectivesStrings(
      isKorean = true,
      languageCode = "ko",
      title = "목표",
      flowTitle = "플로우",
      allObjectivesTitle = "전체 목표",
      allObjectivesActionAria = "전체 목표 보기",
      allCommodoresFilter = "전체",
      commodoreFilterAria = "사령관 필터",
      statusTabsAria = "목표 상태 탭",
      tabFresh = "시작 전",
      tabActive = "진행 중",
      tabReview = "검토 대기",
      tabDone = "완료",
      partialFailureBanner = { n -> "사령관 ${n}명의 목표를 불러오지 못했어요." },
      tabEmpty = { col ->
        when (col) {
          ObjectiveBoardColumn.FRESH -> "시작 전 목표가 없어요."
          ObjectiveBoardColumn.ACTIVE -> "진행 중인 목표가 없어요."
          ObjectiveBoardColumn.REVIEW -> "검토 대기 중인 목표가 없어요."
          ObjectiveBoardColumn.DONE -> "완료된 목표가 없어요."
        }
      },
      backAria = "뒤로 가기",
      refreshAria = "새로고침",
      retry = "다시 시도",
      readOnlyBadge = "읽기 전용",
      loading = "목표를 불러오는 중…",
      emptyTitle = "진행 중인 목표가 없어요",
      emptyBody = "이 사령관에 열려 있는 활성 목표가 없습니다.",
      openSection = "진행 중",
      completedSection = { n -> "완료 $n" },
      countHeader = { n -> "목표 ${n}건" },
      missionsProgress = { done, total -> "$done/$total" },
      missionsSummary = { done, total -> "임무 $done/$total" },
      criteriaProgress = { met, total -> "달성 기준 $met/$total" },
      criteriaCountMeta = { met, total -> "${total}개 중 ${met}개 충족" },
      personTurnBadge = "확인 필요",
      sectionOverview = "브리핑",
      sectionCriteria = "달성 기준",
      sectionCriteriaProposals = { n -> "검토 중인 기준 제안 $n" },
      sectionMissions = "임무",
      sectionDecisions = "결정 기록",
      sectionResults = "결과물",
      sectionRetrospective = "인계 회고",
      briefMore = "더 보기",
      briefLess = "접기",
      dueDateLabel = { date -> "마감 $date" },
      todayBadge = "오늘",
      commanderRole = "지휘관",
      criterionMetAria = "충족됨",
      criterionUnmetAria = "미충족",
      criterionEvidence = { ev -> "근거 · $ev" },
      missionDoneAria = "완료된 임무",
      missionOpenAria = "진행 중인 임무",
      proposalAdd = "추가 제안",
      proposalRevise = "수정 제안",
      proposalRetire = "제외 제안",
      proposalRecheck = "재확인 제안",
      decisionDeclined = "결정 안 함",
      resultUntitledArtifact = "결과물",
      retroByCommander = "지휘관 인계",
      retroByReviewer = "검토자 인계",
      retroWentWell = "잘한 점",
      retroFellShort = "아쉬운 점",
      retroEmpty = "남겨진 회고 내용이 없어요.",
      detailMissingTitle = "목표를 찾을 수 없어요",
      detailMissingBody = "현재 사령관의 보드에 이 목표가 없습니다.",
      blockedSessionTitle = "세션이 종료되었어요",
      blockedSessionBody = "인증이 만료되었거나 세션이 바뀌어 목표 표시를 중단했습니다.",
      blockedAccessTitle = "접근 권한이 없어요",
      blockedAccessBody = "이 세션 권한으로는 목표 보드를 조회할 수 없습니다.",
      blockedCommodoreDeletedTitle = "사령관을 찾을 수 없어요",
      blockedCommodoreDeletedBody = "선택한 사령관이 삭제되어 목표 표시를 중단했습니다.",
      genericLoadError = "목표를 불러오지 못했어요.",
      affiliationSeparator = " · ",
      membersCount = { n -> "구성원 ${n}명(지휘관 포함)" },
    )

    val EN = ObjectivesStrings(
      isKorean = false,
      languageCode = "en",
      title = "Objectives",
      flowTitle = "Flow",
      allObjectivesTitle = "All objectives",
      allObjectivesActionAria = "Open all objectives",
      allCommodoresFilter = "All",
      commodoreFilterAria = "Commodore filter",
      statusTabsAria = "Objective status tabs",
      tabFresh = "Not started",
      tabActive = "In progress",
      tabReview = "Review",
      tabDone = "Done",
      partialFailureBanner = { n ->
        if (n == 1) "Could not load objectives for 1 Commodore."
        else "Could not load objectives for $n Commodores."
      },
      tabEmpty = { col ->
        when (col) {
          ObjectiveBoardColumn.FRESH -> "No unstarted objectives."
          ObjectiveBoardColumn.ACTIVE -> "No objectives in progress."
          ObjectiveBoardColumn.REVIEW -> "No objectives awaiting review."
          ObjectiveBoardColumn.DONE -> "No completed objectives."
        }
      },
      backAria = "Go back",
      refreshAria = "Refresh",
      retry = "Retry",
      readOnlyBadge = "Read-only",
      loading = "Loading objectives…",
      emptyTitle = "No active objectives",
      emptyBody = "There are no active objectives under this Commodore.",
      openSection = "Active",
      completedSection = { n -> "Completed ($n)" },
      countHeader = { n -> if (n == 1) "1 objective" else "$n objectives" },
      missionsProgress = { done, total -> "$done/$total" },
      missionsSummary = { done, total -> "Missions $done/$total" },
      criteriaProgress = { met, total -> "Criteria $met/$total" },
      criteriaCountMeta = { met, total -> "$met of $total met" },
      personTurnBadge = "Needs attention",
      sectionOverview = "Briefing",
      sectionCriteria = "Criteria",
      sectionCriteriaProposals = { n -> "Pending criteria proposals ($n)" },
      sectionMissions = "Missions",
      sectionDecisions = "Decisions",
      sectionResults = "Results",
      sectionRetrospective = "Hand-off retrospective",
      briefMore = "Show more",
      briefLess = "Show less",
      dueDateLabel = { date -> "Due $date" },
      todayBadge = "Today",
      commanderRole = "Commander",
      criterionMetAria = "Met",
      criterionUnmetAria = "Not met",
      criterionEvidence = { ev -> "Evidence · $ev" },
      missionDoneAria = "Completed mission",
      missionOpenAria = "Open mission",
      proposalAdd = "Proposed addition",
      proposalRevise = "Proposed revision",
      proposalRetire = "Proposed retirement",
      proposalRecheck = "Proposed recheck",
      decisionDeclined = "Declined",
      resultUntitledArtifact = "Artifact",
      retroByCommander = "Handed off by Commander",
      retroByReviewer = "Handed off by reviewer",
      retroWentWell = "Went well",
      retroFellShort = "Fell short",
      retroEmpty = "No retrospective notes recorded.",
      detailMissingTitle = "Objective not found",
      detailMissingBody = "This objective is not on the current Commodore's board.",
      blockedSessionTitle = "Session closed",
      blockedSessionBody = "Authentication expired or the session changed, so objectives were cleared.",
      blockedAccessTitle = "Access denied",
      blockedAccessBody = "This session does not have permission to view objectives.",
      blockedCommodoreDeletedTitle = "Commodore unavailable",
      blockedCommodoreDeletedBody = "This Commodore was removed, so its objectives were cleared.",
      genericLoadError = "Could not load objectives.",
      affiliationSeparator = " · ",
      membersCount = { n ->
        if (n == 1) "1 member (incl. Commander)" else "$n members (incl. Commander)"
      },
    )

    fun forLocale(locale: Locale = Locale.getDefault()): ObjectivesStrings =
      if (locale.language.equals("ko", ignoreCase = true)) KO else EN
  }
}
