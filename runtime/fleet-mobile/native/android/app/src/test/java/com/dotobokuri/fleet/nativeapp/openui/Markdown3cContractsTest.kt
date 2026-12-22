package com.dotobokuri.fleet.nativeapp.openui

import java.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 3c 네이티브 마크다운 핵심 계약 테스트:
 * - 순수 Mermaid 파서/배치기 (flowchart·sequence·state·pie·class/ER·안전 경계)
 * - O(n) 코드 문법 강조기 및 길이 상한
 * - 목표/파일/위키/외부 링크 분류, 목적지 미리보기, 이미지 출처 안전 정책
 */
class Markdown3cContractsTest {

  @Test
  fun mermaidParsesFlowchartSequenceStatePieAndStripsUnsafeHtml() {
    val flow = MermaidParser.parse(
      """
      flowchart LR
      click A href "javascript:alert(1)"
      subgraph Core [핵심 <b>모듈</b>]
        A[시작<br/>단계] --> B{분기} -->|예| C((완료))
        B -.-> D([보류])
        C --> A
      end
      """.trimIndent(),
    )
    assertTrue(flow is MermaidParseResult.Success)
    val fc = (flow as MermaidParseResult.Success).diagram as MermaidDiagram.Flowchart
    assertEquals(MermaidDiagram.FlowDirection.LR, fc.direction)
    assertEquals(4, fc.nodes.size)
    assertEquals(4, fc.edges.size)
    assertEquals("시작\n단계", fc.nodes.first { it.id == "A" }.label)
    assertEquals("핵심 모듈", fc.subgraphs.single().title)

    val seq = MermaidParser.parse(
      """
      sequenceDiagram
      participant U as 사용자
      participant C as 사령관
      U->>C: 요청
      loop 재시도
        C-->>U: 응답
      end
      Note over U,C: 완료
      """.trimIndent(),
    )
    assertTrue(seq is MermaidParseResult.Success)
    val sd = (seq as MermaidParseResult.Success).diagram as MermaidDiagram.Sequence
    assertEquals(2, sd.participants.size)
    assertTrue(sd.events.any { it is MermaidDiagram.SeqEvent.Message && it.label == "요청" })
    assertTrue(sd.events.any { it is MermaidDiagram.SeqEvent.Note && it.text == "완료" })

    val state = MermaidParser.parse("stateDiagram-v2\n[*] --> Idle\nIdle --> Running : start\nRunning --> [*]")
    assertTrue(state is MermaidParseResult.Success)
    assertEquals("State", (state as MermaidParseResult.Success).diagram.kindLabel)

    val pie = MermaidParser.parse("pie showData\ntitle 비율\n\"Android\" : 60\n\"iOS\" : 40")
    assertTrue(pie is MermaidParseResult.Success)
    val pd = (pie as MermaidParseResult.Success).diagram as MermaidDiagram.Pie
    assertEquals("비율", pd.title)
    assertEquals(60.0, pd.slices[0].percentage, 0.01)

    val er = MermaidParser.parse("erDiagram\nUSER ||--o{ ORDER : places")
    assertTrue(er is MermaidParseResult.Success)
    assertEquals("ER", (er as MermaidParseResult.Success).diagram.kindLabel)

    assertEquals(MermaidParseResult.Error(MermaidErrorReason.EMPTY), MermaidParser.parse("   \n%% comment"))
    assertEquals(MermaidParseResult.Error(MermaidErrorReason.UNSUPPORTED), MermaidParser.parse("gantt\ntitle X"))
    val huge = "flowchart TD\n" + (1..420).joinToString("\n") { "N$it --> N${it + 1}" }
    assertEquals(MermaidParseResult.Error(MermaidErrorReason.TOO_LARGE), MermaidParser.parse(huge))
  }

