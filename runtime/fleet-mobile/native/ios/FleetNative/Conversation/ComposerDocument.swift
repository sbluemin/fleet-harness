import Foundation

/// IDs identify references. A label may disambiguate two identical wire names.
struct ComposerCandidate: Identifiable, Equatable, Sendable {
  let id: String
  let name: String
  let label: String
}

struct ComposerDocument: Equatable, Sendable {
  struct Token: Equatable {
    let range: NSRange
    let query: String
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

  func token(at selection: NSRange) -> Token? {
    guard selection.length == 0, selection.location <= text.utf16.count else { return nil }
    let prefix = (text as NSString).substring(to: selection.location)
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
}
