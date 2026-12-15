import Foundation

/// Canonical fleet-memory branches matching `MEMORY_BRANCHES` in
/// `runtime/fleet-protocol/features/commodore/shared/contracts/memory.ts`.
enum MemoryBranch: String, CaseIterable, Codable, Hashable, Sendable {
  case person
  case theater
  case lessons
  case crew
}

enum MemoryStatusFilter: String, CaseIterable, Hashable, Sendable {
  case stale
  case fresh
}

enum MemoryExcerptField: Hashable, Sendable {
  case summary
  case why
  case how
  case ref
}

struct MemorySource: Codable, Hashable, Identifiable, Sendable {
  let objectiveId: String
  let title: String

  var id: String { objectiveId }
}

struct MemoryEntry: Codable, Hashable, Identifiable, Sendable {
  let ref: String
  let branch: MemoryBranch
  let topic: String
  let slug: String
  let title: String
  let description: String
  let why: String
  let how: String
  let sources: [MemorySource]
  let links: [String]
  let created: Double
  let updated: Double
  let verified: Double

  var id: String { ref }

  enum CodingKeys: String, CodingKey {
    case ref, branch, topic, slug, title, description, why, how, sources, links, created, updated, verified
  }

  init(
    ref: String,
    branch: MemoryBranch,
    topic: String,
    slug: String,
    title: String,
    description: String,
    why: String,
    how: String,
    sources: [MemorySource],
    links: [String],
    created: Double,
    updated: Double,
    verified: Double
  ) {
    self.ref = ref
    self.branch = branch
    self.topic = topic
    self.slug = slug
    self.title = title
    self.description = description
    self.why = why
    self.how = how
    self.sources = sources
    self.links = links
    self.created = created
    self.updated = updated
    self.verified = verified
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    self.ref = try container.decode(String.self, forKey: .ref)
    self.branch = try container.decode(MemoryBranch.self, forKey: .branch)
    self.topic = try container.decodeIfPresent(String.self, forKey: .topic) ?? ""
    self.slug = try container.decodeIfPresent(String.self, forKey: .slug) ?? ""
    self.title = try container.decodeIfPresent(String.self, forKey: .title) ?? self.ref
    self.description = try container.decodeIfPresent(String.self, forKey: .description) ?? ""
    self.why = try container.decodeIfPresent(String.self, forKey: .why) ?? ""
    self.how = try container.decodeIfPresent(String.self, forKey: .how) ?? ""
    self.sources = try container.decodeIfPresent([MemorySource].self, forKey: .sources) ?? []
    self.links = try container.decodeIfPresent([String].self, forKey: .links) ?? []
    self.created = try container.decodeIfPresent(Double.self, forKey: .created) ?? 0
    self.updated = try container.decodeIfPresent(Double.self, forKey: .updated) ?? 0
    self.verified = try container.decodeIfPresent(Double.self, forKey: .verified) ?? 0
  }
}

struct CommodoreMemoryRequest: Encodable, Sendable {
  let commodoreId: String
}

struct CommodoreMemoryResponse: Decodable, Sendable {
  let commodoreId: String?
  let entries: [MemoryEntry]
}

struct MemoryTopicGroup: Hashable, Identifiable, Sendable {
  let branch: MemoryBranch
  let topic: String
  let entries: [MemoryEntry]

  var id: String { "\(branch.rawValue)::\(topic)" }
}

struct MemoryBranchGroup: Hashable, Identifiable, Sendable {
  let branch: MemoryBranch
  let count: Int
  let topics: [MemoryTopicGroup]

  var id: String { branch.rawValue }
}

struct MemoryExcerpt: Equatable, Sendable {
  let field: MemoryExcerptField
  let text: String
}

enum MemoryTiming {
  /// Matches `MEMORY_STALE_MS` (30 days in ms).
  static let staleMs: Double = 30 * 24 * 60 * 60 * 1000
  /// Matches `MAP_RECENT_MS` (7 days in ms).
  static let freshMs: Double = 7 * 24 * 60 * 60 * 1000
}

