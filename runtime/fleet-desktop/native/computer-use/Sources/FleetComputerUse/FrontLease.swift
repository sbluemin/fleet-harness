import AppKit
import ApplicationServices

/// Only an explicit, short-lived lease permits a foreground retry. A matching
/// token alone is not proof that the user left the target window in front.
@MainActor final class FrontLease {
  struct Ticket {
    let token: UUID
    let target: WindowKey
    let deadline: Double

    func allows(_ token: UUID, _ key: WindowKey, now: Double, focused: Bool) -> Bool {
      self.token == token && target == key && now < deadline && focused
    }
  }

  var busy: Bool { ticket != nil || restoring }
  private var restoring = false
  private var ticket: Ticket?
  private var previous: NSRunningApplication?
  private var previousWindow: CGWindowID?
  private var expiry: Task<Void, Never>?
  private var observer: NSObjectProtocol?
  private var interrupted = false
  private var last: (token: UUID, restored: Bool)?

  static func token(_ value: Any?) throws -> UUID {
    guard let value = value as? String, let id = UUID(uuidString: value) else { throw HelperError("invalid_params", "focusToken") }
    return id
  }

  static func needsExplicitFront(engine: Engine, hitRole: String?, hasFocusRecord: Bool, focused: @autoclosure () -> Bool) -> Bool {
    // Only used for inactive clicks that already require a focus record. Preserve
    // AXPress, web engines and identifiable controls with a background route.
    if !hasFocusRecord { return true }
    guard engine == .appkit, hitRole == nil || hitRole == "AXUnknown" || hitRole == "AXWindow" else { return false }
    return !focused()
  }

  private static func front(_ key: WindowKey) -> Bool {
    NSWorkspace.shared.frontmostApplication?.processIdentifier == key.pid && Foreground.frontWindow(of: key.pid) == key.id
  }

  private static func focused(_ win: WindowInfo) -> Bool {
    win.visible && AXReader.reportsFocusedWindow(win) && front(win.key)
  }

  func check(_ token: UUID, _ win: WindowInfo) throws {
    try Task.checkCancellation()
    let permissions = HelperPermissions()
    guard permissions.allowed else { throw permissions.error }
    guard let ticket, ticket.allows(token, win.key, now: clockNow(), focused: !interrupted && Self.focused(win)) else {
      throw HelperError("foreground_unavailable")
    }
  }

  func bring(_ token: UUID, _ win: WindowInfo) async throws {
    if ticket != nil { return try check(token, win) }
    guard !restoring, last?.token != token, win.visible, let target = NSRunningApplication(processIdentifier: win.key.pid),
          let original = NSWorkspace.shared.frontmostApplication, original.processIdentifier != getpid(),
          let root = AXReader.window(win) else { throw HelperError("foreground_unavailable") }
    let wid = Foreground.frontWindow(of: original.processIdentifier)
    previous = original
    previousWindow = wid
    interrupted = false
    ticket = Ticket(token: token, target: win.key, deadline: clockNow() + 60)
    do {
      if !Self.focused(win) {
        try Task.checkCancellation()
        guard NSWorkspace.shared.frontmostApplication == original,
              Foreground.frontWindow(of: original.processIdentifier) == wid,
              Foreground.windowIsOnscreen(pid: win.key.pid, window: win.key.id),
              original == target || target.activate(options: []) else { throw HelperError("foreground_unavailable") }
        let end = clockNow() + 0.8
        var raised = false
        while !Self.focused(win) {
          let front = NSWorkspace.shared.frontmostApplication
          guard clockNow() < end, front == target || front == original else { throw HelperError("foreground_unavailable") }
          if front == target && !raised {
            raised = true
            _ = AXUIElementPerformAction(root, kAXRaiseAction as CFString)
          }
          try await pause(20)
        }
      }
      try check(token, win)
      observer = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [weak self] note in
        guard let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication, app.processIdentifier != win.key.pid else { return }
        MainActor.assumeIsolated { self?.interrupted = true }
      }
      expiry = Task { [weak self] in
        do { try await pause(60_000) } catch { return }
        _ = await self?.restore(token)
      }
    } catch {
      _ = await restore(token)
      throw error
    }
  }

  @discardableResult func restore(_ token: UUID? = nil) async -> Bool {
    guard let active = ticket, token == nil || token == active.token else { return token == last?.token && last?.restored == true }
    ticket = nil
    expiry?.cancel(); expiry = nil
    if let observer { NSWorkspace.shared.notificationCenter.removeObserver(observer); self.observer = nil }
    let original = previous, wid = previousWindow
    previous = nil; previousWindow = nil
    last = (active.token, false)
    guard !interrupted, let original, !original.isTerminated, let wid,
          let target = NSRunningApplication(processIdentifier: active.target.pid), !target.isTerminated,
          (target.launchDate ?? kernelLaunchDate(active.target.pid)) == active.target.launched,
          original.processIdentifier != active.target.pid || wid != active.target.id,
          Foreground.windowIsOnscreen(pid: original.processIdentifier, window: wid), Self.front(active.target) else { return false }
    restoring = true
    defer { restoring = false }
    let restored = await Foreground.restoreWindow(pid: original.processIdentifier, window: wid, from: active.target.pid)
    last = (active.token, restored)
    return restored
  }
}
