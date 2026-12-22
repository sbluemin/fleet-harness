import SwiftUI
import UIKit

/// TextKit owns one character per reference. Both the editor and sent messages
/// use the same attachment, with the avatar supplied by the caller.
private final class ReferenceAttachment: NSTextAttachment {
  var candidate: ComposerCandidate?
  var portrait: UIView?
}

@MainActor
final class ReferenceEditorState: ObservableObject {
  @Published fileprivate(set) var token: ComposerDocument.Token?
  fileprivate(set) weak var view: UITextView?
  fileprivate var apply: ((ComposerDocument, Int) -> Void)?
  fileprivate var snapshot: (() -> ComposerDocument)?

  func dismiss() { token = nil }

  func startReference() {
    guard let view, var document = snapshot?() else { return }
    view.becomeFirstResponder()
    guard view.markedTextRange == nil else { return }
    let range = view.selectedRange
    guard range.location <= document.text.utf16.count else { return }
    if let existing = document.token(at: range) {
      token = existing
      return
    }
    let before = (document.text as NSString).substring(to: range.location)
    let caret = document.replace(range, with: before.last?.isWhitespace == false ? " @" : "@")
    apply?(document, caret)
  }

  func select(_ candidate: ComposerCandidate) {
    guard let view, var document = snapshot?(), let token,
          token == document.token(at: view.selectedRange), !document.ids.contains(candidate.id) else { return }
    // An explicit selection replaces the active query, including its marked syllable.
    if view.markedTextRange != nil { view.unmarkText() }
    let caret = document.insert(candidate, replacing: token)
    apply?(document, caret)
    view.becomeFirstResponder()
  }

  func finalizeForSend() -> ComposerDocument? {
    guard let view else { return nil }
    if view.markedTextRange != nil { view.unmarkText() }
    dismiss()
    return snapshot?()
  }
}

struct ReferenceSuggestions<Avatar: View>: View {
  @ObservedObject var state: ReferenceEditorState
  let candidates: [ComposerCandidate]
  let excluded: [String]
  let avatar: (String) -> Avatar

  var body: some View {
    if let token = state.token {
      let matches = candidates.filter {
        !excluded.contains($0.id) && (token.query.isEmpty || $0.label.localizedCaseInsensitiveContains(token.query))
      }
      if !matches.isEmpty {
        ScrollView {
          LazyVStack(spacing: 0) {
            ForEach(matches) { candidate in
              Button { state.select(candidate) } label: {
                HStack(spacing: 10) {
                  avatar(candidate.id)
                  Text(candidate.label).font(.subheadline.weight(.medium)).lineLimit(1)
                  Spacer()
                }
                .padding(.horizontal, 14).frame(minHeight: 46).contentShape(Rectangle())
              }
              .buttonStyle(.plain)
              .accessibilityIdentifier("referenceCandidate:" + candidate.id)
            }
          }
        }
        .frame(height: min(184, CGFloat(matches.count) * 46))
        .scrollBounceBehavior(.basedOnSize)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 18))
        .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(.secondary.opacity(0.2)))
      }
    }
  }
}

