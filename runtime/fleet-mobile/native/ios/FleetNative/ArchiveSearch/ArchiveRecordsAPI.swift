import Foundation

/// Only this file constructs requests. The session supplies the pinned origin and credentials.
struct ArchiveRecordsRequest: Sendable {
  let path: String
  let body: Data?
  var method: String { body == nil ? "GET" : "POST" }

  fileprivate init() {
    path = "/api/v1/settings/global"
    body = nil
  }

  fileprivate init(_ suffix: String, _ payload: [String: Any]? = nil) throws {
    path = "/api/v1/objectives/" + suffix
    body = try payload.map { try JSONSerialization.data(withJSONObject: $0) }
  }
}

/// One instance per foreground login. The caller retires the context on a gap or focus loss.
@MainActor
struct ArchiveRecordsAPI {
  struct Presentation {
    let ownerName: String
    let theaterLabel: String?
    let face: ArchiveSearchObjectiveFace
    let isCluster: Bool
    let avatarBaseId: Int
    let avatarTone: String?
  }

  let scope: ArchiveSearchScopeKey
  let context: @MainActor () -> ArchiveSearchAccessContext?
  let presentation: @MainActor (_ owner: String, _ id: String, _ theater: String?) -> Presentation
  let send: @MainActor (ArchiveRecordsRequest) async throws -> ConsoleJSONResponse

  private struct Record: Decodable, Sendable {
    struct Timestamps: Decodable, Sendable { let updatedAt: Double }
    let id, commodoreId, theaterId, title: String
    let parentObjectiveId: String?
    let ts: Timestamps
    let restoredDormant: Bool?
    let executionMode: String?

    func matches(root: String, owner: String) -> Bool {
      parentObjectiveId == nil && id == root && commodoreId == owner
    }
  }

  private struct Description: Decodable, Sendable {
    let objectiveRecord: Record
    let location, rootObjectiveId: String
    let archivedAt: Double?
  }

  private struct Snapshot: Decodable, Sendable {
    let revision, total: Int
    let entries: [Description]
  }

  private struct Records: Decodable, Sendable { let objectiveRecords: [Record] }
  private struct Finished: Decodable, Sendable { let objectives: [Objective] }
  private struct ObjectiveResponse: Decodable, Sendable { let objective: Objective; let deleted: Bool? }
  private struct Objective: Decodable, Sendable {
    struct Completion: Decodable, Sendable { let at: Double }
    struct Removal: Decodable, Sendable {}
    let id, commodoreId, title: String
    let brief: String?
    let done: Completion?
    let removed: Removal?
    let recorded, archived: Bool?
    let executionMode: String?

    func isArchived(by owner: String) -> Bool {
      commodoreId == owner && archived == true && removed == nil && recorded != false
    }

  }

  private func completion(_ row: Objective, owner: String) -> ArchivedFinishedItemInput? {
    guard row.isArchived(by: owner), Self.isID(row.id), let done = row.done else { return nil }
    let info = presentation(owner, row.id, nil)
    return ArchivedFinishedItemInput(objectiveId: row.id, commodoreId: owner, title: row.title,
                                     detail: row.brief, completedAtMs: done.at,
                                     avatarBaseId: info.avatarBaseId, avatarTone: info.avatarTone,
                                     executionMode: row.executionMode)
  }

  private struct Receipt: Decodable, Sendable {
    let archiveId, targetId, rootObjectiveId: String
    let objectiveIds: [String]
  }

  private struct Access: Decodable, Sendable {
    let targetId, rootObjectiveId: String
    let restoredIds: [String]
    let objectiveRecords: [Record]
  }

  private static func isID(_ value: String) -> Bool {
    (1...128).contains(value.utf8.count) && value != "." && value != ".." &&
      value.utf8.allSatisfy { (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) ||
        $0 == 45 || $0 == 46 || $0 == 58 || $0 == 95 }
  }

  private func owners(_ owner: String? = nil) throws -> Set<String> {
    try Task.checkCancellation()
    guard let current = context(), current.scope == scope, current.canReadAndAct else { throw CancellationError() }
    if let owner, !current.ownsCommodore(owner) { throw ArchiveActionError.ownerRemoved }
    return current.validCommodoreIds
  }

  private nonisolated static func decode<T: Decodable & Sendable>(_ data: Data) async throws -> T {
    try JSONDecoder().decode(T.self, from: data)
  }

  private func request<T: Decodable & Sendable>(_ call: ArchiveRecordsRequest, owner: String? = nil) async throws -> T {
    _ = try owners(owner)
    do {
      let response = try await send(call)
      switch response.status {
      case 200: break
      case 401: throw ArchiveActionError.unauthorized
      case 403: throw ArchiveActionError.forbidden
      default: throw ArchiveActionError.failed("http_\(response.status)")
      }
      let value: T = try await Self.decode(response.body)
      _ = try owners(owner)
      return value
    } catch {
      _ = try owners(owner)
      throw error
    }
  }

  private struct PaletteResponse: Decodable, Sendable {
    struct Hit: Decodable, Sendable {
      let id, title: String
      let done, archived: Bool?
      let executionMode: String?
    }
    let objectives: [Hit]
  }

