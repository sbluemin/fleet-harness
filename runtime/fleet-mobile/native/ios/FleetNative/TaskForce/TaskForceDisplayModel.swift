import Foundation

struct TaskforceReadCursor: Codable, Equatable, Sendable {
  let seq: Int
  let readCommodoreCount: Int
}

/// Room bookkeeping (creation, joins, resumed discussion, unknown codes) stays in the ledger and is not drawn.
func isShownInTaskforceRoom(_ entry: TaskForceEntry) -> Bool {
  guard entry.kind == "system" else { return true }
  return ["chain-paused", "close-proposed", "closed", "reopened", "topic-changed"].contains(entry.code)
}

func isCountableTaskforceReply(_ entry: TaskForceEntry) -> Bool {
  entry.kind == "commodore" && !entry.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
}

func replySourceSeq(_ entry: TaskForceEntry) -> Int? { entry.replyTo ?? entry.respondingTo }

func extractTaskforceExcerpt(_ text: String, maxChars: Int = 42) -> String {
  for line in ConversationQuoteCodec.preview(text).split(whereSeparator: \.isNewline) {
    let clean = String(line)
      .replacingOccurrences(of: #"^\s*(?:>\s?|#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)"#, with: "", options: .regularExpression)
      .replacingOccurrences(of: #"[*`~_]"#, with: "", options: .regularExpression)
      .split(whereSeparator: \.isWhitespace).joined(separator: " ")
    guard !clean.isEmpty else { continue }
    if clean.utf16.count <= maxChars { return clean }
    // Keep a complete grapheme at the UTF-16 truncation boundary.
    var prefix = ""
    for character in clean {
      guard prefix.utf16.count + character.utf16.count <= max(1, maxChars - 1) else { break }
      prefix.append(character)
    }
    return prefix.trimmingCharacters(in: .whitespaces) + "…"
  }
  return ""
}

func computeReadCommodoreCountAtSeq(_ entries: [TaskForceEntry], total: Int, seq: Int) -> Int {
  max(0, total - entries.lazy.filter { $0.seq > seq && isCountableTaskforceReply($0) }.count)
}

func computeTaskforceUnreadCount(_ summary: TaskForceSummary, cursor: TaskforceReadCursor?) -> Int {
  guard let cursor, summary.lastSeq > cursor.seq else { return 0 }
  return max(0, summary.counts.commodore - cursor.readCommodoreCount)
}

struct TaskForceSupersedes {
  var supersededBy: [Int: Int] = [:]
  var groupsByTargetSeq: [Int: [TaskForceEntry]] = [:]
  var foldedEntryToTarget: [Int: Int] = [:]
  var anchorBeforeSeq: [Int: Int] = [:]
}

func analyzeTaskforceSupersedes(_ entries: [TaskForceEntry]) -> TaskForceSupersedes {
  let bySeq = Dictionary(uniqueKeysWithValues: entries.map { ($0.seq, $0) })
  var result = TaskForceSupersedes()
  for entry in entries where entry.kind == "person" {
    guard let target = entry.supersedes, target < entry.seq, result.supersededBy[target] == nil,
          bySeq[target] == nil || bySeq[target]?.kind == "person" else { continue }
    result.supersededBy[target] = entry.seq
  }
  guard !result.supersededBy.isEmpty else { return result }
  for entry in entries where entry.kind == "commodore" && (isCountableTaskforceReply(entry) || !entry.images.isEmpty) {
    var visited: Set<Int> = [entry.seq]
    var cursor = replySourceSeq(entry)
    while let seq = cursor, visited.insert(seq).inserted {
      if let replacement = result.supersededBy[seq] {
        result.groupsByTargetSeq[seq, default: []].append(entry)
        result.foldedEntryToTarget[entry.seq] = seq
        result.anchorBeforeSeq[replacement] = seq
        break
      }
      guard let parent = bySeq[seq], parent.kind == "commodore" else { break }
      cursor = replySourceSeq(parent)
    }
  }
  return result
}

enum TaskForceMemberStatus: CaseIterable, Sendable { case reviewing, waiting, failed, silent }

func computeTaskforceMemberStatuses(
  members: [String], entries: [TaskForceEntry], status: TaskForceJudging, chainPaused: Bool
) -> [TaskForceMemberStatus: [String]] {
  var common = 0
  var cutoff: [String: Int] = [:]
  for entry in entries {
    if entry.kind == "person" || entry.kind == "admiral" { common = max(common, entry.at) }
    if entry.kind == "commodore", let author = entry.commodoreId {
      for id in entry.mentions + [author] { cutoff[id] = max(cutoff[id] ?? 0, entry.at) }
    }
  }
  let judging = chainPaused ? [] : status.judging
  let reviewing = chainPaused ? [] : status.reviewing
  var seen = Set<String>()
  var groups: [TaskForceMemberStatus: [String]] = [:]
  for id in members + judging where seen.insert(id).inserted {
    let outcome = status.outcomes[id]
    let fresh = (outcome?.at ?? -1) >= max(common, cutoff[id] ?? 0)
    let kind: TaskForceMemberStatus
    if reviewing.contains(id) { kind = .reviewing }
    else if fresh && outcome?.outcome == .failed { kind = .failed }
    else if judging.contains(id) { kind = .waiting }
    else if fresh && outcome?.outcome == .silent { kind = .silent }
    else { continue }
    groups[kind, default: []].append(id)
  }
  return groups
}

func shouldShowTaskforceRecipients(_ entry: TaskForceEntry, members: [String]) -> Bool {
  let others = Set(members.filter { $0 != entry.commodoreId })
  return !entry.mentions.isEmpty && Set(entry.mentions) != others
}
