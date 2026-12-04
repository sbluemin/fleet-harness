import AppKit
import Darwin

enum ActivationWatch {
  struct Target: Equatable {
    let pid: pid_t
    let previousPid: pid_t
    let previousWindow: CGWindowID?
  }

  enum Decision: Equatable {
    case ignore
    case restore(Target)
    case clear
  }

  /// 백그라운드 입력 감시 중 다른 앱이 활성화됐을 때의 결정.
  /// - 감시 대상 앱이 스스로 앞으로 오면 직전 앱 복원을 시작한다.
  /// - 제3 앱이 앞으로 오면 감시를 비워 옛 직전 창을 제3 앱 위로 되돌리지 않게 한다.
  static func onActivated(activatedPid: pid_t, ownPid: pid_t, isSiblingHelper: Bool, watched: Target?) -> Decision {
    guard activatedPid != ownPid, !isSiblingHelper else { return .ignore }
    guard let watched else { return .ignore }
    if activatedPid == watched.pid { return .restore(watched) }
    return .clear
  }
}

/// 헬퍼는 사람의 전면 앱을 가져가지 않는다. 명시적인 활성화 호출이 없어도 전면 앱 아래에서 자식으로 뜬 헬퍼가 실행 직후 활성 앱이
/// 되는 경우가 있었다(dbdbe742 실측: 20회 중 3~5회, 일부는 300ms 넘게 유지되어 사람의 키 입력이 보이지 않는 헬퍼로 갔다).
/// 헬퍼가 활성화되면 직전의 전면 앱에 활성화를 곧바로 돌려준다. 헬퍼에는 사람이 눌러 활성화할 창이 없으므로 되돌리는 것이 늘 맞다.
@MainActor final class ActivationGuard {
  private var previous: NSRunningApplication?
  private var observer: NSObjectProtocol?
  private(set) var yields = 0

  /// 백그라운드 이벤트를 보내는 동안 대상 앱이 스스로 앞으로 오면(Parallels는 창 클릭을 받으면 자신을 활성화했다, eb7cf15c 실측)
  /// 곧바로 직전 앱으로 되돌린다. 백그라운드 입력은 사람의 전면 앱을 바꾸지 않는다는 약속을 지킨다.
  private var watched: (target: ActivationWatch.Target, previous: NSRunningApplication)?
  private var restoring: Task<Bool, Never>?

  private static func isSiblingHelper(_ app: NSRunningApplication) -> Bool {
    guard app.processIdentifier != getpid(), let ownBundle = Bundle.main.bundleIdentifier, !ownBundle.isEmpty else { return false }
    return app.bundleIdentifier == ownBundle
  }

  func watch(_ pid: pid_t) {
    restoring = nil
    guard let front = NSWorkspace.shared.frontmostApplication,
          front.processIdentifier != pid,
          front.processIdentifier != getpid(),
          !Self.isSiblingHelper(front) else { watched = nil; return }
    let window = Foreground.frontWindow(of: front.processIdentifier)
    watched = (ActivationWatch.Target(pid: pid, previousPid: front.processIdentifier, previousWindow: window), front)
  }

  /// 동작이 어떤 경로로 끝나든 감시를 멈춘다. 이후 사람이 직접 그 앱을 고르는 것은 되돌리지 않는다.
  func stopWatching() { watched = nil }

  /// 감시를 끝낸다. 대상 앱이 앞으로 왔다면 복원 여부를 돌려준다.
  func unwatch() async -> Bool? {
    watched = nil
    guard let restoring else { return nil }
    self.restoring = nil
    return await restoring.value
  }

  private func handleActivated(_ app: NSRunningApplication) {
    let decision = ActivationWatch.onActivated(
      activatedPid: app.processIdentifier,
      ownPid: getpid(),
      isSiblingHelper: Self.isSiblingHelper(app),
      watched: watched?.target
    )
    switch decision {
    case .ignore: return
    case .clear:
      watched = nil
    case .restore(let target):
      guard let current = watched, restoring == nil else { return }
      let session = Foreground.Session(target: target.pid, previous: current.previous, previousWindow: target.previousWindow, switched: true, started: clockNow())
      restoring = Task { @MainActor in await Foreground.restore(session) }
    }
  }

  func start() {
    let own = getpid()
    if let front = NSWorkspace.shared.frontmostApplication, front.processIdentifier != own, !Self.isSiblingHelper(front) { previous = front }
    observer = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification,
                                                                 object: nil, queue: .main) { [weak self] note in
      guard let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
      MainActor.assumeIsolated {
        guard let self else { return }
        if app.processIdentifier == own { self.yieldActivation() }
        else {
          if !Self.isSiblingHelper(app) { self.previous = app }
          self.handleActivated(app)
        }
      }
    }
  }

  private func yieldActivation() {
    yields += 1
    // 알림이 도착할 때 이미 제3 앱이 앞이면 건드리지 않는다.
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == getpid() else { return }
    // 직전 앱의 창이 지금 화면(현재 스페이스)에 없으면 그 앱을 활성화할 때 macOS가 그 창이 있는 스페이스로 화면을 넘길 수 있다.
    // 그때는 헬퍼만 비활성화해 화면에 있는 창의 앱에 넘긴다.
    guard let previous, !previous.isTerminated, Self.hasOnscreenWindow(previous.processIdentifier) else { NSApp.deactivate(); return }
    if #available(macOS 14.0, *) {
      NSApp.yieldActivation(to: previous)
      _ = previous.activate()
    } else {
      _ = previous.activate(options: [])
    }
  }

  private static func hasOnscreenWindow(_ pid: pid_t) -> Bool {
    let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [Object] ?? []
    return rows.contains { $0[kCGWindowOwnerPID as String] as? pid_t == pid && $0[kCGWindowLayer as String] as? Int == 0 }
  }
}
