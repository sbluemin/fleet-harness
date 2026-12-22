import SwiftUI
import UIKit

struct AttachmentDraftGallery: View {
  let items: [AttachmentDraftItem]
  let selected: AttachmentDraftItem
  let strings: AttachmentStrings
  let replace: (UUID, Data?) throws -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var didSave = false
  @State private var editing: AttachmentDraftItem?

  var body: some View {
    AttachmentLightboxView(
      pages: items.map { AttachmentGalleryPage(title: $0.fileName ?? strings.imagePreviewTitle, data: $0.data) },
      start: items.firstIndex { $0.id == selected.id } ?? 0,
      strings: strings,
      edit: { editing = items[$0] },
      onDismiss: { dismiss() }
    )
    .fullScreenCover(item: $editing, onDismiss: { if didSave { dismiss() } }) { item in
      AttachmentEditor(item: item, strings: strings) { data in
        try replace(item.id, data)
        didSave = true
        editing = nil
      }
    }
  }
}

/// Mark positions are in oriented image pixels. Both the live preview and export draw this list.
struct AttachmentMark {
  enum Tool: Int {
    case pen, line, arrow, rectangle, ellipse, step, text, solid, mosaic

    var symbol: String {
      ["pencil", "line.diagonal", "arrow.up.right", "rectangle", "oval", "1.circle",
       "textformat", "rectangle.fill", "square.grid.3x3.fill"][rawValue]
    }

    func title(_ ko: Bool) -> String {
      (ko ? ["펜", "선", "화살표", "사각형", "타원", "순번", "텍스트", "단색", "모자이크"]
          : ["Pen", "Line", "Arrow", "Rectangle", "Ellipse", "Step", "Text", "Solid", "Mosaic"])[rawValue]
    }
  }

  static let colors = [0xe5484d, 0x3e8ef7, 0x3fb950, 0x111111, 0xffffff].map { rgb in
    UIColor(red: CGFloat(rgb >> 16) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
            blue: CGFloat(rgb & 255) / 255, alpha: 1)
  }
  static let widths: [CGFloat] = [2, 4, 8, 14]

  let tool: Tool
  let color: UIColor
  let width: CGFloat
  var points: [CGPoint]
  var text = ""

  static func renderer(_ size: CGSize) -> UIGraphicsImageRenderer {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    return UIGraphicsImageRenderer(size: size, format: format)
  }

  static func flattened(_ image: UIImage, marks: [Self]) -> UIImage {
    renderer(image.size).image { context in
      image.draw(at: .zero)
      for mark in marks { mark.draw(in: context.cgContext, image: image) }
    }
  }

  func draw(in context: CGContext, image: UIImage) {
    guard let start = points.first, let end = points.last else { return }
    let area = CGRect(x: start.x, y: start.y, width: end.x - start.x, height: end.y - start.y).standardized
    context.saveGState()
    defer { context.restoreGState() }
    context.setFillColor(color.cgColor)
    context.setStrokeColor(color.cgColor)
    context.setLineWidth(width)
    context.setLineCap(.round)
    context.setLineJoin(.round)
    switch tool {
    case .pen, .line, .arrow:
      if points.count == 1 {
        context.fillEllipse(in: CGRect(origin: start, size: .zero).insetBy(dx: -width / 2, dy: -width / 2))
      } else {
        context.addLines(between: points)
        context.strokePath()
      }
      if tool == .arrow {
        let angle = atan2(end.y - start.y, end.x - start.x)
        context.move(to: end)
        for a in [angle - 0.45, angle + 0.45] {
          context.addLine(to: CGPoint(x: end.x - cos(a) * (10 + width * 2.5), y: end.y - sin(a) * (10 + width * 2.5)))
        }
        context.fillPath()
      }
    case .rectangle: context.stroke(area)
    case .ellipse: context.strokeEllipse(in: area)
    case .solid: context.fill(area.integral)
    case .mosaic:
      let rect = area.integral
      guard !rect.isEmpty else { return }
      let block = max(12, width * 4)
      let size = CGSize(width: ceil(rect.width / block), height: ceil(rect.height / block))
      let small = Self.renderer(size).image { tiny in
        tiny.cgContext.interpolationQuality = .high
        tiny.cgContext.scaleBy(x: size.width / rect.width, y: size.height / rect.height)
        image.draw(at: CGPoint(x: -rect.minX, y: -rect.minY))
      }
      context.interpolationQuality = .none
      small.draw(in: rect, blendMode: .copy, alpha: 1)
    case .text, .step:
      let contrast: UIColor = color == Self.colors.last ? .black : .white
      let font = UIFont.boldSystemFont(ofSize: 16 + width * 2)
      let value = text as NSString
      var style: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color]
      let size = value.size(withAttributes: style)
      if tool == .step {
        let radius = max(size.width, size.height) * 0.65
        context.fillEllipse(in: CGRect(origin: start, size: .zero).insetBy(dx: -radius, dy: -radius))
        style[.foregroundColor] = contrast
        value.draw(at: CGPoint(x: start.x - size.width / 2, y: start.y - size.height / 2), withAttributes: style)
      } else {
        style[.strokeColor] = contrast
        style[.strokeWidth] = -5
        let scale = min(1, image.size.width / (size.width + 4), image.size.height / (size.height + 4))
        context.scaleBy(x: scale, y: scale)
        let x = min(start.x / scale, image.size.width / scale - size.width - 2)
        let y = min(start.y / scale, image.size.height / scale - size.height - 2)
        value.draw(at: CGPoint(x: max(2, x), y: max(2, y)), withAttributes: style)
      }
    }
  }
}

