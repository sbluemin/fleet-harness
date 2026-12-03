import Foundation
import Network
import Security
import CryptoKit

// 규격 3절·5.1절 제품용 단일 앱 게이트웨이.
// - 앱 소유 단일 루프백 HTTPS 출처(127.0.0.1:<저장 포트>, 점유 선검사 후 폴백, 로컬 리프 30일).
// - 네 갈래 경로: /console/...(실은 화면), /s/<id>/api/v1/...(대상 중계), /app/v1/...(앱 제어·묶음 스트림), 그 밖 404.
// - 스레드를 붙잡지 않는(DispatchSemaphore 미사용) NWConnection 비동기 I/O + 비동기 WebSocket 양방향 파이프.
// - 서버 중계 용량(전체 48칸·대상별 16칸)을 /console/·/app/v1/과 분리해 계수.
// - 401 응답 본문에 비지 않은 reason이 실려 있으면(값 무관) 동기 커밋으로 closed 표시 및 중계·채널 차단(네이티브 마지막 문).
// - 기기 로그 범주 `FleetGateway`에 규격 3절과 글자까지 같은 한 줄 기록(민감 정보 무기록).

public struct AppAssetEntry: Equatable, Codable, Sendable {
  public let path: String      // 예: "/console/index.html", "/console/assets/app.js"
  public let file: String      // 번들 폴더 상대 경로, 예: "index.html", "assets/app.js"
  public let mime: String
  public let size: Int
  public let sha256: String

  public init(path: String, file: String, mime: String, size: Int, sha256: String) {
    self.path = path
    self.file = file
    self.mime = mime
    self.size = size
    self.sha256 = sha256
  }
}

/// 규격 7절 확정 목록의 파일별 메타데이터 (`files["<상대 경로>"]`).
public struct AppAssetFileMeta: Equatable, Codable, Sendable {
  public let size: Int
  public let sha256: String
  public let mime: String

  public init(size: Int, sha256: String, mime: String) {
    self.size = size
    self.sha256 = sha256
    self.mime = mime
  }
}

/// 규격 7절 확정 목록 모양 (`web/vite.config.ts` 출력):
/// `{"version":1,"commit":"…","entry":"index.html","files":{"<상대 경로>":{"size":…,"sha256":"…","mime":"…"}}}`
public struct AppAssetManifest: Equatable, Codable, Sendable {
  public let version: Int
  public let commit: String?
  public let entry: String                        // 예: "index.html" (폴더 기준 상대 경로)
  public let files: [String: AppAssetFileMeta]    // 상대 경로가 키인 객체

  public init(version: Int, commit: String? = nil, entry: String, files: [String: AppAssetFileMeta]) {
    self.version = version
    self.commit = commit
    self.entry = entry
    self.files = files
  }
}

public struct AppAssetBundle: Sendable {
  public let rootUrl: URL?
  public let manifest: AppAssetManifest
  /// 게이트웨이 제공 진입 경로(예: "/console/index.html").
  public let entryPath: String
  public let byPath: [String: AppAssetEntry]
  private let inMemory: [String: Data]?

  /// 디스크 폴더의 manifest.json과 실파일(존재·크기·SHA-256·금지 확장자)을 대조해 적재한다(규격 7절: 어긋나면 실패).
  public static func load(from directory: URL) throws -> AppAssetBundle {
    let manifestUrl = directory.appendingPathComponent("manifest.json")
    let data = try Data(contentsOf: manifestUrl)
    let manifest = try JSONDecoder().decode(AppAssetManifest.self, from: data)
    guard manifest.version == 1 else {
      throw ConnectionFailure("static_manifest_unsupported_version:\(manifest.version)")
    }
    guard isValidRelativePath(manifest.entry) else {
      throw ConnectionFailure("static_manifest_invalid_entry")
    }
    let rootStd = directory.standardizedFileURL.path
    var map: [String: AppAssetEntry] = [:]
    for (relPath, meta) in manifest.files {
      guard isValidRelativePath(relPath) else {
        throw ConnectionFailure("static_manifest_invalid_path:\(relPath)")
      }
      guard meta.size >= 0, !meta.mime.trimmingCharacters(in: .whitespaces).isEmpty,
            isValidSha256Hex(meta.sha256) else {
        throw ConnectionFailure("static_manifest_invalid_meta:\(relPath)")
      }
      let fileUrl = directory.appendingPathComponent(relPath).standardizedFileURL
      guard fileUrl.path.hasPrefix(rootStd + "/"),
            FileManager.default.fileExists(atPath: fileUrl.path) else {
        throw ConnectionFailure("static_manifest_missing_file:\(relPath)")
      }
      let fileBytes = try Data(contentsOf: fileUrl)
      guard fileBytes.count == meta.size else {
        throw ConnectionFailure("static_manifest_size_mismatch:\(relPath)")
      }
      let actualSha = sha256Hex(fileBytes)
      guard actualSha == meta.sha256 else {
        throw ConnectionFailure("static_manifest_sha256_mismatch:\(relPath)")
      }
      let servePath = "/console/\(relPath)"
      map[servePath] = AppAssetEntry(path: servePath, file: relPath, mime: meta.mime, size: meta.size, sha256: meta.sha256)
    }
    let entryPath = "/console/\(manifest.entry)"
    guard map[entryPath] != nil else {
      throw ConnectionFailure("static_manifest_missing_entry")
    }
    return AppAssetBundle(rootUrl: directory, manifest: manifest, entryPath: entryPath, byPath: map, inMemory: nil)
  }

  /// 테스트용 인메모리 자산 번들.
  public static func inMemory(entry: String = "/console/index.html", files: [(path: String, mime: String, data: Data)]) -> AppAssetBundle {
    var fileMetas: [String: AppAssetFileMeta] = [:]
    var byPath: [String: AppAssetEntry] = [:]
    var mem: [String: Data] = [:]
    for item in files {
      let rel = item.path.hasPrefix("/console/") ? String(item.path.dropFirst("/console/".count)) : item.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
      let servePath = "/console/\(rel)"
      let sha = sha256Hex(item.data)
      fileMetas[rel] = AppAssetFileMeta(size: item.data.count, sha256: sha, mime: item.mime)
      byPath[servePath] = AppAssetEntry(path: servePath, file: rel, mime: item.mime, size: item.data.count, sha256: sha)
      mem[servePath] = item.data
    }
    let entryRel = entry.hasPrefix("/console/") ? String(entry.dropFirst("/console/".count)) : entry.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    let manifest = AppAssetManifest(version: 1, commit: "test", entry: entryRel, files: fileMetas)
    return AppAssetBundle(rootUrl: nil, manifest: manifest, entryPath: "/console/\(entryRel)", byPath: byPath, inMemory: mem)
  }

  public func readBytes(_ entry: AppAssetEntry) throws -> Data {
    if let inMemory, let data = inMemory[entry.path] { return data }
    guard let rootUrl else { throw ConnectionFailure("static_asset_unavailable") }
    return try Data(contentsOf: rootUrl.appendingPathComponent(entry.file))
  }

  private static func isValidRelativePath(_ rel: String) -> Bool {
    guard !rel.isEmpty, !rel.hasPrefix("/"), !rel.hasSuffix("/"),
          !rel.contains("//"), !rel.contains("\\"),
          rel != "manifest.json", !rel.lowercased().hasSuffix(".map") else { return false }
    if rel.unicodeScalars.contains(where: { $0.value <= 0x1F || $0.value == 0x7F }) { return false }
    let segments = rel.split(separator: "/", omittingEmptySubsequences: false)
    return !segments.contains("..") && !segments.contains(".")
  }

  private static func isValidSha256Hex(_ hex: String) -> Bool {
    hex.utf8.count == 64 && hex.utf8.allSatisfy {
      ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x61 && $0 <= 0x66)
    }
  }

  static func sha256Hex(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
  }
}

/// 대상의 네이티브 상태(규격 4.2절 window.__fleetMobileServers).
public enum ServerLinkState: String, Equatable, Sendable {
  case ready
  case unpaired
  case closed
}

public enum AppGatewayRoute: Equatable {
  case screenEntry
  case staticAsset(path: String)
  case consoleNotFound
  case relay(targetId: String, upstreamTarget: String)
  case appEventsStream
  case appEventsOpenChannel(streamId: String)
  case appEventsCloseChannel(streamId: String, channelId: String)
  case appAddServer
  case appDeleteServer(id: String)
  case appRenameServer(id: String)
  case appAttachServer(id: String)
  case appReopenServer(id: String)
  case appCloseServer(id: String)
  case appStartScan
  case appReadScan(requestId: String)
  case appNotFound
  case notFound
}

