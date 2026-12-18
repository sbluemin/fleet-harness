import SwiftUI

// Commodore detail → "Log" (6272638ac `CommodoreMobileLog` + `commodoreChatEntries`). The conversation shows only
// the exchange; the log is the turn ledger: why the Commodore woke, what it said, which tools it ran, how each turn
// ended, errors with their retry time, session changes and compaction. Oldest on top, newest at the bottom.
// It reads the same `POST /commodore/transcript` pages as the conversation without mounting that conversation's
// scope a second time; the host wraps this view with the composer.

// MARK: - Row value

/// Value of the detail screen's log row (6272638ac `logValue`): working, error, retry time, then handled count.
func commodoreLogValue(run: ProfileRunStatus?, isKorean: Bool) -> String? {
  guard let run else { return nil }
  switch run.phase {
  case "turn":
    return isKorean ? "판단 중" : "working"
  case "error":
    return isKorean ? "오류" : "error"
  case "retrying" where run.nextWakeAt != nil:
    let time = CommodoreLogFormat.clock(run.nextWakeAt ?? 0)
    return isKorean ? "\(time) 재시도" : "retry \(time)"
  default:
    guard run.actions > 0 else { return nil }
    return isKorean ? "처리 \(run.actions)" : "handled \(run.actions)"
  }
}

enum CommodoreLogFormat {
  private static let formatter: DateFormatter = {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.dateFormat = "HH:mm"
    return formatter
  }()

  static func clock(_ ms: Double) -> String {
    formatter.string(from: Date(timeIntervalSince1970: ms / 1000))
  }

  static func duration(_ ms: Double, isKorean: Bool) -> String {
    let total = max(0, Int((ms / 1000).rounded()))
    let minutes = total / 60, seconds = total % 60
    if minutes == 0 { return isKorean ? "\(seconds)초" : "\(seconds)s" }
    if seconds == 0 { return isKorean ? "\(minutes)분" : "\(minutes)m" }
    return isKorean ? "\(minutes)분 \(seconds)초" : "\(minutes)m \(seconds)s"
  }

  static func tokens(_ value: Int) -> String {
    if value < 1_000 { return String(value) }
    if value >= 1_000_000 {
      let millions = Double(value) / 1_000_000
      let text = millions < 10 ? String(format: "%.1f", millions) : String(Int(millions.rounded()))
      return (text.hasSuffix(".0") ? String(text.dropLast(2)) : text) + "M"
    }
    let thousands = Double(value) / 1_000
    let text = thousands < 10 ? String(format: "%.1f", thousands) : String(Int(thousands.rounded()))
    return (text.hasSuffix(".0") ? String(text.dropLast(2)) : text) + "k"
  }
}

// MARK: - Wire

/// The transcript fields the ledger needs. `ConversationTranscriptEntry` keeps only the conversation's subset.
struct CommodoreLogEntry: Decodable, Equatable, Sendable {
  struct Peer: Decodable, Equatable, Sendable { let alias: String }
  struct AskLine: Decodable, Equatable, Sendable { let text: String; let options: [String]? }
  struct Answer: Decodable, Equatable, Sendable { let selected: [String]?; let text: String? }
  struct Titled: Decodable, Equatable, Sendable { let title: String }

  let seq: Int
  let at: Double
  let kind: String
  let text: String?
  let name: String?
  let summary: String?
  let action: String?
  let title: String?
  let ok: Bool?
  let outcome: String?
  let error: String?
  let detail: String?
  let code: String?
  let retryAt: Double?
  let reasons: [String]?
  let event: String?
  let reason: String?
  let model: String?
  let to: Peer?
  let from: Peer?
  let preTokens: Int?
  let postTokens: Int?
  let seqs: [Int]?
  let questions: [AskLine]?
  let answers: [Answer]?
  let objective: Titled?

  init(seq: Int, at: Double, kind: String, text: String? = nil, name: String? = nil, summary: String? = nil,
       action: String? = nil, title: String? = nil, ok: Bool? = nil, outcome: String? = nil, error: String? = nil,
       detail: String? = nil, code: String? = nil, retryAt: Double? = nil, reasons: [String]? = nil,
       event: String? = nil, reason: String? = nil, model: String? = nil, to: Peer? = nil, from: Peer? = nil,
       preTokens: Int? = nil, postTokens: Int? = nil, seqs: [Int]? = nil, questions: [AskLine]? = nil,
       answers: [Answer]? = nil, objective: Titled? = nil) {
    self.seq = seq; self.at = at; self.kind = kind; self.text = text; self.name = name; self.summary = summary
    self.action = action; self.title = title; self.ok = ok; self.outcome = outcome; self.error = error
    self.detail = detail; self.code = code; self.retryAt = retryAt; self.reasons = reasons; self.event = event
    self.reason = reason; self.model = model; self.to = to; self.from = from; self.preTokens = preTokens
    self.postTokens = postTokens; self.seqs = seqs; self.questions = questions; self.answers = answers
    self.objective = objective
  }

