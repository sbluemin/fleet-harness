import Foundation

/// Transport abstraction for read-only objective evidence and shared-folder GET endpoints.
/// Production uses `ConsoleSessionHandle`; unit tests can inject a deterministic fake.
@MainActor
protocol ObjectiveFileTransport: AnyObject, Sendable {
  var consoleOrigin: String { get }
  var sessionKey: String { get }
  nonisolated var isValid: Bool { get }
  func objectiveFileRead(_ route: ObjectiveFileRoute) async throws -> ConsoleJSONResponse
}

/// Authenticated GET routes for objective evidence and shared-folder inspection.
/// All IDs and relative paths are validated before building a URL path.
enum ObjectiveFileRoute: Equatable, Hashable, Sendable {
  case resultFile(objectiveId: String, resultId: String, evidenceId: String?)
  /// A piece of a sealed video. Its id shares the result route but never appears in `results`.
  case videoRange(objectiveId: String, videoId: String, offset: Int, length: Int)
  case attachmentFile(objectiveId: String, attachmentId: String)
  case sharedList(objectiveId: String)
  case sharedFile(objectiveId: String, relativePath: String, download: Bool)
  case sharedChunk(objectiveId: String, relativePath: String, offset: Int, version: String?)

  /// Validated path and query for `POST /api/v1/objectives/attachment/add`.
  static func attachmentAddPath(objectiveId: String, name: String) -> String? {
    guard ObjectiveFilesContract.isValidIdentifier(objectiveId) else { return nil }
    let cleanedName = name
      .replacingOccurrences(of: "\r", with: "")
      .replacingOccurrences(of: "\n", with: "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let finalName = cleanedName.isEmpty ? "image" : String(cleanedName.prefix(160))
    return "/api/v1/objectives/attachment/add?objectiveId=\(ObjectiveFilesContract.encodeQueryValue(objectiveId))&name=\(ObjectiveFilesContract.encodeQueryValue(finalName))"
  }

  var validatedPathAndQuery: String? {
    switch self {
    case .resultFile(let objectiveId, let resultId, let evidenceId):
      guard ObjectiveFilesContract.isValidIdentifier(objectiveId),
            ObjectiveFilesContract.isValidIdentifier(resultId) else { return nil }
      if let evidenceId, !evidenceId.isEmpty, !ObjectiveFilesContract.isValidIdentifier(evidenceId) {
        return nil
      }
      var query = "objectiveId=\(ObjectiveFilesContract.encodeQueryValue(objectiveId))&resultId=\(ObjectiveFilesContract.encodeQueryValue(resultId))"
      if let evidenceId, !evidenceId.isEmpty {
        query += "&v=\(ObjectiveFilesContract.encodeQueryValue(evidenceId))"
      }
      return "/api/v1/objectives/result/file?\(query)"

    case .videoRange(let objectiveId, let videoId, let offset, let length):
      guard offset >= 0, length > 0 else { return nil }
      return Self.resultFile(objectiveId: objectiveId, resultId: videoId, evidenceId: nil).validatedPathAndQuery

    case .attachmentFile(let objectiveId, let attachmentId):
      guard ObjectiveFilesContract.isValidIdentifier(objectiveId),
            ObjectiveFilesContract.isValidIdentifier(attachmentId) else { return nil }
      return "/api/v1/objectives/attachment/file?objectiveId=\(ObjectiveFilesContract.encodeQueryValue(objectiveId))&attachmentId=\(ObjectiveFilesContract.encodeQueryValue(attachmentId))"

    case .sharedList(let objectiveId):
      guard ObjectiveFilesContract.isValidIdentifier(objectiveId) else { return nil }
      return "/api/v1/objectives/shared/list?objectiveId=\(ObjectiveFilesContract.encodeQueryValue(objectiveId))"

    case .sharedFile(let objectiveId, let relativePath, let download):
      guard ObjectiveFilesContract.isValidIdentifier(objectiveId),
            ObjectiveFilesContract.isSafeSharedPath(relativePath) else { return nil }
      var query = "objectiveId=\(ObjectiveFilesContract.encodeQueryValue(objectiveId))&path=\(ObjectiveFilesContract.encodeQueryValue(relativePath))"
      if download {
        query += "&download=1"
      }
      return "/api/v1/objectives/shared/file?\(query)"

    case .sharedChunk(let objectiveId, let relativePath, let offset, let version):
      guard ObjectiveFilesContract.isValidIdentifier(objectiveId),
            ObjectiveFilesContract.isSafeSharedPath(relativePath),
            offset >= 0 else { return nil }
      if let version, !version.isEmpty {
        guard version.count <= 128,
              version.unicodeScalars.allSatisfy({ $0.value >= 0x21 && $0.value <= 0x7E }) else { return nil }
      }
      var query = "objectiveId=\(ObjectiveFilesContract.encodeQueryValue(objectiveId))&path=\(ObjectiveFilesContract.encodeQueryValue(relativePath))&offset=\(offset)"
      if let version, !version.isEmpty {
        query += "&version=\(ObjectiveFilesContract.encodeQueryValue(version))"
      }
      return "/api/v1/objectives/shared/chunk?\(query)"
    }
  }

  var rangeHeader: String? {
    guard case .videoRange(_, _, let offset, let length) = self else { return nil }
    return "bytes=\(offset)-\(offset + length - 1)"
  }

  var acceptHeader: String {
    switch self {
    case .videoRange:
      return "video/mp4, video/webm, video/quicktime, application/json"
    case .resultFile:
      return "image/png, image/jpeg, image/webp, image/gif, text/plain, application/json"
    case .attachmentFile:
      return "image/png, image/jpeg, image/webp, image/gif"
    case .sharedList, .sharedChunk:
      return "application/json"
    case .sharedFile(_, _, let download):
      return download
        ? "application/octet-stream, */*"
        : "image/png, image/jpeg, image/webp, image/gif, text/plain, application/octet-stream, application/json"
    }
  }

  var maxBodyBytes: Int {
    switch self {
    case .videoRange:
      return ObjectiveFilesContract.maxVideoBytes
    case .resultFile, .attachmentFile, .sharedFile:
      return ObjectiveFilesContract.maxFileBytes
    case .sharedList, .sharedChunk:
      return ObjectiveFilesContract.maxJSONBytes
    }
  }
}

enum SharedFolderKind: String, Decodable, Equatable, Hashable, Sendable {
  case image
  case text
  case file
}

enum SharedFolderGroupId: String, CaseIterable, Equatable, Hashable, Sendable {
  case image
  case doc
  case data
  case log
  case code
  case other

