import PhotosUI
import SwiftUI
import UIKit

// MARK: - Brief Markdown & Image Attachments (B-23)

struct ObjectiveBriefMarkdownView: View {
  let markdown: String
  let isExpanded: Bool
  let strings: ObjectiveStrings
  let onToggleExpand: () -> Void

  private var shouldAllowToggle: Bool {
    markdown.count > 220 || markdown.split(separator: "\n", omittingEmptySubsequences: false).count > 4
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Group {
        if shouldAllowToggle && !isExpanded {
          MarkdownProseView(
            markdown: markdown,
            fontSize: 15,
            foreground: FleetPalette.text,
            labels: OpenUILabels(korean: strings.isKorean)
          )
          .frame(maxHeight: 118, alignment: .top)
          .clipped()
          .overlay(alignment: .bottom) {
            LinearGradient(
              colors: [MobileHomePalette.canvas.opacity(0), MobileHomePalette.canvas],
              startPoint: .top,
              endPoint: .bottom
            )
            .frame(height: 28)
            .allowsHitTesting(false)
          }
        } else {
          MarkdownProseView(
            markdown: markdown,
            fontSize: 15,
            foreground: FleetPalette.text,
            labels: OpenUILabels(korean: strings.isKorean)
          )
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityIdentifier("objectiveBriefMarkdown")

      if shouldAllowToggle {
        Button(action: onToggleExpand) {
          HStack(spacing: 4) {
            Text(isExpanded ? strings.showLess : strings.showMore)
              .fleetFont(.caption1, weight: .medium)
            Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
              .font(.caption2.weight(.semibold))
          }
          .foregroundStyle(FleetPalette.secondary)
        }
        .accessibilityIdentifier("objectiveBriefToggle")
      }
    }
  }
}

struct ObjectiveNoteAttachmentsView: View {
  static let maxAttachments = 20

  @ObservedObject var store: ObjectiveBrowserStore
  let target: ObjectiveTargetKey
  let objective: ObjectiveItem
  let canMutate: Bool
  let strings: ObjectiveStrings
  let onOpenAttachment: (ObjectiveAttachment) -> Void
  let onRequestDelete: (ObjectiveAttachment) -> Void

  @State private var pickedItems: [PhotosPickerItem] = []
  @State private var isUploading = false
  @State private var uploadError: String?

  private var remainingSlots: Int {
    max(0, Self.maxAttachments - objective.attachments.count)
  }

  private var canUpload: Bool {
    canMutate && !objective.isDone && !objective.isArchived && remainingSlots > 0 && !isUploading && !store.isMutating
  }

  private var canDelete: Bool {
    canMutate && !objective.isDone && !objective.isArchived && !isUploading && !store.isMutating
  }

  var body: some View {
    let attachments = objective.attachments
    if !attachments.isEmpty || (canMutate && !objective.isDone && !objective.isArchived) {
      VStack(alignment: .leading, spacing: 8) {
        HStack(spacing: 8) {
          Text(strings.briefAttachmentsTitle)
            .fleetFont(.caption1, weight: .semibold)
            .foregroundStyle(FleetPalette.secondary)

          Text(strings.briefAttachmentsCountLabel(count: attachments.count, max: Self.maxAttachments))
            .fleetFont(.caption2, weight: .medium)
            .monospacedDigit()
            .foregroundStyle(FleetPalette.secondary)

          Spacer(minLength: 4)

          if canMutate && !objective.isDone && !objective.isArchived {
            if isUploading {
              HStack(spacing: 6) {
                ProgressView()
                  .controlSize(.mini)
                Text(strings.briefAttachmentUploading)
                  .fleetFont(.caption1)
                  .foregroundStyle(FleetPalette.secondary)
              }
            } else if remainingSlots > 0 {
              PhotosPicker(
                selection: $pickedItems,
                maxSelectionCount: remainingSlots,
                matching: .images
              ) {
                Label(strings.briefAttachmentAddAction, systemImage: "photo.badge.plus")
                  .fleetFont(.caption1, weight: .semibold)
              }
              .disabled(!canUpload)
              .accessibilityIdentifier("objectiveBriefAttachmentAdd")
            } else {
              Text(strings.briefAttachmentLimitReached)
                .fleetFont(.caption2)
                .foregroundStyle(FleetPalette.secondary)
            }
          }
        }

        if !attachments.isEmpty {
          ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 10) {
              ForEach(attachments) { attachment in
                ObjectiveAttachmentThumbnailCell(
                  objectiveId: objective.id,
                  attachment: attachment,
                  transport: store.detailSession,
                  canDelete: canDelete,
                  strings: strings,
                  onTap: { onOpenAttachment(attachment) },
                  onDelete: { onRequestDelete(attachment) }
                )
              }
            }
            .padding(.vertical, 2)
          }
          .accessibilityIdentifier("objectiveBriefAttachmentsStrip")
        }

        if let uploadError {
          HStack(alignment: .top, spacing: 6) {
            Image(systemName: "exclamationmark.triangle")
              .font(.caption)
              .foregroundStyle(FleetPalette.coral)
            Text(uploadError)
              .fleetFont(.caption1)
              .foregroundStyle(FleetPalette.coral)
              .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Button {
              self.uploadError = nil
            } label: {
              Image(systemName: "xmark")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(FleetPalette.secondary)
            }
            .buttonStyle(.plain)
          }
        }
      }
      .padding(.top, 4)
      .onChange(of: pickedItems) { _, items in
        guard !items.isEmpty else { return }
        let batch = items
        pickedItems = []
        Task { @MainActor in
          await uploadPickedItems(batch)
        }
      }
    }
  }

  @MainActor
  private func uploadPickedItems(_ items: [PhotosPickerItem]) async {
    guard !isUploading else { return }
    isUploading = true
    uploadError = nil
    defer { isUploading = false }

    for (index, item) in items.enumerated() {
      guard !Task.isCancelled else { return }
      do {
        guard let rawData = try await item.loadTransferable(type: Data.self), !rawData.isEmpty else {
          uploadError = strings.briefAttachmentUnsupported
          return
        }
        let prepared = Self.prepareUploadPayload(rawData: rawData, fallbackIndex: index + 1)
        guard let prepared else {
          uploadError = strings.briefAttachmentUnsupported
          return
        }
        if prepared.data.count > PinnedHTTPClient.maxAttachmentBytes {
          uploadError = strings.briefAttachmentTooLarge
          return
        }
        try await store.uploadObjectiveAttachment(
          target: target,
          name: prepared.name,
          data: prepared.data,
          mimeType: prepared.mimeType
        )
      } catch let actionError as ObjectiveActionError {
        uploadError = strings.describeActionError(actionError)
        return
      } catch is CancellationError {
        return
      } catch {
        uploadError = strings.describeTransientError(.client(.unreachable))
        return
      }
    }
  }

  private static func prepareUploadPayload(
    rawData: Data,
    fallbackIndex: Int
  ) -> (data: Data, mimeType: String, name: String)? {
    if let format = AttachmentWire.sniffImageFormat(rawData) {
      let ext: String
      switch format {
      case .png: ext = "png"
      case .jpeg: ext = "jpg"
      case .webp: ext = "webp"
      case .gif: ext = "gif"
      }
      return (rawData, format.mimeType, "image-\(fallbackIndex).\(ext)")
    }
    // Photos on iOS frequently deliver HEIC/HEIF; transcode to JPEG for the server's PNG/JPEG/WebP/GIF contract.
    if let uiImage = UIImage(data: rawData),
       let jpeg = uiImage.jpegData(compressionQuality: 0.9) {
      return (jpeg, "image/jpeg", "image-\(fallbackIndex).jpg")
    }
    return nil
  }
}