  private enum CodingKeys: String, CodingKey {
    case seq, at, kind, text, name, summary, action, title, ok, outcome, error, detail, code, retryAt, reasons
    case event, reason, model, to, from, preTokens, postTokens, seqs, questions, answers, objective
  }

  /// One malformed optional field must not hide the whole page, so everything but the envelope is lenient.
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    seq = try c.decode(Int.self, forKey: .seq)
    at = try c.decode(Double.self, forKey: .at)
    kind = try c.decode(String.self, forKey: .kind)
    text = try? c.decodeIfPresent(String.self, forKey: .text)
    name = try? c.decodeIfPresent(String.self, forKey: .name)
    summary = try? c.decodeIfPresent(String.self, forKey: .summary)
    action = try? c.decodeIfPresent(String.self, forKey: .action)
    title = try? c.decodeIfPresent(String.self, forKey: .title)
    ok = try? c.decodeIfPresent(Bool.self, forKey: .ok)
    outcome = try? c.decodeIfPresent(String.self, forKey: .outcome)
    error = try? c.decodeIfPresent(String.self, forKey: .error)
    detail = try? c.decodeIfPresent(String.self, forKey: .detail)
    code = try? c.decodeIfPresent(String.self, forKey: .code)
    retryAt = try? c.decodeIfPresent(Double.self, forKey: .retryAt)
    reasons = try? c.decodeIfPresent([String].self, forKey: .reasons)
    event = try? c.decodeIfPresent(String.self, forKey: .event)
    reason = try? c.decodeIfPresent(String.self, forKey: .reason)
    model = try? c.decodeIfPresent(String.self, forKey: .model)
    to = try? c.decodeIfPresent(Peer.self, forKey: .to)
    from = try? c.decodeIfPresent(Peer.self, forKey: .from)
    preTokens = try? c.decodeIfPresent(Int.self, forKey: .preTokens)
    postTokens = try? c.decodeIfPresent(Int.self, forKey: .postTokens)
    seqs = try? c.decodeIfPresent([Int].self, forKey: .seqs)
    questions = try? c.decodeIfPresent([AskLine].self, forKey: .questions)
    answers = try? c.decodeIfPresent([Answer].self, forKey: .answers)
    objective = try? c.decodeIfPresent(Titled.self, forKey: .objective)
  }
}

struct CommodoreLogPage: Decodable, Sendable {
  let commodoreId: String
  let entries: [CommodoreLogEntry]
  let hasMore: Bool
  let clearedThrough: Int?
}

// MARK: - Projection

struct CommodoreLogLine: Equatable, Identifiable {
  enum Kind: Equatable {
    /// A turn opened: why the Commodore woke.
    case wake(reasons: String)
    case human(text: String, undelivered: Bool)
    case peer(from: String, text: String)
    case commodore(text: String)
    case tool(name: String, detail: String, ok: Bool?)
    /// A turn closed. `outcome` is `ok`, `error` or `cancelled`.
    case turnEnd(outcome: String, durationMs: Double?)
    case note(text: String, warning: Bool)
  }

  let id: String
  let at: Double
  let kind: Kind
}

