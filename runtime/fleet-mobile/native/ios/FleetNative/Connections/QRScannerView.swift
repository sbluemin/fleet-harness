import AVFoundation
import ImageIO
import PhotosUI
import SwiftUI
import UIKit
import CoreImage

enum QRImageDecodeError: Error, Equatable, Sendable {
  case imageTooLarge
  case unreadableImage
  case noQRCodeFound
}

/// Memory-only local QR decoder for single images picked via `PhotosPicker`.
/// Enforces strict byte and pixel limits, never writes to disk, and never logs payloads.
enum QRImageDecoder {
  static let maxImageBytes = 20 * 1024 * 1024
  static let maxPixelDimension = 2048

  static func extractQRPayloads(from data: Data) -> Result<[String], QRImageDecodeError> {
    guard !data.isEmpty, data.count <= maxImageBytes else {
      return .failure(data.count > maxImageBytes ? .imageTooLarge : .unreadableImage)
    }

    guard let cgImage = decodeBoundedCGImage(from: data) else {
      return .failure(.unreadableImage)
    }

    let context = CIContext(options: [.useSoftwareRenderer: true])
    guard let detector = CIDetector(ofType: CIDetectorTypeQRCode, context: context,
                                    options: [CIDetectorAccuracy: CIDetectorAccuracyHigh]) else {
      return .failure(.unreadableImage)
    }
    let payloads = detector.features(in: CIImage(cgImage: cgImage)).compactMap {
      ($0 as? CIQRCodeFeature)?.messageString
    }
    guard !payloads.isEmpty else {
      return .failure(.noQRCodeFound)
    }
    return .success(payloads)
  }

  private static func decodeBoundedCGImage(from data: Data) -> CGImage? {
    let sourceOptions: [CFString: Any] = [
      kCGImageSourceShouldCache: false,
    ]
    guard let source = CGImageSourceCreateWithData(data as CFData, sourceOptions as CFDictionary) else {
      return nil
    }
    let thumbOptions: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: maxPixelDimension,
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, thumbOptions as CFDictionary)
  }
}

/// Pure, thread-safe single-shot gate for QR scan results.
/// Validates scanned payloads against `AccessLinkParser` without logging them,
/// guarantees at-most-once delivery of a valid Fleet link, and suppresses duplicates
/// once a valid link is accepted or scanning is cancelled.
final class QRScanGate: @unchecked Sendable {
  enum Verdict: Equatable, Sendable {
    case accepted(String)
    case invalidCode
    case ignored
  }

  private let lock = NSLock()
  private var finished = false
  private var lastInvalidTime: Date?
  private let invalidThrottleSeconds: TimeInterval

  init(invalidThrottleSeconds: TimeInterval = 0.8) {
    self.invalidThrottleSeconds = invalidThrottleSeconds
  }

  func evaluate(_ raw: String, now: Date = Date()) -> Verdict {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return .ignored }

    lock.lock()
    defer { lock.unlock() }

    if finished {
      return .ignored
    }

    if (try? AccessLinkParser.parse(trimmed)) != nil {
      finished = true
      return .accepted(trimmed)
    }

    if let last = lastInvalidTime, now.timeIntervalSince(last) < invalidThrottleSeconds {
      return .ignored
    }
    lastInvalidTime = now
    return .invalidCode
  }

  func cancel() {
    lock.lock()
    finished = true
    lock.unlock()
  }
}

enum QRScannerPermissionState: Equatable {
  case checking
  case authorized
  case notDetermined
  case denied
  case unavailable
}

@MainActor
final class QRScannerModel: ObservableObject {
  @Published private(set) var permissionState: QRScannerPermissionState = .checking
  @Published private(set) var isDecodingPhoto = false
  @Published var scanError: String? = nil

  /// The preview layer only references the session. Configuration, start and stop run on `queue`.
  private final class Capture: @unchecked Sendable {
    let session = AVCaptureSession()
    let queue = DispatchQueue(label: "com.dotobokuri.fleet.mobile.native.qr.session")
    func stop() {
      queue.async { [self] in
        if session.isRunning { session.stopRunning() }
      }
    }
  }
  private let capture = Capture()
  var session: AVCaptureSession { capture.session }
  private let gate = QRScanGate()
  private var isConfigured = false
  private var metadataDelegate: MetadataDelegate?
  private var photoDecodeTask: Task<Void, Never>?
  private var onScanned: ((String) -> Void)?