  func search(owner: String, query: String, language: String) async throws -> [PaletteObjective] {
    let result: PaletteResponse = try await request(ArchiveRecordsRequest("palette-search", [
      "commodoreId": owner, "query": query, "language": language, "limit": 20
    ]), owner: owner)
    return result.objectives.compactMap { hit in
      guard Self.isID(hit.id) else { return nil }
      return PaletteObjective(id: ObjectiveTargetKey(commodoreId: owner, objectiveId: hit.id),
                              title: hit.title, done: hit.done == true, archived: hit.archived == true,
                              executionMode: hit.executionMode)
    }
  }

  private struct GlobalSettings: Decodable, Sendable {
    let archiveRetentionDays: Int?
  }

  func retention() async throws -> ArchiveRetention {
    let settings: GlobalSettings = try await request(ArchiveRecordsRequest())
    guard let days = settings.archiveRetentionDays else { return .off }
    guard (1...365).contains(days) else { throw ArchiveActionError.failed("invalid_retention") }
    return .days(days)
  }

  private struct BatchResponse: Decodable, Sendable {
    let objectiveRecords: [Record]
    let revision: Int
  }

  func restoreBatch(_ entries: [ArchiveEntryInput], revision: Int) async throws {
    let allowed = try owners()
    var expected = [String: String]()
    for entry in entries {
      guard let owner = entry.commodoreId, allowed.contains(owner), Self.isID(entry.id),
            entry.id == entry.rootObjectiveId, expected.updateValue(owner, forKey: entry.id) == nil else {
        throw ArchiveActionError.failed("invalid_target")
      }
    }
    let ids = expected.keys.sorted()
    guard let first = ids.first, revision >= 0 else { throw ArchiveActionError.failed("empty_selection") }
    let result: BatchResponse = try await request(ArchiveRecordsRequest("records/archive/restore", [
      "targetId": first, "objectiveIds": ids, "revision": revision
    ]))
    let current = try owners()
    for record in result.objectiveRecords {
      guard let owner = expected.removeValue(forKey: record.id), current.contains(owner),
            record.matches(root: record.id, owner: owner), record.restoredDormant == true else {
        throw ArchiveActionError.failed("restore_mismatch")
      }
    }
    guard expected.isEmpty, result.revision > revision else { throw ArchiveActionError.failed("restore_mismatch") }
  }

  func activeRecords() async throws -> [ArchiveSearchConversationInput] {
    let response: Records = try await request(ArchiveRecordsRequest("records"))
    let allowed = try owners()
    return response.objectiveRecords.compactMap { record in
      guard allowed.contains(record.commodoreId), record.parentObjectiveId == nil, Self.isID(record.id) else { return nil }
      let info = presentation(record.commodoreId, record.id, record.theaterId)
      return ArchiveSearchConversationInput(objectiveId: record.id, commodoreId: record.commodoreId,
                                            ownerDisplayName: info.ownerName, theaterLabel: info.theaterLabel,
                                            title: record.title, updatedAtMs: record.ts.updatedAt, face: info.face,
                                            isCluster: info.isCluster, avatarBaseId: info.avatarBaseId, avatarTone: info.avatarTone,
                                            executionMode: record.executionMode)
    }
  }

  func snapshot() async throws -> ArchiveSnapshotInput {
    let response: Snapshot = try await request(ArchiveRecordsRequest("records/archive"))
    let allowed = try owners()
    guard response.total == response.entries.count, response.revision >= 0 else { throw ArchiveActionError.failed("invalid_snapshot") }
    var seen = Set<String>()
    let entries = try response.entries.compactMap { entry -> ArchiveEntryInput? in
      let record = entry.objectiveRecord
      guard allowed.contains(record.commodoreId) else { return nil }
      guard entry.location == "archived", let at = entry.archivedAt, record.id == entry.rootObjectiveId,
            record.parentObjectiveId == nil, Self.isID(record.id), seen.insert(record.id).inserted else {
        throw ArchiveActionError.failed("invalid_entry")
      }
      let info = presentation(record.commodoreId, record.id, record.theaterId)
      return ArchiveEntryInput(targetId: record.id, rootObjectiveId: entry.rootObjectiveId,
                               commodoreId: record.commodoreId, theaterId: record.theaterId,
                               theaterLabel: info.theaterLabel, title: record.title, archivedAtMs: at,
                               location: entry.location, isCompleted: info.face == .done,
                               avatarBaseId: info.avatarBaseId, avatarTone: info.avatarTone,
                               executionMode: record.executionMode)
    }
    return ArchiveSnapshotInput(revision: response.revision, total: entries.count, entries: entries)
  }

  func finished(owner: String, activeIDs: Set<String>) async throws -> [ArchivedFinishedItemInput] {
    let response: Finished = try await request(ArchiveRecordsRequest("finished", ["commodoreId": owner]), owner: owner)
    var seen = activeIDs
    return response.objectives.compactMap { objective in
      guard let item = completion(objective, owner: owner), seen.insert(item.id).inserted else { return nil }
      return item
    }
  }

