import Foundation

/// Bilingual (Korean / English) copy for Commodore Memory, aligned with
/// `runtime/fleet-screen/features/commodore/client/i18n/index.ts`.
struct MemoryStrings: Sendable {
  let isKorean: Bool

  static var current: MemoryStrings {
    MemoryStrings(locale: FleetAppLanguage.resolvedLocaleIdentifier)
  }

  init(locale: String) {
    self.isKorean = locale.lowercased().hasPrefix("ko")
  }

  init(isKorean: Bool) {
    self.isKorean = isKorean
  }

  var title: String { isKorean ? "기억" : "Memory" }
  var readOnlyNote: String { isKorean ? "읽기 전용" : "Read-only" }
  var searchPlaceholder: String { isKorean ? "기억 찾기" : "Search memory" }
  var clearSearch: String { isKorean ? "검색 지우기" : "Clear search" }
  var refresh: String { isKorean ? "새로고침" : "Refresh" }
  var retry: String { isKorean ? "다시 시도" : "Try again" }
  var loading: String { isKorean ? "기억을 불러오는 중…" : "Reading the memory…" }
  var empty: String {
    isKorean
      ? "아직 없어요. 사령관이 일하면서 배워 남기고 싶은 내용이 여기에 모입니다."
      : "Nothing yet. What the Commodore learns through its work and wants to keep collects here."
  }
  var noMatch: String { isKorean ? "일치하는 기억이 없어요." : "No memory matches." }
  var failed: String { isKorean ? "기억을 불러오지 못했어요." : "Could not read the memory." }

  var backToList: String { isKorean ? "기억 목록으로" : "Back to all memories" }
  var expanded: String { isKorean ? "펼침" : "Expanded" }
  var collapsed: String { isKorean ? "접힘" : "Collapsed" }
  var filterAll: String { isKorean ? "전체" : "All" }
  var filterStale: String { isKorean ? "확인할 때" : "To verify" }
  var filterFresh: String { isKorean ? "최근 7일" : "Last 7 days" }

  var staleAccessibility: String { isKorean ? "30일 넘게 검증하지 않음" : "Not verified for over 30 days" }
  var dueForCheck: String { isKorean ? "다시 확인할 때" : "Due for a check" }
  var recentlyUpdated: String { isKorean ? "최근 갱신" : "Recently updated" }

  var summaryLabel: String { isKorean ? "요약" : "Summary" }
  var whyLabel: String { isKorean ? "왜" : "Why" }
  var howLabel: String { isKorean ? "적용" : "How to apply" }
  var refLabel: String { isKorean ? "경로" : "Path" }
  var sourcesLabel: String { isKorean ? "출처" : "Sources" }
  var linksLabel: String { isKorean ? "연결된 기억" : "Related memory" }
  var sharedObjectiveMemoriesLabel: String {
    isKorean ? "이 목표를 함께 가리키는 기억" : "Memories sharing this objective"
  }
  var showFewer: String { isKorean ? "간략히 보기" : "Show fewer" }
  func showMore(_ count: Int) -> String {
    isKorean ? "나머지 \(count)개 모두 보기" : "Show \(count) more"
  }

  var requestReviewButton: String {
    isKorean ? "채팅에서 재검증·수정 요청" : "Ask to verify or update in chat"
  }
  var openConversation: String { isKorean ? "목표 대화 열기" : "Open objective chat" }
  var openObjectiveLabel: String { isKorean ? "목표 열기" : "Open objective" }
  var sourceSheetClose: String { isKorean ? "닫기" : "Close" }

  func sourceLead(_ count: Int) -> String {
    if count == 1 {
      return isKorean ? "이 목표에서 나온 기억 1개." : "1 memory from this objective."
    }
    return isKorean
      ? "이 목표에서 나온 기억 \(count)개."
      : "\(count) memories from this objective."
  }

  func meta(count: Int, latestTimestampMs: Double) -> String {
    let time = MemoryProjection.formatDayTime(latestTimestampMs)
    return isKorean ? "\(count)개 · \(time) 갱신" : "\(count) · updated \(time)"
  }

  func updatedStamp(_ timestampMs: Double) -> String {
    let day = MemoryProjection.formatDay(timestampMs)
    return isKorean ? "갱신 \(day)" : "Updated \(day)"
  }

  func verifiedStamp(_ timestampMs: Double) -> String {
    let day = MemoryProjection.formatDay(timestampMs)
    return isKorean ? "검증 \(day)" : "Verified \(day)"
  }

  func branchLabel(_ branch: MemoryBranch) -> String {
    switch branch {
    case .person: return isKorean ? "사람" : "People"
    case .theater: return isKorean ? "작전 구역" : "Theater"
    case .lessons: return isKorean ? "교훈" : "Lessons"
    case .crew: return isKorean ? "편성" : "Crew"
    default: return branch.rawValue
    }
  }

  func branchHint(_ branch: MemoryBranch) -> String? {
    switch branch {
    case .person: return isKorean ? "선호 · 결정 · 상시 지시" : "Preferences · decisions · standing orders"
    case .theater: return isKorean ? "환경 · 사실" : "Environment · facts"
    case .lessons: return isKorean ? "목표에서 얻은 것" : "What objectives taught"
    case .crew: return isKorean ? "구성 · 검증 경험" : "Lineups · verification"
    default: return nil
    }
  }

  func excerptFieldLabel(_ field: MemoryExcerptField) -> String {
    switch field {
    case .summary: return summaryLabel
    case .why: return whyLabel
    case .how: return howLabel
    case .ref: return refLabel
    }
  }

  /// Mirrors `formatMemoryReviewDraft` in `map-panel.tsx`.
  func reviewDraft(for entry: MemoryEntry) -> String {
    if isKorean {
      return "기억 「\(entry.title)」 (\(entry.ref)) 내용이 아직 맞는지 다시 확인하고, 바뀐 점이 있으면 수정해 주세요."
    }
    return "Please re-verify memory \"\(entry.title)\" (\(entry.ref)) and update it if anything has changed."
  }

  func blockedTitle(_ reason: MemoryBlockReason) -> String {
    switch reason {
    case .unauthorized, .sessionInvalidated:
      return isKorean ? "세션이 만료되었어요" : "Session ended"
    case .forbidden:
      return isKorean ? "기억을 읽을 권한이 없어요" : "Memory access unavailable"
    case .commodoreNotFound:
      return isKorean ? "사령관을 찾을 수 없어요" : "Commodore not found"
    }
  }

  func blockedBody(_ reason: MemoryBlockReason) -> String {
    switch reason {
    case .unauthorized, .sessionInvalidated:
      return isKorean ? "콘솔에 다시 연결한 뒤 확인해 주세요." : "Reconnect to the console to view memory."
    case .forbidden:
      return isKorean ? "전체 접근 권한이 있는 세션에서만 기억을 읽을 수 있어요." : "Memory is only available on full-access sessions."
    case .commodoreNotFound:
      return isKorean ? "삭제되었거나 접근할 수 없는 사령관이에요." : "This Commodore was removed or is no longer accessible."
    }
  }
}
