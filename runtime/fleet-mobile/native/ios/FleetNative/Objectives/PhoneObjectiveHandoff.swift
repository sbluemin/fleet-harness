import Foundation

struct PhoneObjectiveHandoff: Equatable, Sendable {
  let handoffId: String
  let target: ObjectiveTargetKey
  let commodoreName: String
  let objectiveTitle: String
  let sentAt: Int
}

enum PhoneObjectiveHandoffFrame: Equatable, Sendable {
  case ignore
  case reject
  case apply(PhoneObjectiveHandoff)

  init(_ root: [String: Any]) {
    guard root["event"] as? String == "objectives:phone-handoff" else { self = .ignore; return }
    guard root.count == 2, let data = root["data"] as? [String: Any],
          let version = Self.positiveInteger(data["v"]) else { self = .reject; return }
    guard version == 1 else { self = .ignore; return }
    guard data.count == 7,
          let handoffId = Self.identifier(data["handoffId"]),
          let owner = Self.identifier(data["commodoreId"]),
          let objective = Self.identifier(data["objectiveId"]),
          let name = Self.label(data["commodoreName"], limit: 80),
          let title = Self.label(data["objectiveTitle"], limit: 200),
          let sentAt = Self.positiveInteger(data["sentAt"]) else { self = .reject; return }
    self = .apply(PhoneObjectiveHandoff(
      handoffId: handoffId, target: ObjectiveTargetKey(commodoreId: owner, objectiveId: objective),
      commodoreName: name, objectiveTitle: title, sentAt: sentAt
    ))
  }

  private static func positiveInteger(_ raw: Any?) -> Int? {
    guard let number = raw as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
          let value = Int(exactly: number.doubleValue),
          (1...9_007_199_254_740_991).contains(value) else { return nil }
    return value
  }

  private static func identifier(_ raw: Any?) -> String? {
    guard let id = raw as? String, id.utf8.count <= 128,
          id.range(of: #"\A[A-Za-z0-9._:-]+\z"#, options: .regularExpression) != nil else { return nil }
    return id
  }

  private static func label(_ raw: Any?, limit: Int) -> String? {
    guard let text = raw as? String, (1...limit).contains(text.utf16.count),
          !text.unicodeScalars.contains(where: { $0.value < 32 || (127...159).contains($0.value) }),
          text.unicodeScalars.contains(where: { !$0.properties.isWhitespace && $0.value != 0xFEFF })
    else { return nil }
    return text
  }
}