enum CommodoreLogProjector {
  static func project(_ entries: [CommodoreLogEntry], isKorean ko: Bool) -> [CommodoreLogLine] {
    var lines: [CommodoreLogLine] = []
    var turnAt: Double?
    let undelivered = Set(entries.filter { $0.kind == "undelivered" || $0.kind == "skipped" }.flatMap { $0.seqs ?? [] })
    func push(_ entry: CommodoreLogEntry, _ suffix: String = "", _ kind: CommodoreLogLine.Kind) {
      lines.append(CommodoreLogLine(id: "\(entry.seq)\(suffix)", at: entry.at, kind: kind))
    }
    func end(_ entry: CommodoreLogEntry, _ outcome: String) {
      guard let start = turnAt else { return }
      push(entry, ":end", .turnEnd(outcome: outcome, durationMs: max(0, entry.at - start)))
      turnAt = nil
    }
    // A page can start inside a turn; its first content opens that turn so the result can close it.
    func resume(_ entry: CommodoreLogEntry) { if turnAt == nil { turnAt = entry.at } }

    for entry in entries.sorted(by: { $0.seq < $1.seq }) {
      switch entry.kind {
      case "wake":
        if turnAt != nil { end(entry, "ok") }
        let words = (entry.reasons ?? []).map { reasonWord($0, ko) }.filter { !$0.isEmpty }
        push(entry, "", .wake(reasons: words.joined(separator: " · ")))
        turnAt = entry.at
      case "message":
        let raw = ConversationQuoteCodec.split(entry.text ?? "").text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !raw.isEmpty else { break }
        push(entry, "", .human(text: raw, undelivered: undelivered.contains(entry.seq)))
      case "ask-answered":
        let many = (entry.answers?.count ?? 0) > 1
        let text = (entry.answers ?? []).enumerated().map { index, answer in
          let words = ((answer.selected ?? []) + [answer.text ?? ""])
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: ", ")
          return (many ? "\(index + 1). " : "") + (words.isEmpty ? "—" : words)
        }.joined(separator: "\n")
        push(entry, "", .human(text: text, undelivered: false))
      case "received":
        push(entry, "", .peer(from: entry.from?.alias ?? "", text: entry.text ?? ""))
      case "text":
        resume(entry)
        let text = ConversationProjector.stripReportMarkers(entry.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty { push(entry, "", .commodore(text: text)) }
      case "ask":
        resume(entry)
        push(entry, "", .commodore(text: askMarkdown(entry, ko)))
      case "sent":
        resume(entry)
        push(entry, "", .tool(name: "SendMessage", detail: entry.to?.alias ?? "", ok: entry.ok))
      case "tool":
        // Messages to other Commodores already appear as `sent` lines.
        if entry.summary == "message", entry.name?.hasPrefix("mcp__fleet-commodores__") == true { break }
        resume(entry)
        let detail = [entry.action, entry.title ?? entry.summary].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        push(entry, "", .tool(name: entry.name ?? "", detail: detail, ok: entry.ok))
      case "result":
        resume(entry)
        let outcome = entry.outcome ?? "ok"
        end(entry, outcome)
        if outcome == "error" {
          let reason = failureWord(entry.error, entry.detail, ko)
          push(entry, ":note", .note(text: ko ? "턴 실패: \(reason)" : "Turn failed: \(reason)", warning: true))
        }
      case "error":
        end(entry, "error")
        let code = failureWord(entry.code, entry.detail, ko)
        let text: String
        if let retryAt = entry.retryAt {
          let time = CommodoreLogFormat.clock(retryAt)
          text = ko ? "오류 · \(code) · \(time)에 다시 시도" : "Error · \(code) · retrying at \(time)"
        } else {
          text = ko ? "오류 · \(code)" : "Error · \(code)"
        }
        push(entry, "", .note(text: text, warning: true))
      case "session":
        end(entry, "cancelled")
        push(entry, "", .note(text: sessionWord(entry.event, ko), warning: false))
      case "compacted":
        let tokens = entry.postTokens.map { "\(CommodoreLogFormat.tokens(entry.preTokens ?? 0)) → \(CommodoreLogFormat.tokens($0))" }
          ?? CommodoreLogFormat.tokens(entry.preTokens ?? 0)
        push(entry, "", .note(text: ko ? "문맥 압축 · \(tokens) 토큰" : "Context compacted · \(tokens) tokens", warning: false))
      case "skipped":
        let reason = failureWord(entry.code, entry.detail, ko)
        push(entry, "", .note(text: ko
          ? "이 메시지를 처리하지 못해 건너뛰었어요: \(reason)."
          : "Skipped a message that couldn't be processed: \(reason).", warning: true))
      default:
        break
      }
    }
    return lines
  }

