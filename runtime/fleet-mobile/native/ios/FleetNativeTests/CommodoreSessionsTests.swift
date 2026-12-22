import Foundation
import XCTest
@testable import FleetNative

@MainActor
final class CommodoreSessionsTests: XCTestCase {
  private let me = "c-me"
  private let other = "c-other"

  func testSessionsAndAttentionStayOnTheirOwner() {
    let running = ObjectiveItem(id: "o-run", commodoreId: me, title: "running",
                                commander: ObjectiveCommanderInfo(started: true))
    let fresh = ObjectiveItem(id: "o-fresh", commodoreId: me, title: "fresh")
    let done = ObjectiveItem(id: "o-done", commodoreId: me, title: "done",
                             commander: ObjectiveCommanderInfo(started: true), done: ObjectiveCompletion(at: 1))
    let foreign = ObjectiveItem(id: "o-foreign", commodoreId: other, title: "foreign",
                                commander: ObjectiveCommanderInfo(started: true))
    let myQuestion = AttentionRow(id: "q", title: "q", detail: "", expiresAt: nil,
                                  destination: .question(ownerId: me, askId: "ask-1"))
    let foreignWait = AttentionRow(id: "w", title: "w", detail: "", expiresAt: nil,
                                   destination: .commander(ownerId: other, objectiveId: "o-foreign"))

    let snapshot = CommodoreSessionsSnapshot(commodoreId: me, objectives: [running, fresh, done, foreign],
                                              attention: [myQuestion, foreignWait])
    XCTAssertEqual(snapshot.attention, [myQuestion])
    XCTAssertEqual(snapshot.objectives.map(\.id).sorted(), ["o-done", "o-fresh", "o-run"])
  }

  func testWaitingObjectivesReplaceDuplicatesBeforeSearchAndFilters() {
    let fresh = ObjectiveItem(id: "a", commodoreId: me, title: "Alpha")
    let waiting = ObjectiveItem(id: "b", commodoreId: me, title: "Beta")
    let review = ObjectiveItem(id: "r", commodoreId: me, title: "Review", awaitingReview: true)
    let done = ObjectiveItem(id: "d", commodoreId: me, title: "Done", done: .init(at: 4))
    let running = ObjectiveItem(id: "c", commodoreId: me, title: "Current", commenced: true, boardUpdatedAt: 20)
    let progressed = ObjectiveItem(id: "p", commodoreId: me, title: "Progress", commenced: true,
                                   missions: [.init(id: "m", text: "Task", done: true)])
    let duplicate = AttentionRow(id: "w", title: "Target", detail: "", expiresAt: nil,
                                 destination: .commander(ownerId: me, objectiveId: "b"))
    let question = AttentionRow(id: "q", title: "Ask", detail: "Target", expiresAt: nil,
                                destination: .question(ownerId: me, askId: "ask"))
    let unlisted = AttentionRow(id: "u", title: "Missing", detail: "", expiresAt: nil,
                                destination: .information(ownerId: me, objectiveId: "unlisted"))
    let snapshot = CommodoreSessionsSnapshot(commodoreId: me, objectives: [running, done, review, fresh, progressed, waiting],
                                              attention: [duplicate, question, unlisted])
    var options = CommodoreSessionOptions()
    let all = snapshot.results(options)
    XCTAssertEqual(all.attention, [question, unlisted])
    XCTAssertEqual(all.active.map(\.id), ["b", "r", "p", "c"])
    XCTAssertEqual(all.fresh, [fresh])
    XCTAssertEqual(all.completed, [done])
    options.filter = .active
    let active = snapshot.results(options)
    XCTAssertEqual(active.active, all.active)
    XCTAssertTrue(active.attention.isEmpty && active.fresh.isEmpty && active.completed.isEmpty)
    options.filter = .waiting
    XCTAssertEqual(snapshot.results(options).active, [waiting, review])
    options.query = "  tARGEt "
    XCTAssertEqual(snapshot.results(options).attention, [question])
    options.query = "ETA"
    XCTAssertEqual(snapshot.results(options).active, [waiting])
    options.query = "Alpha"
    XCTAssertTrue(snapshot.results(options).isEmpty)
  }

