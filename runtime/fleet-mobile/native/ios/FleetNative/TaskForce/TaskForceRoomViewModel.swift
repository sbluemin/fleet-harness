import Combine
import Foundation

enum TaskForceHomeFace: Equatable, Sendable, Identifiable {
  case commodore(CommodoreSummary)
  case taskForce(TaskForceSummary)

  var id: String {
    switch self {
    case .commodore(let c): return "cm:\(c.commodoreId)"
    case .taskForce(let tf): return "tf:\(tf.id)"
    }
  }

  var rawId: String {
    switch self {
    case .commodore(let c): return c.commodoreId
    case .taskForce(let tf): return tf.id
    }
  }

  var recentTimestampMs: Int {
    switch self {
    case .commodore(let c):
      guard let at = c.last?.at, at.isFinite, at > 0 else { return 0 }
      return Int(at)
    case .taskForce(let tf):
      return tf.preview?.at ?? tf.createdAt
    }
  }
}

enum TaskForceHomeOrdering {
  static let splitRecentLimit = 8

  static func mixedList(
    commodores: [CommodoreSummary],
    taskForces: [TaskForceSummary],
    order: [String]
  ) -> [TaskForceHomeFace] {
    var rank: [String: Int] = [:]
    for (idx, id) in order.enumerated() where rank[id] == nil { rank[id] = idx }
    let combined = commodores.map(TaskForceHomeFace.commodore) + taskForces.map(TaskForceHomeFace.taskForce)
    return combined.enumerated().sorted { lhs, rhs in
      let l = rank[lhs.element.rawId] ?? Int.max
      let r = rank[rhs.element.rawId] ?? Int.max
      return l != r ? l < r : lhs.offset < rhs.offset
    }.map(\.element)
  }

  static func recentMixed(
    commodores: [CommodoreSummary],
    taskForces: [TaskForceSummary],
    limit: Int = splitRecentLimit
  ) -> [TaskForceHomeFace] {
    let items = commodores.filter { ($0.last?.at ?? 0) > 0 }.map(TaskForceHomeFace.commodore)
      + taskForces.filter { ($0.preview?.at ?? $0.createdAt) > 0 }.map(TaskForceHomeFace.taskForce)
    return Array(
      items.enumerated().sorted { lhs, rhs in
        let l = lhs.element.recentTimestampMs
        let r = rhs.element.recentTimestampMs
        return l != r ? l > r : lhs.offset < rhs.offset
      }
      .prefix(max(0, limit))
      .map(\.element)
    )
  }
}

@MainActor
final class TaskForceRoomViewModel: ObservableObject {
  struct PendingSend: Equatable, Sendable {
    let clientSendId: UUID
    let text: String
    let mentions: [String]
    let images: [AttachmentDraftItem]
  }

  struct FailedSend: Equatable, Sendable, Identifiable {
    let id: UUID
    let text: String
    let mentions: [String]
    let images: [AttachmentDraftItem]
    let uncertain: Bool
  }

  enum SendError: Equatable, Sendable {
    case failed, uncertain, invalid, readOnly, unavailable
    case staleRecipients([String])
  }

  let roomId: String
  let canSendPermission: Bool
  let markdownImageLoader: MarkdownImageLoader?

  @Published private(set) var room: TaskForceSummary?
  @Published private(set) var entries: [TaskForceEntry] = []
  @Published private(set) var hasMore = false
  @Published private(set) var judging: [String] = []
  @Published private(set) var isLoaded = false
  @Published private(set) var isLoading = false
  @Published private(set) var isLoadingOlder = false
  @Published private(set) var loadError = false
  @Published private(set) var isUnavailable = false
  @Published private(set) var isHidden = false

  @Published var draftText = ""
  @Published private(set) var selectedMentionIds: [String] = []
  @Published private(set) var draftImages: [AttachmentDraftItem] = []
  @Published var imageError: String? = nil
  @Published private(set) var pendingSend: PendingSend?
  @Published private(set) var failedSend: FailedSend?
  @Published private(set) var sendError: SendError?

  private var imageCache: [String: Data] = [:]
  private var imageCacheOrder: [String] = []
  private var imageCacheBytes = 0
  private static let maxCachedImages = 24
  private static let maxCachedImageBytes = 24 * 1024 * 1024