  static func reasonWord(_ reason: String, _ ko: Bool) -> String {
    let parts = reason.split(separator: ":", maxSplits: 1).map(String.init)
    let key = parts.first ?? reason
    let n = parts.count > 1 ? parts[1] : ""
    let words: [String: (String, String)] = [
      "started": ("자율 운영 시작", "autonomous operation started"),
      "routine": ("루틴", "routine"),
      "description": ("설명 바뀜", "description changed"),
      "directive": ("설명 바뀜", "description changed"),
      "description-proposal": ("설명 제안 결말", "description proposal settled"),
      "intel-proposal": ("정보 제안 결말", "intel proposal settled"),
      "intel": ("새 정보 {n}", "new intel {n}"),
      "intel-edited": ("정보 수정 {n}", "intel edited {n}"),
      "intel-removed": ("정보 삭제 {n}", "intel removed {n}"),
      "message": ("사람의 메시지", "your message"),
      "mail": ("다른 사령관의 메시지", "another Commodore's message"),
      "status": ("상태 변화 {n}", "status changes {n}"),
      "settled": ("대기 중 그룹 {n}", "groups idle {n}"),
      "planned": ("개시 대기 {n}", "ready to commence {n}"),
      "board": ("보드 바뀜", "board changed"),
      "decision": ("결정 요청 {n}", "decision requests {n}"),
      "review": ("검토 대기 {n}", "awaiting review {n}"),
      "criteria": ("기준 제안 {n}", "criteria proposals {n}"),
      "pending": ("개시 전 {n}", "not commenced {n}"),
      "followup": ("후속 후보 {n}", "follow-up candidates {n}"),
      "followup-failed": ("후속 생성 실패 {n}", "follow-ups failed {n}"),
      "member-failed": ("구성원 실패 {n}", "member failures {n}"),
      "stalled": ("정체 {n}", "stalled {n}"),
      "empty": ("빈 보드", "empty board"),
      "restart": ("Console 재시작", "Console restarted"),
      "resume-failed": ("재개 실패 {n}", "resume failed {n}"),
      "autonomy": ("자율 운영 켬", "autonomy on"),
      "retry": ("다시 시도", "retry"),
      "rotated": ("새 세션", "new session"),
      "answered": ("사람이 답함 {n}", "you answered {n}"),
      "consultation": ("자문 {n}", "consultations {n}"),
      "returned": ("사령관에게 돌려줌 {n}", "returned to the Commodore {n}"),
    ]
    guard let pair = words[key] else { return reason }
    return (ko ? pair.0 : pair.1).replacingOccurrences(of: "{n}", with: n).trimmingCharacters(in: .whitespaces)
  }

  private static func sessionWord(_ event: String?, _ ko: Bool) -> String {
    switch event {
    case "opened": return ko ? "세션 열림" : "Session opened"
    case "resumed": return ko ? "세션 이어 받음" : "Session resumed"
    case "replaced": return ko ? "새 세션" : "New session"
    case "restarted": return ko ? "Console이 다시 시작됨" : "Console restarted"
    default: return ko ? "멈춤" : "Stopped"
    }
  }

  /// First line of the failure detail, else the code. Long provider dumps stay out of the ledger.
  private static func failureWord(_ code: String?, _ detail: String?, _ ko: Bool) -> String {
    if let line = detail?.split(separator: "\n").first.map(String.init)?.trimmingCharacters(in: .whitespaces), !line.isEmpty {
      return line.count > 140 ? String(line.prefix(140)) + "…" : line
    }
    if let code, !code.isEmpty { return code }
    return ko ? "실패" : "failed"
  }

  private static func askMarkdown(_ entry: CommodoreLogEntry, _ ko: Bool) -> String {
    let head = ["**\(ko ? "질문" : "Question")**", entry.objective?.title].compactMap { $0 }.joined(separator: " · ")
    let questions = entry.questions ?? []
    let lines = questions.enumerated().map { index, question -> String in
      let number = questions.count > 1 ? "\(index + 1). " : ""
      let options = (question.options ?? []).joined(separator: " / ")
      return "- \(number)\(question.text)" + (options.isEmpty ? "" : " — \(options)")
    }
    let reason = (entry.reason ?? "").replacingOccurrences(of: "\n", with: "\n> ")
    return ([head] + (reason.isEmpty ? [] : ["> \(reason)"]) + lines).joined(separator: "\n\n")
  }
}

// MARK: - Store

@MainActor
final class CommodoreLogStore: ObservableObject {
  enum Phase: Equatable {
    case loading
    case loaded
    case failed(readOnly: Bool)
  }

  @Published private(set) var phase: Phase = .loading
  @Published private(set) var lines: [CommodoreLogLine] = []
  @Published private(set) var hasMore = false
  @Published private(set) var isLoadingOlder = false
  @Published private(set) var olderFailed = false
  @Published private(set) var isTurning = false
  /// This Commodore's listed objectives: the only `@Open objective:<id>` targets the log may open.
  @Published private(set) var ownerObjectiveIds: Set<String> = []
  /// Metadata for listed objectives so `objective:<id>` link destination previews can show titles.
  @Published private(set) var ownerObjectivePreviews: [String: ObjectiveLinkPreview] = [:]

  private let session: ConsoleSessionHandle
  private let commodoreId: String
  private let isKorean: Bool
  private var entries: [Int: CommodoreLogEntry] = [:]
  private var clearedThrough = 0
  private var generation = 0
  /// Bumped whenever the window is rebuilt (history cleared, a reconnect page that does not meet what is shown,
  /// access lost). An older page requested before that belongs to the old window and is dropped.
  private var epoch = 0
  private var unsubscribe: (() -> Void)?
  private var stopInvalidation: (@Sendable () -> Void)?
  private var coalesce: Task<Void, Never>?
  private var ownerReload: Task<Void, Never>?
  private var ownerIdsLoaded = false
  private static let pageSize = 80

