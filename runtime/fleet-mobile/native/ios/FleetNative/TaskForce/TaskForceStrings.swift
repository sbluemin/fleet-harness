import Foundation

enum TaskForceLanguage: String, Equatable, Sendable {
  case ko, en

  static func resolved(from locale: Locale = .current) -> TaskForceLanguage {
    let code = locale.language.languageCode?.identifier.lowercased()
    return (code == "ko" || locale.identifier.lowercased().hasPrefix("ko")) ? .ko : .en
  }
}

struct TaskForceStrings: Sendable {
  let language: TaskForceLanguage

  init(language: TaskForceLanguage = .resolved()) {
    self.language = language
  }

  var isKorean: Bool { language == .ko }
  var title: String { isKorean ? "태스크포스" : "TaskForce" }
  var commodoreFallback: String { isKorean ? "사령관" : "Commodore" }
  var members: String { isKorean ? "멤버" : "Members" }
  var topic: String { isKorean ? "주제" : "Topic" }
  var noTopic: String { isKorean ? "등록된 주제가 없어요." : "No topic set." }
  var overview: String { isKorean ? "세부 정보" : "Details" }
  var infoTab: String { isKorean ? "정보" : "Info" }
  var close: String { isKorean ? "닫기" : "Close" }
  var back: String { isKorean ? "뒤로" : "Back" }
  var menu: String { isKorean ? "메뉴" : "Menu" }
  var retry: String { isKorean ? "다시 시도" : "Try again" }
  var send: String { isKorean ? "보내기" : "Send" }
  var copyAction: String { isKorean ? "복사" : "Copy" }
  var sendAgain: String { isKorean ? "다시 보내기" : "Send again" }
  var viewOriginal: String { isKorean ? "원문 보기" : "View original" }
  var discardOriginal: String { isKorean ? "원문 버리기" : "Discard" }
  var earlierUtterances: String { isKorean ? "이전 발언" : "Earlier utterances" }
  var loadingOlder: String { isKorean ? "이전 발언 불러오는 중…" : "Loading earlier utterances…" }
  var loadingRoom: String { isKorean ? "태스크포스를 읽는 중…" : "Loading TaskForce…" }
  var emptyRoom: String { isKorean ? "아직 발언이 없어요." : "No utterances yet." }
  var noMessagePreview: String { isKorean ? "아직 대화가 없어요" : "No messages yet" }
  var loadFailed: String { isKorean ? "태스크포스를 불러오지 못했어요. 다시 시도해 주세요." : "Couldn't load this TaskForce. Try again." }
  var unavailableRoom: String { isKorean ? "이 태스크포스에 접근할 수 없거나 삭제되었어요." : "This TaskForce is unavailable or was removed." }
  var sendFailedPreserved: String { isKorean ? "요청을 마치지 못했어요. 입력은 그대로 두었어요. 다시 시도해 주세요." : "Couldn't send. Your input has been kept. Try again." }
  var unconfirmedSend: String { isKorean ? "이전 메시지의 전송을 확인하지 못했어요." : "Couldn't confirm the previous message was sent." }
  var readOnlyHint: String { isKorean ? "읽기 전용 세션이라 메시지를 보낼 수 없어요." : "Read-only session. Messages cannot be sent." }
  var jumpToBottom: String { isKorean ? "맨 아래로 이동" : "Jump to latest" }
  var openObjective: String { isKorean ? "열기" : "Open" }
  var logAccessibilityLabel: String { isKorean ? "태스크포스 대화" : "TaskForce conversation" }
  var composerAccessibilityLabel: String { isKorean ? "태스크포스에 보내기" : "Send to TaskForce" }
  var mentionPickerTitle: String { isKorean ? "수신자 지정" : "Choose recipients" }
  var departedBadge: String { isKorean ? "나감" : "Left" }

  func memberCount(_ count: Int) -> String {
    isKorean ? "\(count)명" : (count == 1 ? "1 member" : "\(count) members")
  }

