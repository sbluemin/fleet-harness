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
  /// The Commodore's own latest words, which `last` is not when the person spoke last.
  var lastResponse: CommodoreLastMessage? = nil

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
    let ko = FleetAppLanguage.isKorean
    let idle = ko ? "대기" : "Idle"
    let off = ko ? "꺼짐" : "Off"
    switch run.phase {
    case "turn":
      return (ko ? "판단 중" : "Thinking", .working)
    case "error":
      return (ko ? "오류" : "Error", .error)
    case "retrying":
      if let nextWakeAt = run.nextWakeAt {
        let date = Date(timeIntervalSince1970: nextWakeAt / 1000.0)
        let time = Self.timeFormatter.string(from: date)
        return (ko ? "\(time) 재시도" : "Retry at \(time)", .warning)
      }
      return (ko ? "재시도 대기" : "Awaiting retry", .warning)
    case "idle":
      return (idle, active ? .active : .inactive)
    case "off":
      return (off, .inactive)
    default:
      return active ? (idle, .active) : (off, .inactive)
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
  /// Absent on servers without sections.
  var sidebarLayout: CommodoreSidebarLayout? = nil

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