enum MemoryProjection {
  static func nowMs() -> Double {
    Date().timeIntervalSince1970 * 1000
  }

  static func isStale(_ entry: MemoryEntry, nowMs: Double) -> Bool {
    entry.verified > 0 && (nowMs - entry.verified) > MemoryTiming.staleMs
  }

  static func isFresh(_ entry: MemoryEntry, nowMs: Double) -> Bool {
    entry.updated > 0 && (nowMs - entry.updated) <= MemoryTiming.freshMs
  }

  static func matchesStatus(_ entry: MemoryEntry, filter: MemoryStatusFilter?, nowMs: Double) -> Bool {
    guard let filter else { return true }
    switch filter {
    case .stale: return isStale(entry, nowMs: nowMs)
    case .fresh: return isFresh(entry, nowMs: nowMs)
    }
  }

  static func matchesQuery(_ entry: MemoryEntry, query: String) -> Bool {
    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).localizedLowercase
    guard !needle.isEmpty else { return true }
    let fields = [entry.title, entry.description, entry.topic, entry.why, entry.how, entry.ref]
    return fields.contains { $0.localizedLowercase.contains(needle) }
  }

  /// Mirrors `textExcerpt` in `commodore-memory.tsx`.
  static func textExcerpt(_ text: String, query: String, before: Int = 16, after: Int = 28) -> String? {
    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).localizedLowercase
    guard !needle.isEmpty else { return nil }
    let lower = text.localizedLowercase
    guard lower.count == text.count, let matchRange = lower.range(of: needle) else { return nil }

    let chars = Array(text)
    let matchStart = lower.distance(from: lower.startIndex, to: matchRange.lowerBound)
    let matchLen = lower.distance(from: matchRange.lowerBound, to: matchRange.upperBound)

    var start = max(0, matchStart - before)
    var end = min(chars.count, matchStart + matchLen + after)

    if start > 0 {
      var spaceIdx: Int?
      var i = start
      while i >= max(0, start - 8) {
        if i < chars.count && chars[i] == " " {
          spaceIdx = i
          break
        }
        i -= 1
      }
      if let spaceIdx {
        start = min(chars.count, spaceIdx + 1)
      }
    }
    if end < chars.count {
      var spaceIdx: Int?
      var i = end
      while i <= min(chars.count - 1, end + 8) {
        if chars[i] == " " {
          spaceIdx = i
          break
        }
        i += 1
      }
      if let spaceIdx {
        end = spaceIdx
      }
    }

    guard start <= end else { return nil }
    let prefix = start > 0 ? "…" : ""
    let suffix = end < chars.count ? "…" : ""
    return "\(prefix)\(String(chars[start..<end]))\(suffix)"
  }

  /// Mirrors `MemoryRowNote` + `memoryExcerpt` in `commodore-mobile-memory.tsx`.
  /// Returns an excerpt when the match occurred outside title/description.
  static func rowExcerpt(for entry: MemoryEntry, query: String) -> MemoryExcerpt? {
    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).localizedLowercase
    guard !needle.isEmpty else { return nil }
    if entry.description.localizedLowercase.contains(needle) { return nil }
    if entry.title.localizedLowercase.contains(needle) { return nil }

    let candidates: [(MemoryExcerptField, String)] = [
      (.summary, entry.description),
      (.why, entry.why),
      (.how, entry.how),
      (.ref, entry.ref),
    ]
    for (field, value) in candidates {
      if let snippet = textExcerpt(value, query: needle) {
        return MemoryExcerpt(field: field, text: snippet)
      }
    }
    return nil
  }

  /// Returns non-overlapping character ranges in `text` matching `query` case-insensitively.
  /// Mirrors `MemoryHighlight` safety check when lowercase length diverges (e.g. Turkish `İ`).
  static func highlightRanges(in text: String, query: String) -> [Range<String.Index>] {
    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).localizedLowercase
    guard !needle.isEmpty else { return [] }
    let lower = text.localizedLowercase
    guard lower.count == text.count else { return [] }

    var ranges: [Range<String.Index>] = []
    var searchStart = lower.startIndex
    while searchStart < lower.endIndex,
          let found = lower.range(of: needle, range: searchStart..<lower.endIndex) {
      let startOffset = lower.distance(from: lower.startIndex, to: found.lowerBound)
      let endOffset = lower.distance(from: lower.startIndex, to: found.upperBound)
      let origStart = text.index(text.startIndex, offsetBy: startOffset)
      let origEnd = text.index(text.startIndex, offsetBy: endOffset)
      ranges.append(origStart..<origEnd)
      searchStart = found.upperBound
    }
    return ranges
  }

  /// Mirrors `memoryLinks` in `commodore-memory.tsx` (outgoing + incoming bidirectional links).
  static func relatedLinks(for entry: MemoryEntry, in entries: [MemoryEntry]) -> [MemoryEntry] {
    var seen: Set<String> = [entry.ref]
    var out: [MemoryEntry] = []

    for ref in entry.links {
      guard !seen.contains(ref), let found = entries.first(where: { $0.ref == ref }) else { continue }
      seen.insert(found.ref)
      out.append(found)
    }
    for candidate in entries {
      guard !seen.contains(candidate.ref) else { continue }
      if candidate.links.contains(entry.ref) {
        seen.insert(candidate.ref)
        out.append(candidate)
      }
    }
    return out
  }

  /// Other memories citing at least one of the same source objectives (excluding self and explicit links).
  static func sharedObjectiveEntries(
    for entry: MemoryEntry,
    in entries: [MemoryEntry],
    excluding linkedRefs: Set<String>
  ) -> [MemoryEntry] {
    let ownSourceIds = Set(entry.sources.map(\.objectiveId))
    guard !ownSourceIds.isEmpty else { return [] }
    return entries.filter { candidate in
      candidate.ref != entry.ref
        && !linkedRefs.contains(candidate.ref)
        && candidate.sources.contains { ownSourceIds.contains($0.objectiveId) }
    }
  }

  static func entriesForSource(objectiveId: String, in entries: [MemoryEntry]) -> [MemoryEntry] {
    entries.filter { entry in
      entry.sources.contains { $0.objectiveId == objectiveId }
    }
  }

  static func groupBranches(
    entries: [MemoryEntry],
    query: String,
    statusFilter: MemoryStatusFilter?,
    nowMs: Double
  ) -> [MemoryBranchGroup] {
    let visible = entries.filter { entry in
      matchesStatus(entry, filter: statusFilter, nowMs: nowMs) && matchesQuery(entry, query: query)
    }
    return MemoryBranch.allCases.compactMap { branch in
      let inBranch = visible.filter { $0.branch == branch }
      guard !inBranch.isEmpty else { return nil }
      var seenTopics: [String] = []
      var seenSet: Set<String> = []
      for item in inBranch {
        if seenSet.insert(item.topic).inserted {
          seenTopics.append(item.topic)
        }
      }
      let topics = seenTopics.map { topic in
        MemoryTopicGroup(
          branch: branch,
          topic: topic,
          entries: inBranch.filter { $0.topic == topic }
        )
      }
      return MemoryBranchGroup(branch: branch, count: inBranch.count, topics: topics)
    }
  }

  static func formatDay(_ timestampMs: Double) -> String {
    guard timestampMs > 0 else { return "--" }
    let date = Date(timeIntervalSince1970: timestampMs / 1000)
    let comps = Calendar.current.dateComponents([.month, .day], from: date)
    return String(format: "%02d-%02d", comps.month ?? 0, comps.day ?? 0)
  }

  static func formatDayTime(_ timestampMs: Double) -> String {
    guard timestampMs > 0 else { return "--" }
    let date = Date(timeIntervalSince1970: timestampMs / 1000)
    let comps = Calendar.current.dateComponents([.month, .day, .hour, .minute], from: date)
    return String(
      format: "%02d-%02d %02d:%02d",
      comps.month ?? 0,
      comps.day ?? 0,
      comps.hour ?? 0,
      comps.minute ?? 0
    )
  }
}
