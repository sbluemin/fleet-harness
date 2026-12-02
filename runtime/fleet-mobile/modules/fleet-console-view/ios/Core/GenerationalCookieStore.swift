import Foundation

// 규격 5.1절 "자격의 순서: 줄 세우기와 쿠키 세대" (사령관 결정 2026-12-03).
// FleetCookieJar와 FleetCookiePolicy의 검증·저장 규칙은 그대로 두고, 그 위를 감싸
// 원격 출처(origin)별 쿠키 세대(generation)를 단일 잠금으로 관리한다:
// - 쿠키를 바꾸는 join(add·attach·reopen)이 성공해 Set-Cookie를 저장할 때 같은 잠금 안에서 세대를 올린다.
// - 서버로 나가는 요청(중계·채널·join)은 떠날 때의 세대를 함께 읽어 두고, 응답의 Set-Cookie는
//   그 세대가 현재 세대와 같을 때만 같은 잠금 안에서 반영한다(다르면 쿠키만 버리고 응답은 통과).
// - 실패한 추가의 쿠키 되돌리기(restore)도 스냅샷을 뜬 세대와 현재가 같을 때만 실행한다.
public final class GenerationalCookieStore: @unchecked Sendable {
  public let jar: FleetCookieJar
  private let lock = NSLock()
  private var generations: [String: UInt64] = [:]

  public init(jar: FleetCookieJar) {
    self.jar = jar
  }

  /// 현재 원격 출처의 쿠키 세대 번호(진단·테스트용).
  public func generation(for origin: String) -> UInt64 {
    lock.lock(); defer { lock.unlock() }
    return generations[origin] ?? 0
  }

  /// 요청이 떠나기 직전, Cookie 헤더와 떠날 때의 쿠키 세대를 같은 잠금 안에서 함께 읽는다.
  public func readRemoteWithGeneration(_ origin: String, _ port: Int) throws -> (cookie: String?, generation: UInt64) {
    lock.lock(); defer { lock.unlock() }
    let gen = generations[origin] ?? 0
    let cookie = try jar.readRemote(origin, port)
    return (cookie, gen)
  }

  /// 실패 시 롤백용 스냅샷과 그 시점의 쿠키 세대를 같은 잠금 안에서 함께 읽는다.
  public func snapshotWithGeneration(_ origin: String, _ port: Int) throws -> (snapshot: FleetCookieSnapshot, generation: UInt64) {
    lock.lock(); defer { lock.unlock() }
    let gen = generations[origin] ?? 0
    let snap = try jar.snapshot(origin, port)
    return (snap, gen)
  }

  /// 떠날 때의 세대(`expectedGeneration`)가 현재 세대와 같을 때만 Set-Cookie를 검증·반영한다.
  /// - 세대가 다르면 쿠키만 버리고 `false`를 돌려준다(예외를 던지지 않아 응답 자체는 문서로 넘긴다).
  /// - `advanceGeneration`이 true이면 쿠키 저장과 같은 잠금 안에서 세대를 1 올린다.
  @discardableResult
  public func applyIfCurrent(
    _ origin: String,
    _ port: Int,
    _ setCookies: [String],
    expectedGeneration: UInt64,
    advanceGeneration: Bool = false
  ) throws -> Bool {
    guard !setCookies.isEmpty else { return true }
    lock.lock(); defer { lock.unlock() }
    let current = generations[origin] ?? 0
    guard current == expectedGeneration else {
      return false
    }
    try jar.applyRemote(origin, port, setCookies)
    if advanceGeneration {
      generations[origin] = current &+ 1
    }
    return true
  }

  /// 스냅샷을 뜬 세대(`expectedGeneration`)가 현재 세대와 같을 때만 쿠키를 되돌린다.
  /// 그 사이 새 페어링 등으로 세대가 올랐다면 되돌리지 않고 `false`를 돌려준다.
  @discardableResult
  public func restoreIfCurrent(
    _ origin: String,
    _ port: Int,
    _ snapshot: FleetCookieSnapshot,
    expectedGeneration: UInt64
  ) throws -> Bool {
    lock.lock(); defer { lock.unlock() }
    let current = generations[origin] ?? 0
    guard current == expectedGeneration else {
      return false
    }
    try jar.restore(origin, port, snapshot)
    return true
  }

  /// 대상을 잊을 때 그 출처의 쿠키를 비우고 세대를 올려 진행 중이던 늦은 응답이 쿠키를 되살리지 못하게 한다.
  public func clearAndAdvance(_ origin: String) {
    lock.lock(); defer { lock.unlock() }
    jar.clear(origin)
    generations[origin] = (generations[origin] ?? 0) &+ 1
  }
}