  @Test
  fun syntaxHighlighterTokenizesKeyLanguagesAndRespectsCap() {
    val kt = MarkdownSyntaxHighlighter.tokenize("val count: Int = 42 // note\nfun run() = \"ok\"", "kotlin")
    assertTrue(kt.any { it.kind == SyntaxTokenKind.KEYWORD })
    assertTrue(kt.any { it.kind == SyntaxTokenKind.TYPE })
    assertTrue(kt.any { it.kind == SyntaxTokenKind.NUMBER })
    assertTrue(kt.any { it.kind == SyntaxTokenKind.COMMENT })
    assertTrue(kt.any { it.kind == SyntaxTokenKind.STRING })

    val diff = MarkdownSyntaxHighlighter.tokenize("@@ -1,2 +1,2 @@\n-old\n+new", "diff")
    assertTrue(diff.any { it.kind == SyntaxTokenKind.DIFF_DEL })
    assertTrue(diff.any { it.kind == SyntaxTokenKind.DIFF_ADD })

    val json = MarkdownSyntaxHighlighter.tokenize("{\"ok\": true, \"n\": 1}", "json")
    assertTrue(json.any { it.kind == SyntaxTokenKind.PROPERTY })
    assertTrue(json.any { it.kind == SyntaxTokenKind.KEYWORD })

    val oversized = "val x = 1\n".repeat(5_000) // > 40,000 chars
    assertTrue(MarkdownSyntaxHighlighter.tokenize(oversized, "kotlin").isEmpty())
  }

  @Test
  fun objectiveFileWikiLinksAndDestinationPreviews() {
    val uuid = "12345678-1234-1234-1234-123456789abc"
    val otherUuid = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
    val raw = listOf(
      "[내 목표](objective:${uuid.uppercase()}) 및 bare objective:$otherUuid",
      "[App.kt](src/App.kt:42:5) 및 [Core](runtime/core.ts#L10C2) 및 [Win](C:\\work\\a.kt(7, 3))",
      "위키 [[wiki:guide-1]] 보존",
      "외부 https://github.com/dotobokuri/fleet-harness/blob/main/very-long-filename-for-testing.kt",
    ).joinToString("\n\n") + "\n\n[wiki:guide-1]: https://should-not-hijack.example/"

    val refs = extractReferenceDefinitions(raw)
    val parsed = parseInline(raw, refs, shortenBareUrls = true)

    // 목표 링크: 소문자 정규화
    val objSpans = parsed.spans.filter { it.style == InlineStyle.OBJECTIVE_LINK }
    assertEquals(listOf("objective:$uuid", "objective:$otherUuid"), objSpans.map { it.url })

    // 파일 링크(B17): 명시적 라벨이 있으면 라벨만 본문에 표시(호스트 경로 미노출), FileRef에 경로·행·열 보존
    assertTrue(parsed.text.contains("App.kt"))
    assertTrue(parsed.text.contains("Core"))
    assertTrue(parsed.text.contains("Win"))
    assertTrue(!parsed.text.contains("src/App.kt:42:5"))
    assertTrue(!parsed.text.contains("C:/work/a.kt:7:3"))
    val fileSpans = parsed.spans.filter { it.style == InlineStyle.FILE_REF }
    assertEquals(3, fileSpans.size)
    assertEquals(FileRef("src/App.kt", 42, 5), fileSpans[0].fileRef)
    assertEquals(FileRef("runtime/core.ts", 10, 2), fileSpans[1].fileRef)
    assertEquals(FileRef("C:/work/a.kt", 7, 3), fileSpans[2].fileRef)
    assertEquals("/tmp/host/weekly.png", formatFileRefLabel("", FileRef("/tmp/host/weekly.png")))
    assertEquals("원본 그래프", formatFileRefLabel("원본 그래프", FileRef("/tmp/host/weekly.png")))

    // 미해결 위키 링크: 원문 보존
    assertTrue(parsed.text.contains("[[wiki:guide-1]]"))

    // 외부 맨 주소 줄임
    assertTrue(parsed.text.contains("github.com/…/"))

    // 목적지 미리보기: 허용된 목표 + 외부 링크만 포함, 미허용 목표는 제외
    val ports = OpenUiPorts(
      canOpen = { it == "objective:$uuid" },
      resolveObjective = { if (it == uuid) ObjectiveLinkPreview("릴리스 준비", "모바일 3c", "Active") else null },
    )
    val previews = extractMessageLinkPreviews(splitMessageSegments(raw), refs, ports)
    assertEquals(2, previews.size)
    val objPreview = previews[0] as LinkPreviewItem.Objective
    assertEquals("릴리스 준비", objPreview.preview?.title)
    val extPreview = previews[1] as LinkPreviewItem.External
    assertEquals(SiteIconKind.GITHUB, extPreview.icon)

    // 위험/중계 경로는 파일 참조로도 허용하지 않는다.
    assertNull(parseFileRef("/s/secret-token"))
    assertNull(parseFileRef("/_multi/node/a.png"))
    assertNull(parseFileRef("file:///etc/passwd"))
  }

