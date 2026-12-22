import PhotosUI
import SwiftUI
import UIKit

/// Multi-select photo picker button wired to `AttachmentComposerStore`.
struct AttachmentPickerButton: View {
  @ObservedObject var store: AttachmentComposerStore
  var isEnabled: Bool = true
  var strings: AttachmentStrings = AttachmentStrings()

  @State private var isPresented = false

  var body: some View {
    let active = isEnabled && store.canAddMore
    Button { isPresented = true } label: {
      Image(systemName: "photo.badge.plus")
        .font(.system(size: 18, weight: .medium))
        .foregroundStyle(active ? Color.primary : Color.secondary.opacity(0.5))
        .frame(minWidth: 44, minHeight: 44)
        .contentShape(Rectangle())
    }
    .disabled(!active)
    .accessibilityLabel(strings.addImageLabel)
    .accessibilityIdentifier("conversationAttachmentPickerButton")
    .modifier(AttachmentPhotoPicker(isPresented: $isPresented, store: store))
  }
}

/// A picker for actions that cannot host `PhotosPicker` themselves, such as a menu or deck row.
struct AttachmentPhotoPicker: ViewModifier {
  @Binding var isPresented: Bool
  @ObservedObject var store: AttachmentComposerStore

  @State private var selectedItems: [PhotosPickerItem] = []

  func body(content: Content) -> some View {
    content
      .photosPicker(isPresented: $isPresented, selection: $selectedItems,
                    maxSelectionCount: max(1, store.remainingSlots), matching: .images, photoLibrary: .shared())
      .onChange(of: selectedItems) { _, newSelection in
        guard !newSelection.isEmpty else { return }
        let remaining = store.remainingSlots
        let picked = Array(newSelection.prefix(max(0, remaining)))
        selectedItems = []
        guard !picked.isEmpty else { return }
        Task {
          var loaded: [(data: Data, fileName: String?)] = []
          loaded.reserveCapacity(picked.count)
          for item in picked {
            if let data = try? await item.loadTransferable(type: Data.self) {
              loaded.append((data: data, fileName: item.itemIdentifier))
            }
          }
          if !loaded.isEmpty {
            store.addRawImages(loaded)
          }
        }
      }
  }
}

/// Composer thumbnail strip showing selected images, upload progress/retry, removal,
/// count/size budget summary, and tap-to-zoom lightbox.
struct AttachmentDraftStripView: View {
  @ObservedObject var store: AttachmentComposerStore
  var strings: AttachmentStrings = AttachmentStrings()
  var onSelectPreview: ((AttachmentDraftItem) -> Void)? = nil

  @State private var lightboxItem: AttachmentDraftItem?

  var body: some View {
    if !store.items.isEmpty || store.errorMessage != nil {
      VStack(alignment: .leading, spacing: 6) {
        if let errorMessage = store.errorMessage {
          HStack(alignment: .top, spacing: 6) {
            Image(systemName: "exclamationmark.triangle.fill")
              .fleetFont(.caption1)
              .foregroundStyle(.red)
              .accessibilityHidden(true)
            Text(errorMessage)
              .fleetFont(.caption1)
              .foregroundStyle(.red)
              .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Button {
              store.clearError()
            } label: {
              Image(systemName: "xmark")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(.secondary)
                .frame(minWidth: 28, minHeight: 28)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(strings.dismissErrorLabel)
          }
          .padding(.horizontal, 12)
          .accessibilityIdentifier("attachmentValidationError")
        }

        if !store.items.isEmpty {
          ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
              ForEach(store.items) { item in
                AttachmentDraftThumbnailCard(
                  item: item,
                  strings: strings,
                  onTap: {
                    if let onSelectPreview {
                      onSelectPreview(item)
                    } else {
                      lightboxItem = item
                    }
                  },
                  onRetry: { store.retryUpload(id: item.id) },
                  onRemove: { store.remove(id: item.id) }
                )
              }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 2)
          }

          Text(
            strings.summaryText(
              count: store.items.count,
              maxCount: store.limits.maxCount,
              totalBytes: store.totalBytes,
              maxTotalBytes: store.limits.maxTotalBytes
            )
          )
          .fleetFont(.caption2)
          .foregroundStyle(.secondary)
          .padding(.horizontal, 14)
          .accessibilityIdentifier("attachmentBudgetSummary")
        }
      }
      .fullScreenCover(item: $lightboxItem) { item in
        AttachmentLightboxView(
          data: item.data,
          title: item.fileName ?? strings.imagePreviewTitle,
          strings: strings
        ) {
          lightboxItem = nil
        }
      }
    }
  }
}

private struct AttachmentDraftThumbnailCard: View {
  let item: AttachmentDraftItem
  let strings: AttachmentStrings
  let onTap: () -> Void
  let onRetry: () -> Void
  let onRemove: () -> Void

  @State private var thumbnail: UIImage?

