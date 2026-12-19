package com.dotobokuri.fleet.nativeapp.chatfile

/** Failure copy follows Desktop `terminal.fileLink.*` (fleet-screen agent i18n) in both languages. */
data class ChatFileStrings(private val isKo: Boolean) {
  val preview: String get() = if (isKo) "파일 미리보기" else "File preview"
  val copyPath: String get() = if (isKo) "경로 복사" else "Copy path"
  val copyText: String get() = if (isKo) "본문 복사" else "Copy text"
  val copied: String get() = if (isKo) "복사했어요" else "Copied"
  val close: String get() = if (isKo) "닫기" else "Close"
  val retry: String get() = if (isKo) "다시 시도" else "Retry"
  val loading: String get() = if (isKo) "파일 불러오는 중…" else "Loading file…"
  val invalidImage: String get() = if (isKo) "이미지를 표시할 수 없어요." else "Couldn’t display this image."

  fun failure(reason: ChatFileFailure): String = when (reason) {
    ChatFileFailure.OUTSIDE_THEATER -> if (isKo) "작전 구역 밖의 경로는 열 수 없어요." else "Paths outside this Theater cannot be opened."
    ChatFileFailure.NOT_FOUND -> if (isKo) "경로를 찾거나 읽지 못했어요. 위치와 권한을 확인해 주세요." else "Could not find or read this path. Check its location and permissions."
    ChatFileFailure.TOO_LARGE -> if (isKo) "미리보기 크기 한도를 넘은 파일이에요." else "This file is too large to preview."
    ChatFileFailure.UNSUPPORTED -> if (isKo) "여기서는 이 파일 열기를 지원하지 않아요." else "Opening this file isn’t supported here."
    ChatFileFailure.AMBIGUOUS -> if (isKo) "이 파일을 열 작전 구역을 하나로 특정할 수 없어요." else "Couldn’t identify a single available Theater for this file."
    ChatFileFailure.LOCAL_ONLY -> if (isKo) "로컬 데스크톱에서만 기본 앱으로 열 수 있어요." else "Only the local Desktop can open this document in its default app."
    ChatFileFailure.READ_ONLY -> if (isKo) "읽기 전용 연결에서는 파일을 열 수 없어요." else "Read-only connections can’t open files."
    ChatFileFailure.FAILED -> if (isKo) "파일을 열지 못했어요" else "Couldn’t open the file"
  }

  /** Accessibility label of a tappable file link in a message. */
  fun openFileAction(location: String): String = if (isKo) "파일 열기: $location" else "Open file: $location"

  fun lineOutOfRange(line: Int, total: Int): String =
    if (isKo) "${line}행은 파일 범위를 벗어나요(전체 ${total}행). 마지막 행을 표시해요."
    else "Line $line is past the end of the file ($total lines). Showing the last line."

  fun coordinateBadge(line: Int, column: Int?): String = if (column == null) "L$line" else "L$line:C$column"

  fun lineCount(total: Int): String = if (isKo) "${total}행" else if (total == 1) "1 line" else "$total lines"
}
