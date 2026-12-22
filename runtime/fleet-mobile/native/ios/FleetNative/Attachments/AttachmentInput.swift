import AVFoundation
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Shared by menu, deck and standalone attachment buttons. The destination owns validation.
struct AttachmentInput: ViewModifier {
  @Binding var isPresented: Bool
  let slots: Int
  let strings: AttachmentStrings
  let add: ([(data: Data, fileName: String?)]) -> Void
  @State private var photos = false
  @State private var files = false
  @State private var camera = false
  @State private var selection: [PhotosPickerItem] = []
  @State private var error: String?
  private var ko: Bool { strings.isKorean }

  func body(content: Content) -> some View {
    content
      .confirmationDialog(strings.addImageLabel, isPresented: $isPresented, titleVisibility: .visible) {
        Button(ko ? "사진 보관함" : "Photo library") { photos = true }
        Button(ko ? "카메라로 촬영" : "Take photo") { Task { await openCamera() } }
        Button(ko ? "파일에서 선택" : "Choose from Files") { files = true }
        Button(ko ? "이미지 붙여넣기" : "Paste image") {
          guard let image = UIPasteboard.general.image else {
            error = ko ? "붙여넣을 이미지가 없어요." : "No image to paste."
            return
          }
          importImage(image, isPhoto: false)
        }
      }
      .photosPicker(isPresented: $photos, selection: $selection,
                    maxSelectionCount: max(1, slots), matching: .images, photoLibrary: .shared())
      .onChange(of: selection) { _, items in
        guard !items.isEmpty else { return }
        selection = []
        Task {
          for item in items.prefix(slots) {
            if let data = try? await item.loadTransferable(type: Data.self) {
              add([(data, nil)])
            } else { error = strings.previewUnavailableLabel }
          }
        }
      }
      .fileImporter(isPresented: $files, allowedContentTypes: [.image], allowsMultipleSelection: true) { result in
        Task {
          do {
            let urls = try result.get()
            for url in urls.prefix(slots) {
              let data = try await Task.detached(priority: .userInitiated) {
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                let handle = try FileHandle(forReadingFrom: url)
                defer { try? handle.close() }
                return try handle.read(upToCount: AttachmentLimits.maxPickerInputBytes + 1) ?? Data()
              }.value
              add([(data, url.lastPathComponent)])
            }
            if urls.count > slots {
              error = strings.errorMessage(for: .countLimitExceeded(max: AttachmentLimits.default.maxCount))
            }
          } catch { self.error = strings.previewUnavailableLabel }
        }
      }
      .fullScreenCover(isPresented: $camera) {
        AttachmentCamera { image in
          camera = false
          if let image { importImage(image, isPhoto: true) }
        }
        .ignoresSafeArea()
      }
      .alert(strings.addImageLabel, isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
        Button(ko ? "확인" : "OK") {}
      } message: { Text(error ?? "") }
  }

  @MainActor private func openCamera() async {
    guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
      error = ko ? "이 기기에서는 카메라를 사용할 수 없어요." : "Camera unavailable on this device."
      return
    }
    if AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined {
      _ = await AVCaptureDevice.requestAccess(for: .video)
    }
    guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized else {
      error = ko ? "설정에서 Fleet의 카메라 접근을 허용해 주세요." : "Allow camera access for Fleet in Settings."
      return
    }
    camera = true
  }

  private func importImage(_ image: UIImage, isPhoto: Bool) {
    guard let data = isPhoto ? image.jpegData(compressionQuality: 0.9) : image.pngData() else {
      error = strings.previewUnavailableLabel
      return
    }
    add([(data, nil)])
  }
}

private struct AttachmentCamera: UIViewControllerRepresentable {
  let finish: (UIImage?) -> Void

  func makeCoordinator() -> Coordinator { Coordinator(finish) }

  func makeUIViewController(context: Context) -> UIImagePickerController {
    let picker = UIImagePickerController()
    picker.sourceType = .camera
    picker.mediaTypes = [UTType.image.identifier]
    picker.delegate = context.coordinator
    return picker
  }

  func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}

  final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
    let finish: (UIImage?) -> Void
    init(_ finish: @escaping (UIImage?) -> Void) { self.finish = finish }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { finish(nil) }
    func imagePickerController(_ picker: UIImagePickerController,
                               didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
      finish(info[.originalImage] as? UIImage)
    }
  }
}