public enum AppGatewayRouter {
  /// 중계 경로(`/s/<id>/…` 접두 제거 후)와 묶음 스트림 채널 열기 `path`에 공통 적용하는 계약 API 경로 검사(규격 3절·5.1절).
  /// - `/api/v1/` 접두 필수, 4096B 이하
  /// - 공백·제어 문자(0x00–0x20, 0x7f), `#`, `\` 거절
  /// - `//`, `.`, `..` 및 퍼센트 인코딩된 `%2e`·`%2f`·`%5c`(대소문자 무관) 거절
  /// - `/api/v1/join` 및 `/api/v1/join/…`(쿼리·대소문자·퍼센트 인코딩 무관) 거절: join은 add·attach·reopen만 보낸다.
  public static func isSafeRelayApiTarget(_ rawTarget: String) -> Bool {
    guard rawTarget.hasPrefix("/api/v1/"), rawTarget.utf8.count <= 4096 else { return false }
    if rawTarget.unicodeScalars.contains(where: { $0.value <= 0x20 || $0.value == 0x7F || $0 == "#" }) {
      return false
    }
    let pathOnly: String
    if let q = rawTarget.firstIndex(of: "?") {
      pathOnly = String(rawTarget[..<q])
    } else {
      pathOnly = rawTarget
    }
    if !hasSafePathSyntax(pathOnly) {
      return false
    }
    if isBlockedJoinPath(pathOnly) {
      return false
    }
    return true
  }

  /// 요청 method + target(path + optional ?query)을 규격 3절·4.3절 네 갈래로 분류한다.
  public static func route(method: String, rawTarget: String, knownStaticPaths: Set<String>) -> AppGatewayRoute {
    if rawTarget.unicodeScalars.contains(where: { $0.value <= 0x20 || $0.value == 0x7F || $0 == "#" }) {
      return .notFound
    }
    let pathOnly: String
    let querySuffix: String
    if let q = rawTarget.firstIndex(of: "?") {
      pathOnly = String(rawTarget[..<q])
      querySuffix = String(rawTarget[q...])
    } else {
      pathOnly = rawTarget
      querySuffix = ""
    }

    guard !pathOnly.isEmpty, pathOnly.hasPrefix("/"), hasSafePathSyntax(pathOnly) else {
      return .notFound
    }
    let segments = pathOnly.split(separator: "/", omittingEmptySubsequences: false)

    // 1. 대상 중계 경로: /s/<id>/api/v1/<...>
    if pathOnly.hasPrefix("/s/") {
      let afterPrefix = pathOnly.dropFirst(3)
      guard let slash = afterPrefix.firstIndex(of: "/") else { return .notFound }
      let targetId = String(afterPrefix[..<slash])
      guard TargetStore.isValidId(targetId) else { return .notFound }
      let strippedPath = String(afterPrefix[slash...])
      // 규격 3절·5.1절: /api/v1/ 밖 경로와 /api/v1/join은 서버로 나가지 않고 404.
      guard isSafeRelayApiTarget(strippedPath + querySuffix) else { return .notFound }
      return .relay(targetId: targetId, upstreamTarget: strippedPath + querySuffix)
    }

    // 2. 앱 제어 및 묶음 스트림 경로: /app/v1/<...>
    if pathOnly.hasPrefix("/app/v1/") {
      let parts = pathOnly.dropFirst("/app/v1/".count).split(separator: "/", omittingEmptySubsequences: false).map(String.init)
      if parts == ["events"] {
        return .appEventsStream
      }
      if parts.count == 3, parts[0] == "events", parts[2] == "channels", TargetStore.isValidId(parts[1]) {
        return .appEventsOpenChannel(streamId: parts[1])
      }
      if parts.count == 4, parts[0] == "events", parts[2] == "channels",
         TargetStore.isValidId(parts[1]), TargetStore.isValidId(parts[3]) {
        return .appEventsCloseChannel(streamId: parts[1], channelId: parts[3])
      }
      if parts == ["servers"] {
        return .appAddServer
      }
      if parts.count == 2, parts[0] == "servers", TargetStore.isValidId(parts[1]) {
        return .appDeleteServer(id: parts[1])
      }
      if parts.count == 3, parts[0] == "servers", TargetStore.isValidId(parts[1]) {
        switch parts[2] {
        case "label": return .appRenameServer(id: parts[1])
        case "attach": return .appAttachServer(id: parts[1])
        case "reopen": return .appReopenServer(id: parts[1])
        case "close": return .appCloseServer(id: parts[1])
        default: return .appNotFound
        }
      }
      if parts == ["scan"] {
        return .appStartScan
      }
      if parts.count == 2, parts[0] == "scan", TargetStore.isValidId(parts[1]) {
        return .appReadScan(requestId: parts[1])
      }
      return .appNotFound
    }

    // 3. 실은 화면 자산 및 진입 문서: /console 및 /console/...
    if pathOnly == "/console" || pathOnly == "/console/" {
      return .screenEntry
    }
    if pathOnly.hasPrefix("/console/") {
      if knownStaticPaths.contains(pathOnly) {
        return .staticAsset(path: pathOnly)
      }
      let lastSegment = String(segments.last ?? "")
      if pathOnly.hasPrefix("/console/assets/") || lastSegment.contains(".") {
        return .consoleNotFound
      }
      return .screenEntry
    }

    // 4. 그 밖은 404
    return .notFound
  }

  private static func hasSafePathSyntax(_ pathOnly: String) -> Bool {
    if pathOnly.contains("//") || pathOnly.contains("\\") {
      return false
    }
    let lowered = pathOnly.lowercased()
    if lowered.contains("%2e") || lowered.contains("%2f") || lowered.contains("%5c") {
      return false
    }
    let segments = pathOnly.split(separator: "/", omittingEmptySubsequences: false)
    if segments.contains("..") || segments.contains(".") {
      return false
    }
    return true
  }

  private static func isBlockedJoinPath(_ pathOnly: String) -> Bool {
    let rawLower = pathOnly.lowercased()
    if rawLower == "/api/v1/join" || rawLower.hasPrefix("/api/v1/join/") {
      return true
    }
    let decodedLower = percentDecodeAscii(pathOnly).lowercased()
    return decodedLower == "/api/v1/join" || decodedLower.hasPrefix("/api/v1/join/")
  }

  /// 퍼센트 인코딩된 ASCII 바이트(%6a 등)를 풀어 join 경로 우회를 차단한다(비ASCII/잘못된 시퀀스는 그대로 둔다).
  private static func percentDecodeAscii(_ value: String) -> String {
    let bytes = Array(value.utf8)
    var out: [UInt8] = []
    out.reserveCapacity(bytes.count)
    var i = 0
    while i < bytes.count {
      if bytes[i] == 0x25, i + 2 < bytes.count,
         let hi = hexNibble(bytes[i + 1]), let lo = hexNibble(bytes[i + 2]) {
        let decoded = (hi << 4) | lo
        if decoded <= 0x7F {
          out.append(decoded)
          i += 3
          continue
        }
      }
      out.append(bytes[i])
      i += 1
    }
    return String(decoding: out, as: UTF8.self)
  }

  private static func hexNibble(_ byte: UInt8) -> UInt8? {
    switch byte {
    case 0x30...0x39: return byte - 0x30
    case 0x41...0x46: return byte - 0x41 + 10
    case 0x61...0x66: return byte - 0x61 + 10
    default: return nil
    }
  }
}

/// 서버 중계 전용 용량 풀(규격 3절: 전체 48칸, 대상별 16칸). /console/과 /app/v1/은 여기서 세지 않는다.
public final class RelayQuota: @unchecked Sendable {
  public let maxTotal: Int
  public let maxPerTarget: Int
  private let lock = NSLock()
  private var activeTotal = 0
  private var activeByTarget: [String: Int] = [:]
  private var peakTotal = 0

  public init(maxTotal: Int = 48, maxPerTarget: Int = 16) {
    self.maxTotal = maxTotal
    self.maxPerTarget = maxPerTarget
  }