struct ReferenceTextView: UIViewRepresentable {
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.displayScale) private var displayScale
  @Binding var document: ComposerDocument
  var state: ReferenceEditorState?
  let candidates: [ComposerCandidate]
  let avatar: (String) -> AnyView
  var fontSize: CGFloat = 16
  var foreground: UIColor = .label
  var staleLabel = ""
  var identifier: String?
  var label: String?
  var onSend: (() -> Void)?

  private var attributes: [NSAttributedString.Key: Any] {
    [.font: UIFont.systemFont(ofSize: fontSize), .foregroundColor: foreground]
  }

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> UITextView {
    let view = ReferenceInput(frame: .zero, textContainer: nil)
    view.backgroundColor = .clear
    view.isEditable = state != nil
    view.isSelectable = true
    view.isUserInteractionEnabled = state != nil
    view.isScrollEnabled = false
    view.textContainerInset = UIEdgeInsets(top: state == nil ? 0 : 8, left: 0, bottom: state == nil ? 0 : 8, right: 0)
    view.textContainer.lineFragmentPadding = 0
    view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    view.delegate = context.coordinator
    if let state {
      let coordinator = context.coordinator
      state.view = view
      state.snapshot = { [weak view] in view.map(Coordinator.snapshot) ?? ComposerDocument() }
      state.apply = { [weak coordinator, weak view] next, caret in
        if let coordinator, let view { coordinator.apply(next, caret: caret, to: view) }
      }
      view.deleteReference = { [weak coordinator, weak view] in
        guard let coordinator, let view else { return false }
        return coordinator.deleteReference(in: view)
      }
      view.send = { [weak coordinator] in coordinator?.parent.onSend?() }
      let toolbar = UIToolbar()
      let done = UIBarButtonItem(barButtonSystemItem: .done, target: view, action: #selector(UIResponder.resignFirstResponder))
      done.accessibilityIdentifier = "referenceDismissKeyboard"
      toolbar.items = [.flexibleSpace(), done]
      toolbar.sizeToFit()
      view.inputAccessoryView = toolbar
    }
    return view
  }

  func updateUIView(_ view: UITextView, context: Context) {
    let coordinator = context.coordinator
    let old = coordinator.parent
    coordinator.parent = self
    view.accessibilityIdentifier = identifier
    view.accessibilityLabel = label
    if state == nil { view.accessibilityValue = document.serialized(names: [:]) }
    if old.candidates != candidates || old.fontSize != fontSize || old.foreground != foreground || old.colorScheme != colorScheme {
      coordinator.needsStyle = true
    }
    guard view.markedTextRange == nil else { return }
    if coordinator.rendered != document || coordinator.needsStyle {
      let selection = coordinator.rendered == nil ? document.text.utf16.count : view.selectedRange.location
      coordinator.render(document, caret: selection, in: view)
    }
  }

  func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
    guard let width = proposal.width, width.isFinite, width > 0 else { return nil }
    let fit = uiView.sizeThatFits(CGSize(width: width, height: CGFloat.greatestFiniteMagnitude))
    let limit: CGFloat = state == nil ? .greatestFiniteMagnitude : max(126, fontSize * 5)
    let scroll = fit.height > limit
    if uiView.isScrollEnabled != scroll { uiView.isScrollEnabled = scroll }
    return CGSize(width: width, height: min(limit, ceil(fit.height)))
  }

  private func styled(_ value: ComposerDocument) -> NSAttributedString {
    let result = NSMutableAttributedString(string: value.text, attributes: attributes)
    for (offset, chip) in value.chips {
      let current = candidates.first { $0.id == chip.id }
      let stale = current == nil && state != nil
      let name = (current ?? chip).label + (stale ? " · " + staleLabel : "")
      let attachment = ReferenceAttachment(data: nil, ofType: nil)
      attachment.candidate = chip
      let size = min(17, max(13, fontSize - 2))
      let width = ceil((name as NSString).size(withAttributes: [.font: UIFont.systemFont(ofSize: size, weight: .semibold)]).width)
      attachment.bounds = CGRect(x: 0, y: -5, width: min(width + 36, 164), height: size + 9)
      let badge = HStack(spacing: 3) {
        Color.clear.frame(width: 16, height: 16)
        Text(name).font(.system(size: size, weight: .semibold)).lineLimit(1)
      }
      .padding(.horizontal, 6)
      .frame(width: attachment.bounds.width, height: attachment.bounds.height)
      .foregroundStyle(stale ? Color.red : Color(uiColor: foreground))
      .background((stale ? Color.red : Color(uiColor: foreground)).opacity(0.14), in: Capsule())
      .environment(\.colorScheme, colorScheme)
      // TextKit can rasterize the label, but a Metal portrait requires a live view.
      let renderer = ImageRenderer(content: badge)
      renderer.scale = displayScale
      attachment.image = renderer.uiImage
      let hosted = UIHostingConfiguration { avatar(chip.id) }.margins(.all, 0).makeContentView()
      hosted.backgroundColor = .clear
      hosted.isUserInteractionEnabled = false
      let portrait = ReferencePortrait(frame: CGRect(x: 0, y: 0, width: 16, height: 16))
      hosted.frame = portrait.bounds
      portrait.isUserInteractionEnabled = false
      portrait.addSubview(hosted)
      attachment.portrait = portrait
      result.addAttribute(.attachment, value: attachment, range: NSRange(location: offset, length: 1))
    }
    return result
  }

  @MainActor
  final class Coordinator: NSObject, UITextViewDelegate {
    var parent: ReferenceTextView
    var rendered: ComposerDocument?
    var needsStyle = false
    private var updating = false

    init(_ parent: ReferenceTextView) { self.parent = parent }

    static func snapshot(_ view: UITextView) -> ComposerDocument {
      let storage = view.textStorage
      var chips: [Int: ComposerCandidate] = [:]
      storage.enumerateAttribute(.attachment, in: NSRange(location: 0, length: storage.length)) { item, range, _ in
        if let chip = (item as? ReferenceAttachment)?.candidate { chips[range.location] = chip }
      }
      return ComposerDocument(storage.string, chips: chips)
    }

    func render(_ next: ComposerDocument, caret: Int, in view: UITextView) {
      updating = true
      defer { updating = false }
      rendered = next
      needsStyle = false
      view.attributedText = parent.styled(next)
      if parent.state != nil {
        view.selectedRange = NSRange(location: min(caret, next.text.utf16.count), length: 0)
        view.typingAttributes = parent.attributes
      }
      view.invalidateIntrinsicContentSize()
    }

    func apply(_ next: ComposerDocument, caret: Int, to view: UITextView) {
      guard view.markedTextRange == nil else { return }
      // An IME may keep the preceding syllable even after unmarkText when
      // the replacement has the same UTF-16 length (e.g. @민 → chip + space).
      // Notify UIKit of this explicit edit without resigning the keyboard.
      let input = view.inputDelegate
      input?.textWillChange(view)
      input?.selectionWillChange(view)
      render(next, caret: caret, in: view)
      input?.selectionDidChange(view)
      input?.textDidChange(view)
      parent.document = next
      parent.state?.token = next.token(at: view.selectedRange)
      view.scrollRangeToVisible(view.selectedRange)
    }

    func deleteReference(in view: UITextView) -> Bool {
      guard view.markedTextRange == nil, view.selectedRange.length == 0 else { return false }
      var next = Self.snapshot(view)
      guard let deletion = next.chipDeletion(before: view.selectedRange.location) else { return false }
      let caret = next.replace(deletion, with: "")
      apply(next, caret: caret, to: view)
      return true
    }

    func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
      guard text.isEmpty, range.length == 1, NSMaxRange(range) == view.selectedRange.location else { return true }
      return !deleteReference(in: view)
    }

    func textViewDidChange(_ view: UITextView) {
      guard !updating, let state = parent.state else { return }
      // Mirror IME changes without writing attributedText, selection or typing attributes back.
      let value = Self.snapshot(view)
      rendered = value
      if value != parent.document { parent.document = value }
      state.token = value.token(at: view.selectedRange)
      if view.markedTextRange == nil && needsStyle { render(value, caret: view.selectedRange.location, in: view) }
    }

    func textViewDidChangeSelection(_ view: UITextView) {
      guard !updating, view.isFirstResponder, let state = parent.state else { return }
      let token = Self.snapshot(view).token(at: view.selectedRange)
      if state.token != token { state.token = token }
    }

    func textViewDidEndEditing(_ view: UITextView) { parent.state?.dismiss() }
  }
}