  var extensions: Set<String> {
    switch self {
    case .image: return ["png", "jpg", "jpeg", "webp", "gif"]
    case .doc: return ["md", "markdown", "txt"]
    case .data: return ["json", "csv"]
    case .log: return ["log"]
    case .code: return ["js", "ts", "mjs", "cjs", "jsx", "tsx", "sh", "bash", "py"]
    case .other: return []
    }
  }
}

enum ObjectiveTextRenderMode: Equatable, Sendable {
  case markdown
  case json
  case plain
}

struct SharedFolderEntry: Equatable, Hashable, Sendable, Identifiable {
  let path: String
  let bytes: Int
  let modifiedAt: Double
  let kind: SharedFolderKind

  var id: String { path }

  var fileName: String {
    if let slash = path.lastIndex(of: "/") {
      return String(path[path.index(after: slash)...])
    }
    return path
  }

  var parentDir: String? {
    guard let slash = path.lastIndex(of: "/") else { return nil }
    let parent = String(path[..<slash])
    return parent.isEmpty ? nil : parent
  }
}

struct SharedFolderList: Equatable, Sendable {
  let entries: [SharedFolderEntry]
  let truncated: Bool
}

struct SharedFolderGroup: Equatable, Sendable, Identifiable {
  let id: SharedFolderGroupId
  let entries: [SharedFolderEntry]
}

struct SharedFileChunk: Equatable, Sendable {
  let offset: Int
  let next: Int?
  let size: Int
  let version: String
  let type: String
  let data: Data
}

enum ObjectiveFilesContract {
  static let sharedChunkThresholdBytes = 768 * 1024
  static let maxFileBytes = 10 * 1024 * 1024
  static let maxVideoBytes = 50 * 1024 * 1024
  static let maxJSONBytes = 2 * 1024 * 1024
  static let maxSharedEntries = 500
  private static let maxSharedPathLength = 1024