  var body: some View {
    ZStack(alignment: .topTrailing) {
      ZStack {
        Button(action: onTap) {
          if let image = thumbnail {
            Image(uiImage: image)
              .resizable()
              .scaledToFill()
              .frame(width: 68, height: 68)
              .clipped()
          } else {
            Color.secondary.opacity(0.15)
              .frame(width: 68, height: 68)
              .overlay(
                Image(systemName: "photo")
                  .foregroundStyle(.secondary)
              )
          }
        }
        .buttonStyle(.plain)

        if item.state.isUploading {
          Color.black.opacity(0.35)
            .allowsHitTesting(false)
          ProgressView()
            .tint(.white)
            .accessibilityLabel(strings.uploadingLabel)
        } else if item.state.failure != nil {
          Color.black.opacity(0.5)
          Button(action: onRetry) {
            Image(systemName: "arrow.clockwise.circle.fill")
              .font(.system(size: 22))
              .foregroundStyle(.white)
              .frame(width: 44, height: 44)
          }
          .buttonStyle(.plain)
          .accessibilityLabel(strings.retryUploadLabel)
        }
      }
      .frame(width: 68, height: 68)
      .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 12, style: .continuous)
          .strokeBorder(
            item.state.failure != nil ? Color.red : Color.primary.opacity(0.12),
            lineWidth: item.state.failure != nil ? 1.5 : 1
          )
      )

      Button(action: onRemove) {
        Image(systemName: "xmark.circle.fill")
          .font(.system(size: 18, weight: .semibold))
          .symbolRenderingMode(.palette)
          .foregroundStyle(.white, Color.black.opacity(0.75))
          .frame(width: 24, height: 24)
      }
      .buttonStyle(.plain)
      .offset(x: 4, y: -4)
      .accessibilityLabel(strings.removeImageLabel)
    }
    .padding(.top, 4)
    .padding(.trailing, 4)
    .task(id: item.id) {
      let bytes = item.data
      thumbnail = await Task.detached(priority: .userInitiated) {
        AttachmentWire.decodeDownsampledImage(from: bytes, maxPixelSize: AttachmentWire.thumbnailMaxPixelSize)
      }.value
    }
  }
}

private struct AttachmentLightboxPayload: Identifiable {
  let id: String
  let data: Data
}

/// Thumbnail strip rendered inside sent messages, with view-scoped preview state (no global cache)
/// and bounded downsampled decoding.
struct AttachmentMessageStripView: View {
  let targets: [AttachmentPreviewTarget]
  let transport: (any AttachmentTransport)?
  var strings: AttachmentStrings = AttachmentStrings()

  @State private var selectedPreview: AttachmentLightboxPayload?

  var body: some View {
    let boundedTargets = Array(targets.prefix(AttachmentLimits.maxCommodoreImages))
    if !boundedTargets.isEmpty {
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 8) {
          ForEach(boundedTargets, id: \.self) { target in
            AttachmentRemoteThumbnailView(
              target: target,
              transport: transport,
              strings: strings
            ) { data in
              selectedPreview = AttachmentLightboxPayload(id: target.cacheKey, data: data)
            }
          }
        }
        .padding(.vertical, 2)
      }
      .fullScreenCover(item: $selectedPreview) { payload in
        AttachmentLightboxView(
          data: payload.data,
          title: strings.imagePreviewTitle,
          strings: strings
        ) {
          selectedPreview = nil
        }
      }
    }
  }
}

private struct AttachmentRemoteThumbnailView: View {
  let target: AttachmentPreviewTarget
  let transport: (any AttachmentTransport)?
  let strings: AttachmentStrings
  let onOpen: (Data) -> Void

  @State private var loadedData: Data?
  @State private var thumbnail: UIImage?
  @State private var isLoading = false
  @State private var failed = false

  private var loadIdentity: String {
    if let transport, type(of: transport) is AnyClass {
      let id = ObjectIdentifier(transport as AnyObject)
      return "\(target.cacheKey)#\(id)"
    }
    return "\(target.cacheKey)#\(transport == nil ? "none" : "value")"
  }