  func testApprovalAndQuestionUseTheirRequestObjectiveBeforeGrouping() {
    let owner = CommodoreSummary(commodoreId: me, alias: nil, label: "Owner", theaters: [], active: true,
      run: CommodoreRunStatus(phase: "idle", step: nil, reason: nil, nextWakeAt: nil), last: nil)
    let board = MobileHomeActiveObjective(id: "o", commodoreId: me, commodoreName: owner.displayName,
      title: "Review", tone: .awaiting, progress: nil, activityAt: 1)
    let approval = AttentionRequest(id: "use", ownerId: me,
      payload: .computer(objectiveId: board.id, tools: ["tool"], requestedBy: ["member"], expiresAt: 50))
    let ask = AttentionRequest(id: "ask", ownerId: me, payload: .ask(reason: "Next?", questions: []),
                               questionObjectiveId: "other")
    let scope = AttentionScope(consoleId: "local", accountKey: "person", sessionKey: "generation")
    let items = [ask, approval].map { AttentionItemState(selection: .init(scope: scope, request: $0, revision: 1),
                                                        phase: .ready, canSubmit: true) }
    let projection = AttentionProjection(items: items, objectives: [board], commodores: [owner], now: 1, english: true)
    let snapshot = CommodoreSessionsSnapshot(commodoreId: me, objectives: [
      ObjectiveItem(id: "o", commodoreId: me, title: "Review"),
      ObjectiveItem(id: "other", commodoreId: me, title: "Ask")
    ], attention: projection.rows(for: me), projection: projection)
    XCTAssertTrue(snapshot.attention.isEmpty)
    XCTAssertEqual(snapshot.waiting, ["o", "other"])
  }

  func testSearchOnlyOverridesFoldsUntilQueryClears() {
    var options = CommodoreSessionOptions()
    XCTAssertTrue(options.isOpen(.fresh))
    XCTAssertFalse(options.isOpen(.done))
    options.toggle(.fresh)
    options.query = "project"
    XCTAssertTrue(options.isOpen(.fresh))
    XCTAssertTrue(options.isOpen(.done))
    options.toggle(.done)
    XCTAssertFalse(options.isOpen(.done))
    options.query = ""
    XCTAssertFalse(options.isOpen(.fresh))
    XCTAssertFalse(options.isOpen(.done))
  }

  private func reads() -> CommodoreSessionReads {
    let suite = "sessions.tests.\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    addTeardownBlock { UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite) }
    return CommodoreSessionReads(consoleId: me, defaults: defaults)
  }

  private func item(at: Double, completed: Bool = false) -> ObjectiveItem {
    ObjectiveItem(id: "o", commodoreId: me, title: "Test", done: completed ? .init(at: 30) : nil,
                  consultations: [.init(at: at, reply: nil)])
  }

  func testNewConsultationReplyOrActiveCommodoreActionIsUnread() throws {
    let reads = reads()
    let initial = ObjectiveItem(id: "o", commodoreId: me, title: "Test")
    XCTAssertTrue(reads.unreadIDs([initial]).isEmpty)
    XCTAssertEqual(reads.unreadIDs([item(at: 5)]), ["o"])
    _ = reads.unreadIDs([item(at: 5)], viewing: "o")
    let json = """
    {"id":"o","commodoreId":"c-me","title":"Test","consultations":[{"at":4,"reply":{"at":6}},{"at":5}],
     "actions":[{"id":"a","kind":"edit","at":9,"by":{"kind":"commodore"}},
                {"id":"b","kind":"mission-reopened","at":10,"by":{"kind":"commodore"}},
                {"id":"c","kind":"steer","at":11,"by":"commander"}]}
    """
    let reply = try JSONDecoder().decode(ObjectiveItem.self, from: Data(json.utf8))
    XCTAssertEqual(reply.latestActivityAt, 6)
    XCTAssertEqual(reads.unreadIDs([reply]), ["o"])
    _ = reads.unreadIDs([reply], viewing: "o")
    let action = ObjectiveActionRecord(id: "d", at: 7, by: .commodore(commodoreId: me, why: nil), kind: "decision")
    XCTAssertEqual(reads.unreadIDs([ObjectiveItem(id: "o", commodoreId: me, title: "Test", actions: [action])]), ["o"])
  }