private struct AttachmentEditor: View {
  typealias Mark = AttachmentMark
  let item: AttachmentDraftItem
  let strings: AttachmentStrings
  let save: (Data?) throws -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var image: UIImage?
  @State private var tool = Mark.Tool.pen
  @State private var ink = 0
  @State private var width = 1
  @State private var marks: [Mark] = []
  @State private var undone: [Mark] = []
  @State private var current: Mark?
  @State private var enteringText = false
  @State private var text = ""
  @State private var error: String?
  @State private var reverting = false
  @State private var saving = false
  private var ko: Bool { strings.isKorean }

  var body: some View {
    VStack(spacing: 8) {
      HStack {
        Button(ko ? "취소" : "Cancel") { dismiss() }
        Spacer()
        Button(ko ? "원본 복원" : "Revert") { reverting = true }.disabled(item.original == nil)
        Spacer()
        Button(ko ? "저장" : "Save") { export() }
          .buttonStyle(.borderedProminent).disabled(marks.isEmpty || saving)
      }
      .padding(.horizontal)
      .confirmationDialog(ko ? "저장한 주석도 삭제할까요?" : "Remove all saved annotations?",
                          isPresented: $reverting, titleVisibility: .visible) {
        Button(ko ? "원본 복원" : "Restore original", role: .destructive) { apply(nil) }
      }
      if let image {
        GeometryReader { proxy in
          let scale = min(proxy.size.width / image.size.width, proxy.size.height / image.size.height)
          ZStack {
            Image(uiImage: image).resizable()
            Canvas { graphics, _ in
              graphics.withCGContext { context in
                context.scaleBy(x: scale, y: scale)
                UIGraphicsPushContext(context)
                defer { UIGraphicsPopContext() }
                for mark in marks { mark.draw(in: context, image: image) }
                current?.draw(in: context, image: image)
              }
            }
          }
          .frame(width: image.size.width * scale, height: image.size.height * scale)
          .clipped()
          .contentShape(Rectangle())
          .gesture(drawGesture(scale: scale, size: image.size))
          .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
      } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
      controls
    }
    .padding(.vertical, 8)
    .preferredColorScheme(.dark)
    .background(Color.black.ignoresSafeArea())
    .disabled(saving)
    .overlay { if saving { ProgressView() } }
    .task {
      image = await Task.detached { [data = item.data] in
        AttachmentWire.decodeDownsampledImage(from: data, maxPixelSize: AttachmentWire.lightboxMaxPixelSize)
      }.value
      if image == nil { error = strings.previewUnavailableLabel }
    }
    .alert(ko ? "텍스트" : "Text", isPresented: $enteringText) {
      TextField(ko ? "내용" : "Annotation", text: $text)
      Button(ko ? "추가" : "Add") {
        current?.text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if current?.text.isEmpty == false { commit() } else { current = nil }
      }
      Button(ko ? "취소" : "Cancel", role: .cancel) { current = nil }
    }
    .alert(strings.imagePreviewTitle, isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
      Button(ko ? "확인" : "OK") {}
    } message: { Text(error ?? "") }
  }

  private func toolLabel(_ choice: Mark.Tool, menu: Bool = false) -> some View {
    VStack(spacing: 4) {
      Image(systemName: choice.symbol).frame(height: 21)
      HStack(spacing: 3) {
        Text(choice.title(ko)).font(.caption2).lineLimit(1).minimumScaleFactor(0.75)
        if menu { Image(systemName: "chevron.down").font(.caption2) }
      }
    }
    .frame(maxWidth: .infinity, minHeight: 48)
    .background(tool == choice ? Color.blue : Color.white.opacity(0.09), in: RoundedRectangle(cornerRadius: 9))
    .accessibilityAddTraits(tool == choice ? .isSelected : [])
  }

  private func toolMenu(_ choices: [Mark.Tool], fallback: Mark.Tool) -> some View {
    Menu {
      ForEach(choices, id: \.self) { choice in
        Button(choice.title(ko), systemImage: choice.symbol) { tool = choice }
      }
    } label: {
      toolLabel(choices.contains(tool) ? tool : fallback, menu: true)
    }
  }

  private var controls: some View {
    VStack(spacing: 4) {
      HStack(spacing: 4) {
        ForEach(Mark.colors.indices, id: \.self) { index in
          Button { ink = index } label: {
            Circle().fill(Color(uiColor: Mark.colors[index]))
              .overlay(Circle().stroke(.gray)).frame(width: 24, height: 24)
              .padding(4).overlay(Circle().stroke(ink == index ? Color.white : .clear, lineWidth: 2))
              .frame(width: 40, height: 44)
          }
          .accessibilityLabel((ko ? ["빨강", "파랑", "초록", "검정", "흰색"] : ["Red", "Blue", "Green", "Black", "White"])[index])
          .accessibilityAddTraits(ink == index ? .isSelected : [])
        }
        let labels = ko ? ["얇게", "보통", "굵게", "아주 굵게"] : ["Thin", "Medium", "Thick", "Extra thick"]
        Menu {
          Picker(ko ? "굵기" : "Thickness", selection: $width) {
            ForEach(labels.indices, id: \.self) { Text(labels[$0]).tag($0) }
          }
        } label: {
          Capsule().frame(width: 34, height: Mark.widths[width]).frame(width: 48, height: 44)
        }
        .accessibilityLabel((ko ? "굵기 " : "Thickness ") + labels[width])
      }
      HStack(spacing: 6) {
        Button { tool = .pen } label: { toolLabel(.pen) }
        toolMenu([.line, .arrow, .rectangle, .ellipse, .step], fallback: .rectangle)
        Button { tool = .text } label: { toolLabel(.text) }
        toolMenu([.solid, .mosaic], fallback: .mosaic)
      }
      .frame(maxWidth: 420)
      .padding(.horizontal, 12)
      HStack(spacing: 26) {
        Button(ko ? "실행 취소" : "Undo", systemImage: "arrow.uturn.backward") {
          if let mark = marks.popLast() { undone.append(mark) }
        }.disabled(marks.isEmpty)
        Button(ko ? "다시 실행" : "Redo", systemImage: "arrow.uturn.forward") {
          if let mark = undone.popLast() { marks.append(mark) }
        }.disabled(undone.isEmpty)
        Button(ko ? "지우기" : "Clear", systemImage: "trash") {
          undone = marks.reversed()
          marks.removeAll()
        }.disabled(marks.isEmpty)
      }
      .labelStyle(.iconOnly).controlSize(.large).buttonStyle(.bordered)
    }
    .tint(.white)
    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
  }

  private func drawGesture(scale: CGFloat, size: CGSize) -> some Gesture {
    DragGesture(minimumDistance: 0)
      .onChanged { value in
        guard scale > 0 else { return }
        let point = CGPoint(x: min(size.width, max(0, value.location.x / scale)),
                            y: min(size.height, max(0, value.location.y / scale)))
        if current == nil {
          current = Mark(tool: tool, color: Mark.colors[ink], width: Mark.widths[width], points: [point])
          if tool == .step { current?.text = String(marks.filter { $0.tool == .step }.count + 1) }
        } else if tool == .pen {
          current?.points.append(point)
        } else if let start = current?.points.first {
          current?.points = [start, point]
        }
      }
      .onEnded { _ in
        if tool == .text { text = ""; enteringText = true }
        else { commit() }
      }
  }

  private func commit() {
    guard let current else { return }
    marks.append(current)
    undone.removeAll()
    self.current = nil
  }

  private func export() {
    guard let image else { return }
    saving = true
    Task {
      defer { saving = false }
      let data = await Task.detached(priority: .userInitiated) { [marks] in
        Mark.flattened(image, marks: marks).pngData()
      }.value
      guard let data else { error = strings.previewUnavailableLabel; return }
      apply(data)
    }
  }

  private func apply(_ data: Data?) {
    do { try save(data) }
    catch let validation as AttachmentValidationError { error = strings.errorMessage(for: validation) }
    catch { self.error = strings.previewUnavailableLabel }
  }
}
