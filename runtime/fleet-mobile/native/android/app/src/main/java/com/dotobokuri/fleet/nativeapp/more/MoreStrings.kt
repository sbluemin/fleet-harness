package com.dotobokuri.fleet.nativeapp.more

import androidx.compose.runtime.Immutable
import java.util.Locale

/**
 * Bilingual (Korean / English) copy for the More and drawer shortcut surface,
 * aligned with `runtime/fleet-screen/core/client/src/i18n/messages/{pages,chrome,workspace}.ts`.
 */
@Immutable
data class MoreStrings(
  val isKorean: Boolean,
  val moreTitle: String,
  val attentionTitle: String,
  val archiveTitle: String,
  val commandBoardTitle: String,
  val searchTitle: String,
  val searchAria: String,
  val settingsTitle: String,
  val settingsAria: String,
  val navigationHeading: String,
  val openDrawerAria: String,
  val emptyTools: String,
  val splitSelectTool: String,
  val desktopOnly: String,
  val back: String,
  val closeTool: String,
  val noTheaterReason: String,
  val moreActions: String,
  val refresh: String,
) {
  companion object {
    val KO = MoreStrings(
      isKorean = true,
      moreTitle = "더보기",
      attentionTitle = "확인 필요",
      archiveTitle = "보관함",
      commandBoardTitle = "플로우",
      searchTitle = "검색",
      searchAria = "전체 검색",
      settingsTitle = "설정",
      settingsAria = "설정",
      navigationHeading = "탐색",
      openDrawerAria = "탐색 메뉴 열기",
      emptyTools = "쓸 수 있는 플러그인 도구가 없어요.",
      splitSelectTool = "왼쪽 목록에서 기능을 선택하세요.",
      desktopOnly = "데스크톱에서만",
      back = "뒤로",
      closeTool = "도구 닫기",
      noTheaterReason = "작전 구역을 추가해 주세요",
      moreActions = "더보기 메뉴",
      refresh = "새로고침",
    )

    val EN = MoreStrings(
      isKorean = false,
      moreTitle = "More",
      attentionTitle = "Needs attention",
      archiveTitle = "Archive",
      commandBoardTitle = "Flow",
      searchTitle = "Search",
      searchAria = "Search",
      settingsTitle = "Settings",
      settingsAria = "Settings",
      navigationHeading = "Navigation",
      openDrawerAria = "Open navigation menu",
      emptyTools = "No plugin tools are available.",
      splitSelectTool = "Select a tool from the list.",
      desktopOnly = "Desktop only",
      back = "Back",
      closeTool = "Close tool",
      noTheaterReason = "Add a Theater",
      moreActions = "More actions",
      refresh = "Refresh",
    )

    fun forLocale(locale: Locale = Locale.getDefault()): MoreStrings =
      if (locale.language.equals("ko", ignoreCase = true)) KO else EN
  }
}
