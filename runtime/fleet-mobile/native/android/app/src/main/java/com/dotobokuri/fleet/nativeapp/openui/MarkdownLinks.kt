package com.dotobokuri.fleet.nativeapp.openui

import com.dotobokuri.fleet.nativeapp.attachments.AttachmentWire
import java.net.URI
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.util.Base64

/**
 * 마크다운 링크·파일 참조·위키 링크·목적지 미리보기·이미지 출처 판정 — Android·Compose 의존이 없는 순수 Kotlin 계층.
 */

private val OBJECTIVE_LINK_REGEX = Regex(
  "^objective:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$",
  RegexOption.IGNORE_CASE,
)

internal val BARE_OBJECTIVE_REGEX = Regex(
  "objective:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})",
  RegexOption.IGNORE_CASE,
)

private val CONTROL_OR_SPACE_LINK = Regex("[\\s\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2064\\u2066-\\u2069\\ufeff\\\\]")

/** `objective:<uuid>` 링크에서 소문자 UUID를 꺼낸다. 형식이 맞지 않으면 null. */
fun parseObjectiveLinkId(raw: String): String? {
  val trimmed = raw.trim()
  if (trimmed.isEmpty() || CONTROL_OR_SPACE_LINK.containsMatchIn(trimmed)) return null
  val match = OBJECTIVE_LINK_REGEX.matchEntire(trimmed) ?: return null
  return match.groupValues[1].lowercase()
}

// ---- 파일 참조 (desktop runtime/fleet-screen/foundation/markdown/file-ref.ts 규칙)

data class FileRef(
  val path: String,
  val line: Int? = null,
  val column: Int? = null,
)

private val FILE_REF_CONTROL = Regex("[\\u0000-\\u001f\\u007f]")
private val FILE_REF_BLOCKED_SCHEME = Regex("^(?:https?|mailto|javascript|data|file|ftp|vscode|vbscript|objective|commodore|mission):", RegexOption.IGNORE_CASE)
private val FILE_REF_COORDINATE = Regex("(?:#L(-?\\d+)(?:C(-?\\d+))?|\\((-?\\d+)(?:,\\s*(-?\\d+))?\\)|:(-?\\d+)(?::(-?\\d+))?)$", RegexOption.IGNORE_CASE)
private val FILE_REF_ANY_SCHEME = Regex("^[a-z][a-z\\d+.-]*:", RegexOption.IGNORE_CASE)
private val FILE_REF_WINDOWS_DRIVE = Regex("^[a-z]:[/\\\\]", RegexOption.IGNORE_CASE)
private val FILE_REF_TRAILING_PUNCT = Regex("[.,;!?]+$")
private val FILE_REF_HAS_EXT = Regex("\\.[A-Za-z0-9_]{1,12}$")
private val CONSOLE_RELAY_PATH = Regex("^/+(?:s|_multi)(?:[/?#]|$)", RegexOption.IGNORE_CASE)
private val INLINE_LINK_TITLE = Regex("\\s+(?:\"[^\"]*\"|'[^']*'|\\([^)]*\\))\\s*$")

/**
 * 인라인 링크 `[label](...)`의 괄호 안 문자열에서 선택적 제목(`"..."`·`'...'`·`(...)`)만 떼어 내고
 * 본문 대상을 돌려준다. `C:\work\a.kt(7, 3)`처럼 좌표 안에 공백이 있는 파일 참조는 자르지 않는다.
 */
internal fun extractInlineLinkTarget(rawInsideParens: String): String {
  val trimmed = rawInsideParens.trim()
  if (trimmed.startsWith('<')) {
    val closeAngle = trimmed.indexOf('>')
    if (closeAngle > 0) return trimmed.substring(1, closeAngle)
  }
  return INLINE_LINK_TITLE.replace(trimmed, "").trim()
}

private fun isBlockedConsoleRelayPath(normalizedSlashPath: String): Boolean {
  var pathPart = normalizedSlashPath.substringBefore('?').substringBefore('#')
  repeat(2) {
    pathPart = safeDecodeComponent(pathPart)
  }
  val collapsed = pathPart.replace('\\', '/').replace(Regex("/+"), "/")
  return CONSOLE_RELAY_PATH.containsMatchIn(collapsed)
}