  private struct FinishedDetail: Decodable, Sendable { let objective: ObjectiveItem }

  /// A finished row is a key, not permission to display cached content or activate a session.
  func readFinishedObjective(owner: String, id: String) async throws -> ObjectiveItem {
    guard Self.isID(id), !owner.isEmpty else { throw ArchiveActionError.failed("invalid_id") }
    let response: FinishedDetail = try await request(ArchiveRecordsRequest("objective/get", ["objectiveId": id]), owner: owner)
    let item = response.objective
    guard item.id == id, item.commodoreId == owner, item.isDone, item.isArchived,
          item.recorded != false, item.removed == nil else {
      throw ArchiveActionError.failed("not_archived_completion")
    }
    // A restore elsewhere can race the content request. Check the root's current location last.
    let location: Description? = try await request(ArchiveRecordsRequest("records/\(id)/describe"), owner: owner)
    guard let location, location.location == "archived", location.archivedAt != nil,
          location.rootObjectiveId == id, location.objectiveRecord.matches(root: id, owner: owner),
          item.theaterId.isEmpty || item.theaterId == location.objectiveRecord.theaterId else {
      throw ArchiveActionError.failed("archive_location_changed")
    }
    return item
  }

  func archiveStandalone(owner: String, id: String) async throws {
    guard Self.isID(id) else { throw ArchiveActionError.failed("invalid_id") }
    let call = try ArchiveRecordsRequest("objective/archive", ["objectiveId": id, "restorable": true])
    let response: ObjectiveResponse = try await request(call, owner: owner)
    guard response.deleted == false, response.objective.id == id, response.objective.isArchived(by: owner) else {
      throw ArchiveActionError.failed("archive_mismatch")
    }
  }

  func archiveRoot(owner: String, id: String) async throws -> String {
    guard Self.isID(id) else { throw ArchiveActionError.failed("invalid_id") }
    let location: Description? = try await request(ArchiveRecordsRequest("records/\(id)/describe"), owner: owner)
    guard let location, location.location == "active", location.rootObjectiveId == id,
          location.objectiveRecord.matches(root: id, owner: owner) else { throw ArchiveActionError.failed("not_active_root") }
    let receipt: Receipt = try await request(ArchiveRecordsRequest("records/\(id)/archive", [:]), owner: owner)
    guard receipt.targetId == id, receipt.rootObjectiveId == id, receipt.objectiveIds == [id],
          Self.isID(receipt.archiveId) else { throw ArchiveActionError.receiptMismatch }
    return receipt.archiveId
  }

  func restore(_ selection: ArchiveRestoreRequest) async throws -> ArchiveRestoreOutcome {
    guard let owner = selection.commodoreId, Self.isID(selection.targetId), Self.isID(selection.rootObjectiveId) else {
      throw ArchiveActionError.failed("invalid_target")
    }
    let call = try ArchiveRecordsRequest("records/\(selection.targetId)/access", ["intent": ArchiveRestoreRequest.ensureActiveIntent])
    return try await access(call, owner: owner, target: selection.targetId, root: selection.rootObjectiveId)
  }

  func undo(owner: String, target: String, archiveId: String) async throws {
    guard Self.isID(target), Self.isID(archiveId) else { throw ArchiveActionError.receiptMismatch }
    let call = try ArchiveRecordsRequest("records/archive/undo", ["targetId": target, "archiveId": archiveId])
    _ = try await access(call, owner: owner, target: target, root: target)
  }

  private func access(_ call: ArchiveRecordsRequest, owner: String, target: String, root: String) async throws -> ArchiveRestoreOutcome {
    let result: Access = try await request(call, owner: owner)
    guard result.targetId == target, result.rootObjectiveId == root, result.objectiveRecords.count == 1,
          let record = result.objectiveRecords.first, record.matches(root: root, owner: owner),
          result.restoredIds.isEmpty || result.restoredIds == [root] else {
      throw ArchiveActionError.failed("restore_mismatch")
    }
    return ArchiveRestoreOutcome(targetId: target, rootObjectiveId: root, restoredIds: result.restoredIds)
  }

  /// Read-only list of archived root objective `(id, title)` pairs owned by `commodoreId`
  /// so log/conversation OpenUI links can recognize archived objectives without restoring them.
  static func archivedReferences(
    session: ConsoleSessionHandle,
    commodoreId: String
  ) async -> [(id: String, title: String)] {
    guard session.isValid, session.accessGrade == .full, !commodoreId.isEmpty else { return [] }
    guard let call = try? ArchiveRecordsRequest("records/archive"),
          let response = try? await session.archiveRecords(call),
          response.status == 200,
          let snapshot = try? JSONDecoder().decode(Snapshot.self, from: response.body) else {
      return []
    }
    guard session.isValid else { return [] }
    var seen = Set<String>()
    return snapshot.entries.compactMap { entry in
      let record = entry.objectiveRecord
      guard entry.location == "archived",
            record.matches(root: entry.rootObjectiveId, owner: commodoreId),
            Self.isID(record.id),
            seen.insert(record.id).inserted else {
        return nil
      }
      return (id: record.id, title: record.title)
    }
  }
}
