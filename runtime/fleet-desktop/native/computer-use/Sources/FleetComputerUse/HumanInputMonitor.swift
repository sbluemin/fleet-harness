import CoreGraphics
import Dispatch
import Foundation

/// 기존 HID 유휴 타이머(`CGEventSource.secondsSinceLastEventType(.hidSystemState, ...)`)의
/// 활동 시각만 확인하는 비내용 감지기. 새 TCC 권한이나 이벤트 탭을 사용하지 않는다.
struct HumanInputDetector: Sendable {
  /// `ProcessInfo.systemUptime`과 HID 시계 간 미세 오차를 흡수하는 여유(초).
  static let defaultTolerance: Double = 0.015

  private(set) var baseline: Double?
  private(set) var triggered = false
  private let tolerance: Double

  init(tolerance: Double = defaultTolerance) {
    self.tolerance = tolerance
  }

  /// 감시 시작 시점의 단조 시계를 기준선으로 고정한다. 이 시각 이전의 과거 입력은 오인하지 않는다.
  mutating func arm(afterSample now: Double) {
    guard !triggered, now.isFinite else { return }
    baseline = now
  }

  /// `before <= sample <= after` 구간에서 측정한 HID 유휴 시간(`idleSeconds`)으로 새 입력 여부를 판별한다.
  /// 실제 이벤트 시각 `e`는 `before - idleSeconds <= e <= after - idleSeconds`를 만족하므로,
  /// 하한(`before - idleSeconds`)이 기준선+여유를 넘을 때만 참을 정확히 한 번 반환한다.
  mutating func observe(before: Double, idleSeconds: Double, after: Double) -> Bool {
    guard !triggered, let baseline else { return false }
    guard before.isFinite, after.isFinite, idleSeconds.isFinite, idleSeconds >= 0 else { return false }
    let lowerBound = before - idleSeconds
    guard lowerBound > baseline + tolerance else { return false }
    triggered = true
    return true
  }
}

final class HumanInputMonitor: @unchecked Sendable {
  private let lock = NSLock()
  private let queue = DispatchQueue(label: "com.dotobokuri.fleet-console.computer-use.human-input", qos: .userInteractive)
  private let pollIntervalMs: Int?
  private let clock: @Sendable () -> Double
  private let sampleIdle: @Sendable () -> Double
  private let onTriggered: @Sendable () -> Void
  private var detector: HumanInputDetector
  private var timer: DispatchSourceTimer?
  private var stopped = false

  static func systemIdleSeconds() -> Double {
    CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: CGEventType(rawValue: ~0)!)
  }

  init(
    tolerance: Double = HumanInputDetector.defaultTolerance,
    pollIntervalMs: Int? = 50,
    clock: @escaping @Sendable () -> Double = { clockNow() },
    sampleIdle: @escaping @Sendable () -> Double = { HumanInputMonitor.systemIdleSeconds() },
    onTriggered: @escaping @Sendable () -> Void = {}
  ) {
    self.detector = HumanInputDetector(tolerance: tolerance)
    self.pollIntervalMs = pollIntervalMs.map { max(10, $0) }
    self.clock = clock
    self.sampleIdle = sampleIdle
    self.onTriggered = onTriggered
  }

  deinit {
    stop()
  }

  var isTriggered: Bool {
    lock.lock(); defer { lock.unlock() }
    return detector.triggered
  }

  var isArmed: Bool {
    lock.lock(); defer { lock.unlock() }
    return detector.baseline != nil && !stopped
  }

  /// 세션 감시를 시작한다(이미 시작·발동·중단되었으면 무동작).
  func arm() {
    _ = sampleIdle()
    let now = clock()
    lock.lock()
    defer { lock.unlock() }
    guard !stopped, !detector.triggered, detector.baseline == nil else { return }
    detector.arm(afterSample: now)
    if let interval = pollIntervalMs {
      let source = DispatchSource.makeTimerSource(queue: queue)
      source.schedule(deadline: .now() + .milliseconds(interval), repeating: .milliseconds(interval), leeway: .milliseconds(10))
      source.setEventHandler { [weak self] in
        _ = self?.poll()
      }
      timer = source
      source.resume()
    }
  }

  /// 즉시 HID 활동 시각을 확인한다. 새 물리 입력이 감지되면 로컬 전송을 억제하도록 잠그고 콜백을 정확히 한 번 호출한다.
  @discardableResult
  func poll() -> Bool {
    lock.lock()
    if stopped { lock.unlock(); return false }
    if detector.triggered { lock.unlock(); return true }
    if detector.baseline == nil { lock.unlock(); return false }
    lock.unlock()

    let before = clock()
    let idle = sampleIdle()
    let after = clock()

    var shouldNotify = false
    var result = false
    lock.lock()
    if !stopped {
      if detector.triggered {
        result = true
      } else if detector.observe(before: before, idleSeconds: idle, after: after) {
        shouldNotify = true
        result = true
        timer?.cancel()
        timer = nil
      }
    }
    lock.unlock()

    if shouldNotify { onTriggered() }
    return result
  }

  func stop() {
    lock.lock()
    stopped = true
    let active = timer
    timer = nil
    lock.unlock()
    active?.cancel()
  }
}