  init(session: ConsoleSessionHandle, commodoreId: String, isKorean: Bool, isTurning: Bool) {
    self.session = session
    self.commodoreId = commodoreId
    self.isKorean = isKorean
    self.isTurning = isTurning
  }

  /// Latest page. Older pages already read stay merged while the latest page still meets them.
  func load() async {
    generation &+= 1
    let attempt = generation
    do {
      let page = try await fetch(before: nil)
      guard attempt == generation else { return }
      applyLatest(page)
      phase = .loaded
      if !ownerIdsLoaded { reloadOwnerObjectives() }
    } catch is CancellationError {
      return
    } catch {
      guard attempt == generation else { return }
      if Self.isAccessLoss(error) || !session.isValid || session.accessGrade != .full {
        wipe(readOnly: session.accessGrade != .full)
      } else if phase != .loaded {
        phase = .failed(readOnly: false)
      }
    }
  }

  func loadOlder() async {
    guard phase == .loaded, hasMore, !isLoadingOlder, let oldest = entries.keys.min() else { return }
    let window = epoch
    isLoadingOlder = true
    olderFailed = false
    defer { isLoadingOlder = false }
    do {
      let page = try await fetch(before: oldest)
      // The window was rebuilt meanwhile: these rows may sit below a new clear boundary or beside a hole.
      guard window == epoch, phase == .loaded else { return }
      if let boundary = page.clearedThrough, boundary > clearedThrough {
        // Cleared while paging: the next latest-page read rebuilds the window.
        scheduleReload()
        return
      }
      hasMore = page.hasMore
      insert(page.entries)
    } catch is CancellationError {
      return
    } catch {
      guard window == epoch else { return }
      if Self.isAccessLoss(error) || !session.isValid || session.accessGrade != .full {
        wipe(readOnly: session.accessGrade != .full)
      } else {
        olderFailed = true
      }
    }
  }

  func start() {
    guard unsubscribe == nil, session.isValid, session.accessGrade == .full else { return }
    stopInvalidation = session.onInvalidate { [weak self] in
      Task { @MainActor in self?.wipe(readOnly: false) }
    }
    unsubscribe = session.conversationEvents.subscribe(commodoreId) { [weak self] event in
      guard let self else { return }
      switch event {
      case .data(let wire):
        if let phase = wire.run?.phase { self.isTurning = phase == "turn" }
        if wire.entry != nil || wire.state?.transcriptClearedThrough != nil { self.scheduleReload() }
      case .opened:
        // After a gap the latest page decides whether what is shown still connects (`applyLatest`).
        self.scheduleReload()
        self.reloadOwnerObjectives()
      case .objective(let owner, _, _) where owner == self.commodoreId:
        self.reloadOwnerObjectives()
      default:
        break
      }
    }
  }

  func stop() {
    unsubscribe?()
    unsubscribe = nil
    stopInvalidation?()
    stopInvalidation = nil
    coalesce?.cancel()
    coalesce = nil
    ownerReload?.cancel()
    ownerReload = nil
  }

  /// Same source as the conversation's `ownerObjectiveIds` (active board plus this owner's archived objectives),
  /// read once per open and again on board changes. A failed read keeps the previous set; access loss clears it in `wipe`.
  private func reloadOwnerObjectives() {
    ownerReload?.cancel()
    let window = epoch
    ownerReload = Task { [weak self, session, commodoreId, isKorean] in
      try? await Task.sleep(nanoseconds: 250_000_000)
      guard !Task.isCancelled,
            let rows = try? await CommodoreSessionsLoader.objectives(session: session, commodoreId: commodoreId, isKorean: isKorean),
            let self, !Task.isCancelled, window == self.epoch, session.isValid, session.accessGrade == .full else { return }
      let archived = await ArchiveRecordsAPI.archivedReferences(session: session, commodoreId: commodoreId)
      guard !Task.isCancelled, window == self.epoch, session.isValid, session.accessGrade == .full else { return }
      self.ownerIdsLoaded = true
      let listed = rows.filter { $0.commodoreId == commodoreId && $0.isActiveListed }
      var ids = Set(listed.map(\.id))
      var previews: [String: ObjectiveLinkPreview] = [:]
      for item in listed {
        previews[item.id] = ObjectiveLinkPreview(title: item.title, subtitle: nil, badge: nil)
      }
      for entry in archived {
        ids.insert(entry.id)
        if previews[entry.id] == nil {
          previews[entry.id] = ObjectiveLinkPreview(title: entry.title, subtitle: nil, badge: nil)
        }
      }
      if ids != self.ownerObjectiveIds { self.ownerObjectiveIds = ids }
      if previews != self.ownerObjectivePreviews { self.ownerObjectivePreviews = previews }
    }
  }