  public final class Permit: @unchecked Sendable {
    private let releaseBlock: () -> Void
    private let released = Atomic(false)
    fileprivate init(_ releaseBlock: @escaping () -> Void) { self.releaseBlock = releaseBlock }
    public func release() {
      guard released.compareAndSet(expected: false, new: true) else { return }
      releaseBlock()
    }
    deinit { release() }
  }

  public func acquire(targetId: String) -> Permit? {
    lock.lock()
    let targetCount = activeByTarget[targetId, default: 0]
    guard activeTotal < maxTotal, targetCount < maxPerTarget else {
      lock.unlock()
      return nil
    }
    activeTotal += 1
    activeByTarget[targetId] = targetCount + 1
    if activeTotal > peakTotal { peakTotal = activeTotal }
    lock.unlock()

    return Permit { [weak self] in
      guard let self else { return }
      self.lock.lock()
      self.activeTotal = max(0, self.activeTotal - 1)
      let cur = self.activeByTarget[targetId, default: 0] - 1
      if cur <= 0 { self.activeByTarget.removeValue(forKey: targetId) }
      else { self.activeByTarget[targetId] = cur }
      self.lock.unlock()
    }
  }

  public func stats() -> (activeTotal: Int, peakTotal: Int, byTarget: [String: Int]) {
    lock.lock(); defer { lock.unlock() }
    return (activeTotal, peakTotal, activeByTarget)
  }
}

/// AppGateway가 /app/v1/events 묶음 스트림을 위임하는 인터페이스(단계 4에서 연결).
protocol AppEventStreamServing: AnyObject {
  func openStream(client: AsyncByteStream, onClose: @escaping () -> Void)
  func openChannel(streamId: String, body: Data, completion: @escaping (Data, Int) -> Void)
  func closeChannel(streamId: String, channelId: String, completion: @escaping (Data, Int) -> Void)
  func closeTargetChannels(targetId: String, gwError: String)
  func closeAll()
}

/// AppGateway가 /app/v1/servers 및 /app/v1/scan 제어 호출을 위임하는 인터페이스(단계 5에서 연결).
protocol AppControlServing: AnyObject {
  func handleAddServer(body: Data, completion: @escaping (Data, Int) -> Void)
  func handleDeleteServer(id: String, completion: @escaping (Data, Int) -> Void)
  func handleRenameServer(id: String, body: Data, completion: @escaping (Data, Int) -> Void)
  func handleAttachServer(id: String, completion: @escaping (Data, Int) -> Void)
  func handleReopenServer(id: String, completion: @escaping (Data, Int) -> Void)
  func handleCloseServer(id: String, completion: @escaping (Data, Int) -> Void)
  func handleStartScan(completion: @escaping (Data, Int) -> Void)
  func handleReadScan(requestId: String, completion: @escaping (Data, Int) -> Void)
}

public final class AppGateway: @unchecked Sendable {
  public static let cookieName = "fleet_mobile_gateway"
  public static let defaultMaxTotalRelays = 48
  public static let defaultMaxPerTargetRelays = 16
  public static let maxControlBodyBytes = 8 * 1024
  public static let max401InspectBytes = 4 * 1024
  public static let clientHeadTimeoutMs = 30_000
  public static let upstreamHeaderTimeoutMs = 60_000
  public static let upstreamBodyTimeoutMs = RemoteConnection.timeoutMs
  public static let bindTimeoutSeconds = 5

  public let host = TargetStore.appHost
  public private(set) var port: Int = 0
  public private(set) var persistedPortBeforeStart: Int?
  public private(set) var portFallbackOccurred: Bool = false

  public let targetStore: TargetStore
  public let remote: RemoteConnection
  public let cookies: FleetCookieJar
  public var cookieStore: GenerationalCookieStore { remote.cookieStore }
  public let assets: AppAssetBundle
  public let quota: RelayQuota
  public let secret: String
  private let localTls: LocalTlsIdentity

  /// 모든 NWConnection 비동기 콜백이 도는 단일 직렬 I/O 큐(스레드 고갈 원천 차단).
  let ioQueue = DispatchQueue(label: "fleet-mobile-app-gateway-io")
  /// OS 딥링크 순서 처리를 위한 전용 직렬 큐(전역 제한 스레드 풀 밖에서 실행).
  let controlQueue = DispatchQueue(label: "fleet-mobile-app-gateway-control")
  /// `/app/v1/` 로컬 제어와 출처별 직렬 join 큐 인계 전용 직렬 큐(전역 제한 풀 굶김 차단).
  let localControlQueue = DispatchQueue(label: "fleet-mobile-app-gateway-local-control")
  /// `/console/` 정적 자산 읽기 전용 유한 직렬 큐 풀(폭 4, 전역 제한 풀·망 join과 분리).
  private let assetQueues: [DispatchQueue] = (0..<4).map {
    DispatchQueue(label: "fleet-mobile-app-gateway-assets.\($0)")
  }
  private let assetQueueLock = NSLock()
  private var assetQueueCursor = 0
  private let acceptQueue = DispatchQueue(label: "fleet-mobile-app-gateway-accept")

  private var listener: NWListener?
  private let running = Atomic(false)

  private let stateLock = NSLock()
  private var unpairedIds = Set<String>()
  private var allClients: [ObjectIdentifier: NWConnection] = [:]
  private var targetCancelHooks: [String: [UUID: () -> Void]] = [:]

  var eventMultiplexer: AppEventStreamServing?
  var controlHandler: AppControlServing?
  /// 대상의 목록·이름·state(ready/unpaired/closed)가 바뀌었을 때 호출(window.__fleetMobileServers 재발행).
  public var onServersChanged: (() -> Void)?

  public init(
    targetStore: TargetStore,
    remote: RemoteConnection,
    cookies: FleetCookieJar,
    assets: AppAssetBundle,
    deviceStorage: DeviceStorage? = nil,
    deviceNameProvider: @escaping () -> String = { "iOS device" },
    maxTotalRelays: Int = AppGateway.defaultMaxTotalRelays,
    maxPerTargetRelays: Int = AppGateway.defaultMaxPerTargetRelays
  ) throws {
    self.targetStore = targetStore
    self.remote = remote
    self.cookies = cookies
    self.assets = assets
    self.quota = RelayQuota(maxTotal: maxTotalRelays, maxPerTarget: maxPerTargetRelays)
    self.localTls = try LocalTlsIdentity.create(TargetStore.appHost)
    self.secret = Self.randomSecret()
    self.eventMultiplexer = EventStreamMultiplexer(gateway: self)
    if let deviceStorage {
      self.controlHandler = AppControlHandler(
        gateway: self,
        deviceStorage: deviceStorage,
        deviceNameProvider: deviceNameProvider
      )
    }
  }

  public var control: AppControlHandler? { controlHandler as? AppControlHandler }
  public var events: EventStreamMultiplexer? { eventMultiplexer as? EventStreamMultiplexer }

  public var origin: String { "https://\(host):\(port)" }
  public var consoleUrl: String { "\(origin)/console/" }
  public var localCertificate: SecCertificate { localTls.certificate }
  public var localCookieHeader: String {
    "\(Self.cookieName)=\(secret); HttpOnly; Secure; SameSite=Strict; Path=/"
  }

  /// 앱 출처 진입 문서의 CSP(규격 2절·3절·3.x절: connect-src는 앱 출처의 HTTPS·WSS 하나뿐, script-src는 /console/ 경로 한정, 하위 프레임·폼 제출 차단).
  public var entryDocumentCsp: String {
    let authority = "\(host):\(port)"
    return "default-src 'self'; script-src https://\(authority)/console/; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https://\(authority) wss://\(authority); object-src 'none'; frame-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'"
  }

  // MARK: - Lifecycle

  /// 저장된 앱 포트를 재사용 옵션 없는 bind로 점유 선검사한 뒤 바인딩하고, 점유돼 있으면 새 포트를 저장한다.
  public func start() throws {
    guard running.compareAndSet(expected: false, new: true) else { return }
    let identity = try localTls.secIdentity()
    let savedPort = targetStore.appPort()
    persistedPortBeforeStart = savedPort > 0 ? savedPort : nil

    if (1...65535).contains(savedPort) {
      if Self.canExclusivelyBindLoopback(port: savedPort) {
        do {
          let bound = try startListener(on: savedPort, identity: identity)
          self.port = bound
          return
        } catch {
          // 폴백으로 진행
        }
      }
      portFallbackOccurred = true
    }

    do {
      // 새 포트는 커널이 원자적으로 배정하는 .any로 바인딩해 reserve() 후 EADDRINUSE 경합을 없앤다.
      let fresh = try startListener(on: nil, identity: identity)
      self.port = fresh
      _ = targetStore.setAppPort(fresh)
    } catch {
      _ = running.compareAndSet(expected: true, new: false)
      throw error
    }
  }

