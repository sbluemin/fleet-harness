import Metal
import XCTest
@testable import FleetNative

final class AdmiralContractTests: XCTestCase {
  func testDisplaySettingsCodecDecodesAndEncodesAdmiralExperiment() throws {
    let getJson = Data("""
    {
      "language": "ko",
      "lightMotion": false,
      "experiments": { "admiral": true }
    }
    """.utf8)
    let decoded = try DisplaySettingsCodec.decodeGetResponse(status: 200, body: getJson)
    XCTAssertTrue(decoded.admiralExperimentProvided)
    XCTAssertTrue(decoded.value.admiralExperiment)

    let encoded = try DisplaySettingsMutationPayload.admiralExperiment(false).encodeSingleFieldJSON()
    let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
    let exp = try XCTUnwrap(obj["experiments"] as? [String: Any])
    XCTAssertEqual(exp["admiral"] as? Bool, false)

    let putJson = Data("""
    {
      "state": {
        "experiments": { "admiral": false }
      }
    }
    """.utf8)
    let confirmed = try DisplaySettingsCodec.decodePutResponse(
      status: 200,
      body: putJson,
      expectedField: .admiralExperiment
    )
    XCTAssertEqual(confirmed, .admiralExperiment(false))
  }

  func testCommodoreEnvelopeRoutesExperimentsAndAdmiralEvents() throws {
    let expFrame = Data("""
    {"event":"settings:experiments","data":{"experiments":{"admiral":true}}}
    """.utf8)
    var seenExperiment: Bool?
    _ = try CommodoreEnvelope.decodeEvents(expFrame, experiments: { seenExperiment = $0 })
    XCTAssertEqual(seenExperiment, true)

    let admiralFrame = Data("""
    {"event":"admiral","data":{"op":"style","style":{"tone":"cerulean","hat":"admiral","cape":"starlight","trail":"stardust"},"persisted":true,"updatedAt":123}}
    """.utf8)
    var seenAdmiral: Data?
    _ = try CommodoreEnvelope.decodeEvents(admiralFrame, admiral: { seenAdmiral = $0 })
    let payload = try XCTUnwrap(seenAdmiral)
    let style = try AdmiralWire.decodeStyleResponse(from: payload)
    XCTAssertEqual(style.tone, .cerulean)
  }

  func testAdmiralStateAndOpenAskCollectionContracts() throws {
    let stateJson = Data("""
    {
      "reportLevel": "outcomes",
      "lastAcknowledgedAt": 1000,
      "historyCount": 3,
      "enabled": true,
      "language": "ko",
      "coordinates": null,
      "defaults": { "model": "opus[1m]", "effort": "high" },
      "style": { "tone": "teal", "hat": "admiral", "cape": "aurora", "trail": "stardust" },
      "star": { "state": "attention", "reason": "task_attention", "activeTasks": 1, "attentionCount": 1, "updatedAt": 5000 },
      "run": { "phase": "idle", "totals": { "sessions": 1, "costUsd": 0.1, "actions": 2, "delegations": 1 } },
      "routines": [],
      "tasks": [
        { "id": "t1", "title": "모바일 배포", "description": "검토", "emoji": "🚀", "delegationIds": ["d1"], "status": "attention", "createdAt": 1000, "updatedAt": 5000 }
      ],
      "delegations": [
        {
          "id": "d1",
          "taskId": "t1",
          "commodoreId": "c1",
          "commodoreAlias": "알파",
          "request": "빌드 확인",
          "status": "waiting_input",
          "needsAttention": true,
          "objectiveId": "o1",
          "objectiveTitle": "릴리스 준비",
          "openAsks": [
            {
              "id": "a1",
              "reason": "타깃 선택",
              "questions": [
                {
                  "id": "q1",
                  "text": "어느 채널로 배포할까요?",
                  "options": [
                    { "id": "opt1", "label": "Canary" },
                    { "id": "opt2", "label": "Stable" }
                  ]
                }
              ]
            }
          ],
          "createdAt": 1000,
          "updatedAt": 5000
        }
      ],
      "commodores": [],
      "taskforces": [],
      "clearedThrough": 0,
      "updatedAt": 5000
    }
    """.utf8)

    let view = try AdmiralWire.decodeStateView(from: stateJson)
    XCTAssertEqual(view.reportLevel, .outcomes)
    XCTAssertEqual(view.style.tone, .teal)
    XCTAssertEqual(view.star.state, .attention)
    XCTAssertEqual(view.historyCount, 3)

    let asks = AdmiralProjections.collectOpenAsks(from: view.delegations)
    XCTAssertEqual(asks.count, 1)
    XCTAssertNotNil(asks.first?.quickSingleQuestion)
    XCTAssertEqual(asks.first?.objectiveTitle, "릴리스 준비")
  }