  func start(onScanned: @escaping (String) -> Void) {
    self.onScanned = onScanned
    scanError = nil

    guard AVCaptureDevice.default(for: .video) != nil else {
      permissionState = .unavailable
      return
    }

    switch AVCaptureDevice.authorizationStatus(for: .video) {
    case .authorized:
      permissionState = .authorized
      configureAndStartSession()
    case .notDetermined:
      permissionState = .notDetermined
      requestPermission()
    case .denied, .restricted:
      permissionState = .denied
    @unknown default:
      permissionState = .unavailable
    }
  }

  func requestPermission() {
    guard AVCaptureDevice.default(for: .video) != nil else {
      permissionState = .unavailable
      return
    }
    AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
      Task { @MainActor [weak self] in
        guard let self, self.onScanned != nil else { return }
        if granted {
          self.permissionState = .authorized
          self.configureAndStartSession()
        } else {
          self.permissionState = .denied
        }
      }
    }
  }

  func handlePickedPhoto(_ item: PhotosPickerItem, strings: ConnectionStrings) {
    photoDecodeTask?.cancel()
    isDecodingPhoto = true
    scanError = nil

    photoDecodeTask = Task { [weak self] in
      let data = try? await item.loadTransferable(type: Data.self)
      guard !Task.isCancelled else { return }
      let result = await Task.detached(priority: .userInitiated) {
        QRImageDecoder.extractQRPayloads(from: data ?? Data())
      }.value
      guard let self, !Task.isCancelled, self.onScanned != nil else { return }
      self.isDecodingPhoto = false
      switch result {
      case .failure(.imageTooLarge): self.scanError = strings.photoTooLarge
      case .failure: self.scanError = strings.photoNoQRFound
      case .success(let payloads):
        for payload in payloads {
          if case .accepted(let link) = self.gate.evaluate(payload) {
            self.deliver(link)
            return
          }
        }
        self.scanError = strings.notFleetCode
      }
    }
  }

  private func deliver(_ link: String) {
    let callback = onScanned
    stop()
    callback?(link)
  }

  func stop() {
    gate.cancel()
    photoDecodeTask?.cancel()
    photoDecodeTask = nil
    isDecodingPhoto = false
    onScanned = nil
    capture.stop()
  }

  private func configureAndStartSession() {
    guard !isConfigured, onScanned != nil else { return }
    let gate = self.gate
    let delegate = MetadataDelegate { [weak self] raw in
      switch gate.evaluate(raw) {
      case .accepted(let validLink):
        Task { @MainActor [weak self] in self?.deliver(validLink) }
      case .invalidCode:
        Task { @MainActor [weak self] in
          self?.scanError = ConnectionStrings.current.notFleetCode
        }
      case .ignored:
        break
      }
    }
    self.metadataDelegate = delegate

    isConfigured = true
    capture.queue.async { [weak self, capture] in
      let captureSession = capture.session
      do {
        captureSession.beginConfiguration()
        defer { captureSession.commitConfiguration() }

        guard let device = AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: device),
              captureSession.canAddInput(input) else {
          Task { @MainActor [weak self] in
            self?.permissionState = .unavailable
          }
          return
        }
        captureSession.addInput(input)

        let metadataOutput = AVCaptureMetadataOutput()
        guard captureSession.canAddOutput(metadataOutput) else {
          Task { @MainActor [weak self] in
            self?.permissionState = .unavailable
          }
          return
        }
        captureSession.addOutput(metadataOutput)
        guard metadataOutput.availableMetadataObjectTypes.contains(.qr) else {
          Task { @MainActor [weak self] in self?.permissionState = .unavailable }
          return
        }
        metadataOutput.setMetadataObjectsDelegate(delegate, queue: capture.queue)
        metadataOutput.metadataObjectTypes = [.qr]
      }

      if !captureSession.isRunning {
        captureSession.startRunning()
      }
    }
  }
}

private final class MetadataDelegate: NSObject, AVCaptureMetadataOutputObjectsDelegate, Sendable {
  private let onRawValue: @Sendable (String) -> Void

