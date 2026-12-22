import Foundation
import ImageIO
import UIKit

/// Canonical Fleet Console HTTP endpoints for image attachments.
enum AttachmentEndpoint: Equatable, Sendable {
  case upload
  case discard(id: String)
  case preview(AttachmentPreviewTarget)

  var method: String {
    switch self {
    case .upload: return "POST"
    case .discard: return "DELETE"
    case .preview: return "GET"
    }
  }

  var pathAndQuery: String {
    switch self {
    case .upload:
      return "/api/v1/agent/attachments"
    case .discard(let id):
      let encoded = AttachmentWire.encodePathSegment(id)
      return "/api/v1/agent/attachments/\(encoded)"
    case .preview(let target):
      switch target {
      case .commodore(let commodoreId, let messageId, let attachmentId, let poster):
        var components = URLComponents()
        components.path = "/api/v1/commodore/attachment"
        components.queryItems = [
          URLQueryItem(name: "commodoreId", value: commodoreId),
          URLQueryItem(name: "messageId", value: messageId),
          URLQueryItem(name: "attachmentId", value: attachmentId),
        ] + (poster ? [URLQueryItem(name: "poster", value: "1")] : [])
        return components.string ?? "/api/v1/commodore/attachment"
      case .agent(let attachmentId):
        let encoded = AttachmentWire.encodePathSegment(attachmentId)
        return "/api/v1/agent/attachments/\(encoded)/preview"
      case .agentMedia(let sessionId, let mediaId, let poster):
        var components = URLComponents()
        components.path = "/api/v1/agent/sessions/\(sessionId)/read-image"
        components.queryItems = [URLQueryItem(name: "id", value: mediaId)]
          + (poster ? [URLQueryItem(name: "poster", value: "1")] : [])
        return components.string ?? "/api/v1/agent/sessions"
      case .taskForce(let taskforceId, let seq, let imageId):
        var components = URLComponents()
        components.path = "/api/v1/taskforce/image"
        components.queryItems = [
          URLQueryItem(name: "taskforceId", value: taskforceId),
          URLQueryItem(name: "seq", value: String(seq)),
          URLQueryItem(name: "imageId", value: imageId),
        ]
        return components.string ?? "/api/v1/taskforce/image"
      case .admiral(let messageId, let attachmentId):
        var components = URLComponents()
        components.path = "/api/v1/admiral/attachment"
        components.queryItems = [
          URLQueryItem(name: "messageId", value: messageId),
          URLQueryItem(name: "attachmentId", value: attachmentId),
        ]
        return components.string ?? "/api/v1/admiral/attachment"
      }
    }
  }
}

/// Host transport port injected by Conversation / Connections.
protocol AttachmentTransport: Sendable {
  func uploadAttachment(data: Data, mimeType: String) async throws -> String
  func discardAttachment(id: String) async throws
  func fetchAttachmentPreview(_ target: AttachmentPreviewTarget) async throws -> AttachmentPreviewData
}

enum AttachmentWire {
  static let knownServerErrorCodes: Set<String> = [
    "attachment_too_large",
    "attachment_unsupported",
    "attachment_not_found",
    "attachment_limit",
    "attachment_storage_exhausted",
    "attachment_budget_exceeded",
  ]

