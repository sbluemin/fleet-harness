import Foundation

struct CommodoreTheaterSummary: Decodable, Equatable, Sendable, Identifiable {
  let theaterId: String
  let label: String
  let status: String

  var id: String { theaterId }
}

struct CommodoreLastMessage: Decodable, Equatable, Sendable {
  let at: Double
  let text: String
  let from: String
}

struct CommodoreRunStatus: Decodable, Equatable, Sendable {
  let phase: String
  let step: String?
  let reason: String?
  let nextWakeAt: Double?
}

struct CommodoreSummary: Decodable, Equatable, Sendable, Identifiable {
  let commodoreId: String
  let alias: String?
  let label: String
  let theaters: [CommodoreTheaterSummary]
  let active: Bool
  let run: CommodoreRunStatus
  let last: CommodoreLastMessage?

  var id: String { commodoreId }

  var displayName: String {
    let trimmedLabel = label.trimmingCharacters(in: .whitespacesAndNewlines)
    if !trimmedLabel.isEmpty {
      return trimmedLabel
    }
    if let alias = alias?.trimmingCharacters(in: .whitespacesAndNewlines), !alias.isEmpty {
      return alias
    }
    return commodoreId
  }

  enum StatusTone: Equatable, Sendable {
    case active
    case working
    case warning
    case error
    case inactive
  }

  var statusDisplay: (text: String, tone: StatusTone) {
    switch run.phase {
    case "turn":
      return ("판단 중", .working)
    case "error":
      return ("오류", .error)
    case "retrying":
      if let nextWakeAt = run.nextWakeAt {
        let date = Date(timeIntervalSince1970: nextWakeAt / 1000.0)
        return ("\(Self.timeFormatter.string(from: date)) 재시도", .warning)
      }
      return ("재시도 대기", .warning)
    case "idle":
      return ("대기", active ? .active : .inactive)
    case "off":
      return ("꺼짐", .inactive)
    default:
      return active ? ("대기", .active) : ("꺼짐", .inactive)
    }
  }

  var availableTheaterCount: Int {
    theaters.filter { $0.status == "available" }.count
  }

  func clearingLast() -> CommodoreSummary {
    guard last != nil else { return self }
    return CommodoreSummary(
      commodoreId: commodoreId,
      alias: alias,
      label: label,
      theaters: theaters,
      active: active,
      run: run,
      last: nil
    )
  }

  private static let timeFormatter: DateFormatter = {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "ko_KR")
    formatter.dateFormat = "HH:mm"
    return formatter
  }()
}

struct CommodoreListResponse: Decodable, Equatable, Sendable {
  let commodores: [CommodoreSummary]
  let order: [String]?

  var orderedCommodores: [CommodoreSummary] {
    guard let order, !order.isEmpty else { return commodores }
    var rank: [String: Int] = [:]
    for (idx, id) in order.enumerated() where rank[id] == nil {
      rank[id] = idx
    }
    return commodores.enumerated().sorted { lhs, rhs in
      let lRank = rank[lhs.element.commodoreId] ?? Int.max
      let rRank = rank[rhs.element.commodoreId] ?? Int.max
      if lRank != rRank { return lRank < rRank }
      return lhs.offset < rhs.offset
    }.map(\.element)
  }
}

enum ConsoleAccessGrade: String, Equatable, Sendable {
  case full
  case monitoring

  var koreanLabel: String {
    switch self {
    case .full: return "전체 제어"
    case .monitoring: return "모니터링"
    }
  }
}