private struct ObjectiveAttachmentThumbnailCell: View {
  let objectiveId: String
  let attachment: ObjectiveAttachment
  let transport: (any ObjectiveFileTransport)?
  let canDelete: Bool
  let strings: ObjectiveStrings
  let onTap: () -> Void
  let onDelete: () -> Void

  @State private var thumbnail: UIImage?
  @State private var failed = false

  var body: some View {
    ZStack(alignment: .topTrailing) {
      Button(action: onTap) {
        ZStack(alignment: .bottomLeading) {
          Group {
            if let thumbnail {
              Image(uiImage: thumbnail)
                .resizable()
                .scaledToFill()
            } else if failed {
              Image(systemName: "photo.badge.exclamationmark")
                .font(.body)
                .foregroundStyle(FleetPalette.secondary)
            } else {
              ProgressView()
                .controlSize(.small)
            }
          }
          .frame(width: 78, height: 78)
          .background(MobileHomePalette.subtleFill)
          .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
          .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
              .strokeBorder(MobileHomePalette.hairline, lineWidth: 1)
          )

          Text("#\(attachment.n)")
            .fleetFont(.caption2, weight: .semibold)
            .monospacedDigit()
            .foregroundStyle(.white)
            .padding(.horizontal, 5)
            .padding(.vertical, 2)
            .background(Color.black.opacity(0.68), in: Capsule())
            .padding(5)
        }
      }
      .buttonStyle(.plain)
      .accessibilityLabel("\(strings.briefAttachmentBadge(attachment.n)), \(attachment.name)")
      .accessibilityIdentifier("objectiveBriefAttachment_\(attachment.id)")

      if canDelete {
        Button(action: onDelete) {
          Image(systemName: "xmark.circle.fill")
            .font(.system(size: 18, weight: .semibold))
            .symbolRenderingMode(.palette)
            .foregroundStyle(.white, Color.black.opacity(0.75))
        }
        .buttonStyle(.plain)
        .offset(x: 5, y: -5)
        .accessibilityLabel("\(strings.briefAttachmentDeleteAction) \(attachment.name)")
        .accessibilityIdentifier("objectiveBriefAttachmentDelete_\(attachment.id)")
      }
    }
    .padding(.top, 5)
    .padding(.trailing, 5)
    .task(id: "\(objectiveId)#\(attachment.id)#\(transport?.sessionKey ?? "")") {
      await loadThumbnail()
    }
  }

  private func loadThumbnail() async {
    failed = false
    guard let transport, transport.isValid else {
      failed = true
      return
    }
    let route = ObjectiveFileRoute.attachmentFile(objectiveId: objectiveId, attachmentId: attachment.id)
    do {
      let response = try await transport.objectiveFileRead(route)
      guard !Task.isCancelled else { return }
      guard (200...299).contains(response.status),
            !response.body.isEmpty,
            AttachmentWire.sniffImageFormat(response.body) != nil else {
        failed = true
        return
      }
      let decoded = await Task.detached(priority: .utility) {
        AttachmentWire.decodeDownsampledImage(from: response.body, maxPixelSize: 240)
      }.value
      guard !Task.isCancelled else { return }
      if let decoded {
        thumbnail = decoded
      } else {
        failed = true
      }
    } catch {
      if !Task.isCancelled { failed = true }
    }
  }
}