  init(onRawValue: @escaping @Sendable (String) -> Void) {
    self.onRawValue = onRawValue
  }

  func metadataOutput(
    _ output: AVCaptureMetadataOutput,
    didOutput metadataObjects: [AVMetadataObject],
    from connection: AVCaptureConnection
  ) {
    for object in metadataObjects {
      guard let readable = object as? AVMetadataMachineReadableCodeObject,
            readable.type == .qr,
            let value = readable.stringValue else {
        continue
      }
      onRawValue(value)
      return
    }
  }
}

/// Full-screen dark QR scanner matching `runtime/fleet-mobile/shell/qr-scanner.tsx`,
/// with an in-screen `PhotosPicker` option for single-image local QR decoding.
struct QRScannerView: View {
  let strings: ConnectionStrings
  let onScanned: (String) -> Void
  let onCancel: () -> Void

  @StateObject private var model = QRScannerModel()
  @State private var selectedPhotoItem: PhotosPickerItem? = nil

  private let scannerBg = Color(red: 13 / 255, green: 15 / 255, blue: 14 / 255)
  private let scannerInk = Color(red: 249 / 255, green: 249 / 255, blue: 247 / 255)
  private let scannerCaption = Color(red: 215 / 255, green: 213 / 255, blue: 206 / 255)
  private let scannerButton = Color.white.opacity(0.14)
  private let scannerInverseInk = Color(red: 21 / 255, green: 21 / 255, blue: 21 / 255)
  private let scannerDanger = Color(red: 230 / 255, green: 103 / 255, blue: 103 / 255)

  var body: some View {
    ZStack {
      scannerBg.ignoresSafeArea()

      if model.permissionState == .authorized {
        CameraPreviewView(session: model.session)
          .ignoresSafeArea()
      }

      VStack(spacing: 0) {
        LinearGradient(
          colors: [scannerBg.opacity(0.88), scannerBg.opacity(0.55), .clear],
          startPoint: .top,
          endPoint: .bottom
        )
        .frame(height: 110)
        .ignoresSafeArea(edges: .top)

        Spacer()

        LinearGradient(
          colors: [scannerBg.opacity(0.88), scannerBg.opacity(0.55), .clear],
          startPoint: .bottom,
          endPoint: .top
        )
        .frame(height: 140)
        .ignoresSafeArea(edges: .bottom)
      }
      .allowsHitTesting(false)

      VStack(spacing: 24) {
        Spacer()

        ZStack {
          if model.permissionState == .authorized {
            ScannerViewfinderCorners(color: scannerInk)
              .frame(width: 240, height: 240)
          } else {
            Image(systemName: model.permissionState == .unavailable ? "video.slash" : "qrcode.viewfinder")
              .font(.system(size: 56, weight: .light))
              .foregroundStyle(scannerCaption.opacity(0.7))
              .frame(width: 240, height: 240)
          }

          if model.isDecodingPhoto {
            ProgressView()
              .tint(scannerInk)
              .scaleEffect(1.2)
          }
        }

        VStack(spacing: 8) {
          Text(captionText)
            .font(.system(size: 15))
            .foregroundStyle(scannerCaption)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 32)

          if let error = model.scanError {
            Text(error)
              .font(.system(size: 14, weight: .medium))
              .foregroundStyle(scannerDanger)
              .multilineTextAlignment(.center)
              .padding(.horizontal, 32)
              .accessibilityIdentifier("qrScanErrorText")
          }
        }

        Spacer()

        HStack(spacing: 10) {
          if model.permissionState == .notDetermined {
            Button {
              model.requestPermission()
            } label: {
              Text(strings.allowCamera)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(scannerInverseInk)
                .padding(.horizontal, 18)
                .frame(height: 44)
                .background(scannerInk, in: Capsule())
            }
          } else if model.permissionState == .denied {
            Button {
              if let url = URL(string: UIApplication.openSettingsURLString) {
                UIApplication.shared.open(url)
              }
            } label: {
              Text(strings.openSettings)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(scannerInverseInk)
                .padding(.horizontal, 18)
                .frame(height: 44)
                .background(scannerInk, in: Capsule())
            }
          }

          let usePhotoAsPrimary = model.permissionState == .unavailable
          PhotosPicker(
            selection: $selectedPhotoItem,
            matching: .images,
            photoLibrary: .shared()
          ) {
            Text(strings.openFromPhotos)
              .font(.system(size: 15, weight: usePhotoAsPrimary ? .semibold : .medium))
              .foregroundStyle(usePhotoAsPrimary ? scannerInverseInk : scannerInk)
              .padding(.horizontal, 18)
              .frame(height: 44)
              .background(usePhotoAsPrimary ? scannerInk : scannerButton, in: Capsule())
          }
          .disabled(model.isDecodingPhoto)
          .accessibilityIdentifier("qrOpenFromPhotosButton")

          Button {
            model.stop()
            onCancel()
          } label: {
            Text(strings.cancel)
              .font(.system(size: 15, weight: .medium))
              .foregroundStyle(scannerInk)
              .padding(.horizontal, 18)
              .frame(height: 44)
              .background(scannerButton, in: Capsule())
          }
          .accessibilityIdentifier("qrCancelButton")
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 28)
      }
    }
    .preferredColorScheme(.dark)
    .onAppear {
      model.start(onScanned: onScanned)
    }
    .onDisappear {
      model.stop()
    }
    .onChange(of: selectedPhotoItem) { _, newItem in
      guard let newItem else { return }
      selectedPhotoItem = nil
      model.handlePickedPhoto(newItem, strings: strings)
    }
  }

  private var captionText: String {
    switch model.permissionState {
    case .authorized:
      return strings.scanCaption
    case .denied:
      return strings.cameraOff
    case .unavailable:
      return strings.cameraUnavailable
    case .checking, .notDetermined:
      return strings.cameraAsk
    }
  }
}