  func testAdmiralAttachmentEndpointBuildsCanonicalPath() {
    let target = AttachmentPreviewTarget.admiral(messageId: "m-1", attachmentId: "a-2")
    let path = AttachmentEndpoint.preview(target).pathAndQuery
    XCTAssertEqual(path, "/api/v1/admiral/attachment?messageId=m-1&attachmentId=a-2")
  }

  func testAdmiralStyleSanitizationAndLookDraftContract() {
    let sanitized = AdmiralWire.decodeStyle([
      "tone": "invalid-tone",
      "hat": "unknown-hat",
      "cape": "unknown-cape",
      "trail": "unknown-trail",
    ])
    XCTAssertEqual(sanitized, .default)

    var draft = AdmiralLookDraft(style: .default)
    XCTAssertFalse(draft.isDirty)
    XCTAssertTrue(draft.isDefault)
    draft.tone = .cerulean
    draft.hat = .flowerCrown
    draft.cape = .aurora
    draft.trail = .sakura
    XCTAssertTrue(draft.isDirty)
    XCTAssertFalse(draft.isDefault)
    XCTAssertEqual(draft.currentStyle.wirePayload["hat"] as? String, "flower_crown")
    XCTAssertEqual(draft.currentStyle.wirePayload["cape"] as? String, "aurora")
    XCTAssertEqual(draft.currentStyle.wirePayload["trail"] as? String, "sakura")
    draft.resetToDefault()
    XCTAssertEqual(draft.currentStyle, .default)
  }

  func testAdmiralMetalUniformLayoutAndShaderCompilation() throws {
    // 10 x 16-byte SIMD fields = 160 bytes matching admiral.msl AdmiralUniforms exactly.
    XCTAssertEqual(MemoryLayout<AdmiralMetalUniforms>.stride, 160)
    XCTAssertEqual(Admiral3DSpecMath.resolveStarRgb(tone: .amber), SIMD3<Float>(1.0, 0.86, 0.22))
    XCTAssertEqual(Admiral3DSpecMath.hatCode("flower_crown"), 4)
    XCTAssertEqual(Admiral3DSpecMath.capeCode("aurora"), 4)

    if let device = MTLCreateSystemDefaultDevice() {
      let pipeline = AdmiralMetalEngine.compilePipeline(device: device, bundle: Bundle(for: AdmiralStore.self))
      XCTAssertNotNil(pipeline, "admiral.msl must compile cleanly on Metal")
    }
  }

