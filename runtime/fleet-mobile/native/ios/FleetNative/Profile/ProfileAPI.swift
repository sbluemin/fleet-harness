import Foundation

@MainActor
struct ProfileAPI {
  let session: ConsoleSessionHandle

  func loadState(commodoreId: String, language: String) async throws -> ProfileCommodoreView {
    let data = try await post(.commodoreState, payload: [
      "commodoreId": commodoreId,
      "language": language,
    ])
    return try ProfileJSONParser.parseCommodoreView(from: data)
  }

  func loadCommodoreList() async throws -> [ProfileCommodoreListItem] {
    let data = try await post(.commodoreList, payload: [:])
    return try ProfileJSONParser.parseCommodoreList(from: data)
  }

  func loadModelRoster(target: String) async throws -> [ProfileModelGroup] {
    let response = try await session.readModelRoster(target: target)
    try ensureOK(response)
    return try ProfileJSONParser.parseModelRoster(from: response.body)
  }

  /// Scores, thresholds and the routing pool behind the model recommendations. The quota only refines them.
  func loadModelGuide(roster: [ProfileModelGroup]) async throws -> ProfileModelGuide {
    async let quotaTask = try? session.readQuotaSummary()
    let settings = try await session.readAgentSettings()
    let quota = await quotaTask
    return ProfileModelGuide(
      settings: try SettingsConsoleExtrasCodec.decodeAgentSettings(status: settings.status, body: settings.body),
      quota: quota.flatMap { try? SettingsConsoleExtrasCodec.decodeQuotaSummary(status: $0.status, body: $0.body) },
      roster: roster
    )
  }

  func clearTranscript(commodoreId: String) async throws -> ProfileCommodoreView {
    let data = try await post(.commodoreClear, payload: ["commodoreId": commodoreId, "confirm": true])
    let updated = try ProfileJSONParser.parseCommodoreView(from: data)
    session.reportRosterEvent(.cleared, commodoreId: commodoreId)
    return updated
  }

  func updateAlias(commodoreId: String, alias: String?, language: String) async throws -> ProfileCommodoreView {
    let normalized = alias?.trimmingCharacters(in: .whitespacesAndNewlines)
    let value: Any = (normalized?.isEmpty == false) ? normalized! : NSNull()
    let data = try await post(.commodoreAlias, payload: [
      "commodoreId": commodoreId,
      "alias": value,
      "language": language,
    ])
    let updated = try ProfileJSONParser.parseCommodoreView(from: data)
    session.reportRosterEvent(.changed, commodoreId: commodoreId)
    return updated
  }

  func updateDescription(commodoreId: String, text: String, language: String) async throws -> ProfileCommodoreView {
    let data = try await post(.commodoreDescription, payload: [
      "commodoreId": commodoreId,
      "text": text,
      "language": language,
    ])
    return try ProfileJSONParser.parseCommodoreView(from: data)
  }

  func updateCoordinates(
    commodoreId: String,
    model: String?,
    effort: String?,
    speed: String?,
    language: String
  ) async throws -> ProfileCommodoreView {
    var payload: [String: Any] = [
      "commodoreId": commodoreId,
      "language": language,
    ]
    if let model, let effort {
      payload["model"] = model
      payload["effort"] = effort
      if let speed {
        payload["speed"] = speed
      }
    } else {
      payload["model"] = NSNull()
      payload["effort"] = NSNull()
    }
    let data = try await post(.commodoreCoordinates, payload: payload)
    return try ProfileJSONParser.parseCommodoreView(from: data)
  }

  func updateCommander(
    commodoreId: String,
    model: String?,
    effort: String?,
    speed: String?,
    language: String
  ) async throws -> ProfileCommodoreView {
    var payload: [String: Any] = [
      "commodoreId": commodoreId,
      "language": language,
    ]
    if let model {
      payload["model"] = model
      if let effort, !effort.isEmpty {
        payload["effort"] = effort
      }
      if let speed, !speed.isEmpty {
        payload["speed"] = speed
      }
    } else {
      payload["model"] = NSNull()
    }
    let data = try await post(.commodoreCommander, payload: payload)
    return try ProfileJSONParser.parseCommodoreView(from: data)
  }

  func listFolders(path: String?) async throws -> ProfileFolderListing {
    let data = try await post(.theaterFolderListings, payload: [
      "path": path ?? NSNull(),
    ])
    return try ProfileJSONParser.parseFolderListing(from: data)
  }

  func linkTheater(commodoreId: String, path: String, claudeTrustConsent: Bool) async throws -> ProfileCommodoreListItem {
    let grantData = try await post(.theaterFolderGrants, payload: [
      "path": path,
    ])
    let grantId = try ProfileJSONParser.parseFolderGrantId(from: grantData)
    let addData = try await post(.commodoreTheatersAdd, payload: [
      "commodoreId": commodoreId,
      "folderGrantId": grantId,
      "claudeTrustConsent": claudeTrustConsent,
    ])
    let updated = try ProfileJSONParser.parseCommodoreTheaterResponse(from: addData)
    session.reportRosterEvent(.changed, commodoreId: commodoreId)
    return updated
  }

  func removeTheater(commodoreId: String, theaterId: String) async throws -> ProfileCommodoreListItem {
    let data = try await post(.commodoreTheatersRemove, payload: [
      "commodoreId": commodoreId,
      "theaterId": theaterId,
    ])
    let updated = try ProfileJSONParser.parseCommodoreTheaterResponse(from: data)
    session.reportRosterEvent(.changed, commodoreId: commodoreId)
    return updated
  }

  func previewDelete(commodoreId: String, language: String) async throws -> ProfileDeletePreview {
    let data = try await post(.commodoreDeletePreview, payload: [
      "commodoreId": commodoreId,
      "language": language,
    ])
    return try ProfileJSONParser.parseDeletePreview(from: data)
  }

  func deleteCommodore(commodoreId: String, alias: String, language: String) async throws -> ProfileDeleteResult {
    let data = try await post(.commodoreDelete, payload: [
      "commodoreId": commodoreId,
      "language": language,
      "alias": alias,
      "confirm": true,
    ])
    let result = try ProfileJSONParser.parseDeleteResult(from: data)
    session.reportRosterEvent(.removed, commodoreId: commodoreId)
    return result
  }

  func reportRemoved(commodoreId: String) {
    session.reportRosterEvent(.removed, commodoreId: commodoreId)
  }

  private func post(_ route: ConsoleRoute, payload: [String: Any]) async throws -> Data {
    let body = try JSONSerialization.data(withJSONObject: payload, options: [])
    let response = try await session.post(route, body: body)
    try ensureOK(response)
    return response.body
  }

  private func ensureOK(_ response: ConsoleJSONResponse) throws {
    guard (200..<300).contains(response.status) else {
      throw ProfileAPIError.httpError(
        status: response.status,
        code: ProfileJSONParser.parseErrorCode(from: response.body)
      )
    }
  }
}