  /// Matches `sniffLaunchAttachmentImage` in `runtime/fleet-core/features/execution/host/agent/launch-attachments.ts`.
  static func sniffImageFormat(_ data: Data) -> AttachmentImageFormat? {
    let count = data.count
    guard count >= 3 else { return nil }
    var header = [UInt8](repeating: 0, count: min(count, 12))
    data.copyBytes(to: &header, count: header.count)

    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if header.count >= 8,
       header[0] == 0x89, header[1] == 0x50, header[2] == 0x4E, header[3] == 0x47,
       header[4] == 0x0D, header[5] == 0x0A, header[6] == 0x1A, header[7] == 0x0A {
      return .png
    }
    // JPEG: FF D8 FF
    if header[0] == 0xFF, header[1] == 0xD8, header[2] == 0xFF {
      return .jpeg
    }
    // GIF87a / GIF89a: 47 49 46 38 (37|39) 61
    if header.count >= 6,
       header[0] == 0x47, header[1] == 0x49, header[2] == 0x46, header[3] == 0x38,
       (header[4] == 0x37 || header[4] == 0x39), header[5] == 0x61 {
      return .gif
    }
    // WebP: RIFF....WEBP
    if header.count >= 12,
       header[0] == 0x52, header[1] == 0x49, header[2] == 0x46, header[3] == 0x46,
       header[8] == 0x57, header[9] == 0x45, header[10] == 0x42, header[11] == 0x50 {
      return .webp
    }
    return nil
  }

  static let thumbnailMaxPixelSize: Int = 384
  static let lightboxMaxPixelSize: Int = 2048

  /// Decodes image bytes into a downsampled `UIImage` via ImageIO so full-resolution bitmaps
  /// are never allocated in memory.
  static func decodeDownsampledImage(from data: Data, maxPixelSize: Int) -> UIImage? {
    guard !data.isEmpty,
          data.count <= AttachmentLimits.maxPickerInputBytes,
          maxPixelSize > 0 else {
      return nil
    }
    let sourceOptions: [CFString: Any] = [
      kCGImageSourceShouldCache: false,
    ]
    guard let source = CGImageSourceCreateWithData(data as CFData, sourceOptions as CFDictionary) else {
      return nil
    }
    let thumbnailOptions: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
    ]
    guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbnailOptions as CFDictionary) else {
      return nil
    }
    return UIImage(cgImage: cgImage)
  }

  /// Accepts raw PNG/JPEG/GIF/WebP directly; transcodes HEIC/HEIF or oversized static images
  /// through bounded downsampling into JPEG (or PNG fallback) within `maxBytes`.
  static func normalizePickerImageData(
    _ data: Data,
    maxBytes: Int = AttachmentLimits.default.maxSingleImageBytes
  ) -> (data: Data, format: AttachmentImageFormat)? {
    guard !data.isEmpty, data.count <= AttachmentLimits.maxPickerInputBytes else { return nil }
    if let detected = sniffImageFormat(data) {
      if data.count <= maxBytes {
        return (data, detected)
      }
      // Preserve GIF animation if it fits; otherwise reject oversized GIFs rather than flattening.
      if detected == .gif {
        return nil
      }
    }

    guard let image = decodeDownsampledImage(from: data, maxPixelSize: lightboxMaxPixelSize) else {
      return nil
    }
    for quality in [CGFloat(0.88), 0.75, 0.60, 0.45] {
      if let jpeg = image.jpegData(compressionQuality: quality), jpeg.count <= maxBytes {
        return (jpeg, .jpeg)
      }
    }
    if let png = image.pngData(), png.count <= maxBytes {
      return (png, .png)
    }
    return nil
  }

  static func isValidAttachmentId(_ id: String) -> Bool {
    UUID(uuidString: id) != nil
  }

  static func decodeServerErrorCode(from body: Data) -> String? {
    guard let object = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
          let code = object["error"] as? String,
          !code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      return nil
    }
    return code
  }

  static func decodeUploadId(status: Int, body: Data) throws -> String {
    guard (200...299).contains(status) else {
      if let code = decodeServerErrorCode(from: body) {
        throw AttachmentValidationError.serverRejected(code: code)
      }
      throw AttachmentValidationError.uploadFailed
    }
    guard let object = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
          let id = object["id"] as? String,
          isValidAttachmentId(id) else {
      throw AttachmentValidationError.uploadFailed
    }
    return id
  }

  static func encodePathSegment(_ value: String) -> String {
    var allowed = CharacterSet.urlPathAllowed
    allowed.remove(charactersIn: "/?&=#%")
    return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
  }
}