  private let api: any TaskForceAPI
  private let isCurrent: @MainActor () -> Bool

  private var judgingAt = -1
  private var stateRevision: UInt64 = 0
  private var judgingRevision: UInt64 = 0
  private var settledOrder: [UUID] = []
  private var settledSet: Set<UUID> = []
  private static let maxSettledIds = 64
  private var restoredDraftSource: PendingSend?
  private var activeLoadTask: Task<Void, Never>?
  private var activeOlderTask: Task<Void, Never>?

  init(
    roomId: String,
    initialSummary: TaskForceSummary? = nil,
    api: any TaskForceAPI,
    canSend: Bool = true,
    markdownImageLoader: MarkdownImageLoader? = nil,
    isCurrent: @escaping @MainActor () -> Bool
  ) {
    self.roomId = roomId
    self.api = api
    self.canSendPermission = canSend
    self.markdownImageLoader = markdownImageLoader
    self.isCurrent = isCurrent
    if let initialSummary, initialSummary.id == roomId {
      self.room = initialSummary
      self.judging = initialSummary.judging
    }
    if !isCurrent() { hideAsNonCurrent() }
  }

  var currentMemberIds: [String] { room?.members ?? [] }

  var staleMentionIds: [String] {
    guard !selectedMentionIds.isEmpty else { return [] }
    let active = Set(currentMemberIds)
    return selectedMentionIds.filter { !active.contains($0) }
  }

  var hasStaleMentions: Bool { !staleMentionIds.isEmpty }
  var isVisible: Bool { !isHidden && !isUnavailable }

