import Foundation

enum CommodoreRoutineSchedule: Equatable, Sendable {
  case daily(time: String, days: [Int])
  case every(minutes: Int)
  case once(atMs: Int64)
}

struct CommodoreRoutine: Identifiable, Equatable, Sendable {
  let id: String
  let name: String
  let task: String
  let schedule: CommodoreRoutineSchedule
  let enabled: Bool
  let pausedBy: String?
  let createdAtMs: Int64
  let updatedAtMs: Int64
  let lastRunAtMs: Int64?
}

struct CommodoreRoutinesSnapshot: Equatable, Sendable {
  let commodoreId: String
  let routines: [CommodoreRoutine]
  let routineTimeZone: String?
  let routineNextRuns: [String: Int64]
  let active: Bool
  let stateLanguage: String?

  var enabledCount: Int {
    routines.filter(\.enabled).count
  }

  func nextRunAtMs(for routineId: String) -> Int64? {
    routineNextRuns[routineId]
  }
}

enum RoutinesWireError: Error, Equatable, Sendable {
  case invalidPayload
  case serverError(status: Int, code: String?)
  case accessDenied
  case sessionInvalid
}

enum RoutinesWire {
  static func decodeSnapshot(from data: Data, fallbackCommodoreId: String) throws -> CommodoreRoutinesSnapshot {
    guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      throw RoutinesWireError.invalidPayload
    }
    let commodoreId = (root["commodoreId"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? fallbackCommodoreId
    let active = (root["active"] as? Bool) ?? true
    let state = root["state"] as? [String: Any] ?? [:]
    let stateLanguage = state["language"] as? String
    let rawRoutines = state["routines"] as? [[String: Any]] ?? []
    let routines = rawRoutines.compactMap(decodeRoutine)

    let run = root["run"] as? [String: Any] ?? [:]
    let routineTimeZone = (run["routineTimeZone"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
    let normalizedTimeZone = (routineTimeZone?.isEmpty == false) ? routineTimeZone : nil

    var nextRuns: [String: Int64] = [:]
    if let rawNextRuns = run["routineNextRuns"] as? [String: Any] {
      for (key, value) in rawNextRuns {
        if let ms = int64Value(value) {
          nextRuns[key] = ms
        }
      }
    }

    return CommodoreRoutinesSnapshot(
      commodoreId: commodoreId,
      routines: routines,
      routineTimeZone: normalizedTimeZone,
      routineNextRuns: nextRuns,
      active: active,
      stateLanguage: stateLanguage
    )
  }

  static func decodeErrorCode(from data: Data) -> String? {
    guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      return nil
    }
    if let code = object["error"] as? String, !code.isEmpty {
      return code
    }
    if let code = object["code"] as? String, !code.isEmpty {
      return code
    }
    return nil
  }

  private static func decodeRoutine(_ object: [String: Any]) -> CommodoreRoutine? {
    guard let id = object["id"] as? String, !id.isEmpty,
          let name = object["name"] as? String,
          let task = object["task"] as? String,
          let scheduleObject = object["schedule"] as? [String: Any],
          let schedule = decodeSchedule(scheduleObject) else {
      return nil
    }
    let enabled = (object["enabled"] as? Bool) ?? false
    let pausedBy = object["pausedBy"] as? String
    let createdAtMs = int64Value(object["createdAt"]) ?? 0
    let updatedAtMs = int64Value(object["updatedAt"]) ?? createdAtMs
    let lastRunAtMs = int64Value(object["lastRunAt"])
    return CommodoreRoutine(
      id: id,
      name: name,
      task: task,
      schedule: schedule,
      enabled: enabled,
      pausedBy: pausedBy,
      createdAtMs: createdAtMs,
      updatedAtMs: updatedAtMs,
      lastRunAtMs: lastRunAtMs
    )
  }

  private static func decodeSchedule(_ object: [String: Any]) -> CommodoreRoutineSchedule? {
    guard let kind = object["kind"] as? String else { return nil }
    switch kind {
    case "daily":
      guard let time = object["time"] as? String,
            let rawDays = object["days"] as? [Any] else { return nil }
      let days = rawDays.compactMap(intValue).filter { (0...6).contains($0) }
      return .daily(time: time, days: days)
    case "every":
      guard let minutes = intValue(object["minutes"]), minutes > 0 else { return nil }
      return .every(minutes: minutes)
    case "once":
      guard let atMs = int64Value(object["at"]) else { return nil }
      return .once(atMs: atMs)
    default:
      return nil
    }
  }

  private static func intValue(_ raw: Any?) -> Int? {
    if let value = raw as? Int { return value }
    if let number = raw as? NSNumber { return number.intValue }
    return nil
  }

  private static func int64Value(_ raw: Any?) -> Int64? {
    if let value = raw as? Int64 { return value }
    if let value = raw as? Int { return Int64(value) }
    if let number = raw as? NSNumber { return number.int64Value }
    return nil
  }
}

struct RoutinesStrings: Sendable, Equatable {
  let isKorean: Bool

  static var current: RoutinesStrings {
    let locale = Locale.preferredLanguages.first
      ?? Bundle.main.preferredLocalizations.first
      ?? Bundle.main.developmentLocalization
      ?? "ko"
    return RoutinesStrings(isKorean: locale.lowercased().hasPrefix("ko"))
  }

  var locale: Locale {
    Locale(identifier: isKorean ? "ko_KR" : "en_US")
  }

  var title: String { isKorean ? "루틴" : "Routines" }
  var loading: String { isKorean ? "불러오는 중…" : "Loading…" }
  var retry: String { isKorean ? "다시 시도" : "Retry" }
  var close: String { isKorean ? "닫기" : "Close" }
  var emptyTitle: String {
    isKorean
      ? "등록된 루틴이 없어요. 사령관에게 반복하거나 한 번 할 일을 요청해 주세요."
      : "No routines yet. Ask the Commodore to schedule recurring or one-time work."
  }
  var emptyExample: String {
    isKorean
      ? "예: “평일 아침 9시에 보드를 점검해 줘”"
      : "For example: “Check the board at 9 a.m. on weekdays.”"
  }
  var daily: String { isKorean ? "매일" : "Daily" }
  var weekdays: String { isKorean ? "평일" : "Weekdays" }
  var turnOn: String { isKorean ? "켜기" : "Turn on" }
  var turnOff: String { isKorean ? "끄기" : "Turn off" }
  var runNow: String { isKorean ? "즉시 실행" : "Run now" }
  var ranNow: String {
    isKorean
      ? "사령관에게 이 루틴을 지금 실행하도록 요청했어요."
      : "Asked the Commodore to run this routine now."
  }
  var remove: String { isKorean ? "삭제" : "Remove" }
  var confirmRemove: String { isKorean ? "한 번 더 눌러 삭제" : "Press again to remove" }
  var removed: String {
    isKorean
      ? "루틴을 지웠어요. 사령관은 다음 턴에 알게 돼요."
      : "Routine removed. The Commodore will learn about it next turn."
  }
  var paused: String {
    isKorean
      ? "루틴을 껐어요. 이 루틴으로는 깨어나지 않아요."
      : "Routine turned off. It will not wake the Commodore."
  }
  var enabled: String {
    isKorean
      ? "루틴을 켰어요. 다음 일정부터 깨어나요."
      : "Routine turned on. It will wake the Commodore on its next schedule."
  }
  var taskLabel: String { isKorean ? "할 일" : "Task" }
  var scheduleLabel: String { isKorean ? "일정" : "Schedule" }
  var timeZoneLabel: String { isKorean ? "시간대" : "Time zone" }
  var nextRunLabel: String { isKorean ? "다음 실행" : "Next run" }
  var lastRunLabel: String { isKorean ? "마지막 실행" : "Last run" }
  var offLabel: String { isKorean ? "꺼져 있어 실행하지 않아요" : "Off" }
  var offBadge: String { isKorean ? "꺼짐" : "Off" }
  var accessDenied: String {
    isKorean ? "이 세션에서는 루틴을 관리할 수 없어요." : "This session cannot manage routines."
  }
  var commodoreInactive: String {
    isKorean ? "사령관이 비활성 상태라 지금 실행할 수 없어요." : "The Commodore is inactive and cannot run this routine now."
  }

  func countSummary(enabled: Int, total: Int) -> String {
    isKorean ? "\(total)개 중 \(enabled)개 켜짐" : "\(enabled) of \(total) enabled"
  }

  func everyHours(_ n: Int) -> String {
    isKorean ? "\(n)시간마다" : "Every \(n) hours"
  }

  func everyMinutes(_ n: Int) -> String {
    isKorean ? "\(n)분마다" : "Every \(n) minutes"
  }

  func around(_ time: String) -> String {
    isKorean ? "\(time)경" : "Around \(time)"
  }

  func dailyAt(days: String, time: String) -> String {
    isKorean ? "\(days) \(time)경" : "\(days) around \(time)"
  }

  func runNowPrompt(routine: CommodoreRoutine) -> String {
    if isKorean {
      return "루틴 \"\(routine.name)\" 작업을 지금 즉시 실행해 주세요:\n\(routine.task)"
    }
    return "Please run routine \"\(routine.name)\" right now:\n\(routine.task)"
  }

  func failed(_ detail: String) -> String {
    isKorean ? "요청을 처리하지 못했어요 (\(detail))." : "Request failed (\(detail))."
  }
}

enum RoutinesFormatter {
  static func scheduleWord(
    _ routine: CommodoreRoutine,
    strings: RoutinesStrings,
    timeZoneIdentifier: String?
  ) -> String {
    let locale = strings.locale
    let tz = resolvedTimeZone(timeZoneIdentifier)

    switch routine.schedule {
    case .every(let minutes):
      if minutes >= 60 && minutes % 60 == 0 {
        return strings.everyHours(minutes / 60)
      }
      return strings.everyMinutes(minutes)

    case .once(let atMs):
      let formatter = DateFormatter()
      formatter.locale = locale
      formatter.timeZone = tz
      formatter.setLocalizedDateFormatFromTemplate("MMMdjmm")
      let date = Date(timeIntervalSince1970: TimeInterval(atMs) / 1000.0)
      return strings.around(formatter.string(from: date))

    case .daily(let time, let rawDays):
      let timeText = formatDailyTime(time, locale: locale)
      let days = Array(Set(rawDays.filter { (0...6).contains($0) })).sorted()
      let dayLabel: String
      if days.count == 7 {
        dayLabel = strings.daily
      } else if days == [1, 2, 3, 4, 5] {
        dayLabel = strings.weekdays
      } else {
        dayLabel = days.map { shortWeekday(jsDayIndex: $0, locale: locale) }.joined(separator: " · ")
      }
      return strings.dailyAt(days: dayLabel, time: timeText)
    }
  }

  static func timeWord(
    _ epochMs: Int64?,
    strings: RoutinesStrings,
    timeZoneIdentifier: String?
  ) -> String {
    guard let epochMs else { return "—" }
    let formatter = DateFormatter()
    formatter.locale = strings.locale
    formatter.timeZone = resolvedTimeZone(timeZoneIdentifier)
    formatter.dateStyle = .medium
    formatter.timeStyle = .short
    return formatter.string(from: Date(timeIntervalSince1970: TimeInterval(epochMs) / 1000.0))
  }

  private static func resolvedTimeZone(_ identifier: String?) -> TimeZone {
    if let identifier, !identifier.isEmpty, let tz = TimeZone(identifier: identifier) {
      return tz
    }
    return .current
  }

  private static func formatDailyTime(_ hhmm: String, locale: Locale) -> String {
    let parts = hhmm.split(separator: ":")
    guard parts.count == 2,
          let hour = Int(parts[0]),
          let minute = Int(parts[1]),
          (0...23).contains(hour),
          (0...59).contains(minute) else {
      return hhmm
    }
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(secondsFromGMT: 0) ?? .current
    var components = DateComponents()
    components.year = 2024
    components.month = 1
    components.day = 7
    components.hour = hour
    components.minute = minute
    guard let date = calendar.date(from: components) else { return hhmm }
    let formatter = DateFormatter()
    formatter.locale = locale
    formatter.timeZone = calendar.timeZone
    formatter.dateStyle = .none
    formatter.timeStyle = .short
    return formatter.string(from: date)
  }

  private static func shortWeekday(jsDayIndex: Int, locale: Locale) -> String {
    let formatter = DateFormatter()
    formatter.locale = locale
    if let symbols = formatter.shortWeekdaySymbols, jsDayIndex >= 0, jsDayIndex < symbols.count {
      return symbols[jsDayIndex]
    }
    return "\(jsDayIndex)"
  }
}
