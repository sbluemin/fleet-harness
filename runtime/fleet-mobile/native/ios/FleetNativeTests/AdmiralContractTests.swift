import Metal
import XCTest
@testable import FleetNative

final class AdmiralContractTests: XCTestCase {
  func testDisplaySettingsCodecDecodesAdmiralExperimentReadOnly() throws {
    let getJson = Data("""
    {
      "language": "ko",
      "lightMotion": false,
      "experiments": { "admiral": true }
    }
    """.utf8)
    let decoded = try DisplaySettingsCodec.decodeGetResponse(status: 200, body: getJson)
    XCTAssertTrue(decoded.value.admiralExperiment)

    let disabledJson = Data("""
    {
      "language": "ko",
      "lightMotion": false,
      "experiments": { "admiral": false }
    }
    """.utf8)
    let disabled = try DisplaySettingsCodec.decodeGetResponse(status: 200, body: disabledJson)
    XCTAssertFalse(disabled.value.admiralExperiment)
  }

  @MainActor
  func testDisplaySettingsStorePreservesAdmiralAcrossReloadFailureAndQuietRefresh() async throws {
    final class SequencedTransport: DisplaySettingsTransportPort, @unchecked Sendable {
      var responses: [Result<SettingsHTTPResponse, Error>]
      var onFetch: ((Int) async -> Void)?
      var fetchCount = 0
      init(_ responses: [Result<SettingsHTTPResponse, Error>]) { self.responses = responses }
      func fetchGlobalSettings(session: SettingsBoundSession) async throws -> SettingsHTTPResponse {
        fetchCount += 1
        let index = fetchCount
        if let onFetch { await onFetch(index) }
        return try responses.removeFirst().get()
      }
      func updateGlobalSettings(
        session: SettingsBoundSession,
        payload: DisplaySettingsMutationPayload
      ) async throws -> SettingsHTTPResponse {
        XCTFail("Admiral promotion must not write experiments")
        return SettingsHTTPResponse(status: 500, body: Data())
      }
    }

    let promoted = SettingsHTTPResponse(
      status: 200,
      body: Data(#"{"language":"ko","lightMotion":false,"experiments":{"admiral":true}}"#.utf8)
    )
    let offline = SettingsHTTPResponse(status: 503, body: Data(#"{"error":"offline"}"#.utf8))
    let disabled = SettingsHTTPResponse(
      status: 200,
      body: Data(#"{"language":"ko","lightMotion":false,"experiments":{"admiral":false}}"#.utf8)
    )
    let transport = SequencedTransport([
      .success(promoted),
      .success(offline),
      .success(offline),
      .success(disabled),
      .success(disabled),
    ])
    let store = DisplaySettingsStore(transport: transport)
    let session = SettingsBoundSession(
      identity: SettingsSessionIdentity(
        consoleId: "c1",
        accountKey: "a1",
        sessionKey: "s1",
        generation: 1,
        accessGrade: .full
      ),
      isValid: { true }
    )
    store.syncOwner(homeRegistration: .unregistered, homeSession: nil, activeSession: session)
    XCTAssertFalse(store.admiralEnabled)

    await store.load()
    XCTAssertEqual(store.loadStatus, .ready)
    XCTAssertTrue(store.admiralEnabled)

    // Subsequent settings read failure must not hide Admiral on a promoted server.
    await store.load()
    XCTAssertEqual(store.loadStatus, .failed)
    XCTAssertTrue(store.admiralEnabled)

    // Failed reconnect quiet refresh keeps the confirmed state without disturbing loadStatus.
    await store.refreshAdmiralExperimentQuietly()
    XCTAssertTrue(store.admiralEnabled)

    // Pre-promotion server disabling Admiral propagates via quiet refresh.
    await store.refreshAdmiralExperimentQuietly()
    XCTAssertFalse(store.admiralEnabled)

    // A socket update arriving while a reconnect refresh is in flight must not be overwritten by the stale GET.
    transport.onFetch = { [weak store] index in
      guard index == 5 else { return }
      await MainActor.run {
        store?.applyRemoteAdmiralExperiment(true)
      }
    }
    await store.refreshAdmiralExperimentQuietly()
    XCTAssertTrue(store.admiralEnabled)

    // Revoking the owner clears Admiral immediately.
    store.revokeCurrentOwner()
    XCTAssertFalse(store.admiralEnabled)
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

  func testAdmiralPlanFullDecodingProposalDiffAndDisableRules() throws {
    let planJson = Data("""
    {
      "id": "plan-42",
      "rev": 3,
      "name": "모바일 출시 점검",
      "aim": "iOS·Android 빌드와 회귀 확인을 마친다",
      "due": "오늘 18:00",
      "win": "양 플랫폼 단위 테스트 통과",
      "ships": [
        {
          "id": "s1",
          "commodoreId": "c1",
          "theaterId": "th1",
          "goal": "iOS 계약 점검",
          "items": ["모델 디코딩", "개시 가드"],
          "why": "iOS 전담 사령관",
          "wave": 1,
          "fallback": "실패 시 회귀 분기"
        },
        {
          "id": "s2",
          "taskforceId": "tf1",
          "goal": "통합 검증",
          "items": ["캡처 비교"],
          "why": "공동 점검 방",
          "wave": 2
        }
      ],
      "aside": [
        {
          "id": "s3",
          "commodoreId": "c2",
          "goal": "문서 보강",
          "items": [],
          "why": "후속 정리",
          "wave": 2
        }
      ],
      "moves": [
        { "id": "m1", "at": 1000, "by": "admiral", "text": "초안 편성" },
        { "id": "m2", "at": 2000, "by": "person", "text": "" }
      ],
      "proposal": {
        "id": "p1",
        "options": [
          {
            "id": "o1",
            "label": "1진에 통합 검증 합류",
            "detail": "병렬로 앞당겨요",
            "ships": [
              { "id": "s1", "commodoreId": "c1", "goal": "iOS 계약·UI 점검", "items": ["모델 디코딩", "개시 가드", "UI 확인"], "why": "iOS 전담", "wave": 1 },
              { "id": "s2", "taskforceId": "tf1", "goal": "통합 검증", "items": ["캡처 비교"], "why": "공동 점검 방", "wave": 1 },
              { "id": "s4", "commodoreId": "c3", "goal": "보안 검토", "items": ["경계 확인"], "why": "보안 담당", "wave": 2 }
            ]
          },
          { "id": "o2", "label": "현재 편성 유지" }
        ]
      },
      "consults": [
        { "id": "con1", "commodoreId": "c1", "question": "어떻게 검증할까요?", "status": "pending", "at": 1500 },
        { "id": "con2", "commodoreId": "c1", "question": "어떻게 검증할까요?", "status": "answered", "at": 1800, "approach": "단위 테스트 선행", "fallback": "재시도", "check": "커밋 전" }
      ],
      "createdAt": 1000,
      "updatedAt": 2500
    }
    """.utf8)
    let rawObj = try XCTUnwrap(JSONSerialization.jsonObject(with: planJson) as? [String: Any])
    let plan = try XCTUnwrap(AdmiralWire.decodePlan(rawObj))
    XCTAssertEqual(plan.id, "plan-42")
    XCTAssertEqual(plan.rev, 3)
    XCTAssertEqual(plan.due, "오늘 18:00")
    XCTAssertEqual(plan.win, "양 플랫폼 단위 테스트 통과")
    XCTAssertEqual(plan.ships.count, 2)
    XCTAssertEqual(plan.aside.count, 1)
    XCTAssertEqual(plan.moves.count, 2)
    XCTAssertEqual(plan.moves[1].by, .person)
    XCTAssertEqual(plan.moves[1].text, "")
    XCTAssertEqual(plan.proposal?.options.count, 2)
    XCTAssertEqual(plan.consults.count, 2)

    // Latest consult per Commodore deduplication
    let latestConsults = AdmiralProjections.latestConsultsByCommodore(plan.consults)
    XCTAssertEqual(latestConsults.count, 1)
    XCTAssertEqual(latestConsults.first?.id, "con2")
    XCTAssertEqual(latestConsults.first?.status, .answered)

    // Proposal diff computation (changed, moved, joined, dropped)
    let opt1Ships = try XCTUnwrap(plan.proposal?.options.first?.ships)
    let diffs = AdmiralProjections.computeProposalDiff(current: plan.ships, proposed: opt1Ships)
    XCTAssertEqual(diffs.first(where: { $0.ship.id == "s1" })?.kind, .changed)
    XCTAssertEqual(diffs.first(where: { $0.ship.id == "s2" })?.kind, .moved(fromWave: 2, toWave: 1))
    XCTAssertEqual(diffs.first(where: { $0.ship.id == "s4" })?.kind, .joined)
    let dropDiffs = AdmiralProjections.computeProposalDiff(current: plan.ships, proposed: [plan.ships[0]])
    XCTAssertEqual(dropDiffs.first(where: { $0.ship.id == "s2" })?.kind, .dropped)

    // Ship edit disable rules matching Console
    XCTAssertTrue(AdmiralProjections.canDropShip(in: plan))
    XCTAssertFalse(AdmiralProjections.canMoveShipEarlier(plan.ships[0])) // wave 1
    XCTAssertTrue(AdmiralProjections.canMoveShipEarlier(plan.ships[1]))  // wave 2
    XCTAssertTrue(AdmiralProjections.canMoveShipLater(plan.ships[0], in: plan))
    XCTAssertFalse(AdmiralProjections.canMoveShipLater(plan.ships[1], in: plan)) // sole ship in max wave

    let singleShipPlan = AdmiralPlan(id: "p-single", rev: 1, name: "", aim: "단독", ships: [plan.ships[0]])
    XCTAssertFalse(AdmiralProjections.canDropShip(in: singleShipPlan))

    // Assign edit sends strictly one target key
    let assignCommodore = AdmiralPlanEdit.assign(shipId: "s1", commodoreId: "c2", taskforceId: nil).wirePayload
    XCTAssertEqual(assignCommodore["commodoreId"] as? String, "c2")
    XCTAssertNil(assignCommodore["taskforceId"])
    let assignTaskForce = AdmiralPlanEdit.assign(shipId: "s1", commodoreId: nil, taskforceId: "tf1").wirePayload
    XCTAssertEqual(assignTaskForce["taskforceId"] as? String, "tf1")
    XCTAssertNil(assignTaskForce["commodoreId"])
  }

  func testAdmiralPlanRevisionGuardKeyboardGuardWaitingAndErrors() throws {
    let ship = AdmiralPlanShip(id: "s1", commodoreId: "c1", taskforceId: nil, theaterId: nil, goal: "목표", items: ["할 일"], why: "이유", wave: 1, fallback: nil)
    let rev1 = AdmiralPlan(id: "plan-1", rev: 1, name: "작전", aim: "목표", ships: [ship])
    let rev2 = AdmiralPlan(id: "plan-1", rev: 2, name: "작전", aim: "목표", ships: [ship])
    let rev3Empty = AdmiralPlan(id: "plan-1", rev: 3, name: "작전", aim: "목표", ships: [])

    var launchGuard = AdmiralLaunchRevisionGuard(seenRev: 1)
    XCTAssertTrue(launchGuard.canConfirmLaunch(plan: rev1, nowMs: 1000))

    // Concurrent SSE rev change blocks immediate tap with 500ms lock and updates seenRev without auto-launch
    XCTAssertTrue(launchGuard.observePlan(rev2, nowMs: 2000))
    XCTAssertEqual(launchGuard.seenRev, 2)
    XCTAssertEqual(launchGuard.warningCode, "plan_changed")
    XCTAssertFalse(launchGuard.canConfirmLaunch(plan: rev2, nowMs: 2200))
    XCTAssertTrue(launchGuard.canConfirmLaunch(plan: rev2, nowMs: 2500))

    // 409 plan_changed failure locks 500ms and disables launch when fleet becomes empty
    launchGuard.recordLaunchFailure(errorCode: "plan_changed", latestPlan: rev3Empty, nowMs: 3000)
    XCTAssertEqual(launchGuard.seenRev, 3)
    XCTAssertEqual(launchGuard.warningCode, "plan_empty")
    XCTAssertFalse(launchGuard.canConfirmLaunch(plan: rev3Empty, nowMs: 4000))

    // Remote close (`plan: null`) signals sheet dismissal
    XCTAssertFalse(launchGuard.observePlan(nil, nowMs: 5000))

    // E1/E2 inline launch button guards (keyboard open, verticalSizeClass == .compact, or height < 440pt incl. iPhone 16 landscape 372pt)
    XCTAssertTrue(AdmiralProjections.canShowPinnedLaunchButton(shipCount: 1, isKeyboardOpen: false, availableHeight: 600))
    XCTAssertFalse(AdmiralProjections.canShowPinnedLaunchButton(shipCount: 1, isKeyboardOpen: true, availableHeight: 600))
    XCTAssertFalse(AdmiralProjections.canShowPinnedLaunchButton(shipCount: 1, isKeyboardOpen: false, availableHeight: 372))
    XCTAssertFalse(AdmiralProjections.canShowPinnedLaunchButton(shipCount: 1, isKeyboardOpen: false, availableHeight: 500, isCompactVertical: true))
    XCTAssertFalse(AdmiralProjections.canShowPinnedLaunchButton(shipCount: 0, isKeyboardOpen: false, availableHeight: 600))
    XCTAssertEqual(AdmiralStrings(isKorean: true).errorMessage(code: "admiral_turn_failed", context: .plan), "제독이 응답하는 중 오류가 발생했어요.")
    for code in ["admiral_wave_paused", "admiral_delivery_paused", "objective_archived", "objective_unavailable", "agent_signed_out", "chat_cli_unavailable"] {
      XCTAssertNotEqual(AdmiralStrings(isKorean: true).holdReasonText(code), code, "Raw code leaked (ko): \(code)")
      XCTAssertNotEqual(AdmiralStrings(isKorean: false).holdReasonText(code), code, "Raw code leaked (en): \(code)")
    }
    XCTAssertEqual(AdmiralStrings(isKorean: true).holdReasonText("사용자 안내 문구"), "사용자 안내 문구")

    let pausedStateJson = Data("""
    {
      "routines": [
        {"id":"r1","name":"Daily","task":"Check","schedule":{"kind":"daily","time":"09:00","days":[1]},"enabled":false,"pausedBy":"person","pausedOnPromotion":true,"createdAt":1,"updatedAt":2}
      ],
      "delegations": [
        {"id":"d1","taskId":"t1","commodoreId":"c1","commodoreAlias":"C","request":"req","status":"failed","needsAttention":true,"attentionReason":"admiral_delivery_paused","tracking":{"delivery":"failed","outcome":"failed","issue":"stale_internal_issue"},"createdAt":1,"updatedAt":2},
        {"id":"d2","taskId":"t1","commodoreId":"c1","commodoreAlias":"C","request":"req","status":"completed","needsAttention":false,"tracking":{"delivery":"delivered","outcome":"completed","issue":"stale_internal_issue"},"createdAt":1,"updatedAt":2}
      ]
    }
    """.utf8)
    let pausedState = try AdmiralWire.decodeStateView(from: pausedStateJson)
    XCTAssertEqual(pausedState.routines.first?.id, "r1")
    XCTAssertEqual(pausedState.routines.first?.enabled, false)
    XCTAssertEqual(pausedState.routines.first?.pausedBy, "person")
    XCTAssertEqual(pausedState.delegations.first(where: { $0.id == "d1" })?.attentionReason, "admiral_delivery_paused")
    XCTAssertNil(pausedState.delegations.first(where: { $0.id == "d2" })?.attentionReason)
    XCTAssertEqual(AdmiralStrings(isKorean: true).errorMessage(code: "request_failed", context: .plan), "요청을 처리하지 못했어요.")
    XCTAssertEqual(AdmiralStrings(isKorean: false).errorMessage(code: "request_failed", context: .plan), "Could not process the request.")
    XCTAssertEqual(AdmiralStrings(isKorean: true).errorMessage(code: "unknown_internal_code", context: .plan), "입안 요청을 처리하지 못했어요.")

    // 4-stage waiting computation including 60s slow escalation
    let emptyPlan = AdmiralPlan(id: "p1", rev: 0, name: "", aim: "초안", ships: [])
    XCTAssertEqual(
      AdmiralProjections.computePlanWaitingState(
        plan: emptyPlan, state: nil, isTurning: true, isSending: false,
        hasLiveForPlan: false, hasError: false, waitingSinceMs: 1000, nowMs: 10_000
      ),
      .thinking
    )
    XCTAssertEqual(
      AdmiralProjections.computePlanWaitingState(
        plan: rev1, state: nil, isTurning: true, isSending: false,
        hasLiveForPlan: false, hasError: false, waitingSinceMs: 1000, nowMs: 10_000
      ),
      .briefing
    )
    XCTAssertEqual(
      AdmiralProjections.computePlanWaitingState(
        plan: rev1, state: nil, isTurning: true, isSending: false,
        hasLiveForPlan: false, hasError: false, waitingSinceMs: 1000, nowMs: 65_000
      ),
      .slow(consultingNames: [])
    )

    // 409 plan_changed error payload with rev & KO/EN messages
    let conflict = AdmiralWire.decodeErrorPayload(from: Data("""
    {"error": "plan_changed", "rev": 7}
    """.utf8))
    XCTAssertEqual(conflict, AdmiralErrorPayload(code: "plan_changed", rev: 7))
    XCTAssertEqual(
      AdmiralStrings(isKorean: true).errorMessage(code: "plan_changed", context: .plan),
      "방금 편성이 바뀌었어요. 바뀐 함대를 확인한 뒤 다시 개시해 주세요."
    )
    XCTAssertEqual(
      AdmiralStrings(isKorean: false).errorMessage(code: "proposal_expired", context: .plan),
      "That proposal is no longer active. Check the latest options or type a reply."
    )
    XCTAssertEqual(
      AdmiralStrings(isKorean: true).errorMessage(code: "monitoring_read_only", context: .plan),
      "읽기 전용 연결에서는 이 동작을 실행할 수 없어요."
    )
  }

  @MainActor
  func testAdmiralStoreBlocksPlanMutationsOnMonitoringSessionAndHandlesPlanNullSSE() async throws {
    let endpoint = ConsoleEndpoint(
      origin: "https://127.0.0.1:44321",
      hostname: "127.0.0.1",
      port: 44321,
      label: "Test",
      fingerprint: String(repeating: "B", count: 64)
    )
    let monitoringSession = ConsoleSessionHandle(
      activeConsoleId: "c-console",
      accountKey: "acct-1",
      sessionKey: "sess-ro",
      accessGrade: .monitoring,
      endpoint: endpoint,
      client: PinnedHTTPClient(),
      onUnauthorized: { _ in }
    )
    let store = AdmiralStore(session: monitoringSession)

    let sent = await store.sendMessage(text: "배포 준비해 줘", plan: true)
    XCTAssertFalse(sent)
    // Without a plan there is no planning screen, so the failure belongs to the chat.
    XCTAssertEqual(store.error, AdmiralStrings().errorMessage(code: "monitoring_read_only", context: .plan))
    XCTAssertNil(store.planError)

    // A late send result clears only what was sent, never text written since.
    let submitted = ComposerDocument("배포 준비해 줘")
    store.draft.document = ComposerDocument("그 사이 쓴 글")
    store.draft.clearSent(submitted, attachmentIds: [])
    XCTAssertEqual(store.draft.document.text, "그 사이 쓴 글")
    store.draft.document = submitted
    store.draft.clearSent(submitted, attachmentIds: [])
    XCTAssertTrue(store.draft.document.text.isEmpty)

    let editErr = await store.editPlan(planId: "p1", rev: 1, edit: .hold(shipId: "s1"))
    XCTAssertEqual(editErr?.code, "monitoring_read_only")

    let undoErr = await store.undoPlan(planId: "p1", moveId: "m1")
    XCTAssertEqual(undoErr?.code, "monitoring_read_only")

    let launchResult = await store.launchPlan(planId: "p1", rev: 1)
    if case .failure(let err) = launchResult {
      XCTAssertEqual(err.code, "monitoring_read_only")
    } else {
      XCTFail("Expected monitoring_read_only failure on launchPlan")
    }

    let closeErr = await store.closePlan(planId: "p1")
    XCTAssertEqual(closeErr?.code, "monitoring_read_only")

    // SSE op: "plan" populates and then safely clears on plan: null
    let baseState = try JSONSerialization.jsonObject(with: Data("""
    {
      "reportLevel": "milestones",
      "lastAcknowledgedAt": 0,
      "historyCount": 0,
      "enabled": true,
      "language": "ko",
      "defaults": { "model": "opus[1m]", "effort": "high" },
      "star": { "state": "idle", "activeTasks": 0, "attentionCount": 0, "updatedAt": 1 },
      "run": { "phase": "idle", "totals": { "sessions": 0, "costUsd": 0, "actions": 0, "delegations": 0 } },
      "routines": [],
      "tasks": [],
      "delegations": [],
      "commodores": [],
      "taskforces": [],
      "clearedThrough": 0,
      "updatedAt": 1
    }
    """.utf8)) as! [String: Any]
    store.applyEventObject(op: "state", obj: ["state": baseState])
    store.applyEventObject(op: "plan", obj: [
      "plan": [
        "id": "plan-sse",
        "rev": 1,
        "name": "실시간 작전",
        "aim": "동기화",
        "ships": [],
        "aside": [],
        "moves": [],
        "consults": [],
        "createdAt": 100,
        "updatedAt": 200,
      ] as [String: Any],
    ])
    // A plan started elsewhere waits behind the chat until it is resumed here.
    XCTAssertEqual(store.planning?.id, "plan-sse")
    XCTAssertFalse(store.isPlanStageOpen)
    _ = await store.enterPlanning()
    XCTAssertTrue(store.isPlanStageOpen)
    store.leavePlanStage()
    XCTAssertFalse(store.isPlanStageOpen)

    store.applyEventObject(op: "plan", obj: ["plan": NSNull()])
    XCTAssertNil(store.planning)
    XCTAssertFalse(store.isPlanStageOpen)
  }

  @MainActor
  func testAdmiralStoreSettleApprovalPreservesRestoredCardOnLateResponse() async throws {
    let gate = ApprovalRequestGate()
    let transport = FakeAdmiralApprovalTransport(gate: gate)
    let session = ConsoleSessionHandle(
      activeConsoleId: "c-console",
      accountKey: "acct-1",
      sessionKey: "sess-full",
      accessGrade: .full,
      endpoint: ConsoleEndpoint(
        origin: "https://127.0.0.1:44321",
        hostname: "127.0.0.1",
        port: 44321,
        label: "Test",
        fingerprint: String(repeating: "C", count: 64)
      ),
      client: transport,
      onUnauthorized: { _ in }
    )
    let store = AdmiralStore(session: session)

    func makeApprovalObject(id: String) -> [String: Any] {
      [
        "id": id,
        "at": 5800,
        "title": "위임 승인",
        "description": "확인",
        "emoji": "🛡️",
        "items": [
          ["commodoreId": "c1", "alias": "지안", "request": "확인해 주세요."],
        ],
      ]
    }

    func makeStateObject(approvals: [[String: Any]]) -> [String: Any] {
      [
        "reportLevel": "milestones",
        "lastAcknowledgedAt": 0,
        "historyCount": 0,
        "enabled": true,
        "language": "ko",
        "defaults": ["model": "opus[1m]", "effort": "high"],
        "star": ["state": "attention", "activeTasks": 0, "attentionCount": approvals.count, "updatedAt": 1],
        "run": ["phase": "idle", "totals": ["sessions": 0, "costUsd": 0, "actions": 0, "delegations": 0]],
        "approvals": approvals,
        "routines": [],
        "tasks": [],
        "delegations": [],
        "commodores": [],
        "taskforces": [],
        "clearedThrough": 0,
        "updatedAt": 1,
      ]
    }

    // 1. Delayed response: approve -> restore via "approvals" event -> late 200 must keep restored card.
    store.applyEventObject(op: "state", obj: ["state": makeStateObject(approvals: [makeApprovalObject(id: "appr-1")])])
    XCTAssertEqual(store.approvals.map(\.id), ["appr-1"])

    let lateApproveTask = Task { await store.settleApproval(id: "appr-1", approve: true) }
    await gate.waitUntilBlocked()
    XCTAssertTrue(store.busyApprovalIds.contains("appr-1"))

    store.applyEventObject(op: "approvals", obj: ["approvals": []])
    XCTAssertTrue(store.approvals.isEmpty)
    store.applyEventObject(op: "approvals", obj: ["approvals": [makeApprovalObject(id: "appr-1")]])
    XCTAssertEqual(store.approvals.map(\.id), ["appr-1"])

    await gate.resume(with: ConsoleJSONResponse(status: 200, body: Data("{}".utf8)))
    let lateApproveErr = await lateApproveTask.value
    XCTAssertNil(lateApproveErr)
    XCTAssertEqual(store.approvals.map(\.id), ["appr-1"])

    // 2. State reload during in-flight request: late unknown_approval must also keep newer state's card.
    let lateUnknownTask = Task { await store.settleApproval(id: "appr-1", approve: true) }
    await gate.waitUntilBlocked()
    store.applyEventObject(op: "state", obj: ["state": makeStateObject(approvals: [makeApprovalObject(id: "appr-1")])])
    await gate.resume(with: ConsoleJSONResponse(status: 404, body: Data(#"{"error":"unknown_approval"}"#.utf8)))
    let lateUnknownErr = await lateUnknownTask.value
    XCTAssertEqual(lateUnknownErr?.code, "unknown_approval")
    XCTAssertEqual(store.approvals.map(\.id), ["appr-1"])

    // 3. Normal approve and decline with no intervening approvals update remove cards immediately.
    transport.useGate = false
    transport.immediateResponse = ConsoleJSONResponse(status: 200, body: Data("{}".utf8))
    store.applyEventObject(
      op: "state",
      obj: ["state": makeStateObject(approvals: [makeApprovalObject(id: "appr-ok"), makeApprovalObject(id: "appr-no")])]
    )

    let okErr = await store.settleApproval(id: "appr-ok", approve: true)
    XCTAssertNil(okErr)
    XCTAssertEqual(store.approvals.map(\.id), ["appr-no"])

    let declineErr = await store.settleApproval(id: "appr-no", approve: false)
    XCTAssertNil(declineErr)
    XCTAssertTrue(store.approvals.isEmpty)
    XCTAssertEqual(transport.recordedRequests.suffix(2).map(\.approve), [true, false])

    // 4. Normal unknown_approval with no intervening approvals update still removes the stale card.
    transport.immediateResponse = ConsoleJSONResponse(status: 404, body: Data(#"{"error":"unknown_approval"}"#.utf8))
    store.applyEventObject(op: "state", obj: ["state": makeStateObject(approvals: [makeApprovalObject(id: "appr-stale")])])
    let staleErr = await store.settleApproval(id: "appr-stale", approve: true)
    XCTAssertEqual(staleErr?.code, "unknown_approval")
    XCTAssertTrue(store.approvals.isEmpty)
  }

  func testStructuredDelegationFieldsHeadlineAndPlanShipFieldsContract() throws {
    let stateJson = Data("""
    {
      "approvals": [
        {
          "id": "appr-fields",
          "at": 100,
          "title": "구조화 승인",
          "description": "4칸·2칸·비정상·구형 확인",
          "emoji": "📋",
          "items": [
            {
              "commodoreId": "c1",
              "alias": "지안",
              "request": "# 목표\\n배포 확인\\n- 체크 1",
              "fields": {
                "goal": "배포 확인\\n- 체크 1\\n- 체크 2",
                "context": "정식 릴리스 전 최종 확인\\n두 번째 줄",
                "personWords": "한국어에서는 한국어 제목으로 보여 줘",
                "constraints": "기존 서버 호환 유지"
              }
            },
            {
              "commodoreId": "c2",
              "alias": "서연",
              "request": "# 목표\\n필수 두 칸",
              "fields": {
                "goal": "필수 두 칸",
                "context": "선택 칸은 비어 있음",
                "personWords": "   ",
                "constraints": ""
              }
            },
            {
              "commodoreId": "c3",
              "alias": "민수",
              "request": "비정상 fields 대체 본문",
              "fields": ["not", "an", "object"]
            },
            {
              "commodoreId": "c4",
              "alias": "하늘",
              "request": "비정상 값 대체 본문",
              "fields": { "goal": 123, "context": null }
            }
          ]
        }
      ],
      "delegations": [
        {
          "id": "d-structured",
          "taskId": "t1",
          "commodoreId": "c1",
          "commodoreAlias": "지안",
          "request": "# 목표\\n다른 줄",
          "fields": { "goal": "할 일 첫 줄\\n- 세부 항목", "context": "배경" },
          "status": "working",
          "needsAttention": false,
          "createdAt": 1,
          "updatedAt": 2
        }
      ],
      "planning": {
        "id": "plan-fields",
        "rev": 1,
        "name": "입안",
        "aim": "확인",
        "ships": [
          {
            "id": "s1",
            "commodoreId": "c1",
            "goal": "배 목표",
            "items": ["항목 1"],
            "personWords": "사람 원문 첫 줄\\n둘째 줄",
            "constraints": "제약 사항",
            "why": "담당",
            "wave": 1
          }
        ]
      }
    }
    """.utf8)

    let view = try AdmiralWire.decodeStateView(from: stateJson)
    let items = try XCTUnwrap(view.approvals.first?.items)
    XCTAssertEqual(items.count, 4)

    let allFour = try XCTUnwrap(items[0].fields?.nonEmptySections)
    XCTAssertEqual(allFour.map(\.key), [.goal, .context, .personWords, .constraints])
    XCTAssertEqual(allFour[0].value, "배포 확인\n- 체크 1\n- 체크 2")
    XCTAssertEqual(allFour[1].value, "정식 릴리스 전 최종 확인\n두 번째 줄")

    let requiredTwo = try XCTUnwrap(items[1].fields?.nonEmptySections)
    XCTAssertEqual(requiredTwo.map(\.key), [.goal, .context])

    XCTAssertNil(items[2].fields)
    XCTAssertEqual(items[2].request, "비정상 fields 대체 본문")
    XCTAssertNil(items[3].fields)
    XCTAssertEqual(items[3].request, "비정상 값 대체 본문")

    let ko = AdmiralStrings(isKorean: true)
    let en = AdmiralStrings(isKorean: false)
    XCTAssertEqual(AdmiralDelegationFieldKey.allCases.map(ko.delegationFieldTitle), ["목표", "배경", "사람 원문", "제약"])
    XCTAssertEqual(AdmiralDelegationFieldKey.allCases.map(en.delegationFieldTitle), ["Goal", "Context", "Person's words", "Constraints"])

    let del = try XCTUnwrap(view.delegations.first)
    XCTAssertEqual(AdmiralProjections.delegationHeadline(request: del.request, fields: del.fields), "할 일 첫 줄")
    XCTAssertEqual(AdmiralProjections.delegationHeadline(request: "# Goal\nShip it\n- detail"), "Ship it")
    XCTAssertEqual(AdmiralProjections.delegationHeadline(request: "# 목표\n출시 점검\n- 세부"), "출시 점검")
    XCTAssertEqual(AdmiralProjections.delegationHeadline(request: "Goal: Inline title\n- detail"), "Inline title")
    XCTAssertEqual(AdmiralProjections.delegationHeadline(request: "목표: 한 줄 제목\n- 세부"), "한 줄 제목")
    XCTAssertEqual(AdmiralProjections.delegationHeadline(request: "예전 요청 첫 줄\n둘째 줄"), "예전 요청 첫 줄")
    XCTAssertEqual(AdmiralProjections.delegationHeadline(request: "   \n "), "")

    let ship = try XCTUnwrap(view.planning?.ships.first)
    XCTAssertEqual(ship.personWords, "사람 원문 첫 줄\n둘째 줄")
    XCTAssertEqual(ship.constraints, "제약 사항")
  }

  func testOperationMentionsReachTheConsoleByIdAndFallBackToTheirTitle() throws {
    func task(_ id: String, _ title: String, _ status: AdmiralTaskStatus, at: Int64, completedAt: Int64? = nil) -> AdmiralTask {
      AdmiralTask(id: id, title: title, description: "", emoji: "🧾", delegationIds: [], status: status,
                  createdAt: at, updatedAt: at, completedAt: completedAt, archivedAt: nil)
    }
    let day: Int64 = 86_400_000
    let recent = AdmiralOperationMentions.recent([
      task("done", "정산", .completed, at: 9, completedAt: 2 * day), task("old", "옛 정산", .completed, at: 8, completedAt: 1),
      task("a1", "결제 수정", .active, at: 1), task("a2", "결제 문구", .active, at: 2), task("ask", "영수증", .attention, at: 0),
    ], nowMs: 2 * day + 1)
    XCTAssertEqual(recent.map(\.id), ["ask", "a2", "a1", "done"])
    XCTAssertEqual(AdmiralOperationMentions.matching("결제", in: recent, delegations: []).map(\.id), ["a2", "a1"])

    let mark = "\u{FFFC}"
    let operation = ComposerCandidate(.operation(id: "a1", emoji: "🧾"), title: "결제 수정")
    let room = ComposerCandidate(.taskforce("t1"), title: "출시반")
    let document = ComposerDocument("\(mark) \(mark) 상태는?", chips: [0: operation, 2: room])
    let sent = document.outgoing()
    XCTAssertEqual(sent.text, "\(mark) \(mark) 상태는?")
    XCTAssertEqual(sent.references.map { $0.wire as? [String: String] },
                   [["kind": "operation", "id": "a1"], ["kind": "taskforce", "id": "t1"]])
    let plain = document.outgoing(operationsAsText: true)
    XCTAssertEqual(plain.text, "@결제 수정 \(mark) 상태는?")
    XCTAssertEqual(plain.references, [.taskforce("t1")])
  }
}

private actor ApprovalRequestGate {
  private var blockedWaiter: CheckedContinuation<Void, Never>?
  private var responseWaiter: CheckedContinuation<ConsoleJSONResponse, Never>?
  private var isBlocked = false

  func suspendForResponse() async -> ConsoleJSONResponse {
    isBlocked = true
    blockedWaiter?.resume()
    blockedWaiter = nil
    return await withCheckedContinuation { continuation in
      responseWaiter = continuation
    }
  }

  func waitUntilBlocked() async {
    guard !isBlocked else { return }
    await withCheckedContinuation { continuation in
      blockedWaiter = continuation
    }
  }

  func resume(with response: ConsoleJSONResponse) {
    isBlocked = false
    responseWaiter?.resume(returning: response)
    responseWaiter = nil
  }
}

private final class FakeAdmiralApprovalTransport: ConsoleTransportClient, @unchecked Sendable {
  struct RecordedApprovalRequest: Sendable {
    let id: String
    let approve: Bool
  }

  private let lock = NSLock()
  private let gate: ApprovalRequestGate
  var pairingSecret: String?
  var useGate = true
  var immediateResponse = ConsoleJSONResponse(status: 200, body: Data("{}".utf8))
  private var _recordedRequests: [RecordedApprovalRequest] = []
  var recordedRequests: [RecordedApprovalRequest] { lock.withLock { _recordedRequests } }

  init(gate: ApprovalRequestGate) {
    self.gate = gate
  }

  func restorePairing(_ secret: String) throws { pairingSecret = secret }
  func join(target: AccessTarget, deviceName: String) async throws -> ConsoleAccessGrade? { .full }
  func resume(endpoint: ConsoleEndpoint, deviceName: String) async throws -> ConsoleAccessGrade? { .full }
  func fetchCommodores(endpoint: ConsoleEndpoint) async throws -> CommodoreListResponse {
    CommodoreListResponse(commodores: [], order: nil)
  }
  func fetchRoster(endpoint: ConsoleEndpoint) async throws -> [CommodoreSummary] { [] }
  func fetchAvatars(endpoint: ConsoleEndpoint) async throws -> [String: MongleLook] { [:] }
  func resetSession() {}

  func post(
    endpoint: ConsoleEndpoint,
    route: ConsoleRoute,
    body: Data,
    clientSendId: UUID?,
    request: RequestLifetime
  ) async throws -> ConsoleJSONResponse {
    XCTAssertEqual(route, .admiralApproval)
    XCTAssertNil(clientSendId)
    let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
    let id = try XCTUnwrap(json["id"] as? String)
    let approve = try XCTUnwrap(json["approve"] as? Bool)
    lock.withLock {
      _recordedRequests.append(RecordedApprovalRequest(id: id, approve: approve))
    }
    if useGate {
      return await gate.suspendForResponse()
    }
    return immediateResponse
  }
}