  var canSubmitDraft: Bool {
    canSendPermission && isLoaded && isVisible && isCurrent() && room != nil
      && pendingSend == nil && !hasStaleMentions
      && !draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  func refreshVisibility() {
    if !isCurrent() { hideAsNonCurrent() }
  }

  private func clearTransientAndBodyState() {
    isLoading = false
    isLoadingOlder = false
    entries = []
    judging = []
    hasMore = false
    draftText = ""
    selectedMentionIds = []
    draftImages = []
    imageError = nil
    imageCache.removeAll()
    imageCacheOrder.removeAll()
    imageCacheBytes = 0
    pendingSend = nil
    failedSend = nil
    restoredDraftSource = nil
    activeLoadTask?.cancel(); activeLoadTask = nil
    activeOlderTask?.cancel(); activeOlderTask = nil
  }

  func addDraftImages(_ rawImages: [(data: Data, fileName: String?)]) {
    guard canSendPermission, isVisible, isCurrent() else { return }
    imageError = nil
    let limits = AttachmentLimits.default
    var runningBytes = draftImages.reduce(0) { $0 + $1.byteCount }
    for entry in rawImages {
      if draftImages.count >= limits.maxCount {
        imageError = AttachmentStrings(isKorean: FleetAppLanguage.isKorean)
          .errorMessage(for: .countLimitExceeded(max: limits.maxCount))
        break
      }
      guard !entry.data.isEmpty else { continue }
      guard let normalized = AttachmentWire.normalizePickerImageData(entry.data, maxBytes: limits.maxSingleImageBytes) else {
        let err: AttachmentValidationError = entry.data.count > limits.maxSingleImageBytes
          ? .byteBudgetExceeded(maxBytes: limits.maxTotalBytes)
          : .unsupportedFormat
        imageError = AttachmentStrings(isKorean: FleetAppLanguage.isKorean).errorMessage(for: err)
        continue
      }
      if runningBytes + normalized.data.count > limits.maxTotalBytes {
        imageError = AttachmentStrings(isKorean: FleetAppLanguage.isKorean)
          .errorMessage(for: .byteBudgetExceeded(maxBytes: limits.maxTotalBytes))
        continue
      }
      draftImages.append(AttachmentDraftItem(
        data: normalized.data,
        format: normalized.format,
        fileName: entry.fileName,
        state: .ready
      ))
      runningBytes += normalized.data.count
    }
  }

  func removeDraftImage(id: UUID) {
    draftImages.removeAll { $0.id == id }
    if draftImages.isEmpty { imageError = nil }
  }

  func loadImage(seq: Int, imageId: String) async -> Data? {
    let expectedRoomId = roomId
    guard isCurrent(), isVisible, !isUnavailable, !imageId.isEmpty else { return nil }
    let key = "\(expectedRoomId):\(seq):\(imageId)"
    if let cached = imageCache[key] { return cached }
    do {
      let data = try await api.loadImage(taskforceId: expectedRoomId, seq: seq, imageId: imageId)
      guard isCurrent(), isVisible, !isUnavailable, roomId == expectedRoomId else { return nil }
      if data.count <= Self.maxCachedImageBytes {
        if let existing = imageCache.removeValue(forKey: key) {
          imageCacheBytes -= existing.count
          imageCacheOrder.removeAll { $0 == key }
        }
        while !imageCacheOrder.isEmpty && (imageCacheOrder.count >= Self.maxCachedImages || imageCacheBytes + data.count > Self.maxCachedImageBytes) {
          let oldest = imageCacheOrder.removeFirst()
          if let evicted = imageCache.removeValue(forKey: oldest) {
            imageCacheBytes -= evicted.count
          }
        }
        imageCache[key] = data
        imageCacheOrder.append(key)
        imageCacheBytes += data.count
      }
      return data
    } catch {
      return nil
    }
  }

  private func hideAsNonCurrent() {
    isHidden = true
    room = nil
    isLoaded = false
    loadError = false
    sendError = nil
    clearTransientAndBodyState()
  }

  private func markUnavailable() {
    isUnavailable = true
    isHidden = true
    room = nil
    isLoaded = false
    loadError = false
    clearTransientAndBodyState()
    sendError = .unavailable
  }

  func load() async {
    guard isCurrent() else { hideAsNonCurrent(); return }
    guard !isUnavailable else { return }
    if let activeLoadTask { await activeLoadTask.value; return }
    let task = Task<Void, Never> { @MainActor [weak self] in
      guard let self else { return }
      await self.performRead(before: nil)
    }
    activeLoadTask = task
    await task.value
    activeLoadTask = nil
  }

  func loadOlder() async {
    guard isCurrent() else { hideAsNonCurrent(); return }
    guard !isUnavailable, hasMore, let oldestSeq = entries.first?.seq else { return }
    if let activeOlderTask { await activeOlderTask.value; return }
    let task = Task<Void, Never> { @MainActor [weak self] in
      guard let self else { return }
      await self.performRead(before: oldestSeq)
    }
    activeOlderTask = task
    await task.value
    activeOlderTask = nil
  }

  private func performRead(before: Int?) async {
    guard isCurrent() else { hideAsNonCurrent(); return }
    let isOlder = before != nil
    if isOlder { isLoadingOlder = true } else { isLoading = true; loadError = false }
    let startStateRev = stateRevision
    let startJudgingRev = judgingRevision
    defer { if isOlder { isLoadingOlder = false } else { isLoading = false } }

    do {
      let page = try await api.read(id: roomId, before: before)
      guard isCurrent() else { hideAsNonCurrent(); return }
      guard !isUnavailable else { return }
      guard page.room.id == roomId else { loadError = true; return }

      adoptRoomIfNotSuperseded(page.room, startStateRev: startStateRev)
      mergeEntries(page.entries)
      if judgingRevision == startJudgingRev || page.judgingAt > judgingAt {
        judging = page.room.judging
        judgingAt = max(judgingAt, page.judgingAt)
      }
      if isOlder || !isLoaded { hasMore = page.hasMore }
      isLoaded = true
      loadError = false
    } catch let failure as TaskForceFailure {
      guard isCurrent() else { hideAsNonCurrent(); return }
      if case .unavailable = failure { markUnavailable() } else { loadError = true }
    } catch is CancellationError {
      return
    } catch {
      guard isCurrent() else { hideAsNonCurrent(); return }
      loadError = true
    }
  }

  func handleReconnect() async {
    guard isCurrent() else { hideAsNonCurrent(); return }
    guard !isUnavailable else { return }
    judging = []
    judgingAt = -1
    await load()
  }

  func toggleMention(id: String) {
    if let idx = selectedMentionIds.firstIndex(of: id) {
      selectedMentionIds.remove(at: idx)
    } else if currentMemberIds.contains(id) {
      selectedMentionIds.append(id)
    }
    clearStaleErrorIfResolved()
  }

  func removeMention(id: String) {
    selectedMentionIds.removeAll { $0 == id }
    clearStaleErrorIfResolved()
  }

  func clearMentions() {
    selectedMentionIds = []
    clearStaleErrorIfResolved()
  }

  private func clearStaleErrorIfResolved() {
    if case .staleRecipients = sendError, !hasStaleMentions { sendError = nil }
  }

  func send() async {
    guard isCurrent() else { hideAsNonCurrent(); return }
    guard !isUnavailable else { sendError = .unavailable; return }
    guard canSendPermission else { sendError = .readOnly; return }
    guard isLoaded, isVisible, room != nil, pendingSend == nil else { return }

    let stale = staleMentionIds
    if !stale.isEmpty { sendError = .staleRecipients(stale); return }

    let trimmed = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }

    let submission = PendingSend(
      clientSendId: UUID(),
      text: trimmed,
      mentions: selectedMentionIds,
      images: draftImages
    )
    pendingSend = submission
    sendError = nil
    imageError = nil
    failedSend = nil
    restoredDraftSource = nil
    draftText = ""
    selectedMentionIds = []
    draftImages = []
    await dispatchSend(submission)
  }

