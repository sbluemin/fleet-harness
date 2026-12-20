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
}
