import AVKit
import SwiftUI
import UniformTypeIdentifiers

/// Reads a sealed video in ranges over the paired console connection, so the certificate pin and the
/// session cookie apply to every byte. AVPlayer's own networking has neither.
struct ObjectiveVideoReader: Sendable {
  static let chunkBytes = 1024 * 1024

  let transport: any ObjectiveFileTransport
  let objectiveId: String
  let video: ObjectiveSealVideo

  func read(offset: Int, length: Int) async throws -> Data {
    let response = try await transport.objectiveFileRead(
      .videoRange(objectiveId: objectiveId, videoId: video.id, offset: offset, length: length)
    )
    switch response.status {
    case 206 where !response.body.isEmpty && response.body.count <= length:
      return response.body
    case 200 where response.body.count > offset:
      // A server that ignores Range answers with the whole file.
      return response.body.dropFirst(offset).prefix(length)
    default:
      throw ObjectiveVideoError(code: ObjectiveFilesContract.parseServerErrorCode(response.body), status: response.status)
    }
  }

  /// Writes the file in pieces, so a large video never sits in memory whole.
  func download(to url: URL) async throws {
    try Data().write(to: url)
    let file = try FileHandle(forWritingTo: url)
    defer { try? file.close() }
    var offset = 0
    while offset < video.bytes {
      try Task.checkCancellation()
      let data = try await read(offset: offset, length: min(Self.chunkBytes, video.bytes - offset))
      try file.write(contentsOf: data)
      offset += data.count
    }
  }
}

struct ObjectiveVideoError: Error {
  let code: String?
  let status: Int
}

/// Feeds AVPlayer from an `ObjectiveVideoReader`.
final class ObjectiveVideoLoader: NSObject, AVAssetResourceLoaderDelegate, @unchecked Sendable {
  let asset: AVURLAsset
  private let reader: ObjectiveVideoReader
  private let queue = DispatchQueue(label: "fleet.objective-video")
  private let onFailure: @MainActor @Sendable (Error) -> Void
  /// Touched only on `queue`.
  private var tasks: [ObjectIdentifier: Task<Void, Never>] = [:]

  init(reader: ObjectiveVideoReader, onFailure: @escaping @MainActor @Sendable (Error) -> Void) {
    self.reader = reader
    self.onFailure = onFailure
    // A scheme AVFoundation cannot open itself, so that it asks this loader for every range.
    asset = AVURLAsset(url: URL(string: "fleet-video://evidence")!)
    super.init()
    asset.resourceLoader.setDelegate(self, queue: queue)
  }

  func cancel() {
    asset.cancelLoading()
    queue.async { [self] in
      tasks.values.forEach { $0.cancel() }
      tasks.removeAll()
    }
  }

  func resourceLoader(_ loader: AVAssetResourceLoader,
                      shouldWaitForLoadingOfRequestedResource request: AVAssetResourceLoadingRequest) -> Bool {
    let total = reader.video.bytes
    if let info = request.contentInformationRequest {
      info.contentType = UTType(mimeType: reader.video.mediaType)?.identifier
      info.contentLength = Int64(total)
      info.isByteRangeAccessSupported = true
    }
    guard let wanted = request.dataRequest else {
      request.finishLoading()
      return true
    }
    let start = Int(wanted.requestedOffset)
    let end = wanted.requestsAllDataToEndOfResource ? total : min(total, start + wanted.requestedLength)
    let id = ObjectIdentifier(request)
    let pending = PendingRequest(request: request)
    tasks[id] = Task { [reader, queue, onFailure, weak self] in
      var offset = start
      var failure: Error?
      do {
        while offset < end {
          let data = try await reader.read(offset: offset, length: min(ObjectiveVideoReader.chunkBytes, end - offset))
          try Task.checkCancellation()
          queue.sync { pending.request.dataRequest?.respond(with: data) }
          offset += data.count
        }
      } catch {
        failure = error
      }
      guard !Task.isCancelled else { return }
      if let failure { await onFailure(failure) }
      queue.async {
        self?.tasks.removeValue(forKey: id)
        guard !pending.request.isCancelled, !pending.request.isFinished else { return }
        if let failure { pending.request.finishLoading(with: failure) } else { pending.request.finishLoading() }
      }
    }
    return true
  }

  func resourceLoader(_ loader: AVAssetResourceLoader, didCancel request: AVAssetResourceLoadingRequest) {
    tasks.removeValue(forKey: ObjectIdentifier(request))?.cancel()
  }

  /// The request is only used on the loader's queue.
  private struct PendingRequest: @unchecked Sendable { let request: AVAssetResourceLoadingRequest }
}

struct ObjectiveVideoViewerView: View {
  let objectiveId: String
  let video: ObjectiveSealVideo
  let transport: (any ObjectiveFileTransport)?
  let strings: ObjectiveStrings
  let onDismiss: () -> Void

  @State private var loader: ObjectiveVideoLoader?
  @State private var player: AVPlayer?
  @State private var isUnplayable = false
  /// Why the bytes stopped coming, as opposed to a format the device cannot play.
  @State private var readFailure: String?
  @Environment(\.scenePhase) private var scenePhase
  @State private var isExporting = false
  @State private var exportError: String?
  @State private var exported: ShareableFileURL?

  private var isPlayableType: Bool {
    AVURLAsset.isPlayableExtendedMIMEType(video.mediaType)
  }

