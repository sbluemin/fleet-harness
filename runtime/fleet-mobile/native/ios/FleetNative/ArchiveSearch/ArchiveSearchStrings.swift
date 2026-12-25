import Foundation

struct ArchiveSearchStrings: Sendable, Equatable {
  let isKorean: Bool

  static var current: ArchiveSearchStrings {
    ArchiveSearchStrings(locale: FleetAppLanguage.resolvedLocaleIdentifier)
  }

  init(locale: String) {
    self.isKorean = locale.lowercased().hasPrefix("ko")
  }

  init(isKorean: Bool) {
    self.isKorean = isKorean
  }

  // MARK: - Titles & Navigation

  var archiveTitle: String { isKorean ? "보관함" : "Archive" }
  var searchTitle: String { isKorean ? "검색" : "Search" }
  var backLabel: String { isKorean ? "뒤로" : "Back" }
  var closeLabel: String { isKorean ? "닫기" : "Close" }
  var clearLabel: String { isKorean ? "지우기" : "Clear" }
  var retryLabel: String { isKorean ? "다시 시도" : "Retry" }
  var loadingLabel: String { isKorean ? "불러오는 중…" : "Loading…" }
  var undoLabel: String { isKorean ? "되돌리기" : "Undo" }
  var readOnlyBadge: String { isKorean ? "읽기 전용" : "Read-only" }

  // MARK: - Global Search

  var globalSearchPlaceholder: String {
    isKorean ? "사령관 · 목표 · 설정 검색 또는 > 명령" : "Search or type > for commands"
  }
  var globalSearchAria: String { isKorean ? "전체 검색" : "Search" }
  var globalSearchEmpty: String { isKorean ? "검색 결과가 없어요." : "No results." }
  var recentHeading: String { isKorean ? "최근 항목" : "Recent" }
  var kindAria: String { isKorean ? "결과 종류" : "Result kind" }
  var noMessageFallback: String { isKorean ? "아직 메시지가 없어요" : "No messages yet" }
  var taskForceBadge: String { "TaskForce" }
  var commodoreBadge: String { isKorean ? "사령관" : "Commodore" }
  var clusterBadge: String { isKorean ? "목표 대화" : "Goal conversation" }
  var conversationBadge: String { isKorean ? "대화" : "Conversation" }
  var freshBadge: String { isKorean ? "시작 전" : "Not started" }

  func filterLabel(_ filter: GlobalSearchFilter) -> String {
    switch filter {
    case .all: return isKorean ? "전체" : "All"
    case .commodore: return isKorean ? "사령관" : "Commodores"
    case .conversation: return isKorean ? "목표" : "Objectives"
    case .archived: return isKorean ? "보관됨" : "Archived"
    }
  }

  func faceLabel(_ face: ArchiveSearchObjectiveFace) -> String {
    switch face {
    case .awaiting: return isKorean ? "입력 대기" : "Waiting for input"
    case .running: return isKorean ? "진행 중" : "Running"
    case .idle: return isKorean ? "유휴" : "Idle"
    case .unseen: return isKorean ? "새 결과" : "New result"
    case .ended: return isKorean ? "끝남" : "Ended"
    case .fresh: return isKorean ? "시작 전" : "Not started"
    case .review: return isKorean ? "검토 대기" : "Awaiting review"
    case .done: return isKorean ? "완료" : "Done"
    }
  }

  // MARK: - Archive & Archive Search

  var archiveSearchAction: String { isKorean ? "검색" : "Search" }
  var archiveSearchPlaceholder: String {
    isKorean ? "보관한 작업 이름으로 찾기" : "Search archived Objectives"
  }
  var archiveSearchAria: String { isKorean ? "보관함 검색" : "Search the archive" }
  var archiveSearchEmpty: String {
    isKorean ? "찾는 보관 작업이 없어요." : "No matching archived Objective."
  }
  var archiveEmpty: String { isKorean ? "보관한 작업이 없어요." : "No archived Objectives." }
  var archiveRestoreButton: String { isKorean ? "복원" : "Restore" }
  var archiveRestoringLabel: String { isKorean ? "복원 중…" : "Restoring…" }
  var archivePhoneOnlyNote: String {
    isKorean
      ? "폰에서는 복원만 할 수 있어요. 영구 삭제는 데스크톱 보관함에서 해 주세요."
      : "Permanent deletion happens in the desktop archive. On the phone you can only restore."
  }
  var archiveLoadFailed: String {
    isKorean ? "보관함을 불러오지 못했어요." : "Could not load the archive."
  }

  private static let archivedDateFormatter: DateFormatter = {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.dateFormat = "yyyy-MM-dd HH:mm"
    formatter.timeZone = .autoupdatingCurrent
    return formatter
  }()

  func archivedWhen(epochMs: Double) -> String {
    let date = Date(timeIntervalSince1970: epochMs / 1000.0)
    let label = Self.archivedDateFormatter.string(from: date)
    return isKorean ? "\(label) 보관" : "Archived \(label)"
  }

  // MARK: - Archived Finished (Read-Only Collapsible)

  var archivedFinishedEmpty: String { isKorean ? "보관한 완료 목표가 없어요." : "No archived completed objectives." }
  func archivedFinishedHeader(count: Int) -> String {
    isKorean ? "보관한 완료 \(count)" : "Archived completed \(count)"
  }

  // MARK: - Toasts & Receipts

  var toastRestored: String { isKorean ? "복원했어요" : "Restored" }
  var toastRestoreFailed: String { isKorean ? "복원하지 못했어요" : "Could not restore" }
  var toastUndone: String { isKorean ? "보관을 되돌렸어요" : "Archive undone" }
  var toastUndoFailed: String { isKorean ? "되돌리지 못했어요" : "Could not undo archive" }

  func toastArchived(title: String) -> String {
    isKorean ? "「\(title)」을(를) 보관했어요" : "“\(title)” archived"
  }

  // MARK: - Blocked & Error States

  func blockMessage(_ reason: ArchiveSearchBlockReason) -> String {
    switch reason {
    case .unauthorized:
      return isKorean ? "다시 로그인한 뒤 이용해 주세요." : "Sign in again to view archive and search."
    case .forbidden:
      return isKorean ? "이 콘솔에서 보관함과 검색을 볼 권한이 없어요." : "You do not have permission to view archive or search on this console."
    case .monitoringBlocked:
      return isKorean ? "모니터링 권한에서는 목표·보관함 검색과 복원을 사용할 수 없어요." : "Archive, search, and restore are unavailable in monitoring mode."
    case .sessionReplaced:
      return isKorean ? "콘솔 세션이 바뀌어 화면을 초기화했어요." : "Console session changed; previous results were cleared."
    case .connectionGap:
      return isKorean ? "연결이 끊겼어요. 다시 연결되면 최신 상태로 확인합니다." : "Connection lost. Waiting to reconnect and revalidate."
    case .ownerRemoved:
      return isKorean ? "소유 사령관이 목록에서 제거되었어요." : "The owning commodore is no longer in the roster."
    case .inactiveContext:
      return isKorean ? "화면이 다시 활성화되면 최신 상태를 확인합니다." : "Revalidating when the screen becomes active."
    }
  }
}
