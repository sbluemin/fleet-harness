import Darwin
import Foundation

/// `windows` 행과 `resolveApp` 결과가 항상 동일한 규칙으로 앱 식별 키(`appKey`)를 생성하도록 정규화한다.
/// - `.app` 번들: `realpath` + Unicode NFC + 끝 슬래시 제거 기준 `app:<canonicalPath>`
/// - 비번들 프로세스: PID 재사용을 구분하는 안전한 프로세스 생명주기 키 `pid:<pid>:<startedMicros>`
enum AppIdentity {
  static func normalizePath(_ path: String, resolveRealpath: (String) -> String? = defaultRealpath) -> String? {
    let trimmed = path.trimmingCharacters(in: .whitespacesAndNewlines)
    guard trimmed.hasPrefix("/") else { return nil }
    let resolved = resolveRealpath(trimmed) ?? URL(fileURLWithPath: trimmed).standardizedFileURL.path
    let stripped = stripTrailingSlashes(resolved)
    guard stripped.hasPrefix("/"),
          !stripped.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }) else { return nil }
    let normalized = stripped.precomposedStringWithCanonicalMapping
    guard normalized.count <= 508 else { return nil }
    return normalized
  }

  /// 이미 `realpath`를 거친 `.app` 번들 경로를 정규 앱 키로 변환한다.
  static func bundleKey(canonicalPath path: String) -> String {
    let normalized = stripTrailingSlashes(path).precomposedStringWithCanonicalMapping
    return "app:\(normalized)"
  }

  /// 창·프로세스 정보에서 정규 앱 키를 계산한다.
  /// `.app` 번들 경로가 있으면 `resolveApp`과 동일한 `bundleKey`를 쓰고, 비번들은 프로세스 생명주기 키를 쓴다.
  static func key(
    bundlePath: String?,
    pid: pid_t,
    started: Date?,
    resolveRealpath: (String) -> String? = defaultRealpath
  ) -> String {
    if let raw = bundlePath, !raw.isEmpty,
       let normalized = normalizePath(raw, resolveRealpath: resolveRealpath),
       normalized.lowercased().hasSuffix(".app") {
      return bundleKey(canonicalPath: normalized)
    }
    return processKey(pid: pid, started: started)
  }

  static func processKey(pid: pid_t, started: Date?) -> String {
    if let started, started.timeIntervalSince1970.isFinite {
      let micros = Int64((started.timeIntervalSince1970 * 1_000_000).rounded())
      if micros > 0 { return "pid:\(pid):\(micros)" }
    }
    return "pid:\(pid)"
  }

  static func defaultRealpath(_ path: String) -> String? {
    guard let resolved = realpath(path, nil) else { return nil }
    defer { free(resolved) }
    return String(cString: resolved)
  }

  private static func stripTrailingSlashes(_ path: String) -> String {
    var result = path
    while result.count > 1 && result.hasSuffix("/") { result.removeLast() }
    return result
  }
}