  static func isValidIdentifier(_ value: String) -> Bool {
    guard !value.isEmpty, value.count <= 128, value != ".", value != ".." else { return false }
    return value.unicodeScalars.allSatisfy { scalar in
      (scalar >= "A" && scalar <= "Z") ||
        (scalar >= "a" && scalar <= "z") ||
        (scalar >= "0" && scalar <= "9") ||
        scalar == "." || scalar == "_" || scalar == ":" || scalar == "-"
    }
  }

  /// Matches host `isUnsafeSharedPath`: relative POSIX path without empty/dot segments, backslashes, or control chars.
  static func isSafeSharedPath(_ path: String) -> Bool {
    guard !path.isEmpty, path.count <= maxSharedPathLength else { return false }
    guard !path.hasPrefix("/"), !path.hasSuffix("/"), !path.contains("\\") else { return false }
    guard path.unicodeScalars.allSatisfy({ $0.value >= 0x20 && $0.value != 0x7F }) else { return false }
    let segments = path.split(separator: "/", omittingEmptySubsequences: false)
    return segments.allSatisfy { seg in !seg.isEmpty && seg != "." && seg != ".." }
  }

  static func sharedFolderGroupId(for entry: SharedFolderEntry) -> SharedFolderGroupId {
    let name = entry.fileName
    guard let dot = name.lastIndex(of: ".") else { return .other }
    let ext = String(name[name.index(after: dot)...]).lowercased()
    guard !ext.isEmpty else { return .other }
    return SharedFolderGroupId.allCases.first { $0.extensions.contains(ext) } ?? .other
  }

  static func groupSharedFolderEntries(_ entries: [SharedFolderEntry]) -> [SharedFolderGroup] {
    let sorted = entries.sorted { $0.modifiedAt > $1.modifiedAt }
    return SharedFolderGroupId.allCases.compactMap { group in
      let matching = sorted.filter { sharedFolderGroupId(for: $0) == group }
      return matching.isEmpty ? nil : SharedFolderGroup(id: group, entries: matching)
    }
  }

  static func isPreviewable(_ entry: SharedFolderEntry) -> Bool {
    entry.kind != .file && sharedFolderGroupId(for: entry) != .other
  }

  static func textRenderMode(for fileName: String, plainOnly: Bool = false) -> ObjectiveTextRenderMode {
    if plainOnly { return .plain }
    guard let dot = fileName.lastIndex(of: ".") else { return .plain }
    let ext = String(fileName[fileName.index(after: dot)...]).lowercased()
    switch ext {
    case "md", "markdown": return .markdown
    case "json": return .json
    default: return .plain
    }
  }

  /// Validates external PR / Artifact URLs before opening in the device browser.
  /// Allows only absolute `http:`/`https:` URLs without credentials and rejects the paired console's own origin.
  static func safeExternalResultURL(_ raw: String?, pairedConsoleOrigin: String?) -> URL? {
    guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines),
          !trimmed.isEmpty, trimmed.count <= 2048,
          let components = URLComponents(string: trimmed),
          let scheme = components.scheme?.lowercased(),
          scheme == "http" || scheme == "https",
          let host = components.host?.lowercased(), !host.isEmpty,
          components.user == nil, components.password == nil,
          let url = components.url else {
      return nil
    }
    let candidateOrigin = normalizedOrigin(scheme: scheme, host: host, port: components.port)
    if let paired = pairedConsoleOrigin.flatMap(normalizedOrigin(from:)),
       candidateOrigin == paired {
      return nil
    }
    return url
  }

