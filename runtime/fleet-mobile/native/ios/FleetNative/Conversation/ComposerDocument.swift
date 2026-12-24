import Foundation

/// The structured target of a chip in a `commodore/message` request.
enum ComposerReference: Hashable, Sendable {
  case objective(String)
  case commodore(String)
  case taskforce(String)
  case peerObjective(id: String, commodoreId: String)
  /// Admiral only. The emoji is the operation's face; the wire carries just the id.
  case operation(id: String, emoji: String)
  case plugin(String)

  // Mirrors MAX_COMMODORE_REFERENCES and MAX_COMMODORE_ENTITY_REFERENCES.
  static let maxCount = 12
  static let maxEntities = 3

  var isEntity: Bool {
    if case .plugin = self { return false }
    return true
  }

  var isOperation: Bool {
    if case .operation = self { return true }
    return false
  }

  var objectiveId: String? {
    switch self {
    case .objective(let id), .peerObjective(let id, _): return id
    default: return nil
    }
  }

  var key: String {
    switch self {
    case .objective(let id): return "objective:\(id)"
    case .commodore(let id): return "commodore:\(id)"
    case .taskforce(let id): return "taskforce:\(id)"
    case .peerObjective(let id, let owner): return "peerObjective:\(owner):\(id)"
    case .operation(let id, _): return "operation:\(id)"
    case .plugin(let id): return "plugin:\(id)"
    }
  }

  var wire: Any {
    switch self {
    case .objective(let id): return id
    case .commodore(let id): return ["kind": "commodore", "id": id]
    case .taskforce(let id): return ["kind": "taskforce", "id": id]
    case .peerObjective(let id, let owner): return ["kind": "peerObjective", "id": id, "commodoreId": owner]
    case .operation(let id, _): return ["kind": "operation", "id": id]
    case .plugin(let id): return ["kind": "plugin", "id": id]
    }
  }
}

/// IDs identify references. A label may disambiguate two identical wire names.
struct ComposerCandidate: Identifiable, Equatable, Sendable {
  let id: String
  let name: String
  let label: String
  var reference: ComposerReference? = nil
  var executionMode: String? = nil
}

struct ComposerDocument: Equatable, Sendable {
  struct Token: Equatable {
    let range: NSRange
    let query: String
    var isCommand = false
  }

  // Offsets match UITextView's UTF-16 selection. Only indexed placeholders are chips.
  private(set) var text: String
  private(set) var chips: [Int: ComposerCandidate]

  init(_ text: String = "", chips: [Int: ComposerCandidate] = [:]) {
    self.text = text
    self.chips = chips
  }

  var ids: [String] {
    var seen = Set<String>()
    return chips.keys.sorted().compactMap { offset in
      guard let id = chips[offset]?.id, seen.insert(id).inserted else { return nil }
      return id
    }
  }

  func serialized(names: [String: String]) -> String {
    let output = NSMutableString(string: text)
    for (offset, candidate) in chips.sorted(by: { $0.key > $1.key }) {
      output.replaceCharacters(in: NSRange(location: offset, length: 1), with: "@" + (names[candidate.id] ?? candidate.name))
    }
    return (output as String).trimmingCharacters(in: .whitespacesAndNewlines)
  }

  /// The message with one U+FFFC per reference. The server refuses a mark without a
  /// reference, a repeated target or an exceeded limit, so those marks become plain text.
  /// A Console that predates operation references refuses those too; `operationsAsText` spells them out.
  func outgoing(operationsAsText: Bool = false) -> (text: String, references: [ComposerReference]) {
    var references: [ComposerReference] = []
    var entities = 0
    let output = NSMutableString(string: text)
    var replacements: [(offset: Int, text: String)] = []
    for (offset, unit) in text.utf16.enumerated() where unit == 0xFFFC {
      let chip = chips[offset]
      if let reference = chip?.reference, !(operationsAsText && reference.isOperation), !references.contains(reference),
         references.count < ComposerReference.maxCount,
         !reference.isEntity || entities < ComposerReference.maxEntities {
        references.append(reference)
        if reference.isEntity { entities += 1 }
      } else {
        replacements.append((offset, chip.map { "@" + $0.name } ?? ""))
      }
    }
    for item in replacements.reversed() {
      output.replaceCharacters(in: NSRange(location: item.offset, length: 1), with: item.text)
    }
    return ((output as String).trimmingCharacters(in: .whitespacesAndNewlines), references)
  }