private val FILE_REF_PAIRS = mapOf(
  '"' to '"',
  '\'' to '\'',
  '`' to '`',
  '(' to ')',
  '[' to ']',
  '{' to '}',
  '<' to '>',
)

/**
 * 데스크톱 `file-ref.ts` 규칙으로 `path:line:col`, `path#LlineCcol`, `path(line, col)`을 파싱한다.
 * 콘솔 중계·제어 경로(`/s/`, `/_multi/`)와 위험 스킴은 차단한다.
 */
fun parseFileRef(text: String): FileRef? {
  var value = text.trim()
  if (value.isEmpty() || FILE_REF_CONTROL.containsMatchIn(value)) return null
  var previous = ""
  while (previous != value) {
    previous = value
    value = FILE_REF_TRAILING_PUNCT.replace(value, "").trim()
    val first = value.firstOrNull()
    if (first != null && value.length >= 2 && FILE_REF_PAIRS[first] == value.last()) {
      value = value.substring(1, value.length - 1).trim()
    }
    for ((open, close) in FILE_REF_PAIRS) {
      if (open == close) continue
      val opens = value.count { it == open }
      val closes = value.count { it == close }
      if (closes > opens && value.endsWith(close)) {
        value = value.substring(0, value.length - 1).trim()
      } else if (opens > closes && value.startsWith(open)) {
        value = value.substring(1).trim()
      }
    }
  }
  if (value.isEmpty() || FILE_REF_BLOCKED_SCHEME.containsMatchIn(value)) return null

  val coord = FILE_REF_COORDINATE.find(value)
  var line: Int? = null
  var column: Int? = null
  if (coord != null) {
    val rawLine = coord.groupValues[1].ifEmpty { coord.groupValues[3].ifEmpty { coord.groupValues[5] } }
    val rawCol = coord.groupValues[2].ifEmpty { coord.groupValues[4].ifEmpty { coord.groupValues[6] } }
    val parsedLine = rawLine.toIntOrNull()
    val parsedCol = if (rawCol.isEmpty()) null else rawCol.toIntOrNull()
    if (parsedLine == null || parsedLine < 1 || (rawCol.isNotEmpty() && (parsedCol == null || parsedCol < 1))) {
      return null
    }
    line = parsedLine
    column = parsedCol
    value = value.substring(0, coord.range.first).trim()
  }
  if (value.isEmpty()) return null
  if (FILE_REF_ANY_SCHEME.containsMatchIn(value) && !FILE_REF_WINDOWS_DRIVE.containsMatchIn(value)) return null
  val normalizedPath = value.replace('\\', '/')
  if (isBlockedConsoleRelayPath(normalizedPath)) return null
  // 단순 영단어나 조각이 아닌 실제 파일 경로 모양(구분자·확장자·행 번호 중 하나 이상)만 파일 참조로 인정.
  val looksLikeFile = normalizedPath.contains('/') || line != null || FILE_REF_HAS_EXT.containsMatchIn(normalizedPath)
  if (!looksLikeFile) return null
  return FileRef(path = normalizedPath, line = line, column = column)
}

/**
 * 마크다운 링크 주소(href)를 파일 참조로 해석한다 — 데스크톱 `chat-file-links.ts` `resolveLink`와 같은 순서.
 * `#`·`?`·`//`로 시작하면 파일이 아니다. 퍼센트 인코딩은 `decodeURIComponent`처럼 엄격히 풀고, 잘못된
 * 인코딩(`%zz`, 깨진 UTF-8)은 파일 참조로 보지 않는다. 중계·제어 경로(`/s/`·`/_multi/`)는 풀기 전 원문에서도 막는다.
 */
fun resolveFileLinkHref(href: String): FileRef? {
  if (href.startsWith("#") || href.startsWith("?") || href.startsWith("//")) return null
  if (isBlockedConsoleRelayPath(href.trim().replace('\\', '/'))) return null
  val decoded = strictPercentDecode(href) ?: return null
  return parseFileRef(decoded)
}

