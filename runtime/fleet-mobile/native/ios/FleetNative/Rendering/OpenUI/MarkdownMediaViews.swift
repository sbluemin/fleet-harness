import SwiftUI
import UIKit

// 마크다운 이미지 뷰(페어링된 콘솔·인라인 래스터 data:·외부 https 카드), 전체 화면 확대 라이트박스,
// 그리고 무네트워크 지원 링크 목적지 미리보기 칩/카드 뷰.

struct MarkdownImageView: View {
  let alt: String
  let source: String
  let labels: OpenUILabels
  let fontSize: CGFloat
  let imageLoader: MarkdownImageLoader?

  @Environment(\.openURL) private var openURL
  @State private var loadedData: Data?
  @State private var inlineImage: UIImage?
  @State private var isLoading = false
  @State private var loadFailed = false
  @State private var attempt = 0
  @State private var showLightbox = false

  private var classification: MarkdownImageSource {
    MarkdownImageClassifier.classify(source, pairedConsoleOrigin: imageLoader?.pairedConsoleOrigin)
  }

  var body: some View {
    switch classification {
    case .pairedConsole(let pathAndQuery, _):
      loadedOrPendingView(taskId: "\(pathAndQuery)#\(attempt)") {
        await loadPairedConsoleImage(pathAndQuery: pathAndQuery)
      }
    case .inlineData(let data, _):
      loadedOrPendingView(taskId: "inline-\(data.count)-\(attempt)") {
        await decodeInlineData(data)
      }
    case .externalHTTPS(let url, let host):
      externalImageCard(url: url, host: host)
    case .blocked:
      blockedFallback
    }
  }

