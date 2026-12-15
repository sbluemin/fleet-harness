import Foundation

struct AttachmentStrings: Sendable {
  let isKorean: Bool

  init(locale: Locale = .current) {
    let code = locale.language.languageCode?.identifier.lowercased()
    self.isKorean = code == "ko" || locale.identifier.lowercased().hasPrefix("ko")
  }

  init(isKorean: Bool) {
    self.isKorean = isKorean
  }

  var addImageLabel: String { isKorean ? "이미지 첨부" : "Attach images" }
  var removeImageLabel: String { isKorean ? "첨부 제거" : "Remove attachment" }
  var retryUploadLabel: String { isKorean ? "업로드 다시 시도" : "Retry upload" }
  var uploadingLabel: String { isKorean ? "업로드 중" : "Uploading" }
  var uploadFailedLabel: String { isKorean ? "업로드 실패" : "Upload failed" }
  var closeLightboxLabel: String { isKorean ? "미리보기 닫기" : "Close preview" }
  var previewUnavailableLabel: String { isKorean ? "미리보기를 불러올 수 없어요" : "Preview unavailable" }
  var loadingPreviewLabel: String { isKorean ? "이미지 불러오는 중…" : "Loading image…" }
  var dismissErrorLabel: String { isKorean ? "오류 닫기" : "Dismiss error" }
  var imagePreviewTitle: String { isKorean ? "첨부 이미지" : "Attached image" }

  func summaryText(count: Int, maxCount: Int, totalBytes: Int, maxTotalBytes: Int) -> String {
    let used = Self.formatMegabytes(totalBytes)
    let limit = Self.formatMegabytes(maxTotalBytes)
    return isKorean
      ? "\(count)/\(maxCount)장 · \(used) / \(limit)"
      : "\(count)/\(maxCount) · \(used) / \(limit)"
  }

  func errorMessage(for error: AttachmentValidationError) -> String {
    switch error {
    case .emptyData:
      return isKorean ? "비어 있는 이미지는 첨부할 수 없어요." : "Empty images can't be attached."
    case .unsupportedFormat:
      return isKorean
        ? "PNG, JPEG, GIF, WebP 이미지만 첨부할 수 있어요."
        : "Only PNG, JPEG, GIF, and WebP images are supported."
    case .countLimitExceeded(let max):
      return isKorean
        ? "이미지는 한 번에 최대 \(max)장까지 첨부할 수 있어요."
        : "You can attach up to \(max) images per message."
    case .byteBudgetExceeded(let maxBytes):
      let limit = Self.formatMegabytes(maxBytes)
      return isKorean
        ? "첨부 이미지 총 용량은 \(limit)를 넘을 수 없어요."
        : "Total attached image size can't exceed \(limit)."
    case .serverRejected(let code):
      return serverErrorMessage(code: code)
    case .uploadFailed:
      return isKorean
        ? "이미지를 업로드하지 못했어요. 다시 시도해 주세요."
        : "Couldn't upload the image. Please try again."
    case .transportUnavailable:
      return isKorean
        ? "현재 세션에서는 이미지를 업로드할 수 없어요."
        : "Image upload isn't available in this session."
    }
  }

  private func serverErrorMessage(code: String) -> String {
    switch code {
    case "attachment_too_large":
      return isKorean ? "이미지 파일 크기가 허용 한도를 초과했어요." : "The image exceeds the maximum file size."
    case "attachment_unsupported":
      return isKorean ? "지원하지 않는 이미지 형식이에요." : "Unsupported image format."
    case "attachment_limit":
      return isKorean
        ? "첨부 가능한 최대 장수(15장)를 초과했어요."
        : "Attachment count limit (15) exceeded."
    case "attachment_budget_exceeded":
      return isKorean
        ? "메시지 첨부 총 용량(8 MB)을 초과했어요."
        : "Total attachment budget (8 MB) exceeded."
    case "attachment_storage_exhausted":
      return isKorean
        ? "서버 임시 첨부 공간이 가득 찼어요. 잠시 후 다시 시도해 주세요."
        : "Server attachment storage is full. Please try again shortly."
    case "attachment_not_found":
      return isKorean
        ? "만료되었거나 찾을 수 없는 첨부예요. 다시 첨부해 주세요."
        : "Attachment expired or not found. Please attach it again."
    default:
      return isKorean
        ? "첨부 처리에 실패했어요 (\(code))."
        : "Attachment failed (\(code))."
    }
  }

  static func formatMegabytes(_ bytes: Int) -> String {
    let mb = Double(bytes) / (1024.0 * 1024.0)
    if mb >= 1.0 {
      return String(format: "%.1f MB", mb)
    }
    let kb = max(1, bytes / 1024)
    return "\(kb) KB"
  }
}
