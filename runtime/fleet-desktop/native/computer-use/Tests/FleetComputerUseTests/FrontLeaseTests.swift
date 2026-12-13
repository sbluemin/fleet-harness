import AppKit
import Testing
@testable import FleetComputerUse

@MainActor struct FrontLeaseTests {
  let key = WindowKey(pid: 123, id: 456, launched: Date(timeIntervalSince1970: 10))

  @Test func bindsTokenToOneLiveFocusedWindowAndDeadline() throws {
    let id = UUID()
    let ticket = FrontLease.Ticket(token: id, target: key, deadline: 60)
    #expect(try FrontLease.token(id.uuidString) == id)
    #expect(throws: HelperError.self) { try FrontLease.token("invalid") }
    #expect(ticket.allows(id, key, now: 59, focused: true))
    #expect(!ticket.allows(id, key, now: 60, focused: true))
    #expect(!ticket.allows(id, key, now: 1, focused: false))
    #expect(!ticket.allows(UUID(), key, now: 1, focused: true))
    #expect(!ticket.allows(id, WindowKey(pid: 123, id: 457, launched: key.launched), now: 1, focused: true))
    #expect(!ticket.allows(id, WindowKey(pid: 123, id: 456, launched: Date(timeIntervalSince1970: 11)), now: 1, focused: true))
  }

  @Test func noSessionDoesNotClaimRestoration() async {
    let lease = FrontLease()
    let token = UUID()
    #expect(!lease.busy)
    #expect(await !lease.restore(token))
    #expect(await !lease.restore(token))
  }

  @Test func keepsExistingBackgroundRoutesWhenFocusRecordIsAvailable() {
    for engine: Engine in [.electron, .webkit, .chromium] {
      #expect(!FrontLease.needsExplicitFront(engine: engine, hitRole: nil, hasFocusRecord: true, focused: false))
    }
    for role in ["AXGroup", "AXLayoutArea", "AXButton"] {
      #expect(!FrontLease.needsExplicitFront(engine: .appkit, hitRole: role, hasFocusRecord: true, focused: false))
    }
    #expect(FrontLease.needsExplicitFront(engine: .electron, hitRole: nil, hasFocusRecord: false, focused: false))
    #expect(FrontLease.needsExplicitFront(engine: .appkit, hitRole: "AXWindow", hasFocusRecord: true, focused: false))
    #expect(!FrontLease.needsExplicitFront(engine: .appkit, hitRole: "AXWindow", hasFocusRecord: true, focused: true))
  }

  @Test func primerDownCountsAsPossibleDeliveryBeforeTargetRevalidation() async throws {
    let win = WindowInfo(key: key, app: "Fixture", bundleId: "", bundlePath: "", title: "",
                         frame: CGRect(x: 0, y: 0, width: 300, height: 200), front: false,
                         hidden: false, minimized: false, onCurrentSpace: true, engine: .appkit)
    let down = try #require(CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: .zero, mouseButton: .left))
    let sequence = EventSequence(beforeFocusPrimer: [.init(event: down, delayAfter: 0)], events: [], needsFocus: false)
    var posted = false, count = 0
    do {
      try await sequence.send(to: win, using: WindowSymbols(), revalidate: {
        if count > 0 { throw HelperError("stale_element") }
      }, onPosted: { posted = true }, post: { _, _ in
        #expect(posted)
        count += 1
      })
      Issue.record("stale target was not detected")
    } catch let error as HelperError { #expect(error.code == "stale_element") }
    #expect(posted && count == 1)
  }
}