  func canInsert(_ reference: ComposerReference) -> Bool {
    let current = chips.values.compactMap(\.reference)
    return !current.contains(reference) && current.count < ComposerReference.maxCount
      && (!reference.isEntity || current.filter(\.isEntity).count < ComposerReference.maxEntities)
  }

  /// Hangul typed on different keyboards may differ only in normalization; that is still an edit.
  func isIdentical(to other: Self) -> Bool {
    text.utf8.elementsEqual(other.text.utf8) && chips == other.chips
  }

  func token(at selection: NSRange, commands: Bool = false) -> Token? {
    guard selection.length == 0, selection.location <= text.utf16.count else { return nil }
    let prefix = (text as NSString).substring(to: selection.location)
    if commands, prefix.hasPrefix("/"),
       !prefix.contains(where: \.isWhitespace), !prefix.contains("\u{fffc}") {
      return Token(range: NSRange(location: 0, length: selection.location),
                   query: String(prefix.dropFirst()), isCommand: true)
    }
    guard let index = prefix.lastIndex(of: "@"),
          index == prefix.startIndex || prefix[prefix.index(before: index)].isWhitespace else { return nil }
    let query = prefix[prefix.index(after: index)...]
    guard !query.contains(where: \.isWhitespace), !query.contains("\u{fffc}") else { return nil }
    return Token(range: NSRange(index..<prefix.endIndex, in: prefix), query: String(query))
  }

  @discardableResult
  mutating func replace(_ range: NSRange, with replacement: String, chip: ComposerCandidate? = nil) -> Int {
    guard Range(range, in: text) != nil else { return text.utf16.count }
    let delta = replacement.utf16.count - range.length
    var next: [Int: ComposerCandidate] = [:]
    for (offset, item) in chips where !NSLocationInRange(offset, range) {
      next[offset < range.location ? offset : offset + delta] = item
    }
    if let chip { next[range.location] = chip }
    text = (text as NSString).replacingCharacters(in: range, with: replacement)
    chips = next
    return range.location + replacement.utf16.count
  }

  mutating func insert(_ candidate: ComposerCandidate, replacing token: Token) -> Int {
    replace(token.range, with: "\u{fffc} ", chip: candidate)
  }

  /// Treat the separator inserted with a chip as part of a single backspace.
  func chipDeletion(before caret: Int) -> NSRange? {
    if chips[caret - 1] != nil { return NSRange(location: caret - 1, length: 1) }
    if chips[caret - 2] != nil, caret <= text.utf16.count, (text as NSString).character(at: caret - 1) == 32 {
      return NSRange(location: caret - 2, length: 2)
    }
    return nil
  }

  static func message(_ text: String, references: [ComposerCandidate]) -> Self {
    guard !references.isEmpty else { return Self(text) }
    let sorted = references.sorted { $0.name.utf16.count > $1.name.utf16.count }
    var output = ""
    var chips: [Int: ComposerCandidate] = [:]
    var rest = text[...]
    while let at = rest.firstIndex(of: "@") {
      output += rest[..<at]
      rest = rest[rest.index(after: at)...]
      if let item = sorted.first(where: { !$0.name.isEmpty && rest.hasPrefix($0.name) }) {
        chips[output.utf16.count] = item
        output += "\u{fffc}"
        rest = rest.dropFirst(item.name.count)
      } else {
        output += "@"
      }
    }
    return Self(output + rest, chips: chips)
  }

  /// References recorded in reading order, each spelled `@name` in the resolved text.
  static func message(_ text: String, ordered references: [ComposerCandidate]) -> Self {
    var document = Self(text)
    var cursor = 0
    for item in references where !item.name.isEmpty {
      let source = document.text as NSString
      let found = source.range(of: "@" + item.name, options: .literal,
                               range: NSRange(location: cursor, length: source.length - cursor))
      guard found.location != NSNotFound else { continue }
      cursor = document.replace(found, with: "\u{fffc}", chip: item)
    }
    return document
  }
}
