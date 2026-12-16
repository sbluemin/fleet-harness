package com.dotobokuri.fleet.nativeapp.openui

/** OpenUI 뷰 문구. 웹 DEFAULT_OPENUI_LABELS와 같은 뜻을 쓰고, 네이티브 전용(읽기 전용·대체) 문구를 더한다. */
data class OpenUiLabels(
  val pending: String,
  val states: Map<OpenUiState, String>,
  val tones: Map<OpenUiTone, String>,
  val copy: String,
  val copied: String,
  val omitted: (Int) -> String,
  val readOnly: String,
  val actionSend: String,
  val actionDraft: String,
  val actionOpen: String,
  val actionUnsupported: String,
  val entityKinds: EntityKinds,
  val unknownTarget: String,
  val fallbackTitle: String,
  val fallbackReasons: Map<OpenUiFallbackReason, String>,
  val showSource: String,
  val hideSource: String,
  val selectHint: String,
) {
  data class EntityKinds(val commodore: String, val objective: String, val mission: (Int) -> String, val link: String)

  companion object {
    val KO = OpenUiLabels(
      pending = "그리는 중…",
      states = mapOf(
        OpenUiState.TODO to "대기", OpenUiState.RUNNING to "진행 중", OpenUiState.WAITING to "확인 대기",
        OpenUiState.DONE to "완료", OpenUiState.BLOCKED to "막힘",
      ),
      tones = mapOf(OpenUiTone.GOOD to "양호", OpenUiTone.WARN to "주의", OpenUiTone.BAD to "문제", OpenUiTone.WAIT to "대기"),
      copy = "복사",
      copied = "복사됨",
      omitted = { "표시할 수 없는 항목 ${it}개를 생략했습니다" },
      readOnly = "앱에서는 읽기 전용입니다. 단추와 입력은 실행되지 않습니다.",
      actionSend = "보낼 말",
      actionDraft = "초안",
      actionOpen = "열기",
      actionUnsupported = "앱에서 지원하지 않는 동작",
      entityKinds = EntityKinds("사령관", "목표", { "미션 $it" }, "링크"),
      unknownTarget = "알 수 없는 대상",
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
      selectHint = "선택 항목",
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
      readOnly = "Read-only in the app. Buttons and inputs do not run.",
      actionSend = "Message",
      actionDraft = "Draft",
      actionOpen = "Opens",
      actionUnsupported = "Action not supported in the app",
      entityKinds = EntityKinds("Commodore", "Objective", { "Mission $it" }, "Link"),
      unknownTarget = "Unknown target",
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
      selectHint = "Selected",
    )

    fun forLanguage(isKo: Boolean): OpenUiLabels = if (isKo) KO else EN
  }
}

/** 대상 카드의 종류 라벨. UUID는 쓰지 않는다. */
internal fun OpenUiLabels.targetLabel(target: OpenUiTarget?): String = when (target) {
  OpenUiTarget.Commodore -> entityKinds.commodore
  OpenUiTarget.Objective -> entityKinds.objective
  is OpenUiTarget.Mission -> entityKinds.mission(target.number)
  is OpenUiTarget.Https -> target.host
  null -> unknownTarget
}

/** 단추가 웹에서 했을 일을 한 줄로 설명한다(실행하지 않는다). */
internal fun OpenUiLabels.actionCaption(action: OpenUiAction): String = when (action) {
  is OpenUiAction.Send -> "$actionSend · ${OpenUiText.withoutUuid(action.message)}"
  is OpenUiAction.Draft -> "$actionDraft · ${OpenUiText.withoutUuid(action.message)}"
  is OpenUiAction.Open -> "$actionOpen · ${targetLabel(action.target)}"
  OpenUiAction.Unsupported -> actionUnsupported
}

/** 카드 트리에 단추·폼·체크리스트·대상 카드처럼 웹에서 동작하는 요소가 있는가. */
internal fun OpenUiNode.hasInteractive(): Boolean = when (this) {
  is OpenUiNode.Card -> children.any { it.hasInteractive() }
  is OpenUiNode.Button, is OpenUiNode.Actions, is OpenUiNode.Form, is OpenUiNode.Checklist,
  is OpenUiNode.EntityCard, is OpenUiNode.EntityList -> true
  is OpenUiNode.Tabs -> items.any { tab -> tab.children.any { it.hasInteractive() } }
  is OpenUiNode.Collapsible -> children.any { it.hasInteractive() }
  else -> false
}