  private func scheduleReload() {
    coalesce?.cancel()
    coalesce = Task { [weak self] in
      try? await Task.sleep(nanoseconds: 300_000_000)
      guard !Task.isCancelled else { return }
      await self?.load()
    }
  }

  private func fetch(before: Int?) async throws -> CommodoreLogPage {
    guard session.isValid else { throw CancellationError() }
    guard session.accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    let data = try await session.transcript(commodoreId: commodoreId, before: before, limit: Self.pageSize)
    let page = try JSONDecoder().decode(CommodoreLogPage.self, from: data)
    // Never show another owner's ledger, whatever the response says.
    guard page.commodoreId == commodoreId else { throw ConsoleClientError.invalidResponse }
    return page
  }

  /// Rebuild instead of merging when the history was cleared, nothing is shown yet, or the latest page does
  /// not reach what is shown (a reconnect after many turns): merging would hide the missing middle.
  private func applyLatest(_ page: CommodoreLogPage) {
    let boundary = max(page.clearedThrough ?? 0, 0)
    let visible = page.entries.filter { $0.seq > boundary }
    let newestShown = entries.keys.max()
    let oldestInPage = visible.map(\.seq).min()
    let disjoint = page.hasMore && newestShown != nil && (oldestInPage.map { $0 > newestShown! } ?? false)
    if boundary > clearedThrough || entries.isEmpty || disjoint {
      epoch &+= 1
      clearedThrough = max(clearedThrough, boundary)
      entries = [:]
      hasMore = page.hasMore
      olderFailed = false
    }
    insert(visible)
  }

  private func insert(_ incoming: [CommodoreLogEntry]) {
    for entry in incoming where entry.seq > clearedThrough { entries[entry.seq] = entry }
    let ordered = entries.values.sorted { $0.seq < $1.seq }
    lines = CommodoreLogProjector.project(ordered, isKorean: isKorean)
    if let last = ordered.last(where: { ["wake", "result", "error", "session"].contains($0.kind) }) {
      isTurning = last.kind == "wake"
    }
  }

  /// Access ended or was narrowed: drop everything already read, not just stop updating it.
  private func wipe(readOnly: Bool) {
    generation &+= 1
    epoch &+= 1
    coalesce?.cancel()
    ownerReload?.cancel()
    ownerIdsLoaded = false
    ownerObjectiveIds = []
    ownerObjectivePreviews = [:]
    entries = [:]
    lines = []
    hasMore = false
    isTurning = false
    olderFailed = false
    phase = .failed(readOnly: readOnly)
  }

  static func isAccessLoss(_ error: Error) -> Bool {
    switch error as? ConsoleClientError {
    case .unauthorized, .sessionEnded, .monitoringAccessDenied, .httpStatus(401), .httpStatus(403): return true
    default: return false
    }
  }
}

// MARK: - View

/// The detail screen's log section. The host owns the title and the back button.
struct CommodoreLogView: View {
  let session: ConsoleSessionHandle
  let commodore: CommodoreSummary
  let isKorean: Bool
  let onRequest: (OwnerConversationRequest) -> Void

  @StateObject private var store: CommodoreLogStore
  @State private var didInitialScroll = false
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @Environment(\.fleetFontScale) private var fleetFontScale
  private static let bottomId = "commodoreLogBottom"

  init(session: ConsoleSessionHandle, commodore: CommodoreSummary, isKorean: Bool, onRequest: @escaping (OwnerConversationRequest) -> Void) {
    self.session = session
    self.commodore = commodore
    self.isKorean = isKorean
    self.onRequest = onRequest
    _store = StateObject(wrappedValue: CommodoreLogStore(
      session: session, commodoreId: commodore.commodoreId, isKorean: isKorean, isTurning: commodore.run.phase == "turn"
    ))
  }

  var body: some View {
    content
      .background(Color(.systemGroupedBackground).ignoresSafeArea())
      .task { await store.load() }
      .onAppear { store.start() }
      .onDisappear { store.stop() }
      .accessibilityIdentifier("commodoreLogView")
  }