  func retryFailedSend() async {
    guard isCurrent() else { hideAsNonCurrent(); return }
    guard !isUnavailable else { sendError = .unavailable; return }
    guard canSendPermission else { sendError = .readOnly; return }
    guard isLoaded, isVisible, pendingSend == nil, let failed = failedSend else { return }

    let active = Set(currentMemberIds)
    let stale = failed.mentions.filter { !active.contains($0) }
    if !stale.isEmpty { sendError = .staleRecipients(stale); return }

    let submission = PendingSend(
      clientSendId: UUID(),
      text: failed.text,
      mentions: failed.mentions,
      images: failed.images
    )
    failedSend = nil
    sendError = nil
    restoredDraftSource = nil
    pendingSend = submission
    await dispatchSend(submission)
  }

  func discardFailedSend() {
    failedSend = nil
    restoredDraftSource = nil
    if case .failed = sendError { sendError = nil }
    if case .uncertain = sendError { sendError = nil }
    if case .invalid = sendError { sendError = nil }
  }

  private func dispatchSend(_ submission: PendingSend) async {
    let startStateRev = stateRevision
    let wireImages: [TaskForcePostImage] = submission.images.enumerated().map { idx, item in
      let baseName = item.fileName?.trimmingCharacters(in: .whitespacesAndNewlines)
      let name = (baseName?.isEmpty == false ? baseName! : "image-\(idx + 1).\(item.format.fileExtension)")
      return TaskForcePostImage(
        name: String(name.prefix(128)),
        mime: item.format.mimeType,
        dataBase64: item.data.base64EncodedString()
      )
    }
    do {
      let receipt = try await api.post(
        id: roomId,
        text: submission.text,
        mentions: submission.mentions,
        images: wireImages,
        clientSendId: submission.clientSendId
      )
      guard isCurrent() else { hideAsNonCurrent(); return }
      guard !isUnavailable else { return }
      let alreadySettled = settledSet.contains(submission.clientSendId)
      guard receipt.room.id == roomId else {
        if !alreadySettled {
          handleSendFailure(submission: submission, reason: .invalid, uncertain: true)
        }
        return
      }
      recordSettled(submission.clientSendId)
      adoptRoomIfNotSuperseded(receipt.room, startStateRev: startStateRev)
      mergeEntries([receipt.entry])
      if pendingSend?.clientSendId == submission.clientSendId {
        pendingSend = nil
        sendError = nil
      }
    } catch let failure as TaskForceFailure {
      guard isCurrent() else { hideAsNonCurrent(); return }
      if settledSet.contains(submission.clientSendId) {
        if pendingSend?.clientSendId == submission.clientSendId { pendingSend = nil }
        return
      }
      switch failure {
      case .unavailable: markUnavailable()
      case .invalid: handleSendFailure(submission: submission, reason: .invalid, uncertain: false)
      case .failed: handleSendFailure(submission: submission, reason: .uncertain, uncertain: true)
      }
    } catch {
      guard isCurrent() else { hideAsNonCurrent(); return }
      if settledSet.contains(submission.clientSendId) {
        if pendingSend?.clientSendId == submission.clientSendId { pendingSend = nil }
        return
      }
      handleSendFailure(submission: submission, reason: .uncertain, uncertain: true)
    }
  }