  func portraitAccessibilityLabel(name: String, memberCount count: Int) -> String {
    count > 0 ? "\(name) · \(memberCount(count)), \(members)" : "\(name), \(members)"
  }

  func composerPlaceholder(memberNames: [String]) -> String {
    let clean = memberNames.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
    guard !clean.isEmpty else { return isKorean ? "태스크포스에 말하기" : "Message TaskForce" }
    return clean.joined(separator: " · ")
  }

  var admiral: String { isKorean ? "제독" : "Admiral" }
  var replace: String { isKorean ? "앞선 요청 대체" : "Replace previous" }
  var cancelReplacement: String { isKorean ? "대체 취소" : "Cancel replacement" }
  var boundary: String { isKorean ? "여기부터 새 답변" : "New replies" }
  var changedTopic: String { isKorean ? "주제 변경" : "Topic changed" }
  var currentTopic: String { isKorean ? "당시 주제" : "Topic at this time" }
  var previousTopic: String { isKorean ? "이전 주제" : "Previous topic" }
  func unread(_ count: Int) -> String { isKorean ? "새 답변 \(count)" : "\(count) new" }
  func replacing(_ text: String) -> String { isKorean ? "대체 중 · \(text)" : "Replacing · \(text)" }

  func reference(_ seq: Int, text: String?, replaces: Bool) -> (label: String, suffix: String?) {
    let excerpt = text.map { extractTaskforceExcerpt($0, maxChars: .max) } ?? ""
    let value = excerpt.isEmpty ? "#\(seq)" : excerpt
    if isKorean {
      return replaces ? ("앞선 요청 대체 · \(value)", nil) : (value, "에 답함")
    }
    let prefix = replaces ? "Replaces" : "Replying to"
    return (prefix + (excerpt.isEmpty ? " " : " · ") + value, nil)
  }

  func fold(count: Int, expanded: Bool, authors: String) -> String {
    let label = isKorean ? "이전 요청 답변 \(count)건" : "\(count) replies to previous request"
    if expanded { return isKorean ? "\(label) 접기" : "Hide \(label)" }
    return authors.isEmpty ? label : "\(label) · \(authors)"
  }

  func status(_ kind: TaskForceMemberStatus) -> String {
    switch kind {
    case .reviewing: return isKorean ? "검토 중" : "Reviewing"
    case .waiting: return isKorean ? "전달 대기" : "Waiting to deliver"
    case .failed: return isKorean ? "전달 오류" : "Delivery failed"
    case .silent: return isKorean ? "답변 없이 종료" : "Ended without reply"
    }
  }

  func staleRecipientBlocked(names: [String]) -> String {
    let list = names.joined(separator: ", ")
    return isKorean
      ? "지정한 수신자(\(list))가 방을 나가 전송할 수 없어요. 나간 멤버의 지목을 지워 주세요."
      : "Selected recipient (\(list)) left this room. Remove their mention before sending."
  }

  func judgingLabel(names: [String]) -> String {
    let clean = names.filter { !$0.isEmpty }
    guard !clean.isEmpty else { return isKorean ? "판단 중…" : "Judging…" }
    let joined = clean.joined(separator: ", ")
    return isKorean ? "\(joined) 판단 중…" : "\(joined) judging…"
  }

  func attachmentsCount(_ count: Int) -> String {
    isKorean ? "이미지 \(count)개" : "\(count) image\(count == 1 ? "" : "s")"
  }

