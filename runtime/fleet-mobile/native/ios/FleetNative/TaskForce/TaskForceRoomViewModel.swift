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
  typealias PendingSend = TaskForceDraft.Submission
  typealias FailedSend = TaskForceDraft.Submission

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
  @Published private(set) var status = TaskForceJudging(judging: [], at: -1)
  var judging: [String] { room?.chainPaused == true ? [] : status.judging }
  var memberStatuses: [TaskForceMemberStatus: [String]] {
    computeTaskforceMemberStatuses(members: currentMemberIds, entries: entries, status: status,
                                   chainPaused: room?.chainPaused == true)
  }
  @Published private(set) var readCursor: TaskforceReadCursor?
  @Published private(set) var boundarySeq: Int?
  var unreadCount: Int { room.map { computeTaskforceUnreadCount($0, cursor: readCursor) } ?? 0 }
  var firstUnread: Int? {
    guard let readCursor else { return nil }
    return entries.first { $0.seq > readCursor.seq && isCountableTaskforceReply($0) }?.seq
  }
  private(set) var folds = TaskForceSupersedes()
  private(set) var bySeq: [Int: TaskForceEntry] = [:]
  var latestPerson: TaskForceEntry? { entries.last { $0.kind == "person" } }
  var followingLatest = true
  private let store: TaskForceRoomStore
  private let onRead: () -> Void
  @Published private(set) var isLoaded = false
  @Published private(set) var isLoading = false
  @Published private(set) var isLoadingOlder = false
  @Published private(set) var loadError = false
  @Published private(set) var isUnavailable = false
  @Published private(set) var isHidden = false

  private let draft: TaskForceDraft
  private var draftChanges: AnyCancellable?
  var document: ComposerDocument {
    get { isVisible ? draft.content.document : ComposerDocument() }
    set {
      guard isVisible, isCurrent() else { return }
      draft.content.document = newValue
    }
  }
  var supersedesSeq: Int? {
    get { isVisible ? draft.content.supersedes : nil }
    set { if isVisible && isCurrent() { draft.content.supersedes = newValue } }
  }
  var quotes: [ConversationQuote] {
    get { isVisible ? draft.content.quotes : [] }
    set {
      guard canSendPermission, isCurrent(), isVisible else { return }
      draft.content.quotes = newValue
    }
  }
  var draftImages: [AttachmentDraftItem] { isVisible ? draft.content.images : [] }
  @Published var imageError: String?
  var pendingSend: PendingSend? { isVisible ? draft.pending : nil }
  var failedSend: FailedSend? { isVisible ? draft.failed : nil }
  var sendError: SendError? {
    if isUnavailable { return .unavailable }
    if !canSendPermission { return .readOnly }
    if hasStaleMentions { return .staleRecipients(staleMentionIds) }
    return isVisible ? draft.error : nil
  }

  private var imageCache: [String: Data] = [:]
  private var imageCacheOrder: [String] = []
  private var imageCacheBytes = 0
  private static let maxCachedImages = 24
  private static let maxCachedImageBytes = 24 * 1024 * 1024

  private let api: any TaskForceAPI
  private let isCurrent: @MainActor () -> Bool

  private var stateRevision: UInt64 = 0
  private var activeLoadTask: Task<Void, Never>?
  private var activeOlderTask: Task<Void, Never>?

  init(
    roomId: String,
    initialSummary: TaskForceSummary? = nil,
    api: any TaskForceAPI,
    canSend: Bool = true,
    markdownImageLoader: MarkdownImageLoader? = nil,
    store: TaskForceRoomStore? = nil,
    onRead: @escaping () -> Void = {},
    isCurrent: @escaping @MainActor () -> Bool
  ) {
    let store = store ?? TaskForceRoomStore()
    self.store = store
    self.onRead = onRead
    self.draft = store.draft(for: roomId)
    self.roomId = roomId
    self.api = api
    self.canSendPermission = canSend
    self.markdownImageLoader = markdownImageLoader
    self.isCurrent = isCurrent
    if let initialSummary, initialSummary.id == roomId {
      self.room = initialSummary
      status = initialSummary.status ?? TaskForceJudging(judging: initialSummary.judging, at: -1)
      store.seedReadCursorIfAbsent(initialSummary)
      readCursor = store.cursors[roomId]
    }
    draftChanges = draft.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() }
    if !isCurrent() { hideAsNonCurrent() }
  }

  var currentMemberIds: [String] { room?.members ?? [] }

  var staleMentionIds: [String] {
    let active = Set(currentMemberIds)
    return document.ids.filter { !active.contains($0) }
  }

  var hasStaleMentions: Bool { !staleMentionIds.isEmpty }
  var isVisible: Bool { !isHidden && !isUnavailable }

  var canSubmitDraft: Bool {
    canSendPermission && isLoaded && isVisible && isCurrent() && room != nil
      && pendingSend == nil && !hasStaleMentions
      && (!document.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !quotes.isEmpty)
  }

  func refreshVisibility() {
    if !isCurrent() { hideAsNonCurrent() }
  }

  private func clearTransientAndBodyState() {
    isLoading = false
    isLoadingOlder = false
    entries = []
    bySeq = [:]
    folds = TaskForceSupersedes()
    status = TaskForceJudging(judging: [], at: -1)
    hasMore = false
    draftChanges = nil
    imageError = nil
    imageCache.removeAll()
    imageCacheOrder.removeAll()
    imageCacheBytes = 0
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
      draft.content.images.append(AttachmentDraftItem(
        data: normalized.data,
        format: normalized.format,
        fileName: entry.fileName,
        state: .ready
      ))
      runningBytes += normalized.data.count
    }
  }

  func replaceDraftImage(id: UUID, edit: Data?) throws {
    guard canSendPermission, isVisible, isCurrent(),
          let index = draftImages.firstIndex(where: { $0.id == id }) else { throw CancellationError() }
    let otherBytes = draftImages.filter { $0.id != id }.reduce(0) { $0 + $1.byteCount }
    draft.content.images[index] = try draftImages[index].replacing(
      with: edit, available: AttachmentLimits.default.maxTotalBytes - otherBytes)
    imageError = nil
  }

  func removeDraftImage(id: UUID) {
    guard isCurrent(), isVisible else { return }
    draft.content.images.removeAll { $0.id == id }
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
    clearTransientAndBodyState()
  }

  private func markUnavailable() {
    isUnavailable = true
    isHidden = true
    room = nil
    isLoaded = false
    loadError = false
    clearTransientAndBodyState()
    store.remove(roomId)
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
    defer { if isOlder { isLoadingOlder = false } else { isLoading = false } }

    do {
      let page = try await api.read(id: roomId, before: before)
      guard isCurrent() else { hideAsNonCurrent(); return }
      guard !isUnavailable else { return }
      guard page.room.id == roomId else { loadError = true; return }

      adoptRoomIfNotSuperseded(page.room, startStateRev: startStateRev)
      if let room, readCursor == nil {
        store.seedReadCursorIfAbsent(room)
        readCursor = store.cursors[roomId]
      }
      mergeEntries(page.entries)
      if !isLoaded {
        boundarySeq = firstUnread
      }
      let update = page.room.status ?? TaskForceJudging(judging: page.room.judging, at: page.judgingAt)
      if update.at > status.at { status = update }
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

  func markVisible(through seq: Int) {
    guard isLoaded, isCurrent(), isVisible, let room, let entry = bySeq[seq], isCountableTaskforceReply(entry),
          seq > (readCursor?.seq ?? -1) else { return }
    let count = computeReadCommodoreCountAtSeq(entries, total: room.counts.commodore, seq: seq)
    readCursor = store.markTaskforceRead(roomId, seq: seq, count: count)
    onRead()
  }

  func loadThrough(_ seq: Int) async {
    while isCurrent(), hasMore, let oldest = entries.first?.seq, seq < oldest, !Task.isCancelled {
      await loadOlder()
      if entries.first?.seq == oldest { break }
    }
  }

  func loadFirstUnread() async -> Int? {
    while isCurrent(), hasMore, let oldest = entries.first?.seq,
          oldest > (readCursor?.seq ?? 0) + 1, !Task.isCancelled {
      await loadOlder()
      if entries.first?.seq == oldest { break }
    }
    boundarySeq = firstUnread
    return boundarySeq
  }

  func send(names: [String: String] = [:]) async {
    guard isCurrent() else { hideAsNonCurrent(); return }
    guard canSubmitDraft else { return }
    imageError = nil
    let submission = draft.begin(content: draft.content, names: names, revision: draft.revision)
    await dispatchSend(submission)
  }

  func retryFailedSend(names: [String: String] = [:]) async {
    guard isCurrent(), canSendPermission, isLoaded, isVisible, pendingSend == nil, let failed = failedSend,
          Set(failed.mentions).isSubset(of: currentMemberIds) else { return }
    let retry = draft.begin(content: failed.content, names: names, revision: failed.revision)
    await dispatchSend(retry)
  }

  func discardFailedSend() {
    guard isCurrent(), isVisible else { return }
    draft.failed = nil
    draft.error = nil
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
        text: ConversationQuoteCodec.compose(text: submission.text, quotes: submission.content.quotes),
        mentions: submission.mentions,
        images: wireImages,
        supersedes: submission.content.supersedes,
        clientSendId: submission.id
      )
      guard receipt.room.id == roomId else { throw TaskForceFailure.invalid }
      draft.settle(submission.id)
      guard isCurrent(), isVisible else { return }
      adoptRoomIfNotSuperseded(receipt.room, startStateRev: startStateRev)
      mergeEntries([receipt.entry])
    } catch TaskForceFailure.unavailable {
      // POST refusal alone is not proof of room deletion. The directory or a
      // confirmed removal owns disposal of the session's draft.
      draft.fail(submission.id, reason: .failed)
    } catch TaskForceFailure.invalid {
      draft.fail(submission.id, reason: .invalid)
    } catch {
      draft.fail(submission.id, reason: .uncertain)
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
        adopt(summary)
      }

    case .ledger(let id, let entry, let clientSendId):
      guard id == roomId else { return }
      room?.append(entry)
      mergeEntries([entry])
      if !followingLatest, isCountableTaskforceReply(entry), (boundarySeq ?? -1) <= (readCursor?.seq ?? -1) {
        boundarySeq = firstUnread
      }
      if entry.kind == "person", let clientSendId { draft.settle(clientSendId) }

    case .judging(let id, let update):
      guard id == roomId, update.at >= status.at else { return }
      status = update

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
      adopt(incoming)
    }
  }

  private func adopt(_ incoming: TaskForceSummary) {
    var next = incoming
    next.preview = next.preview ?? room?.preview
    room = next
    if let update = incoming.status, update.at > status.at { status = update }
  }

  private func mergeEntries(_ incoming: [TaskForceEntry]) {
    guard !incoming.isEmpty else { return }
    for entry in incoming { bySeq[entry.seq] = entry }
    entries = bySeq.values.sorted { $0.seq < $1.seq }
    folds = analyzeTaskforceSupersedes(entries)
  }
}
