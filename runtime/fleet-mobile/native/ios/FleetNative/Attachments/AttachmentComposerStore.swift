import Combine
import Foundation

/// Owns composer draft attachments: validation, 15-image / 8 MiB budget enforcement,
/// background upload, removal with server discard, and send-time `attachmentIds` preparation.
@MainActor
final class AttachmentComposerStore: ObservableObject {
  @Published private(set) var items: [AttachmentDraftItem] = []
  @Published private(set) var errorMessage: String?

  let limits: AttachmentLimits
  private let strings: AttachmentStrings
  private var transport: (any AttachmentTransport)?
  private var boundSession: String?
  private var uploadTasks: [UUID: Task<String, Error>] = [:]

  init(
    limits: AttachmentLimits = .default,
    transport: (any AttachmentTransport)? = nil,
    strings: AttachmentStrings = AttachmentStrings()
  ) {
    self.limits = limits
    self.transport = transport
    self.strings = strings
  }

  deinit {
    for task in uploadTasks.values {
      task.cancel()
    }
  }

  var count: Int {
    items.count
  }

  var isEmpty: Bool {
    items.isEmpty
  }

  var totalBytes: Int {
    items.reduce(0) { $0 + $1.byteCount }
  }

  var remainingSlots: Int {
    max(0, limits.maxCount - items.count)
  }

  var remainingBytes: Int {
    max(0, limits.maxTotalBytes - totalBytes)
  }

  var canAddMore: Bool {
    remainingSlots > 0 && remainingBytes > 0
  }

  var isUploading: Bool {
    items.contains { $0.state.isUploading }
  }

  var hasFailedUploads: Bool {
    items.contains { $0.state.failure != nil }
  }

  var uploadedIds: [String] {
    items.compactMap(\.uploadedId)
  }

  /// Uploaded IDs belong to the login that made them. A new login uploads the kept images again.
  func bind(_ next: any AttachmentTransport, sessionKey: String) {
    guard transport == nil || boundSession != sessionKey else { return }
    boundSession = sessionKey
    transport = next
    restartUploads()
  }

  /// A message whose receipt never arrived may have claimed these IDs. Keep the images, not the IDs.
  func restartUploads() {
    for task in uploadTasks.values { task.cancel() }
    uploadTasks.removeAll()
    errorMessage = nil
    for item in items { _ = startUpload(for: item.id) }
  }

  /// Drops the images a recorded message carried and keeps any added since.
  func releaseSent(_ uploadedIds: [String]) {
    clearSentItems(ids: Set(items.filter { $0.uploadedId.map(uploadedIds.contains) == true }.map(\.id)))
  }

  func clearError() {
    errorMessage = nil
  }

  /// Validates and appends picked images. Starts background upload immediately when transport is configured.
  @discardableResult
  func addRawImages(_ images: [(data: Data, fileName: String?)]) -> [AttachmentDraftItem] {
    guard !images.isEmpty else { return [] }
    errorMessage = nil

    var added: [AttachmentDraftItem] = []
    var firstError: AttachmentValidationError?
    var runningCount = items.count
    var runningBytes = totalBytes

    for entry in images {
      if runningCount >= limits.maxCount {
        firstError = firstError ?? .countLimitExceeded(max: limits.maxCount)
        break
      }
      if entry.data.isEmpty {
        firstError = firstError ?? .emptyData
        continue
      }

      guard let normalized = AttachmentWire.normalizePickerImageData(
        entry.data,
        maxBytes: limits.maxSingleImageBytes
      ) else {
        let err: AttachmentValidationError = entry.data.count > limits.maxSingleImageBytes
          ? .byteBudgetExceeded(maxBytes: limits.maxTotalBytes)
          : .unsupportedFormat
        firstError = firstError ?? err
        continue
      }

      if runningBytes + normalized.data.count > limits.maxTotalBytes {
        firstError = firstError ?? .byteBudgetExceeded(maxBytes: limits.maxTotalBytes)
        continue
      }

      let draft = AttachmentDraftItem(
        data: normalized.data,
        format: normalized.format,
        fileName: entry.fileName,
        state: .ready
      )
      items.append(draft)
      added.append(draft)
      runningCount += 1
      runningBytes += normalized.data.count

      if transport != nil {
        _ = startUpload(for: draft.id)
      }
    }

    if let firstError {
      errorMessage = strings.errorMessage(for: firstError)
    }
    return added
  }

  func replace(id: UUID, edit: Data?) throws {
    guard let index = items.firstIndex(where: { $0.id == id }) else { throw CancellationError() }
    let previous = items[index]
    let available = min(limits.maxSingleImageBytes, remainingBytes + previous.byteCount)
    let next = try previous.replacing(with: edit, available: available)
    items[index] = next
    errorMessage = nil
    uploadTasks.removeValue(forKey: id)?.cancel()
    if let uploadedId = previous.uploadedId, let transport {
      Task { try? await transport.discardAttachment(id: uploadedId) }
    }
    if transport != nil { startUpload(for: next.id) }
  }