  private static func normalizedOrigin(from raw: String) -> String? {
    guard let components = URLComponents(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
          let scheme = components.scheme?.lowercased(),
          let host = components.host?.lowercased(), !host.isEmpty else {
      return nil
    }
    return normalizedOrigin(scheme: scheme, host: host, port: components.port)
  }

  private static func normalizedOrigin(scheme: String, host: String, port: Int?) -> String {
    let defaultPort = (scheme == "https") ? 443 : 80
    return "\(scheme)://\(host):\(port ?? defaultPort)"
  }

  private struct RawSharedList: Decodable {
    struct Entry: Decodable {
      let path: String?
      let bytes: Int?
      let modifiedAt: Double?
      let kind: String?
    }
    let entries: [Entry]
    let truncated: Bool?
  }

  static func parseSharedList(_ body: Data) throws -> SharedFolderList {
    let raw: RawSharedList
    do {
      raw = try JSONDecoder().decode(RawSharedList.self, from: body)
    } catch {
      throw ObjectiveLoadError.invalidResponse
    }
    var items: [SharedFolderEntry] = []
    var seen = Set<String>()
    for row in raw.entries.prefix(maxSharedEntries) {
      guard let path = row.path, isSafeSharedPath(path), seen.insert(path).inserted,
            let bytes = row.bytes, bytes >= 0 else {
        continue
      }
      let kind = row.kind.flatMap(SharedFolderKind.init(rawValue:)) ?? .file
      items.append(
        SharedFolderEntry(
          path: path,
          bytes: bytes,
          modifiedAt: max(0, row.modifiedAt ?? 0),
          kind: kind
        )
      )
    }
    return SharedFolderList(entries: items, truncated: raw.truncated ?? false)
  }

  private struct RawSharedChunk: Decodable {
    let offset: Int
    let next: Int?
    let size: Int
    let version: String
    let type: String?
    let data: String
  }

  static func parseSharedChunk(_ body: Data) throws -> SharedFileChunk {
    let raw: RawSharedChunk
    do {
      raw = try JSONDecoder().decode(RawSharedChunk.self, from: body)
    } catch {
      throw ObjectiveLoadError.invalidResponse
    }
    guard raw.offset >= 0, raw.size >= 0, !raw.version.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      throw ObjectiveLoadError.invalidResponse
    }
    if let next = raw.next, next < 0 {
      throw ObjectiveLoadError.invalidResponse
    }
    let decoded: Data
    if raw.data.isEmpty {
      decoded = Data()
    } else if let bytes = Data(base64Encoded: raw.data) {
      decoded = bytes
    } else {
      throw ObjectiveLoadError.invalidResponse
    }
    return SharedFileChunk(
      offset: raw.offset,
      next: raw.next,
      size: raw.size,
      version: raw.version,
      type: raw.type ?? "application/octet-stream",
      data: decoded
    )
  }

  private struct RawError: Decodable {
    let error: String?
  }

  static func parseServerErrorCode(_ body: Data) -> String? {
    guard let code = try? JSONDecoder().decode(RawError.self, from: body).error?
      .trimmingCharacters(in: .whitespacesAndNewlines),
          !code.isEmpty else {
      return nil
    }
    return code
  }

  static func sanitizeExportFileName(_ raw: String) -> String {
    let base = raw.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? raw
    let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "._- "))
    let scalars = base.unicodeScalars.map { allowed.contains($0) ? Character($0) : "_" }
    let cleaned = String(scalars).trimmingCharacters(in: CharacterSet(charactersIn: ". "))
    let truncated = String(cleaned.prefix(96))
    return truncated.isEmpty ? "fleet-file" : truncated
  }

  private static let queryValueAllowed: CharacterSet = {
    var set = CharacterSet.alphanumerics
    set.insert(charactersIn: "-._~")
    return set
  }()

  static func encodeQueryValue(_ value: String) -> String {
    value.addingPercentEncoding(withAllowedCharacters: queryValueAllowed) ?? value
  }
}