/** 데스크톱 `isAbsolute`: `/…` 또는 `C:/…`. [FileRef.path]는 이미 `/` 구분자로 정규화돼 있다. */
fun FileRef.isAbsolutePath(): Boolean = path.startsWith("/") || FILE_REF_ABSOLUTE_DRIVE.containsMatchIn(path)

private val FILE_REF_ABSOLUTE_DRIVE = Regex("^[a-z]:/", RegexOption.IGNORE_CASE)

/** `decodeURIComponent`: `%XX`만 바이트로 풀고 `+`는 그대로 둔다. 잘못된 인코딩이나 UTF-8이면 null. */
internal fun strictPercentDecode(value: String): String? {
  if (!value.contains('%')) return value
  val out = StringBuilder(value.length)
  val bytes = java.io.ByteArrayOutputStream()
  val decoder = StandardCharsets.UTF_8.newDecoder()
    .onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
    .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT)
  fun flush(): Boolean {
    if (bytes.size() == 0) return true
    val text = try {
      decoder.reset().decode(java.nio.ByteBuffer.wrap(bytes.toByteArray())).toString()
    } catch (_: java.nio.charset.CharacterCodingException) {
      return false
    }
    out.append(text)
    bytes.reset()
    return true
  }
  var i = 0
  while (i < value.length) {
    val c = value[i]
    if (c == '%') {
      if (i + 2 >= value.length) return null
      val hi = Character.digit(value[i + 1], 16)
      val lo = Character.digit(value[i + 2], 16)
      if (hi < 0 || lo < 0) return null
      bytes.write(hi * 16 + lo)
      i += 3
      continue
    }
    if (!flush()) return null
    out.append(c)
    i++
  }
  if (!flush()) return null
  return out.toString()
}

/** 파일 참조를 `path`, `path:line`, `path:line:col` 문자열로 포맷한다. */
fun formatFileRef(ref: FileRef): String = buildString {
  append(ref.path)
  if (ref.line != null) {
    append(':').append(ref.line)
    if (ref.column != null) append(':').append(ref.column)
  }
}

/**
 * 결정 `f8b44f2a`: 파일 링크는 경로·행·열을 누락 없이 보존해 비클릭 코드 표기로 표시한다.
 * 라벨이 이미 경로와 행·열을 담고 있으면 라벨을 유지하고, 아니면 `라벨 (경로:행:열)` 형태로 보존한다.
 */
fun formatFileRefLabel(label: String, ref: FileRef): String {
  val formatted = formatFileRef(ref)
  val trimmed = label.trim()
  if (trimmed.isEmpty()) return formatted
  val normalizedLabel = trimmed.replace('\\', '/')
  val hasPath = normalizedLabel.contains(ref.path)
  val hasLine = ref.line == null ||
    normalizedLabel.contains(":${ref.line}") ||
    normalizedLabel.contains("#L${ref.line}", ignoreCase = true) ||
    normalizedLabel.contains("(${ref.line}")
  val hasCol = ref.column == null ||
    normalizedLabel.contains(":${ref.line}:${ref.column}") ||
    normalizedLabel.contains("C${ref.column}", ignoreCase = true) ||
    normalizedLabel.contains(", ${ref.column})") ||
    normalizedLabel.contains(",${ref.column})")
  return if (hasPath && hasLine && hasCol) trimmed else "$trimmed ($formatted)"
}

// ---- 외부 링크 줄임 (desktop core.ts:665-674 shortLinkLabel)

private const val SHORT_LINK_MAX = 40
private const val SHORT_SEGMENT_MAX = 24

fun shortLinkLabel(rawUrl: String): String {
  val uri = try { URI(rawUrl) } catch (_: Exception) { return rawUrl }
  val rawHost = uri.host ?: return rawUrl
  val host = if (rawHost.startsWith("www.", ignoreCase = true)) rawHost.substring(4) else rawHost
  val rawPath = uri.rawPath.orEmpty()
  val segments = rawPath.split('/').filter { it.isNotEmpty() }.map { safeDecodeComponent(it) }
  if (segments.isEmpty()) return host
  val full = "$host/${segments.joinToString("/")}"
  if (full.length <= SHORT_LINK_MAX) return full
  val last = segments.last()
  val tail = if (last.length > SHORT_SEGMENT_MAX) "${last.take(SHORT_SEGMENT_MAX - 1)}…" else last
  return if (segments.size == 1) "$host/$tail" else "$host/…/$tail"
}