  func remove(id: UUID) {
    uploadTasks[id]?.cancel()
    uploadTasks.removeValue(forKey: id)

    guard let index = items.firstIndex(where: { $0.id == id }) else { return }
    let removed = items.remove(at: index)
    if let uploadedId = removed.uploadedId, let transport {
      Task {
        try? await transport.discardAttachment(id: uploadedId)
      }
    }
  }

  func retryUpload(id: UUID) {
    errorMessage = nil
    _ = startUpload(for: id)
  }

  /// Clears local draft items after the server has accepted `POST /api/v1/commodore/message`.
  /// Does not issue `DELETE` because the server has already claimed these IDs.
  func clearAfterSend() {
    for task in uploadTasks.values {
      task.cancel()
    }
    uploadTasks.removeAll()
    items.removeAll()
    errorMessage = nil
  }

  /// Clears only the specific draft items that were included in a confirmed send,
  /// preserving any newly added items if the user edited attachments concurrently.
  func clearSentItems(ids sentIds: Set<UUID>) {
    guard !sentIds.isEmpty else { return }
    for id in sentIds {
      uploadTasks.removeValue(forKey: id)?.cancel()
    }
    items.removeAll { sentIds.contains($0.id) }
    if items.isEmpty {
      errorMessage = nil
    }
  }

  /// Cancels in-flight uploads and best-effort discards any already-uploaded IDs on the server.
  func discardAll() {
    for task in uploadTasks.values {
      task.cancel()
    }
    uploadTasks.removeAll()
    let idsToDiscard = uploadedIds
    items.removeAll()
    errorMessage = nil

    if !idsToDiscard.isEmpty, let transport {
      Task {
        for uploadedId in idsToDiscard {
          try? await transport.discardAttachment(id: uploadedId)
        }
      }
    }
  }

  /// Ensures every draft attachment is uploaded and returns ordered server attachment IDs.
  func prepareAttachmentIdsForSend() async throws -> [String] {
    guard !items.isEmpty else { return [] }
    guard transport != nil else {
      let err = AttachmentValidationError.transportUnavailable
      errorMessage = strings.errorMessage(for: err)
      throw err
    }

    var resolvedIds: [String] = []
    resolvedIds.reserveCapacity(items.count)

    let snapshot = items
    for item in snapshot {
      if let uploadedId = item.uploadedId {
        resolvedIds.append(uploadedId)
        continue
      }
      let task = uploadTasks[item.id] ?? startUpload(for: item.id)
      guard let task else {
        let err = AttachmentValidationError.uploadFailed
        errorMessage = strings.errorMessage(for: err)
        throw err
      }
      do {
        let id = try await task.value
        resolvedIds.append(id)
      } catch {
        let mapped = mapError(error)
        errorMessage = strings.errorMessage(for: mapped)
        throw mapped
      }
    }
    return resolvedIds
  }

  @discardableResult
  private func startUpload(for itemId: UUID) -> Task<String, Error>? {
    guard let index = items.firstIndex(where: { $0.id == itemId }) else { return nil }
    guard let transport else {
      let err = AttachmentValidationError.transportUnavailable
      items[index].state = .failed(err)
      errorMessage = strings.errorMessage(for: err)
      return nil
    }

    let payload = items[index].data
    let mimeType = items[index].format.mimeType
    items[index].state = .uploading

    uploadTasks[itemId]?.cancel()
    let task = Task<String, Error> { [weak self] in
      do {
        let uploadedId = try await transport.uploadAttachment(data: payload, mimeType: mimeType)
        guard !Task.isCancelled else {
          try? await transport.discardAttachment(id: uploadedId)
          throw CancellationError()
        }
        self?.finishUpload(itemId: itemId, result: .success(uploadedId))
        return uploadedId
      } catch is CancellationError {
        throw CancellationError()
      } catch {
        guard !Task.isCancelled else { throw CancellationError() }
        self?.finishUpload(itemId: itemId, result: .failure(error))
        throw error
      }
    }
    uploadTasks[itemId] = task
    return task
  }

  private func finishUpload(itemId: UUID, result: Result<String, Error>) {
    uploadTasks.removeValue(forKey: itemId)
    guard let index = items.firstIndex(where: { $0.id == itemId }) else {
      if case .success(let orphanedId) = result, let transport {
        Task { try? await transport.discardAttachment(id: orphanedId) }
      }
      return
    }
    switch result {
    case .success(let id):
      items[index].state = .uploaded(id: id)
    case .failure(let error):
      let mapped = mapError(error)
      items[index].state = .failed(mapped)
      errorMessage = strings.errorMessage(for: mapped)
    }
  }

  private func mapError(_ error: Error) -> AttachmentValidationError {
    if let validation = error as? AttachmentValidationError {
      return validation
    }
    return .uploadFailed
  }
}
