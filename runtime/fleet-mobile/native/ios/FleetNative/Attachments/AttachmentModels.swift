import Foundation

/// Mirrors `MAX_COMMODORE_MESSAGE_IMAGES` (15) and `MAX_COMMODORE_MESSAGE_IMAGE_BYTES` (8 MiB).
struct AttachmentLimits: Equatable, Sendable {
  static let maxCommodoreImages = 15
  static let maxCommodoreTotalBytes = 8 * 1024 * 1024
  /// Upper bound accepted for a single server preview payload (`MAX_LAUNCH_ATTACHMENT_BYTES`).
  static let maxPreviewBytes = 10 * 1024 * 1024
  /// Maximum raw bytes read from picker before transcoding/downsampling.
  static let maxPickerInputBytes = 16 * 1024 * 1024

  static let `default` = AttachmentLimits(
    maxCount: maxCommodoreImages,
    maxTotalBytes: maxCommodoreTotalBytes,
    maxSingleImageBytes: maxCommodoreTotalBytes
  )

  let maxCount: Int
  let maxTotalBytes: Int
  let maxSingleImageBytes: Int

  init(
    maxCount: Int = AttachmentLimits.maxCommodoreImages,
    maxTotalBytes: Int = AttachmentLimits.maxCommodoreTotalBytes,
    maxSingleImageBytes: Int = AttachmentLimits.maxCommodoreTotalBytes
  ) {
    self.maxCount = min(AttachmentLimits.maxCommodoreImages, max(1, maxCount))
    self.maxTotalBytes = min(AttachmentLimits.maxCommodoreTotalBytes, max(1, maxTotalBytes))
    self.maxSingleImageBytes = min(self.maxTotalBytes, max(1, maxSingleImageBytes))
  }
}

/// Image formats accepted by Fleet Console's magic-byte sniffer (`sniffLaunchAttachmentImage`).
enum AttachmentImageFormat: String, Equatable, Sendable, CaseIterable {
  case png
  case jpeg
  case gif
  case webp

  var mimeType: String {
    switch self {
    case .png: return "image/png"
    case .jpeg: return "image/jpeg"
    case .gif: return "image/gif"
    case .webp: return "image/webp"
    }
  }

  var fileExtension: String {
    switch self {
    case .png: return "png"
    case .jpeg: return "jpg"
    case .gif: return "gif"
    case .webp: return "webp"
    }
  }
}

enum AttachmentValidationError: Error, Equatable, Sendable {
  case emptyData
  case unsupportedFormat
  case countLimitExceeded(max: Int)
  case byteBudgetExceeded(maxBytes: Int)
  case serverRejected(code: String)
  case uploadFailed
  case transportUnavailable
}

enum AttachmentUploadState: Equatable, Sendable {
  case ready
  case uploading
  case uploaded(id: String)
  case failed(AttachmentValidationError)

  var uploadedId: String? {
    if case .uploaded(let id) = self { return id }
    return nil
  }

  var isUploading: Bool {
    if case .uploading = self { return true }
    return false
  }

  var failure: AttachmentValidationError? {
    if case .failed(let error) = self { return error }
    return nil
  }
}

struct AttachmentDraftItem: Identifiable, Equatable, Sendable {
  let id: UUID
  let data: Data
  let format: AttachmentImageFormat
  let fileName: String?
  var state: AttachmentUploadState
  private(set) var original: Original?

  struct Original: Equatable, Sendable {
    let data: Data
    let format: AttachmentImageFormat
    let fileName: String?
  }

  /// A new ID isolates replacement uploads and send receipts from the old bytes.
  func replacing(with edit: Data?, available: Int) throws -> Self {
    let source = original ?? Original(data: data, format: format, fileName: fileName)
    guard let edit else {
      guard source.data.count <= available else {
        throw AttachmentValidationError.byteBudgetExceeded(maxBytes: available)
      }
      return Self(data: source.data, format: source.format, fileName: source.fileName)
    }
    guard let normalized = AttachmentWire.normalizePickerImageData(edit, maxBytes: available) else {
      throw AttachmentValidationError.byteBudgetExceeded(maxBytes: available)
    }
    var next = Self(data: normalized.data, format: normalized.format)
    next.original = source
    return next
  }

  var byteCount: Int { data.count }
  var uploadedId: String? { state.uploadedId }

  init(
    id: UUID = UUID(),
    data: Data,
    format: AttachmentImageFormat,
    fileName: String? = nil,
    state: AttachmentUploadState = .ready
  ) {
    self.id = id
    self.data = data
    self.format = format
    self.fileName = fileName
    self.state = state
  }
}

enum AttachmentPreviewTarget: Hashable, Sendable {
  /// `poster` asks for the still image of a screen recording.
  case commodore(commodoreId: String, messageId: String, attachmentId: String, poster: Bool = false)
  case agent(attachmentId: String)
  /// An image a commander or member session looked at during its turn.
  case agentMedia(sessionId: String, mediaId: String, poster: Bool = false)
  case taskForce(taskforceId: String, seq: Int, imageId: String)
  case admiral(messageId: String, attachmentId: String)

  var attachmentId: String {
    switch self {
    case .commodore(_, _, let attachmentId, _): return attachmentId
    case .agent(let attachmentId): return attachmentId
    case .agentMedia(_, let mediaId, _): return mediaId
    case .taskForce(_, _, let imageId): return imageId
    case .admiral(_, let attachmentId): return attachmentId
    }
  }

  var cacheKey: String {
    switch self {
    case .commodore(let commodoreId, let messageId, let attachmentId, let poster):
      return "commodore:\(commodoreId):\(messageId):\(attachmentId)\(poster ? ":poster" : "")"
    case .agent(let attachmentId):
      return "agent:\(attachmentId)"
    case .agentMedia(let sessionId, let mediaId, let poster):
      return "agent-media:\(sessionId):\(mediaId)\(poster ? ":poster" : "")"
    case .taskForce(let taskforceId, let seq, let imageId):
      return "taskforce:\(taskforceId):\(seq):\(imageId)"
    case .admiral(let messageId, let attachmentId):
      return "admiral:\(messageId):\(attachmentId)"
    }
  }
}

struct AttachmentPreviewData: Equatable, Sendable {
  let data: Data
  let format: AttachmentImageFormat?

  init(data: Data, format: AttachmentImageFormat? = nil) {
    self.data = data
    self.format = format ?? AttachmentWire.sniffImageFormat(data)
  }
}

/// Wire payload fragment for `POST /api/v1/commodore/message` (`attachmentIds`).
struct AttachmentPayload: Encodable, Equatable, Sendable {
  let attachmentIds: [String]

  init(attachmentIds: [String]) {
    self.attachmentIds = attachmentIds
  }

  /// Inserts `"attachmentIds"` only when non-empty to match Fleet Console's strict schema.
  static func applyingAttachmentIds(_ ids: [String], to jsonObject: inout [String: Any]) {
    let cleaned = ids.filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    guard !cleaned.isEmpty else { return }
    jsonObject["attachmentIds"] = cleaned
  }
}