  var body: some View {
    VStack(spacing: 0) {
      header
      if let player, !isUnplayable, readFailure == nil {
        VideoPlayer(player: player)
          .accessibilityIdentifier("objectiveVideoPlayer")
      } else {
        fallback
      }
      if let exportError {
        Text(exportError)
          .fleetText(.aux)
          .foregroundStyle(FleetPalette.coral)
          .padding(FleetSpace.m)
      }
    }
    .background(Color.black.ignoresSafeArea())
    .task(id: transport?.sessionKey) { await play() }
    .onChange(of: scenePhase) { _, phase in
      if phase == .background { player?.pause() }
    }
    .onDisappear {
      player?.pause()
      loader?.cancel()
    }
    .sheet(item: $exported) { ObjectiveShareActivitySheet(url: $0.url) }
  }

  private var header: some View {
    HStack(spacing: 10) {
      VStack(alignment: .leading, spacing: 2) {
        Text(video.displayTitle)
          .fleetText(.body, weight: .medium)
          .foregroundStyle(.white)
        Text(strings.formatBytes(video.bytes))
          .fleetText(.aux)
          .foregroundStyle(.white.opacity(0.75))
      }
      .lineLimit(1)
      Spacer(minLength: 8)
      Button { Task { await export() } } label: {
        Group {
          if isExporting { ProgressView().tint(.white) } else { Image(systemName: "square.and.arrow.up") }
        }
        .foregroundStyle(.white)
        .frame(width: 44, height: 44)
      }
      .disabled(isExporting)
      .accessibilityLabel(strings.fileViewerShare)
      .accessibilityIdentifier("objectiveVideoShare")
      Button(action: onDismiss) {
        Image(systemName: "xmark").foregroundStyle(.white).frame(width: 44, height: 44)
      }
      .accessibilityLabel(strings.fileViewerClose)
      .accessibilityIdentifier("objectiveFileViewerClose")
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 6)
  }

  private var fallback: some View {
    VStack(spacing: 14) {
      if let readFailure {
        Text(readFailure)
          .fleetText(.body)
          .foregroundStyle(.white.opacity(0.9))
          .multilineTextAlignment(.center)
        Button(strings.retry) { Task { await play() } }
          .buttonStyle(.bordered)
          .tint(.white)
          .accessibilityIdentifier("objectiveVideoRetry")
      } else if isUnplayable {
        Image(systemName: "play.slash").font(.system(size: 36)).foregroundStyle(.white.opacity(0.8))
        Text(strings.videoUnplayable)
          .fleetText(.body)
          .foregroundStyle(.white.opacity(0.9))
          .multilineTextAlignment(.center)
        Button { Task { await export() } } label: {
          Label(isExporting ? strings.fileViewerDownloading : strings.videoSaveOrShare, systemImage: "square.and.arrow.up")
        }
        .buttonStyle(.borderedProminent)
        .tint(.white)
        .foregroundStyle(.black)
        .disabled(isExporting)
        .accessibilityIdentifier("objectiveVideoSave")
      } else {
        ProgressView().tint(.white)
      }
    }
    .padding(24)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  /// Runs on opening, on retry, and again when coming back to the app renews the session. The last case needs
  /// a new loader but must not start the video over, nor start one that was paused.
  private func play() async {
    guard isPlayableType, video.bytes > 0, let transport, transport.isValid else {
      isUnplayable = true
      return
    }
    let resumeAt = self.player?.currentTime()
    let shouldPlay = self.player == nil || readFailure != nil || self.player?.timeControlStatus != .paused
    self.player?.pause()
    loader?.cancel()
    let loader = ObjectiveVideoLoader(
      reader: ObjectiveVideoReader(transport: transport, objectiveId: objectiveId, video: video)
    ) { error in
      self.player?.pause()
      readFailure = describe(error)
    }
    let item = AVPlayerItem(asset: loader.asset)
    let player = AVPlayer(playerItem: item)
    self.loader = loader
    self.player = player
    isUnplayable = false
    readFailure = nil
    if let resumeAt, resumeAt.isNumeric { player.seek(to: resumeAt, toleranceBefore: .zero, toleranceAfter: .zero) { _ in } }
    if shouldPlay { player.play() }
    for await status in item.publisher(for: \.status).values where status == .failed {
      // A failed read also fails the item, which says nothing about the format.
      if readFailure == nil, self.player === player { isUnplayable = true }
      return
    }
  }

  private func export() async {
    guard !isExporting else { return }
    guard let transport, transport.isValid else {
      exportError = strings.unauthorizedDescription
      return
    }
    isExporting = true
    exportError = nil
    defer { isExporting = false }
    let reader = ObjectiveVideoReader(transport: transport, objectiveId: objectiveId, video: video)
    guard let url = ObjectiveFileExportHelper.prepareExportURL(fileName: video.name) else {
      exportError = strings.fileViewerShareFailed
      return
    }
    do {
      try await reader.download(to: url)
      player?.pause()
      exported = ShareableFileURL(url: url)
    } catch is CancellationError {
      return
    } catch {
      // A partial copy could be what filled the storage.
      try? FileManager.default.removeItem(at: url)
      exportError = error is ObjectiveVideoError || error is ConsoleClientError ? describe(error) : strings.fileViewerShareFailed
    }
  }

  private func describe(_ error: Error) -> String {
    switch error {
    case let error as ObjectiveVideoError: return strings.describeFileLoadError(code: error.code, httpStatus: error.status)
    case let error as ConsoleClientError: return strings.describeTransientError(ObjectiveStateTransport.mapClientError(error))
    default: return strings.describeFileLoadError(code: nil, httpStatus: nil)
    }
  }
}

extension ObjectiveStrings {
  var videoUnplayable: String {
    isKorean
      ? "이 기기에서 재생할 수 없는 동영상이에요. 저장하거나 공유해 다른 앱으로 열어 보세요."
      : "This device can't play this video. Save or share it to open in another app."
  }
  var videoSaveOrShare: String { isKorean ? "저장 · 공유" : "Save or share" }
}