internal fun decodedDestination(rawUrl: String): String {
  val uri = try { URI(rawUrl) } catch (_: Exception) { return rawUrl }
  val host = uri.host?.lowercase()?.removePrefix("www.") ?: return rawUrl
  val path = uri.rawPath.orEmpty().split('/').filter { it.isNotEmpty() }.joinToString("/") { safeDecodeComponent(it) }
  val query = uri.rawQuery?.takeIf { it.isNotEmpty() }?.let { "?${safeDecodeComponent(it)}" }.orEmpty()
  return if (path.isEmpty()) "$host$query" else "$host/$path$query"
}

private fun safeDecodeComponent(value: String): String = try {
  // URLDecoder turns '+' into space; preserve literal '+' in URI path segments.
  URLDecoder.decode(value.replace("+", "%2B"), StandardCharsets.UTF_8.name())
} catch (_: Exception) {
  value
}

// ---- 링크 목적지 미리보기 (무네트워크)

enum class SiteIconKind { GITHUB, GOOGLE, YOUTUBE, WIKIPEDIA, NPM, STACKOVERFLOW, GLOBE }

fun classifySiteIcon(host: String): SiteIconKind {
  val h = host.lowercase().removePrefix("www.")
  return when {
    h == "github.com" || h.endsWith(".github.com") || h == "gist.github.com" -> SiteIconKind.GITHUB
    h == "google.com" || h.endsWith(".google.com") || h == "goo.gl" -> SiteIconKind.GOOGLE
    h == "youtube.com" || h.endsWith(".youtube.com") || h == "youtu.be" -> SiteIconKind.YOUTUBE
    h == "wikipedia.org" || h.endsWith(".wikipedia.org") -> SiteIconKind.WIKIPEDIA
    h == "npmjs.com" || h.endsWith(".npmjs.com") -> SiteIconKind.NPM
    h == "stackoverflow.com" || h.endsWith(".stackoverflow.com") -> SiteIconKind.STACKOVERFLOW
    else -> SiteIconKind.GLOBE
  }
}

sealed interface LinkPreviewItem {
  val key: String

  data class Objective(
    val rawTarget: String,
    val objectiveId: String,
    val label: String,
    val preview: ObjectiveLinkPreview?,
  ) : LinkPreviewItem {
    override val key: String get() = rawTarget
  }

  data class External(
    val url: String,
    val label: String,
    val destination: String,
    val icon: SiteIconKind,
  ) : LinkPreviewItem {
    override val key: String get() = url
  }
}

/**
 * 메시지 전체 구간(마크다운 + 표)에서 지원 링크(허용된 `objective:<uuid>` 및 안전한 `http(s)` 링크)의
 * 목적지 미리보기 목록을 중복 제거하여 최대 [maxItems]개까지 추출한다(네트워크 호출 없음).
 */