  private func handleSendFailure(submission: PendingSend, reason: SendError, uncertain: Bool) {
    if pendingSend?.clientSendId == submission.clientSendId { pendingSend = nil }
    sendError = reason
    let userEditedDraft = !draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      || !selectedMentionIds.isEmpty
      || !draftImages.isEmpty
    if !userEditedDraft {
      draftText = submission.text
      selectedMentionIds = submission.mentions
      draftImages = submission.images
      restoredDraftSource = submission
      failedSend = nil
    } else {
      restoredDraftSource = nil
      failedSend = FailedSend(
        id: submission.clientSendId,
        text: submission.text,
        mentions: submission.mentions,
        images: submission.images,
        uncertain: uncertain
      )
    }
  }

  func receive(_ event: TaskForceEvent) {
    guard isCurrent() else { hideAsNonCurrent(); return }
    guard !isUnavailable else { return }

    switch event {
    case .state(let summary):
      guard summary.id == roomId else { return }
      if room == nil || summary.lastSeq >= (room?.lastSeq ?? -1) {
        stateRevision &+= 1
        room = mergedRoomSummary(existing: room, incoming: summary)
        if hasStaleMentions { sendError = .staleRecipients(staleMentionIds) }
      }

    case .ledger(let id, let entry, let clientSendId):
      guard id == roomId else { return }
      mergeEntries([entry])
      if entry.kind == "person", let clientSendId {
        recordSettled(clientSendId)
        if pendingSend?.clientSendId == clientSendId {
          pendingSend = nil
          sendError = nil
        }
        if failedSend?.id == clientSendId {
          failedSend = nil
          if case .uncertain = sendError { sendError = nil }
          if case .failed = sendError { sendError = nil }
        }
        if let restored = restoredDraftSource, restored.clientSendId == clientSendId {
          restoredDraftSource = nil
          if draftText == restored.text && selectedMentionIds == restored.mentions {
            draftText = ""
            selectedMentionIds = []
            if case .uncertain = sendError { sendError = nil }
            if case .failed = sendError { sendError = nil }
          }
        }
      }

    case .judging(let id, let members, let at):
      guard id == roomId, at >= judgingAt else { return }
      judgingRevision &+= 1
      judgingAt = at
      judging = members

    case .removed(let id):
      guard id == roomId else { return }
      markUnavailable()
    }
  }

  private func adoptRoomIfNotSuperseded(_ incoming: TaskForceSummary, startStateRev: UInt64) {
    let existingLastSeq = room?.lastSeq ?? -1
    if room == nil || incoming.lastSeq > existingLastSeq
      || (stateRevision == startStateRev && incoming.lastSeq >= existingLastSeq)
    {
      room = mergedRoomSummary(existing: room, incoming: incoming)
      if hasStaleMentions { sendError = .staleRecipients(staleMentionIds) }
    }
  }

  private func recordSettled(_ id: UUID) {
    guard settledSet.insert(id).inserted else { return }
    settledOrder.append(id)
    if settledOrder.count > Self.maxSettledIds {
      let evicted = settledOrder.removeFirst()
      settledSet.remove(evicted)
    }
  }

  private func mergeEntries(_ incoming: [TaskForceEntry]) {
    guard !incoming.isEmpty else { return }
    var bySeq = Dictionary(uniqueKeysWithValues: entries.map { ($0.seq, $0) })
    for entry in incoming { bySeq[entry.seq] = entry }
    entries = bySeq.values.sorted { $0.seq < $1.seq }
  }

  private func mergedRoomSummary(existing: TaskForceSummary?, incoming: TaskForceSummary) -> TaskForceSummary {
    TaskForceSummary(
      id: incoming.id,
      name: incoming.name,
      topic: incoming.topic,
      members: incoming.members,
      createdAt: incoming.createdAt,
      lastSeq: max(incoming.lastSeq, existing?.lastSeq ?? incoming.lastSeq),
      judging: incoming.judging.isEmpty && existing != nil ? (existing?.judging ?? []) : incoming.judging,
      preview: incoming.preview ?? existing?.preview
    )
  }
}