  var body: some View {
    Group {
      if let loadedData, let image = thumbnail {
        Button {
          onOpen(loadedData)
        } label: {
          Image(uiImage: image)
            .resizable()
            .scaledToFill()
            .frame(width: 96, height: 96)
            .clipped()
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
              RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(Color.primary.opacity(0.12), lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
      } else {
        RoundedRectangle(cornerRadius: 12, style: .continuous)
          .fill(Color.secondary.opacity(0.12))
          .frame(width: 96, height: 96)
          .overlay {
            if isLoading {
              ProgressView()
                .accessibilityLabel(strings.loadingPreviewLabel)
            } else {
              VStack(spacing: 4) {
                Image(systemName: failed ? "photo.badge.exclamationmark" : "photo")
                  .foregroundStyle(.secondary)
                if failed {
                  Text(strings.previewUnavailableLabel)
                    .fleetFont(.caption2)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .lineLimit(2)
                    .padding(.horizontal, 6)
                }
              }
            }
          }
      }
    }
    .task(id: loadIdentity) {
      await loadPreview()
    }
  }

  private func loadPreview() async {
    loadedData = nil
    thumbnail = nil
    guard let transport else {
      failed = true
      return
    }
    isLoading = true
    failed = false
    defer { isLoading = false }
    do {
      let fetched = try await transport.fetchAttachmentPreview(target)
      guard !Task.isCancelled else { return }
      guard !fetched.data.isEmpty,
            fetched.data.count <= AttachmentLimits.maxPreviewBytes else {
        failed = true
        return
      }
      let decoded = await Task.detached(priority: .userInitiated) {
        AttachmentWire.decodeDownsampledImage(
          from: fetched.data,
          maxPixelSize: AttachmentWire.thumbnailMaxPixelSize
        )
      }.value
      guard !Task.isCancelled else { return }
      guard let decoded else {
        failed = true
        return
      }
      loadedData = fetched.data
      thumbnail = decoded
    } catch is CancellationError {
      return
    } catch {
      failed = true
    }
  }
}

/// Full-screen pinch/double-tap zoomable image viewer with bounded-resolution decoding.
struct AttachmentLightboxView: View {
  let data: Data
  let title: String
  var strings: AttachmentStrings = AttachmentStrings()
  let onDismiss: () -> Void

  @State private var decodedImage: UIImage?
  @State private var decodeFailed = false
  @State private var scale: CGFloat = 1
  @State private var steadyScale: CGFloat = 1
  @State private var offset: CGSize = .zero
  @State private var steadyOffset: CGSize = .zero

  var body: some View {
    ZStack(alignment: .top) {
      Color.black.ignoresSafeArea()

      if let image = decodedImage {
        GeometryReader { proxy in
          Image(uiImage: image)
            .resizable()
            .scaledToFit()
            .frame(width: proxy.size.width, height: proxy.size.height)
            .scaleEffect(scale)
            .offset(offset)
            .gesture(
              MagnificationGesture()
                .onChanged { value in
                  scale = max(1, min(4, steadyScale * value))
                }
                .onEnded { _ in
                  steadyScale = scale
                  if scale <= 1.01 {
                    withAnimation(.easeOut(duration: 0.18)) {
                      scale = 1
                      steadyScale = 1
                      offset = .zero
                      steadyOffset = .zero
                    }
                  }
                }
            )
            .simultaneousGesture(
              DragGesture()
                .onChanged { value in
                  guard scale > 1 else { return }
                  offset = CGSize(
                    width: steadyOffset.width + value.translation.width,
                    height: steadyOffset.height + value.translation.height
                  )
                }
                .onEnded { _ in
                  steadyOffset = offset
                }
            )
            .onTapGesture(count: 2) {
              withAnimation(.easeInOut(duration: 0.2)) {
                if scale > 1.1 {
                  scale = 1
                  steadyScale = 1
                  offset = .zero
                  steadyOffset = .zero
                } else {
                  scale = 2.5
                  steadyScale = 2.5
                }
              }
            }
        }
      } else if decodeFailed {
        VStack(spacing: 8) {
          Image(systemName: "photo.badge.exclamationmark")
            .font(.system(size: 32))
            .foregroundStyle(.white.opacity(0.75))
          Text(strings.previewUnavailableLabel)
            .fleetFont(.body)
            .foregroundStyle(.white.opacity(0.85))
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        ProgressView()
          .tint(.white)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      }

      HStack {
        Text(title)
          .fleetFont(.subheadline, weight: .medium)
          .foregroundStyle(.white)
          .lineLimit(1)
        Spacer()
        Button(action: onDismiss) {
          Image(systemName: "xmark.circle.fill")
            .font(.system(size: 28))
            .symbolRenderingMode(.palette)
            .foregroundStyle(.white, Color.white.opacity(0.2))
            .frame(minWidth: 44, minHeight: 44)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(strings.closeLightboxLabel)
        .accessibilityIdentifier("attachmentLightboxClose")
      }
      .padding(.horizontal, 16)
      .padding(.top, 12)
      .background(
        LinearGradient(
          colors: [Color.black.opacity(0.65), Color.clear],
          startPoint: .top,
          endPoint: .bottom
        )
        .ignoresSafeArea(edges: .top)
      )
    }
    .task(id: data.count) {
      let bytes = data
      let decoded = await Task.detached(priority: .userInitiated) {
        AttachmentWire.decodeDownsampledImage(
          from: bytes,
          maxPixelSize: AttachmentWire.lightboxMaxPixelSize
        )
      }.value
      decodedImage = decoded
      decodeFailed = (decoded == nil)
    }
  }
}