fun extractMessageLinkPreviews(
  segments: List<MessageSegment>,
  refs: Map<String, String>,
  ports: OpenUiPorts,
  maxItems: Int = 4,
): List<LinkPreviewItem> {
  if (maxItems <= 0) return emptyList()
  val seen = LinkedHashSet<String>()
  val out = ArrayList<LinkPreviewItem>(maxItems)

  fun collectInline(source: String) {
    if (out.size >= maxItems) return
    val parsed = parseInline(source, refs, shortenBareUrls = true)
    for (span in parsed.spans) {
      if (out.size >= maxItems) return
      val label = parsed.text.substring(span.start, span.end).trim()
      when (span.style) {
        InlineStyle.OBJECTIVE_LINK -> {
          val rawTarget = span.url ?: continue
          if (!seen.add(rawTarget)) continue
          if (!runCatching { ports.canOpen(rawTarget) }.getOrDefault(false)) continue
          val uuid = parseObjectiveLinkId(rawTarget) ?: continue
          val preview = runCatching { ports.resolveObjective(uuid) }.getOrNull()
          out.add(LinkPreviewItem.Objective(rawTarget, uuid, label.ifEmpty { uuid.take(8) }, preview))
        }
        InlineStyle.LINK -> {
          val url = span.url ?: continue
          if (!url.startsWith("http://", ignoreCase = true) && !url.startsWith("https://", ignoreCase = true)) continue
          if (!seen.add(url)) continue
          val host = try { URI(url).host.orEmpty() } catch (_: Exception) { "" }
          val icon = classifySiteIcon(host)
          val dest = decodedDestination(url)
          out.add(LinkPreviewItem.External(url = url, label = label.ifEmpty { shortLinkLabel(url) }, destination = dest, icon = icon))
        }
        else -> Unit
      }
    }
  }

  fun collectBlocks(blocks: List<MdBlock>) {
    for (block in blocks) {
      if (out.size >= maxItems) return
      when (block) {
        is MdBlock.Paragraph -> collectInline(block.text)
        is MdBlock.Heading -> collectInline(block.text)
        is MdBlock.Quote -> collectBlocks(block.blocks)
        is MdBlock.ListBlock -> block.items.forEach { collectBlocks(it.blocks) }
        is MdBlock.Table -> {
          if (!block.table.oversized) {
            block.table.header.forEach { collectInline(it) }
            block.table.rows.forEach { row -> row.forEach { collectInline(it) } }
          }
        }
        is MdBlock.Code, is MdBlock.Mermaid, MdBlock.Rule -> Unit
      }
    }
  }

  for (segment in segments) {
    if (out.size >= maxItems) break
    when (segment) {
      is MessageSegment.Markdown -> collectBlocks(parseMarkdownBlocks(segment.text))
      is MessageSegment.Table -> {
        if (!segment.table.oversized) {
          segment.table.header.forEach { collectInline(it) }
          segment.table.rows.forEach { row -> row.forEach { collectInline(it) } }
        }
      }
      is MessageSegment.OpenUi, is MessageSegment.Frontmatter -> Unit
    }
  }
  return out
}

// ---- 이미지 출처 분류 및 안전 정책

sealed interface MarkdownImageSource {
  /** 페어링된 콘솔 출처(상대 경로 또는 동일 origin https). 고정 HTTPS 클라이언트로 자동 로드. */
  data class ConsoleRelative(val pathAndQuery: String) : MarkdownImageSource
  /** 안전한 로컬 래스터 data URI (`png`/`jpeg`/`webp`/`gif`). 네트워크 없이 메모리 디코딩. */
  data class InlineData(val mimeType: String, val base64Payload: String) : MarkdownImageSource
  /** 제3자 외부 `https://` 이미지. PRIVACY.md 준수 — 자동 다운로드 금지, 명시적 브라우저 열기 카드. */
  data class ExternalHttps(val url: String, val host: String) : MarkdownImageSource
  /** 차단된 스킴/경로(`/s/`, `/_multi/`, `..`, `svg`, `javascript:`, `file:` 등). */
  data object Unsafe : MarkdownImageSource
}

object MarkdownImagePolicy {
  const val MAX_INLINE_DATA_DECODED_BYTES = 4 * 1024 * 1024
  private const val MAX_INLINE_DATA_BASE64_CHARS = 5_600_000
  private val DATA_RASTER_PREFIX = Regex("^data:image/(png|jpeg|jpg|webp|gif);base64,", RegexOption.IGNORE_CASE)
  private val PATH_CONTROL = Regex("[\\u0000-\\u001f\\u007f-\\u009f\\\\]")

  /** `/s/...`, `/_multi/...` 또는 경로 탐색(`..`)을 포함하면 true(차단 대상). */
  fun isBlockedConsolePath(rawPath: String): Boolean {
    if (rawPath.isEmpty() || PATH_CONTROL.containsMatchIn(rawPath)) return true
    var pathPart = rawPath.substringBefore('?').substringBefore('#')
    // 이중 퍼센트 인코딩(%252e%252e, %252f 등)까지 풀어서 검사한다.
    repeat(2) {
      pathPart = safeDecodeComponent(pathPart)
      if (PATH_CONTROL.containsMatchIn(pathPart)) return true
    }
    val normalized = pathPart.replace(Regex("/+"), "/")
    val segments = normalized.split('/').filter { it.isNotEmpty() }
    if (segments.any { it == ".." }) return true
    val first = segments.firstOrNull()?.lowercase()
    return first == "s" || first == "_multi"
  }

