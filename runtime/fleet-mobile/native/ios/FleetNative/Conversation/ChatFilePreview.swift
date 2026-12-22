import UIKit

enum ChatFileScope: Equatable, Sendable {
  case commodore(String, [CommodoreTheaterSummary])
  case objective(String)

  static func speaker(_ id: String, access: ConsoleAccessGrade, members: [String],
                      roster: [CommodoreSummary]) -> Self? {
    guard access == .full, !id.isEmpty, members.contains(id) else { return nil }
    return .commodore(id, roster.first { $0.commodoreId == id }?.theaters ?? [])
  }

  /// A relative path needs exactly one Theater, even if all the others are unavailable.
  /// For absolute paths the host must verify unique ownership across the whole list.
  func body(for file: MarkdownFileRef) -> [String: String]? {
    switch self {
    case .objective(let id):
      return ["objectiveId": id, "path": file.path]
    case .commodore(let id, let theaters):
      if file.isAbsolute {
        guard theaters.contains(where: { $0.status == "available" }) else { return nil }
        return ["commodoreId": id, "path": file.path]
      }
      guard theaters.count == 1, let only = theaters.first, only.status == "available" else { return nil }
      return ["commodoreId": id, "theaterId": only.theaterId, "path": file.path]
    }
  }
}

enum ChatFileIssue: String, Sendable {
  case outsideTheater = "outside_theater"
  case notFound = "not_found"
  case tooLarge = "too_large"
  case unsupported, localOnly, ambiguous, failed, readOnly

  func message(korean: Bool) -> String {
    switch self {
    case .outsideTheater: return korean ? "작전 구역 밖의 경로는 열 수 없어요." : "Paths outside this Theater cannot be opened."
    case .notFound: return korean ? "경로를 찾거나 읽지 못했어요. 위치와 권한을 확인해 주세요." : "Could not find or read this path. Check its location and permissions."
    case .tooLarge: return korean ? "미리보기 크기 한도를 넘은 파일이에요." : "This file is too large to preview."
    case .unsupported: return korean ? "여기서는 이 파일 열기를 지원하지 않아요." : "Opening this file isn’t supported here."
    case .localOnly: return korean ? "로컬 데스크톱에서만 기본 앱으로 열 수 있어요." : "Only the local Desktop can open this document in its default app."
    case .ambiguous: return korean ? "이 파일을 열 작전 구역을 하나로 특정할 수 없어요." : "Couldn’t identify a single available Theater for this file."
    case .failed: return korean ? "파일을 열지 못했어요" : "Couldn’t open the file"
    case .readOnly: return korean ? "읽기 전용 세션에서는 파일을 열 수 없어요." : "Files can’t be opened in a read-only session."
    }
  }
}

enum ChatFilePreview: Sendable {
  case text(String, lines: [Substring])
  case image(UIImage, data: Data)
  case issue(ChatFileIssue)

  private struct Payload: Decodable {
    let kind: String
    let text, mime, base64, reason: String?
  }

  static func decode(_ response: ConsoleJSONResponse) -> Self {
    if response.status == 403 {
      let code = ObjectiveFilesContract.parseServerErrorCode(response.body)
      return .issue(code == "monitoring_read_only" ? .readOnly : .outsideTheater)
    }
    guard (200...299).contains(response.status) else { return .issue(.unsupported) }
    guard let payload = try? JSONDecoder().decode(Payload.self, from: response.body) else { return .issue(.failed) }
    switch payload.kind {
    case "text":
      guard let text = payload.text else { return .issue(.failed) }
      guard text.utf8.count <= 1024 * 1024 else { return .issue(.tooLarge) }
      return .text(text, lines: text.split(omittingEmptySubsequences: false) { $0 == "\n" || $0 == "\r\n" })
    case "document":
      return .issue(.localOnly)
    case "error":
      guard let reason = payload.reason else { return .issue(.failed) }
      switch ChatFileIssue(rawValue: reason) {
      case .outsideTheater: return .issue(.outsideTheater)
      case .notFound: return .issue(.notFound)
      case .tooLarge: return .issue(.tooLarge)
      default: return .issue(.unsupported)
      }
    case "image":
      guard let mime = payload.mime, let encoded = payload.base64 else { return .issue(.failed) }
      let limit = 4 * 1024 * 1024
      guard encoded.utf8.count <= ((limit + 2) / 3) * 4 else { return .issue(.tooLarge) }
      guard let data = Data(base64Encoded: encoded) else { return .issue(.failed) }
      guard data.count <= limit else { return .issue(.tooLarge) }
      guard matchesImage(data, mime: mime) else { return .issue(.unsupported) }
      guard let image = AttachmentWire.decodeDownsampledImage(from: data, maxPixelSize: AttachmentWire.lightboxMaxPixelSize)
      else { return .issue(.failed) }
      return .image(image, data: data)
    default:
      return .issue(.failed)
    }
  }

  private static func matchesImage(_ data: Data, mime: String) -> Bool {
    switch mime {
    case "image/bmp": return data.starts(with: "BM".utf8)
    case "image/x-icon": return data.starts(with: [0, 0, 1, 0])
    case "image/avif":
      guard data.count >= 16, data[4..<8].elementsEqual("ftyp".utf8) else { return false }
      let size = data.prefix(4).reduce(0) { ($0 << 8) | Int($1) }
      guard size >= 16, size <= data.count else { return false }
      return stride(from: 8, through: size - 4, by: 4).contains { offset in
        guard offset != 12 else { return false } // minor version, not a brand
        let brand = data[offset..<(offset + 4)]
        return brand.elementsEqual("avif".utf8) || brand.elementsEqual("avis".utf8)
      }
    default:
      return AttachmentWire.sniffImageFormat(data)?.mimeType == mime
    }
  }
}

extension ConsoleSessionHandle {
  func chatFilePreview(_ file: MarkdownFileRef, scope: ChatFileScope) async throws -> ChatFilePreview {
    guard let body = scope.body(for: file) else { return .issue(.ambiguous) }
    let response = try await post(.chatFilePreview, body: JSONEncoder().encode(body))
    return await Task.detached(priority: .userInitiated) { ChatFilePreview.decode(response) }.value
  }
}