  func testAdmiral3737ProtocolDecodingAndProjections() throws {
    let tfId = "099e62b5-101c-4157-9dee-cd07a6863ea5"
    let comId = "6902f2eb-23b2-4258-91a0-fa841162d7cf"
    let stateJson = Data("""
    {
      "reportLevel": "milestones",
      "lastAcknowledgedAt": 4000,
      "historyCount": 0,
      "enabled": true,
      "language": "ko",
      "coordinates": null,
      "defaults": { "model": "opus[1m]", "effort": "high" },
      "style": { "tone": "amber", "hat": "admiral", "cape": "starlight", "trail": "stardust" },
      "star": { "state": "attention", "reason": "task_attention", "activeTasks": 1, "attentionCount": 3, "updatedAt": 6000 },
      "run": { "phase": "idle", "totals": { "sessions": 1, "costUsd": 0, "actions": 1, "delegations": 2 } },
      "command": "full",
      "planning": { "id": "plan-1", "rev": 2, "name": "점검 작전", "aim": "배포 준비", "ships": [], "updatedAt": 5900 },
      "approvals": [
        {
          "id": "appr-1",
          "at": 5800,
          "title": "품질 최종 확인",
          "description": "QA 위임",
          "emoji": "🛡️",
          "items": [
            { "commodoreId": "\(comId)", "alias": "지안", "request": "전체 본문 그대로 확인해 주세요." },
            { "taskforceId": "\(tfId)", "alias": "함대 점검방", "request": "일정 공유해 주세요." }
          ]
        }
      ],
      "routines": [],
      "tasks": [
        {
          "id": "op-wave",
          "title": "단계별 배포",
          "description": "순차 작전",
          "emoji": "⚓",
          "delegationIds": ["d-orig", "d-retry", "d-excl"],
          "status": "completed",
          "createdAt": 1000,
          "updatedAt": 5000,
          "completedAt": 5000,
          "upcoming": [
            { "id": "ship-2", "commodoreId": "\(comId)", "goal": "2진 점검", "items": ["항목1"], "why": "담당", "wave": 2 }
          ],
          "hold": { "reason": "delegation_cancelled", "at": 5100 }
        },
        {
          "id": "op-done",
          "title": "완료 작전",
          "description": "",
          "emoji": "✅",
          "delegationIds": [],
          "status": "completed",
          "createdAt": 1000,
          "updatedAt": 5500,
          "completedAt": 5500
        }
      ],
      "delegations": [
        {
          "id": "d-orig", "taskId": "op-wave", "commodoreId": "\(comId)", "commodoreAlias": "지안",
          "request": "1차", "status": "cancelled", "needsAttention": false,
          "recoveredBy": "d-retry", "createdAt": 1000, "updatedAt": 2000
        },
        {
          "id": "d-retry", "taskId": "op-wave", "commodoreId": "\(comId)", "commodoreAlias": "지안",
          "request": "1차", "status": "completed", "needsAttention": false,
          "retryOf": "d-orig", "createdAt": 2100, "updatedAt": 3000
        },
        {
          "id": "d-excl", "taskId": "op-wave", "commodoreId": "\(comId)", "commodoreAlias": "지안",
          "request": "제외", "status": "cancelled", "needsAttention": false,
          "excludedAt": 3500, "createdAt": 1000, "updatedAt": 3500
        }
      ],
      "commodores": [
        {
          "commodoreId": "\(comId)", "label": "지안", "phase": "idle",
          "openAsks": 0, "activeDelegationCount": 0, "needsAttention": false,
          "objectives": [{ "objectiveId": "obj-from-com", "title": "목표 A", "status": "open", "missionsDone": 1, "missionsTotal": 2, "updatedAt": 5000 }]
        }
      ],
      "taskforces": [
        { "taskforceId": "\(tfId)", "name": "함대 점검방", "topic": "점검", "members": [{ "commodoreId": "\(comId)", "label": "지안" }], "openAsks": 0, "activeDelegationCount": 0 }
      ],
      "clearedThrough": 0,
      "updatedAt": 6000
    }
    """.utf8)

    let view = try AdmiralWire.decodeStateView(from: stateJson)
    XCTAssertEqual(view.command, .full)
    XCTAssertEqual(view.planning?.id, "plan-1")
    XCTAssertEqual(view.approvals.count, 1)
    XCTAssertEqual(view.approvals.first?.items.count, 2)
    XCTAssertTrue(AdmiralProjections.hasUnacknowledgedTasks(view))

    let waveOp = try XCTUnwrap(view.tasks.first { $0.id == "op-wave" })
    XCTAssertEqual(waveOp.effectiveStatus, .attention)
    XCTAssertTrue(waveOp.isRecallable)
    let byId = Dictionary(uniqueKeysWithValues: view.delegations.map { ($0.id, $0) })
    XCTAssertEqual(AdmiralProjections.classifyTaskSection(waveOp, delegationsById: byId), .attention)
    XCTAssertEqual(AdmiralProjections.displayState(for: byId["d-orig"]!) { byId[$0] }, .recovered)
    XCTAssertEqual(AdmiralProjections.displayState(for: byId["d-excl"]!) { byId[$0] }, .excluded)

    // C-A07: Objective owner union + taskforce OpenUI target
    XCTAssertEqual(AdmiralProjections.resolveObjectiveOwner("obj-from-com", state: view), comId)
    XCTAssertEqual(OpenUIText.target("taskforce:\(tfId)"), .taskforce)
    XCTAssertTrue(OpenUIText.target("taskforce:\(tfId)").isInternal)

    // C-A01: Chat transcript filtering hides thinking/tool/auto-report/planId, keeps 1 chrome_disconnected per turn
    let entries: [AdmiralTranscriptEntry] = [
      AdmiralTranscriptEntry(seq: 1, at: 1, turnId: "t1", kind: .message(text: "안녕", images: nil)),
      AdmiralTranscriptEntry(seq: 2, at: 2, turnId: "t1", kind: .thinking(text: "생각")),
      AdmiralTranscriptEntry(seq: 3, at: 3, turnId: "t1", kind: .tool(name: "admiral_tasks", detail: nil, ok: true, error: nil, toolUseId: "u1")),
      AdmiralTranscriptEntry(seq: 4, at: 4, turnId: "t1", kind: .tool(name: "browser", detail: nil, ok: false, error: "chrome_disconnected", toolUseId: "u2")),
      AdmiralTranscriptEntry(seq: 5, at: 5, turnId: "t1", kind: .tool(name: "browser", detail: nil, ok: false, error: "chrome_disconnected", toolUseId: "u3")),
      AdmiralTranscriptEntry(seq: 6, at: 6, turnId: "t1", kind: .text(text: "자동 보고", reportDelegationIds: ["d-orig"])),
      AdmiralTranscriptEntry(seq: 7, at: 7, turnId: "t2", planId: "plan-1", kind: .text(text: "입안 대화", reportDelegationIds: [])),
      AdmiralTranscriptEntry(seq: 8, at: 8, turnId: "t1", kind: .text(text: "본문 응답", reportDelegationIds: [])),
    ]
    let visible = AdmiralProjections.visibleChatEntries(from: entries, clearedThrough: 0)
    XCTAssertEqual(visible.map(\.seq), [1, 4, 8])

    // Inline @ references in decoded human transcript messages preserve readable labels
    let refEntry = AdmiralWire.decodeTranscriptEntry([
      "seq": 9,
      "at": 9000,
      "kind": "message",
      "text": "\u{FFFC} 상태 확인해 줘",
      "references": [["kind": "commodore", "id": comId, "title": "지안"]],
    ])
    if case .message(let decodedText, _) = refEntry?.kind {
      XCTAssertEqual(decodedText, "@지안 상태 확인해 줘")
    } else {
      XCTFail("Expected decoded message entry with resolved reference label")
    }

    // #3737 recall result & already_retried error payload decoding
    let recallJson = Data("""
    {"cancelled": 1, "stopped": 2, "posted": ["함대 점검방"], "objectives": [{"objectiveId": "o1", "commodoreId": "\(comId)", "title": "목표 1", "status": "open", "missionsDone": 0, "missionsTotal": 1, "updatedAt": 100}]}
    """.utf8)
    let recall = try AdmiralWire.decodeRecallResult(from: recallJson, taskTitle: "단계별 배포")
    XCTAssertEqual(recall.cancelled, 1)
    XCTAssertEqual(recall.stopped, 2)
    XCTAssertEqual(recall.posted, ["함대 점검방"])
    XCTAssertEqual(recall.objectives.count, 1)

    let errPayload = AdmiralWire.decodeErrorPayload(from: Data("""
    {"error": "already_retried", "retriedBy": "del-new-1"}
    """.utf8))
    XCTAssertEqual(errPayload, AdmiralErrorPayload(code: "already_retried", retriedBy: "del-new-1"))
    XCTAssertTrue(AdmiralStrings(isKorean: true).errorMessage(code: errPayload?.code, retriedBy: errPayload?.retriedBy).contains("del-new-1"))
  }
}