  @ViewBuilder
  private var content: some View {
    switch store.phase {
    case .loading:
      ProgressView(isKorean ? "기록을 불러오는 중…" : "Loading the log…")
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    case .failed(let readOnly):
      CommodoreSectionMessage(
        icon: readOnly ? "lock" : "exclamationmark.triangle",
        text: readOnly
          ? (isKorean ? "모니터링 권한으로는 기록을 볼 수 없어요." : "The log isn’t available with monitoring access.")
          : (isKorean ? "기록을 불러오지 못했어요." : "Couldn’t load the log."),
        retryLabel: readOnly ? nil : (isKorean ? "다시 시도" : "Try again"),
        retry: { Task { await store.load() } }
      )
    case .loaded:
      if store.lines.isEmpty && !store.isTurning {
        CommodoreSectionMessage(
          icon: "flag",
          text: isKorean
            ? "아직 기록이 없어요. 메시지를 보내면 사령관의 판단과 행동이 여기에 쌓여요."
            : "Nothing yet. Send a message to see the Commodore’s turns here.",
          retryLabel: nil,
          retry: {}
        )
        .refreshable { await store.load() }
      } else {
        ledger
      }
    }
  }

  private var ledger: some View {
    ScrollViewReader { proxy in
      ScrollView {
        Group {
          if store.lines.count <= 80 {
            VStack(alignment: .leading, spacing: 10) {
              ledgerRows
            }
          } else {
            LazyVStack(alignment: .leading, spacing: 10) {
              ledgerRows
            }
          }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(maxWidth: 680)
        .frame(maxWidth: .infinity)
      }
      .refreshable { await store.load() }
      .onAppear {
        if !didInitialScroll && !store.lines.isEmpty {
          didInitialScroll = true
          proxy.scrollTo(Self.bottomId, anchor: .bottom)
        }
      }
      .onChange(of: store.lines.isEmpty) { _, isEmpty in
        if !didInitialScroll && !isEmpty {
          didInitialScroll = true
          proxy.scrollTo(Self.bottomId, anchor: .bottom)
        }
      }
      .onChange(of: store.lines.last?.id) { previous, _ in
        // Follow new turns, but keep the reader's place when older pages are prepended.
        guard previous != nil else { return }
        withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(Self.bottomId, anchor: .bottom) }
      }
    }
  }

  @ViewBuilder
  private var ledgerRows: some View {
    if store.hasMore {
      Button {
        Task { await store.loadOlder() }
      } label: {
        HStack(spacing: 6) {
          if store.isLoadingOlder { ProgressView().controlSize(.small) }
          Text(store.olderFailed
            ? (isKorean ? "이전 기록을 불러오지 못했어요. 다시 시도" : "Couldn’t load older log. Try again")
            : (isKorean ? "이전 기록 더 보기" : "Show older log"))
        }
        .fleetFont(.footnote, weight: .semibold)
        .frame(maxWidth: .infinity, minHeight: 36)
      }
      .buttonStyle(.bordered)
      .disabled(store.isLoadingOlder)
      .accessibilityIdentifier("commodoreLogOlderButton")
    }
    let ownerIds = store.ownerObjectiveIds
    ForEach(store.lines) { line in
      row(line, ownerIds: ownerIds).id(line.id)
    }
    if store.isTurning {
      HStack(spacing: 6) {
        ProgressView().controlSize(.small)
        Text(isKorean ? "판단 중" : "Working").fleetFont(.footnote).foregroundStyle(.secondary)
      }
      .padding(.leading, 4)
      .accessibilityIdentifier("commodoreLogWorking")
    }
    Color.clear.frame(height: 1).id(Self.bottomId)
  }

