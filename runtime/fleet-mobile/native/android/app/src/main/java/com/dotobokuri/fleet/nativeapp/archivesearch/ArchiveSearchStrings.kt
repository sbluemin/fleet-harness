package com.dotobokuri.fleet.nativeapp.archivesearch

import java.util.Locale

/**
 * Bilingual (Korean / English) copy for unified search, archive, archive search,
 * archived-completed list, and archive/restore/undo toasts.
 * Aligned with `runtime/fleet-screen/core/client/src/i18n/messages/pages.ts`.
 */
data class ArchiveSearchStrings(
  val isKorean: Boolean,
  val languageCode: String,
  // Navigation & titles
  val searchTitle: String,
  val archiveTitle: String,
  val backAria: String,
  val menuAria: String,
  val closeAria: String,
  val clearAria: String,
  val retry: String,
  val loading: String,
  // Unified search
  val searchPlaceholder: String,
  val searchAria: String,
  val searchEmpty: String,
  val recentHeading: String,
  val kindGroupAria: String,
  val kindAll: String,
  val kindCommodore: String,
  val kindObjective: String,
  val kindArchived: String,
  val labelCommodore: String,
  val labelTaskForce: String,
  val labelCluster: String,
  val labelConversation: String,
  val labelFresh: String,
  val noMessage: String,
  val fallbackCommodore: String,
  // Objective conversation states
  val stateAwaiting: String,
  val stateRunning: String,
  val stateIdle: String,
  val stateUnseen: String,
  val stateEnded: String,
  val stateFresh: String,
  val stateReview: String,
  val stateDone: String,
  // Archive & archive search
  val archiveSearchAria: String,
  val archiveSearchPlaceholder: String,
  val archiveSearchEmpty: String,
  val archiveEmpty: String,
  val archiveRestore: String,
  val archiveRestoring: String,
  val archiveRestoreFailed: String,
  val archiveWhen: (String) -> String,
  val archiveNote: String,
  val archiveLoadError: String,
  // Archived finished (read-only per commodore)
  val archivedFinishedToggle: (Int) -> String,
  val archivedFinishedReadOnlyBadge: String,
  // Archive / undo toasts
  val toastRestored: String,
  val toastArchived: (String) -> String,
  val toastArchiveFailed: String,
  val toastUndo: String,
  val toastOpenArchive: String,
  val toastUndoSucceeded: String,
  val toastUndoFailed: String,
  // Authority / blocked states
  val blockedMonitoringTitle: String,
  val blockedMonitoringBody: String,
  val blockedDisconnectedTitle: String,
  val blockedDisconnectedBody: String,
  val blockedInactiveTitle: String,
  val blockedInactiveBody: String,
  val blockedSessionTitle: String,
  val blockedSessionBody: String,
  val blockedOwnerRemovedTitle: String,
  val blockedOwnerRemovedBody: String,
) {
  fun filterLabel(filter: UnifiedSearchFilter): String = when (filter) {
    UnifiedSearchFilter.ALL -> kindAll
    UnifiedSearchFilter.COMMODORE -> kindCommodore
    UnifiedSearchFilter.OBJECTIVE -> kindObjective
    UnifiedSearchFilter.ARCHIVED -> kindArchived
  }

  fun faceLabel(face: ObjectiveSearchFace): String = when (face) {
    ObjectiveSearchFace.AWAITING -> stateAwaiting
    ObjectiveSearchFace.RUNNING -> stateRunning
    ObjectiveSearchFace.IDLE -> stateIdle
    ObjectiveSearchFace.UNSEEN -> stateUnseen
    ObjectiveSearchFace.ENDED -> stateEnded
    ObjectiveSearchFace.FRESH -> stateFresh
    ObjectiveSearchFace.REVIEW -> stateReview
    ObjectiveSearchFace.DONE -> stateDone
  }

  fun blockedTitle(reason: ArchiveBlockReason): String = when (reason) {
    ArchiveBlockReason.MONITORING_OR_NO_FULL_ACCESS -> blockedMonitoringTitle
    ArchiveBlockReason.DISCONNECTED -> blockedDisconnectedTitle
    ArchiveBlockReason.INACTIVE_WINDOW -> blockedInactiveTitle
    ArchiveBlockReason.SESSION_INVALIDATED -> blockedSessionTitle
    ArchiveBlockReason.OWNER_REMOVED -> blockedOwnerRemovedTitle
  }

  fun blockedBody(reason: ArchiveBlockReason): String = when (reason) {
    ArchiveBlockReason.MONITORING_OR_NO_FULL_ACCESS -> blockedMonitoringBody
    ArchiveBlockReason.DISCONNECTED -> blockedDisconnectedBody
    ArchiveBlockReason.INACTIVE_WINDOW -> blockedInactiveBody
    ArchiveBlockReason.SESSION_INVALIDATED -> blockedSessionBody
    ArchiveBlockReason.OWNER_REMOVED -> blockedOwnerRemovedBody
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

  companion object {
    val KO = ArchiveSearchStrings(
      isKorean = true,
      languageCode = "ko",
      searchTitle = "검색",
      archiveTitle = "보관함",
      backAria = "뒤로",
      menuAria = "메뉴",
      closeAria = "닫기",
      clearAria = "지우기",
      retry = "다시 시도",
      loading = "불러오는 중…",
      searchPlaceholder = "사령관 · 목표 · 보관함 찾기",
      searchAria = "대화 검색",
      searchEmpty = "찾는 대화가 없어요.",
      recentHeading = "최근 항목",
      kindGroupAria = "결과 종류",
      kindAll = "전체",
      kindCommodore = "사령관",
      kindObjective = "목표",
      kindArchived = "보관됨",
      labelCommodore = "사령관",
      labelTaskForce = "TaskForce",
      labelCluster = "목표 대화",
      labelConversation = "대화",
      labelFresh = "시작 전",
      noMessage = "아직 메시지가 없어요",
      fallbackCommodore = "사령관",
      stateAwaiting = "입력 대기",
      stateRunning = "진행 중",
      stateIdle = "유휴",
      stateUnseen = "새 결과",
      stateEnded = "끝남",
      stateFresh = "시작 전",
      stateReview = "검토 대기",
      stateDone = "완료",
      archiveSearchAria = "보관함 검색",
      archiveSearchPlaceholder = "보관한 작업 이름으로 찾기",
      archiveSearchEmpty = "찾는 보관 작업이 없어요.",
      archiveEmpty = "보관한 작업이 없어요.",
      archiveRestore = "복원",
      archiveRestoring = "복원 중…",
      archiveRestoreFailed = "복원하지 못했어요",
      archiveWhen = { time -> "$time 보관" },
      archiveNote = "폰에서는 복원만 할 수 있어요. 영구 삭제는 데스크톱 보관함에서 해 주세요.",
      archiveLoadError = "보관함을 불러오지 못했어요.",
      archivedFinishedToggle = { count -> "보관한 완료 $count" },
      archivedFinishedReadOnlyBadge = "읽기 전용",
      toastRestored = "복원했어요",
      toastArchived = { title -> "「$title」을(를) 보관했어요" },
      toastArchiveFailed = "보관하지 못했어요",
      toastUndo = "되돌리기",
      toastOpenArchive = "보관함",
      toastUndoSucceeded = "보관을 되돌렸어요",
      toastUndoFailed = "보관을 되돌리지 못했어요",
      blockedMonitoringTitle = "접근 권한이 없어요",
      blockedMonitoringBody = "모니터링 권한에서는 보관함과 보관 검색·복원을 사용할 수 없습니다.",
      blockedDisconnectedTitle = "연결이 끊겼어요",
      blockedDisconnectedBody = "콘솔 연결이 복구되고 권한이 재확인된 뒤 다시 표시됩니다.",
      blockedInactiveTitle = "화면이 비활성 상태예요",
      blockedInactiveBody = "앱이 다시 활성화되면 최신 권한을 확인한 뒤 표시됩니다.",
      blockedSessionTitle = "세션이 바뀌었어요",
      blockedSessionBody = "콘솔이나 계정이 바뀌어 이전 보관·검색 상태를 비웠습니다.",
      blockedOwnerRemovedTitle = "사령관을 찾을 수 없어요",
      blockedOwnerRemovedBody = "소속 사령관이 제거되어 표시를 중단했습니다.",
    )

    val EN = ArchiveSearchStrings(
      isKorean = false,
      languageCode = "en",
      searchTitle = "Search",
      archiveTitle = "Archive",
      backAria = "Back",
      menuAria = "Menu",
      closeAria = "Close",
      clearAria = "Clear",
      retry = "Retry",
      loading = "Loading…",
      searchPlaceholder = "Search commodores, objectives, archive",
      searchAria = "Search conversations",
      searchEmpty = "No matching conversation.",
      recentHeading = "Recent",
      kindGroupAria = "Result kind",
      kindAll = "All",
      kindCommodore = "Commodores",
      kindObjective = "Objectives",
      kindArchived = "Archived",
      labelCommodore = "Commodore",
      labelTaskForce = "TaskForce",
      labelCluster = "Goal conversation",
      labelConversation = "Conversation",
      labelFresh = "Not started",
      noMessage = "No messages yet",
      fallbackCommodore = "Commodore",
      stateAwaiting = "Waiting for input",
      stateRunning = "Running",
      stateIdle = "Idle",
      stateUnseen = "New result",
      stateEnded = "Ended",
      stateFresh = "Not started",
      stateReview = "Awaiting review",
      stateDone = "Done",
      archiveSearchAria = "Search the archive",
      archiveSearchPlaceholder = "Search archived Objectives",
      archiveSearchEmpty = "No matching archived Objective.",
      archiveEmpty = "No archived Objectives.",
      archiveRestore = "Restore",
      archiveRestoring = "Restoring…",
      archiveRestoreFailed = "Could not restore",
      archiveWhen = { time -> "archived $time" },
      archiveNote = "Permanent deletion happens in the desktop archive. On the phone you can only restore.",
      archiveLoadError = "Could not load the archive.",
      archivedFinishedToggle = { count -> "Archived completed $count" },
      archivedFinishedReadOnlyBadge = "Read-only",
      toastRestored = "Restored",
      toastArchived = { title -> "“$title” archived" },
      toastArchiveFailed = "Could not archive",
      toastUndo = "Undo",
      toastOpenArchive = "Archive",
      toastUndoSucceeded = "Archive undone",
      toastUndoFailed = "Could not undo archive",
      blockedMonitoringTitle = "Access denied",
      blockedMonitoringBody = "Archive and restore actions are unavailable in monitoring mode.",
      blockedDisconnectedTitle = "Disconnected",
      blockedDisconnectedBody = "Results will reappear after the console reconnects and access is re-verified.",
      blockedInactiveTitle = "Window inactive",
      blockedInactiveBody = "Results will reappear after the app returns to the foreground and re-verifies access.",
      blockedSessionTitle = "Session changed",
      blockedSessionBody = "The active console or account changed, so previous archive and search state was cleared.",
      blockedOwnerRemovedTitle = "Commodore unavailable",
      blockedOwnerRemovedBody = "The owning Commodore was removed, so these items were cleared.",
    )

    fun forLocale(locale: Locale = Locale.getDefault()): ArchiveSearchStrings =
      if (locale.language.equals("ko", ignoreCase = true)) KO else EN
  }
}
