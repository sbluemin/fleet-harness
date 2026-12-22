package com.dotobokuri.fleet.nativeapp.memory

import java.util.Locale

/**
 * Bilingual (Korean / English) copy for Commodore Memory, aligned with
 * `runtime/fleet-screen/features/commodore/client/i18n/index.ts`.
 */
class MemoryStrings(val isKorean: Boolean) {
  companion object {
    fun current(locale: Locale = Locale.getDefault()): MemoryStrings =
      MemoryStrings(locale.language.lowercase(Locale.ROOT) == "ko")
  }

  val title: String get() = if (isKorean) "기억" else "Memory"
  val searchPlaceholder: String get() = if (isKorean) "기억 찾기" else "Search memory"
  val clearSearch: String get() = if (isKorean) "검색 지우기" else "Clear search"
  val refresh: String get() = if (isKorean) "새로고침" else "Refresh"
  val retry: String get() = if (isKorean) "다시 시도" else "Try again"
  val loading: String get() = if (isKorean) "기억을 불러오는 중…" else "Reading the memory…"
  val empty: String
    get() = if (isKorean) {
      "아직 없어요. 사령관이 일하면서 배워 남기고 싶은 내용이 여기에 모입니다."
    } else {
      "Nothing yet. What the Commodore learns through its work and wants to keep collects here."
    }
  val noMatch: String get() = if (isKorean) "일치하는 기억이 없어요." else "No memory matches."
  val failed: String get() = if (isKorean) "기억을 불러오지 못했어요." else "Could not read the memory."

  val filterAll: String get() = if (isKorean) "전체" else "All"
  val filterStale: String get() = if (isKorean) "확인할 때" else "To verify"
  val filterFresh: String get() = if (isKorean) "최근 7일" else "Last 7 days"

  val staleAccessibility: String get() = if (isKorean) "30일 넘게 검증하지 않음" else "Not verified for over 30 days"
  val dueForCheck: String get() = if (isKorean) "다시 확인할 때" else "Due for a check"
  val recentlyUpdated: String get() = if (isKorean) "최근 갱신" else "Recently updated"

  val summaryLabel: String get() = if (isKorean) "요약" else "Summary"
  val whyLabel: String get() = if (isKorean) "왜" else "Why"
  val howLabel: String get() = if (isKorean) "적용" else "How to apply"
  val refLabel: String get() = if (isKorean) "경로" else "Path"
  val sourcesLabel: String get() = if (isKorean) "출처" else "Sources"
  val linksLabel: String get() = if (isKorean) "연결된 기억" else "Related memory"
  val sharedObjectiveMemoriesLabel: String
    get() = if (isKorean) "이 목표를 함께 가리키는 기억" else "Memories sharing this objective"
  val showFewer: String get() = if (isKorean) "간략히 보기" else "Show fewer"
  fun showMore(count: Int): String =
    if (isKorean) "나머지 ${count}개 모두 보기" else "Show $count more"

  val requestReviewButton: String
    get() = if (isKorean) "채팅에서 재검증·수정 요청" else "Ask to verify or update in chat"
  val openObjectiveChat get() = if (isKorean) "목표 대화 열기" else "Open objective chat"
  val openObjectiveLabel: String get() = if (isKorean) "목표 열기" else "Open objective"
  val closeLabel: String get() = if (isKorean) "닫기" else "Close"
  val backLabel: String get() = if (isKorean) "뒤로" else "Back"

  fun sourceLead(count: Int): String = if (count == 1) {
    if (isKorean) "이 목표에서 나온 기억 1개." else "1 memory from this objective."
  } else {
    if (isKorean) "이 목표에서 나온 기억 ${count}개." else "$count memories from this objective."
  }

  fun meta(count: Int, latestTimestampMs: Long): String {
    val time = MemoryProjection.formatDayTime(latestTimestampMs)
    return if (isKorean) "${count}개 · $time 갱신" else "$count · updated $time"
  }

  fun updatedStamp(timestampMs: Long): String {
    val day = MemoryProjection.formatDay(timestampMs)
    return if (isKorean) "갱신 $day" else "Updated $day"
  }

  fun verifiedStamp(timestampMs: Long): String {
    val day = MemoryProjection.formatDay(timestampMs)
    return if (isKorean) "검증 $day" else "Verified $day"
  }

  fun branchLabel(branch: MemoryBranch): String = when (branch) {
    MemoryBranch.PERSON -> if (isKorean) "사람" else "People"
    MemoryBranch.THEATER -> if (isKorean) "작전 구역" else "Theater"
    MemoryBranch.LESSONS -> if (isKorean) "교훈" else "Lessons"
    MemoryBranch.CREW -> if (isKorean) "편성" else "Crew"
    else -> branch.wireValue
  }

  fun branchHint(branch: MemoryBranch): String? = when (branch) {
    MemoryBranch.PERSON -> if (isKorean) "선호 · 결정 · 상시 지시" else "Preferences · decisions · standing orders"
    MemoryBranch.THEATER -> if (isKorean) "환경 · 사실" else "Environment · facts"
    MemoryBranch.LESSONS -> if (isKorean) "목표에서 얻은 것" else "What objectives taught"
    MemoryBranch.CREW -> if (isKorean) "구성 · 검증 경험" else "Lineups · verification"
    else -> null
  }

  fun excerptFieldLabel(field: MemoryExcerptField): String = when (field) {
    MemoryExcerptField.SUMMARY -> summaryLabel
    MemoryExcerptField.WHY -> whyLabel
    MemoryExcerptField.HOW -> howLabel
    MemoryExcerptField.REF -> refLabel
  }

  /** Mirrors `formatMemoryReviewDraft` in `map-panel.tsx`. */
  fun reviewDraft(entry: MemoryEntry): String = if (isKorean) {
    "기억 「${entry.title}」 (${entry.ref}) 내용이 아직 맞는지 다시 확인하고, 바뀐 점이 있으면 수정해 주세요."
  } else {
    "Please re-verify memory \"${entry.title}\" (${entry.ref}) and update it if anything has changed."
  }

  fun blockedTitle(reason: MemoryBlockReason): String = when (reason) {
    MemoryBlockReason.UNAUTHORIZED, MemoryBlockReason.SESSION_INVALIDATED ->
      if (isKorean) "세션이 만료되었어요" else "Session ended"
    MemoryBlockReason.FORBIDDEN ->
      if (isKorean) "기억을 읽을 권한이 없어요" else "Memory access unavailable"
    MemoryBlockReason.COMMODORE_NOT_FOUND ->
      if (isKorean) "사령관을 찾을 수 없어요" else "Commodore not found"
  }

  fun blockedBody(reason: MemoryBlockReason): String = when (reason) {
    MemoryBlockReason.UNAUTHORIZED, MemoryBlockReason.SESSION_INVALIDATED ->
      if (isKorean) "콘솔에 다시 연결한 뒤 확인해 주세요." else "Reconnect to the console to view memory."
    MemoryBlockReason.FORBIDDEN ->
      if (isKorean) "전체 접근 권한이 있는 세션에서만 기억을 읽을 수 있어요." else "Memory is only available on full-access sessions."
    MemoryBlockReason.COMMODORE_NOT_FOUND ->
      if (isKorean) "삭제되었거나 접근할 수 없는 사령관이에요." else "This Commodore was removed or is no longer accessible."
  }
}