  func systemText(code: String?, text: String, mentions: [String], resolveName: (String) -> String) -> String {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    let subject = trimmed.isEmpty
      ? mentions.map(resolveName).joined(separator: ", ")
      : Self.replaceUUIDs(in: trimmed, resolveName: resolveName)
    switch code {
    case "created": return isKorean ? "주제 · \(subject)" : "Topic · \(subject)"
    case "member-added": return isKorean ? "사령관 참여 · \(subject)" : "Commodore joined · \(subject)"
    case "member-removed": return isKorean ? "사령관 나감 · \(subject)" : "Commodore left · \(subject)"
    case "chain-paused": return isKorean ? "토론을 잠시 멈췄어요" : "Discussion paused"
    case "chain-resumed": return isKorean ? "토론을 이어 가요" : "Discussion resumed"
    case "closed": return isKorean ? "주제를 마쳤어요" : "Topic ended"
    case "reopened": return isKorean ? "주제를 다시 열었어요" : "Topic reopened"
    case "close-proposed": return isKorean ? "주제를 마치자고 제안했어요 · \(subject)" : "Proposed finishing the topic · \(subject)"
    default: return subject.isEmpty ? (isKorean ? "시스템 알림" : "System notice") : subject
    }
  }

  func shortTimestamp(ms: Int, now: Date = Date(), calendar: Calendar = .current) -> String {
    guard ms > 0 else { return "" }
    let date = Date(timeIntervalSince1970: Double(ms) / 1000.0)
    if calendar.isDate(date, inSameDayAs: now) { return Self.clockFormatter.string(from: date) }
    if calendar.isDateInYesterday(date) { return isKorean ? "어제" : "Yesterday" }
    return (isKorean ? Self.koDateFormatter : Self.enDateFormatter).string(from: date)
  }

  func clockTime(ms: Int) -> String {
    guard ms > 0 else { return "" }
    return Self.clockFormatter.string(from: Date(timeIntervalSince1970: Double(ms) / 1000.0))
  }

  static func plainPreviewText(_ raw: String?) -> String {
    guard let raw else { return "" }
    return raw.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
  }

  static func homeRowSubtitle(previewText: String?, topic: String, strings: TaskForceStrings) -> String {
    let preview = plainPreviewText(previewText.map(ConversationQuoteCodec.preview))
    if !preview.isEmpty { return preview }
    let cleanTopic = plainPreviewText(topic)
    return cleanTopic.isEmpty ? strings.noMessagePreview : cleanTopic
  }

  static func disambiguatedLabel(
    for id: String,
    memberIds: [String],
    directory: [String: String],
    fallback: String
  ) -> String {
    let base = resolvedName(for: id, directory: directory, fallback: fallback)
    let dupCount = memberIds.reduce(0) {
      $0 + (resolvedName(for: $1, directory: directory, fallback: fallback) == base ? 1 : 0)
    }
    return dupCount > 1 ? "\(base) (\(String(id.prefix(6))))" : base
  }

  static func resolvedName(for id: String, directory: [String: String], fallback: String) -> String {
    if let name = directory[id]?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
      return name
    }
    return fallback
  }

  private static func replaceUUIDs(in text: String, resolveName: (String) -> String) -> String {
    guard let regex = uuidRegex else { return text }
    let matches = regex.matches(in: text, range: NSRange(location: 0, length: (text as NSString).length))
    guard !matches.isEmpty else { return text }
    var result = text
    for match in matches.reversed() {
      guard let range = Range(match.range, in: result) else { continue }
      result.replaceSubrange(range, with: resolveName(String(result[range])))
    }
    return result
  }

  private static let uuidRegex = try? NSRegularExpression(
    pattern: "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
  )
  private static let clockFormatter: DateFormatter = {
    let f = DateFormatter(); f.locale = Locale(identifier: "en_US_POSIX"); f.dateFormat = "HH:mm"; return f
  }()
  private static let koDateFormatter: DateFormatter = {
    let f = DateFormatter(); f.locale = Locale(identifier: "ko_KR"); f.dateFormat = "M월 d일"; return f
  }()
  private static let enDateFormatter: DateFormatter = {
    let f = DateFormatter(); f.locale = Locale(identifier: "en_US"); f.dateFormat = "MMM d"; return f
  }()
}