  public func close() {
    guard running.compareAndSet(expected: true, new: false) else { return }
    listener?.cancel()
    listener = nil
    eventMultiplexer?.closeAll()

    stateLock.lock()
    let clients = Array(allClients.values)
    let hooks = targetCancelHooks.values.flatMap { $0.values }
    allClients.removeAll()
    targetCancelHooks.removeAll()
    stateLock.unlock()

    hooks.forEach { $0() }
    clients.forEach { $0.cancel() }
  }

  // MARK: - Target state & isolation

  public func targetState(for record: ConsoleRecord) -> ServerLinkState {
    if record.closed { return .closed }
    stateLock.lock()
    let explicitlyUnpaired = unpairedIds.contains(record.id)
    stateLock.unlock()
    if explicitlyUnpaired { return .unpaired }
    let hasPairing = (try? cookies.readPairing(record.target.origin, record.target.port)) != nil
    return hasPairing ? .ready : .unpaired
  }

  public func markUnpaired(id: String) {
    stateLock.lock()
    let inserted = unpairedIds.insert(id).inserted
    stateLock.unlock()
    if inserted { onServersChanged?() }
  }

  public func clearUnpaired(id: String) {
    stateLock.lock()
    let removed = unpairedIds.remove(id) != nil
    stateLock.unlock()
    if removed { onServersChanged?() }
  }

  /// 규격 5.1절: 401 응답에 비지 않은 reason이 실려 있으면(값 무관) 동기 커밋으로 closed를 저장하고,
  /// 이 응답을 넘기는 자기 자신(호출 전 취소 고리를 뺀 요청/채널)을 제외한 해당 대상의 다른 소켓·채널을 닫는다.
  public func markClosedFromServerReason(id: String) {
    let changed = targetStore.setClosed(id: id, true)
    closeTargetConnections(id: id, gwError: "closed", clearUnpaired: false)
    if changed {
      onServersChanged?()
    }
  }

  /// 대상 하나의 중계 소켓과 묶음 스트림 채널만 닫는다(다른 대상 무영향).
  public func closeTargetConnections(id: String, gwError: String = "unknown_server", clearUnpaired: Bool = true) {
    eventMultiplexer?.closeTargetChannels(targetId: id, gwError: gwError)
    stateLock.lock()
    let hooks = Array((targetCancelHooks.removeValue(forKey: id) ?? [:]).values)
    if clearUnpaired {
      unpairedIds.remove(id)
    }
    stateLock.unlock()
    hooks.forEach { $0() }
  }

  func registerTargetCancel(targetId: String, cancel: @escaping () -> Void) -> UUID {
    let token = UUID()
    stateLock.lock()
    targetCancelHooks[targetId, default: [:]][token] = cancel
    stateLock.unlock()
    return token
  }

  func unregisterTargetCancel(targetId: String, token: UUID) {
    stateLock.lock()
    targetCancelHooks[targetId]?.removeValue(forKey: token)
    if targetCancelHooks[targetId]?.isEmpty == true {
      targetCancelHooks.removeValue(forKey: targetId)
    }
    stateLock.unlock()
  }

  // MARK: - Listener & Accept

