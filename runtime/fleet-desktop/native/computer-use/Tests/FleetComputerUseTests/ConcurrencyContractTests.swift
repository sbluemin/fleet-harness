import Foundation
import Testing
@testable import FleetComputerUse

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

  @Test func clearsActivationWatchWhenThirdAppBecomesFrontmost() {
    let target = ActivationWatch.Target(pid: 200, previousPid: 100, previousWindow: 10)
    #expect(ActivationWatch.onActivated(activatedPid: 999, ownPid: 999, isSiblingHelper: false, watched: target) == .ignore)
    #expect(ActivationWatch.onActivated(activatedPid: 998, ownPid: 999, isSiblingHelper: true, watched: target) == .ignore)
    #expect(ActivationWatch.onActivated(activatedPid: 300, ownPid: 999, isSiblingHelper: false, watched: target) == .clear)
    #expect(ActivationWatch.onActivated(activatedPid: 200, ownPid: 999, isSiblingHelper: false, watched: target) == .restore(target))
  }
}
