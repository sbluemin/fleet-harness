import Photos
import PhotosUI
import UniformTypeIdentifiers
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
          pages: store.items.map { AttachmentGalleryPage(title: $0.fileName ?? strings.imagePreviewTitle, data: $0.data) },
          start: store.items.firstIndex { $0.id == item.id } ?? 0,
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
  let pages: [AttachmentGalleryPage]
  let start: Int
}

/// Thumbnail strip rendered inside sent messages, with view-scoped preview state (no global cache)
/// and bounded downsampled decoding.
struct AttachmentMessageStripView: View {
  let targets: [AttachmentPreviewTarget]
  let transport: (any AttachmentTransport)?
  var strings: AttachmentStrings = AttachmentStrings()

  @State private var selectedPreview: AttachmentLightboxPayload?
  @State private var previews: [AttachmentPreviewTarget: Data] = [:]

  var body: some View {
    let boundedTargets = Array(targets.prefix(AttachmentLimits.maxCommodoreImages))
    if !boundedTargets.isEmpty {
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 8) {
          ForEach(boundedTargets, id: \.self) { target in
            AttachmentRemoteThumbnailView(
              target: target,
              transport: transport,
              strings: strings,
              loadedData: Binding(get: { previews[target] }, set: { previews[target] = $0 })
            ) {
              let pages = boundedTargets.map { entry in
                AttachmentGalleryPage(title: strings.imagePreviewTitle, data: previews[entry]) { [transport] in
                  try await transport?.fetchAttachmentPreview(entry).data
                }
              }
              selectedPreview = AttachmentLightboxPayload(
                id: target.cacheKey, pages: pages, start: boundedTargets.firstIndex(of: target) ?? 0
              )
            }
          }
        }
        .padding(.vertical, 2)
      }
      .fullScreenCover(item: $selectedPreview) { payload in
        AttachmentLightboxView(
          pages: payload.pages, start: payload.start,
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
  @Binding var loadedData: Data?
  let onOpen: () -> Void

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
      if loadedData != nil, let image = thumbnail {
        Button {
          onOpen()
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

/// Export the validated image bytes, preserving their original resolution and format.
struct SharedImage: Transferable {
  let data: Data

  static var transferRepresentation: some TransferRepresentation {
    DataRepresentation(exportedContentType: .image) { $0.data }
  }
}

struct AttachmentGalleryPage {
  let title: String
  let data: Data?
  var load: (() async throws -> Data?)? = nil
}

struct AttachmentLightboxView: View {
  let pages: [AttachmentGalleryPage]
  let strings: AttachmentStrings
  let onDismiss: () -> Void
  @State private var index: Int

  init(pages: [AttachmentGalleryPage], start: Int, strings: AttachmentStrings, onDismiss: @escaping () -> Void) {
    self.pages = pages
    self.strings = strings
    self.onDismiss = onDismiss
    _index = State(initialValue: start)
  }

  var body: some View {
    VStack(spacing: 0) {
      HStack {
        Text(verbatim: pages.indices.contains(index) ? pages[index].title : strings.imagePreviewTitle)
          .fleetFont(.subheadline, weight: .medium).lineLimit(1)
        Spacer()
        if pages.count > 1 {
          Text("\(index + 1)/\(pages.count)").monospacedDigit()
            .accessibilityIdentifier("attachmentGalleryCount")
        }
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
      TabView(selection: $index) {
        ForEach(pages.indices, id: \.self) { position in
          AttachmentGalleryImage(page: pages[position], strings: strings, active: index == position)
            .tag(position)
        }
      }
      .tabViewStyle(.page(indexDisplayMode: .never))
    }
    .foregroundStyle(.white)
    .background(Color.black.ignoresSafeArea())
  }
}

private struct AttachmentGalleryImage: View {
  let page: AttachmentGalleryPage
  let strings: AttachmentStrings
  let active: Bool

  @State private var decoded: UIImage?
  @State private var bytes: Data?
  @State private var failed = false
  @State private var scale: CGFloat = 1
  @GestureState private var magnification: CGFloat = 1
  @State private var offset: CGSize = .zero
  @State private var saving = false
  @State private var notice: String?
  private var ko: Bool { strings.isKorean }

  var body: some View {
    VStack(spacing: 8) {
      if let decoded, let bytes {
        GeometryReader { proxy in
          Image(uiImage: decoded)
            .resizable().scaledToFit()
            .frame(width: proxy.size.width, height: proxy.size.height)
            .scaleEffect(max(1, min(4, scale * magnification)))
            .offset(offset)
            .contentShape(Rectangle())
            .gesture(MagnificationGesture()
              .updating($magnification) { value, state, _ in state = value }
              .onEnded { value in
                scale = min(4, max(1, scale * value))
                offset = bounded(offset, in: proxy.size, image: decoded.size)
              })
            .gesture(scale > 1 ? pan(in: proxy.size, image: decoded.size) : nil)
            .onTapGesture(count: 2, perform: toggleZoom)
        }
        .clipped()
        if let notice {
          Text(notice).font(.footnote).multilineTextAlignment(.center).padding(.horizontal)
        }
        HStack(spacing: 28) {
          Button(action: toggleZoom) {
            Label(scale > 1 ? (ko ? "화면에 맞춤" : "Fit to screen") : (ko ? "확대" : "Zoom in"),
                  systemImage: scale > 1 ? "arrow.down.right.and.arrow.up.left" : "plus.magnifyingglass")
              .frame(width: 44, height: 44)
          }
          Button {
            Task { await save(bytes) }
          } label: {
            Label(ko ? "사진에 저장" : "Save to Photos", systemImage: "square.and.arrow.down")
              .frame(width: 44, height: 44)
          }
          .disabled(saving)
          ShareLink(item: SharedImage(data: bytes), preview: SharePreview(page.title, image: Image(uiImage: decoded))) {
            Label(ko ? "공유" : "Share", systemImage: "square.and.arrow.up").frame(width: 44, height: 44)
          }
        }
        .font(.title3)
        .labelStyle(.iconOnly)
        .buttonStyle(.plain)
      } else if failed {
        Text(strings.previewUnavailableLabel)
      } else {
        ProgressView().tint(.white)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .task(id: active) {
      guard active else {
        decoded = nil
        bytes = nil
        scale = 1
        panStart = nil
        offset = .zero
        notice = nil
        return
      }
      failed = false
      let data: Data?
      if let local = page.data { data = local } else { data = try? await page.load?() }
      guard !Task.isCancelled else { return }
      guard let data, !data.isEmpty, data.count <= AttachmentLimits.maxPreviewBytes else {
        failed = true
        return
      }
      let image = await Task.detached(priority: .userInitiated) {
        AttachmentWire.decodeDownsampledImage(from: data, maxPixelSize: AttachmentWire.lightboxMaxPixelSize)
      }.value
      guard !Task.isCancelled else { return }
      bytes = data
      decoded = image
      failed = image == nil
    }
  }

  private func toggleZoom() {
    withAnimation(.easeInOut(duration: 0.2)) {
      scale = scale > 1 ? 1 : 2.5
      offset = .zero
    }
  }

  @State private var panStart: CGSize?

  private func pan(in size: CGSize, image: CGSize) -> some Gesture {
    DragGesture().onChanged { value in
      let start = panStart ?? offset
      panStart = start
      offset = bounded(CGSize(width: start.width + value.translation.width,
                              height: start.height + value.translation.height), in: size, image: image)
    }.onEnded { _ in panStart = nil }
  }

  private func bounded(_ point: CGSize, in size: CGSize, image: CGSize) -> CGSize {
    let fit = min(size.width / image.width, size.height / image.height)
    let dx = max(0, (image.width * fit * scale - size.width) / 2)
    let dy = max(0, (image.height * fit * scale - size.height) / 2)
    return CGSize(width: max(-dx, min(dx, point.width)), height: max(-dy, min(dy, point.height)))
  }

  private func save(_ data: Data) async {
    guard !saving else { return }
    saving = true
    defer { saving = false }
    let access = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
    guard access == .authorized || access == .limited else {
      notice = ko ? "사진 추가 권한이 필요해요. 공유는 계속 사용할 수 있어요."
                  : "Allow adding photos to save. You can still share this image."
      return
    }
    do {
      try await PHPhotoLibrary.shared().performChanges {
        PHAssetCreationRequest.forAsset().addResource(with: .photo, data: data, options: nil)
      }
      notice = ko ? "사진에 저장했어요." : "Saved to Photos."
    } catch {
      notice = ko ? "이미지를 저장하지 못했어요." : "Couldn’t save this image."
    }
  }
}
