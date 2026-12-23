package com.dotobokuri.fleet.nativeapp.openui

/**
 * OpenUI 동작의 순수 판정 — 웹 openui-library.tsx(OpenUIView.activate·ActionButton·FormFields·ChecklistFields)와
 * openui-actions.ts(composeDraft·composeChecklistDraft·sendableText)를 옮긴 것. Android·Compose 의존이 없다.
 *
 * - 모든 동작은 확정 메시지에서만 된다([OpenUiActionGate.final]).
 * - 전송은 블록당 한 번이다. 한 번 보내면 같은 블록의 다른 전송 단추·Form·Checklist 입력이 잠긴다.
 * - 초안은 입력창만 채우고 보내지 않는다. 잠금과 무관하게 다시 채울 수 있다.
 * - 열기: 정식 https는 렌더러가 직접 외부로 열고, 사령관·목표·미션은 화면이 준 [OpenUiPorts.canOpen]/[OpenUiPorts.open]으로만 연다.
 */
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.Dp

/** 목표 링크 목적지 미리보기 정보(네트워크 없이 메모리 보드에서 해석). */
data class ObjectiveLinkPreview(
  val title: String,
  val subtitle: String? = null,
  val badge: String? = null,
  val executionMode: String? = null,
)

/** 사령관 엔티티 카드 미리보기 정보(네트워크 없이 메모리 로스터에서 해석, B16). */
data class CommodoreLinkPreview(
  val id: String,
  val title: String,
  val subtitle: String? = null,
  val badge: String? = null,
  val badgeTone: OpenUiTone? = null,
)

/** 페어링된 콘솔 출처 이미지를 고정 HTTPS 클라이언트로 불러오는 포트. */
interface MarkdownImageLoader {
  /** 페어링된 콘솔의 origin (`https://host` 또는 `https://host:port`). */
  val consoleOrigin: String?
  /** 안전 검증을 통과한 콘솔 상대 경로(`/...`)에서 래스터 이미지 바이트를 불러온다. 실패 시 null. */
  suspend fun fetchConsoleImage(pathAndQuery: String): ByteArray?
}

class OpenUiPorts(
  /** 대화로 보낸다. 없으면 전송 단추·제출은 비활성이다. */
  val send: ((String) -> Unit)? = null,
  /** 입력창에 채운다(보내지 않음). 없으면 초안 단추를 비활성/숨긴다. */
  val draft: ((String) -> Unit)? = null,
  /** 내부 대상 원문(`commodore:<uuid>`·`objective:<uuid>`·`mission:N`)을 이 화면에서 열 수 있는가. 렌더 중 부르므로 부작용이 없어야 한다. */
  val canOpen: (String) -> Boolean = { false },
  /** 사람이 누른 내부 대상 원문을 연다. */
  val open: (String) -> Unit = {},
  /** 목표 ID(UUID)의 제목·부제·배지 메타데이터를 메모리에서 해석한다(부작용·네트워크 없음). */
  val resolveObjective: (String) -> ObjectiveLinkPreview? = { null },
  /** 사령관 ID의 이름·부제(작전 구역 등) 메타데이터를 메모리에서 해석한다(B16). 태스크포스는 `taskforce:<uuid>` 원문으로 부른다. */
  val resolveCommodore: (String) -> CommodoreLinkPreview? = { null },
  /** 사령관 EntityCard에 실제 몽글 아바타를 그리는 슬롯(B16). 태스크포스는 `taskforce:<uuid>` 원문으로 부른다. */
  val commodoreAvatar: (@Composable (commodoreId: String, fallbackInitial: String, size: Dp) -> Unit)? = null,
  /** 페어링된 콘솔 출처 이미지 로더. null이면 콘솔 상대 이미지는 불러오지 않는다. */
  val imageLoader: MarkdownImageLoader? = null,
  /**
   * 대화 속 파일 링크를 연다. 화면이 발화자·작업공간 소유 범위를 확인한 메시지에만 준다.
   * null이면 파일 링크는 경로·행·열을 보존한 비클릭 코드 표기로 남는다(비대화 마크다운 포함).
   */
  val openFile: ((FileRef) -> Unit)? = null,
)

enum class OpenUiOpenRoute {
  /** 정식 https — 렌더러가 외부 브라우저로 연다. */
  EXTERNAL,
  /** 화면이 받아 주는 내부 대상. */
  INTERNAL,
  /** 거부된 대상이거나 이 화면에서 열 수 없는 내부 대상 — 웹처럼 "열 수 없음". */
  UNAVAILABLE,
}

/** 원문 대상의 열기 경로. 대상 판정은 웹 parseOpenUIOpenTarget과 같다. */
fun OpenUiPorts.route(raw: String): OpenUiOpenRoute = when (OpenUiText.target(raw)) {
  null -> OpenUiOpenRoute.UNAVAILABLE
  is OpenUiTarget.Https -> OpenUiOpenRoute.EXTERNAL
  else -> if (runCatching { canOpen(raw) }.getOrDefault(false)) OpenUiOpenRoute.INTERNAL else OpenUiOpenRoute.UNAVAILABLE
}