  @ViewBuilder
  private func row(_ line: CommodoreLogLine, ownerIds: Set<String>) -> some View {
    switch line.kind {
    case .wake(let reasons):
      HStack(spacing: 6) {
        Image(systemName: "bolt.fill").font(.system(size: 11, weight: .semibold)).accessibilityHidden(true)
        Text([isKorean ? "깨어남" : "Woke", reasons].filter { !$0.isEmpty }.joined(separator: " · "))
          .lineLimit(2)
        Spacer(minLength: 8)
        Text(CommodoreLogFormat.clock(line.at))
      }
      .fleetFont(.footnote, weight: .semibold)
      .foregroundStyle(Color.accentColor)
      .padding(.top, 8)
      .accessibilityElement(children: .combine)
    case .human(let text, let undelivered):
      VStack(alignment: .trailing, spacing: 3) {
        Text("\(isKorean ? "사람" : "You") · \(CommodoreLogFormat.clock(line.at))")
          .fleetFont(.caption2).foregroundStyle(.secondary)
        Text(text)
          .fleetFont(.body)
          .padding(.horizontal, 14).padding(.vertical, 9)
          .background(Color.accentColor.opacity(0.16), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
          .textSelection(.enabled)
        if undelivered {
          Text(isKorean ? "전달되지 않음" : "Not delivered").fleetFont(.caption2, weight: .medium).foregroundStyle(.orange)
        }
      }
      .frame(maxWidth: .infinity, alignment: .trailing)
      .accessibilityElement(children: .combine)
    case .peer(let from, let text):
      VStack(alignment: .leading, spacing: 3) {
        Text("\(from) · \(CommodoreLogFormat.clock(line.at))").fleetFont(.caption2).foregroundStyle(.secondary)
        Text(text).fleetFont(.body).textSelection(.enabled)
      }
      .padding(12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    case .commodore(let text):
      FleetMessageBodyView(
        raw: text, isStreaming: false, openui: true, isKorean: isKorean,
        fontSize: fleetFontScale.preferredFont(for: .body, dynamicTypeSize: dynamicTypeSize).pointSize,
        ports: openUIPorts(ownerIds)
      )
      .padding(12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    case .tool(let name, let detail, let ok):
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        Image(systemName: ok == false ? "xmark.circle" : (ok == true ? "checkmark.circle" : "wrench.and.screwdriver"))
          .foregroundStyle(ok == false ? Color.red : Color.secondary)
          .accessibilityHidden(true)
        Text(Self.toolName(name)).fontWeight(.semibold)
        if !detail.isEmpty { Text(detail).foregroundStyle(.secondary).lineLimit(2) }
      }
      .fleetFont(.footnote)
      .padding(.leading, 4)
      .accessibilityElement(children: .combine)
    case .turnEnd(let outcome, let duration):
      let label: String = switch outcome {
      case "error": isKorean ? "턴 실패" : "Turn failed"
      case "cancelled": isKorean ? "턴 멈춤" : "Turn stopped"
      default: isKorean ? "턴 종료" : "Turn ended"
      }
      HStack(spacing: 6) {
        Rectangle().fill(Color(.separator)).frame(height: 1)
        Text([label, duration.map { CommodoreLogFormat.duration($0, isKorean: isKorean) }].compactMap { $0 }.joined(separator: " · "))
          .fleetFont(.caption2)
          .foregroundStyle(outcome == "error" ? Color.red : Color.secondary)
          .fixedSize()
        Rectangle().fill(Color(.separator)).frame(height: 1)
      }
      .accessibilityElement(children: .combine)
    case .note(let text, let warning):
      Label(text, systemImage: warning ? "exclamationmark.triangle" : "info.circle")
        .fleetFont(.footnote)
        .foregroundStyle(warning ? Color.orange : Color.secondary)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  /// Read-only ledger: no send or draft. `@Open` opens only this owner's objective, checked again at tap time,
  /// through the conversation's `OwnerConversationRequest` (which validates the id and the login once more).
  private func openUIPorts(_ displayedIds: Set<String>) -> OpenUIPorts {
    let store = store
    let session = session
    let onRequest = onRequest
    return OpenUIPorts(
      canOpen: { raw in
        CommodoreLogOpenUI.objectiveId(raw, ownerObjectiveIds: displayedIds,
                                       sessionAllowed: session.isValid && session.accessGrade == .full) != nil
      },
      open: { raw in
        guard let id = CommodoreLogOpenUI.objectiveId(raw, ownerObjectiveIds: store.ownerObjectiveIds,
                                                       sessionAllowed: session.isValid && session.accessGrade == .full) else { return }
        onRequest(OwnerConversationRequest(objectiveId: id))
      },
      resolveObjective: { id in store.ownerObjectivePreviews[id] },
      imageLoader: session.markdownImageLoader
    )
  }

  private static func toolName(_ name: String) -> String {
    // `mcp__fleet-objectives__create` reads as `create`.
    name.components(separatedBy: "__").last.flatMap { $0.isEmpty ? nil : $0 } ?? name
  }

}

/// The log's `@Open` rule: the conversation's owner check, objectives only (no commodore or mission targets).
enum CommodoreLogOpenUI {
  static func objectiveId(_ raw: String, ownerObjectiveIds: Set<String>, sessionAllowed: Bool) -> String? {
    guard ConversationOpenUIRouting.commodoreAccepts(
      raw, ownerObjectiveIds: ownerObjectiveIds, canOpenObjective: sessionAllowed, canOpenCommodore: { _ in false }
    ), case .objective(let id) = ConversationOpenUITarget.parse(raw) else { return nil }
    return id
  }
}
