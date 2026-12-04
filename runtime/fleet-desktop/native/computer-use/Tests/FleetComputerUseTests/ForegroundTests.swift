import Carbon
import CoreGraphics
import Testing
@testable import FleetComputerUse

struct ForegroundTests {
  private let own = ForegroundRoute(pid: 100, window: 4778, frame: CGRect(x: 0, y: 0, width: 500, height: 400))

  @Test func routesToTheRemotePanelServiceOnlyWhenAnotherProcessOwnsTheWindow() {
    let panel = CGRect(x: 10, y: 20, width: 300, height: 200)
    #expect(Foreground.remote(own, owner: 200, window: 4780, frame: panel) == ForegroundRoute(pid: 200, window: 4780, frame: panel))
    #expect(Foreground.remote(own, owner: 100, window: 4790, frame: panel) == own)
    #expect(Foreground.remote(own, owner: 0, window: 4780, frame: panel) == own)
    #expect(Foreground.remote(own, owner: 200, window: 4780, frame: .zero) == own)
  }

  @Test func mapsDeleteToTheMacBackspaceKey() throws {
    #expect(try KeyStroke("cmd+delete").code == CGKeyCode(kVK_Delete))
    #expect(try KeyStroke("forwarddelete").code == CGKeyCode(kVK_ForwardDelete))
  }

  @Test func typesUSLayoutASCIIAndRefusesEverythingElse() throws {
    let keys = try #require(Foreground.asciiKeys("aZ!\n"))
    #expect(keys.map(\.code) == [kVK_ANSI_A, kVK_ANSI_Z, kVK_ANSI_1, kVK_Return].map { CGKeyCode($0) })
    #expect(keys.map(\.flags) == [[], .maskShift, .maskShift, []])
    #expect(Foreground.asciiKeys("한") == nil)
    #expect(Foreground.asciiKeys("é") == nil)
  }

  @Test func restoresPreviousOnlyWhileTargetIsFrontmostAndPreviousWindowRemainsOnscreen() {
    #expect(Foreground.shouldRestore(switched: true, targetPid: 200, frontmostPid: 200, previousPid: 100, previousTerminated: false, previousHasOnscreenWindow: true))
    // 제3 앱(300)이 앞으로 왔으면 직전 앱(100)으로 되돌리지 않는다.
    #expect(!Foreground.shouldRestore(switched: true, targetPid: 200, frontmostPid: 300, previousPid: 100, previousTerminated: false, previousHasOnscreenWindow: true))
    // 직전 앱의 창이 현재 화면에서 사라졌거나 종료됐으면 복원하지 않는다.
    #expect(!Foreground.shouldRestore(switched: true, targetPid: 200, frontmostPid: 200, previousPid: 100, previousTerminated: false, previousHasOnscreenWindow: false))
    #expect(!Foreground.shouldRestore(switched: true, targetPid: 200, frontmostPid: 200, previousPid: 100, previousTerminated: true, previousHasOnscreenWindow: true))
    #expect(!Foreground.shouldRestore(switched: false, targetPid: 200, frontmostPid: 200, previousPid: 100, previousTerminated: false, previousHasOnscreenWindow: true))
  }
}