  func testViewingClearsUnreadAndAdvancesEvenDuringUpdatesWithoutRegression() {
    let reads = reads()
    _ = reads.unreadIDs([item(at: 1)])
    XCTAssertEqual(reads.unreadIDs([item(at: 10)]), ["o"])
    XCTAssertTrue(reads.unreadIDs([item(at: 10)], viewing: "o").isEmpty)
    XCTAssertTrue(reads.unreadIDs([item(at: 20)], viewing: "o").isEmpty)
    _ = reads.unreadIDs([item(at: 5)], viewing: "o")
    XCTAssertTrue(reads.unreadIDs([item(at: 20)]).isEmpty)
  }

  func testCompletedObjectiveSuppressesNewActivity() {
    let reads = reads()
    _ = reads.unreadIDs([item(at: 1)])
    XCTAssertTrue(reads.unreadIDs([item(at: 20, completed: true)]).isEmpty)
  }

  func testFirstEncounterSeedsServerActivityWithoutUnread() {
    let reads = reads()
    XCTAssertTrue(reads.unreadIDs([item(at: 10)]).isEmpty)
    XCTAssertTrue(reads.unreadIDs([item(at: 10)]).isEmpty)
    XCTAssertEqual(reads.unreadIDs([item(at: 11)]), ["o"])
  }

  func testRestartKeepsReadsForThisConsoleOnly() {
    let suite = "sessions.tests.\(UUID().uuidString)"
    defer { UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite) }
    func restart(_ console: String) -> CommodoreSessionReads {
      CommodoreSessionReads(consoleId: console, defaults: UserDefaults(suiteName: suite)!)
    }
    _ = restart("A").unreadIDs([item(at: 1)])
    _ = restart("A").unreadIDs([item(at: 10)], viewing: "o")
    XCTAssertTrue(restart("A").unreadIDs([item(at: 10)]).isEmpty)
    XCTAssertTrue(restart("B").unreadIDs([item(at: 20)]).isEmpty)
    XCTAssertEqual(restart("A").unreadIDs([item(at: 11)]), ["o"])
  }

  func testStatusLabelDistinguishesReviewFromReplyWait() throws {
    let review = ObjectiveItem(id: "r", commodoreId: me, title: "Review", awaitingReview: true)
    let question = ObjectiveItem(id: "q", commodoreId: me, title: "Question", commenced: true)
    let criteriaJson = """
    {"id":"c","commodoreId":"c-me","title":"Criteria","criteriaProposals":[{"id":"p1","kind":"add","text":"Rule"}],"personHolds":[{"target":"criteria","reason":"Approve","at":1}]}
    """
    let criteria = try JSONDecoder().decode(ObjectiveItem.self, from: Data(criteriaJson.utf8))
    let bothJson = """
    {"id":"b","commodoreId":"c-me","title":"Both","awaitingReview":true,"criteriaProposals":[{"id":"p1","kind":"add","text":"Rule"}],"personHolds":[{"target":"criteria","reason":"Approve","at":1}]}
    """
    let both = try JSONDecoder().decode(ObjectiveItem.self, from: Data(bothJson.utf8))

    XCTAssertEqual(CommodoreSessionsSnapshot.statusLabel(for: review, waiting: false, isKorean: true), "검토 대기")
    XCTAssertEqual(CommodoreSessionsSnapshot.statusLabel(for: review, waiting: false, isKorean: false), "Awaiting review")
    XCTAssertEqual(CommodoreSessionsSnapshot.statusLabel(for: question, waiting: true, isKorean: true), "응답 대기")
    XCTAssertEqual(CommodoreSessionsSnapshot.statusLabel(for: question, waiting: true, isKorean: false), "Awaiting reply")
    XCTAssertEqual(CommodoreSessionsSnapshot.statusLabel(for: criteria, waiting: false, isKorean: true), "응답 대기")
    XCTAssertEqual(CommodoreSessionsSnapshot.statusLabel(for: criteria, waiting: false, isKorean: false), "Awaiting reply")
    XCTAssertEqual(CommodoreSessionsSnapshot.statusLabel(for: both, waiting: true, isKorean: true), "검토 대기")
    XCTAssertEqual(CommodoreSessionsSnapshot.statusLabel(for: both, waiting: true, isKorean: false), "Awaiting review")
  }
}
