package com.dotobokuri.fleet.nativeapp.attachments

import java.util.Locale

class AttachmentStrings(locale: Locale? = null) {
  internal val isKo: Boolean = (locale ?: Locale.getDefault()).language.lowercase(Locale.ROOT) == "ko"

  val addImageLabel: String get() = if (isKo) "이미지 첨부" else "Attach images"
  val removeImageLabel: String get() = if (isKo) "첨부 제거" else "Remove attachment"
  val retryUploadLabel: String get() = if (isKo) "업로드 다시 시도" else "Retry upload"
  val uploadingLabel: String get() = if (isKo) "업로드 중" else "Uploading"
  val uploadFailedLabel: String get() = if (isKo) "업로드 실패" else "Upload failed"
  val closeLightboxLabel: String get() = if (isKo) "미리보기 닫기" else "Close preview"
  val previewUnavailableLabel: String get() = if (isKo) "미리보기를 불러올 수 없어요" else "Preview unavailable"
  val loadingPreviewLabel: String get() = if (isKo) "이미지 불러오는 중…" else "Loading image…"
  val dismissErrorLabel: String get() = if (isKo) "오류 닫기" else "Dismiss error"
  val imagePreviewTitle: String get() = if (isKo) "첨부 이미지" else "Attached image"
  val pickerUnavailableMessage: String
    get() = if (isKo) "사진 선택기를 열 수 없어요. 다시 시도해 주세요." else "Couldn't open the photo picker. Please try again."

  fun summaryText(count: Int, maxCount: Int, totalBytes: Int, maxTotalBytes: Int): String {
    val used = formatMegabytes(totalBytes)
    val limit = formatMegabytes(maxTotalBytes)
    return if (isKo) "$count/${maxCount}장 · $used / $limit" else "$count/$maxCount · $used / $limit"
  }

  fun errorMessage(error: AttachmentValidationError): String = when (error) {
    AttachmentValidationError.EmptyData ->
      if (isKo) "비어 있는 이미지는 첨부할 수 없어요." else "Empty images can't be attached."
    AttachmentValidationError.UnsupportedFormat ->
      if (isKo) "PNG, JPEG, GIF, WebP 이미지만 첨부할 수 있어요."
      else "Only PNG, JPEG, GIF, and WebP images are supported."
    is AttachmentValidationError.CountLimitExceeded ->
      if (isKo) "이미지는 한 번에 최대 ${error.max}장까지 첨부할 수 있어요."
      else "You can attach up to ${error.max} images per message."
    is AttachmentValidationError.ByteBudgetExceeded -> {
      val limit = formatMegabytes(error.maxBytes)
      if (isKo) "첨부 이미지 총 용량은 ${limit}를 넘을 수 없어요."
      else "Total attached image size can't exceed $limit."
    }
    is AttachmentValidationError.ServerRejected -> serverErrorMessage(error.code)
    AttachmentValidationError.UploadFailed ->
      if (isKo) "이미지를 업로드하지 못했어요. 다시 시도해 주세요."
      else "Couldn't upload the image. Please try again."
    AttachmentValidationError.TransportUnavailable ->
      if (isKo) "현재 세션에서는 이미지를 업로드할 수 없어요."
      else "Image upload isn't available in this session."
  }

  private fun serverErrorMessage(code: String): String = when (code) {
    "attachment_too_large" ->
      if (isKo) "이미지 파일 크기가 허용 한도를 초과했어요." else "The image exceeds the maximum file size."
    "attachment_unsupported" ->
      if (isKo) "지원하지 않는 이미지 형식이에요." else "Unsupported image format."
    "attachment_limit" ->
      if (isKo) "첨부 가능한 최대 장수(15장)를 초과했어요." else "Attachment count limit (15) exceeded."
    "attachment_budget_exceeded" ->
      if (isKo) "메시지 첨부 총 용량(8 MB)을 초과했어요." else "Total attachment budget (8 MB) exceeded."
    "attachment_storage_exhausted" ->
      if (isKo) "서버 임시 첨부 공간이 가득 찼어요. 잠시 후 다시 시도해 주세요."
      else "Server attachment storage is full. Please try again shortly."
    "attachment_not_found" ->
      if (isKo) "만료되었거나 찾을 수 없는 첨부예요. 다시 첨부해 주세요."
      else "Attachment expired or not found. Please attach it again."
    else ->
      if (isKo) "첨부 처리에 실패했어요 ($code)." else "Attachment failed ($code)."
  }

  companion object {
    fun formatMegabytes(bytes: Int): String {
      val mb = bytes.toDouble() / (1024.0 * 1024.0)
      if (mb >= 1.0) {
        return String.format(Locale.US, "%.1f MB", mb)
      }
      val kb = maxOf(1, bytes / 1024)
      return "$kb KB"
    }
  }
}
