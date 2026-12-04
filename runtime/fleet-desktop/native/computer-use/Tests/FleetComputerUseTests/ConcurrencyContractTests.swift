import Foundation
import Testing
@testable import FleetComputerUse

private final class FakeHIDSource: @unchecked Sendable {
  private let lock = NSLock()
  private var nowValue: Double
  private var lastEventAt: Double
  private var triggerCount = 0

  init(now: Double, lastEventAt: Double) {
    self.nowValue = now
    self.lastEventAt = lastEventAt
  }

  func set(now: Double, lastEventAt: Double? = nil) {
    lock.lock()
    nowValue = now
    if let lastEventAt { self.lastEventAt = lastEventAt }
    lock.unlock()
  }

  func clock() -> Double {
    lock.lock(); defer { lock.unlock() }
    return nowValue
  }

  func idle() -> Double {
    lock.lock(); defer { lock.unlock() }
    return max(0, nowValue - lastEventAt)
  }

  func recordTrigger() {
    lock.lock(); triggerCount += 1; lock.unlock()
  }

  var triggers: Int {
    lock.lock(); defer { lock.unlock() }
    return triggerCount
  }
}

struct ConcurrencyContractTests {
  @Test func normalizesBundleAppKeyIdenticallyAcrossResolveAndWindows() {
    let canonical = "/System/Applications/메모.app".precomposedStringWithCanonicalMapping
    let nfdSymlink = "/Applications/\("메모".decomposedStringWithCanonicalMapping).app/"
    let fromResolve = AppIdentity.bundleKey(canonicalPath: canonical)
    let fromWindows = AppIdentity.key(
      bundlePath: nfdSymlink,
      pid: 42,
      started: Date(timeIntervalSince1970: 1_700_000_000.123456),
      resolveRealpath: { _ in canonical }
    )
    #expect(fromResolve == fromWindows)
    #expect(fromResolve.hasPrefix("app:/"))
  }

  @Test func assignsLifecycleScopedProcessKeyForNonBundleApps() {
    let first = AppIdentity.key(bundlePath: "", pid: 500, started: Date(timeIntervalSince1970: 1_700_000_000.25))
    let same = AppIdentity.key(bundlePath: "/tmp/plain-binary", pid: 500, started: Date(timeIntervalSince1970: 1_700_000_000.25), resolveRealpath: { $0 })
    let reusedPid = AppIdentity.key(bundlePath: nil, pid: 500, started: Date(timeIntervalSince1970: 1_700_000_005.25))
    #expect(first == same)
    #expect(first != reusedPid)
    #expect(first.hasPrefix("pid:500:"))
  }

  @Test func detectsNewPhysicalInputOnceWithoutMisclassifyingPastInputOrStalls() {
    // 감시 시작(100.0) 5ms 직전의 과거 입력은 오인하지 않는다.
    let source = FakeHIDSource(now: 100.000, lastEventAt: 99.995)
    let monitor = HumanInputMonitor(
      pollIntervalMs: nil,
      clock: { source.clock() },
      sampleIdle: { source.idle() },
      onTriggered: { source.recordTrigger() }
    )
    monitor.arm()

    source.set(now: 100.050)
    #expect(!monitor.poll())
    #expect(!monitor.isTriggered)
    #expect(source.triggers == 0)

    // 스레드 지연이 생겨 before와 idle 샘플이 벌어져도 과거 입력은 발동하지 않는다.
    var detector = HumanInputDetector()
    detector.arm(afterSample: 100.000)
    let triggeredOnStall = detector.observe(before: 100.050, idleSeconds: 0.255, after: 100.250)
    #expect(!triggeredOnStall)

    // 감시 시작 이후 실제 새 물리 입력이 들어오면 로컬 억제 + 콜백 1회만 발동한다.
    source.set(now: 100.250, lastEventAt: 100.200)
    #expect(monitor.poll())
    #expect(monitor.isTriggered)
    #expect(source.triggers == 1)

    // 이후 반복 폴링·추가 입력에도 이벤트는 다시 나가지 않는다.
    source.set(now: 100.400, lastEventAt: 100.380)
    #expect(monitor.poll())
    #expect(source.triggers == 1)
  }

  @Test func clearsActivationWatchWhenThirdAppBecomesFrontmost() {
    let target = ActivationWatch.Target(pid: 200, previousPid: 100, previousWindow: 10)
    #expect(ActivationWatch.onActivated(activatedPid: 999, ownPid: 999, isSiblingHelper: false, watched: target) == .ignore)
    #expect(ActivationWatch.onActivated(activatedPid: 998, ownPid: 999, isSiblingHelper: true, watched: target) == .ignore)
    #expect(ActivationWatch.onActivated(activatedPid: 300, ownPid: 999, isSiblingHelper: false, watched: target) == .clear)
    #expect(ActivationWatch.onActivated(activatedPid: 200, ownPid: 999, isSiblingHelper: false, watched: target) == .restore(target))
  }
}
