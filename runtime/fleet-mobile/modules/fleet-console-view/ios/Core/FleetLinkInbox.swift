import Foundation

// FleetLinkInbox.kt의 이식. 프로세스 전용 원샷 핸드오프 — 크리덴셜을 든 access URI를
// 익스포트된 링크 핸들러와 네이티브 콘솔 뷰 사이에서 딱 한 번 넘긴다. 프로세스가 죽으면
// 소비되지 않은 크리덴셜은 의도적으로 사라진다(어디에도 영속하지 않는다).
//
// Kotlin의 detach(next)는 클로저의 identity로 비교하지만 Swift 클로저에는 identity가 없다.
// 따라서 수신자를 참조 타입으로 감싸 === 로 비교한다 — attach/detach가 같은 인스턴스를
// 넘길 때만 해제되는 원본 동작을 보존한다.
public final class FleetLinkReceiver {
  let handle: (String) -> Void
  public init(_ handle: @escaping (String) -> Void) { self.handle = handle }
}

public enum FleetLinkInbox {
  public static let maxInputLength = 4096
  private static let prefix = "fleet://join?code="

  private static let lock = NSLock()
  private static var pending: String?
  private static var receiver: FleetLinkReceiver?

  // isCandidate는 대소문자·경계까지 정확하다(파서의 대소문자 무시와 달리). 원본과 동일하게
  // 접두사는 정확히 "fleet://join?code=" 이고 길이는 1..MAX.
  public static func isCandidate(_ value: String?) -> Bool {
    guard let value else { return false }
    // 길이는 Kotlin String.length(UTF-16 코드 유닛) 기준.
    let length = value.utf16.count
    return length >= 1 && length <= maxInputLength && value.hasPrefix(prefix)
  }

  public static func offer(_ value: String) {
    guard isCandidate(value) else { return }
    lock.lock()
    pending = value
    lock.unlock()
    drain()
  }

  // true면 대기 링크를 이 호출에서 동기 전달했다. 뷰는 이 값으로 영속 activeTarget 재연결을
  // 건너뛴다 — 콜드 스타트 fleet:// 가 저장된 타깃보다 앞선다.
  @discardableResult
  public static func attach(_ next: FleetLinkReceiver) -> Bool {
    lock.lock()
    receiver = next
    lock.unlock()
    return drain()
  }

  public static func detach(_ next: FleetLinkReceiver) {
    lock.lock()
    if receiver === next { receiver = nil }
    lock.unlock()
  }

  @discardableResult
  static func consume() -> String? {
    lock.lock()
    defer { lock.unlock() }
    let value = pending
    pending = nil
    return value
  }

  @discardableResult
  private static func drain() -> Bool {
    lock.lock()
    let active = receiver
    lock.unlock()
    guard let active else { return false }
    guard let value = consume() else { return false }
    active.handle(value)
    return true
  }

  // 테스트 격리를 위한 리셋(프로덕션 경로에서는 호출하지 않는다).
  static func resetForTesting() {
    lock.lock()
    pending = nil
    receiver = nil
    lock.unlock()
  }
}

/// 게이트웨이가 뜨기 전에 도착한 차가운 시작 딥링크를 상한(기본 4)까지 보관하는 대기열(Android `PendingLinkQueue`와 동일).
/// - 게이트웨이가 이미 떠 있으면 즉시 대상을 돌려준다.
/// - 대기열이 가득 차면 가장 오래된 항목을 버리고 새 항목을 넣는다.
/// - `activate(_:)`는 같은 잠금 안에서 대상을 게시하고 대기 링크를 FIFO 순으로 비워 돌려준다.
/// - `onStartFailed()`·`onDetached()`는 대기 링크를 즉시 비우고 닫아 토큰이 메모리에 남지 않게 한다.
/// - 링크 원문은 절대 로그하지 않는다.
public final class PendingLinkQueue<Target: AnyObject>: @unchecked Sendable {
  public static var defaultMaxEntries: Int { 4 }

  public let maxEntries: Int
  private let lock = NSLock()
  private var queue: [String] = []
  private var target: Target?
  private var closed = false
  private var detached = false

  /// 이전 시도의 링크를 되살리지 않고 실패한 부팅만 다시 시작한다.
  public func beginRetry() -> Bool {
    lock.lock(); defer { lock.unlock() }
    guard closed, !detached else { return false }
    closed = false
    return true
  }

  public init(maxEntries: Int = PendingLinkQueue.defaultMaxEntries) {
    precondition(maxEntries > 0, "maxEntries must be positive")
    self.maxEntries = maxEntries
  }

  /// 활성 게이트웨이가 있으면 돌려주고, 없으면 상한까지 보관하고 nil을 돌려준다.
  /// 이미 닫혔으면(뷰 분리·게이트웨이 부팅 실패) 버리고 nil을 돌려준다.
  public func enqueueOrTarget(_ link: String) -> Target? {
    lock.lock(); defer { lock.unlock() }
    if closed { return nil }
    if let target { return target }
    while queue.count >= maxEntries {
      queue.removeFirst()
    }
    queue.append(link)
    return nil
  }

  /// 게이트웨이 시작 성공 시 같은 잠금 안에서 대상을 게시하고 대기 링크를 FIFO 순서로 비워 돌려준다.
  /// 이미 닫혔으면 큐를 비우고 nil을 돌려준다.
  public func activate(_ readyTarget: Target) -> [String]? {
    lock.lock(); defer { lock.unlock() }
    if closed {
      queue.removeAll()
      return nil
    }
    target = readyTarget
    let drained = queue
    queue.removeAll()
    return drained
  }

  /// 게이트웨이 부팅 실패 시 대기 링크를 즉시 비우고 이후 보관을 막는다.
  public func onStartFailed() {
    lock.lock(); defer { lock.unlock() }
    closed = true
    target = nil
    queue.removeAll()
  }

  /// 뷰 분리/종료 시 대기 링크를 즉시 비우고 닫으며, 이미 게시된 대상이 있으면 돌려준다.
  @discardableResult
  public func onDetached() -> Target? {
    lock.lock(); defer { lock.unlock() }
    let previous = target
    detached = true
    closed = true
    target = nil
    queue.removeAll()
    return previous
  }

  func pendingCount() -> Int {
    lock.lock(); defer { lock.unlock() }
    return queue.count
  }

  func pendingSnapshot() -> [String] {
    lock.lock(); defer { lock.unlock() }
    return queue
  }
}