  /** 페어링된 콘솔 상대 경로(`/...`)로 안전하게 요청할 수 있는가. */
  fun isSafeConsolePath(pathAndQuery: String): Boolean {
    if (!pathAndQuery.startsWith("/") || pathAndQuery.startsWith("//")) return false
    if (pathAndQuery.length > 2048 || CONTROL_OR_SPACE_LINK.containsMatchIn(pathAndQuery)) return false
    if (pathAndQuery.contains('#')) return false
    return !isBlockedConsolePath(pathAndQuery)
  }

  fun classify(rawSrc: String, consoleOrigin: String?): MarkdownImageSource {
    val src = rawSrc.trim()
    if (src.isEmpty()) return MarkdownImageSource.Unsafe

    // 1. 안전한 인라인 래스터 data:image/(png|jpeg|jpg|webp|gif);base64,...
    if (src.startsWith("data:", ignoreCase = true)) {
      if (src.length > MAX_INLINE_DATA_BASE64_CHARS) return MarkdownImageSource.Unsafe
      val prefix = DATA_RASTER_PREFIX.find(src) ?: return MarkdownImageSource.Unsafe
      val payload = src.substring(prefix.value.length).trim()
      if (payload.isEmpty()) return MarkdownImageSource.Unsafe
      val subtype = prefix.groupValues[1].lowercase().let { if (it == "jpg") "jpeg" else it }
      return MarkdownImageSource.InlineData("image/$subtype", payload)
    }

    if (src.length > 2048 || CONTROL_OR_SPACE_LINK.containsMatchIn(src)) return MarkdownImageSource.Unsafe

    // 2. 콘솔 상대 경로(`/...`)
    if (src.startsWith("/")) {
      if (src.startsWith("//")) return MarkdownImageSource.Unsafe
      val cleanPath = src.substringBefore('#')
      return if (isSafeConsolePath(cleanPath)) MarkdownImageSource.ConsoleRelative(cleanPath) else MarkdownImageSource.Unsafe
    }

    // 3. https:// URL (페어링된 콘솔 동일 origin vs 제3자 외부)
    if (src.startsWith("https://", ignoreCase = true)) {
      val uri = try { URI(src) } catch (_: Exception) { return MarkdownImageSource.Unsafe }
      if (uri.scheme?.lowercase() != "https" || uri.rawUserInfo != null) return MarkdownImageSource.Unsafe
      val host = uri.host?.lowercase()?.takeIf { it.isNotEmpty() } ?: return MarkdownImageSource.Unsafe
      val port = if (uri.port == -1) 443 else uri.port

      if (consoleOrigin != null) {
        val originUri = try { URI(consoleOrigin) } catch (_: Exception) { null }
        val originHost = originUri?.host?.lowercase()
        val originPort = if (originUri == null || originUri.port == -1) 443 else originUri.port
        if (originUri?.scheme?.lowercase() == "https" && originHost == host && originPort == port) {
          val rawPath = uri.rawPath.orEmpty().ifEmpty { "/" }
          val pathAndQuery = if (uri.rawQuery.isNullOrEmpty()) rawPath else "$rawPath?${uri.rawQuery}"
          return if (isSafeConsolePath(pathAndQuery)) {
            MarkdownImageSource.ConsoleRelative(pathAndQuery)
          } else {
            MarkdownImageSource.Unsafe
          }
        }
      }

      // 제3자 외부 https: 자동 요청 금지, 안전 URL만 외부 이미지 카드로 표시.
      val safe = safeLinkUrl(src) ?: return MarkdownImageSource.Unsafe
      return MarkdownImageSource.ExternalHttps(url = safe, host = host)
    }

    return MarkdownImageSource.Unsafe
  }

  /** 인라인 base64 래스터 이미지를 메모리에서 디코딩하고 4 MiB 상한 + 매직바이트를 검증한다. */
  fun decodeInlineData(source: MarkdownImageSource.InlineData): ByteArray? {
    val bytes = try {
      Base64.getMimeDecoder().decode(source.base64Payload)
    } catch (_: IllegalArgumentException) {
      return null
    }
    if (bytes.isEmpty() || bytes.size > MAX_INLINE_DATA_DECODED_BYTES) return null
    if (AttachmentWire.sniffImageFormat(bytes) == null) return null
    return bytes
  }
}