  /// 규격 3절: `allowLocalEndpointReuse` 사용 전에 재사용 옵션 없는 POSIX bind로 점유 여부를 선검사한다.
  public static func canExclusivelyBindLoopback(port: Int) -> Bool {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    guard fd >= 0 else { return false }
    defer { Foundation.close(fd) }
    var addr = sockaddr_in()
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_addr.s_addr = inet_addr("127.0.0.1")
    addr.sin_port = UInt16(port).bigEndian
    let rc = withUnsafePointer(to: &addr) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
      }
    }
    return rc == 0
  }

  private func startListener(on candidatePort: Int?, identity: SecIdentity) throws -> Int {
    let tls = NWProtocolTLS.Options()
    let opts = tls.securityProtocolOptions
    sec_protocol_options_set_local_identity(opts, sec_identity_create(identity)!)
    sec_protocol_options_set_min_tls_protocol_version(opts, .TLSv12)
    sec_protocol_options_set_max_tls_protocol_version(opts, .TLSv13)

    let params = NWParameters(tls: tls)
    let nwPort: NWEndpoint.Port
    if let candidatePort, let p = NWEndpoint.Port(rawValue: UInt16(candidatePort)) {
      nwPort = p
    } else {
      nwPort = .any
    }
    params.requiredLocalEndpoint = .hostPort(host: NWEndpoint.Host(host), port: nwPort)
    params.allowLocalEndpointReuse = candidatePort != nil

    let listener = try NWListener(using: params)
    self.listener = listener
    listener.newConnectionHandler = { [weak self] conn in
      self?.accept(conn)
    }

    let settled = DispatchSemaphore(value: 0)
    let bindError = Atomic<String?>(nil)
    listener.stateUpdateHandler = { state in
      switch state {
      case .ready: settled.signal()
      case .failed(let error):
        _ = bindError.compareAndSet(expected: nil, new: "\(error)")
        settled.signal()
      case .cancelled:
        _ = bindError.compareAndSet(expected: nil, new: "cancelled_before_ready")
        settled.signal()
      default: break
      }
    }
    listener.start(queue: acceptQueue)

    if settled.wait(timeout: .now() + .seconds(Self.bindTimeoutSeconds)) == .timedOut {
      listener.cancel()
      self.listener = nil
      throw ConnectionFailure("gateway_bind_timeout")
    }
    if let err = bindError.get() {
      listener.cancel()
      self.listener = nil
      throw ConnectionFailure("gateway_bind_failed:\(err)")
    }
    guard let boundPort = listener.port.map({ Int($0.rawValue) }), (1...65535).contains(boundPort) else {
      listener.cancel()
      self.listener = nil
      throw ConnectionFailure("gateway_port_reserve_failed")
    }
    return boundPort
  }

  private func accept(_ connection: NWConnection) {
    guard running.get() else { connection.cancel(); return }
    let key = ObjectIdentifier(connection)
    stateLock.lock()
    allClients[key] = connection
    stateLock.unlock()

    // 수락 직후 acceptQueue에서 바로 connection.start를 호출해 새 연결의 TCP/TLS 수락이
    // ioQueue의 다른 작업 뒤에서 기다리지 않게 한다. AsyncByteStream과 머리 읽기는 ioQueue에 가둔다.
    connection.start(queue: ioQueue)
    let startedNs = DispatchTime.now().uptimeNanoseconds

    ioQueue.async { [weak self] in
      guard let self, self.running.get() else {
        connection.cancel()
        return
      }
      let client = AsyncByteStream(connection: connection, queue: self.ioQueue)

      let releaseClient: () -> Void = { [weak self] in
        self?.stateLock.lock()
        self?.allClients.removeValue(forKey: key)
        self?.stateLock.unlock()
      }

      client.readHttpHead(timeoutMs: Self.clientHeadTimeoutMs) { [weak self] result in
        guard let self else { client.close(); releaseClient(); return }
        let request: HttpRequest
        do {
          let lines = try result.get()
          request = try HttpCodec.parseRequestLines(lines)
        } catch {
          // 빈 preconnect/TLS 탐색 소켓(eof)은 불필요한 400 로그를 남기지 않고 조용히 닫는다.
          if (error as? HttpCodecError)?.reason == "eof" {
            client.close()
            releaseClient()
            return
          }
          FleetLog.gwOther(method: "UNKNOWN", status: 400, ms: Self.elapsedMs(since: startedNs))
          self.finishClient(client, data: HttpWire.plainResponse(status: 400, reason: "Bad Request", text: "Bad Request\n"), release: releaseClient)
          return
        }

        // 규격 2절 불변식 4: 정확한 Host + 앱 쿠키 문
        let expectedHost = "\(self.host):\(self.port)"
        guard request.host == expectedHost, request.hasCookie(Self.cookieName, self.secret) else {
          FleetLog.gwOther(method: request.method, status: 403, ms: Self.elapsedMs(since: startedNs))
          self.finishClient(client, data: HttpWire.plainResponse(status: 403, reason: "Forbidden", text: "Forbidden\n"), release: releaseClient)
          return
        }

        if request.method == "CONNECT" || request.target.hasPrefix("http://") || request.target.hasPrefix("https://")
          || !request.target.hasPrefix("/") || request.target.hasPrefix("//") {
          FleetLog.gwOther(method: request.method, status: 400, ms: Self.elapsedMs(since: startedNs))
          self.finishClient(client, data: HttpWire.plainResponse(status: 400, reason: "Bad Request", text: "Bad Request\n"), release: releaseClient)
          return
        }

        let route = AppGatewayRouter.route(
          method: request.method,
          rawTarget: request.target,
          knownStaticPaths: Set(self.assets.byPath.keys)
        )

        // 규격 3.x절: /s/…·/app/v1/… 요청이 문서·하위 프레임·내장 객체 탐색이면 서버·제어기에 닿지 않고 403 navigation_refused.
        if (request.target.hasPrefix("/s/") || request.target.hasPrefix("/app/v1/")),
           GatewayPolicy.isRefusedNavigationRequest(request.headers) {
          switch route {
          case .relay(let targetId, _):
            self.logRelayFailure(
              id: targetId,
              method: request.method,
              websocket: request.isWebSocketUpgrade,
              status: 403,
              error: "navigation_refused",
              startedNs: startedNs
            )
          default:
            if request.target.hasPrefix("/app/v1/") {
              FleetLog.gwApp(method: request.method, status: 403, ms: Self.elapsedMs(since: startedNs))
            } else {
              FleetLog.gwOther(method: request.method, status: 403, ms: Self.elapsedMs(since: startedNs))
            }
          }
          self.finishClient(
            client,
            data: HttpWire.gatewayError(status: 403, reason: "Forbidden", code: "navigation_refused"),
            release: releaseClient
          )
          return
        }

        self.dispatch(route: route, request: request, client: client, startedNs: startedNs, releaseClient: releaseClient)
      }
    }
  }

  // MARK: - Dispatch

  private func dispatch(
    route: AppGatewayRoute,
    request: HttpRequest,
    client: AsyncByteStream,
    startedNs: UInt64,
    releaseClient: @escaping () -> Void
  ) {
    switch route {
    case .screenEntry:
      serveStatic(path: assets.entryPath, method: request.method, isEntry: true, client: client, startedNs: startedNs, releaseClient: releaseClient)

    case .staticAsset(let path):
      serveStatic(path: path, method: request.method, isEntry: path == assets.entryPath, client: client, startedNs: startedNs, releaseClient: releaseClient)

    case .consoleNotFound:
      let ms = Self.elapsedMs(since: startedNs)
      FleetLog.gwConsole(method: request.method, status: 404, ms: ms)
      finishClient(client, data: HttpWire.plainResponse(status: 404, reason: "Not Found", text: "Not Found\n"), release: releaseClient)

    case .notFound:
      let ms = Self.elapsedMs(since: startedNs)
      FleetLog.gwOther(method: request.method, status: 404, ms: ms)
      finishClient(client, data: HttpWire.plainResponse(status: 404, reason: "Not Found", text: "Not Found\n"), release: releaseClient)

    case .appNotFound:
      let ms = Self.elapsedMs(since: startedNs)
      FleetLog.gwApp(method: request.method, status: 404, ms: ms)
      finishClient(client, data: HttpWire.plainResponse(status: 404, reason: "Not Found", text: "Not Found\n"), release: releaseClient)

    case .relay(let targetId, let upstreamTarget):
      handleRelay(request: request, targetId: targetId, upstreamTarget: upstreamTarget, client: client, startedNs: startedNs, releaseClient: releaseClient)

    case .appEventsStream:
      guard request.method == "GET" else {
        let ms = Self.elapsedMs(since: startedNs)
        FleetLog.gwApp(method: request.method, status: 405, ms: ms)
        finishClient(client, data: HttpWire.plainResponse(status: 405, reason: "Method Not Allowed", text: "Method Not Allowed\n"), release: releaseClient)
        return
      }
      guard let mux = eventMultiplexer else {
        let ms = Self.elapsedMs(since: startedNs)
        FleetLog.gwApp(method: request.method, status: 404, ms: ms)
        finishClient(client, data: HttpWire.plainResponse(status: 404, reason: "Not Found", text: "Not Found\n"), release: releaseClient)
        return
      }
      // 스트림이 열리면 수명 관리를 멀티플렉서에 넘긴다(닫힐 때 releaseClient 호출).
      let ms = Self.elapsedMs(since: startedNs)
      FleetLog.gwApp(method: "GET", status: 200, ms: ms)
      mux.openStream(client: client, onClose: releaseClient)

    case .appEventsOpenChannel(let streamId):
      guard request.method == "POST" else {
        finishApp(method: request.method, status: 405, data: HttpWire.plainResponse(status: 405, reason: "Method Not Allowed", text: "Method Not Allowed\n"), client: client, startedNs: startedNs, release: releaseClient)
        return
      }
      guard let mux = eventMultiplexer else {
        finishApp(method: request.method, status: 404, data: HttpWire.plainResponse(status: 404, reason: "Not Found", text: "Not Found\n"), client: client, startedNs: startedNs, release: releaseClient)
        return
      }
      readControlBody(request: request, client: client, startedNs: startedNs, releaseClient: releaseClient) { body in
        mux.openChannel(streamId: streamId, body: body) { responseData, status in
          self.ioQueue.async {
            self.finishApp(method: "POST", status: status, data: responseData, client: client, startedNs: startedNs, release: releaseClient)
          }
        }
      }

    case .appEventsCloseChannel(let streamId, let channelId):
      guard request.method == "DELETE" else {
        finishApp(method: request.method, status: 405, data: HttpWire.plainResponse(status: 405, reason: "Method Not Allowed", text: "Method Not Allowed\n"), client: client, startedNs: startedNs, release: releaseClient)
        return
      }
      guard let mux = eventMultiplexer else {
        finishApp(method: request.method, status: 404, data: HttpWire.plainResponse(status: 404, reason: "Not Found", text: "Not Found\n"), client: client, startedNs: startedNs, release: releaseClient)
        return
      }
      mux.closeChannel(streamId: streamId, channelId: channelId) { responseData, status in
        self.ioQueue.async {
          self.finishApp(method: "DELETE", status: status, data: responseData, client: client, startedNs: startedNs, release: releaseClient)
        }
      }

    case .appAddServer:
      guard request.method == "POST" else {
        finishApp(method: request.method, status: 405, data: HttpWire.plainResponse(status: 405, reason: "Method Not Allowed", text: "Method Not Allowed\n"), client: client, startedNs: startedNs, release: releaseClient)
        return
      }
      guard let ctrl = controlHandler else {
        finishApp(method: request.method, status: 404, data: HttpWire.plainResponse(status: 404, reason: "Not Found", text: "Not Found\n"), client: client, startedNs: startedNs, release: releaseClient)
        return
      }
      readControlBody(request: request, client: client, startedNs: startedNs, releaseClient: releaseClient) { body in
        self.localControlQueue.async {
          ctrl.handleAddServer(body: body) { responseData, status in
            self.ioQueue.async {
              self.finishApp(method: "POST", status: status, data: responseData, client: client, startedNs: startedNs, release: releaseClient)
            }
          }
        }
      }

    case .appDeleteServer(let id):
      guard request.method == "DELETE" else {
        finishApp(method: request.method, status: 405, data: HttpWire.plainResponse(status: 405, reason: "Method Not Allowed", text: "Method Not Allowed\n"), client: client, startedNs: startedNs, release: releaseClient)
        return
      }
      guard let ctrl = controlHandler else {
        finishApp(method: request.method, status: 404, data: HttpWire.plainResponse(status: 404, reason: "Not Found", text: "Not Found\n"), client: client, startedNs: startedNs, release: releaseClient)
        return
      }
      localControlQueue.async {
        ctrl.handleDeleteServer(id: id) { responseData, status in
          self.ioQueue.async {
            self.finishApp(method: "DELETE", status: status, data: responseData, client: client, startedNs: startedNs, release: releaseClient)
          }
        }
      }

    case .appRenameServer(let id):
      guard request.method == "PUT" else {
        finishApp(method: request.method, status: 405, data: HttpWire.plainResponse(status: 405, reason: "Method Not Allowed", text: "Method Not Allowed\n"), client: client, startedNs: startedNs, release: releaseClient)
        return
      }
      guard let ctrl = controlHandler else {
        finishApp(method: request.method, status: 404, data: HttpWire.plainResponse(status: 404, reason: "Not Found", text: "Not Found\n"), client: client, startedNs: startedNs, release: releaseClient)
        return
      }
      readControlBody(request: request, client: client, startedNs: startedNs, releaseClient: releaseClient) { body in
        self.localControlQueue.async {
          ctrl.handleRenameServer(id: id, body: body) { responseData, status in
            self.ioQueue.async {
              self.finishApp(method: "PUT", status: status, data: responseData, client: client, startedNs: startedNs, release: releaseClient)
            }
          }
        }
      }

    case .appAttachServer(let id):
      guard request.method == "POST" else {
        finishApp(method: request.method, status: 405, data: HttpWire.plainResponse(status: 405, reason: "Method Not Allowed", text: "Method Not Allowed\n"), client: client, startedNs: startedNs, release: releaseClient)
        return
      }
      guard let ctrl = controlHandler else {
        finishApp(method: request.method, status: 404, data: HttpWire.plainResponse(status: 404, reason: "Not Found", text: "Not Found\n"), client: client, startedNs: startedNs, release: releaseClient)
        return
      }
      readControlBody(request: request, client: client, startedNs: startedNs, releaseClient: releaseClient) { _ in
        self.localControlQueue.async {
          ctrl.handleAttachServer(id: id) { responseData, status in
            self.ioQueue.async {
              self.finishApp(method: "POST", status: status, data: responseData, client: client, startedNs: startedNs, release: releaseClient)
            }
          }
        }
      }

    case .appReopenServer(let id):
      guard request.method == "POST" else {
        finishApp(method: request.method, status: 405, data: HttpWire.plainResponse(status: 405, reason: "Method Not Allowed", text: "Method Not Allowed\n"), client: client, startedNs: startedNs, release: releaseClient)
        return
      }
      guard let ctrl = controlHandler else {
        finishApp(method: request.method, status: 404, data: HttpWire.plainResponse(status: 404, reason: "Not Found", text: "Not Found\n"), client: client, startedNs: startedNs, release: releaseClient)
        return
      }
      readControlBody(request: request, client: client, startedNs: startedNs, releaseClient: releaseClient) { _ in
        self.localControlQueue.async {
          ctrl.handleReopenServer(id: id) { responseData, status in
            self.ioQueue.async {
              self.finishApp(method: "POST", status: status, data: responseData, client: client, startedNs: startedNs, release: releaseClient)
            }
          }
        }
      }

    case .appCloseServer(let id):
      guard request.method == "POST" else {
        finishApp(method: request.method, status: 405, data: HttpWire.plainResponse(status: 405, reason: "Method Not Allowed", text: "Method Not Allowed\n"), client: client, startedNs: startedNs, release: releaseClient)
        return
      }
      guard let ctrl = controlHandler else {
        finishApp(method: request.method, status: 404, data: HttpWire.plainResponse(status: 404, reason: "Not Found", text: "Not Found\n"), client: client, startedNs: startedNs, release: releaseClient)
        return
      }
      readControlBody(request: request, client: client, startedNs: startedNs, releaseClient: releaseClient) { _ in
        self.localControlQueue.async {
          ctrl.handleCloseServer(id: id) { responseData, status in
            self.ioQueue.async {
              self.finishApp(method: "POST", status: status, data: responseData, client: client, startedNs: startedNs, release: releaseClient)
            }
          }
        }
      }

    case .appStartScan:
      guard request.method == "POST" else {
        finishApp(method: request.method, status: 405, data: HttpWire.plainResponse(status: 405, reason: "Method Not Allowed", text: "Method Not Allowed\n"), client: client, startedNs: startedNs, release: releaseClient)
        return
      }
      guard let ctrl = controlHandler else {
        finishApp(method: request.method, status: 404, data: HttpWire.plainResponse(status: 404, reason: "Not Found", text: "Not Found\n"), client: client, startedNs: startedNs, release: releaseClient)
        return
      }
      readControlBody(request: request, client: client, startedNs: startedNs, releaseClient: releaseClient) { _ in
        self.localControlQueue.async {
          ctrl.handleStartScan { responseData, status in
            self.ioQueue.async {
              self.finishApp(method: "POST", status: status, data: responseData, client: client, startedNs: startedNs, release: releaseClient)
            }
          }
        }
      }

    case .appReadScan(let requestId):
      guard request.method == "GET" else {
        finishApp(method: request.method, status: 405, data: HttpWire.plainResponse(status: 405, reason: "Method Not Allowed", text: "Method Not Allowed\n"), client: client, startedNs: startedNs, release: releaseClient)
        return
      }
      guard let ctrl = controlHandler else {
        finishApp(method: request.method, status: 404, data: HttpWire.plainResponse(status: 404, reason: "Not Found", text: "Not Found\n"), client: client, startedNs: startedNs, release: releaseClient)
        return
      }
      localControlQueue.async {
        ctrl.handleReadScan(requestId: requestId) { responseData, status in
          self.ioQueue.async {
            self.finishApp(method: "GET", status: status, data: responseData, client: client, startedNs: startedNs, release: releaseClient)
          }
        }
      }
    }
  }

  // MARK: - Route 1: /console/...

  private func nextAssetQueue() -> DispatchQueue {
    assetQueueLock.lock()
    let q = assetQueues[assetQueueCursor]
    assetQueueCursor = (assetQueueCursor + 1) % assetQueues.count
    assetQueueLock.unlock()
    return q
  }

  private func serveStatic(
    path: String,
    method: String,
    isEntry: Bool,
    client: AsyncByteStream,
    startedNs: UInt64,
    releaseClient: @escaping () -> Void
  ) {
    guard method == "GET" || method == "HEAD" else {
      let ms = Self.elapsedMs(since: startedNs)
      FleetLog.gwConsole(method: method, status: 405, ms: ms)
      finishClient(client, data: HttpWire.plainResponse(status: 405, reason: "Method Not Allowed", text: "Method Not Allowed\n"), release: releaseClient)
      return
    }
    guard let entry = assets.byPath[path] else {
      let ms = Self.elapsedMs(since: startedNs)
      FleetLog.gwConsole(method: method, status: 404, ms: ms)
      finishClient(client, data: HttpWire.plainResponse(status: 404, reason: "Not Found", text: "Not Found\n"), release: releaseClient)
      return
    }
    nextAssetQueue().async { [weak self] in
      guard let self else { return }
      let bytes = try? self.assets.readBytes(entry)
      self.ioQueue.async {
        guard let data = bytes else {
          let ms = Self.elapsedMs(since: startedNs)
          FleetLog.gwConsole(method: method, status: 404, ms: ms)
          self.finishClient(client, data: HttpWire.plainResponse(status: 404, reason: "Not Found", text: "Not Found\n"), release: releaseClient)
          return
        }
        var headers = Headers()
        headers.append(name: "Content-Type", value: entry.mime)
        headers.append(name: "Content-Length", value: String(data.count))
        headers.append(name: "X-Content-Type-Options", value: "nosniff")
        headers.append(name: "Cache-Control", value: "no-store")
        if isEntry {
          headers.append(name: "Content-Security-Policy", value: self.entryDocumentCsp)
        }
        headers.append(name: "Connection", value: "close")
        var wire = HttpWire.head(startLine: "HTTP/1.1 200 OK", headers: headers)
        if method != "HEAD" { wire.append(data) }
        let ms = Self.elapsedMs(since: startedNs)
        FleetLog.gwConsole(method: method, status: 200, ms: ms)
        self.finishClient(client, data: wire, release: releaseClient)
      }
    }
  }

  // MARK: - Route 2: /s/<id>/api/v1/<...> (비동기 중계 + 비동기 WebSocket 파이프)

  private func handleRelay(
    request: HttpRequest,
    targetId: String,
    upstreamTarget: String,
    client: AsyncByteStream,
    startedNs: UInt64,
    releaseClient: @escaping () -> Void
  ) {
    let websocket = request.isWebSocketUpgrade
    let websocketKey = websocket ? request.headers.first("Sec-WebSocket-Key")?.trimmingCharacters(in: .whitespaces) : nil
    if websocket, (websocketKey ?? "").isEmpty {
      FleetLog.gwWsOpen(id: targetId, status: 400)
      finishClient(client, data: HttpWire.plainResponse(status: 400, reason: "Bad Request", text: "Bad WebSocket request\n"), release: releaseClient)
      return
    }

    // 1. 등록된 대상 확인
    guard let record = targetStore.find(id: targetId) else {
      logRelayFailure(id: targetId, method: request.method, websocket: websocket, status: 404, error: "unknown_server", startedNs: startedNs)
      finishClient(client, data: HttpWire.gatewayError(status: 404, reason: "Not Found", code: "unknown_server"), release: releaseClient)
      return
    }

    // 2. 규격 5.1절 마지막 문: closed 대상은 서버에 닿지 않고 즉시 403 closed
    if record.closed {
      logRelayFailure(id: targetId, method: request.method, websocket: websocket, status: 403, error: "closed", startedNs: startedNs)
      finishClient(client, data: HttpWire.gatewayError(status: 403, reason: "Forbidden", code: "closed"), release: releaseClient)
      return
    }

    // 3. 네이티브가 이미 unpaired임을 알면 서버에 닿지 않고 즉시 401 unpaired
    if targetState(for: record) == .unpaired {
      logRelayFailure(id: targetId, method: request.method, websocket: websocket, status: 401, error: "unpaired", startedNs: startedNs)
      finishClient(client, data: HttpWire.gatewayError(status: 401, reason: "Unauthorized", code: "unpaired"), release: releaseClient)
      return
    }

    // 4. 용량 풀 획득(전체 48칸·대상별 16칸)
    guard let permit = quota.acquire(targetId: targetId) else {
      logRelayFailure(id: targetId, method: request.method, websocket: websocket, status: 503, error: "busy", startedNs: startedNs)
      finishClient(client, data: HttpWire.gatewayError(status: 503, reason: "Service Unavailable", code: "busy"), release: releaseClient)
      return
    }

    let target = record.target
    var cancelConnect: (() -> Void)?
    var upstreamSocket: AsyncPinnedSocket?
    let cleanupOnce = Atomic(false)
    var cancelToken: UUID?

    let cleanup: () -> Void = { [weak self] in
      guard cleanupOnce.compareAndSet(expected: false, new: true) else { return }
      if let token = cancelToken {
        self?.unregisterTargetCancel(targetId: targetId, token: token)
      }
      cancelConnect?()
      upstreamSocket?.close()
      permit.release()
      releaseClient()
    }

    // 대상 삭제 시 이 연결을 즉시 끊을 수 있도록 등록한다.
    cancelToken = registerTargetCancel(targetId: targetId) {
      cleanup()
      client.close()
    }

    // 5. 요청마다 새 비동기 핀 TLS 소켓(거절 즉시 실패)
    cancelConnect = remote.openAsyncPinnedSocket(target, failFastOnRefusal: true, queue: ioQueue) { [weak self] result in
      guard let self else { cleanup(); client.close(); return }
      cancelConnect = nil
      switch result {
      case .failure(let failure):
        let gwCode = (failure.code == "remote_link_fingerprint_mismatch" || failure.code == "remote_link_unverified")
          ? "pin_mismatch" : "unreachable"
        self.logRelayFailure(id: targetId, method: request.method, websocket: websocket, status: 502, error: gwCode, startedNs: startedNs)
        self.finishClient(client, data: HttpWire.gatewayError(status: 502, reason: "Bad Gateway", code: gwCode), release: cleanup)

      case .success(let socket):
        if cleanupOnce.get() {
          socket.close()
          return
        }
        upstreamSocket = socket
        let upstream = AsyncByteStream(connection: socket.connection, queue: self.ioQueue)
        self.forwardRelayRequest(
          request: request,
          targetId: targetId,
          target: target,
          upstreamTarget: upstreamTarget,
          websocket: websocket,
          websocketKey: websocketKey,
          cancelToken: cancelToken,
          client: client,
          upstream: upstream,
          startedNs: startedNs,
          cleanup: cleanup
        )
      }
    }
  }

  private func forwardRelayRequest(
    request: HttpRequest,
    targetId: String,
    target: PersistedTarget,
    upstreamTarget: String,
    websocket: Bool,
    websocketKey: String?,
    cancelToken: UUID?,
    client: AsyncByteStream,
    upstream: AsyncByteStream,
    startedNs: UInt64,
    cleanup: @escaping () -> Void
  ) {
    let remoteCookie: String?
    let departureGeneration: UInt64
    do {
      (remoteCookie, departureGeneration) = try cookieStore.readRemoteWithGeneration(target.origin, target.port)
    } catch {
      logRelayFailure(id: targetId, method: request.method, websocket: websocket, status: 502, error: "unreachable", startedNs: startedNs)
      finishClient(client, data: HttpWire.gatewayError(status: 502, reason: "Bad Gateway", code: "unreachable"), release: cleanup)
      return
    }

    var rewritten = GatewayPolicy.rewriteRequestHeaders(
      request.headers, origin, target.origin, target.authority, remoteCookie, websocket
    )
    if case .chunked = request.bodyKind {
      var entries = rewritten.entries
      entries.append(Header(name: "Transfer-Encoding", value: "chunked"))
      rewritten = Headers(entries)
    }
    let headData = HttpWire.head(startLine: "\(request.method) \(upstreamTarget) HTTP/1.1", headers: rewritten)

    upstream.send(headData) { [weak self] ok in
      guard let self, ok else {
        self?.logRelayFailure(id: targetId, method: request.method, websocket: websocket, status: 502, error: "unreachable", startedNs: startedNs)
        self?.finishClient(client, data: HttpWire.gatewayError(status: 502, reason: "Bad Gateway", code: "unreachable"), release: cleanup)
        return
      }
      client.pumpBody(kind: request.bodyKind, to: upstream.connection, timeoutMs: Self.clientHeadTimeoutMs) { bodyOk in
        guard bodyOk else {
          self.logRelayFailure(id: targetId, method: request.method, websocket: websocket, status: 502, error: "unreachable", startedNs: startedNs)
          self.finishClient(client, data: HttpWire.gatewayError(status: 502, reason: "Bad Gateway", code: "unreachable"), release: cleanup)
          return
        }
        self.readAndRelayResponse(
          request: request,
          targetId: targetId,
          target: target,
          websocket: websocket,
          websocketKey: websocketKey,
          cancelToken: cancelToken,
          departureGeneration: departureGeneration,
          client: client,
          upstream: upstream,
          startedNs: startedNs,
          cleanup: cleanup
        )
      }
    }
  }

  private func readAndRelayResponse(
    request: HttpRequest,
    targetId: String,
    target: PersistedTarget,
    websocket: Bool,
    websocketKey: String?,
    cancelToken: UUID?,
    departureGeneration: UInt64,
    client: AsyncByteStream,
    upstream: AsyncByteStream,
    startedNs: UInt64,
    cleanup: @escaping () -> Void
  ) {
    upstream.readHttpHead(timeoutMs: Self.upstreamHeaderTimeoutMs) { [weak self] result in
      guard let self else { cleanup(); client.close(); return }
      let response: HttpResponse
      do {
        let lines = try result.get()
        response = try HttpCodec.parseResponseLines(lines, requestMethod: request.method)
      } catch {
        self.logRelayFailure(id: targetId, method: request.method, websocket: websocket, status: 502, error: "unreachable", startedNs: startedNs)
        self.finishClient(client, data: HttpWire.gatewayError(status: 502, reason: "Bad Gateway", code: "unreachable"), release: cleanup)
        return
      }

      // 3xx는 절대 따라가지도 넘기지도 않는다(규격 2절 불변식 7).
      if (300...399).contains(response.code) {
        self.logRelayFailure(id: targetId, method: request.method, websocket: websocket, status: 502, error: "unreachable", startedNs: startedNs)
        self.finishClient(client, data: HttpWire.gatewayError(status: 502, reason: "Bad Gateway", code: "unreachable"), release: cleanup)
        return
      }

      if websocket, response.code == 101, !GatewayPolicy.validWebSocketAccept(websocketKey ?? "", response.headers) {
        self.logRelayFailure(id: targetId, method: request.method, websocket: true, status: 502, error: "unreachable", startedNs: startedNs)
        self.finishClient(client, data: HttpWire.gatewayError(status: 502, reason: "Bad Gateway", code: "unreachable"), release: cleanup)
        return
      }

      let setCookies = response.headers.values("Set-Cookie")
      if !setCookies.isEmpty {
        // 규격 5.1절 쿠키 세대: 떠날 때의 세대가 현재와 같을 때만 반영, 다르면 쿠키만 버리고 응답은 그대로 넘긴다.
        do {
          _ = try self.cookieStore.applyIfCurrent(
            target.origin,
            target.port,
            setCookies,
            expectedGeneration: departureGeneration,
            advanceGeneration: false
          )
        } catch {
          /* 정책 위반 쿠키는 버린다 */
        }
      }

      let rewritten: Headers
      do {
        rewritten = try GatewayPolicy.rewriteResponseHeaders(
          response.headers, target.origin, self.origin, websocket && response.code == 101
        )
      } catch {
        self.logRelayFailure(id: targetId, method: request.method, websocket: websocket, status: 502, error: "unreachable", startedNs: startedNs)
        self.finishClient(client, data: HttpWire.gatewayError(status: 502, reason: "Bad Gateway", code: "unreachable"), release: cleanup)
        return
      }

      let headWire = HttpWire.head(startLine: response.statusLine, headers: rewritten)

      // WebSocket 101 -> 비동기 양방향 파이프(스레드 점유 0)
      if websocket, response.code == 101 {
        client.send(headWire) { ok in
          guard ok else {
            FleetLog.gwWsOpen(id: targetId, status: 502)
            client.close()
            cleanup()
            return
          }
          let wsOpenedNs = DispatchTime.now().uptimeNanoseconds
          FleetLog.gwWsOpen(id: targetId, status: 101)
          AsyncByteStream.pipeBidirectionally(client: client, upstream: upstream) {
            FleetLog.gwWsEnd(id: targetId, ms: Self.elapsedMs(since: wsOpenedNs))
            cleanup()
          }
        }
        return
      }

      // 규격 5.1절: 401 응답은 본문(최대 4 KiB)을 먼저 검사해 비지 않은 "reason" 문자열이 실려 있으면(값 무관)
      // 동기 커밋으로 closed 표시를 저장한 뒤, 응답을 손대지 않고 문서로 넘긴다.
      if response.code == 401 {
        upstream.readBodyPrefixForInspection(
          kind: response.bodyKind,
          maxInspectBytes: Self.max401InspectBytes,
          timeoutMs: Self.upstreamBodyTimeoutMs
        ) { inspectResult in
          switch inspectResult {
          case .failure:
            self.logRelayFailure(id: targetId, method: request.method, websocket: websocket, status: 502, error: "unreachable", startedNs: startedNs)
            self.finishClient(client, data: HttpWire.gatewayError(status: 502, reason: "Bad Gateway", code: "unreachable"), release: cleanup)
          case .success(let parts):
            if Self.extractJsonReason(parts.decodedPrefix) != nil {
              // 지금 401 응답을 문서로 넘기는 자기 자신의 취소 고리를 먼저 빼고 나머지 소켓·채널을 closed로 닫는다.
              if let token = cancelToken {
                self.unregisterTargetCancel(targetId: targetId, token: token)
              }
              self.markClosedFromServerReason(id: targetId)
            }
            var initial = headWire
            initial.append(parts.wirePrefix)
            let hasMore: Bool
            if case .done = parts.remaining { hasMore = false } else { hasMore = true }
            client.send(initial, isComplete: !hasMore) { ok in
              guard ok, hasMore else {
                self.logRelayResult(id: targetId, method: request.method, websocket: websocket, status: 401, startedNs: startedNs)
                client.close()
                cleanup()
                return
              }
              upstream.pumpRemaining(parts.remaining, to: client.connection, timeoutMs: Self.upstreamBodyTimeoutMs) { _ in
                self.logRelayResult(id: targetId, method: request.method, websocket: websocket, status: 401, startedNs: startedNs)
                client.send(Data(), isComplete: true) { _ in
                  client.close()
                  cleanup()
                }
              }
            }
          }
        }
        return
      }

      // 일반 HTTP / 직접 SSE 응답: 비동기 스트리밍
      let bodyTimeout: Int? = response.isEventStream ? nil : Self.upstreamBodyTimeoutMs
      if response.bodyKind == .none {
        logRelayResult(id: targetId, method: request.method, websocket: websocket, status: response.code, startedNs: startedNs)
        finishClient(client, data: headWire, release: cleanup)
        return
      }

      // 클라이언트 측이 중간에 끊기면(예: 직접 SSE 닫힘) FIN/오류를 즉시 감지해 업스트림을 닫는다.
      if response.isEventStream {
        client.connection.stateUpdateHandler = { state in
          if case .failed = state { upstream.close() }
          else if case .cancelled = state { upstream.close() }
        }
        client.connection.receive(minimumIncompleteLength: 1, maximumLength: 1) { _, _, isComplete, error in
          if isComplete || error != nil { upstream.close() }
        }
      }

      client.send(headWire) { ok in
        guard ok else {
          self.logRelayResult(id: targetId, method: request.method, websocket: websocket, status: response.code, startedNs: startedNs)
          client.close()
          cleanup()
          return
        }
        upstream.pumpBody(kind: response.bodyKind, to: client.connection, timeoutMs: bodyTimeout) { _ in
          self.logRelayResult(id: targetId, method: request.method, websocket: websocket, status: response.code, startedNs: startedNs)
          client.send(Data(), isComplete: true) { _ in
            client.close()
            cleanup()
          }
        }
      }
    }
  }

  // MARK: - Helpers

  private func readControlBody(
    request: HttpRequest,
    client: AsyncByteStream,
    startedNs: UInt64,
    releaseClient: @escaping () -> Void,
    onBody: @escaping (Data) -> Void
  ) {
    client.readSmallBody(kind: request.bodyKind, maxBytes: Self.maxControlBodyBytes, timeoutMs: Self.clientHeadTimeoutMs) { [weak self] result in
      guard let self else { client.close(); releaseClient(); return }
      switch result {
      case .success(let data):
        onBody(data)
      case .failure(let error):
        let isTooLarge = (error as? HttpCodecError)?.reason == "body_too_large"
        let status = isTooLarge ? 413 : 400
        let reason = isTooLarge ? "Payload Too Large" : "Bad Request"
        self.finishApp(
          method: request.method,
          status: status,
          data: HttpWire.plainResponse(status: status, reason: reason, text: "\(reason)\n"),
          client: client,
          startedNs: startedNs,
          release: releaseClient
        )
      }
    }
  }

  private func finishApp(
    method: String,
    status: Int,
    data: Data,
    client: AsyncByteStream,
    startedNs: UInt64,
    release: @escaping () -> Void
  ) {
    FleetLog.gwApp(method: method, status: status, ms: Self.elapsedMs(since: startedNs))
    finishClient(client, data: data, release: release)
  }

  private func finishClient(_ client: AsyncByteStream, data: Data, release: @escaping () -> Void) {
    client.send(data, isComplete: true) { _ in
      client.close()
      release()
    }
  }

  private func logRelayResult(id: String, method: String, websocket: Bool, status: Int, startedNs: UInt64) {
    if websocket {
      FleetLog.gwWsOpen(id: id, status: status)
    } else {
      FleetLog.gwServer(id: id, method: method, status: status, ms: Self.elapsedMs(since: startedNs))
    }
  }

  private func logRelayFailure(id: String, method: String, websocket: Bool, status: Int, error: String, startedNs: UInt64) {
    if websocket {
      FleetLog.gwWsOpen(id: id, status: status)
    } else {
      FleetLog.gwServer(id: id, method: method, status: status, ms: Self.elapsedMs(since: startedNs), error: error)
    }
  }

  public static func extractJsonReason(_ data: Data) -> String? {
    guard !data.isEmpty,
          let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let reason = obj["reason"] as? String,
          !reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    else { return nil }
    return reason
  }

  static func elapsedMs(since startedNs: UInt64) -> Int {
    let now = DispatchTime.now().uptimeNanoseconds
    return now >= startedNs ? Int((now - startedNs) / 1_000_000) : 0
  }

  private static func randomSecret() -> String {
    var bytes = [UInt8](repeating: 0, count: 32)
    _ = SecRandomCopyBytes(kSecRandomDefault, 32, &bytes)
    return Data(bytes).base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }
}