  @ViewBuilder
  private func loadedOrPendingView(taskId: String, load: @escaping @MainActor () async -> Void) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      if let image = inlineImage {
        Button {
          showLightbox = true
        } label: {
          Image(uiImage: image)
            .resizable()
            .scaledToFit()
            .frame(maxWidth: .infinity, maxHeight: 260, alignment: .leading)
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
              RoundedRectangle(cornerRadius: 10, style: .continuous)
                .stroke(OpenUIStyle.stroke, lineWidth: 0.5)
            )
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: alt.isEmpty ? labels.imageFallbackLabel : alt))
        .fullScreenCover(isPresented: $showLightbox) {
          if let data = loadedData {
            MarkdownImageLightboxView(
              data: data,
              title: alt.isEmpty ? labels.imageFallbackLabel : alt,
              labels: labels
            ) {
              showLightbox = false
            }
          }
        }
        if !alt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
          Text(verbatim: alt)
            .font(.system(size: max(11, fontSize * 0.76)))
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
        }
      } else if loadFailed {
        HStack(spacing: 8) {
          Image(systemName: "photo.badge.exclamationmark")
            .foregroundStyle(.secondary)
          Text(verbatim: alt.isEmpty ? labels.imageLoadFailed : alt)
            .font(.system(size: fontSize * 0.84))
            .foregroundStyle(.secondary)
            .lineLimit(2)
          Spacer(minLength: 4)
          Button(labels.retry) {
            attempt += 1
          }
          .font(.system(size: fontSize * 0.78, weight: .semibold))
          .buttonStyle(.bordered)
          .tint(.primary)
          .controlSize(.mini)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(OpenUIStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
      } else {
        HStack(spacing: 8) {
          ProgressView().controlSize(.small)
          Text(verbatim: alt.isEmpty ? labels.imageLoading : alt)
            .font(.system(size: fontSize * 0.82))
            .foregroundStyle(.secondary)
            .lineLimit(1)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(OpenUIStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
      }
    }
    .task(id: taskId) {
      await load()
    }
  }

  private func loadPairedConsoleImage(pathAndQuery: String) async {
    guard let loader = imageLoader else {
      loadFailed = true
      return
    }
    isLoading = true
    loadFailed = false
    defer { isLoading = false }
    do {
      let data = try await loader.fetch(pathAndQuery)
      guard !Task.isCancelled else { return }
      guard !data.isEmpty,
            data.count <= MarkdownImageClassifier.maxRemoteBytes,
            AttachmentWire.sniffImageFormat(data) != nil else {
        loadFailed = true
        return
      }
      let decoded = await Task.detached(priority: .userInitiated) {
        AttachmentWire.decodeDownsampledImage(from: data, maxPixelSize: MarkdownImageClassifier.inlineMaxPixelSize)
      }.value
      guard !Task.isCancelled else { return }
      if let decoded {
        loadedData = data
        inlineImage = decoded
      } else {
        loadFailed = true
      }
    } catch is CancellationError {
      return
    } catch {
      loadFailed = true
    }
  }

  private func decodeInlineData(_ data: Data) async {
    isLoading = true
    loadFailed = false
    defer { isLoading = false }
    let decoded = await Task.detached(priority: .userInitiated) {
      AttachmentWire.decodeDownsampledImage(from: data, maxPixelSize: MarkdownImageClassifier.inlineMaxPixelSize)
    }.value
    guard !Task.isCancelled else { return }
    if let decoded {
      loadedData = data
      inlineImage = decoded
    } else {
      loadFailed = true
    }
  }

  private func externalImageCard(url: URL, host: String) -> some View {
    let displayTitle: String = {
      let trimmedAlt = alt.trimmingCharacters(in: .whitespacesAndNewlines)
      if !trimmedAlt.isEmpty { return trimmedAlt }
      let file = url.lastPathComponent
      return file.isEmpty || file == "/" ? host : file
    }()
    return HStack(spacing: 10) {
      Image(systemName: "photo")
        .font(.system(size: fontSize * 0.95))
        .foregroundStyle(.secondary)
        .frame(width: 28, height: 28)
        .background(OpenUIStyle.surface, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: displayTitle)
          .font(.system(size: fontSize * 0.84, weight: .medium))
          .foregroundStyle(.primary)
          .lineLimit(2)
        Text(verbatim: host)
          .font(.system(size: fontSize * 0.74))
          .foregroundStyle(.secondary)
          .lineLimit(1)
      }
      Spacer(minLength: 4)
      Button {
        openURL(url)
      } label: {
        HStack(spacing: 3) {
          Text(labels.openInBrowser)
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: false)
          Image(systemName: "arrow.up.right")
        }
        .fixedSize(horizontal: true, vertical: false)
        .font(.system(size: max(11, fontSize * 0.74), weight: .semibold))
        .foregroundStyle(OpenUIStyle.control)
        .padding(.horizontal, 9)
        .padding(.vertical, 5)
        .background(OpenUIStyle.control.opacity(0.1), in: Capsule())
      }
      .buttonStyle(.plain)
    }
    .padding(10)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(OpenUIStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(OpenUIStyle.stroke, lineWidth: 0.5))
  }

  @ViewBuilder
  private var blockedFallback: some View {
    let trimmed = alt.trimmingCharacters(in: .whitespacesAndNewlines)
    if !trimmed.isEmpty {
      Text(verbatim: trimmed)
        .font(.system(size: fontSize * 0.86))
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
    }
  }
}

/// 마크다운 이미지 전체 화면 확대 라이트박스 — 핀치 1x–4x, 더블탭 확대/축소, 드래그 패닝, 대체 글, 닫기.
struct MarkdownImageLightboxView: View {
  let data: Data
  let title: String
  let labels: OpenUILabels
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
          Text(labels.imageLoadFailed)
            .font(.body)
            .foregroundStyle(.white.opacity(0.85))
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        ProgressView()
          .tint(.white)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      }

      HStack {
        Text(verbatim: title)
          .font(.subheadline.weight(.medium))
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
        .accessibilityLabel(labels.close)
      }
      .padding(.horizontal, 16)
      .padding(.top, 12)
      .background(
        LinearGradient(colors: [Color.black.opacity(0.65), Color.clear], startPoint: .top, endPoint: .bottom)
          .ignoresSafeArea(edges: .top)
      )
    }
    .task(id: data.count) {
      let bytes = data
      let decoded = await Task.detached(priority: .userInitiated) {
        AttachmentWire.decodeDownsampledImage(from: bytes, maxPixelSize: MarkdownImageClassifier.lightboxMaxPixelSize)
      }.value
      decodedImage = decoded
      decodeFailed = (decoded == nil)
    }
  }
}