private struct ScannerViewfinderCorners: View {
  let color: Color

  var body: some View {
    GeometryReader { geo in
      let w = geo.size.width
      let h = geo.size.height
      let len: CGFloat = 34
      let r: CGFloat = 22

      Path { p in
        // Top-left
        p.move(to: CGPoint(x: 0, y: len))
        p.addLine(to: CGPoint(x: 0, y: r))
        p.addQuadCurve(to: CGPoint(x: r, y: 0), control: CGPoint(x: 0, y: 0))
        p.addLine(to: CGPoint(x: len, y: 0))

        // Top-right
        p.move(to: CGPoint(x: w - len, y: 0))
        p.addLine(to: CGPoint(x: w - r, y: 0))
        p.addQuadCurve(to: CGPoint(x: w, y: r), control: CGPoint(x: w, y: 0))
        p.addLine(to: CGPoint(x: w, y: len))

        // Bottom-right
        p.move(to: CGPoint(x: w, y: h - len))
        p.addLine(to: CGPoint(x: w, y: h - r))
        p.addQuadCurve(to: CGPoint(x: w - r, y: h), control: CGPoint(x: w, y: h))
        p.addLine(to: CGPoint(x: w - len, y: h))

        // Bottom-left
        p.move(to: CGPoint(x: len, y: h))
        p.addLine(to: CGPoint(x: r, y: h))
        p.addQuadCurve(to: CGPoint(x: 0, y: h - r), control: CGPoint(x: 0, y: h))
        p.addLine(to: CGPoint(x: 0, y: h - len))
      }
      .stroke(color, style: StrokeStyle(lineWidth: 3, lineCap: .round))
    }
  }
}

private struct CameraPreviewView: UIViewRepresentable {
  let session: AVCaptureSession

  func makeUIView(context: Context) -> PreviewContainerView {
    let view = PreviewContainerView()
    view.previewLayer.session = session
    view.previewLayer.videoGravity = .resizeAspectFill
    return view
  }

  func updateUIView(_ uiView: PreviewContainerView, context: Context) {
    uiView.previewLayer.session = session
  }
}

private final class PreviewContainerView: UIView {
  override class var layerClass: AnyClass {
    AVCaptureVideoPreviewLayer.self
  }

  var previewLayer: AVCaptureVideoPreviewLayer {
    // swiftlint:disable:next force_cast
    layer as! AVCaptureVideoPreviewLayer
  }
}
