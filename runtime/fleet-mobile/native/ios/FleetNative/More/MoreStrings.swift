import Foundation

/// Bilingual copy for the native More surface, aligned with `fleet-screen` i18n keys.
struct MoreStrings: Sendable, Equatable {
  let language: MoreLanguage

  static var current: MoreStrings {
    let locale = Bundle.main.preferredLocalizations.first
      ?? Bundle.main.developmentLocalization
      ?? "ko"
    return MoreStrings(language: MoreLanguage(localeIdentifier: locale))
  }

  var isKorean: Bool { language == .ko }

  var moreTitle: String { isKorean ? "더보기" : "More" }
  var attentionTitle: String { isKorean ? "확인 필요" : "Needs attention" }
  var archiveTitle: String { isKorean ? "보관함" : "Archive" }
  var commandBoardTitle: String { isKorean ? "플로우" : "Flow" }
  var searchTitle: String { isKorean ? "검색" : "Search" }
  var searchAria: String { isKorean ? "대화 검색" : "Search conversations" }
  var settingsTitle: String { isKorean ? "설정" : "Settings" }
  var settingsAria: String { isKorean ? "설정" : "Settings" }
  var shortcutsTitle: String { isKorean ? "탐색" : "Navigation" }
  var desktopOnly: String { isKorean ? "데스크톱에서만" : "Desktop only" }
  var theaterRequiredHint: String {
    isKorean ? "작전 구역을 선택해야 열 수 있어요." : "Select a theater to open this tool."
  }
  var emptyTools: String {
    isKorean ? "쓸 수 있는 플러그인 도구가 없어요." : "No plugin tools are available."
  }
  var splitSelectTool: String {
    isKorean ? "왼쪽 목록에서 기능을 선택하세요." : "Select a tool from the list."
  }
  var toolBack: String { isKorean ? "뒤로" : "Back" }
  var toolClose: String { isKorean ? "도구 닫기" : "Close tool" }
  var sheetClose: String { isKorean ? "닫기" : "Close" }
}