// MARK: - 지원 링크 목적지 미리보기 (무네트워크)

struct MarkdownLinkPreviewsView: View {
  let destinations: [MarkdownLinkDestination]
  let ports: OpenUIPorts
  let labels: OpenUILabels
  let fontSize: CGFloat

  @Environment(\.openURL) private var openURL

  var body: some View {
    if !destinations.isEmpty {
      VStack(alignment: .leading, spacing: 6) {
        ForEach(destinations) { destination in
          switch destination {
          case .objective(let id, _):
            objectivePreviewRow(id: id)
          case .external(let url, let label, _, let displayDestination, let site):
            externalPreviewRow(url: url, label: label, displayDestination: displayDestination, site: site)
          }
        }
      }
      .padding(.top, 2)
    }
  }

  private func objectivePreviewRow(id: String) -> some View {
    let resolved = ports.resolveObjective?(id)
    let shortId = String(id.prefix(8))
    let title = resolved?.title.isEmpty == false ? resolved!.title : labels.objectiveFallbackTitle(shortId: shortId)
    return Button {
      ports.open("objective:\(id)")
    } label: {
      HStack(spacing: 8) {
        Image(systemName: "target")
          .font(.system(size: max(12, fontSize * 0.82), weight: .medium))
          .foregroundStyle(OpenUIStyle.control)
        VStack(alignment: .leading, spacing: 1) {
          HStack(spacing: 6) {
            Text(verbatim: title)
              .font(.system(size: max(12, fontSize * 0.8), weight: .semibold))
              .foregroundStyle(.primary)
              .lineLimit(1)
            if let badge = resolved?.badge, !badge.isEmpty {
              Text(verbatim: badge)
                .font(.system(size: max(10, fontSize * 0.68), weight: .medium))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 6)
                .padding(.vertical, 1)
                .background(OpenUIStyle.surface, in: Capsule())
            }
          }
          if let subtitle = resolved?.subtitle, !subtitle.isEmpty {
            Text(verbatim: subtitle)
              .font(.system(size: max(11, fontSize * 0.72)))
              .foregroundStyle(.secondary)
              .lineLimit(1)
          }
        }
        Spacer(minLength: 4)
        Image(systemName: "chevron.right")
          .font(.system(size: max(10, fontSize * 0.7), weight: .semibold))
          .foregroundStyle(.secondary)
      }
      .padding(.horizontal, 10)
      .padding(.vertical, 7)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(OpenUIStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(OpenUIStyle.stroke, lineWidth: 0.5))
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }

  private func externalPreviewRow(url: URL, label: String, displayDestination: String, site: MarkdownSiteKind) -> some View {
    Button {
      openURL(url)
    } label: {
      HStack(spacing: 8) {
        Image(systemName: site.symbolName)
          .font(.system(size: max(12, fontSize * 0.82), weight: .medium))
          .foregroundStyle(.secondary)
        VStack(alignment: .leading, spacing: 1) {
          Text(verbatim: label)
            .font(.system(size: max(12, fontSize * 0.8), weight: .medium))
            .foregroundStyle(.primary)
            .lineLimit(1)
          Text(verbatim: displayDestination)
            .font(.system(size: max(10.5, fontSize * 0.7), design: .monospaced))
            .foregroundStyle(.secondary)
            .lineLimit(1)
            .truncationMode(.middle)
        }
        Spacer(minLength: 4)
        Image(systemName: "arrow.up.right")
          .font(.system(size: max(10, fontSize * 0.7), weight: .semibold))
          .foregroundStyle(.secondary)
      }
      .padding(.horizontal, 10)
      .padding(.vertical, 7)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(OpenUIStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(OpenUIStyle.stroke, lineWidth: 0.5))
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }
}