// ---- 문단 내 이미지 분할 (인라인 ![alt](src) / 참조형 ![alt][ref] 추출)

sealed interface ParagraphPiece {
  data class Text(val markdown: String) : ParagraphPiece
  data class Image(val alt: String, val src: String) : ParagraphPiece
}

/**
 * 문단 문자열에서 코드 스팬 밖의 이미지(`![alt](src)`, `![alt][ref]`, `![alt][]`, `![alt]`)를 찾아
 * 글 조각과 이미지 조각으로 순서대로 나눈다. 이미지가 없으면 원래 문단 하나만 돌려준다.
 */
fun splitParagraphImages(paragraph: String, refs: Map<String, String>): List<ParagraphPiece> {
  if (!paragraph.contains("![")) return listOf(ParagraphPiece.Text(paragraph))
  val pieces = ArrayList<ParagraphPiece>()
  val textBuf = StringBuilder()
  var i = 0
  val n = paragraph.length

  fun flushText() {
    val t = textBuf.toString().trim()
    textBuf.clear()
    if (t.isNotEmpty()) pieces.add(ParagraphPiece.Text(t))
  }

  while (i < n) {
    val c = paragraph[i]
    if (c == '\\' && i + 1 < n) {
      textBuf.append(c).append(paragraph[i + 1])
      i += 2
      continue
    }
    if (c == '`') {
      var ticks = 1
      while (i + ticks < n && paragraph[i + ticks] == '`') ticks++
      val fence = "`".repeat(ticks)
      val end = paragraph.indexOf(fence, i + ticks)
      if (end >= 0) {
        textBuf.append(paragraph, i, end + ticks)
        i = end + ticks
        continue
      }
      textBuf.append(fence)
      i += ticks
      continue
    }
    if (c == '!' && i + 1 < n && paragraph[i + 1] == '[') {
      val close = findClosingBracket(paragraph, i + 2, n, '[', ']')
      if (close > 0) {
        val alt = paragraph.substring(i + 2, close)
        // 인라인 이미지 ![alt](src "title")
        if (close + 1 < n && paragraph[close + 1] == '(') {
          val paren = findClosingBracket(paragraph, close + 2, n, '(', ')')
          if (paren > 0) {
            val rawTarget = paragraph.substring(close + 2, paren).trim()
              .substringBefore(' ')
              .removePrefix("<")
              .removeSuffix(">")
            if (rawTarget.isNotEmpty()) {
              flushText()
              pieces.add(ParagraphPiece.Image(alt, rawTarget))
              i = paren + 1
              continue
            }
          }
        }
        // 참조형 이미지 ![alt][ref] / ![alt][] / ![alt]
        if (refs.isNotEmpty()) {
          var label = alt
          var after = close + 1
          if (close + 1 < n && paragraph[close + 1] == '[') {
            val labelEnd = findClosingBracket(paragraph, close + 2, n, '[', ']')
            if (labelEnd > 0) {
              val explicit = paragraph.substring(close + 2, labelEnd)
              if (explicit.isNotBlank()) label = explicit
              after = labelEnd + 1
            }
          }
          val resolved = refs[normalizeLinkLabel(label)]
          if (resolved != null) {
            flushText()
            pieces.add(ParagraphPiece.Image(alt, resolved))
            i = after
            continue
          }
        }
      }
    }
    textBuf.append(c)
    i++
  }
  flushText()
  return if (pieces.isEmpty()) listOf(ParagraphPiece.Text(paragraph)) else pieces
}

private fun findClosingBracket(s: String, from: Int, to: Int, open: Char, close: Char): Int {
  var depth = 0
  var i = from
  val limit = minOf(to, from + 4096)
  while (i < limit) {
    val c = s[i]
    if (c == '\\') { i += 2; continue }
    if (c == open) depth++
    if (c == close) {
      if (depth == 0) return i
      depth--
    }
    i++
  }
  return -1
}