object OpenUiCompose {
  const val REPLY_MAX = 200
  const val DRAFT_MAX = 480
  private const val FIELD_MAX = 80
  private val CONTROL = Regex("[\\u0000-\\u001f\\u007f\\u2028\\u2029]")
  private val SPACES = Regex("\\s+")
  private val FIELD = Regex("\\{([a-z][a-z0-9_]{0,15})\\}")

  /** 웹 cleanFieldValue: 제어 문자·줄 구분자를 공백으로, 공백을 하나로, 다듬고 80자로 자른다. */
  fun cleanFieldValue(value: String, max: Int = FIELD_MAX): String =
    CONTROL.replace(value, " ").replace(SPACES, " ").trim().let { if (it.length > max) it.substring(0, max) else it }

  /** 웹 composeDraft: 템플릿의 {name}을 한 번만 치환한다(값의 중괄호는 다시 해석하지 않는다). 480자 전송문 판정을 통과해야 한다. */
  fun composeDraft(template: String, values: Map<String, String>): String? {
    val out = StringBuilder()
    var last = 0
    for (match in FIELD.findAll(template)) {
      out.append(template, last, match.range.first)
      out.append(cleanFieldValue(values[match.groupValues[1]] ?: ""))
      last = match.range.last + 1
    }
    out.append(template, last, template.length)
    return OpenUiText.sendable(out.toString(), DRAFT_MAX)
  }

  /** 웹 composeChecklistDraft: 고른 값을 ", "로 이어 {selected}에 넣는다. 고른 것이 없으면 null. */
  fun composeChecklistDraft(template: String, selected: List<String>): String? {
    val joined = selected.map { cleanFieldValue(it) }.filter { it.isNotEmpty() }.joinToString(", ")
    if (joined.isEmpty()) return null
    return OpenUiText.sendable(template.replace("{selected}", joined), DRAFT_MAX)
  }

  /** 웹 FormFields의 complete: 모든 필드 값이 공백이 아니다. */
  fun formComplete(form: OpenUiNode.Form, values: Map<String, String>): Boolean =
    form.fields.all { !values[it.name].isNullOrBlank() }

  /** Form 초기값: Input은 빈칸, Select는 첫 선택지. */
  fun initialFormValues(form: OpenUiNode.Form): Map<String, String> = form.fields.associate { field ->
    field.name to when (field) {
      is OpenUiNode.Input -> ""
      is OpenUiNode.Select -> field.options.firstOrNull().orEmpty()
    }
  }

  /** 체크리스트에서 고른 값: value가 있으면 value, 없으면 label. */
  fun checklistSelection(list: OpenUiNode.Checklist, checked: List<Boolean>): List<String> =
    list.items.filterIndexed { i, _ -> checked.getOrNull(i) == true }.map { it.value ?: it.label }
}

/**
 * 블록 하나의 동작 문지기. 웹 OpenUIView.activate와 같은 조건만 통과시킨다. 상태([sentKey])는 호출자가 보존한다.
 * [openExternal]은 정식 https 원문을 받는다(렌더러가 외부 브라우저로 연다).
 */
class OpenUiActionGate(
  val final: Boolean,
  private val ports: OpenUiPorts,
  private val openExternal: (String) -> Unit,
  sentKey: String? = null,
) {
  /** 이 블록에서 이미 보낸 요소의 키. null이면 아직 안 보냄. */
  var sentKey: String? = sentKey
    private set

  val canSend: Boolean get() = final && ports.send != null && sentKey == null
  val hasDraft: Boolean get() = ports.draft != null
  val canDraft: Boolean get() = final && ports.draft != null

  /** Form·Checklist 입력을 바꿀 수 있는가(웹: !final || !send || sent !== null 이면 잠금). */
  val inputsEnabled: Boolean get() = final && ports.send != null && sentKey == null

  fun route(raw: String): OpenUiOpenRoute = ports.route(raw)

  /** 블록당 한 번만 보낸다. 성공하면 true. */
  fun send(key: String, message: String, max: Int): Boolean {
    if (!canSend) return false
    val text = OpenUiText.sendable(message, max) ?: return false
    sentKey = key
    ports.send?.invoke(text)
    return true
  }

  /** 입력창만 채운다. 성공하면 true. */
  fun draft(message: String, max: Int): Boolean {
    if (!canDraft) return false
    val text = OpenUiText.sendable(message, max) ?: return false
    ports.draft?.invoke(text)
    return true
  }

  /** 사람이 누른 대상을 연다. 성공하면 true. */
  fun open(raw: String): Boolean {
    if (!final) return false
    return when (route(raw)) {
      OpenUiOpenRoute.EXTERNAL -> { openExternal(raw); true }
      OpenUiOpenRoute.INTERNAL -> { ports.open(raw); true }
      OpenUiOpenRoute.UNAVAILABLE -> false
    }
  }

  /** 단추 하나의 활성 여부(웹 ActionButton disabled 조건). */
  fun buttonEnabled(action: OpenUiAction): Boolean = when (action) {
    is OpenUiAction.Send -> canSend
    is OpenUiAction.Draft -> canDraft
    is OpenUiAction.Open -> final && route(action.url) != OpenUiOpenRoute.UNAVAILABLE
    OpenUiAction.Unavailable, OpenUiAction.Unsupported -> false
  }
}