  @Test
  fun imageSourcePolicyBlocksRelayTraversalAndSvg() {
    val origin = "https://console.local:8443"

    // 페어링된 콘솔 상대 경로 및 동일 origin https 허용
    assertEquals(
      MarkdownImageSource.ConsoleRelative("/api/v1/commodore/attachment?id=1"),
      MarkdownImagePolicy.classify("/api/v1/commodore/attachment?id=1", origin),
    )
    assertEquals(
      MarkdownImageSource.ConsoleRelative("/assets/chart.png"),
      MarkdownImagePolicy.classify("https://console.local:8443/assets/chart.png", origin),
    )

    // /s/, /_multi/, 경로 탐색(..), 백슬래시 차단
    for (blocked in listOf(
      "/s/token/img.png",
      "/_multi/peer/img.png",
      "/api/v1/%252e%252e/s/token",
      "/api/v1/..\\secret.png",
      "https://console.local:8443/s/token",
      "https://console.local:8443/_multi/peer",
      "javascript:alert(1)",
      "file:///tmp/a.png",
    )) {
      assertEquals(blocked, MarkdownImageSource.Unsafe, MarkdownImagePolicy.classify(blocked, origin))
    }

    // 제3자 외부 https는 자동 로드하지 않고 ExternalHttps로 분류
    val ext = MarkdownImagePolicy.classify("https://cdn.example.com/pic.png", origin)
    assertEquals(MarkdownImageSource.ExternalHttps("https://cdn.example.com/pic.png", "cdn.example.com"), ext)

    // 로컬 래스터 data:image/png 허용 + 매직바이트 검증, SVG/HTML 차단
    val pngHeader = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00)
    val b64Png = Base64.getEncoder().encodeToString(pngHeader)
    val inlinePng = MarkdownImagePolicy.classify("data:image/png;base64,$b64Png", origin)
    assertTrue(inlinePng is MarkdownImageSource.InlineData)
    assertNotNull(MarkdownImagePolicy.decodeInlineData(inlinePng as MarkdownImageSource.InlineData))

    val fakePng = MarkdownImagePolicy.classify(
      "data:image/png;base64," + Base64.getEncoder().encodeToString("<svg></svg>".toByteArray()),
      origin,
    ) as MarkdownImageSource.InlineData
    assertNull(MarkdownImagePolicy.decodeInlineData(fakePng))

    assertEquals(
      MarkdownImageSource.Unsafe,
      MarkdownImagePolicy.classify("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=", origin),
    )
    assertEquals(
      MarkdownImageSource.Unsafe,
      MarkdownImagePolicy.classify("data:text/html;base64,PGh0bWw+", origin),
    )
  }

  @Test
  fun mermaidFitScaleComputesBoundedRatioForWideAndSmallDiagrams() {
    // 넓은 flowchart LR(1600px)을 832px 뷰포트(여백 32px -> 800px)에 맞춤 -> 0.5f
    assertEquals(0.5f, computeMermaidFitScale(832f, 1032f, 1600f, 400f, 32f), 0.001f)
    // 극단적으로 넓은 도식은 하한 0.2f로 고정
    assertEquals(0.2f, computeMermaidFitScale(432f, 632f, 5000f, 200f, 32f), 0.001f)
    // 작은 도식은 상한 2.5f로 고정
    assertEquals(2.5f, computeMermaidFitScale(1032f, 1032f, 100f, 100f, 32f), 0.001f)
    // 측정 전 0 크기는 안전하게 1f 반환
    assertEquals(1f, computeMermaidFitScale(0f, 800f, 400f, 400f, 32f), 0.001f)
  }
}