private final class ReferencePortrait: UIView {}

private final class ReferenceInput: UITextView {
  var send: (() -> Void)?
  var deleteReference: (() -> Bool)?

  private func chipFrame(at offset: Int) -> CGRect? {
    // A lazy conversation row may be laid out offscreen. firstRect(for:) can
    // return an empty rect there, so ask TextKit for the typographic bounds.
    guard let manager = textLayoutManager, let content = manager.textContentManager,
          let start = content.location(content.documentRange.location, offsetBy: offset),
          let end = content.location(start, offsetBy: 1),
          let range = NSTextRange(location: start, end: end) else { return nil }
    manager.ensureLayout(for: range)
    var frame: CGRect?
    manager.enumerateTextSegments(in: range, type: .standard, options: .rangeNotRequired) { _, rect, _, _ in
      frame = rect.offsetBy(dx: textContainerInset.left, dy: textContainerInset.top)
      return false
    }
    return frame
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard bounds.width > 0 else { return }
    var active: [UIView] = []
    let full = NSRange(location: 0, length: textStorage.length)
    textStorage.enumerateAttribute(.attachment, in: full) { item, range, _ in
      guard let portrait = (item as? ReferenceAttachment)?.portrait,
            let rect = chipFrame(at: range.location), !rect.isEmpty else { return }
      portrait.frame = CGRect(x: rect.minX + 6, y: rect.midY - 8, width: 16, height: 16)
      if portrait.superview !== self { addSubview(portrait) }
      active.append(portrait)
    }
    for case let portrait as ReferencePortrait in subviews where !active.contains(portrait) {
      portrait.removeFromSuperview()
    }
  }

  override func deleteBackward() {
    // Some keyboard paths bypass shouldChangeTextIn for a single separator.
    if deleteReference?() != true { super.deleteBackward() }
  }

  override var keyCommands: [UIKeyCommand]? {
    [UIKeyCommand(input: "\r", modifierFlags: .command, action: #selector(submit))]
  }
  @objc private func submit() {
    if markedTextRange == nil { send?() }
  }
}
