package com.dotobokuri.fleet.nativeapp.openui

/**
 * OpenUI 뷰 문구. 웹 terminal.markdown.openui.* (fleet-screen/features/execution/client/agent/i18n)와 같은 문구를 쓰고,
 * 네이티브 전용(대체 표시·미지원 동작) 문구를 더한다.
 */
data class OpenUiLabels(
  val pending: String,
  val states: Map<OpenUiState, String>,
  val tones: Map<OpenUiTone, String>,
  val copy: String,
  val copied: String,
  val omitted: (Int) -> String,
  val open: String,
  val unavailable: String,
  val fillDraft: String,
  val draftFilled: String,
  val sent: String,
  val previewLabel: String,
  val selectedCount: (Int) -> String,
  val selectOneHint: String,
  val actionUnsupported: String,
  val entityKinds: EntityKinds,
  val fallbackTitle: String,
  val fallbackReasons: Map<OpenUiFallbackReason, String>,
  val showSource: String,
  val hideSource: String,
) {
  data class EntityKinds(
    val commodore: String, val objective: String, val mission: String, val link: String, val taskforce: String,
  )

  companion object {
    val KO = OpenUiLabels(
      pending = "화면을 그리는 중…",
      states = mapOf(
        OpenUiState.TODO to "대기열", OpenUiState.RUNNING to "진행 중", OpenUiState.WAITING to "사람 확인 대기",
        OpenUiState.DONE to "완료", OpenUiState.BLOCKED to "막힘",
      ),
      tones = mapOf(OpenUiTone.GOOD to "양호", OpenUiTone.WARN to "주의", OpenUiTone.BAD to "문제", OpenUiTone.WAIT to "대기"),
      copy = "복사",
      copied = "복사됨",
      omitted = { "표시할 수 없는 항목 ${it}개를 생략했습니다" },
      open = "열기",
      unavailable = "열 수 없음",
      fillDraft = "입력창에 채우기",
      draftFilled = "채워짐",
      sent = "보냄",
      previewLabel = "전송될 메시지",
      selectedCount = { "${it}개 선택" },
      selectOneHint = "항목을 하나 이상 선택하세요",
      actionUnsupported = "앱에서 지원하지 않는 동작",
      entityKinds = EntityKinds("사령관", "목표", "임무", "링크", "태스크포스"),
      fallbackTitle = "화면 블록을 표시할 수 없습니다",
      fallbackReasons = mapOf(
        OpenUiFallbackReason.EMPTY to "블록이 비어 있습니다.",
        OpenUiFallbackReason.TOO_LARGE to "블록이 너무 큽니다.",
        OpenUiFallbackReason.INCOMPLETE to "블록이 끝나지 않았습니다.",
        OpenUiFallbackReason.NO_ROOT to "root = Card(…) 문장이 없습니다.",
        OpenUiFallbackReason.NOTHING_TO_DRAW to "앱에서 그릴 수 있는 항목이 없습니다.",
      ),
      showSource = "원문 보기",
      hideSource = "원문 접기",
    )

    val EN = OpenUiLabels(
      pending = "Drawing…",
      states = mapOf(
        OpenUiState.TODO to "Queued", OpenUiState.RUNNING to "Running", OpenUiState.WAITING to "Waiting",
        OpenUiState.DONE to "Done", OpenUiState.BLOCKED to "Blocked",
      ),
      tones = mapOf(OpenUiTone.GOOD to "Good", OpenUiTone.WARN to "Caution", OpenUiTone.BAD to "Problem", OpenUiTone.WAIT to "Waiting"),
      copy = "Copy",
      copied = "Copied",
      omitted = { if (it == 1) "1 item could not be shown" else "$it items could not be shown" },
      open = "Open",
      unavailable = "Unavailable",
      fillDraft = "Edit in input",
      draftFilled = "Filled",
      sent = "Sent",
      previewLabel = "Message to send",
      selectedCount = { "$it selected" },
      selectOneHint = "Select at least one item",
      actionUnsupported = "Action not supported in the app",
      entityKinds = EntityKinds("Commodore", "Objective", "Mission", "Link", "TaskForce"),
      fallbackTitle = "This visual block can't be shown",
      fallbackReasons = mapOf(
        OpenUiFallbackReason.EMPTY to "The block is empty.",
        OpenUiFallbackReason.TOO_LARGE to "The block is too large.",
        OpenUiFallbackReason.INCOMPLETE to "The block is unfinished.",
        OpenUiFallbackReason.NO_ROOT to "There is no root = Card(…) statement.",
        OpenUiFallbackReason.NOTHING_TO_DRAW to "Nothing in it can be drawn in the app.",
      ),
      showSource = "Show source",
      hideSource = "Hide source",
    )

    fun forLanguage(isKo: Boolean): OpenUiLabels = if (isKo) KO else EN
  }
}

/** 대상의 기본 이름(웹 EntitySurface defaultTitle). UUID는 쓰지 않는다. */
internal fun OpenUiLabels.targetTitle(target: OpenUiTarget?): String = when (target) {
  OpenUiTarget.Commodore -> entityKinds.commodore
  OpenUiTarget.Objective -> entityKinds.objective
  OpenUiTarget.TaskForce -> entityKinds.taskforce
  is OpenUiTarget.Mission -> "${entityKinds.mission} #${target.number}"
  is OpenUiTarget.Https -> target.host
  null -> unavailable
}
