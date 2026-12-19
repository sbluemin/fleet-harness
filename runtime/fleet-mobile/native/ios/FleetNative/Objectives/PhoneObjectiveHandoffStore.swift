import Combine
import Foundation

/// Owned by a single login. Only a tap can resolve a destination, and only for that delivery.
@MainActor
final class PhoneObjectiveHandoffStore: ObservableObject {
  struct Banner: Identifiable {
    enum State { case pending, checking, failed }

    let id = UUID()
    let handoff: PhoneObjectiveHandoff
    var state: State = .pending
  }

  @Published private(set) var banner: Banner?
  private weak var session: ConsoleSessionHandle?

  init(session: ConsoleSessionHandle) {
    self.session = session
  }

  func receive(_ frame: PhoneObjectiveHandoffFrame) {
    guard let session, session.isValid, session.accessGrade == .full,
          case .apply(let handoff) = frame else { return }
    banner = Banner(handoff: handoff)
  }

  func dismiss() {
    banner = nil
  }

  func open(_ id: UUID, activeSession: () -> ConsoleSessionHandle?,
            present: (ObjectiveItem) -> Bool) async {
    guard let current = banner, current.id == id, current.state != .checking else { return }
    guard let session, session === activeSession(), session.isValid, session.accessGrade == .full else {
      dismiss()
      return
    }
    banner?.state = .checking
    let result = await ObjectiveStateTransport.fetchDirectObjective(session: session, target: current.handoff.target)
    // Dismissing or replacing a banner while its request is running revokes the tap.
    guard banner?.id == id else { return }
    guard session === activeSession(), session.isValid, session.accessGrade == .full else {
      dismiss()
      return
    }
    switch result {
    case .archived(let item), .unarchived(let item):
      if !Task.isCancelled, present(item) {
        dismiss()
        return
      }
    case .missing, .loading, .blocked, .failed:
      break
    }
    banner?.state = .failed
  }
}
